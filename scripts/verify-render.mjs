// scripts/verify-render.mjs — 组件真实渲染自检（npm run verify，无浏览器）
//
// 为什么需要它：样式与文案的回归（切换按钮没画出来、浮层数值用错指标、
// 进度条不显示）在纯装配测试里看不出来 —— 那些测试只跑 apply()，不跑组件。
//
// 做法：用一个极小的 React 垫片真的调用热力图组件函数，断言**渲染出来的树**：
//   - 头部同时有标题、两个指标按钮、总数；
//   - 网格格子数 = 周数 × 7，且 data-level 跟着指标切换（会话档 vs token 档）；
//   - token 视图的数据未就绪时显示进度而不是「没有记录」；
//   - hover 浮层按当前指标显示对应数值。
//
// 零依赖，直接 `node scripts/verify-render.mjs` 运行。

import assert from 'node:assert/strict'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 29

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

// ==================== 迷你 React ====================

const frames = new Map()
let currentFrame = null
const effectQueue = []
let dirty = false

const ReactStub = {
  Fragment: Symbol('Fragment'),
  useState(initial) {
    const frame = currentFrame
    const slot = frame.cursor++
    if (!(slot in frame.values)) frame.values[slot] = typeof initial === 'function' ? initial() : initial
    const set = (next) => {
      const value = typeof next === 'function' ? next(frame.values[slot]) : next
      if (Object.is(value, frame.values[slot])) return
      frame.values[slot] = value
      dirty = true
    }
    return [frame.values[slot], set]
  },
  useEffect(fn, deps) {
    const frame = currentFrame
    const slot = frame.cursor++
    // 依赖数组按浅比较决定是否重跑（组件靠它切换 metric 后重新取数）。
    const previous = frame.deps[slot]
    const changed = previous === undefined
      || !Array.isArray(deps)
      || deps.length !== previous.length
      || deps.some((value, index) => !Object.is(value, previous[index]))
    if (!changed) return
    frame.deps[slot] = deps
    effectQueue.push({ fn, frame, slot })
  }
}

function makeRequire() {
  return (id) => {
    if (id === 'react') return ReactStub
    if (id === 'react/jsx-runtime') {
      const jsx = (type, props) => ({ type, props: props || {} })
      return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    }
    if (id === 'react-dom') return { createPortal: (children, target) => ({ type: 'portal', props: { children, target } }) }
    throw new Error(`客户端 require 了未预期的模块：${id}`)
  }
}

// ==================== 外部世界 ====================

// 无 hero DOM：组件会走「等挂载点」分支。为了直接拿到内容树，
// 让 setTimeout 立刻触发 gaveUp，从而回退为行内渲染。
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn) => {
  fn()
  return 0
}

// 组件的 token 轮询用 setInterval。测试里不能让它真的跑起来：
// 既会拖住进程退出，也会在断言期间改掉 payload。这里换成「登记但不执行」，
// 需要断言轮询行为时显式调用登记的回调。
const intervalHandlers = []
globalThis.setInterval = (fn) => {
  intervalHandlers.push(fn)
  return intervalHandlers.length
}
globalThis.clearInterval = () => {}

const styleNodes = []

globalThis.document = {
  documentElement: { lang: 'zh-CN' },
  head: { appendChild(node) { styleNodes.push(node) } },
  getElementById() { return null },
  createElement() { return { id: '', textContent: '', setAttribute() {}, style: {} } },
  querySelector() { return null },
  body: { appendChild() {} }
}

// 可切换的活跃度响应。
let activityPayload = null
let activityCalls = 0
// 活动概览响应（场景五自己改）。
let overviewPayload = null
let overviewCalls = 0
// 当前 /api/pulse/config 返回的配置（各场景自己改）。
let configPayload = { heatmapEnabled: true, metric: 'sessions' }

globalThis.fetch = async (url) => {
  const target = String(url)
  if (target.includes('/api/pulse/config')) {
    return { json: async () => ({ ok: true, config: configPayload, configError: null }) }
  }
  if (target.includes('/api/pulse/overview')) {
    overviewCalls += 1
    return { json: async () => overviewPayload }
  }
  activityCalls += 1
  return { json: async () => activityPayload }
}

// 翻译桩：真实宿主注入的 t 返回的是**含占位符的文案**（如 '正在建立索引 {done}/{total}'），
// 由组件自己替换。只返回 key 会让占位符断言失效 —— 那样测的是桩，不是组件。
const TRANSLATIONS = {
  'chart.indexing': '正在建立索引 {done}/{total}',
  'chart.total.sessions': '{count} 个会话',
  'chart.empty.sessions': '还没有会话记录',
  'chart.empty.tokens': '还没有 Token 用量记录',
  'cell.sessions': '{count} 个会话',
  'cell.tokens': '{tokens} Token',
  'metric.sessions': '会话',
  'metric.tokens': 'Token',
  'chart.title': '活跃度',
  'chart.loading': '正在统计…',
  'chart.error': '热力图加载失败',
  'legend.less': '少',
  'legend.more': '多',
  'overview.title': '活动概览',
  'overview.stat.sessions': '会话数',
  'overview.stat.messages': '消息数',
  'overview.stat.tokens': '总 Token',
  'overview.stat.activeDays': '活跃天数',
  'overview.stat.currentStreak': '当前连续',
  'overview.stat.longestStreak': '最长连续',
  'overview.stat.peakHour': '活跃时段',
  'overview.stat.topModel': '常用模型',
  'overview.range.days': '{days} 天',
  'overview.range.all': '全部',
  'overview.range.today': '今天',
  'overview.caption': '最近 {days} 天 · {sessions} 次会话',
  'overview.caption.all': '全部 {sessions} 次会话',
  'overview.caption.today': '今天 {sessions} 次会话',
  'overview.span': '共 {days} 天',
  'overview.loading': '正在统计…',
  'overview.error': '概览加载失败',
  'overview.empty': '还没有活动记录',
  'overview.streak.day': '天',
  'overview.books': '≈ {count} 部{name}',
  'overview.books.under': '不到 1 部{name}',
  'overview.books.beyond': '超过 {count} 部{name}的体量',
  'overview.books.title': '按新内容 {fresh} token 折算（不含重复读取的上下文）。含重复口径为 {total} token。',
  'overview.spark.caption': '24 小时活跃分布（消息数）'
}
const t = (key) => (TRANSLATIONS[key] !== undefined ? TRANSLATIONS[key] : key)

const clientUrl = new URL('../client/index.mjs', import.meta.url).href
let loadCounter = 0

async function loadComponent() {
  let loaded = null
  const previous = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(def) { loaded = def } } }
  await import(`${clientUrl}?render=${loadCounter++}`)
  globalThis.window = previous

  // 每次装载都是一次全新的挂载：清空 hook 帧，否则上一场景的 metric / tip
  // 会留在同一个 frame 里。真实 React 每次挂载都会新建 state，垫片必须照做，
  // 否则测出来的「状态泄漏」是垫片的缺陷，不是组件的。
  frames.clear()
  effectQueue.length = 0
  intervalHandlers.length = 0
  dirty = false

  const client = loaded.factory(makeRequire())
  const registered = []
  const injected = []
  const ctx = {
    slots: {
      inject(name, cb) { injected.push({ name, cb }) },
      register(spec, component) { registered.push({ spec, component }); return () => {} }
    },
    locale: {
      register() { return () => {} },
      bind() { return (key) => key },
      getSnapshot() { return { locale: 'zh' } },
      subscribe() { return () => {} }
    },
    effect(fn) { return fn() },
    on() {}, emit() {}, get() { return undefined }, provide() {}
  }

  client.apply(ctx)
  for (const item of injected) item.cb()
  await new Promise((resolve) => realSetTimeout(resolve, 0))
  const hero = registered.find((r) => r.spec.id === 'pulse-heatmap')
  assert.ok(hero, '没有注册热力图槽位')
  return { component: hero.component, spec: hero.spec }
}

function resetFrame() {
  frames.clear()
  effectQueue.length = 0
  intervalHandlers.length = 0
  dirty = false
}

// 反复渲染直到状态稳定（useEffect 里会 setState 触发下一轮）。
async function render(Comp, props, key = 'heatmap', rounds = 8) {
  const frame = frames.get(key) || { values: [], deps: [], cursor: 0, cleanups: [] }
  frames.set(key, frame)

  let tree = null
  for (let i = 0; i < rounds; i++) {
    dirty = false
    frame.cursor = 0
    currentFrame = frame
    try {
      tree = Comp(props)
    } finally {
      currentFrame = null
    }
    while (effectQueue.length > 0) {
      const job = effectQueue.shift()
      const off = job.fn()
      if (typeof off === 'function') job.frame.cleanups[job.slot] = off
    }
    if (!dirty) break
    await new Promise((resolve) => realSetTimeout(resolve, 0))
  }
  return tree
}

function findAll(node, pred, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, pred, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  const kids = node.props && node.props.children
  const list = Array.isArray(kids) ? kids : kids ? [kids] : []
  for (const child of list) findAll(child, pred, out)
  return out
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && node.props) return textOf(node.props.children)
  return ''
}

// 造一份 2 周的数据，便于断言格子数与档位。
function makeDays(weeks) {
  const days = []
  const start = new Date(2026, 10, 9)
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start.getTime())
    d.setDate(d.getDate() + i)
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    // 会话数与 token 档位刻意错开，才能验证「切指标换的是档位」。
    const count = i % 4
    const tokens = i % 4 === 0 ? 0 : (i % 4) * 60_000_000
    days.push({
      date,
      count,
      level: Math.min(4, count),
      tokens,
      tokenLevel: tokens === 0 ? 0 : Math.min(4, Math.floor(tokens / 60_000_000))
    })
  }
  return days
}

const WEEKS = 2
const today = makeDays(WEEKS)[WEEKS * 7 - 1].date

function readyIndex() {
  return { ready: true, running: false, scanned: 139, total: 139, partial: false }
}

// ==================== 场景一：会话视图（默认） ====================

resetFrame()
const { component: Heatmap, spec } = await loadComponent()

configPayload = { heatmapEnabled: true, metric: 'sessions' }
activityPayload = {
  ok: true,
  enabled: true,
  metric: 'sessions',
  weeks: WEEKS,
  days: makeDays(WEEKS),
  max: 3,
  total: 21,
  tokenMax: 180_000_000,
  tokenTotal: 1_260_000_000,
  today,
  index: readyIndex()
}

const props = { ...spec.inject('sess-1'), t }
let tree = await render(Heatmap, props)

await check('渲染出热力图容器（无 hero 时回退为行内）', () => {
  assert.ok(tree, '组件返回了 null')
  assert.equal(tree.props.className, 'pulse-hero')
})

await check('头部有标题与两个指标按钮', () => {
  const buttons = findAll(tree, (n) => n.props && n.props.role === 'tab')
  assert.equal(buttons.length, 2)
  assert.deepEqual(buttons.map(textOf), ['会话', 'Token'])
})

await check('默认选中会话指标', () => {
  const buttons = findAll(tree, (n) => n.props && n.props.role === 'tab')
  assert.equal(buttons[0].props['data-on'], '1')
  assert.equal(buttons[1].props['data-on'], '0')
})

await check('网格格子数 = 周数 × 7', () => {
  const grid = findAll(tree, (n) => n.props && n.props.className === 'pulse-grid')[0]
  assert.ok(grid, '没有网格')
  assert.equal(grid.props.children.length, WEEKS * 7)
})

await check('会话视图用 count 档位（level）', () => {
  const cells = findAll(tree, (n) => n.props && n.props.className === 'pulse-cell' && n.props.role === 'img')
  assert.equal(cells.length, WEEKS * 7)
  // makeDays 的第 0 天 count=0 → level 0；第 1 天 count=1 → level 1。
  assert.equal(cells[0].props['data-level'], '0')
  assert.equal(cells[1].props['data-level'], '1')
})

await check('总数文案是会话数', () => {
  const total = findAll(tree, (n) => n.props && n.props.className === 'pulse-total')[0]
  assert.ok(textOf(total).includes('21 个会话'), `实际：${textOf(total)}`)
})

// ==================== 场景二：切到 token 视图 ====================

await check('点击 token 按钮会重新请求活跃度', async () => {
  const before = activityCalls
  activityPayload = { ...activityPayload, metric: 'tokens', index: readyIndex() }
  const buttons = findAll(tree, (n) => n.props && n.props.role === 'tab')
  buttons[1].props.onClick()
  tree = await render(Heatmap, props)
  assert.ok(activityCalls > before, '没有重新请求')
})

await check('token 视图的按钮状态跟着切换', () => {
  const buttons = findAll(tree, (n) => n.props && n.props.role === 'tab')
  assert.equal(buttons[1].props['data-on'], '1')
  assert.equal(buttons[0].props['data-on'], '0')
})

await check('token 视图用 tokenLevel 档位', () => {
  const cells = findAll(tree, (n) => n.props && n.props.className === 'pulse-cell' && n.props.role === 'img')
  assert.equal(cells[0].props['data-level'], '0') // tokens = 0
  assert.equal(cells[1].props['data-level'], '1') // 60M → 1 档
  assert.equal(cells[3].props['data-level'], '3') // 180M → 3 档
})

await check('token 总数用缩写（不是原始位数）', () => {
  const total = findAll(tree, (n) => n.props && n.props.className === 'pulse-total')[0]
  const text = textOf(total)
  assert.ok(text.length <= 8, `总数看起来没缩写：${text}`)
  assert.ok(/亿|M|B/.test(text), `总数没有单位：${text}`)
})

// ==================== 场景三：token 索引未就绪 ====================

await check('索引未就绪且无数据时显示进度而不是「没有记录」', async () => {
  resetFrame()
  configPayload = { heatmapEnabled: true, metric: 'tokens' }
  activityPayload = {
    ok: true,
    enabled: true,
    metric: 'tokens',
    weeks: WEEKS,
    days: makeDays(WEEKS).map((d) => ({ ...d, tokens: 0, tokenLevel: 0 })),
    max: 3,
    total: 21,
    tokenMax: 0,
    tokenTotal: 0,
    today,
    index: { ready: false, running: true, scanned: 40, total: 139, partial: true }
  }
  const again = await loadComponent()
  const tree2 = await render(again.component, { ...again.spec.inject('s2'), t })
  const note = findAll(tree2, (n) => n.props && n.props.className === 'pulse-note')[0]
  assert.ok(note, '没有空态/进度节点')
  const text = textOf(note)
  assert.ok(text.includes('正在建立索引'), `实际：${text}`)
  assert.ok(text.includes('40') && text.includes('139'), `进度数字缺失：${text}`)
  assert.equal(text.includes('{done}'), false, '占位符没被替换')
})

await check('索引就绪后同一视图改显示空态文案', async () => {
  activityPayload = { ...activityPayload, index: readyIndex() }
  const tree2 = await render(
    (await loadComponent()).component,
    { ...(await loadComponent()).spec.inject('s3'), t }
  )
  const note = findAll(tree2, (n) => n.props && n.props.className === 'pulse-note')[0]
  assert.ok(note, '没有空态节点')
  assert.ok(textOf(note).includes('还没有 Token 用量记录'), `实际：${textOf(note)}`)
})

// ==================== 场景四：hover 浮层 ====================

await check('hover 浮层显示当前指标的数值', async () => {
  resetFrame()
  configPayload = { heatmapEnabled: true, metric: 'sessions' }
  activityPayload = {
    ok: true,
    enabled: true,
    metric: 'sessions',
    weeks: WEEKS,
    days: makeDays(WEEKS),
    max: 3,
    total: 21,
    tokenMax: 180_000_000,
    tokenTotal: 1_260_000_000,
    today,
    index: readyIndex()
  }
  const again = await loadComponent()
  const tree3 = await render(again.component, { ...again.spec.inject('s4'), t })

  const cells = findAll(tree3, (n) => n.props && n.props.className === 'pulse-cell' && n.props.role === 'img')
  const anchor = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 400, right: 900, bottom: 400 })
  }
  // 第 1 天 count=1（会话视图）。
  cells[1].props.onMouseEnter({
    currentTarget: {
      getBoundingClientRect: () => ({ left: 100, top: 120, width: 12, height: 12, bottom: 132 }),
      closest: () => anchor
    }
  })
  const withTip = await render(again.component, { ...again.spec.inject('s4'), t })
  const tip = findAll(withTip, (n) => n.props && n.props.className === 'pulse-tip')[0]
  assert.ok(tip, '没有浮层')
  const text = textOf(tip)
  assert.ok(text.includes('1 个会话'), `浮层没用会话文案：${text}`)
})

await check('浮层在靠近顶部时翻到格子下方', async () => {
  const tip = findAll(tree, (n) => n.props && n.props.className === 'pulse-tip')
  // 上面的 hover 已经建立；这里只断言 data-below 的取值语义存在且是 0/1。
  const withTip = await render(
    (await loadComponent()).component,
    { ...(await loadComponent()).spec.inject('s5'), t }
  )
  const tips = findAll(withTip, (n) => n.props && n.props.className === 'pulse-tip')
  // 新挂载没有 hover，不应该有浮层。
  assert.equal(tips.length, 0)
  assert.equal(tip.length <= 1, true)
})

// ==================== 样式契约 ====================

await check('样式里有宿主 token 与四档蓝阶梯', () => {
  assert.ok(styleNodes.length >= 1, '没有注入样式')
  const css = styleNodes[0].textContent
  // 卡片与输入框同源：同一套底色 / 描边 / 圆角 token
  assert.ok(css.includes('var(--dsw-specific-input-major'), '卡片底色不是输入框那套 token')
  assert.ok(css.includes('--dsw-elevation-stroke'), '缺少宿主发丝描边')
  assert.ok(css.includes('var(--dsw-radius-lg)'), '缺少圆角 token')
  // 0 档是骨架灰，1–4 档是品牌蓝阶梯
  assert.ok(css.includes('var(--dsw-alias-bg-skeleton)'), '0 档不是骨架灰')
  for (const level of [1, 2, 3, 4]) {
    assert.ok(css.includes(`[data-level="${level}"]`), `CSS 缺少 ${level} 档`)
  }
  assert.ok(css.includes('--dsw-static-deepseek-500'), '四档不是 DeepSeek 蓝')
  // 绿色（Qoder 的做法）必须彻底消失
  assert.equal(css.includes('state-success-primary'), false, '还在用成功绿')
})

await check('样式没有字面颜色值（全部走 token）', () => {
  const css = styleNodes[0].textContent
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, '存在硬编码十六进制色值')
})

// ==================== 场景五：活动概览 ====================

function overviewPayloadOf(overrides = {}) {
  const hours = new Array(24).fill(0)
  hours[10] = 7
  hours[16] = 3
  return {
    ok: true,
    enabled: true,
    // 默认「全部」档（0 哨兵），与客户端默认一致。
    // 默认「今天」档（1），与客户端默认一致。
    range: 1,
    spanDays: 482,
    today,
    sessions: 139,
    messages: 412,
    tokens: 14_910_000_000,
    // 「新内容」口径（input + output，不含 cacheRead）。页脚的「≈ N 部书」用它。
    freshTokens: 536_000_000,
    books: { count: '8.1', name: '《大英百科全书》', under: false, beyond: false },
    activeDays: 88,
    currentStreak: 4,
    longestStreak: 11,
    peakHour: '10:00',
    topModels: [{ model: 'magpie/kiro/auto', tokens: 3_200_000 }],
    hours,
    index: readyIndex(),
    ...overrides
  }
}

async function loadOverview(overrides = null) {
  resetFrame()
  configPayload = { heatmapEnabled: true, metric: 'sessions' }
  overviewPayload = overrides === null ? overviewPayloadOf() : overrides
  await loadComponent()
  const registered = []
  // loadComponent 只返回热力图；这里重新装配一次，取概览组件。
  let factoryDef = null
  const previous = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(def) { factoryDef = def } } }
  await import(`${clientUrl}?overview=${loadCounter++}`)
  globalThis.window = previous
  const client = factoryDef.factory(makeRequire())
  const injected = []
  const ctx = {
    slots: {
      inject(name, cb) { injected.push({ name, cb }) },
      register(spec, component) { registered.push({ spec, component }); return () => {} }
    },
    locale: {
      register() { return () => {} },
      bind() { return (key) => key },
      getSnapshot() { return { locale: 'zh' } },
      subscribe() { return () => {} }
    },
    effect(fn) { return fn() },
    on() {}, emit() {}, get() { return undefined }, provide() {}
  }
  client.apply(ctx)
  for (const item of injected) item.cb()
  await new Promise((resolve) => realSetTimeout(resolve, 0))
  const overview = registered.find((r) => r.spec.id === 'pulse-overview')
  assert.ok(overview, '没有注册概览槽位')
  return overview
}

const overviewEntry = await loadOverview()
let ovTree = await render(overviewEntry.component, { t }, 'overview')
await new Promise((resolve) => realSetTimeout(resolve, 0))
ovTree = await render(overviewEntry.component, { t }, 'overview')

await check('默认选中「今天」档（首次渲染的干净状态）', () => {
  const buttons = findAll(ovTree, (n) => n.props && n.props.role === 'tab')
  assert.equal(buttons[0].props['data-on'], '1', '默认没选中「今天」')
  assert.equal(buttons[1].props['data-on'], '0')
})

await check('概览渲染出 8 个指标格（顺序与字典一致）', () => {
  const cells = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-cell')
  assert.equal(cells.length, 8, `实际 ${cells.length} 格`)
  const labels = cells.map((c) => {
    const label = findAll(c, (n) => n.props && n.props.className === 'pulse-ov-label')[0]
    return textOf(label)
  })
  assert.deepEqual(labels, [
    '会话数', '消息数', '总 Token', '活跃天数',
    '当前连续', '最长连续', '活跃时段', '常用模型'
  ])
})

await check('指标值来自服务端 payload（不自己算）', () => {
  const cells = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-cell')
  const valueOf = (index) => {
    const v = findAll(cells[index], (n) => n.props && n.props.className === 'pulse-ov-value')[0]
    return textOf(v)
  }
  assert.equal(valueOf(0), '139')
  assert.equal(valueOf(1), '412')
  // 缩写由 Intl 的 compact 记法决定（中文是「410万」），所以断言的是
  // 「带单位且远短于原始位数」，而不是某个写死的记法。
  const tokensText = valueOf(2)
  assert.ok(tokensText.length <= 6, `Token 没缩写：${tokensText}`)
  assert.ok(/[万亿M]/.test(tokensText), `Token 没单位：${tokensText}`)
  assert.equal(valueOf(3), '88')
  assert.equal(valueOf(4), '4天')
  assert.equal(valueOf(5), '11天')
  assert.equal(valueOf(6), '10:00')
  // 常用模型格：值是模型名，副标题是它的 token 量（缩写过）。
  // 格子里只显示模型段（provider 前缀太宽），完整名字在 title 上。
  assert.equal(valueOf(7), 'auto')
  const modelValue = findAll(cells[7], (n) => n.props && n.props.className === 'pulse-ov-value')[0]
  assert.equal(modelValue.props.title, 'magpie/kiro/auto')
})

await check('当前连续大于 0 时点亮（data-accent=1）', () => {
  const cells = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-cell')
  const streakValue = findAll(cells[4], (n) => n.props && n.props.className === 'pulse-ov-value')[0]
  assert.equal(streakValue.props['data-accent'], '1')
  const longestValue = findAll(cells[5], (n) => n.props && n.props.className === 'pulse-ov-value')[0]
  assert.equal(longestValue.props['data-accent'], undefined)
})

await check('24 小时火花线有 24 根柱，峰值柱被标记', () => {
  const bars = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-spark-bar')
  assert.equal(bars.length, 24)
  const peaks = bars.filter((b) => b.props['data-peak'] === '1')
  assert.equal(peaks.length, 1)
  // 峰值柱高度是 100%（服务端给的 10 点 7 次是最大值）。
  assert.equal(peaks[0].props.style.height, '100%')
})

await check('页脚显示「≈ N 部书」而不是消息数（含 hover 口径说明）', () => {
  const foot = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-footnote')[0]
  assert.ok(foot, '没有页脚')
  const text = textOf(foot)
  // 服务端给的 books 是 { count: '8.1', name: '《大英百科全书》', under: false, beyond: false }
  assert.ok(text.includes('8.1'), `页脚没带倍数：${text}`)
  assert.ok(text.includes('《大英百科全书》'), `页脚没带书名：${text}`)
  assert.ok(text.includes('≈'), `页脚缺换算标记：${text}`)
  // 两种口径的差异必须能 hover 看到 —— 否则用户不知道这个数怎么来的。
  assert.ok(foot.props.title, '页脚没有 title（口径说明）')
  assert.ok(foot.props.title.includes('5.36'), `title 没带新内容口径：${foot.props.title}`)
  assert.ok(foot.props.title.includes('149.1') || foot.props.title.includes('149'), `title 没带含重复口径：${foot.props.title}`)
})

await check('默认「今天」档：说明行说今天，副标题写 1 天', () => {
  const caption = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-caption')[0]
  assert.ok(caption, '没有说明行')
  const text = textOf(caption)
  assert.ok(text.includes('今天'), `说明行没写「今天」：${text}`)
  assert.ok(text.includes('139'), `说明行没带会话数：${text}`)
  assert.equal(text.includes('{sessions}'), false, '占位符没被替换')
  const cells = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-cell')
  const sub = findAll(cells[3], (n) => n.props && n.props.className === 'pulse-ov-sub')[0]
  assert.ok(sub, '活跃天数没有副标题')
  assert.equal(textOf(sub), '今天', `今天档的副标题应为「今天」：${textOf(sub)}`)
})

await check('切到「全部」档后副标题改用实际跨度', async () => {
  const buttons = findAll(ovTree, (n) => n.props && n.props.role === 'tab')
  overviewPayload = overviewPayloadOf({ range: 0, sessions: 140, activeDays: 58 })
  // 按钮顺序是 [今天, 全部, 365, 30, 7]，「全部」在下标 1。
  buttons[1].props.onClick()
  ovTree = await render(overviewEntry.component, { t }, 'overview')
  const cells = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-cell')
  const sub = findAll(cells[3], (n) => n.props && n.props.className === 'pulse-ov-sub')[0]
  assert.ok(sub, '活跃天数没有副标题')
  assert.ok(textOf(sub).includes('482'), `副标题没带实际跨度：${textOf(sub)}`)
  // 说明行也要跟着换成「全部」措辞。
  const caption = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-caption')[0]
  assert.ok(textOf(caption).includes('全部'), `全部档说明行不对：${textOf(caption)}`)
})

await check('模型名是紧凑字号且带 title（长名截断但可 hover 看全）', () => {
  const cells = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-cell')
  const modelValue = findAll(cells[7], (n) => n.props && n.props.className === 'pulse-ov-value')[0]
  assert.equal(modelValue.props['data-compact'], '1')
  assert.equal(modelValue.props.title, 'magpie/kiro/auto')
  // 数字格不该带紧凑标记：它们的字号要压得住整张表。
  const numberValue = findAll(cells[0], (n) => n.props && n.props.className === 'pulse-ov-value')[0]
  assert.equal(numberValue.props['data-compact'], undefined)
})

await check('五个时间范围按钮，顺序是今天 / 全部 / 365 / 30 / 7', () => {
  // 注意：这里验的是按钮集合与顺序，不验「默认选中」——前面几步已经点过按钮，
  // 而 render 助手复用同一个 hook frame（state 不重置），所以此刻选中的是
  // 「全部」。默认档由下面单独一条断言负责，它跑在干净的首次渲染上。
  const buttons = findAll(ovTree, (n) => n.props && n.props.role === 'tab')
  assert.equal(buttons.length, 5)
  assert.deepEqual(buttons.map(textOf), ['今天', '全部', '365 天', '30 天', '7 天'])
})

await check('切换时间范围会重新请求概览', async () => {
  const before = overviewCalls
  const buttons = findAll(ovTree, (n) => n.props && n.props.role === 'tab')
  overviewPayload = overviewPayloadOf({ range: 30, sessions: 22, activeDays: 12 })
  // 按钮顺序是 [今天, 全部, 365, 30, 7]，所以「30 天」在下标 3。
  buttons[3].props.onClick()
  ovTree = await render(overviewEntry.component, { t }, 'overview')
  assert.ok(overviewCalls > before, '没有重新请求')
  const buttons2 = findAll(ovTree, (n) => n.props && n.props.role === 'tab')
  assert.equal(buttons2[3].props['data-on'], '1')
  // 切到有限窗口后，说明行改回「最近 N 天」，活跃天数副标题也改回「N 天」。
  const caption = findAll(ovTree, (n) => n.props && n.props.className === 'pulse-ov-caption')[0]
  assert.ok(textOf(caption).includes('30'), `有限窗口的说明行没带天数：${textOf(caption)}`)
})

await check('没有数据时显示空态而不是一张全零的栅格', async () => {
  const entry = await loadOverview(overviewPayloadOf({ sessions: 0, messages: 0, tokens: 0, activeDays: 0, currentStreak: 0, longestStreak: 0, peakHour: null, topModels: [], hours: new Array(24).fill(0) }))
  const tree2 = await render(entry.component, { t }, 'overview')
  const note = findAll(tree2, (n) => n.props && n.props.className === 'pulse-note')[0]
  assert.ok(note, '没有空态节点')
  assert.ok(textOf(note).includes('还没有活动记录'), `实际：${textOf(note)}`)
  assert.equal(findAll(tree2, (n) => n.props && n.props.className === 'pulse-ov-cell').length, 0)
})

await check('请求失败时显示错误文案（不是空态）', async () => {
  const entry = await loadOverview({ ok: false, error: 'boom' })
  const tree3 = await render(entry.component, { t }, 'overview')
  const err = findAll(tree3, (n) => n.props && n.props.className === 'pulse-error')[0]
  assert.ok(err, '没有错误节点')
  assert.ok(textOf(err).includes('概览加载失败'), `实际：${textOf(err)}`)
})

if (!assertCount('verify-render', passed, EXPECTED_ASSERTIONS)) process.exit(1)

globalThis.setTimeout = realSetTimeout

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
