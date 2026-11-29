// scripts/verify-placement.mjs — 热力图挂载位置回归（npm run verify，无浏览器）
//
// 为什么要单独一个脚本：热力图不在宿主给的槽位里渲染，而是用 portal 挂到
// HeroShell 的标题下方。这段逻辑依赖宿主的 DOM 结构（CSS Module 的类名后缀），
// 只做源码字符串断言证明不了「元素真的被插到标题后面、卸载时真的被摘掉」。
//
// 做法：造一棵假的 hero DOM（_composerHero > _stack > _headline + _body），
// 载入真实的 client/index.mjs，用一个极小的 React 垫片渲染热力图组件，断言：
//   - host 被追加进 _body（没有 _body 时插在 headline 之后）
//   - 组件返回的是指向 host 的 portal（不是行内渲染）
//   - 卸载后 host 从 DOM 里消失
//   - 找不到 hero 时先返回 null，超时后回退行内渲染
//
// 零依赖，直接 `node scripts/verify-placement.mjs` 运行。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 11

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

// ==================== 迷你 DOM ====================

class El {
  constructor(tag, className = '') {
    this.tagName = tag
    this.className = className
    this.children = []
    this.parentElement = null
    this.attrs = {}
    this.textContent = ''
    this.style = {}
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 922, height: 600, right: 922, bottom: 600 }
  }

  get previousElementSibling() {
    if (!this.parentElement) return null
    const index = this.parentElement.children.indexOf(this)
    return index > 0 ? this.parentElement.children[index - 1] : null
  }

  setAttribute(name, value) {
    this.attrs[name] = value
  }

  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child)
    child.parentElement = this
    this.children.push(child)
    return child
  }

  removeChild(child) {
    const index = this.children.indexOf(child)
    if (index >= 0) this.children.splice(index, 1)
    child.parentElement = null
  }

  insertAdjacentElement(position, el) {
    const parent = this.parentElement
    if (!parent) return null
    const index = parent.children.indexOf(this)
    parent.children.splice(position === 'afterend' ? index + 1 : index, 0, el)
    el.parentElement = parent
    return el
  }

  querySelector(selector) {
    for (const child of this.children) {
      if (matches(child, selector)) return child
      const found = child.querySelector(selector)
      if (found) return found
    }
    return null
  }
}

// 只实现测试真正用到的两种选择器：`[class*="_x"]` 与 `[attr]`。
function matches(el, selector) {
  const classMatch = selector.match(/^\[class\*="([^"]+)"\]$/)
  if (classMatch) return String(el.className).includes(classMatch[1])
  const attrMatch = selector.match(/^\[([\w-]+)\]$/)
  if (attrMatch) return Object.prototype.hasOwnProperty.call(el.attrs, attrMatch[1])
  return false
}

const documentBody = new El('body', '')
globalThis.document = {
  body: documentBody,
  querySelector: (selector) => documentBody.querySelector(selector),
  createElement: (tag) => new El(tag, '')
}

// 观察器不需要真的回调：本脚本只验证「挂上去 / 摘下来」的同步路径。
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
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
  useEffect(fn) {
    const frame = currentFrame
    const slot = frame.cursor++
    if (frame.ran[slot]) return
    frame.ran[slot] = true
    effectQueue.push({ fn, frame, slot })
  }
}

const portalCalls = []

function makeRequire() {
  return (id) => {
    if (id === 'react') return ReactStub
    if (id === 'react/jsx-runtime') {
      const jsx = (type, props) => ({ type, props: props || {} })
      return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    }
    if (id === 'react-dom') {
      return {
        createPortal(children, target) {
          portalCalls.push({ children, target })
          return { type: 'portal', props: { children, target } }
        }
      }
    }
    throw new Error(`客户端 require 了未预期的模块：${id}`)
  }
}

const clientUrl = new URL('../client/index.mjs', import.meta.url).href

function buildHeroDom({ withBody = true } = {}) {
  documentBody.children.length = 0
  const composer = new El('div', 'x1_composerHero')
  const stack = new El('div', 'x2_stack')
  const headline = new El('div', 'x3_headline')
  const titleGroup = new El('span', 'x4_titleGroup')
  headline.appendChild(titleGroup)
  stack.appendChild(headline)
  let heroBody = null
  if (withBody) {
    heroBody = new El('div', 'x5_body')
    stack.appendChild(heroBody)
  }
  composer.appendChild(stack)
  documentBody.appendChild(composer)
  return { composer, stack, headline, heroBody }
}

function resetRuntime() {
  frames.clear()
  effectQueue.length = 0
  portalCalls.length = 0
  dirty = false
}

let loadCounter = 0

// 载入真实客户端、跑 apply、取出热力图组件。
async function loadHeatmap() {
  let loaded = null
  const previous = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(def) { loaded = def } } }
  const requireFn = makeRequire()

  await import(`${clientUrl}?placement=${loadCounter++}`)
  globalThis.window = previous

  const client = loaded.factory(requireFn)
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
  // 槽位要等配置读取完成（ready）才注册，这里让一个宏任务过去。
  await new Promise((resolve) => setTimeout(resolve, 0))
  const hero = registered.find((r) => r.spec.id === 'pulse-heatmap')
  assert.ok(hero, '没有注册热力图槽位')
  return hero.component
}

async function renderHeatmap(Comp) {
  const frame = frames.get('heatmap') || { values: [], ran: [], cursor: 0, cleanups: [] }
  frames.set('heatmap', frame)

  const props = { t: (key) => key }

  let tree = null
  for (let i = 0; i < 6; i++) {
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
  }
  return tree
}

function find(node, pred, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) find(item, pred, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  const kids = node.props && node.props.children
  const list = Array.isArray(kids) ? kids : kids ? [kids] : []
  for (const child of list) find(child, pred, out)
  return out
}

function cleanupAll() {
  const frame = frames.get('heatmap')
  if (!frame) return
  for (let i = frame.cleanups.length - 1; i >= 0; i--) {
    if (typeof frame.cleanups[i] === 'function') frame.cleanups[i]()
  }
}

globalThis.fetch = async (url) => {
  if (String(url).includes('/api/pulse/config')) {
    return { json: async () => ({ ok: true, config: { heatmapEnabled: true }, configError: null }) }
  }
  const days = Array.from({ length: 371 }, (_, i) => {
    const d = new Date(2025, 10, 24 + i)
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const count = i % 7
    return { date, count, level: Math.min(4, Math.floor(count / 2)) }
  })
  return {
    json: async () => ({
      ok: true,
      enabled: true,
      weeks: 53,
      days,
      max: 6,
      total: 88,
      today: days[days.length - 1].date
    })
  }
}

// ==================== 场景一：正常结构 ====================

const heroDom = buildHeroDom()
// 输入框卡片：宽度 922（El.getBoundingClientRect 的固定值）。
// 必须在组件渲染前就在 DOM 里 —— width 同步跑在首次 attach 时。
const composerCard = new El('div', 'x_composerCard')
composerCard.setAttribute('data-composer-card', '')
documentBody.appendChild(composerCard)
resetRuntime()
const Heatmap = await loadHeatmap()
let tree = await renderHeatmap(Heatmap)
// 等活跃度请求落地，拿到有格子的 ready 状态。
await new Promise((resolve) => setTimeout(resolve, 0))
tree = await renderHeatmap(Heatmap)

await check('host 被追加进 _body（而不是留在槽位那一行）', () => {
  assert.equal(heroDom.heroBody.children.length, 1)
  const host = heroDom.heroBody.children[0]
  assert.ok(Object.prototype.hasOwnProperty.call(host.attrs, 'data-dsh-pulse-hero'))
})

await check('重复 attach 不会插入第二个 host', async () => {
  // 再渲染一轮（模拟宿主重渲染）：attach 只会在 host 缺失或换了父节点时动作。
  await renderHeatmap(Heatmap)
  assert.equal(heroDom.heroBody.children.length, 1)
})

await check('组件返回指向 host 的 portal', () => {
  assert.equal(tree && tree.type, 'portal')
  const host = heroDom.heroBody.children[0]
  assert.equal(tree.props.target, host)
  assert.equal(portalCalls.length >= 1, true)
  assert.equal(portalCalls[portalCalls.length - 1].target, host)
})

await check('portal 内容是热力图（pulse-hero）', () => {
  const content = tree.props.children
  assert.equal(content.props.className, 'pulse-hero')
})

await check('host 宽度等于输入框卡片（data-composer-card）', () => {
  const host = heroDom.heroBody.children[0]
  assert.equal(host.style.width, '922px')
  assert.equal(host.style.alignSelf, 'center')
})

await check('浮层渲染在卡片内部（不 portal 到 body，避免撑出滚动条）', async () => {
  const host = heroDom.heroBody.children[0]
  const cell = find(tree, (n) => n.props && n.props.role === 'img')[0]
  assert.ok(cell, '没有找到可 hover 的格子')
  cell.props.onMouseEnter({
    currentTarget: {
      getBoundingClientRect: () => ({ left: 100, top: 20, width: 10, height: 10, bottom: 30 }),
      closest: () => host
    }
  })
  const next = await renderHeatmap(Heatmap)
  const tips = find(next, (n) => n.props && n.props.className === 'pulse-tip')
  assert.equal(tips.length, 1)
  assert.equal(tips[0].props['data-below'], '1')
  assert.equal(portalCalls.filter((p) => p.target === documentBody).length, 0)
})

await check('卸载后 host 从 _body 移除', () => {
  cleanupAll()
  assert.equal(heroDom.heroBody.children.length, 0)
})

// ==================== 场景二：没有 _body 的版本 ====================

const noBodyDom = buildHeroDom({ withBody: false })
resetRuntime()
const HeatmapNoBody = await loadHeatmap()
await renderHeatmap(HeatmapNoBody)

await check('没有 _body 时插在 headline 之后', () => {
  const host = noBodyDom.stack.children[1]
  assert.ok(host, 'stack 里没有第二个子节点')
  assert.ok(Object.prototype.hasOwnProperty.call(host.attrs, 'data-dsh-pulse-hero'))
  assert.equal(noBodyDom.stack.children[0], noBodyDom.headline)
})

// ==================== 场景三：找不到 hero ====================

documentBody.children.length = 0
resetRuntime()
const HeatmapNoHero = await loadHeatmap()
const noHeroTree = await renderHeatmap(HeatmapNoHero)

await check('找不到 hero 时先不渲染（等挂载点）', () => {
  assert.equal(noHeroTree, null)
})

await check('超时后回退为行内渲染（功能不丢）', async () => {
  // 把定时器改成同步执行，模拟 1.5 秒过去（不真的等）。
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn) => { fn(); return 0 }
  frames.delete('heatmap')
  resetRuntime()
  try {
    const treeFallback = await renderHeatmap(HeatmapNoHero)
    // 用 portal 不可用时的同一个回退分支：返回 pulse-hero 本身。
    assert.ok(treeFallback)
    assert.equal(treeFallback.props.className, 'pulse-hero')
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
})

// ==================== 源码契约 ====================

const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

await check('选择器与 host 属性都在源码里（改结构时能被 grep 到）', () => {
  assert.ok(source.includes('"_composerHero"'))
  assert.ok(source.includes('"_headline"'))
  assert.ok(source.includes('"_titleGroup"'))
  assert.ok(source.includes('data-dsh-pulse-hero'))
})

if (!assertCount('verify-placement', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
