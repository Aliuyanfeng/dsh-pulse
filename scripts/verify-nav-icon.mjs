// 验证 paintNavIcon 真的能替换掉宿主的齿轮图标（离线 DOM 桩，无浏览器）。
//
// 这不是「跑一下不报错」的测试：断言必须能区分「换了」和「没换」。
// 做法是造一个与宿主导航栏同构的 DOM（button > svg + span），
// 挂上 client 的 apply()，然后检查 svg 的内容是否被换成柱状图。
// jsdom 不在依赖里，这里用一个手写的极简 DOM 桩。
// 只实现 paintNavIcon 用到的 API：querySelectorAll / textContent /
// getAttribute / setAttribute / innerHTML。
function makeElement(tag, props = {}) {
  const attrs = { ...(props.attrs || {}) }
  const el = {
    tagName: tag.toUpperCase(),
    children: props.children || [],
    _text: props.text || '',
    _html: props.html || '',
    get textContent() {
      if (this._text) return this._text
      return this.children.map((c) => c.textContent).join('')
    },
    set textContent(v) { this._text = v },
    get innerHTML() { return this._html },
    set innerHTML(v) { this._html = v },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = v },
    hasAttribute: (k) => k in attrs,
    querySelectorAll(sel) {
      const out = []
      const walk = (node) => {
        for (const c of node.children) {
          if (c.tagName === sel.toUpperCase()) out.push(c)
          walk(c)
        }
      }
      walk(this)
      return out
    },
    querySelector(sel) {
      const r = this.querySelectorAll(sel)
      return r.length ? r[0] : null
    }
  }
  return el
}

// 宿主的齿轮图标（16 网格，单色线描）—— 用它当「被替换前」的基准。
const GEAR_SVG = '<path d="M8 1.5 9.2 3.6 11.6 3.1 11.1 5.5 13.2 6.7 11.1 7.9 11.6 10.3 9.2 9.8 8 11.9 6.8 9.8 4.4 10.3 4.9 7.9 2.8 6.7 4.9 5.5 4.4 3.1 6.8 3.6Z" stroke="currentColor" stroke-width="1.3" fill="none"/>'

function buildSettingsNav(label) {
  const svg = makeElement('svg', {
    attrs: { viewBox: '0 0 16 16', width: '16', height: '16', class: 'AnXs9G_navIcon', 'aria-hidden': 'true' },
    html: GEAR_SVG
  })
  const span = makeElement('span', { text: label })
  const button = makeElement('button', { children: [svg, span] })
  return { button, svg, span }
}

async function main() {
  // 装 DOM 全局桩
  const navItems = [
    buildSettingsNav('账户'),
    buildSettingsNav('活跃度'),   // ← 我们的栏目
    buildSettingsNav('模型')
  ]
  const buttons = navItems.map((n) => n.button)

  globalThis.document = {
    body: makeElement('body', { children: buttons }),
    documentElement: makeElement('html'),
    head: makeElement('head'),
    querySelectorAll: (sel) => (sel === 'button' ? buttons : []),
    querySelector: () => null,
    getElementById: () => null,
    createElement: (tag) => makeElement(tag)
  }
  let loadedDef = null
  globalThis.window = { __ModuleLoader__: { load(def) { loadedDef = def } } }
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  }
  globalThis.fetch = async () => ({
    json: async () => ({ ok: true, config: { heatmapEnabled: true, overviewEnabled: true, metric: 'sessions' } })
  })

  // 加载 client 并 apply
  // factory 需要 react shim —— 这个测试只关心 DOM 替换，给最小实现即可。
  const ReactStub = {
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
    useCallback: (fn) => fn,
    createElement: (type, props, ...kids) => ({ type, props: { ...props, children: kids } }),
    Fragment: Symbol('Fragment')
  }
  const requireShim = (id) => {
    if (id === 'react') return ReactStub
    if (id === 'react/jsx-runtime') {
      const jsx = (type, props) => ({ type, props: props || {} })
      return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    }
    if (id === 'react-dom') return {}
    throw new Error('unexpected require: ' + id)
  }
  await import('../client/index.mjs?navicon=' + Date.now())
  const api = loadedDef.factory(requireShim)
  console.log('模块加载:', api ? '✓' : '✗', '导出:', api ? Object.keys(api).join(', ') : '')

  // 构造假 ctx 跑 apply
  const registered = []
  const ctx = {
    slots: {
      // 模拟 DSH 0.2.x：没有 settings.section.icon 槽位，图标只能走 DOM 替换兜底。
      // （0.3.0 原生槽位注册在 verify-client 里覆盖。）
      inject: (name, cb) => {
        registered.push({ name, cb })
        if (name === 'settings.section.icon') return
        try { cb() } catch { /* 忽略 */ }
      },
      register: (spec, comp) => { registered.push({ spec, comp }); return () => {} }
    },
    locale: {
      register: () => () => {},
      bind: () => (key) => (key === 'nav.label' ? '活跃度' : key)
    },
    effect: (fn) => { try { const off = fn(); return typeof off === 'function' ? off : () => {} } catch { return () => {} } },
    inject: (deps, cb) => { try { cb({}) } catch { /* 忽略 */ } }
  }

  if (api && typeof api.apply === 'function') {
    api.apply(ctx)
  } else {
    console.log('✗ 无法调用 apply，模块导出:', api ? Object.keys(api) : 'null')
    process.exit(1)
  }

  // 等 effect 跑完
  await new Promise((r) => setTimeout(r, 50))

  const target = navItems[1].svg
  const html = target.innerHTML
  const changed = html !== GEAR_SVG
  const isBarChart = html.includes('M2 13.5h12') && html.includes('M8 13.5V2.5')
  const marked = target.getAttribute('data-pulse-nav-icon') === '1'

  console.log('')
  console.log('我们的导航项 svg:')
  console.log('  内容被替换:', changed ? '✓' : '✗ 还是齿轮')
  console.log('  是柱状图:', isBarChart ? '✓' : '✗')
  console.log('  已打标记:', marked ? '✓' : '✗')
  console.log('')
  console.log('邻居未被误伤:')
  for (const [i, name] of [[0, '账户'], [2, '模型']]) {
    const untouched = navItems[i].svg.innerHTML === GEAR_SVG
    console.log(`  ${name}: ${untouched ? '✓ 保持原样' : '✗ 被误改'}`)
  }

  const ok = changed && isBarChart && marked
    && navItems[0].svg.innerHTML === GEAR_SVG
    && navItems[2].svg.innerHTML === GEAR_SVG

  // —— 第二条路径：设置面板挂载时主动重画 ——
  //
  // 这是运行时真正依赖的路径。`apply()` 里那次 paintNavIcon 跑在插件启动时，
  // 那时设置面板还没打开、导航按钮不存在，什么都画不到。真正的触发点是
  // PulseSettings 的 useEffect 调 props.repaintNavIcon。
  //
  // 上面那段已经证明「替换逻辑本身有效」，这里要证明的是「这个能力确实
  // 通过 inject 传进了设置面板」—— 两者缺一，图标都不会换。
  const settingsReg = registered.find((r) => r.spec && r.spec.name === 'settings.section')
  let propWired = false
  let propWorks = false
  if (settingsReg && typeof settingsReg.spec.inject === 'function') {
    // 先把 svg 还原成齿轮，模拟「React 重建了导航按钮、标记丢失」
    for (const item of navItems) {
      item.svg.innerHTML = GEAR_SVG
      item.svg.setAttribute('data-pulse-nav-icon', '0')
    }
    const props = settingsReg.spec.inject()
    propWired = typeof props.repaintNavIcon === 'function'
    if (propWired) {
      props.repaintNavIcon()
      propWorks = navItems[1].svg.innerHTML !== GEAR_SVG
    }
  }

  console.log('')
  console.log('设置面板挂载时主动重画:')
  console.log('  inject 暴露 repaintNavIcon:', propWired ? '✓' : '✗ 没传进去')
  console.log('  调用后图标被重画:', propWorks ? '✓' : '✗')

  const ok2 = propWired && propWorks
  console.log('')
  const passed = [ok, ok2].filter(Boolean).length
  if (ok && ok2) {
    console.log(`\n全部通过：${passed} 项检查`)
    process.exit(0)
  }
  console.log(`\n失败 ${2 - passed} 项`)
  process.exit(1)
}

main()
