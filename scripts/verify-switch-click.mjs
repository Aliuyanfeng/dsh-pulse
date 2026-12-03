// 行为测试：真的渲染 PulseSettings 并模拟点击开关，验证状态能切换。
//
// 关键：这个桩要模拟真实 React 的渲染循环 —— useState 的 state 跨渲染保留，
// useEffect 只在首次挂载时跑一次（否则 subscribe 会重复注册或根本跑不到）。
import { readFileSync } from 'node:fs'

const styleNodes = []

// —— React 桩：支持跨渲染保留 state + 首次挂载跑 effect ——
function makeReact() {
  const hooks = []      // 每个 hook 槽位
  let cursor = 0
  let mounted = false
  let rerender = null
  let pendingEffects = []

  const React = {
    useState(init) {
      const i = cursor++
      if (hooks[i] === undefined) {
        hooks[i] = { kind: 'state', value: typeof init === 'function' ? init() : init }
      }
      const h = hooks[i]
      const set = (v) => {
        const next = typeof v === 'function' ? v(h.value) : v
        if (next !== h.value) {
          h.value = next
          if (rerender) rerender()
        }
      }
      return [h.value, set]
    },
    useEffect(fn) {
      const i = cursor++
      // 只在首次挂载时执行（依赖数组为空），模拟真实语义
      if (!mounted) {
        hooks[i] = { kind: 'effect' }
        pendingEffects.push(fn)
      }
    },
    useMemo: (fn) => { cursor++; return fn() },
    useRef: (v) => {
      const i = cursor++
      if (hooks[i] === undefined) hooks[i] = { kind: 'ref', value: { current: v } }
      return hooks[i].value
    },
    useCallback: (fn) => { cursor++; return fn },
    createElement: (type, props, ...kids) => ({ type, props: { ...(props || {}), children: kids } }),
    Fragment: Symbol('Fragment'),
    __beginRender() { cursor = 0 },
    __endRender() {
      if (!mounted) {
        mounted = true
        for (const fn of pendingEffects) { try { fn() } catch { /* 忽略 */ } }
        pendingEffects = []
      }
    },
    __setRerender(fn) { rerender = fn },
    __reset() { hooks.length = 0; cursor = 0; mounted = false; pendingEffects = [] }
  }
  return React
}

const React = makeReact()

globalThis.document = {
  head: { appendChild(n) { styleNodes.push(n) } },
  getElementById: () => null,
  createElement: (t) => ({ tagName: t, id: '', textContent: '' }),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  documentElement: { appendChild() {} },
  body: { appendChild() {}, querySelectorAll: () => [] }
}
globalThis.window = { __ModuleLoader__: { load(d) { globalThis.__def = d } } }
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.MutationObserver = class { observe() {} disconnect() {} }

const posts = []
let serverConfig = { heatmapEnabled: true, overviewEnabled: true, metric: 'sessions' }

globalThis.fetch = async (url, init) => {
  if (init && init.method === 'POST') {
    const patch = JSON.parse(init.body)
    posts.push(patch)
    serverConfig = { ...serverConfig, ...patch }
  }
  return { ok: true, json: async () => ({ ok: true, config: serverConfig }) }
}

const requireShim = (id) => {
  if (id === 'react') return React
  if (id === 'react/jsx-runtime') {
    const jsx = (t, p) => ({ type: t, props: p || {} })
    return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
  }
  if (id === 'react-dom') return {}
  if (id === '@deepseek-ai/dsh-client-ui-primitives') return {}
  throw new Error('unexpected: ' + id)
}

await import('../client/index.mjs?click=' + Date.now())
const api = globalThis.__def.factory(requireShim)

let settingsComp = null
let settingsProps = null
const ctx = {
  slots: {
    inject: (name, cb) => { try { cb() } catch { /* 忽略 */ } },
    register: (spec, comp) => {
      if (spec && spec.name === 'settings.section') {
        settingsComp = comp
        settingsProps = spec.inject ? spec.inject() : {}
      }
      return () => {}
    }
  },
  locale: { register: () => () => {}, bind: () => (k) => k },
  effect: (fn) => { try { fn() } catch { /* 忽略 */ } ; return () => {} },
  inject: (deps, cb) => { try { cb({}) } catch { /* 忽略 */ } }
}

api.apply(ctx)
await new Promise((r) => setTimeout(r, 50))

if (!settingsComp) {
  console.log('✗ 没有注册 settings.section')
  process.exit(1)
}

let lastTree = null
function render() {
  React.__beginRender()
  const tree = settingsComp({ ...settingsProps, t: (k) => k })
  React.__endRender()
  lastTree = tree
  return tree
}

// 每次 state 更新后自动重渲染，模拟 React
React.__setRerender(() => { render() })

function findSwitches(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.props && node.props.role === 'switch') out.push(node)
  const kids = node.props && node.props.children
  if (Array.isArray(kids)) for (const k of kids) findSwitches(k, out)
  else if (kids && typeof kids === 'object') findSwitches(kids, out)
  return out
}

render()
let switches = findSwitches(lastTree)
console.log('找到开关数:', switches.length)
if (switches.length !== 2) { console.log('✗ 预期 2 个开关'); process.exit(1) }

console.log('')
let ok = true

// —— 开关 1：关 → 开 ——
const before1 = switches[0].props['aria-checked']
posts.length = 0
switches[0].props.onClick()
await new Promise((r) => setTimeout(r, 40))

switches = findSwitches(lastTree)
const after1 = switches[0].props['aria-checked']

console.log('开关1（热力图）首次点击:')
console.log('  前:', before1, ' 后:', after1)
console.log('  POST:', JSON.stringify(posts[0] ?? null))
if (before1 === after1) { console.log('  ✗ 状态没翻转'); ok = false }
else console.log('  ✓ 状态翻转')
const exp1 = before1 === 'true' ? false : true
if (!posts[0] || posts[0].heatmapEnabled !== exp1) {
  console.log(`  ✗ POST 值不对，期望 heatmapEnabled=${exp1}`)
  ok = false
} else console.log(`  ✓ POST 值正确（heatmapEnabled=${exp1}）`)

// —— 开关 1：再点一次，回到原状态 ——
console.log('')
const before2 = switches[0].props['aria-checked']
posts.length = 0
switches[0].props.onClick()
await new Promise((r) => setTimeout(r, 40))
switches = findSwitches(lastTree)
const after2 = switches[0].props['aria-checked']

console.log('开关1（热力图）再次点击:')
console.log('  前:', before2, ' 后:', after2)
console.log('  POST:', JSON.stringify(posts[0] ?? null))
if (before2 === after2) { console.log('  ✗ 状态没翻转'); ok = false }
else console.log('  ✓ 状态翻转（能来回切）')
const exp2 = before2 === 'true' ? false : true
if (!posts[0] || posts[0].heatmapEnabled !== exp2) {
  console.log(`  ✗ POST 值不对，期望 heatmapEnabled=${exp2}`)
  ok = false
} else console.log(`  ✓ POST 值正确（heatmapEnabled=${exp2}）`)

// —— 开关 2：独立切换，不应影响开关 1 ——
console.log('')
const s1Before = switches[0].props['aria-checked']
const o2Before = switches[1].props['aria-checked']
posts.length = 0
switches[1].props.onClick()
await new Promise((r) => setTimeout(r, 40))
switches = findSwitches(lastTree)
const o2After = switches[1].props['aria-checked']
const s1After = switches[0].props['aria-checked']

console.log('开关2（概览）:')
console.log('  前:', o2Before, ' 后:', o2After)
console.log('  开关1 是否被误改:', s1Before === s1After ? '✓ 未受影响' : '✗ 被误改')
console.log('  POST:', JSON.stringify(posts[0] ?? null))
if (o2Before === o2After) { console.log('  ✗ 状态没翻转'); ok = false }
else console.log('  ✓ 状态翻转')
if (s1Before !== s1After) ok = false
if (!posts[0] || !('overviewEnabled' in posts[0])) {
  console.log('  ✗ POST 里没有 overviewEnabled')
  ok = false
} else console.log('  ✓ POST 只带 overviewEnabled')

console.log('')
if (ok) {
  console.log('全部通过：3 项检查')
  process.exit(0)
}
console.log('失败')
process.exit(1)
