// scripts/verify-client.mjs — 客户端装配行为自检（npm run verify，无浏览器）
//
// 为什么不能只做源码字符串断言：`if (on) register(...)` 写成 `if (true)` 时，
// 源码看起来完全正确，但开关就永久失效了 —— 那种 bug 只有「真的跑一遍 apply、
// 真的翻转 store」才能抓到。
//
// 做法：用假的 window / document / fetch / ctx 载入**真实的 client/index.mjs**：
//   1. 跑真实的 apply(ctx)，拿到真实的槽位注册与 8 份词典；
//   2. 断言 order / id / 名称、8 份词典键集一致、日语没有照抄中文；
//   3. 从注入的 props 里拿到 controller，像设置页那样调 setEnabled(false)，
//      断言热力图槽位**真的被注销**（而不是组件返回 null）；
//   4. 另一个场景：配置初始就是关闭 —— 断言装配时根本没注册热力图。
//
// 零依赖，直接 `node scripts/verify-client.mjs` 运行。

import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LEVEL_COUNT, bucketOf } from '../lib/activity.mjs'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 34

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

// 词典键清单：加语言时不需要改这里，但删/改键必须同步改 —— 下面会
// 断言 8 份词典的键集与这张表完全一致。
//
// 这份清单是「界面文案的完整集合」的可执行定义：漏一条就会在某个语言下
// 显示成 key，多一条则说明有文案没人用。
const KEY_LIST = [
  'nav.label',
  'section.title',
  'switch.label',
  'switch.hint',
  'metric.label',
  'metric.hint',
  'metric.sessions',
  'metric.tokens',
  'chart.title',
  'chart.total.sessions',
  'chart.total.tokens',
  'chart.empty.sessions',
  'chart.empty.tokens',
  'chart.loading',
  'chart.error',
  'chart.indexing',
  'chart.partial',
  'cell.sessions',
  'cell.tokens',
  'legend.less',
  'legend.more',
  'overview.title',
  'overview.stat.sessions',
  'overview.stat.messages',
  'overview.stat.tokens',
  'overview.stat.activeDays',
  'overview.stat.currentStreak',
  'overview.stat.longestStreak',
  'overview.stat.peakHour',
  'overview.stat.topModel',
  'overview.range.days',
  'overview.range.all',
  'overview.range.today',
  'overview.caption',
  'overview.caption.all',
  'overview.caption.today',
  'overview.span',
  'overview.loading',
  'overview.error',
  'overview.empty',
  'overview.streak.day',
  'overview.books',
  'overview.books.under',
  'overview.books.beyond',
  'overview.books.title',
  'overview.spark.caption',
  'overview.switch.label',
  'overview.switch.hint'
]
const LOCALES = ['zh', 'en', 'ru', 'ja', 'es', 'fr', 'de', 'pt']

const source = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

// ==================== 外部世界 ====================

let loaded = null
const styleNodes = []

globalThis.window = {
  __ModuleLoader__: {
    load(def) {
      loaded = def
    }
  }
}

globalThis.document = {
  head: {
    appendChild(node) {
      styleNodes.push(node)
    }
  },
  getElementById(id) {
    return styleNodes.find((node) => node && node.id === id) || null
  },
  createElement() {
    return { id: '', textContent: '' }
  }
}

// React 垫片：只实现客户端真正用到的两个 hook。本脚本不渲染组件，
// 所以 hook 只需要「不抛错」——槽位注册与开关同步都不经过组件。
const ReactStub = {
  Fragment: Symbol('Fragment'),
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useRef(value) {
    return { current: value }
  }
}

const requireShim = (id) => {
  if (id === 'react') return ReactStub
  if (id === 'react/jsx-runtime') {
    const jsx = (type, props) => ({ type, props: props || {} })
    return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
  }
  if (id === 'react-dom') return {}
  throw new Error(`客户端 require 了未预期的模块：${id}`)
}

let caseId = 0

// 每次用新的 query 载入，保证模块顶层重新执行（拿到干净的 controller / 词典表）。
async function loadClient() {
  loaded = null
  const base = new URL('../client/index.mjs', import.meta.url).href
  await import(`${base}?case=${caseId++}`)
  assert.ok(loaded && typeof loaded.factory === 'function', '客户端没有调用 __ModuleLoader__.load')
  return loaded.factory(requireShim)
}

function jsonResponse(data, status = 200) {
  return { ok: status < 400, status, json: async () => data }
}

// 假的宿主编排：slots.inject 只记录回调，由测试显式触发（宿主是在槽位可用时才调用）。
function createCtx() {
  const registered = []
  const injected = []
  const dicts = []
  const effects = []

  const ctx = {
    slots: {
      inject(name, callback) {
        injected.push({ name, callback })
      },
      register(spec, component) {
        const record = { spec, component, disposed: false }
        registered.push(record)
        return () => {
          record.disposed = true
        }
      }
    },
    locale: {
      register(ns, dict) {
        dicts.push({ ns, dict })
        return () => {}
      },
      bind() {
        return (key) => key
      },
      getSnapshot() {
        return { locale: 'zh' }
      },
      subscribe() {
        return () => {}
      }
    },
    effect(fn, label) {
      effects.push(label)
      const off = fn()
      return typeof off === 'function' ? off : () => {}
    },
    on() {},
    emit() {},
    get() {
      return undefined
    },
    provide() {}
  }

  return { ctx, registered, injected, dicts, effects }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

// 假 fetch：把配置状态放在闭包里，POST 会真的改它（与宿主行为一致）。
function installFetch(initialConfig, calls) {
  const state = { config: { ...initialConfig }, failConfig: false }

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })

    if (String(url).startsWith('/api/pulse/config')) {
      if (state.failConfig) throw new Error('network down')
      if (options && options.method === 'POST') {
        const patch = JSON.parse(options.body)
        state.config = { ...state.config, ...patch }
      }
      return jsonResponse({ ok: true, config: state.config, configError: null })
    }

    if (String(url).startsWith('/api/pulse/activity')) {
      return jsonResponse({ ok: true, enabled: true, weeks: 26, days: [], max: 0, total: 0, today: '2026-11-27' })
    }

    if (String(url).startsWith('/api/pulse/overview')) {
      return jsonResponse({
        ok: true,
        enabled: true,
        range: 183,
        today: '2026-11-27',
        sessions: 0,
        messages: 0,
        tokens: 0,
        activeDays: 0,
        currentStreak: 0,
        longestStreak: 0,
        peakHour: null,
        topModels: [],
        hours: new Array(24).fill(0),
        index: { ready: true, running: false, scanned: 0, total: 0, partial: false }
      })
    }

    return jsonResponse({ ok: false, error: 'not found' }, 404)
  }

  return state
}

const heroOf = (registered) => registered.filter((r) => r.spec.id === 'pulse-heatmap')
const overviewOf = (registered) => registered.filter((r) => r.spec.id === 'pulse-overview')
const settingsOf = (registered) => registered.filter((r) => r.spec.name === 'settings.section' && r.spec.id === 'pulse-settings')
const iconOf = (registered) => registered.filter((r) => r.spec.name === 'settings.section.icon')

// ==================== 场景一：默认开启 ====================

const callsA = []
installFetch({ heatmapEnabled: true }, callsA)
const caseA = createCtx()
const clientA = await loadClient()

await check('inject 声明 slots 与 locale', () => {
  assert.deepEqual([...clientA.inject], ['slots', 'locale'])
  assert.equal(typeof clientA.apply, 'function')
})

clientA.apply(caseA.ctx)
for (const item of caseA.injected) item.callback()
await flush()

await check('8 份词典全部注册到 pulse 命名空间', () => {
  assert.equal(caseA.dicts.length, 8)
  assert.deepEqual(caseA.dicts.map((d) => d.ns), Array(8).fill('pulse'))
  const locales = caseA.dicts.map((d) => Object.keys(d.dict)[0])
  assert.deepEqual(locales.sort(), [...LOCALES].sort())
})

await check('每份词典都有且只有 48 个键', () => {
  for (const { dict } of caseA.dicts) {
    const locale = Object.keys(dict)[0]
    assert.equal(Object.keys(dict[locale]).length, KEY_LIST.length, `${locale} 的键数不对`)
  }
})

await check('8 份词典键集完全一致', () => {
  for (const { dict } of caseA.dicts) {
    const locale = Object.keys(dict)[0]
    assert.deepEqual(Object.keys(dict[locale]).sort(), [...KEY_LIST].sort(), `${locale} 键集不一致`)
  }
})

await check('所有文案都是非空字符串', () => {
  for (const { dict } of caseA.dicts) {
    const locale = Object.keys(dict)[0]
    for (const key of KEY_LIST) {
      const value = dict[locale][key]
      assert.equal(typeof value, 'string', `${locale}.${key} 不是字符串`)
      assert.ok(value.trim().length > 0, `${locale}.${key} 为空`)
    }
  }
})

await check('占位符在每份词典里都保留（写错只会显示原文）', () => {
  const REQUIRED = {
    'chart.total.sessions': ['{count}'],
    'chart.indexing': ['{done}', '{total}'],
    'cell.sessions': ['{count}'],
    'cell.tokens': ['{tokens}'],
    'overview.range.days': ['{days}'],
    'overview.caption': ['{days}', '{sessions}'],
    'overview.caption.all': ['{sessions}'],
    'overview.caption.today': ['{sessions}'],
    'overview.span': ['{days}'],
    'overview.books': ['{count}', '{name}'],
    'overview.books.under': ['{name}'],
    'overview.books.beyond': ['{count}', '{name}'],
    'overview.books.title': ['{fresh}', '{total}']
  }
  for (const { dict } of caseA.dicts) {
    const locale = Object.keys(dict)[0]
    for (const [key, tokens] of Object.entries(REQUIRED)) {
      for (const token of tokens) {
        assert.ok(dict[locale][key].includes(token), `${locale}.${key} 缺少 ${token}`)
      }
    }
  }
})

await check('日语没有直接照抄中文', () => {
  // 每次 register 只带一门语言，先拼成完整表格。
  const byLocale = Object.assign({}, ...caseA.dicts.map((d) => d.dict))
  for (const key of KEY_LIST) {
    assert.notEqual(byLocale.ja[key], byLocale.zh[key], `${key} 的日语与中文完全相同`)
  }
})

await check('非中日文词典不含汉字', () => {
  const han = /[\u4e00-\u9fff]/
  const byLocale = Object.fromEntries(caseA.dicts.map((d) => [Object.keys(d.dict)[0], d.dict]))
  for (const locale of ['en', 'ru', 'es', 'fr', 'de', 'pt']) {
    const dict = byLocale[locale][locale]
    for (const key of KEY_LIST) {
      assert.equal(han.test(dict[key]), false, `${locale}.${key} 含汉字：${dict[key]}`)
    }
  }
})

await check('热力图槽位：hero.options / order 20 / locale', () => {
  const heroes = heroOf(caseA.registered)
  assert.equal(heroes.length, 1, '默认开启时应注册一个热力图槽位')
  const { spec } = heroes[0]
  assert.equal(spec.name, 'conversation.hero.options')
  assert.equal(spec.order, 20)
  assert.equal(spec.locale, 'pulse')
})

await check('概览槽位：hero.options / order 15（排在热力图之前）', () => {
  const overviews = overviewOf(caseA.registered)
  assert.equal(overviews.length, 1, '默认开启时应注册一个概览槽位')
  const { spec } = overviews[0]
  assert.equal(spec.name, 'conversation.hero.options')
  assert.equal(spec.order, 15)
  assert.equal(spec.locale, 'pulse')
  // 两个卡片各自的 id 不能相同：同 id 会互相顶掉。
  assert.notEqual(spec.id, heroOf(caseA.registered)[0].spec.id)
})

await check('设置分组：settings.section / order 60', () => {
  const settings = settingsOf(caseA.registered)
  assert.equal(settings.length, 1)
  assert.equal(settings[0].spec.name, 'settings.section')
  assert.equal(settings[0].spec.order, 60)
  assert.equal(settings[0].spec.label(), 'nav.label')
})

await check('0.3.0 设置导航图标：注册 settings.section.icon（同 id）+ 可渲染柱状图', () => {
  const icons = iconOf(caseA.registered)
  assert.equal(icons.length, 1, '0.3.0 存在 settings.section.icon 槽位时应注册图标')
  assert.equal(icons[0].spec.id, 'pulse-settings', '图标 id 必须与 settings.section 的 id 一致')
  assert.equal(icons[0].spec.order, 60)
  const tree = icons[0].component({ size: 16, active: false })
  assert.equal(tree.type, 'svg')
  assert.equal(tree.props.width, 16)
  assert.equal(tree.props.height, 16)
  assert.equal(tree.props.viewBox, '0 0 16 16')
  const paths = (Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children])
    .filter((child) => child && child.type === 'path')
  assert.ok(paths.length >= 4, '图标应包含 4 条柱状图 path')
  for (const path of paths) {
    assert.equal(path.props.stroke, 'currentColor')
    assert.equal(path.props.fill, 'none')
  }
})

await check('inject 按位置参数拿 sessionId（不是 props 对象）', () => {
  const { spec } = heroOf(caseA.registered)[0]
  const props = spec.inject('sess-1')
  assert.equal(props.sessionId, 'sess-1')
  assert.ok(props.controller && typeof props.controller.setEnabled === 'function')
  assert.equal(spec.inject(undefined).sessionId, null)
})

await check('槽位未渲染前不发活跃度 / 概览请求', () => {
  assert.equal(callsA.some((c) => c.url.includes('/api/pulse/activity')), false)
  assert.equal(callsA.some((c) => c.url.includes('/api/pulse/overview')), false)
})

await check('样式只注入一次，且卡片与宿主输入框同源', () => {
  assert.equal(styleNodes.length, 1)
  const css = styleNodes[0].textContent
  // 卡片宽度跟随输入框（100% 填满 hero 栈）
  assert.ok(css.includes('max-width:100%'))
  // 与 InputBar 的 .card 共用同一套 token：底色 / 发丝描边 / 圆角 / 投影。
  // 这几条是「风格和宿主统一」的可执行定义 —— 换掉任何一个都会立刻显出割裂。
  assert.ok(css.includes('var(--dsw-specific-input-major'), '卡片底色不是输入框那套 token')
  assert.ok(css.includes('--dsw-elevation-stroke'), '缺少宿主发丝描边')
  assert.ok(css.includes('var(--dsw-radius-lg)'), '缺少圆角 token')
  assert.ok(css.includes('var(--dsw-shadow-lv1)'), '缺少宿主投影层级')
  // 五档：0 档骨架灰 + DeepSeek 蓝的 26/48/72/100%
  assert.ok(css.includes('var(--dsw-alias-bg-skeleton)'), '0 档不是骨架灰')
  assert.ok(css.includes('color-mix(in srgb, var(--dsw-static-deepseek-500) 26%, transparent)'))
  assert.ok(css.includes('48%, transparent)'))
  assert.ok(css.includes('72%, transparent)'))
  assert.ok(css.includes('background:var(--dsw-static-deepseek-500)'))
  // 绿色是 Qoder 的做法，也是宿主里「成功状态」的语义，不该用在一张 371 格的网格上。
  assert.equal(css.includes('state-success-primary'), false, '还在用成功绿')
  // 格子：正方形、2px 圆角、3px 间距、hover 放大
  assert.ok(css.includes('aspect-ratio:1'))
  assert.ok(css.includes('gap:3px'))
  assert.ok(css.includes('border-radius:2px'))
  assert.ok(css.includes('transform:scale(1.28)'))
})

await check('样式没有硬编码颜色值（全部走主题 token）', () => {
  const css = styleNodes[0].textContent
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, '存在硬编码十六进制色值')
})

await check('概览样式：4 列栅格 + 品牌蓝火花线，无绿色', () => {
  const css = styleNodes[0].textContent
  // 2 行 × 4 列的指标栅格，窄卡片降到 2 列。
  assert.ok(css.includes('.pulse-ov-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))'))
  assert.ok(css.includes('@media (max-width:720px){.pulse-ov-grid{grid-template-columns:repeat(2,minmax(0,1fr))}'))
  // 指标格底色是「比卡片深一层」的嵌套面板色，不是硬编码灰。
  assert.ok(css.includes('var(--dsw-alias-bg-layer-2'), '指标格底色不是宿主嵌套面板色')
  // 连续天数点亮用品牌蓝，不用成功绿（绿色在宿主里是状态语义）。
  assert.ok(css.includes('.pulse-ov-value[data-accent="1"]{color:var(--dsw-static-deepseek-500)}'))
  assert.equal(css.includes('state-success-primary'), false, '概览里出现了成功绿')
  // 火花线峰值柱与普通柱用同一套蓝。
  assert.ok(css.includes('.pulse-ov-spark-bar[data-peak="1"]{background:var(--dsw-static-deepseek-500)}'))
  assert.ok(css.includes('color-mix(in srgb, var(--dsw-static-deepseek-500) 22%, transparent)'))
})

await check('未来格子是透明占位（保留布局）', () => {
  const css = styleNodes[0].textContent
  assert.ok(css.includes('[data-future="1"]{opacity:0'))
})

await check('五档边界与图例 / CSS 一致', () => {
  // 客户端自己不做分档（level 由服务端算好带下来），所以这里钉住两端的契约：
  // 服务端的分级边界，以及 CSS 必须为 0–4 每一档提供颜色（少一档就会静默变成透明）。
  assert.equal(LEVEL_COUNT, 5)
  for (const [count, level] of [[0, 0], [1, 1], [2, 1], [3, 2], [5, 2], [6, 3], [9, 3], [10, 4], [100, 4]]) {
    assert.equal(bucketOf(count), level, `${count} 个会话应为第 ${level} 档`)
  }
  const css = styleNodes[0].textContent
  // 0 档是基础类（没有 data-level 选择器）；1–4 档各有自己的背景色。
  assert.ok(css.includes('.pulse-cell{'))
  for (const level of [1, 2, 3, 4]) {
    assert.ok(css.includes(`[data-level="${level}"]`), `CSS 缺少 ${level} 档颜色`)
  }
})

await check('关掉开关 → 热力图槽位真的被注销', async () => {
  const hero = heroOf(caseA.registered)[0]
  const props = hero.spec.inject('sess-1')
  await props.controller.setEnabled(false)
  await flush()

  assert.equal(hero.disposed, true, '关掉后注册项必须被 dispose，而不是留在原地')
  assert.equal(props.controller.store.getSnapshot().heatmapEnabled, false)
  // 设置分组与概览不跟着消失：概览有独立开关，设置页是入口。
  assert.equal(settingsOf(caseA.registered)[0].disposed, false)
  assert.equal(overviewOf(caseA.registered)[0].disposed, false)
})

await check('关掉概览开关 → 只注销概览槽位', async () => {
  const props = heroOf(caseA.registered)[0].spec.inject('sess-1')
  await props.controller.setOverviewEnabled(false)
  await flush()

  assert.equal(overviewOf(caseA.registered)[0].disposed, true)
  assert.equal(props.controller.store.getSnapshot().overviewEnabled, false)
  // 热力图仍然活着（上一条刚关掉又重开的那个）。
  assert.equal(heroOf(caseA.registered).filter((r) => !r.disposed).length, 0)
})

await check('重新打开 → 重新注册一个新槽位', async () => {
  const props = heroOf(caseA.registered)[0].spec.inject('sess-1')
  await props.controller.setEnabled(true)
  await props.controller.setOverviewEnabled(true)
  await flush()

  const heroes = heroOf(caseA.registered)
  assert.equal(heroes.length, 2, '重新打开应产生新的注册项')
  assert.equal(heroes[1].disposed, false)
  assert.equal(overviewOf(caseA.registered).length, 2, '概览同样重新注册')
})

// ==================== 场景二：配置初始为关闭 ====================

const callsB = []
installFetch({ heatmapEnabled: false, overviewEnabled: false }, callsB)
const caseB = createCtx()
const clientB = await loadClient()
clientB.apply(caseB.ctx)
for (const item of caseB.injected) item.callback()
await flush()

await check('初始关闭时不注册热力图 / 概览槽位', () => {
  assert.equal(heroOf(caseB.registered).length, 0)
  assert.equal(overviewOf(caseB.registered).length, 0)
  assert.equal(settingsOf(caseB.registered).length, 1)
})

await check('初始关闭时完全不发活跃度 / 概览请求', () => {
  assert.equal(callsB.some((c) => c.url.includes('/api/pulse/activity')), false)
  assert.equal(callsB.some((c) => c.url.includes('/api/pulse/overview')), false)
})

await check('初始关闭时仍会读一次配置（否则无法知道要关）', () => {
  assert.ok(callsB.some((c) => c.url === '/api/pulse/config'))
})

// ==================== 场景三：配置读不到 ====================

const callsC = []
const stateC = installFetch({ heatmapEnabled: true }, callsC)
stateC.failConfig = true
const caseC = createCtx()
const clientC = await loadClient()
clientC.apply(caseC.ctx)
for (const item of caseC.injected) item.callback()
await flush()

await check('配置读不到时保持默认开启', () => {
  assert.equal(heroOf(caseC.registered).length, 1)
  assert.equal(overviewOf(caseC.registered).length, 1)
})

// ==================== 源码契约 ====================

await check('客户端不自己算日期（不出现 toISOString）', () => {
  assert.equal(source.includes('toISOString'), false)
})

await check('客户端不解压 zstd', () => {
  assert.equal(/zstd|decompress/i.test(source), false)
})

await check('不引入第三方图表库', () => {
  assert.equal(/from ['"]d3|require\(['"]d3|chart\.js|recharts/i.test(source), false)
})

await check('热力图用 CSS grid 手写（列数按周数动态生成）', () => {
  assert.ok(source.includes('grid-auto-flow:column'))
  assert.ok(source.includes('gridTemplateColumns'))
  assert.ok(source.includes('minmax(0, 1fr)'))
})

await check('开关复刻宿主 Switch 组件（button[role=switch] + span.thumb）', () => {
  // 宿主的 Switch 不是 input，是：
  //   <button type="button" role="switch" aria-checked={checked}
  //           aria-label={label}><span class="thumb"/></button>
  // 样式挂在 [aria-checked=true] 上，不是 :checked。
  //
  // 权威数值取自 dsh-web-frontend 的 dist CSS（class 哈希 1ik0f）：
  //   width:36px height:20px padding:2px border:0 radius:999px
  //   background: border-l3 / [aria-checked=true] brand-primary
  //   thumb 16×16 radius 50%，关态 switch-thumb、开态 label-primary-foreground
  //   [aria-checked=true] .thumb { transform: translate(16px) }

  // 逐属性核对宿主的每一个声明，一个都不能漏。
  //
  // 之前漏了 `corner-shape:round` —— 它是 CSS 新属性，控制圆角的形状语义。
  // 缺失不会报错、也不影响 border-radius 的计算，但渲染出来的圆角就是不对
  // （用户实测「圆角不对」）。所以这里不能只检查「关键几项」，要逐条比对。
  const HOST_SWITCH = 'box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);cursor:pointer'
  const HOST_THUMB = 'display:block;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-label-primary-foreground);transition:transform .12s ease'

  const parseDecl = (body) => {
    const out = new Map()
    for (const part of body.split(';')) {
      const i = part.indexOf(':')
      if (i < 0) continue
      out.set(part.slice(0, i).trim(), part.slice(i + 1).trim())
    }
    return out
  }
  const grabDecl = (selector) => {
    const m = source.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}'))
    return m ? m[1] : null
  }

  for (const [label, hostBody, selector] of [
    ['轨道', HOST_SWITCH, '.pulse-switch-control'],
    ['圆点', HOST_THUMB, '.pulse-switch-thumb']
  ]) {
    const mine = grabDecl(selector)
    assert.ok(mine, `找不到 ${selector}`)
    const h = parseDecl(hostBody)
    const m = parseDecl(mine)
    for (const [k, v] of h) {
      assert.ok(m.has(k), `${label}缺少宿主属性 ${k}: ${v}`)
      assert.equal(m.get(k), v, `${label}的 ${k} 与宿主不一致：${m.get(k)} vs ${v}`)
    }
    // 不允许多余声明（宿主没有的过渡/动画会让观感偏离）
    for (const k of m.keys()) {
      assert.ok(h.has(k), `${label}多了宿主没有的 ${k}: ${m.get(k)}`)
    }
  }

  // 结构
  assert.ok(/e\('button',\s*\{[\s\S]{0,300}?role:\s*'switch'/.test(source), '缺少 button[role=switch] 结构')
  assert.ok(/['"]aria-checked['"]:/.test(source), '缺少 aria-checked（宿主用它在 CSS 里切状态）')
  assert.ok(source.includes("className: 'pulse-switch-thumb'"), '缺少 span.thumb 子元素')
  assert.ok(source.includes("e('span', { className: 'pulse-switch-thumb' })"), 'thumb 必须是 span')
  assert.equal(/type:\s*'checkbox'/.test(source), false, '不该再用 input[type=checkbox]')
})

await check('保存期间不禁用控件（否则三个控件一起闪）', () => {
  // 之前两个开关和分段控件都挂 `disabled: saving`，每次点一下三个控件同时
  // 变到 opacity .4 再恢复 —— 用户看到的就是「闪一下」。pending 已经提供了
  // 乐观显示，禁用在观感上是纯损失。
  // 注释里会引用 `disabled: saving` 这个写法来解释历史，所以先剥掉行注释再查，
  // 否则断言会被自己的说明文字绊倒。
  const codeOnly = source
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')
  assert.equal(/disabled:\s*saving/.test(codeOnly), false, '仍有控件在保存期间被禁用')
  // 但要确认 pending 的乐观显示还在，否则去掉 disabled 会让点击看起来没反应。
  assert.ok(source.includes('saving && typeof pending === \'boolean\''), '缺少开关的乐观显示')
  assert.ok(source.includes("saving && (pending === METRIC_TOKENS || pending === METRIC_SESSIONS)"), '缺少分段控件的乐观显示')
})

await check('分段控件用宿主 radius-md 与 28 高轨道', () => {
  const segStart = source.indexOf('.pulse-switch{')
  const segEnd = source.indexOf('.pulse-switch-btn{')
  assert.ok(segStart >= 0 && segEnd > segStart, '找不到 .pulse-switch 轨道规则')
  const seg = source.slice(segStart, segEnd)
  assert.ok(seg.includes('--dsw-radius-md'), '分段控件没用宿主 radius-md')
  assert.ok(seg.includes('--dsw-alias-interactive-bg-hover'), '分段控件轨道没用宿主的 interactive-bg-hover')
  assert.ok(/height:24px/.test(source), '分段控件按钮高度应为 24（轨道 28 − 2×2 padding）')
})

await check('设置导航图标做 DOM 替换，且只改 svg 内容不动节点', () => {
  // 宿主的 settings.section 槽位没有 icon 字段，导航图标由 navIcon(id) 硬编码，
  // 第三方 section 一律回退成设置齿轮。只能 DOM 替换。
  //
  // 两条不能破的规则（换节点会丢宿主的 class/width/height，svg 退回 300×150
  // 把导航栏撑坏）：
  //   1. 只 setAttribute('viewBox') + 改 innerHTML，不 replaceChild / 不新建 svg；
  //   2. 颜色用 currentColor，才能跟随主题与选中态、与兄弟栏目一致。
  assert.ok(source.includes('paintNavIcon'), '缺少导航图标替换函数')
  assert.ok(source.includes("setAttribute('viewBox', '0 0 16 16')"), '没有把 viewBox 收成 16 网格')
  assert.ok(source.includes('svg.innerHTML'), '没有替换 svg 内容')
  assert.equal(/replaceChild|outerHTML\s*=/.test(source), false, '不该替换 svg 节点本身（会丢宿主的尺寸与 class）')
  assert.ok(source.includes('stroke="currentColor"'), '导航图标没用 currentColor')
  assert.ok(source.includes('MutationObserver'), '没有观察 React 重建导航按钮')
  assert.ok(source.includes('querySelectorAll'), '没有按 label 找导航按钮')
})

if (!assertCount('verify-client', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
