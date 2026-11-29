// lib/token-index.mjs — 按天聚合的 token 用量索引（增量、可续、可测）
//
// 为什么需要这个模块：会话活跃度只要文件的 mtime（毫秒级），而 token 用量在会话
// 日志**内部**——必须解压 zstd 帧才能读到。本机实测：151 个会话、276 MB 压缩数据、
// 200457 个 zstd 帧、解压后 1.17 GB，冷扫一次约 20 秒。
//
// 因此本模块的核心不是「怎么算」，而是「怎么只算一次」：
//
//   ① **按帧续读**：会话日志是拼接的 zstd 帧容器（见 lib/zstd-frames.mjs），追加
//      写入只会往后长。索引记录每个文件已消费到哪个字节偏移，下次只解压新增的帧。
//      一个已经索引过的文件，重新进入首页的成本 ≈ 一次 stat。
//   ② **落盘**：索引存在 <DSH_HOME>/pulse-overview-token-index.json，进程重启不必重扫。
//   ③ **让出事件循环**：解压是同步 CPU 密集操作，单帧最大可能上百毫秒。分片入口
//      在批次之间 await，避免把宿主的整个 GUI 卡住。
//
// 聚合口径与宿主一致。宿主的权威定义在
// packages/llm/token-meter/src/usage-projection.ts：
//   - 只有 `assistant/message` / `assistant/attempt` 事件贡献用量；
//   - 用量取 `data.usage`，没有则取 `data.stream` 里**最后一个** type:'usage' 分片；
//   - `llm/retry-started` 会清掉同 turn/step 的「上一次采样」；
//   - 同一 turn/step 的重复结算**替换**而不是累加。
// 照抄这套规则是本模块唯一能对齐宿主数字的方式：直接累加所有 type:'usage' 分片会
// 把流式增量重复计一遍（实测某个会话会从 18.6M 虚增到 1.9B）。
//
// 唯一与宿主不同的地方：宿主只维护总量，这里还要按**本地日历日**归集，所以在替换
// 采样时要把上一次的桶从它原来所属的那一天扣掉。
//
// v2 额外归集三样概览需要的维度（口径同样只认 usage 结算事件）：
//   - messages：每天结算的消息数（= 消息数指标）；
//   - hours[24]：按本地小时的结算次数直方图（= 活跃时段）；
//   - models：'provider/model' → 按日 tokens（= 常用模型）。模型取自
//     assistant/message 的 message.source（kind:'model'，实测每条结算都带）；
//     request/header 是请求配置，重试/换模型后与结算不一致，故不采用。

import { readFileSync, statSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { HOUR_BUCKETS, localDateKey, localHourOfDay } from './activity.mjs'
import { scanZstdFrames } from './zstd-frames.mjs'

// 索引文件的格式版本。改动存储结构时递增，读到旧版本直接丢弃重建。
// v2：日桶新增 messages / hours（24 桶），新增按模型的按日桶（models）。
export const INDEX_VERSION = 2
// 常用模型列表长度（客户端只展示前三名，这里留一点余量）。
export const MODEL_LIMIT = 8

// 每批解压多少帧后让出一次事件循环。取 24：既摊薄 await 的开销，又保证单批的
// 同步耗时通常远小于一帧的调度间隔（大帧会自行触发让出，见 BYTES_PER_SLICE）。
const FRAMES_PER_SLICE = 24

// 单批累计解压字节上限。超过就提前让出——一个 43 MB 的会话文件里可能有若干
// 数 MB 的帧，只按帧数切分会让某一次同步块长达数百毫秒。
const BYTES_PER_SLICE = 8 * 1024 * 1024

const USAGE_MARKER = '"usage"'
const RETRY_MARKER = 'llm/retry-started'

const emptyDay = () => ({
  tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0,
  messages: 0,
  hours: new Array(HOUR_BUCKETS).fill(0)
})

// 一天的所有计数都归零 —— 这种桶没有信息量，留着只会污染「有数据」的判断。
// hours 是 24 个全零数字的数组，单独判。
const isEmptyDay = (day) => day.tokens === 0 && day.calls === 0 && day.messages === 0
  && day.input === 0 && day.output === 0 && day.cacheRead === 0 && day.cacheWrite === 0
  && day.hours.every((v) => v === 0)

function shiftDay(day, buckets, sign) {
  const total = buckets.uncachedInputTokens + buckets.outputTokens
    + buckets.cacheReadTokens + buckets.cacheWriteTokens
  day.input += sign * buckets.uncachedInputTokens
  day.output += sign * buckets.outputTokens
  day.cacheRead += sign * buckets.cacheReadTokens
  day.cacheWrite += sign * buckets.cacheWriteTokens
  day.tokens += sign * total
}

// 按小时归集权重（消息数）。整条记录加减同向：替换语义下先扣旧再加新，
// 同一天内替换不会让小时分布残留旧值。
function shiftHours(day, hour, sign) {
  if (day.hours[hour] === undefined) return
  day.hours[hour] += sign
  if (day.hours[hour] < 0) day.hours[hour] = 0
}

// 空模型桶（调用次数 = 消息数；tokens 单独累计，便于排序）。
const emptyModelDay = () => ({ tokens: 0, messages: 0 })

function bucketsOf(usage) {
  return {
    uncachedInputTokens: Number(usage.inputTokens) || 0,
    outputTokens: Number(usage.outputTokens) || 0,
    cacheReadTokens: Number(usage.cacheReadTokens) || 0,
    cacheWriteTokens: Number(usage.cacheWriteTokens) || 0
  }
}

function bucketsEqual(a, b) {
  return a.uncachedInputTokens === b.uncachedInputTokens
    && a.outputTokens === b.outputTokens
    && a.cacheReadTokens === b.cacheReadTokens
    && a.cacheWriteTokens === b.cacheWriteTokens
}

// 从 data.stream 里取最后一个 type:'usage' 分片。
// stream 可能是数组，也可能是 {chunks:[...]} —— 两种都见过，都支持。
function lastStreamUsage(stream) {
  const list = Array.isArray(stream)
    ? stream
    : (stream && Array.isArray(stream.chunks) ? stream.chunks : null)
  if (list === null) return undefined
  for (let i = list.length - 1; i >= 0; i--) {
    const chunk = list[i]
    if (chunk && chunk.type === 'usage' && chunk.usage) return chunk.usage
  }
  return undefined
}

/**
 * 归集一个会话日志文件的 token 用量（同步版，供测试与小型文件使用）。
 *
 * 规则见模块头注释；分片版 foldTokenUsageSliced 与本函数共用同一份解析核心。
 *
 * @param {Buffer} buffer 完整的会话日志字节
 * @param {number} [fromOffset] 从该字节偏移开始解析
 * @param {Object<string, object>} [baseDays] 起始日表（会被就地修改并返回）
 * @returns {{days: Object<string, object>, offset: number, events: number, corrupt: boolean}}
 *   offset 为已消费到的字节位置（最后一个完整帧的 end）；corrupt 表示结构损坏。
 */
export function foldTokenUsage(buffer, fromOffset = 0, baseDays = {}, options = {}) {
  const state = createFoldState(baseDays, options.baseModels)
  const outcome = runFold(buffer, fromOffset, state, null)
  return { ...outcome, days: state.days, models: pruneModels(state.models) }
}

/**
 * 归集一个会话日志文件的 token 用量（分片版：批次之间让出事件循环）。
 *
 * @param {Buffer} buffer 完整的会话日志字节
 * @param {number} [fromOffset] 从该字节偏移开始解析
 * @param {Object<string, object>} [baseDays] 起始日表（会被就地修改并返回）
 * @param {{yieldBetween?: boolean, baseModels?: Object<string, object>}} [options]
 *   yieldBetween 为 true 时批次之间 await；baseModels 是续读时的起始模型表
 *   （同样被就地修改并返回）
 * @returns {Promise<{days: Object<string, object>, models: Object<string, object>, offset: number, events: number, corrupt: boolean}>}
 */
export async function foldTokenUsageSliced(buffer, fromOffset = 0, baseDays = {}, options = {}) {
  const state = createFoldState(baseDays, options.baseModels)
  const outcome = runFold(buffer, fromOffset, state, options.yieldBetween === true ? yieldToLoop : null)
  return { ...(await outcome), days: state.days, models: pruneModels(state.models) }
}

// 深拷贝日表 / 模型表。
//
// 浅拷贝不够：fold 会在起始表上就地扣减（替换语义），嵌套的日桶/模型桶必须
// 是独立对象，否则会把调用方（落盘索引里的 known.days）一起改掉，随后的
// removeDays 用被改过的值扣减，增量全部丢失（实测 100 → 追加 50 → 仍是 100）。
function cloneDays(days) {
  const out = {}
  for (const [key, day] of Object.entries(days || {})) {
    out[key] = {
      tokens: day.tokens || 0,
      input: day.input || 0,
      output: day.output || 0,
      cacheRead: day.cacheRead || 0,
      cacheWrite: day.cacheWrite || 0,
      calls: day.calls || 0,
      messages: day.messages || 0,
      hours: Array.isArray(day.hours) ? [...day.hours] : new Array(HOUR_BUCKETS).fill(0)
    }
  }
  return out
}

function cloneModels(models) {
  const out = {}
  for (const [label, entry] of Object.entries(models || {})) {
    const days = entry && entry.days ? entry.days : {}
    const copy = {}
    for (const [key, day] of Object.entries(days)) {
      copy[key] = { tokens: day.tokens || 0, messages: day.messages || 0 }
    }
    out[label] = { days: copy }
  }
  return out
}

// 折算后清掉空模型桶（全零的模型没有信息量）。
function pruneModels(models) {
  for (const [label, entry] of Object.entries(models)) {
    const days = entry && entry.days ? entry.days : {}
    if (Object.keys(days).length === 0) delete models[label]
  }
  return models
}

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))

function createFoldState(baseDays, baseModels) {
  return { days: baseDays, models: baseModels || {}, last: null, events: 0 }
}

/**
 * 单帧解析：把一帧明文里的事件折进 state。
 *
 * 与宿主 usage-projection 的对应关系逐条写在模块头注释里。
 */
function consumeFrame(text, state) {
  // 先做廉价的子串筛选：只有含 usage 或 retry 标记的行才值得 JSON.parse。
  // 本机实测 484775 行里只有约 55000 行命中，省掉的解析占大头。
  if (text.indexOf(USAGE_MARKER) === -1 && text.indexOf(RETRY_MARKER) === -1) return

  for (const line of text.split('\n')) {
    if (line === '') continue
    const hasUsage = line.indexOf(USAGE_MARKER) !== -1
    const hasRetry = line.indexOf(RETRY_MARKER) !== -1
    if (!hasUsage && !hasRetry) continue

    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    state.events += 1

    if (event.type === RETRY_MARKER) {
      const data = event.data || {}
      if (state.last !== null && state.last.turn === data.turn && state.last.step === data.step) {
        state.last = null
      }
      continue
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue

    const data = event.data || {}
    const usage = data.usage !== undefined ? data.usage : lastStreamUsage(data.stream)
    if (!usage) continue

    const buckets = bucketsOf(usage)
    const same = state.last !== null && state.last.turn === data.turn && state.last.step === data.step
    const previous = same ? state.last : null
    // 同一 turn/step 且桶完全相同的重复结算：宿主的投影直接忽略。
    if (previous !== null && bucketsEqual(previous.buckets, buckets)) continue

    const time = Number(event.time)
    // 事件没有时间戳就无法归到某一天。跳过这条样本比瞎猜更安全。
    if (!Number.isFinite(time)) continue
    const key = localDateKey(time)
    // 活跃时段按本地小时归集（小时数只用于概览直方图，不影响 token 口径）。
    const hour = localHourOfDay(time)
    const previousDayKey = previous === null ? null : previous.day

    // 模型归属：assistant 消息的 source 是实际结算用的 provider/model（实测
    // kind:'model'）；request/header 只是请求配置，重试/换模型后会与结算不一致。
    const source = data.message && data.message.source
    const modelKey = source && typeof source.model === 'string' && source.model !== ''
      ? (typeof source.provider === 'string' && source.provider !== ''
        ? `${source.provider}/${source.model}`
        : source.model)
      : null

    // 先扣掉上一次采样，再加上这一次。
    //
    // 两步的顺序不能颠倒：同一 turn/step 的两次结算常常落在同一天，此时
    // previous 与当前是同一天。先扣后加才能得到「替换」的语义；先加后扣在
    // 判空清理时会误删刚写进去的值。
    if (previous !== null) {
      const oldDay = state.days[previousDayKey] || (state.days[previousDayKey] = emptyDay())
      shiftDay(oldDay, previous.buckets, -1)
      oldDay.calls -= 1
      oldDay.messages -= 1
      shiftHours(oldDay, previous.hour, -1)
      if (previous.modelKey) {
        const oldModel = state.models[previous.modelKey] && state.models[previous.modelKey].days[previousDayKey]
        if (oldModel) {
          oldModel.tokens -= previous.tokens
          oldModel.messages -= 1
          if (oldModel.tokens <= 0 && oldModel.messages <= 0) delete state.models[previous.modelKey].days[previousDayKey]
        }
      }
    }

    const day = state.days[key] || (state.days[key] = emptyDay())
    const tokens = buckets.uncachedInputTokens + buckets.outputTokens
      + buckets.cacheReadTokens + buckets.cacheWriteTokens
    shiftDay(day, buckets, +1)
    day.calls += 1
    day.messages += 1
    shiftHours(day, hour, +1)
    if (modelKey) {
      const model = state.models[modelKey] || (state.models[modelKey] = { days: {} })
      const modelDay = model.days[key] || (model.days[key] = emptyModelDay())
      modelDay.tokens += tokens
      modelDay.messages += 1
    }

    // 扣减后归零的那一天必须删掉（跨日替换的情形）：留着会让上层误以为
    // 「那天有用量」。判空放在累加之后，且跳过刚被写入的那一天 ——
    // 否则同一天替换时会把结果自己删掉。
    if (previousDayKey !== null && previousDayKey !== key) {
      const oldDay = state.days[previousDayKey]
      if (oldDay && isEmptyDay(oldDay)) delete state.days[previousDayKey]
    }

    state.last = { turn: data.turn, step: data.step, buckets, day: key, hour, modelKey, tokens }
  }
}

/**
 * 帧遍历核心。yieldFn 为 null 时全程同步；否则每批之后 await 一次。
 *
 * @returns {Promise<{offset: number, events: number, corrupt: boolean}>|{offset: number, events: number, corrupt: boolean}}
 */
function runFold(buffer, fromOffset, state, yieldFn) {
  const tail = fromOffset > 0 ? buffer.subarray(fromOffset) : buffer

  let scan
  try {
    scan = scanZstdFrames(tail)
  } catch {
    // 结构损坏：把这一段整体放弃，偏移不前进（下次还会重试）。
    // 不抛错是因为一张热力图不该因为某个会话日志坏掉就整页失败。
    return finishFold({ offset: fromOffset, corrupt: true }, state, yieldFn)
  }

  const walk = function* () {
    let consumed = fromOffset
    let sliceFrames = 0
    let sliceBytes = 0

    for (const frame of scan.frames) {
      let plain
      try {
        plain = zstdDecompressSync(tail.subarray(frame.start, frame.end))
      } catch {
        // 单帧解压失败：跳过这一帧，但偏移照常前进（否则会永远卡在这里）。
        consumed = fromOffset + frame.end
        continue
      }
      consumed = fromOffset + frame.end
      consumeFrame(plain.toString('utf8'), state)

      sliceFrames += 1
      sliceBytes += plain.length
      if (sliceFrames >= FRAMES_PER_SLICE || sliceBytes >= BYTES_PER_SLICE) {
        sliceFrames = 0
        sliceBytes = 0
        yield
      }
    }

    return { offset: consumed, corrupt: false }
  }

  if (yieldFn === null) {
    const iterator = walk()
    let step = iterator.next()
    while (!step.done) step = iterator.next()
    return { ...step.value, events: state.events }
  }

  return (async () => {
    const iterator = walk()
    let step = iterator.next()
    while (!step.done) {
      await yieldFn()
      step = iterator.next()
    }
    return { ...step.value, events: state.events }
  })()
}

function finishFold(outcome, state, yieldFn) {
  const value = { ...outcome, events: state.events }
  return yieldFn === null ? value : Promise.resolve(value)
}

// ==================== 持久化 ====================

/**
 * 索引文件的读写。与 pulse-overview-config.json 同目录，但单独一个文件：
 * 它是可再生的缓存，删掉只会变慢，不该和用户配置混在一起。
 *
 * @param {object} options
 * @param {string} options.path 索引文件路径
 * @param {(path: string, encoding: string) => string} [options.readFile]
 * @param {(text: string) => void} [options.writeFile]
 */
export function createIndexStore({ path, readFile = readFileSync, writeFile }) {
  let cache = null

  const load = () => {
    if (cache !== null) return cache
    try {
      const parsed = JSON.parse(readFile(path, 'utf8'))
      if (parsed && parsed.version === INDEX_VERSION && parsed.files && typeof parsed.files === 'object') {
        cache = parsed
      } else {
        cache = { version: INDEX_VERSION, files: {} }
      }
    } catch {
      // 不存在 / 损坏 / 旧版本：都当成「还没有索引」，重新扫一遍即可。
      cache = { version: INDEX_VERSION, files: {} }
    }
    return cache
  }

  return {
    /** 读取某个文件已记录的索引项（没有则 undefined）。 */
    get(filePath) {
      return load().files[filePath]
    },
    /** 写入某个文件的索引项（只改内存，flush 才落盘）。 */
    set(filePath, entry) {
      load().files[filePath] = entry
    },
    /** 删除某个文件的索引项（文件消失或无法读取时）。 */
    drop(filePath) {
      delete load().files[filePath]
    },
    /** 把内存里的索引整体落盘。写失败只影响下次启动的速度，不影响本次结果。 */
    flush() {
      if (typeof writeFile !== 'function') return false
      try {
        writeFile(JSON.stringify(load()))
        return true
      } catch {
        return false
      }
    },
    /** 当前索引里的文件路径集合（用于清理已删除的会话）。 */
    paths() {
      return Object.keys(load().files)
    }
  }
}

// ==================== 扫描器 ====================

function mergeDays(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    const day = target[key] || (target[key] = emptyDay())
    day.tokens += value.tokens || 0
    day.input += value.input || 0
    day.output += value.output || 0
    day.cacheRead += value.cacheRead || 0
    day.cacheWrite += value.cacheWrite || 0
    day.calls += value.calls || 0
    day.messages += value.messages || 0
    if (Array.isArray(value.hours) && value.hours.length === HOUR_BUCKETS) {
      for (let h = 0; h < HOUR_BUCKETS; h++) {
        const v = value.hours[h]
        if (typeof v === 'number' && Number.isFinite(v)) day.hours[h] += v
      }
    }
  }
}

function removeDays(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    const day = target[key]
    if (!day) continue
    day.tokens -= value.tokens || 0
    day.input -= value.input || 0
    day.output -= value.output || 0
    day.cacheRead -= value.cacheRead || 0
    day.cacheWrite -= value.cacheWrite || 0
    day.calls -= value.calls || 0
    day.messages -= value.messages || 0
    if (Array.isArray(value.hours) && value.hours.length === HOUR_BUCKETS) {
      for (let h = 0; h < HOUR_BUCKETS; h++) {
        const v = value.hours[h]
        if (typeof v === 'number' && Number.isFinite(v)) day.hours[h] = Math.max(0, day.hours[h] - v)
      }
    }
    // 全零的日期不必留着（它只会让「有数据的月份」判断变脏）。
    if (day.tokens === 0 && day.calls === 0 && day.messages === 0) delete target[key]
  }
}

function mergeModels(target, source) {
  for (const [label, entry] of Object.entries(source || {})) {
    const days = entry && entry.days ? entry.days : {}
    const model = target[label] || (target[label] = { days: {} })
    for (const [key, value] of Object.entries(days)) {
      const day = model.days[key] || (model.days[key] = emptyModelDay())
      day.tokens += value.tokens || 0
      day.messages += value.messages || 0
    }
  }
}

function removeModels(target, source) {
  for (const [label, entry] of Object.entries(source || {})) {
    const model = target[label]
    if (!model) continue
    const days = entry && entry.days ? entry.days : {}
    for (const [key, value] of Object.entries(days)) {
      const day = model.days[key]
      if (!day) continue
      day.tokens -= value.tokens || 0
      day.messages -= value.messages || 0
      if (day.tokens <= 0 && day.messages <= 0) delete model.days[key]
    }
    if (Object.keys(model.days).length === 0) delete target[label]
  }
}

/**
 * 建立「按天 token 用量」索引。
 *
 * 用法（宿主侧）：
 *   const index = createTokenIndex({ root, store, listLogFiles })
 *   await index.refresh()   // 后台跑；可重复调用，只处理新增部分
 *   index.getDays()         // 立刻拿到当前已知的按天数据
 *
 * @param {object} options
 * @param {string} options.root 会话根目录
 * @param {object} options.store createIndexStore 的返回值
 * @param {(root: string) => string[]} options.listLogFiles 列出全部会话日志路径
 * @param {(path: string) => {size: number, mtimeMs: number}} [options.stat]
 * @param {(path: string) => Buffer} [options.read]
 * @param {() => number} [options.now]
 */
export function createTokenIndex({
  root,
  store,
  listLogFiles,
  stat = (path) => statSync(path),
  read = (path) => readFileSync(path),
  now = Date.now
} = {}) {
  // 内存里的按天表。每次 refresh 就地累加，读取方直接用它。
  let days = {}
  // 按模型聚合的按日 token 表（'provider/model' → { days: {date: {tokens, messages}} }）。
  let models = {}
  // 给客户端显示进度：已处理 / 总数 / 是否就绪。
  let progress = { scanned: 0, total: 0, running: false, ready: false, files: 0 }

  // 首次 refresh 之前，先用落盘索引把内存表填起来：这样重启后立刻就有数据，
  // 不必等一轮增量扫描。
  const hydrate = () => {
    if (!store) return
    for (const path of store.paths()) {
      const entry = store.get(path)
      if (!entry || !entry.days) continue
      mergeDays(days, entry.days)
      mergeModels(models, entry.models)
      progress.files += 1
    }
    progress.ready = progress.files > 0
  }

  // 一次刷新里对单个文件的处理：只解压新增的帧。
  const scanOne = async (path) => {
    let current
    try {
      current = stat(path)
    } catch {
      // 文件在这两次调用之间被删了：清掉它的索引项。
      store.drop(path)
      return
    }

    const known = store.get(path)
    // 文件没变（大小与 mtime 都一致）且已索引过：零成本跳过。
    // 这是「反复进入首页」的常态路径。
    if (known && known.size === current.size && known.mtimeMs === current.mtimeMs) return

    // 文件被重写或截断（大小变小）：旧索引作废，从头再来。
    const resumable = known && current.size >= known.size && current.size >= known.offset
    const resumeAt = resumable ? known.offset : 0
    // 关键：fold 的起始表必须是**深拷贝**。fold 会在起始表上就地扣减/累加（替换
    // 语义），浅拷贝共享的嵌套桶会把落盘索引里的旧值一起改掉 —— 随后 removeDays
    // 用被改过的值扣减，同一天追加的增量全部丢失。实测（同一天 100 → 追加 50 →
    // 仍是 100）复现过这个缺陷。模型表同理，且必须续传：增量解析只看新帧，
    // 替换扣减需要知道旧结算归属哪个模型。
    const baseDays = resumable && known.days ? cloneDays(known.days) : {}
    const baseModels = resumable && known.models && typeof known.models === 'object' ? cloneModels(known.models) : {}

    let buffer
    try {
      buffer = read(path)
    } catch {
      store.drop(path)
      return
    }

    const folded = await foldTokenUsageSliced(buffer, resumeAt, baseDays, {
      yieldBetween: true,
      baseModels
    })

    // 把这个文件的日表合并进全局日表：先扣掉旧的，再加上新的，
    // 这样增量更新不会把同一个文件的历史重复累加。
    if (known && known.days) {
      removeDays(days, known.days)
      removeModels(models, known.models)
    }
    mergeDays(days, folded.days)
    mergeModels(models, folded.models)

    store.set(path, {
      size: current.size,
      mtimeMs: current.mtimeMs,
      offset: folded.offset,
      days: folded.days,
      models: folded.models
    })
  }

  let running = null

  const refresh = async () => {
    // 同一时刻只允许一轮扫描：首页轮询会重复触发。
    if (running !== null) return running
    running = (async () => {
      progress = { ...progress, running: true }
      let files = []
      try {
        files = typeof listLogFiles === 'function' ? listLogFiles(root) : []
      } catch {
        files = []
      }
      progress = { ...progress, total: files.length }

      // 清理已经不存在的会话，避免索引无限增长。
      const live = new Set(files)
      if (store) {
        for (const path of store.paths()) {
          if (!live.has(path)) store.drop(path)
        }
      }

      let scanned = 0
      for (const path of files) {
        try {
          await scanOne(path)
        } catch {
          // 单个文件失败不中断整轮：其余会话的数据仍然有价值。
        }
        scanned += 1
        progress = { ...progress, scanned }
      }

      if (store) store.flush()
      progress = { ...progress, running: false, ready: true, at: now() }
      return progress
    })()
    try {
      return await running
    } finally {
      running = null
    }
  }

  hydrate()

  return {
    refresh,
    /** 当前已知的按天数据（对象：'YYYY-MM-DD' → 日桶）。 */
    getDays: () => days,
    /** 当前已知的按模型数据（'provider/model' → { days: {date: {tokens, messages}} }）。 */
    getModels: () => models,
    getProgress: () => progress
  }
}
