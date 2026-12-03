// 验证样式注入的健壮性：apply 时机早于 React 挂载，那时 document.head 可能
// 还不存在。早期版本在这里静默 return 之后就不管了 —— 样式永远没进 DOM，
// 开关退回浏览器默认的直角 checkbox、圆点变方块（用户实测就是这个症状）。
//
// 两道防线都要在：
//   1. apply 里调一次（正常路径，head 已就绪时立刻生效）；
//   2. 三个组件渲染时各调一次（head 晚就绪时补上）。
// 少任何一道，都会在某种启动时序下丢样式。
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../client/index.mjs', import.meta.url), 'utf8')

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (err) {
    failures.push({ name, err })
    console.log(`  ✗ ${name}`)
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed')
}

console.log('[1] 样式注入函数')

check('ensureStyles 幂等且可重入（不因 head 缺失而永久放弃）', () => {
  assert(src.includes('function ensureStyles()'), '缺少 ensureStyles')
  // 必须是「返回布尔 + 调用方可重试」的形态，不能是「失败就 return 到底」
  const body = src.slice(src.indexOf('function ensureStyles()'), src.indexOf('const injectStyles = ensureStyles'))
  assert(/return (true|false)/.test(body), 'ensureStyles 应返回布尔，便于调用方判断')
  // 内容被替换（热更新）时应重写，而不是「存在就跳过」
  assert(body.includes('existing.textContent === CSS'), '缺少「内容不一致则重写」的分支')
})

console.log('\n[2] 三个组件都在渲染时兜底')

for (const name of ['PulseOverview', 'PulseHeatmap', 'PulseSettings']) {
  check(`${name} 渲染时调用 ensureStyles`, () => {
    const re = new RegExp(`function ${name}\\(props\\) \\{[\\s\\S]{0,300}?ensureStyles\\(\\)`)
    assert(re.test(src), `${name} 没有在函数开头调用 ensureStyles`)
  })
}

console.log('\n[3] 开关样式必须是胶囊形，不是直角')

check('轨道是 999px 圆角（胶囊）', () => {
  assert(/border-radius:999px/.test(src), '缺少 border-radius:999px')
})

check('圆点是 50% 圆角（不是方块）', () => {
  // input 现在直接是 flex 行的子项，类名就在 input 上（不再有 .pulse-toggle input 这一层）。
  const m = src.match(/\.pulse-toggle::after\{[^}]*border-radius:([^;}]+)/)
  assert(m, '找不到圆点规则')
  assert(m[1].trim() === '50%', `圆点圆角应为 50%，实际 ${m[1]}`)
})

check('轨道与圆点都清掉了浏览器默认外观', () => {
  assert(src.includes('appearance:none'), '缺少 appearance:none —— 浏览器默认 checkbox 会覆盖样式')
  assert(src.includes('-webkit-appearance:none'), '缺少 -webkit-appearance:none')
})

console.log('')
if (failures.length > 0) {
  console.log(`失败 ${failures.length} 项`)
  for (const { name, err } of failures) console.log(`  ✗ ${name}: ${err.message}`)
  process.exit(1)
}
console.log(`全部通过：${passed} 项检查`)
