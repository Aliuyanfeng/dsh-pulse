// scripts/verify-token-index.mjs — token 归集与增量索引自检（npm run verify）
//
// 这是本插件最容易「看起来对、算起来错」的一块：token 用量来自流式事件的累加，
// 而流式增量会被重复上报。宿主的权威规则在
// packages/llm/token-meter/src/usage-projection.ts：
//   - 只有 assistant/message / assistant/attempt 贡献用量；
//   - 取 data.usage，否则取 data.stream 里**最后一个** type:'usage' 分片；
//   - llm/retry-started 清掉同 turn/step 的上一次采样；
//   - 同 turn/step 的重复结算**替换**而非累加。
// 本脚本用真实 zstd 帧构造会话日志，逐条验证这些规则，并验证：
//   - 按帧续读（增量）不会重复累加；
//   - 文件被截断/重写时从头再来；
//   - 落盘索引能跨实例复用；
//   - 按本地日历日归集（不是 UTC）；
//   - v2 新增维度（消息数 / 小时直方图 / 模型归属）与它们各自的替换语义。
//
// 零依赖，直接 `node scripts/verify-token-index.mjs` 运行。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { HOUR_BUCKETS } from '../lib/activity.mjs'
import {
  INDEX_VERSION,
  createIndexStore,
  createTokenIndex,
  foldTokenUsage,
  foldTokenUsageSliced
} from '../lib/token-index.mjs'
import { scanZstdFrames } from '../lib/zstd-frames.mjs'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 34

let passed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (err) {
    failures.push({ name, err })
    console.log(`  ✗ ${name}`)
    console.log(`      ${String((err && err.message) || err).split('\n')[0]}`)
  }
}

// 本地时间构造（不要用 Date.UTC / ISO 字符串：那会把测试自己变成时区陷阱）。
function at(y, m, d, h = 12, min = 0) {
  return new Date(y, m - 1, d, h, min, 0, 0).getTime()
}

function dateKey(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// 把若干行 JSON 事件编码成「header 帧 + 每行一帧」的日志。
// 与宿主的写法一致：第一帧只有 header，之后每次追加一帧。
function encodeLog(events, header = { type: 'session', version: 4, id: 'sess-test' }) {
  const frames = [zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n', 'utf8'))]
  for (const event of events) {
    frames.push(zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n', 'utf8')))
  }
  return Buffer.concat(frames)
}

function usageEvent({ seq, time, turn, step, usage, source }) {
  return {
    type: 'assistant/message',
    seq,
    time,
    data: {
      turn,
      step,
      message: source === undefined
        ? { role: 'assistant', content: [] }
        : { role: 'assistant', content: [], source },
      usage
    }
  }
}

function totalOf(days) {
  return Object.values(days).reduce((sum, day) => sum + day.tokens, 0)
}

console.log('\n[1] 帧扫描')

await check('单帧文件被识别为 1 帧，无 torn 尾', () => {
  const buf = encodeLog([])
  const { frames, tornStart } = scanZstdFrames(buf)
  assert.equal(frames.length, 1)
  assert.equal(tornStart, null)
  assert.equal(frames[0].start, 0)
  assert.equal(frames[0].end, buf.length)
})

await check('多帧拼接被逐帧识别', () => {
  const buf = encodeLog([usageEvent({ seq: 0, time: at(2026, 11, 27), turn: 1, step: 1, usage: { inputTokens: 10 } })])
  const { frames } = scanZstdFrames(buf)
  assert.equal(frames.length, 2)
  assert.equal(frames[1].end, buf.length)
})

await check('末尾被截断的帧报告 tornStart，前面的帧仍完整', () => {
  const full = encodeLog([usageEvent({ seq: 0, time: at(2026, 11, 27), turn: 1, step: 1, usage: { inputTokens: 10 } })])
  const cut = full.subarray(0, full.length - 5)
  const { frames, tornStart } = scanZstdFrames(cut)
  assert.equal(frames.length, 1, 'header 帧应仍完整')
  assert.equal(typeof tornStart, 'number', '应报告 torn 起点')
})

await check('魔数错误抛错（而不是静默返回空）', () => {
  const bad = Buffer.from('not a zstd file at all')
  assert.throws(() => scanZstdFrames(bad), /magic/)
})

console.log('\n[2] 用量归集规则（对齐宿主 tokenUsage 投影）')

await check('assistant/message 的 usage 计入当日', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 1000, cacheWriteTokens: 0 } })])
  const { days } = foldTokenUsage(buf)
  assert.equal(days[dateKey(time)].tokens, 1150)
  assert.equal(days[dateKey(time)].input, 100)
  assert.equal(days[dateKey(time)].output, 50)
  assert.equal(days[dateKey(time)].cacheRead, 1000)
  assert.equal(days[dateKey(time)].calls, 1)
})

await check('type:usage 流式分片单独出现时不计入（必须挂在结算事件上）', () => {
  const time = at(2026, 11, 27, 15)
  // 这是本插件最容易写错的地方：直接扫所有 type:'usage' 会把流式增量重复计一遍。
  const buf = encodeLog([
    { type: 'assistant/chunk', seq: 0, time, data: { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 999 } } } }
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(totalOf(days), 0)
})

await check('data.stream 里取最后一个 usage 分片', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    {
      type: 'assistant/attempt',
      seq: 0,
      time,
      data: {
        turn: 1,
        step: 1,
        stream: [
          { type: 'text', text: 'hi' },
          { type: 'usage', usage: { inputTokens: 10, outputTokens: 1 } },
          { type: 'text', text: 'there' },
          { type: 'usage', usage: { inputTokens: 20, outputTokens: 2 } }
        ]
      }
    }
  ])
  const { days } = foldTokenUsage(buf)
  // 只取最后一个：22，而不是 33。
  assert.equal(days[dateKey(time)].tokens, 22)
})

await check('stream 是 {chunks:[...]} 时同样取最后一个', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    {
      type: 'assistant/attempt',
      seq: 0,
      time,
      data: {
        turn: 1,
        step: 1,
        stream: { chunks: [{ type: 'usage', usage: { inputTokens: 7 } }, { type: 'usage', usage: { inputTokens: 30 } }] }
      }
    }
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(days[dateKey(time)].tokens, 30)
})

await check('同 turn/step 的重复结算替换而不是累加', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 0 } }),
    usageEvent({ seq: 1, time, turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 40 } })
  ])
  const { days } = foldTokenUsage(buf)
  // 第二次是同一 turn/step 的更新：应为 140，而不是 240。
  assert.equal(days[dateKey(time)].tokens, 140)
})

await check('同 turn/step 且桶完全相同的重复结算被忽略', () => {
  const time = at(2026, 11, 27, 15)
  const same = { inputTokens: 100, outputTokens: 5 }
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: same }),
    usageEvent({ seq: 1, time, turn: 1, step: 1, usage: same })
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(days[dateKey(time)].tokens, 105)
  assert.equal(days[dateKey(time)].calls, 1)
})

await check('不同 turn 累加', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 100 } }),
    usageEvent({ seq: 1, time, turn: 2, step: 1, usage: { inputTokens: 200 } })
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(days[dateKey(time)].tokens, 300)
})

await check('llm/retry-started 清掉同 turn/step 的上次采样', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 100 } }),
    { type: 'llm/retry-started', seq: 1, time, data: { turn: 1, step: 1 } },
    // 重试后的新采样应「加上去」，而不是替换掉刚才那条。
    usageEvent({ seq: 2, time, turn: 1, step: 1, usage: { inputTokens: 60 } })
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(days[dateKey(time)].tokens, 160)
})

await check('重试发生在别的 turn/step 时不影响当前采样', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 100 } }),
    { type: 'llm/retry-started', seq: 1, time, data: { turn: 2, step: 1 } },
    usageEvent({ seq: 2, time, turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 20 } })
  ])
  const { days } = foldTokenUsage(buf)
  // 仍属同一 turn/step 的替换：120。
  assert.equal(days[dateKey(time)].tokens, 120)
})

console.log('\n[3] 按本地日历日归集')

await check('跨天的用量分别落到各自本地日', () => {
  const d1 = at(2026, 11, 26, 23, 30)
  const d2 = at(2026, 11, 27, 0, 30)
  const buf = encodeLog([
    usageEvent({ seq: 0, time: d1, turn: 1, step: 1, usage: { inputTokens: 100 } }),
    usageEvent({ seq: 1, time: d2, turn: 2, step: 1, usage: { inputTokens: 200 } })
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(days['2026-11-26'].tokens, 100)
  assert.equal(days['2026-11-27'].tokens, 200)
})

await check('替换采样时从原来那天扣减（不会把旧值留在前一天）', () => {
  const d1 = at(2026, 11, 26, 23, 50)
  const d2 = at(2026, 11, 27, 0, 10)
  const buf = encodeLog([
    // 同一 turn/step 的两次结算跨过午夜：第二次替换第一次。
    usageEvent({ seq: 0, time: d1, turn: 1, step: 1, usage: { inputTokens: 500 } }),
    usageEvent({ seq: 1, time: d2, turn: 1, step: 1, usage: { inputTokens: 100 } })
  ])
  const { days } = foldTokenUsage(buf)
  // 关键：26 号必须被清干净，而不是留下 500。
  assert.equal(days['2026-11-26'], undefined)
  assert.equal(days['2026-11-27'].tokens, 100)
})

await check('没有 time 的结算事件被跳过（不猜日期）', () => {
  const buf = encodeLog([
    { type: 'assistant/message', seq: 0, data: { turn: 1, step: 1, usage: { inputTokens: 100 } } }
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(totalOf(days), 0)
})

console.log('\n[4] v2 维度：消息数 / 小时直方图 / 模型归属')

await check('每个结算事件同时累计消息数', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 10 } }),
    usageEvent({ seq: 1, time, turn: 2, step: 1, usage: { inputTokens: 20 } })
  ])
  const { days } = foldTokenUsage(buf)
  assert.equal(days[dateKey(time)].messages, 2)
  assert.equal(days[dateKey(time)].calls, 2)
})

await check('小时直方图按本地小时落桶（不是 UTC 小时）', () => {
  const t = at(2026, 11, 27, 15)
  const buf = encodeLog([usageEvent({ seq: 0, time: t, turn: 1, step: 1, usage: { inputTokens: 10 } })])
  const { days } = foldTokenUsage(buf)
  const hours = days[dateKey(t)].hours
  assert.equal(hours.length, HOUR_BUCKETS)
  assert.equal(hours[15], 1)
  // 用「总数为 1」再钉一次：桶数对但落错小时是另一类错误。
  assert.equal(hours.reduce((a, b) => a + b, 0), 1)
})

await check('同 turn/step 替换时小时桶与消息数一起回退（不残留旧值）', () => {
  const t1 = at(2026, 11, 27, 9)
  const t2 = at(2026, 11, 27, 18)
  const buf = encodeLog([
    usageEvent({ seq: 0, time: t1, turn: 1, step: 1, usage: { inputTokens: 100 } }),
    // 同一 turn/step 在另一个小时重新结算：9 点的桶必须清空。
    usageEvent({ seq: 1, time: t2, turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 50 } })
  ])
  const { days } = foldTokenUsage(buf)
  const day = days[dateKey(t1)]
  assert.equal(day.tokens, 150)
  assert.equal(day.messages, 1)
  assert.equal(day.hours[9], 0, '9 点桶残留了')
  assert.equal(day.hours[18], 1)
})

await check('模型归属取 message.source 的 provider/model', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 100 }, source: { kind: 'model', provider: 'zai', model: 'glm-5.3' } }),
    usageEvent({ seq: 1, time, turn: 2, step: 1, usage: { inputTokens: 50 }, source: { kind: 'model', provider: 'zai', model: 'glm-5.3' } }),
    usageEvent({ seq: 2, time, turn: 3, step: 1, usage: { inputTokens: 30 }, source: { kind: 'model', provider: 'acp', model: 'cb@free' } })
  ])
  const { models } = foldTokenUsage(buf)
  assert.equal(models['zai/glm-5.3'].days[dateKey(time)].tokens, 150)
  assert.equal(models['zai/glm-5.3'].days[dateKey(time)].messages, 2)
  assert.equal(models['acp/cb@free'].days[dateKey(time)].tokens, 30)
})

await check('没有 source 的结算事件不产生模型条目（不瞎猜）', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 10 } })])
  const { models } = foldTokenUsage(buf)
  assert.deepEqual(Object.keys(models), [])
})

await check('替换结算时模型桶同步扣减（换模型不重复计）', () => {
  const time = at(2026, 11, 27, 15)
  const buf = encodeLog([
    usageEvent({ seq: 0, time, turn: 1, step: 1, usage: { inputTokens: 100 }, source: { kind: 'model', provider: 'a', model: 'x' } }),
    // 桶必须不同，否则宿主的「重复结算」规则会直接忽略第二条（那测的是另一件事）。
    usageEvent({ seq: 1, time, turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 40 }, source: { kind: 'model', provider: 'b', model: 'y' } })
  ])
  const { models } = foldTokenUsage(buf)
  // 同一 turn/step 的第二次结算替换第一次：a/x 归零后被清掉，只剩 b/y。
  assert.equal(models['a/x'], undefined)
  assert.equal(models['b/y'].days[dateKey(time)].tokens, 140)
})

console.log('\n[5] 增量续读')

await check('从已消费偏移续读只计新增部分', () => {
  const t1 = at(2026, 11, 26, 10)
  const t2 = at(2026, 11, 27, 10)
  const first = encodeLog([usageEvent({ seq: 0, time: t1, turn: 1, step: 1, usage: { inputTokens: 100 } })])
  const second = encodeLog([usageEvent({ seq: 1, time: t2, turn: 2, step: 1, usage: { inputTokens: 200 } })])

  // 第一次：只看到前半段。
  const pass1 = foldTokenUsage(first, 0, {})
  assert.equal(totalOf(pass1.days), 100)

  // 文件被追加：从上次的 offset 继续，把结果折进已有日表。
  const appended = Buffer.concat([first, second])
  const pass2 = foldTokenUsage(appended, pass1.offset, pass1.days)
  assert.equal(totalOf(pass2.days), 300, '续读后应只新增 200')
  assert.equal(pass2.days['2026-11-26'].tokens, 100)
  assert.equal(pass2.days['2026-11-27'].tokens, 200)
})

await check('续读两次不会重复累加（offset 停在最后一个完整帧）', () => {
  const t1 = at(2026, 11, 27, 10)
  const buf = encodeLog([usageEvent({ seq: 0, time: t1, turn: 1, step: 1, usage: { inputTokens: 100 } })])
  const pass1 = foldTokenUsage(buf, 0, {})
  // 同一份 buffer 再跑一次「续读」：没有新帧，结果必须不变。
  const pass2 = foldTokenUsage(buf, pass1.offset, pass1.days)
  assert.equal(totalOf(pass2.days), 100)
  assert.equal(pass2.offset, pass1.offset)
})

await check('torn 尾帧不计入，下次写入后才可见', () => {
  const t1 = at(2026, 11, 27, 10)
  const t2 = at(2026, 11, 27, 11)
  const full = encodeLog([
    usageEvent({ seq: 0, time: t1, turn: 1, step: 1, usage: { inputTokens: 100 } }),
    usageEvent({ seq: 1, time: t2, turn: 2, step: 1, usage: { inputTokens: 200 } })
  ])
  // 截断掉最后一帧的一部分，模拟「正在写入」。
  const cut = full.subarray(0, full.length - 6)
  const partial = foldTokenUsage(cut, 0, {})
  assert.equal(totalOf(partial.days), 100, 'torn 帧不该被计入')
  // 写完之后从 offset 续读，第二帧才进来。
  const complete = foldTokenUsage(full, partial.offset, partial.days)
  assert.equal(totalOf(complete.days), 300)
})

await check('结构损坏时返回 corrupt 且不前进偏移（下次还会重试）', () => {
  const bad = Buffer.from('garbage-garbage-garbage')
  const result = foldTokenUsage(bad, 0, {})
  assert.equal(result.corrupt, true)
  assert.equal(result.offset, 0)
  assert.equal(totalOf(result.days), 0)
})

await check('分片版本与同步版本结果一致', async () => {
  const t1 = at(2026, 11, 27, 10)
  const events = []
  for (let i = 0; i < 40; i++) {
    events.push(usageEvent({ seq: i, time: t1, turn: i + 1, step: 1, usage: { inputTokens: 10, outputTokens: 1 } }))
  }
  const buf = encodeLog(events)
  const sync = foldTokenUsage(buf, 0, {})
  const sliced = await foldTokenUsageSliced(buf, 0, {}, { yieldBetween: true })
  assert.equal(totalOf(sliced.days), totalOf(sync.days))
  assert.equal(sliced.offset, sync.offset)
})

console.log('\n[6] 索引器与落盘（真实临时目录）')

const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-pulse-idx-'))
const sessionsRoot = join(tempRoot, 'sessions')
const indexPath = join(tempRoot, 'pulse-overview-token-index.json')

function writeSession(project, name, buf) {
  const dir = join(sessionsRoot, project, name)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(file, buf)
  return file
}

// 列出会话日志（与 lib/sessions.mjs 的布局一致：project/sessionDir/session*.zstd）。
function listFiles() {
  const out = []
  for (const project of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    const pd = join(sessionsRoot, project.name)
    for (const session of readdirSync(pd, { withFileTypes: true })) {
      if (!session.isDirectory()) continue
      out.push(join(pd, session.name, 'session.v4.jsonl.zstd'))
    }
  }
  return out
}

function makeStore() {
  return createIndexStore({
    path: indexPath,
    readFile: (path) => readFileSync(path, 'utf8'),
    writeFile: (text) => writeFileSync(indexPath, text, 'utf8')
  })
}

try {
  const t1 = at(2026, 11, 26, 10)
  const t2 = at(2026, 11, 27, 10)
  const fileA = writeSession('--proj-a--', 'session-aaa', encodeLog([
    usageEvent({ seq: 0, time: t1, turn: 1, step: 1, usage: { inputTokens: 100 } })
  ]))
  writeSession('--proj-b--', 'session-bbb', encodeLog([
    usageEvent({ seq: 0, time: t2, turn: 1, step: 1, usage: { inputTokens: 200 } })
  ]))

  const indexer = createTokenIndex({ root: sessionsRoot, store: makeStore(), listLogFiles: listFiles })
  await indexer.refresh()

  await check('索引器按天汇总两个会话的用量', () => {
    const days = indexer.getDays()
    assert.equal(days['2026-11-26'].tokens, 100)
    assert.equal(days['2026-11-27'].tokens, 200)
    assert.equal(indexer.getProgress().ready, true)
  })

  await check('落盘索引可在新实例里复用（无需重扫）', () => {
    const indexer2 = createTokenIndex({ root: sessionsRoot, store: makeStore(), listLogFiles: listFiles })
    // 还没 refresh，就应该已经有数据。
    const days = indexer2.getDays()
    assert.equal(days['2026-11-26'].tokens, 100)
    assert.equal(days['2026-11-27'].tokens, 200)
  })

  await check('追加写入后 refresh 只补增量，总量不翻倍', async () => {
    const t3 = at(2026, 11, 28, 10)
    const before = readFileSync(fileA)
    const extra = zstdCompressSync(Buffer.from(JSON.stringify(
      usageEvent({ seq: 1, time: t3, turn: 2, step: 1, usage: { inputTokens: 300 } })
    ) + '\n', 'utf8'))
    writeFileSync(fileA, Buffer.concat([before, extra]))

    await indexer.refresh()
    const days = indexer.getDays()
    assert.equal(days['2026-11-26'].tokens, 100, '旧数据不该丢')
    assert.equal(days['2026-11-27'].tokens, 200, '别的文件不该被重算')
    assert.equal(days['2026-11-28'].tokens, 300, '新增部分应被计入')
  })

  // 这是 v0.3.0 修掉的真实缺陷：fold 会在起始日表上就地扣减（替换语义），
  // 而 scanOne 之前传的是浅拷贝，嵌套的日桶与落盘索引共享引用 —— 扣减把
  // known.days 一起改掉了，随后 removeDays(known.days) 少扣一份，同一天追加的
  // 增量全部丢失。上面那条用例覆盖不到，因为新增落在「新的一天」。
  await check('同一天追加写入不丢增量（深浅拷贝缺陷回归）', async () => {
    const t4 = at(2026, 11, 28, 15)
    const before = readFileSync(fileA)
    const extra = zstdCompressSync(Buffer.from(JSON.stringify(
      usageEvent({ seq: 2, time: t4, turn: 3, step: 1, usage: { inputTokens: 50 } })
    ) + '\n', 'utf8'))
    writeFileSync(fileA, Buffer.concat([before, extra]))

    await indexer.refresh()
    const days = indexer.getDays()
    assert.equal(days['2026-11-28'].tokens, 350, '同一天追加的 50 被丢了')
    assert.equal(days['2026-11-28'].messages, 2, '消息数没跟上')
  })

  await check('文件被截断（变小）时从头重算，不留旧值', async () => {
    const t5 = at(2026, 11, 25, 10)
    writeFileSync(fileA, encodeLog([
      usageEvent({ seq: 0, time: t5, turn: 1, step: 1, usage: { inputTokens: 42 } })
    ]))
    await indexer.refresh()
    const days = indexer.getDays()
    assert.equal(days['2026-11-25'].tokens, 42)
    assert.equal(days['2026-11-26'], undefined, '旧世代的数据必须被清掉')
    assert.equal(days['2026-11-28'], undefined)
  })

  await check('索引文件带版本号（v2），旧版本被丢弃重建', () => {
    const parsed = JSON.parse(readFileSync(indexPath, 'utf8'))
    assert.equal(parsed.version, INDEX_VERSION)
    assert.equal(INDEX_VERSION, 2)
    assert.ok(parsed.files && typeof parsed.files === 'object')

    writeFileSync(indexPath, JSON.stringify({ version: INDEX_VERSION - 1, files: { x: {} } }))
    assert.deepEqual(makeStore().paths(), [], '旧版本索引应被当成空')
  })

  await check('索引文件损坏时回退为空，不抛错', () => {
    writeFileSync(indexPath, '{ not json')
    assert.deepEqual(makeStore().paths(), [])
  })
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

if (!assertCount('verify-token-index', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
