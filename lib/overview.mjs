// lib/overview.mjs — 活动概览聚合（纯函数 + TTL 读取器）
//
// 参照 Qoder 首页「活动概览」的指标集合：会话数 / 消息数 / 总 Token / 活跃天数 /
// 当前连续 / 最长连续 / 活跃时段 / 常用模型。所有数字只从三种已有输入推导：
//
//   1. 会话 mtime 列表（会话数 / 活跃天数 / 连续天数，与热力图完全同源同口径）；
//   2. token 索引的按天桶（消息数 / Token 总量 / 活跃时段，索引本身已按本地日历日归集）；
//   3. 索引的按模型桶（常用模型 —— 取自 assistant/message 的 message.source，
//      实测每条结算事件都带 kind:'model' + provider/model；request/header 只记录
//      请求配置，一轮重试/换模型后可能与实际结算模型不一致，故不采用）。
//
// 时间范围（183 / 30 / 7 天）只影响「今天往前数多少个本地日历日」，与热力图的
// 「周一对齐网格」无关 —— 概览是总数视角，不需要对齐到周。

import { HOUR_BUCKETS, addDays, localDateKey, startOfLocalDay } from './activity.mjs'
import { bookComparison } from './books.mjs'

// 时间范围选项（天数）。
//
// 0 是哨兵值，表示「全部」—— 不限窗口。1 表示「今天」—— 只看今天一个本地日历日。
//
// 为什么默认「今天」：打开新会话时最想先知道的是「我今天干了多少」，而不是
// 「我这辈子一共干了多少」。历史总量放在「全部」里，需要时切过去看。
//
// 365 那一档与下方热力图的一年网格对齐，需要横向对照时用。
export const RANGE_ALL = 0
export const RANGE_TODAY = 1
export const RANGE_VALUES = [RANGE_TODAY, RANGE_ALL, 365, 30, 7]
export const RANGE_DEFAULT = RANGE_TODAY

// 查询参数 → 合法范围。非法值回退默认；数值夹到最近的一档（展示参数不报错，
// 与 normalizeWeeks 的取舍一致）。
//
// 注意：'all' / 'today' 是显式字符串入口，因为客户端把这两档作为文字传下来；
// Number('all') 是 NaN，不能只靠数值分支。
export function normalizeRange(raw) {
  if (raw === 'all') return RANGE_ALL
  if (raw === 'today') return RANGE_TODAY
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw
  if (typeof value !== 'number' || !Number.isFinite(value)) return RANGE_DEFAULT
  const days = Math.trunc(value)
  // 0 与负数都归到「全部」：'?range=0' 想表达的显然是「不要窗口」。
  if (days <= 0) return RANGE_ALL
  // 在有限档里找最近的一档。「全部」不参与比较 —— 它是语义不同的另一档
  // （不是「最接近的有限窗口」），混进来会让 3 天之类的输入跳到「全部」。
  //
  // 「今天」（1 天）只在输入确实是 1 时命中，不参与「最近一档」的竞争：
  // 它是语义档而不是窗口长度。否则输入 2 天会被夹到「今天」（|2-1|=1 < |2-7|=5），
  // 一个想看「最近两天」的人会得到只含今天的数字。
  if (days === RANGE_TODAY) return RANGE_TODAY
  let best = null
  let bestDelta = Infinity
  for (const candidate of RANGE_VALUES) {
    if (candidate === RANGE_ALL || candidate === RANGE_TODAY) continue
    const delta = Math.abs(days - candidate)
    if (delta < bestDelta) {
      best = candidate
      bestDelta = delta
    }
  }
  return best === null ? RANGE_DEFAULT : best
}

// 模型展示名："provider/model"（与 request/context、设置页的路由文案同构）。
// 空段回退另一段；两者都缺时不产生条目。
export function modelLabel(provider, model) {
  const p = typeof provider === 'string' ? provider.trim() : ''
  const m = typeof model === 'string' ? model.trim() : ''
  if (p && m) return `${p}/${m}`
  return p || m
}

function parseLocalDate(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function diffDays(fromKey, toKey) {
  const a = parseLocalDate(fromKey).getTime()
  const b = parseLocalDate(toKey).getTime()
  return Math.round((b - a) / 86400000)
}

// 连续天数：从今天（或昨天）往前数连续活跃的本地日历日。
//
// 「今天还没活跃」不断链 —— 连续记录指的是昨天为止的连续，今天结束后自然续上；
// 这与常见 streak 统计的语义一致。严格按日历日差值步进（addDays），跨夏令时不漂移。
export function streakOf(activeKeys, todayKey) {
  const set = new Set(activeKeys)
  const countBack = (startKey) => {
    let cursor = parseLocalDate(startKey).getTime()
    let streak = 0
    for (;;) {
      const key = localDateKey(cursor)
      if (!set.has(key)) break
      streak += 1
      cursor = addDays(cursor, -1)
    }
    return streak
  }

  const current = countBack(todayKey)
  // 今天不活跃时，当前连续为 0，但最长连续仍要能看到「到昨天为止」的那一段。
  const yesterdayKey = localDateKey(addDays(parseLocalDate(todayKey).getTime(), -1))
  let longest = current > 0 ? current : countBack(yesterdayKey)

  // 最长连续：扫全部活跃日。活跃日远少于窗口天数（数百 vs 数千），
  // 逐段合并是 O(活跃日数)，不必再按窗口截一遍。
  let run = 0
  let previous = null
  for (const key of [...set].sort()) {
    if (previous !== null && diffDays(previous, key) === 1) run += 1
    else run = 1
    if (run > longest) longest = run
    previous = key
  }

  return { current, longest }
}

// 活跃时段：24 小时直方图 → 「HH:00」峰值区间。
// 直方图权重用消息数 —— token 量会被长上下文轮次拉偏（凌晨挂一个大任务会盖过
// 白天几十次短问答），消息数更接近「人在什么时间用」。
export function peakHoursOf(hours) {
  const list = Array.isArray(hours) ? hours : []
  const max = list.reduce((m, v) => (typeof v === 'number' && Number.isFinite(v) && v > m ? v : m), 0)
  if (max <= 0) return null
  const atPeak = []
  for (let i = 0; i < list.length; i++) {
    if (list[i] === max) atPeak.push(i)
  }
  // 多个并列峰值取中间的桶，而不是永远取第一个：凌晨 0 点与上午 10 点并列时，
  // 取中间更符合直觉。
  const mid = Math.floor((atPeak.length - 1) / 2)
  const hour = atPeak[mid]
  return { hour, label: `${String(hour).padStart(2, '0')}:00` }
}

function dayTotal(day) {
  return day && typeof day.tokens === 'number' && Number.isFinite(day.tokens) ? day.tokens : 0
}

function dayMessages(day) {
  return day && typeof day.messages === 'number' && Number.isFinite(day.messages) ? day.messages : 0
}

// 「新内容」口径：input（未缓存读入）+ output（生成）。
// 不含 cacheRead（重复读上下文）与 cacheWrite（写缓存，实测为 0）。
function dayFresh(day) {
  if (!day) return 0
  const input = typeof day.input === 'number' && Number.isFinite(day.input) ? day.input : 0
  const output = typeof day.output === 'number' && Number.isFinite(day.output) ? day.output : 0
  return input + output
}

/**
 * 聚合活动概览。
 *
 * @param {object} options
 * @param {number[]} options.mtimes 每个会话一个 mtime（毫秒），与热力图同源
 * @param {Object<string, object>} options.days 'YYYY-MM-DD' → token 索引日桶
 * @param {Object<string, object>} [options.models] 模型 → { days: {'YYYY-MM-DD': {tokens, messages}} }
 * @param {number} [options.rangeDays] 时间范围（本地日历日数）；0 表示不限窗口
 * @param {number} [options.now] 当前时刻（毫秒），测试注入
 */
export function buildOverview({ mtimes, days, models = null, rangeDays = RANGE_DEFAULT, now = Date.now() } = {}) {
  const range = normalizeRange(rangeDays)
  const today = startOfLocalDay(now)
  const todayKey = localDateKey(today)
  // 只有有限窗口才需要起点；「全部」时 firstKey 为 null，inRange 退化成
  // 「不晚于今天」（未来日期仍然排除 —— 时钟错乱不该把明天的量算进来）。
  // 「今天」档就是 range=1，起点即今天本身，公式无需特例。
  const firstKey = range === RANGE_ALL ? null : localDateKey(addDays(today, -(range - 1)))

  const inRange = (key) => key <= todayKey && (firstKey === null || key >= firstKey)

  // —— 会话侧：mtime 分天计数（与 buildActivity 相同的本地日口径）——
  const sessionsByDate = new Map()
  for (const ms of Array.isArray(mtimes) ? mtimes : []) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) continue
    const key = localDateKey(ms)
    if (!inRange(key)) continue
    sessionsByDate.set(key, (sessionsByDate.get(key) || 0) + 1)
  }
  const sessionTotal = [...sessionsByDate.values()].reduce((a, b) => a + b, 0)

  // —— token 索引侧 ——
  //
  // 两个口径同时累计，因为它们的含义差别很大：
  //   tokenTotal —— 全部 token（含 cacheRead）。这就是卡上「总 Token」显示的数，
  //                 也是计费口径。
  //   freshTotal —— 只算 input + output（真正读入的新内容 + 模型生成的），
  //                 不含 cacheRead。cacheRead 是同一段上下文被反复读，
  //                 重度用户这里能占到 96%，把它算进「读了多少书」是失真的。
  // 「≈ N 部书」用 freshTotal。
  let messageTotal = 0
  let tokenTotal = 0
  let freshTotal = 0
  const hours = new Array(HOUR_BUCKETS).fill(0)
  const activeKeys = new Set()
  // 连续天数是**跨窗口**的指标：它描述「活跃这个行为连续了几天」，本身就是多日概念。
  // 如果按窗口截断，「今天」档下它恒为 1、「7 天」档下最多 7，两个数字都失去意义。
  // 所以单独收一份全历史活跃日（仍然排除未来日期），streak 只用它算。
  const allActiveKeys = new Set()
  for (const [key, day] of Object.entries(days && typeof days === 'object' ? days : {})) {
    if (key > todayKey) continue
    const tokens = dayTotal(day)
    const messages = dayMessages(day)
    if (tokens <= 0 && messages <= 0) continue
    allActiveKeys.add(key)
    if (!inRange(key)) continue
    activeKeys.add(key)
    tokenTotal += tokens
    messageTotal += messages
    freshTotal += dayFresh(day)
    const perHour = day && Array.isArray(day.hours) ? day.hours : null
    if (perHour && perHour.length === HOUR_BUCKETS) {
      for (let h = 0; h < HOUR_BUCKETS; h++) {
        const v = perHour[h]
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) hours[h] += v
      }
    }
  }
  // mtime 落在窗口里的会话日也计入「活跃天数」：只看消息侧会把
  // 「开过会但没有任何用量结算」的日子漏掉。全历史那份同理。
  for (const key of sessionsByDate.keys()) {
    activeKeys.add(key)
    allActiveKeys.add(key)
  }

  // —— 常用模型（窗口内按累计 token 排序）——
  // 模型桶的日条目是 { tokens, messages } 对象（与索引日桶同形），不是裸数字。
  const topModels = []
  for (const [label, entry] of Object.entries(models && typeof models === 'object' ? models : {})) {
    let value = 0
    if (entry && typeof entry === 'object' && entry.days && typeof entry.days === 'object') {
      for (const [key, dayEntry] of Object.entries(entry.days)) {
        if (!inRange(key)) continue
        const tokens = dayEntry && typeof dayEntry === 'object' ? dayEntry.tokens : dayEntry
        if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0) value += tokens
      }
    } else if (typeof entry === 'number' && Number.isFinite(entry)) {
      value = entry
    }
    if (value <= 0) continue
    topModels.push({ model: label, tokens: value })
  }
  topModels.sort((a, b) => b.tokens - a.tokens)
  const modelTotal = topModels.reduce((sum, m) => sum + m.tokens, 0)

  const { current, longest } = streakOf(allActiveKeys, todayKey)
  const peak = peakHoursOf(hours)

  // 窗口的「实际跨度」：从最早一条数据到今天的天数。客户端在「全部」档用它
  // 替换掉「N 天」文案 —— 说「全部」比说「共 482 天」更准确，但把跨度放在
  // 说明行里能让人知道这批数据有多长。
  const earliest = earliestKey(allActiveKeys, sessionsByDate)

  return {
    range,
    today: todayKey,
    // 实际覆盖天数（含今天）。没有任何数据时是 0。
    spanDays: earliest === null ? 0 : diffDays(earliest, todayKey) + 1,
    sessions: sessionTotal,
    messages: messageTotal,
    tokens: tokenTotal,
    // 「新内容」token（input + output，不含 cacheRead）。「≈ N 部书」用它换算。
    freshTokens: freshTotal,
    activeDays: activeKeys.size,
    currentStreak: current,
    longestStreak: longest,
    peakHour: peak ? peak.label : null,
    topModels: topModels.slice(0, 3),
    modelTotal,
    hours,
    // 「≈ N 部《书名》」的结构化结果。文案模板由客户端词典提供（8 语言），
    // 书名保持原文 —— 专有名词不翻译。没有用量时为 null。
    books: bookComparison(freshTotal)
  }
}

// 活跃日里最早的那一天（'YYYY-MM-DD' 字典序即时间序）。
function earliestKey(activeKeys, sessionsByDate) {
  let earliest = null
  for (const key of activeKeys.keys ? activeKeys.keys() : activeKeys) {
    if (earliest === null || key < earliest) earliest = key
  }
  for (const key of sessionsByDate.keys()) {
    if (earliest === null || key < earliest) earliest = key
  }
  return earliest
}

// 带 TTL 的读取器（与 createActivityReader 同构）：缓存键按范围分开，
// token 索引补进数据后由宿主调 invalidate()。
export function createOverviewReader({
  ttlMs = 60000,
  now = Date.now,
  scan = () => [],
  tokenDays = () => ({}),
  tokenModels = () => ({})
} = {}) {
  const cache = new Map()

  return {
    read(rawRange) {
      const range = normalizeRange(rawRange)
      const at = now()
      const hit = cache.get(range)
      if (hit && at - hit.at < ttlMs) return hit.payload

      const payload = {
        ok: true,
        ...buildOverview({
          mtimes: scan(),
          days: tokenDays(),
          models: tokenModels(),
          rangeDays: range,
          now: at
        })
      }
      cache.set(range, { at, payload })
      return payload
    },
    /** 丢弃缓存。token 索引补完数据后需要立刻反映出来，不能等 60 秒。 */
    invalidate() {
      cache.clear()
    }
  }
}
