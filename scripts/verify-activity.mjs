// scripts/verify-activity.mjs — 活跃度聚合 + 会话扫描自检（npm run verify）
//
// 这是本插件最需要行为测试的一块：按「本地时区」聚合日期最容易写错，
// 而写错之后的表现只是「格子整体偏一格」——看代码几乎发现不了。
//
// 本脚本**不用源码字符串断言代替行为**：
//   - buildActivity 用真实时间戳驱动，断言日期、周一对齐、五档分类；
//   - scanSessionMtimes 在临时目录里真的建文件、真的设 mtime；
//   - TTL 缓存用可注入的时钟与扫描函数，断言「60 秒内只扫一次」。
//
// 零依赖，直接 `node scripts/verify-activity.mjs` 运行。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  WEEKS_DEFAULT,
  WEEKS_MAX,
  WEEKS_MIN,
  addDays,
  bucketOf,
  buildActivity,
  createActivityReader,
  localDateKey,
  normalizeWeeks,
  startOfLocalDay
} from '../lib/activity.mjs'
import { listSessionLogFiles, pickCurrentGeneration, scanSessionMtimes, sessionsRootFor } from '../lib/sessions.mjs'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 40

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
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

// 'YYYY-MM-DD' → 本地 Date。new Date('2026-11-23') 会被当成 UTC，
// 在西半球会退到前一天 —— 测试里必须走本地构造。
function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

// 测试基准：「今天」= 2026-11-27（周五）15:32 本地。
const NOW = at(2026, 11, 27, 15, 32)
const TODAY_KEY = '2026-11-27'

console.log('\n[1] 本地日期键：不能用 UTC 日期')

check('localDateKey 输出本地日历日', () => {
  assert.equal(localDateKey(at(2026, 11, 27, 0, 30)), TODAY_KEY)
  assert.equal(localDateKey(at(2026, 11, 27, 23, 59)), TODAY_KEY)
})

check('月份 / 日期补零', () => {
  assert.equal(localDateKey(at(2026, 1, 5, 10)), '2026-01-05')
  assert.equal(localDateKey(at(2026, 12, 9, 10)), '2026-12-09')
})

check('UTC 切片在本地时区会偏一天（本机时区下可复现）', () => {
  // 东半球：本地 00:30 的 UTC 日期是前一天；西半球：本地 23:30 的 UTC 日期是后一天。
  // UTC 本机则不会偏 —— 三种情况都断言同一个结论：我们的键始终是本地日。
  const offsetMinutes = -new Date(2026, 10, 27).getTimezoneOffset() // 东为正
  const probe = offsetMinutes >= 0
    ? at(2026, 11, 27, 0, 30)
    : at(2026, 11, 27, 23, 30)
  const isoKey = new Date(probe).toISOString().slice(0, 10)
  assert.equal(isoKey === TODAY_KEY, offsetMinutes === 0)
  assert.equal(localDateKey(probe), TODAY_KEY)
})

check('startOfLocalDay 落在当天 00:00', () => {
  const start = startOfLocalDay(at(2026, 11, 27, 15, 45))
  const d = new Date(start)
  assert.equal(d.getHours(), 0)
  assert.equal(d.getMinutes(), 0)
  assert.equal(localDateKey(start), TODAY_KEY)
})

check('addDays 跨月 / 跨年保持本地日历', () => {
  assert.equal(localDateKey(addDays(at(2026, 12, 31, 10), 1)), '2027-01-01')
  assert.equal(localDateKey(addDays(at(2026, 3, 1, 10), -1)), '2026-02-28')
})

console.log('\n[2] 周数参数')

check('缺省 / 非法值回退 53 周（一年）', () => {
  assert.equal(normalizeWeeks(undefined), WEEKS_DEFAULT)
  assert.equal(normalizeWeeks(null), WEEKS_DEFAULT)
  assert.equal(normalizeWeeks('abc'), WEEKS_DEFAULT)
  assert.equal(normalizeWeeks(''), WEEKS_DEFAULT)
  assert.equal(normalizeWeeks(NaN), WEEKS_DEFAULT)
  assert.equal(WEEKS_DEFAULT, 53)
})

check('字符串数字被接受', () => {
  assert.equal(normalizeWeeks('26'), 26)
  assert.equal(normalizeWeeks(' 10 '), 10)
})

check('超范围夹取而不是报错', () => {
  assert.equal(normalizeWeeks(0), WEEKS_MIN)
  assert.equal(normalizeWeeks(-5), WEEKS_MIN)
  assert.equal(normalizeWeeks(999), WEEKS_MAX)
  assert.equal(WEEKS_MIN, 1)
  assert.equal(WEEKS_MAX, 53)
})

check('小数截断为整数', () => {
  assert.equal(normalizeWeeks(26.9), 26)
})

console.log('\n[3] 五档分级边界')

check('0 / 1 / 2 / 3 / 5 / 6 / 9 / 10 / 100 的档位', () => {
  assert.equal(bucketOf(0), 0)
  assert.equal(bucketOf(1), 1)
  assert.equal(bucketOf(2), 1)
  assert.equal(bucketOf(3), 2)
  assert.equal(bucketOf(5), 2)
  assert.equal(bucketOf(6), 3)
  assert.equal(bucketOf(9), 3)
  assert.equal(bucketOf(10), 4)
  assert.equal(bucketOf(100), 4)
})

check('负数 / 非数字归为 0 档', () => {
  assert.equal(bucketOf(-1), 0)
  assert.equal(bucketOf(NaN), 0)
  assert.equal(bucketOf(undefined), 0)
})

console.log('\n[4] 7 × N 布局与周一对齐')

const layout = buildActivity([], { weeks: 26, now: NOW })

check('返回 26 周 / 182 天 / 今天', () => {
  assert.equal(layout.weeks, 26)
  assert.equal(layout.days.length, 26 * 7)
  assert.equal(layout.today, TODAY_KEY)
})

check('最后一列是本周，周五在今天的位置', () => {
  // 25 周 × 7 = 175；本周一是 2026-11-23，周五 +4。
  assert.equal(layout.days[175].date, '2026-11-23')
  assert.equal(layout.days[179].date, TODAY_KEY)
  assert.equal(layout.days[181].date, '2026-11-29')
})

check('每一列的第一行都是周一', () => {
  for (let i = 0; i < layout.days.length; i += 7) {
    assert.equal(parseKey(layout.days[i].date).getDay(), 1, `${layout.days[i].date} 不是周一`)
  }
})

check('每列最后一行都是周日', () => {
  for (let i = 6; i < layout.days.length; i += 7) {
    assert.equal(parseKey(layout.days[i].date).getDay(), 0, `${layout.days[i].date} 不是周日`)
  }
})

check('日期连续且无重复', () => {
  for (let i = 1; i < layout.days.length; i++) {
    assert.equal(localDateKey(addDays(parseKey(layout.days[i - 1].date).getTime(), 1)), layout.days[i].date)
  }
  assert.equal(new Set(layout.days.map((d) => d.date)).size, layout.days.length)
})

check('未来日期是 0，且带在未来区', () => {
  assert.equal(layout.days[180].date, '2026-11-28')
  assert.equal(layout.days[180].count, 0)
  assert.equal(layout.days[181].count, 0)
  assert.ok(layout.days[180].date > layout.today)
})

check('空数据时 max / total 都是 0', () => {
  assert.equal(layout.max, 0)
  assert.equal(layout.total, 0)
  assert.ok(layout.days.every((d) => d.level === 0))
})

check('1 周视图只有 7 天，且从本周一开始', () => {
  const one = buildActivity([], { weeks: 1, now: NOW })
  assert.equal(one.days.length, 7)
  assert.equal(one.days[0].date, '2026-11-23')
  assert.equal(one.days[4].date, TODAY_KEY)
})

console.log('\n[5] 计数与分档')

const counts = buildActivity([
  at(2026, 11, 27, 0, 5),
  at(2026, 11, 27, 23, 55),
  at(2026, 11, 26, 0, 1),
  at(2026, 11, 28, 10, 0), // 未来 —— 必须被忽略
  addDays(startOfLocalDay(NOW), -300) // 窗口外 —— 必须被忽略
], { weeks: 26, now: NOW })

check('同一天多个会话累加', () => {
  assert.equal(counts.days[179].count, 2)
  assert.equal(counts.days[178].count, 1)
})

check('未来日期的 mtime 不计入', () => {
  assert.equal(counts.days[180].count, 0)
})

check('窗口外的 mtime 不计入', () => {
  assert.equal(counts.total, 3)
})

check('max 是窗口内单日最大值', () => {
  assert.equal(counts.max, 2)
})

check('每天的 level 与 bucketOf 一致', () => {
  for (const day of counts.days) {
    assert.equal(day.level, bucketOf(day.count), `${day.date} 的档位不一致`)
  }
})

check('每天的 count 之和等于 total', () => {
  assert.equal(counts.days.reduce((sum, d) => sum + d.count, 0), counts.total)
})

check('10 个以上会话 → 最高档', () => {
  const many = Array.from({ length: 12 }, (_, i) => at(2026, 11, 27, 8, i))
  const result = buildActivity(many, { weeks: 26, now: NOW })
  assert.equal(result.days[179].count, 12)
  assert.equal(result.days[179].level, 4)
  assert.equal(result.max, 12)
})

check('非法 mtime 被跳过', () => {
  const result = buildActivity([NaN, undefined, null, 'x', at(2026, 11, 27, 10)], { weeks: 26, now: NOW })
  assert.equal(result.total, 1)
})

console.log('\n[6] 会话目录扫描（真实临时目录）')

const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-pulse-scan-'))
const sessionsDir = sessionsRootFor(tempRoot)

try {
  // 两种会话目录命名：session-<uuid> 与裸 <uuid>。
  mkdirSync(join(sessionsDir, '--proj-a--', 'session-aaa'), { recursive: true })
  mkdirSync(join(sessionsDir, '--proj-b--', 'bbb'), { recursive: true })
  // 没有会话文件的目录不应被算作会话。
  mkdirSync(join(sessionsDir, '--proj-a--', 'not-a-session'), { recursive: true })

  const fileA = join(sessionsDir, '--proj-a--', 'session-aaa', 'session.v4.jsonl.zstd')
  const fileB = join(sessionsDir, '--proj-b--', 'bbb', 'session.jsonl.zstd')
  writeFileSync(fileA, 'x')
  writeFileSync(fileB, 'y')
  // 项目根下放一个文件：不是目录，不该影响扫描。
  writeFileSync(join(sessionsDir, '--proj-a--', 'stray.txt'), 'z')

  const tA = new Date(2026, 10, 26, 9, 0, 0)
  const tB = new Date(2026, 10, 26, 10, 0, 0)
  utimesSync(fileA, tA, tA)
  utimesSync(fileB, tB, tB)

  check('两种目录命名都被识别，空目录被跳过', () => {
    const found = scanSessionMtimes(sessionsDir)
    assert.equal(found.length, 2)
    const seconds = found.map((ms) => Math.floor(ms / 1000)).sort((a, b) => a - b)
    assert.deepEqual(seconds, [Math.floor(tA.getTime() / 1000), Math.floor(tB.getTime() / 1000)])
  })

  check('sessionsRootFor 拼出 <home>/sessions', () => {
    assert.equal(sessionsRootFor('/tmp/x'), join('/tmp/x', 'sessions'))
  })

  // 会话升级会在同一目录里留下旧世代。宿主只读当前世代，所以「哪个文件代表
  // 这个会话」由版本号决定，而不是由 mtime 决定 —— 旧世代后来被 touch 过，
  // 也不该抢走这个会话的身份。
  check('同一会话目录多世代并存时按版本号取当前世代（不看 mtime）', () => {
    const legacy = join(sessionsDir, '--proj-a--', 'session-aaa', 'session.jsonl.zstd')
    writeFileSync(legacy, 'old')
    // 旧世代的 mtime 比当前世代更新：如果实现按「最新 mtime」选，就会选错。
    const tNewer = new Date(2026, 10, 27, 8, 0, 0)
    utimesSync(legacy, tNewer, tNewer)

    const found = scanSessionMtimes(sessionsDir)
    assert.equal(found.length, 2)
    // 这个会话的 mtime 必须还是 v4 那个（tA），不是被 touch 过的旧世代。
    const seconds = found.map((ms) => Math.floor(ms / 1000)).sort((a, b) => a - b)
    assert.deepEqual(seconds, [Math.floor(tA.getTime() / 1000), Math.floor(tB.getTime() / 1000)])

    // listSessionLogFiles 必须给出同一个答案（两条链路统计同一批文件）。
    const files = listSessionLogFiles(sessionsDir)
    assert.equal(files.length, 2)
    assert.ok(files.some((f) => f.endsWith('session.v4.jsonl.zstd')), '当前世代应是 v4')
    assert.equal(files.some((f) => f.endsWith(join('session-aaa', 'session.jsonl.zstd'))), false, '旧世代不该被列出')
  })

  check('pickCurrentGeneration 选版本号最大的，无版本号视作 0', () => {
    assert.equal(pickCurrentGeneration(['session.jsonl.zstd']), 'session.jsonl.zstd')
    assert.equal(
      pickCurrentGeneration(['session.jsonl.zstd', 'session.v3.jsonl.zstd', 'session.v4.jsonl.zstd']),
      'session.v4.jsonl.zstd'
    )
    assert.equal(pickCurrentGeneration(['session.v10.jsonl.zstd', 'session.v9.jsonl.zstd']), 'session.v10.jsonl.zstd')
    assert.equal(pickCurrentGeneration(['notes.txt']), null)
  })

  check('目录不存在 → 空数组，不抛错', () => {
    assert.deepEqual(scanSessionMtimes(join(tempRoot, 'nope')), [])
  })

  check('root 是文件 → 空数组，不抛错', () => {
    const file = join(tempRoot, 'a-file')
    writeFileSync(file, 'x')
    assert.deepEqual(scanSessionMtimes(file), [])
  })
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log('\n[7] 60 秒缓存')

check('TTL 内只扫一次，返回同一个结果对象', () => {
  let scans = 0
  let clock = at(2026, 11, 27, 15, 0)
  const reader = createActivityReader({
    root: '/unused',
    ttlMs: 60000,
    now: () => clock,
    scan: () => {
      scans++
      return [at(2026, 11, 27, 10)]
    }
  })

  const first = reader.read(26)
  const second = reader.read(26)
  assert.equal(scans, 1)
  assert.equal(first, second)
})

check('超过 TTL 重新扫描', () => {
  let scans = 0
  let clock = at(2026, 11, 27, 15, 0)
  const reader = createActivityReader({
    root: '/unused',
    ttlMs: 60000,
    now: () => clock,
    scan: () => {
      scans++
      return []
    }
  })

  reader.read(26)
  clock += 59999
  reader.read(26)
  assert.equal(scans, 1)

  clock += 1
  reader.read(26)
  assert.equal(scans, 2)
})

check('不同 weeks 各自缓存，互不污染', () => {
  let scans = 0
  const reader = createActivityReader({
    root: '/unused',
    ttlMs: 60000,
    now: () => at(2026, 11, 27, 15, 0),
    scan: () => {
      scans++
      return []
    }
  })

  const a = reader.read(1)
  const b = reader.read(26)
  assert.equal(a.weeks, 1)
  assert.equal(b.weeks, 26)
  assert.equal(scans, 2)
  assert.equal(reader.read('1'), a)
  assert.equal(scans, 2)
})

console.log('\n[8] 源码契约：不解压、不用 UTC 日期')

check('activity.mjs 不使用 toISOString 取日期', () => {
  const source = readFileSync(new URL('../lib/activity.mjs', import.meta.url), 'utf8')
  assert.equal(source.includes('toISOString'), false)
})

check('sessions.mjs 不解压 zstd', () => {
  const source = readFileSync(new URL('../lib/sessions.mjs', import.meta.url), 'utf8')
  assert.equal(/zstdDecompress|decompressSync|createDecompress/i.test(source), false)
})

check('sessions.mjs 与会话文件世代的选择由正则捕获版本号', () => {
  const source = readFileSync(new URL('../lib/sessions.mjs', import.meta.url), 'utf8')
  // 断言的是「版本号被捕获成第二个分组」，这是 pickCurrentGeneration 能比较大小的前提；
  // 单纯匹配 `session.*\.jsonl\.zstd` 无法证明版本号被解析出来。
  assert.ok(source.includes('session(\\.v(\\d+))?\\.jsonl\\.zstd'), '版本号没有被捕获成独立分组')
})

check('token-index 不自己实现世代选择（复用 sessions.mjs）', () => {
  const source = readFileSync(new URL('../lib/token-index.mjs', import.meta.url), 'utf8')
  // 两处各写一份世代选择，迟早会漂移成「mtime 按 v4 算、token 按 v3 算」。
  assert.equal(source.includes('pickCurrentGeneration'), false, 'token-index 不应自带世代选择')
  assert.equal(source.includes('\\.v(\\d+)\\.'), false, 'token-index 不应自带版本号正则')
})

if (!assertCount('verify-activity', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
