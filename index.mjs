// index.mjs — dsh-pulse host 入口
//
// 本插件在会话欢迎页显示两张卡：「活动概览」（会话数 / 消息数 / 总 Token /
// 活跃天数 / 连续天数 / 活跃时段 / 常用模型）与「最近一年每天活跃度」的方块
// 热力图（两个指标共用同一张网格：会话数（默认）与 token 用量）。宿主侧做五件事：
//
//   1. 读写 <DSH_HOME>/pulse-overview-config.json（heatmapEnabled / metric / overviewEnabled）
//   2. GET /api/pulse/activity  —— 返回聚合好的 7 × N 天数据（60 秒缓存）
//   3. GET /api/pulse/overview  —— 返回聚合好的概览指标（60 秒缓存，按时间范围分键）
//   4. GET /api/pulse/config + POST /api/pulse/config —— 给设置页的开关用
//   5. 后台维护 token 索引（见 lib/token-index.mjs）
//
// 为什么 token 走后台索引而不是请求时现算：会话日志是 zstd 压缩的，读 token 必须
// 解压。本机实测 151 个会话 / 276 MB 压缩数据 / 解压后 1.17 GB，冷扫一次约 20 秒。
// 请求时现算会把新会话页卡住 20 秒，所以这里：
//   - 请求永远只读内存里「当前已知」的按天数据（毫秒级返回）；
//   - 后台索引按文件增量推进，补完一部分就更新内存表，下次请求自然看到新数据；
//   - 索引落盘，进程重启后立刻有数据，不必重扫。
//
// 开关关闭时的语义是「真的没在工作」：不扫目录、不读缓存、不发数据、不跑索引。
// 客户端那边连槽位都会注销 —— 用 CSS 隐藏会留下一个每进一次首页就发一次请求的组件。

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_CONFIG, migrateConfig, sanitizeConfig } from './lib/config.mjs'
import { METRIC_SESSIONS, METRIC_TOKENS, createActivityReader, normalizeMetric } from './lib/activity.mjs'
import { createOverviewReader } from './lib/overview.mjs'
import { createTokenIndex, createIndexStore } from './lib/token-index.mjs'
import { listSessionLogFiles, scanSessionMtimes, sessionsRootFor } from './lib/sessions.mjs'

const name = 'pulse'

// 请求体上限：这个插件只接收 `{ "heatmapEnabled": false }` 这种补丁。
// 给 64KB 已经很宽容了，再大只可能是在往这里灌别的东西。
const MAX_BODY_BYTES = 64 * 1024

// 后台索引的两轮之间的最小间隔。首页轮询会反复触发，这里做节流：
// 没有文件变化时一轮扫描本身很便宜（每个文件一次 stat），但没必要每次都跑。
const INDEX_MIN_INTERVAL_MS = 30 * 1000

// 配置文件路径：$DSH_HOME/pulse-overview-config.json
//
// 与 soul-config.json 同级但**不共用**：两个插件的开关语义、发版节奏都不相干，
// 共用一个文件只会让卸载其中一个时删掉另一个的配置。
function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function configPath() {
  return join(dshHome(), 'pulse-overview-config.json')
}

// token 索引：可再生的缓存，单独一个文件，删掉只会变慢。
//
// 0.3.0 之前包名叫 dsh-pulse，索引文件是 pulse-token-index.json。改名后路径变了，
// 老用户的缓存会读不到、白扫一遍（141 会话 / 277 MB 约 47 秒）。所以启动时先看
// 旧文件在不在：在就把它当成本文件的初值读进来（内容格式一致，都是 INDEX_VERSION
// 版本化的），下次落盘自然写到新名字。迁移只做一次，旧文件不删 —— 万一要回退
// 旧版本，缓存还在。
function indexPath() {
  return join(dshHome(), 'pulse-overview-token-index.json')
}

function legacyIndexPath() {
  return join(dshHome(), 'pulse-token-index.json')
}

// 会话根目录：与 pulse-overview-config.json 同级（$DSH_HOME/sessions）
function sessionsRoot() {
  return sessionsRootFor(dshHome())
}

// ==================== 配置读写 ====================

// 进程内配置缓存。理由：GET /api/pulse/config 会被设置页轮询，磁盘读一次就够。
// 磁盘损坏时**不缓存**：用户修好文件后下一次读自动恢复，不必重启 DSH。
let configCache = null
// 最近一次「磁盘配置读不出来」的原因；读成功则清空。设置页原样显示。
let configFailure = null

function readConfigFile() {
  let text
  try {
    text = readFileSync(configPath(), 'utf8')
  } catch (err) {
    if (err && err.code === 'ENOENT') return { value: null, exists: false, failure: null }
    return { value: null, exists: true, failure: String((err && err.message) || err) }
  }
  try {
    return { value: JSON.parse(text), exists: true, failure: null }
  } catch (err) {
    return { value: null, exists: true, failure: '配置文件不是合法的 JSON：' + String((err && err.message) || err) }
  }
}

async function loadConfig() {
  if (configCache) return configCache

  const { value, exists, failure } = readConfigFile()
  if (failure) {
    configFailure = failure
    return { ...DEFAULT_CONFIG }
  }

  configFailure = null
  configCache = exists ? migrateConfig(value) : { ...DEFAULT_CONFIG }
  return configCache
}

// 原子写：临时文件 + rename。
//
// 直接 writeFileSync 覆盖的话，写到一半进程被杀会留下半截 JSON，下一次启动就
// 变成「配置读不出来」。Windows 上 rename 覆盖已有文件是允许的（不是 POSIX 的
// 「目标存在则失败」语义），所以这里不需要先删目标。
function writeConfigFile(config) {
  const file = configPath()
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', 'utf8')
    renameSync(tmp, file)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      // 清理尽力而为：失败通常意味着盘满 / 权限，此时删也删不掉。
    }
    throw err
  }
}

// ==================== 请求体 ====================

// 读 JSON 请求体。
//
// 唯一的写端点是设置页的开关，但仍然检查 Content-Type：跨站页面可以用
// `<form>` 发 `text/plain` 的 POST（无需预检），JSON 类型能挡掉这一类朴素 CSRF。
// 同源的 fetch 会老老实实带上 application/json。
async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const type = String((req.headers && (req.headers['content-type'] || req.headers['Content-Type'])) || '')
  if (!type.toLowerCase().includes('application/json')) {
    return { ok: false, status: 415, error: '请求体必须是 application/json' }
  }

  const chunks = []
  let size = 0
  let oversized = false
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      oversized = true
      chunks.length = 0
      continue
    }
    chunks.push(chunk)
  }
  if (oversized) {
    return { ok: false, status: 413, error: `请求体超过大小上限 ${limit} 字节` }
  }
  try {
    return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }
  } catch (err) {
    return { ok: false, status: 400, error: '请求体不是合法的 JSON：' + String((err && err.message) || err) }
  }
}

// ==================== token 索引 ====================

// 建一次索引器。root 在 apply 时解析一次 —— DSH_HOME 在进程生命周期里不会变。
function createIndexer(root) {
  const store = createIndexStore({
    path: indexPath(),
    // 读的时候先看新路径，没有就回退到改名前的旧文件（见 legacyIndexPath 的注释）。
    // 只在「新文件不存在」时回退 —— 一旦新文件写出来，它才是唯一真相。
    readFile: (path, encoding) => {
      try {
        return readFileSync(path, encoding)
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          try {
            return readFileSync(legacyIndexPath(), encoding)
          } catch {
            throw err
          }
        }
        throw err
      }
    },
    writeFile: (text) => {
      const file = indexPath()
      mkdirSync(dirname(file), { recursive: true })
      // 索引比配置大得多（本机约 40KB / 139 个会话），同样用临时文件 + rename，
      // 避免写到一半被杀留下半截 JSON。
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmp, text, 'utf8')
      renameSync(tmp, file)
    }
  })

  return createTokenIndex({
    root,
    store,
    listLogFiles: listSessionLogFiles
  })
}

// ==================== 路由 ====================

function registerRoutes(ctx) {
  const root = sessionsRoot()
  const indexer = createIndexer(root)

  // token 索引一旦补进新数据，活动度缓存必须失效：否则用户要等 60 秒才看到
  // 「token 视图」从空变成有数据。用一个递增的代数标记做到这一点。
  let tokenGeneration = 0
  let lastIndexRun = 0

  const reader = createActivityReader({
    root,
    tokenDays: () => {
      // token 视图只读当前已知的按天数据；索引没跑完也照样返回已有部分。
      const days = indexer.getDays()
      const byDate = {}
      for (const [date, bucket] of Object.entries(days)) byDate[date] = bucket.tokens || 0
      return byDate
    }
  })

  // 活动概览读取器。与热力图共用同一份扫描与 token 索引；
  // 60 秒缓存按时间范围分键（全部 / 365 / 30 / 7 各自独立）。
  const overviewReader = createOverviewReader({
    scan: () => scanSessionMtimes(root),
    tokenDays: () => indexer.getDays(),
    tokenModels: () => indexer.getModels()
  })

  // 后台推进索引。永不 await 它 —— 请求路径上不能等 20 秒的解压。
  const kickIndex = (force) => {
    const at = Date.now()
    if (!force && at - lastIndexRun < INDEX_MIN_INTERVAL_MS) return
    lastIndexRun = at
    const before = indexer.getProgress().scanned
    void indexer.refresh().then(() => {
      const after = indexer.getProgress()
      // 有文件被真正处理过（scanned 前进或首次就绪）才让缓存失效，
      // 否则每次轮询都会把 60 秒缓存踢掉，等于没有缓存。
      if (after.scanned !== before || after.ready) {
        tokenGeneration += 1
        reader.invalidate()
        overviewReader.invalidate()
      }
    }).catch(() => {
      // 索引失败只影响 token 视图的完整度，不该影响会话视图。
    })
  }

  ctx.inject(['webServer', 'connection'], (wsCtx) => {
    // —— 准入校验 ——
    //
    // 三条路由都挂在这个插件自己起的 HTTP 路径上，而 DSH 的 Web 服务默认监听
    // localhost —— 这意味着**浏览器里任意网页**都能向 127.0.0.1 发请求。没有准入
    // 校验时，一个恶意页面就能读走你的活动统计，甚至用 POST 改掉插件配置。
    //
    // DSH 0.2.x 的 connection 服务提供 `requestRejection(req)`，需要路由自己在 handler
    // 开头调用；DSH 0.3.0 起这个方法被移除，准入改由 WebServer 按路由的 `auth` 策略
    // 统一执行（默认 `required`，通过 `webserver/authorize` 事件交给 connection 做来源 +
    // 凭据校验，未通过时根本不会进 handler）。所以：
    //   - 路由声明 `auth: 'required'`（新版 WebServer 识别；旧版忽略未知字段）；
    //   - 旧版仍保留手动调用 requestRejection 的兜底，且校验抛错时失败关闭。
    const requestRejection = typeof wsCtx.connection.requestRejection === 'function'
      ? wsCtx.connection.requestRejection.bind(wsCtx.connection)
      : null

    // 返回 true 表示「已经拒绝并结束了响应」，调用方直接 return 即可。
    // 0.3.0+ 由 WebServer 在 dispatch 前拦截，这里直接放行。
    const rejected = (req, res) => {
      if (requestRejection === null) return false
      let rejection
      try {
        rejection = requestRejection(req)
      } catch {
        // 校验本身抛错时按「拒绝」处理：这是安全边界，失败必须关闭而不是放行。
        rejection = 403
      }
      if (rejection === undefined) return false
      res.writeHead(rejection, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'Forbidden' }))
      return true
    }

    // 活跃度数据。
    //
    // ?weeks 缺省 53（一年）；非法值回退默认，超范围夹取（见 normalizeWeeks）。
    // ?metric 缺省 sessions；tokens 时同时触发后台索引。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/pulse/activity',
      auth: 'required',
      handler: async (req, res) => {
        if (rejected(req, res)) return

        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        if (req.method !== 'GET') {
          send(405, { ok: false, error: 'Method not allowed' })
          return
        }

        let weeks = null
        let metric = METRIC_SESSIONS
        try {
          const params = new URL(req.url, 'http://localhost').searchParams
          weeks = params.get('weeks')
          metric = normalizeMetric(params.get('metric'))
        } catch {
          // URL 解析失败不是致命错误：按默认参数返回即可。
        }

        try {
          const config = await loadConfig()
          // 关掉时直接返回空数据，**不扫目录** —— 开关的语义是「不做这件事」，
          // 不是「做了但客户端不看」。
          if (config.heatmapEnabled !== true) {
            send(200, {
              ok: true,
              enabled: false,
              metric,
              weeks: 0,
              days: [],
              max: 0,
              total: 0,
              tokenMax: 0,
              tokenTotal: 0,
              today: null,
              index: { ready: false, running: false, scanned: 0, total: 0 }
            })
            return
          }

          // token 视图才需要索引；会话视图不触发解压。
          if (metric === METRIC_TOKENS) kickIndex(false)

          const progress = indexer.getProgress()
          send(200, {
            enabled: true,
            metric,
            ...reader.read(weeks),
            index: {
              ready: progress.ready === true,
              running: progress.running === true,
              scanned: progress.scanned || 0,
              total: progress.total || 0,
              // 让客户端知道「token 数字还在补」，从而显示进度而不是假装完整。
              partial: metric === METRIC_TOKENS && progress.ready !== true
            }
          })
        } catch (err) {
          send(500, { ok: false, error: String((err && err.message) || err) })
        }
      }
    })

    // 活动概览数据。
    //
    // ?range 缺省「全部」（0）；非法值回退默认，有限窗口数值夹到最近的一档
    // （见 normalizeRange）。
    // 概览的会话数 / 活跃天数 / 连续天数只读 mtime（毫秒级），但消息数 / Token /
    // 活跃时段 / 常用模型依赖 token 索引 —— 所以这里无条件 kickIndex（节流器保证
    // 30 秒内不会重复跑），索引没就绪时数字照常返回，只是可能偏小。
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/pulse/overview',
      auth: 'required',
      handler: async (req, res) => {
        if (rejected(req, res)) return

        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        if (req.method !== 'GET') {
          send(405, { ok: false, error: 'Method not allowed' })
          return
        }

        let range = null
        try {
          const params = new URL(req.url, 'http://localhost').searchParams
          range = params.get('range')
        } catch {
          // URL 解析失败不是致命错误：按默认参数返回即可。
        }

        try {
          const config = await loadConfig()
          // 与热力图开关同语义：关闭时不扫目录、不读缓存。
          if (config.overviewEnabled !== true) {
            send(200, { ok: true, enabled: false })
            return
          }

          kickIndex(false)

          const progress = indexer.getProgress()
          send(200, {
            enabled: true,
            ...overviewReader.read(range),
            index: {
              ready: progress.ready === true,
              running: progress.running === true,
              scanned: progress.scanned || 0,
              total: progress.total || 0,
              partial: progress.ready !== true
            }
          })
        } catch (err) {
          send(500, { ok: false, error: String((err && err.message) || err) })
        }
      }
    })
    wsCtx.webServer.register({
      kind: 'exact',
      path: '/api/pulse/config',
      auth: 'required',
      handler: async (req, res) => {
        if (rejected(req, res)) return

        const send = (status, body) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }

        if (req.method === 'GET') {
          try {
            const config = await loadConfig()
            send(200, { ok: true, config, configError: configFailure })
          } catch (err) {
            send(500, { ok: false, error: String((err && err.message) || err) })
          }
          return
        }

        if (req.method !== 'POST') {
          send(405, { ok: false, error: 'Method not allowed' })
          return
        }

        try {
          const parsed = await readJsonBody(req)
          if (!parsed.ok) {
            send(parsed.status, { ok: false, error: parsed.error })
            return
          }

          const { patch, errors } = sanitizeConfig(parsed.body)
          if (Object.keys(errors).length > 0) {
            send(400, { ok: false, error: '配置校验失败', errors })
            return
          }

          // 读 — 改 — 写。单字段配置，且写入口只有设置页一个，不需要 dsh-soul 那种
          // 写队列；这里保留「以当前缓存为底合并」的语义，避免未来加字段时丢值。
          const current = await loadConfig()
          const next = { ...current, ...patch }
          writeConfigFile(next)
          configCache = next
          configFailure = null
          // 打开任一开关时立刻补一轮索引：用户刚打开 token 视图 / 概览时不该等
          // 下一轮节流（节流器自己保证不会重叠跑）。
          if (next.heatmapEnabled === true || next.overviewEnabled === true) kickIndex(true)
          send(200, { ok: true, config: next })
        } catch (err) {
          send(500, { ok: false, error: String((err && err.message) || err) })
        }
      }
    })
  })
}

// ==================== 主入口 ====================

export async function apply(ctx) {
  // 先把配置读进缓存：设置页首次打开时就不必等一次额外的磁盘往返。
  // 读失败不阻塞启动（回退默认值，configFailure 会经 API 报给设置页）。
  await loadConfig()
  registerRoutes(ctx)
}

export { name }
