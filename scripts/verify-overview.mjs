// scripts/verify-overview.mjs — 活动概览聚合自检（npm run verify）
//
// 覆盖 lib/overview.mjs 的全部口径决策：
//   - normalizeRange：非法回退默认、数值夹最近档；
//   - 会话数 / 活跃天数：本地日口径、窗口裁剪、未来 mtime 忽略；
//   - 消息数 / Token / 活跃时段：来自 token 索引日桶（messages / hours）；
//   - 连续天数：今天未活跃不断链、跨月/跨年、最长连续独立于当前；
//   - 常用模型：窗口内按 token 排序、按日裁剪、前三名；
//   - 24 小时直方图长度契约与峰值时段选择（含并列中位）；
//   - TTL 缓存按范围分键、invalidate 后立即反映。
//
// 零依赖，直接 `node scripts/verify-overview.mjs` 运行。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  RANGE_ALL,
  RANGE_DEFAULT,
  RANGE_TODAY,
  RANGE_VALUES,
  buildOverview,
  createOverviewReader,
  modelLabel,
  normalizeRange,
  peakHoursOf,
  streakOf
} from '../lib/overview.mjs'
import { HOUR_BUCKETS } from '../lib/activity.mjs'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 32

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

const NOW = at(2026, 11, 27, 15, 32)

function dayKey(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

// 造一天的索引桶。
function day(tokens, messages, hourCounts) {
  return {
    tokens,
    input: tokens,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    calls: messages,
    messages,
    hours: hourCounts || new Array(HOUR_BUCKETS).fill(0)
  }
}

console.log('\n[1] 范围参数')

check('默认是「今天」（1）', () => {
  assert.equal(RANGE_TODAY, 1)
  assert.equal(RANGE_DEFAULT, 1)
  assert.equal(normalizeRange(undefined), 1)
  assert.equal(normalizeRange('abc'), 1)
  assert.equal(normalizeRange(''), 1)
  assert.equal(normalizeRange(NaN), 1)
  assert.equal(normalizeRange('today'), 1)
})

check('0 与负数都归到「全部」', () => {
  assert.equal(normalizeRange(0), 0)
  assert.equal(normalizeRange(-5), 0)
  assert.equal(normalizeRange('0'), 0)
  assert.equal(normalizeRange('all'), 0)
})

check('有限窗口夹到最近的一档（不含「全部」）', () => {
  assert.deepEqual(RANGE_VALUES, [1, 0, 365, 30, 7])
  assert.equal(normalizeRange('365'), 365)
  assert.equal(normalizeRange('30'), 30)
  assert.equal(normalizeRange('7'), 7)
  // 45 天最接近 30；1000 天最接近 365 —— 不能夹到「全部」，
  // 那是语义不同的另一档（不是「最接近的有限窗口」）。
  assert.equal(normalizeRange(45), 30)
  assert.equal(normalizeRange(1000), 365)
  // 1 天就是「今天」本身，不该被夹到 7 天。
  assert.equal(normalizeRange(1), 1)
  // 「今天」是语义档不是窗口长度：2 天不该被它吸走（那样会得到只含今天的数字），
  // 应落到最近的有限窗口 7 天。
  assert.equal(normalizeRange(2), 7)
  assert.equal(normalizeRange(4), 7)
  assert.equal(normalizeRange(6), 7)
})

console.log('\n[2] 会话数 / 活跃天数（mtime 口径）')

check('窗口内会话计数，窗口外忽略', () => {
  const mtimes = [
    at(2026, 11, 27, 10),
    at(2026, 11, 27, 23),
    at(2026, 11, 26, 9),
    at(2026, 5, 1, 9) // 365 天窗口之内，30 天窗口之外
  ]
  // 30 天窗口：只剩今天与昨天两条。
  const narrow = buildOverview({ mtimes, days: {}, rangeDays: 30, now: NOW })
  assert.equal(narrow.sessions, 3)
  // 365 天窗口：四条全在。
  const wide = buildOverview({ mtimes, days: {}, rangeDays: 365, now: NOW })
  assert.equal(wide.sessions, 4)
})

check('「全部」档不受窗口限制，但仍排除未来日期', () => {
  const mtimes = [
    at(2020, 1, 1, 9), // 很久以前
    at(2026, 11, 27, 10),
    at(2026, 12, 1, 10) // 未来 —— 必须排除
  ]
  const o = buildOverview({ mtimes, days: {}, rangeDays: RANGE_ALL, now: NOW })
  assert.equal(o.sessions, 2, '「全部」应包含 2020 年，但排除未来')
})

check('spanDays 是「最早数据到今天」的实际跨度', () => {
  // 2026-11-20 到 2026-11-27 = 8 天（含首尾）。
  const o = buildOverview({
    mtimes: [at(2026, 11, 20, 9), at(2026, 11, 27, 10)],
    days: {},
    rangeDays: RANGE_ALL,
    now: NOW
  })
  assert.equal(o.spanDays, 8)
})

check('没有任何数据时 spanDays 是 0', () => {
  const o = buildOverview({ mtimes: [], days: {}, rangeDays: RANGE_ALL, now: NOW })
  assert.equal(o.spanDays, 0)
})

check('未来 mtime 不计入（时钟错乱防护，与热力图一致）', () => {
  const o = buildOverview({
    mtimes: [at(2026, 12, 1, 10)],
    days: {},
    rangeDays: RANGE_ALL,
    now: NOW
  })
  assert.equal(o.sessions, 0)
})

check('活跃天数 = 有会话或有用量的日数（并集，不重复计）', () => {
  const o = buildOverview({
    mtimes: [at(2026, 11, 27, 10)],
    days: { [dayKey(2026, 11, 27)]: day(1000, 2) },
    rangeDays: 30,
    now: NOW
  })
  assert.equal(o.activeDays, 1)
})

console.log('\n[3] 消息数 / Token / 活跃时段（token 索引口径）')

check('消息与 Token 跨天累加，只看窗口内', () => {
  const days = {
    [dayKey(2026, 11, 27)]: day(100, 3),
    [dayKey(2026, 11, 26)]: day(200, 4),
    [dayKey(2026, 7, 1)]: day(999, 99)
  }
  const o = buildOverview({ mtimes: [], days, rangeDays: 30, now: NOW })
  assert.equal(o.messages, 7)
  assert.equal(o.tokens, 300)
})

check('活跃时段按 hours[24] 聚合，取峰值小时', () => {
  const hours = new Array(HOUR_BUCKETS).fill(0)
  hours[9] = 5
  hours[17] = 9
  const days = { [dayKey(2026, 11, 27)]: day(100, 14, hours) }
  const o = buildOverview({ mtimes: [], days, rangeDays: 30, now: NOW })
  assert.equal(o.peakHour, '17:00')
})

check('多日直方图相加后再取峰', () => {
  const a = new Array(HOUR_BUCKETS).fill(0)
  const b = new Array(HOUR_BUCKETS).fill(0)
  a[10] = 4
  b[10] = 3
  b[18] = 6
  const days = {
    [dayKey(2026, 11, 27)]: day(100, 4, a),
    [dayKey(2026, 11, 26)]: day(100, 6, b)
  }
  const o = buildOverview({ mtimes: [], days, rangeDays: 30, now: NOW })
  // 10 点：4+3=7；18 点：6。相加后峰值是 10 点（单日看 18 点最高，正是要防的误判）。
  assert.equal(o.peakHour, '10:00')
})

check('hours 长度不对的日桶被安全跳过（跨版本索引兼容）', () => {
  const days = { [dayKey(2026, 11, 27)]: { ...day(100, 2), hours: [1, 2, 3] } }
  const o = buildOverview({ mtimes: [], days, rangeDays: 30, now: NOW })
  assert.equal(o.tokens, 100)
  assert.equal(o.messages, 2)
  assert.equal(o.peakHour, null)
  assert.equal(o.hours.length, HOUR_BUCKETS)
})

check('空数据时峰值时段是 null，活跃天数 0', () => {
  const o = buildOverview({ mtimes: [], days: {}, rangeDays: 7, now: NOW })
  assert.equal(o.peakHour, null)
  assert.equal(o.activeDays, 0)
  assert.equal(o.currentStreak, 0)
})

console.log('\n[4] 连续天数')

check('今天活跃：从今天往前数', () => {
  const keys = [dayKey(2026, 11, 27), dayKey(2026, 11, 26), dayKey(2026, 11, 25)]
  assert.deepEqual(streakOf(keys, dayKey(2026, 11, 27)), { current: 3, longest: 3 })
})

check('今天不活跃不断链：当前连续归 0，最长仍数到昨天', () => {
  const keys = [dayKey(2026, 11, 26), dayKey(2026, 11, 25)]
  const s = streakOf(keys, dayKey(2026, 11, 27))
  assert.equal(s.current, 0)
  assert.equal(s.longest, 2)
})

check('跨月连续', () => {
  const keys = [dayKey(2026, 12, 1), dayKey(2026, 11, 30), dayKey(2026, 11, 29)]
  const s = streakOf(keys, dayKey(2026, 12, 1))
  assert.equal(s.current, 3)
})

check('断档后最长连续取较早那段', () => {
  const keys = [
    dayKey(2026, 11, 27), dayKey(2026, 11, 26),
    dayKey(2026, 11, 20), dayKey(2026, 11, 19), dayKey(2026, 11, 18), dayKey(2026, 11, 17)
  ]
  const s = streakOf(keys, dayKey(2026, 11, 27))
  assert.equal(s.current, 2)
  assert.equal(s.longest, 4)
})

check('streak 与 buildOverview 联动（索引日 + 会话日并集）', () => {
  const o = buildOverview({
    mtimes: [at(2026, 11, 25, 10)],
    days: {
      [dayKey(2026, 11, 27)]: day(10, 1),
      [dayKey(2026, 11, 26)]: day(10, 1)
    },
    rangeDays: 30,
    now: NOW
  })
  assert.deepEqual([o.currentStreak, o.longestStreak], [3, 3])
})

check('连续天数跨窗口：切到「今天」档不会把 streak 压成 1', () => {
  // 连续天数是多日概念。如果按窗口截断，「今天」档下它恒为 1，
  // 而卡上「当前连续 1 天」对连续活跃了 3 天的人是错的。
  const days = {
    [dayKey(2026, 11, 27)]: day(10, 1),
    [dayKey(2026, 11, 26)]: day(10, 1),
    [dayKey(2026, 11, 25)]: day(10, 1)
  }
  const today = buildOverview({ mtimes: [], days, rangeDays: RANGE_TODAY, now: NOW })
  assert.deepEqual([today.currentStreak, today.longestStreak], [3, 3], '「今天」档的 streak 被窗口截断了')
  // 但窗口内的数字（会话 / 消息 / Token）必须只算今天。
  assert.equal(today.messages, 1, '「今天」档不该把前两天的消息算进来')
  assert.equal(today.activeDays, 1, '「今天」档的活跃天数应为 1')
})

check('「今天」档只统计今天：mtime 与 token 两侧都过滤', () => {
  const o = buildOverview({
    mtimes: [at(2026, 11, 27, 9), at(2026, 11, 26, 9)],
    days: { [dayKey(2026, 11, 27)]: day(100, 2), [dayKey(2026, 11, 26)]: day(999, 9) },
    rangeDays: RANGE_TODAY,
    now: NOW
  })
  assert.equal(o.sessions, 1, '昨天开的会话不该算进「今天」')
  assert.equal(o.messages, 2)
  assert.equal(o.tokens, 100)
  assert.equal(o.range, RANGE_TODAY)
})

console.log('\n[5] 常用模型')

check('按窗口内累计 token 排序，取前三', () => {
  const models = {
    'a/model-x': { days: { [dayKey(2026, 11, 27)]: { tokens: 100, messages: 1 } } },
    'b/model-y': { days: { [dayKey(2026, 11, 26)]: { tokens: 500, messages: 2 } } },
    'c/model-z': { days: { [dayKey(2026, 11, 25)]: { tokens: 300, messages: 3 } } },
    'd/model-w': { days: { [dayKey(2026, 11, 24)]: { tokens: 200, messages: 4 } } }
  }
  const o = buildOverview({ mtimes: [], days: {}, models, rangeDays: 30, now: NOW })
  assert.deepEqual(o.topModels.map((m) => m.model), ['b/model-y', 'c/model-z', 'd/model-w'])
  assert.equal(o.topModels[0].tokens, 500)
})

check('窗口外的模型日不计入', () => {
  const models = {
    'a/x': { days: { [dayKey(2026, 11, 27)]: { tokens: 100, messages: 1 }, [dayKey(2025, 11, 1)]: { tokens: 99999, messages: 9 } } }
  }
  // 30 天窗口：只算最近的 100。
  const narrow = buildOverview({ mtimes: [], days: {}, models, rangeDays: 30, now: NOW })
  assert.equal(narrow.topModels[0].tokens, 100)
  // 「全部」档：两段都算进去（99999 + 100）。
  const all = buildOverview({ mtimes: [], days: {}, models, rangeDays: RANGE_ALL, now: NOW })
  assert.equal(all.topModels[0].tokens, 100099)
})

check('modelLabel 组装 provider/model，缺段回退', () => {
  assert.equal(modelLabel('prov', 'model'), 'prov/model')
  assert.equal(modelLabel('', 'model'), 'model')
  assert.equal(modelLabel('prov', ''), 'prov')
  assert.equal(modelLabel('', ''), '')
})

console.log('\n[6] 峰值时段的并列选择')

check('并列峰值取中间桶', () => {
  const hours = new Array(HOUR_BUCKETS).fill(0)
  hours[2] = 5
  hours[10] = 5
  hours[20] = 5
  assert.equal(peakHoursOf(hours).hour, 10)
})

check('全零 / 非法输入返回 null', () => {
  assert.equal(peakHoursOf(new Array(HOUR_BUCKETS).fill(0)), null)
  assert.equal(peakHoursOf([]), null)
  assert.equal(peakHoursOf(undefined), null)
})

console.log('\n[7] TTL 读取器')

check('TTL 内同范围只算一次；不同范围各自缓存', () => {
  let scans = 0
  let clock = NOW
  const reader = createOverviewReader({
    ttlMs: 60000,
    now: () => clock,
    scan: () => {
      scans++
      return []
    }
  })
  const a = reader.read(30)
  const a2 = reader.read(30)
  assert.equal(a, a2)
  assert.equal(scans, 1)
  const b = reader.read(7)
  assert.equal(b.range, 7)
  assert.equal(scans, 2)
})

check('invalidate 后立即重算（索引补数据时宿主调用）', () => {
  let scans = 0
  let scanResult = []
  const reader = createOverviewReader({
    ttlMs: 60000,
    now: () => NOW,
    scan: () => {
      scans++
      return scanResult
    }
  })
  const before = reader.read(30)
  assert.equal(before.sessions, 0)
  scanResult = [at(2026, 11, 27, 10)]
  reader.invalidate()
  const after = reader.read(30)
  assert.equal(after.sessions, 1)
  assert.equal(scans, 2)
})

check('非法范围参数在读取器里同样回退', () => {
  const reader = createOverviewReader({ now: () => NOW })
  assert.equal(reader.read('nonsense').range, RANGE_DEFAULT)
})

console.log('\n[8] 源码契约')

check('overview.mjs 不解压 zstd、不用 UTC 日期', () => {
  const source = readFileSync(new URL('../lib/overview.mjs', import.meta.url), 'utf8')
  assert.equal(/zstd|decompress/i.test(source), false)
  assert.equal(source.includes('toISOString'), false)
})

check('直方图桶数只有一个定义点（activity.mjs 的 HOUR_BUCKETS）', () => {
  const activity = readFileSync(new URL('../lib/activity.mjs', import.meta.url), 'utf8')
  const overview = readFileSync(new URL('../lib/overview.mjs', import.meta.url), 'utf8')
  const tokenIndex = readFileSync(new URL('../lib/token-index.mjs', import.meta.url), 'utf8')
  assert.ok(activity.includes('export const HOUR_BUCKETS = 24'))
  // overview 与 token-index 必须从 activity 导入，不允许再写一个 24。
  assert.equal(overview.includes('HOUR_BUCKETS = 24'), false)
  assert.equal(tokenIndex.includes('HOUR_BUCKETS = 24'), false)
})

check('概览接口与两条既有路由并列注册（每条 path 只注册一次）', () => {
  const source = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
  for (const route of ['/api/pulse/activity', '/api/pulse/overview', '/api/pulse/config']) {
    // 只数 `path: '<route>'` 这种注册语句：注释里提到路径不算注册。
    const matches = source.split(`path: '${route}'`).length - 1
    assert.equal(matches, 1, `${route} 的注册次数是 ${matches}`)
  }
})

if (!assertCount('verify-overview', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
