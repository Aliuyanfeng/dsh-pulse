// lib/activity.mjs — 活跃度聚合（纯函数 + 一个带 TTL 的读取器）
//
// 这是本插件唯一有算法的地方，也是最容易写错的地方：**按天聚合必须用本地时区**。
//
// 为什么不能用「ISO 字符串前 10 位」当日期：mtime 是一个 UTC 时刻，而用户理解的
// 「今天」是本地日历日。北京时间 UTC+8 的 00:30，UTC 日期还是前一天 —— 用 UTC
// 切片会让每天 0:00–8:00 的会话记到昨天，热力图整体偏一格。
//
// 因此本模块只做两件事，且都只依赖 Number / Date：
//   1. 把一组 mtime 映射到「本地日历日」，按周对齐成 7 行 × N 列的数据；
//   2. 把每天的数值分成 5 档（0 / 1 / 2 / 3 / 4）。
//
// 扫描文件系统不在这里（见 lib/sessions.mjs），token 归集也不在这里
// （见 lib/token-index.mjs）。这样聚合函数可以在测试里用任意时间戳直接驱动，
// 不需要造目录、也不受运行机器时区以外的东西影响。

import { scanSessionMtimes } from './sessions.mjs'

// 默认 53 周 ≈ 一年（与 Qoder 首页热力图一致）。上限也是 53 周，是为了让 `?weeks=99999` 这种输入
// 不会生成一张几十万格的网格把浏览器拖死。
export const WEEKS_DEFAULT = 53
export const WEEKS_MIN = 1
export const WEEKS_MAX = 53

// 档位数量：0（无活动）+ 4 个非零档。客户端图例按这个数字渲染。
export const LEVEL_COUNT = 5

// 活动概览「活跃时段」直方图的桶数：24 个小时桶（本地时间 0–23 点）。
// token 索引按它落桶，概览聚合按它读取 —— 两边的数组长度契约由这一个常量钉住。
export const HOUR_BUCKETS = 24

const DAYS_PER_WEEK = 7

function pad2(n) {
  return n < 10 ? `0${n}` : String(n)
}

// 本地日历日的起点（当天 00:00 的本地时刻）。
//
// 用 Date 构造器而不是「时间戳 - 时间戳 % 86400000」：后者在夏令时切换日会偏一小时，
// 而且 86400000 只是「通常」一天的长度。
export function startOfLocalDay(ms) {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

// 本地日历日 → `YYYY-MM-DD`。
//
// 这个字符串同时用于分组键与接口输出，所以必须稳定、可按字典序比较
// （客户端用 `date > today` 判断未来格子）。
export function localDateKey(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// UTC 时刻 → 本地小时（0–23）。活动概览的「活跃时段」直方图按它归集，
// 与按天聚合同样的理由：必须用本地时间，不能用 UTC 小时。
export function localHourOfDay(ms) {
  return new Date(ms).getHours()
}

// 按**日历**加减天数（保持本地 00:00，跨夏令时也不会漂移一小时）。
export function addDays(ms, n) {
  const d = new Date(ms)
  d.setDate(d.getDate() + n)
  return d.getTime()
}

// 会话数 → 档位。
//
// 分级：0 / 1-2 / 3-5 / 6-9 / 10+。
// 边界取闭区间：2 仍是第 1 档，3 才进第 2 档 —— 与图例的「1-2 / 3-5」一致。
export function bucketOf(count) {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return 0
  if (count <= 2) return 1
  if (count <= 5) return 2
  if (count <= 9) return 3
  return 4
}

// 查询参数 → 合法周数。非法输入回退默认值，超范围夹取（而不是报错）：
// 这是展示参数，夹取的结果用户能理解；让整个热力图因为 `?weeks=abc` 变空才是坏体验。
export function normalizeWeeks(raw) {
  let value = raw
  if (typeof value === 'string') {
    if (value.trim() === '') return WEEKS_DEFAULT
    value = Number(value)
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return WEEKS_DEFAULT
  return Math.min(Math.max(Math.trunc(value), WEEKS_MIN), WEEKS_MAX)
}

// 两个指标：会话数（按 mtime 计数）与 token 用量（按日志内的 usage 归集）。
// 客户端用同一张网格切换展示，所以两者的布局必须完全一致。
export const METRIC_SESSIONS = 'sessions'
export const METRIC_TOKENS = 'tokens'
export const METRICS = [METRIC_SESSIONS, METRIC_TOKENS]

// 查询参数 → 合法指标。非法值回退会话数：这是默认视图，也是成本最低的那个。
export function normalizeMetric(raw) {
  return raw === METRIC_TOKENS ? METRIC_TOKENS : METRIC_SESSIONS
}

// token 分档阈值（含下界，单位：token/天）。
//
// 这组数字不是拍的：用真实会话日志标定过。按 10 倍递增（1M/10M/100M/1G）分档时，
// 53 个有数据的日子里有 23 天落在最高档，四档形同虚设；换成下面这组之后分布是
// 9 / 9 / 14 / 21，四档都能用上。
//
// 为什么分档必然要标定：单日 token 用量的分布跨越三个数量级，而且随使用强度整体
// 平移（重度 agent 用户的「普通一天」就是别人的「峰值一天」）。等距分档一定失真，
// 固定阈值只能对某一类用户最优。
export const TOKEN_THRESHOLDS = [10_000_000, 50_000_000, 150_000_000, 500_000_000]

// token 数 → 档位（0 = 无用量）。
export function tokenBucketOf(tokens) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return 0
  let level = 1
  for (const threshold of TOKEN_THRESHOLDS) {
    if (tokens >= threshold) level += 1
  }
  // 阈值有 4 个，最多到第 5 档；这里夹到 LEVEL_COUNT - 1，保证与 CSS 的档位数一致。
  return Math.min(level, LEVEL_COUNT - 1)
}

// 把一组 mtime 聚合成 7 行 × weeks 列的数据。
//
// 布局契约（客户端直接按数组顺序渲染，不再做行列换算）：
//   - 每列一周，**周一在每列第一行**，周日最后一行；
//   - 最后一列是本周（可能还没过完），未来日期照样返回，count = 0；
//   - 数组顺序 = 从第一列周一逐列向后 —— CSS grid 用 `grid-auto-flow: column`
//     配合 `grid-template-rows: repeat(7, …)` 即可正确落位。
//
// 返回的 `today` 让客户端不用自己算日期就能把未来格子渲染成透明占位。
//
// tokenByDate（可选）是 'YYYY-MM-DD' → 当日 token 总量。两个指标共用同一个日期轴，
// 客户端切换时网格位置不动 —— 这是「同一张网格换色标」能成立的前提。
export function buildActivity(mtimes, options = {}) {
  const weeks = options.weeks === undefined ? WEEKS_DEFAULT : options.weeks
  const now = options.now === undefined ? Date.now() : options.now
  const tokenByDate = options.tokenByDate === undefined ? null : options.tokenByDate
  const w = normalizeWeeks(weeks)

  // 先按本地日期分组。同一会话目录里多个版本文件只应算一次 —— 这一步由
  // sessions.mjs 保证（每个会话目录只贡献一个 mtime）。
  const counts = new Map()
  for (const ms of Array.isArray(mtimes) ? mtimes : []) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) continue
    const key = localDateKey(ms)
    counts.set(key, (counts.get(key) || 0) + 1)
  }

  const today = startOfLocalDay(now)
  const todayKey = localDateKey(today)
  // getDay(): 周日 0 … 周六 6；+6 % 7 换成「周一 0」。
  const dow = (new Date(today).getDay() + 6) % 7
  const thisMonday = addDays(today, -dow)
  const firstMonday = addDays(thisMonday, -(w - 1) * DAYS_PER_WEEK)

  const days = []
  let max = 0
  let total = 0
  let tokenMax = 0
  let tokenTotal = 0
  for (let i = 0; i < w * DAYS_PER_WEEK; i++) {
    const ts = addDays(firstMonday, i)
    const date = localDateKey(ts)
    const future = date > todayKey
    // 未来的日期即使文件 mtime 因为系统时钟错乱而落在未来，也算 0：
    // 热力图的横轴是「已过去的日子」，不该出现「明天已经有 3 个会话」。
    const count = future ? 0 : counts.get(date) || 0
    // token 同理：未来日期不取用，避免时钟错乱时把明天的用量画出来。
    const tokens = future || tokenByDate === null ? 0 : (tokenByDate[date] || 0)
    if (count > max) max = count
    if (tokens > tokenMax) tokenMax = tokens
    total += count
    tokenTotal += tokens
    days.push({
      date,
      count,
      level: bucketOf(count),
      tokens,
      tokenLevel: tokenBucketOf(tokens)
    })
  }

  return {
    weeks: w,
    days,
    max,
    total,
    today: todayKey,
    tokenMax,
    tokenTotal
  }
}

// 带 60 秒缓存的读取器。
//
// 为什么需要缓存：热力图挂在会话欢迎页，每次新开会话都会挂载一次；不缓存的话
// 用户每点一次「新会话」就扫一遍磁盘（几百个目录、上千次 stat）。60 秒足够短，
// 用户刚结束一轮对话再回首页时，当天的格子还是热的。
//
// 缓存键按 weeks 分开：不同窗口长度是不同的结果，不能互相污染。
// 扫描函数与 token 取数都可注入，测试里不需要真的碰磁盘。
export function createActivityReader({
  root,
  ttlMs = 60000,
  now = Date.now,
  scan = scanSessionMtimes,
  tokenDays = () => null
} = {}) {
  const cache = new Map()

  return {
    read(rawWeeks) {
      const weeks = normalizeWeeks(rawWeeks)
      const at = now()
      const hit = cache.get(weeks)
      if (hit && at - hit.at < ttlMs) return hit.payload

      const payload = {
        ok: true,
        ...buildActivity(scan(root), { weeks, now: at, tokenByDate: tokenDays() })
      }
      cache.set(weeks, { at, payload })
      return payload
    },
    /** 丢弃缓存。token 索引补完数据后需要立刻反映出来，不能等 60 秒。 */
    invalidate() {
      cache.clear()
    }
  }
}
