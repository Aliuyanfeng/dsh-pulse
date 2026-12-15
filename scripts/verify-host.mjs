// scripts/verify-host.mjs — 宿主入口与 HTTP 路由行为自检（npm run verify）
//
// 做法：用假的 ctx / res 真的跑 apply()，再像客户端那样发请求 ——
// 断言的是**接口返回的东西**，不是源码里有没有某段字符串：
//   - 默认配置 / 关掉开关 / 非法输入各自的响应
//   - weeks 夹取、开关关闭时真的不返回任何数据（即使磁盘上有会话）
//   - 配置文件确实被原子写到 <DSH_HOME>/pulse-overview-config.json
//
// 另附少量源码契约（不解压 zstd、不占侧栏、不共用 soul-config.json），
// 这三条都是「顺手做多了」最容易越界的地方。
//
// 零依赖，直接 `node scripts/verify-host.mjs` 运行。

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name } from '../index.mjs'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 30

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

// 临时 DSH_HOME。必须在 apply 之前设好：会话根目录在 apply 时解析一次。
const home = mkdtempSync(join(tmpdir(), 'dsh-pulse-host-'))
process.env.DSH_HOME = home

const configFile = join(home, 'pulse-overview-config.json')

// ==================== 假宿主 ====================

// 准入校验的开关：默认放行，测试里可切成 401 / 403 验证拒绝路径。
// 真实的 requestRejection 看 cookie / Origin / Host，这里只模拟「结论」。
let rejectionMode = undefined
let rejectionThrows = false
let rejectionCalls = 0

// legacy = true 模拟 DSH 0.2.x：connection 有 requestRejection，路由手动调用；
// legacy = false 模拟 DSH 0.3.0+：connection 没有该方法，改由 WebServer 的
// auth: 'required' 准入（dispatch 前拦截，未通过不会进 handler）。
function createCtx({ legacy = true } = {}) {
  const routes = new Map()
  const ctx = {
    inject(deps, callback) {
      // 宿主侧依赖：路由要 webServer，兼容连接服务 connection。
      if (!Array.isArray(deps) || !deps.includes('webServer')) return
      if (!deps.includes('connection')) {
        throw new Error('缺少 connection 依赖')
      }
      callback({
        webServer: {
          register(spec) {
            // 同一路径重复注册是宿主侧的 bug，这里直接暴露出来。
            if (routes.has(spec.path)) throw new Error(`重复注册路由：${spec.path}`)
            routes.set(spec.path, spec)
          }
        },
        connection: legacy
          ? {
              requestRejection() {
                rejectionCalls += 1
                if (rejectionThrows) throw new Error('宿主内部故障')
                return rejectionMode
              }
            }
          : {}
      })
    }
  }
  return { ctx, routes }
}

function makeReq({ method = 'GET', url = '/', body, headers = {} } = {}) {
  const req = { method, url, headers }
  if (body !== undefined) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body)
    // readJsonBody 用 `for await (const chunk of req)`，所以给 req 挂异步迭代器。
    req[Symbol.asyncIterator] = async function* () {
      yield Buffer.from(raw, 'utf8')
    }
  }
  return req
}

function call(route, options = {}) {
  return new Promise((resolve, reject) => {
    const req = makeReq(options)
    const res = {
      statusCode: 0,
      body: '',
      writeHead(status) {
        this.statusCode = status
      },
      end(text) {
        this.body = String(text || '')
        let json = null
        try {
          json = JSON.parse(this.body)
        } catch {
          // 路由永远返回 JSON；解析失败时 json 保持 null，由断言暴露。
        }
        resolve({ status: this.statusCode, json })
      }
    }
    Promise.resolve(route.handler(req, res)).catch(reject)
  })
}

const postConfig = (body, extra = {}) =>
  call(routes.get('/api/pulse/config'), {
    method: 'POST',
    url: '/api/pulse/config',
    body,
    headers: { 'content-type': 'application/json' },
    ...extra
  })

const { ctx, routes } = createCtx()
await apply(ctx)

function makeSession(project, dir, fileName, when) {
  const sessionDir = join(home, 'sessions', project, dir)
  mkdirSync(sessionDir, { recursive: true })
  const file = join(sessionDir, fileName)
  writeFileSync(file, 'not really zstd')
  utimesSync(file, when, when)
  return file
}

// 两个会话（两种目录命名），都在今天 —— 关掉开关后如果还敢扫目录，total 就会是 2。
const todayNoon = new Date()
makeSession('--proj-a--', 'session-11111111', 'session.v4.jsonl.zstd', todayNoon)
makeSession('--proj-b--', '22222222', 'session.jsonl.zstd', todayNoon)

console.log('\n[1] 入口与路由')

await check('插件名是 pulse', () => {
  assert.equal(name, 'pulse')
})

await check('注册了三条精确路由，且都声明 auth: required', () => {
  assert.deepEqual([...routes.keys()].sort(), ['/api/pulse/activity', '/api/pulse/config', '/api/pulse/overview'])
  for (const path of ['/api/pulse/activity', '/api/pulse/config', '/api/pulse/overview']) {
    assert.equal(routes.get(path).kind, 'exact')
    // 0.3.0 WebServer 按该字段在 dispatch 前做准入；旧版忽略未知字段，
    // 但看到同一份声明也不会有副作用。
    assert.equal(routes.get(path).auth, 'required', `${path} 没有声明 auth: required`)
  }
})

await check('0.3.0 宿主（connection 无 requestRejection）：handler 不依赖已移除的方法', async () => {
  // 0.3.0 删除了 connection.requestRejection。若插件还无脑调用，catch 会把它
  // 当成拒绝并全部返回 403 —— 首页两块卡和设置页都会失效。
  const modern = await import('../index.mjs?host=modern')
  const host = createCtx({ legacy: false })
  await modern.apply(host.ctx)
  for (const path of ['/api/pulse/activity', '/api/pulse/overview', '/api/pulse/config']) {
    assert.equal(host.routes.get(path).auth, 'required')
  }
  const res = await call(host.routes.get('/api/pulse/config'))
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
})

await check('旧版宿主：三条路由仍走 requestRejection，未通过时拒绝且不读数据', async () => {
  // DSH 0.2.x 的准入校验：没有 requestRejection，恶意页面就能读走统计、用 POST 改配置。
  // 这里把校验切成「拒绝」，三条路由都必须 403 且不返回任何数据。
  const paths = ['/api/pulse/activity', '/api/pulse/overview', '/api/pulse/config']
  const before = rejectionCalls

  rejectionMode = 403
  try {
    for (const path of paths) {
      const res = await call(routes.get(path), { url: `${path}?weeks=1` })
      assert.equal(res.status, 403, `${path} 未拒绝未准入请求`)
      assert.equal(res.json.ok, false, `${path} 拒绝时仍返回了数据`)
      assert.equal(res.json.error, 'Forbidden')
      // 拒绝响应里不能夹带任何统计字段 —— 哪怕一个也不该漏。
      for (const leaked of ['days', 'sessions', 'tokens', 'heatmapEnabled', 'metric']) {
        assert.equal(leaked in res.json, false, `${path} 的拒绝响应泄漏了 ${leaked}`)
      }
    }
    assert.equal(rejectionCalls - before, 3, '三条路由应各调用一次准入校验')
  } finally {
    rejectionMode = undefined
  }

  // 放行后必须恢复正常（证明校验不是「一律拒绝」）。
  const ok = await call(routes.get('/api/pulse/config'))
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
})

await check('旧版宿主：准入校验抛错时按拒绝处理（失败关闭）', async () => {
  // 安全边界的铁律：校验本身出问题时必须拒绝，不能因为异常而放行。
  // 这里让 requestRejection 真的抛错（宿主内部故障、服务被替换等），
  // 断言路由返回 403 而不是 200 —— 放行才是这里唯一不可接受的结果。
  rejectionThrows = true
  try {
    const res = await call(routes.get('/api/pulse/overview'), { url: '/api/pulse/overview' })
    assert.equal(res.status, 403, '校验抛错时放行了请求')
    assert.equal(res.json.ok, false)
    assert.equal('sessions' in res.json, false, '抛错路径泄漏了数据')
  } finally {
    rejectionThrows = false
  }
})

console.log('\n[2] 配置读取')

await check('没有配置文件时返回默认值（开启）', async () => {
  const res = await call(routes.get('/api/pulse/config'))
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.config.heatmapEnabled, true)
  assert.equal(res.json.configError, null)
})

console.log('\n[3] 活跃度接口')

await check('GET 返回 53 周 × 7 天，并按 mtime 计数', async () => {
  const res = await call(routes.get('/api/pulse/activity'))
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.enabled, true)
  assert.equal(res.json.weeks, 53)
  assert.equal(res.json.days.length, 371)
  assert.equal(res.json.total, 2)
  assert.equal(res.json.max, 2)
})

await check('支持 ?weeks 并夹取到 1..53', async () => {
  const one = await call(routes.get('/api/pulse/activity'), { url: '/api/pulse/activity?weeks=1' })
  assert.equal(one.json.weeks, 1)
  assert.equal(one.json.days.length, 7)

  const big = await call(routes.get('/api/pulse/activity'), { url: '/api/pulse/activity?weeks=999' })
  assert.equal(big.json.weeks, 53)
  assert.equal(big.json.days.length, 371)
})

await check('非法 weeks 回退 53 周', async () => {
  const res = await call(routes.get('/api/pulse/activity'), { url: '/api/pulse/activity?weeks=abc' })
  assert.equal(res.json.weeks, 53)
})

await check('非 GET 返回 405', async () => {
  const res = await call(routes.get('/api/pulse/activity'), { method: 'POST' })
  assert.equal(res.status, 405)
  assert.equal(res.json.ok, false)
})

await check('今天的格子包含两个会话', async () => {
  const res = await call(routes.get('/api/pulse/activity'))
  const today = res.json.days.find((d) => d.date === res.json.today)
  assert.ok(today, '返回里必须带 today')
  assert.equal(today.count, 2)
  assert.equal(today.level, 1)
})

console.log('\n[4] 活动概览接口')

await check('GET /api/pulse/overview 返回 8 项指标与 24 小时直方图', async () => {
  const res = await call(routes.get('/api/pulse/overview'))
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.enabled, true)
  assert.equal(res.json.range, 1, '缺省是「今天」（1）')
  // 磁盘上放了两个会话（都在今天）。
  assert.equal(res.json.sessions, 2)
  assert.equal(res.json.activeDays, 1)
  assert.equal(res.json.hours.length, 24)
  assert.equal(res.json.peakHour, null, '没有用量结算时不该编一个时段')
  assert.deepEqual(res.json.topModels, [])
})

await check('?range 支持今天 / 全部 / 365 / 30 / 7，非法值回退今天', async () => {
  const today = await call(routes.get('/api/pulse/overview'), { url: '/api/pulse/overview?range=today' })
  assert.equal(today.json.range, 1)
  const all = await call(routes.get('/api/pulse/overview'), { url: '/api/pulse/overview?range=all' })
  assert.equal(all.json.range, 0)
  const year = await call(routes.get('/api/pulse/overview'), { url: '/api/pulse/overview?range=365' })
  assert.equal(year.json.range, 365)
  const thirty = await call(routes.get('/api/pulse/overview'), { url: '/api/pulse/overview?range=30' })
  assert.equal(thirty.json.range, 30)
  const seven = await call(routes.get('/api/pulse/overview'), { url: '/api/pulse/overview?range=7' })
  assert.equal(seven.json.range, 7)
  const bad = await call(routes.get('/api/pulse/overview'), { url: '/api/pulse/overview?range=abc' })
  assert.equal(bad.json.range, 1)
})

await check('overview 非 GET 返回 405', async () => {
  const res = await call(routes.get('/api/pulse/overview'), { method: 'POST' })
  assert.equal(res.status, 405)
})

await check('关闭 overviewEnabled 后概览不返回任何数据', async () => {
  const off = await postConfig({ overviewEnabled: false })
  assert.equal(off.json.config.overviewEnabled, false)
  const res = await call(routes.get('/api/pulse/overview'))
  assert.equal(res.status, 200)
  assert.equal(res.json.enabled, false)
  assert.equal(res.json.sessions, undefined, '关闭后不该带任何指标')

  const on = await postConfig({ overviewEnabled: true })
  assert.equal(on.json.config.overviewEnabled, true)
  const back = await call(routes.get('/api/pulse/overview'))
  assert.equal(back.json.enabled, true)
  assert.equal(back.json.sessions, 2)
})

console.log('\n[5] 开关')

await check('POST 关闭 → 返回并落盘', async () => {
  const res = await postConfig({ heatmapEnabled: false })
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.config.heatmapEnabled, false)

  const onDisk = JSON.parse(readFileSync(configFile, 'utf8'))
  assert.equal(onDisk.heatmapEnabled, false)
})

await check('关闭后 GET 配置反映 false', async () => {
  const res = await call(routes.get('/api/pulse/config'))
  assert.equal(res.json.config.heatmapEnabled, false)
})

await check('关闭后活跃度接口不返回数据（即使磁盘上有会话）', async () => {
  const res = await call(routes.get('/api/pulse/activity'))
  assert.equal(res.status, 200)
  assert.equal(res.json.enabled, false)
  assert.equal(res.json.total, 0)
  assert.deepEqual(res.json.days, [])
})

await check('重新打开后数据回来', async () => {
  const res = await postConfig({ heatmapEnabled: true })
  assert.equal(res.json.config.heatmapEnabled, true)

  const activity = await call(routes.get('/api/pulse/activity'))
  assert.equal(activity.json.enabled, true)
  assert.equal(activity.json.total, 2)
})

console.log('\n[6] 输入校验')

await check('非布尔值被拒绝，配置保持不变', async () => {
  const res = await postConfig({ heatmapEnabled: 'yes' })
  assert.equal(res.status, 400)
  assert.equal(res.json.ok, false)
  assert.ok(res.json.errors.heatmapEnabled)

  const config = await call(routes.get('/api/pulse/config'))
  assert.equal(config.json.config.heatmapEnabled, true)
})

await check('非 JSON Content-Type 返回 415', async () => {
  const res = await call(routes.get('/api/pulse/config'), {
    method: 'POST',
    body: { heatmapEnabled: false },
    headers: { 'content-type': 'text/plain' }
  })
  assert.equal(res.status, 415)
})

await check('非法 JSON 返回 400', async () => {
  const res = await postConfig('{ not json')
  assert.equal(res.status, 400)
})

await check('未知字段不落盘', async () => {
  const res = await postConfig({ nonsense: 1 })
  assert.equal(res.status, 200)
  const onDisk = JSON.parse(readFileSync(configFile, 'utf8'))
  // 配置字段全集：热力图开关 + 概览开关 + 默认指标。写死清单而不是比较长度，
  // 这样新增字段时必须显式改这里 —— 防止「顺手多存一个字段」悄悄发生。
  assert.deepEqual(Object.keys(onDisk).sort(), ['heatmapEnabled', 'metric', 'overviewEnabled'])
  assert.equal('nonsense' in onDisk, false)
})

await check('metric 接受合法值并落盘', async () => {
  const res = await postConfig({ metric: 'tokens' })
  assert.equal(res.status, 200)
  assert.equal(res.json.config.metric, 'tokens')
  const onDisk = JSON.parse(readFileSync(configFile, 'utf8'))
  assert.equal(onDisk.metric, 'tokens')

  const bad = await postConfig({ metric: 'nope' })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.errors.metric)
  // 拒绝整单写入：磁盘上的旧值必须还在。
  const after = JSON.parse(readFileSync(configFile, 'utf8'))
  assert.equal(after.metric, 'tokens')
})

await check('DELETE 返回 405', async () => {
  const res = await call(routes.get('/api/pulse/config'), { method: 'DELETE' })
  assert.equal(res.status, 405)
})

console.log('\n[7] 源码契约')

const indexSource = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8')
const clientSource = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

await check('配置文件是 pulse-overview-config.json，与 soul 不共用', () => {
  assert.ok(indexSource.includes('pulse-overview-config.json'))
  // 只查字符串字面量：注释里提到 soul-config.json 是在解释「不共用」，不算违规。
  assert.equal(/['"]soul-config/.test(indexSource), false)
})

await check('索引文件名带 overview 前缀，且能回退读改名前的旧文件', () => {
  // 0.3.0 之前包名是 dsh-pulse，索引叫 pulse-token-index.json。改名后若直接换路径，
  // 老用户升级会白扫一遍（141 会话 / 277 MB 约 47 秒）—— 所以读的时候要回退。
  assert.ok(indexSource.includes('pulse-overview-token-index.json'), '新索引文件名缺失')
  assert.ok(indexSource.includes('pulse-token-index.json'), '缺少对旧索引文件名的引用')
  assert.ok(indexSource.includes('legacyIndexPath'), '没有回退读取的入口')
  // 回退只应发生在 ENOENT 上：新文件存在却读坏了，应该报错而不是静默读旧的。
  assert.ok(/err\.code === 'ENOENT'/.test(indexSource), '回退没有限定在 ENOENT')
})

await check('宿主侧不解压 zstd', () => {
  assert.equal(/zstdDecompress|decompressSync|createDecompress|zlib/i.test(indexSource), false)
})

await check('没有侧栏图标（不占 sidebar.panellist）', () => {
  assert.equal(clientSource.includes('sidebar.panellist'), false)
  assert.equal(indexSource.includes('sidebar.panellist'), false)
})

await check('客户端只挂载 hero 与 settings 相关槽位', () => {
  assert.ok(clientSource.includes("'conversation.hero.options'"))
  assert.ok(clientSource.includes("'settings.section'"))
  assert.ok(clientSource.includes("'settings.section.icon'"))
  for (const forbidden of ['conversation.view', 'plugins.detail.section', 'conversation.session.header.actions']) {
    assert.equal(clientSource.includes(forbidden), false, `不应注册 ${forbidden}`)
  }
})

rmSync(home, { recursive: true, force: true })

if (!assertCount('verify-host', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name: failed, err } of failures) {
    console.log(`  ✗ ${failed}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
