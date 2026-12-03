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
assert.equal = (a, b, msg) => {
  if (a !== b) throw new Error(msg || `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`)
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

console.log('\n[3] 开关复刻宿主 Switch（不是 input 自绘）')

check('轨道是 999px 胶囊且无描边（宿主规格）', () => {
  const m = src.match(/\.pulse-switch-control\{([^}]*)\}/)
  assert(m, '找不到轨道规则')
  assert(/border-radius:999px/.test(m[1]), '轨道不是胶囊')
  assert(/(?:^|;)border:0/.test(m[1]), '轨道不该有描边（宿主是 border:0）')
})

check('圆点是 50% 圆角（不是方块）', () => {
  // 开关是 button[role=switch] + span.thumb（照抄宿主），圆点在 .pulse-switch-thumb 上。
  const m = src.match(/\.pulse-switch-thumb\{[^}]*border-radius:([^;}]+)/)
  assert(m, '找不到圆点规则')
  assert(m[1].trim() === '50%', `圆点圆角应为 50%，实际 ${m[1]}`)
})

check('结构是 button[role=switch]，不再用 input[type=checkbox]', () => {
  // 宿主用 button + aria-checked，样式挂在 [aria-checked=true] 上。
  // 用 input 就得靠 :checked，两套状态语义不同，细节永远对不上。
  assert(/role:\s*'switch'/.test(src), '缺少 role=switch')
  assert(src.includes("className: 'pulse-switch-thumb'"), '缺少 span.thumb')
  assert.equal(/type:\s*'checkbox'/.test(src), false, '不该再用 input[type=checkbox]')
})

console.log('')
if (failures.length > 0) {
  console.log(`失败 ${failures.length} 项`)
  for (const { name, err } of failures) console.log(`  ✗ ${name}: ${err.message}`)
  process.exit(1)
}
console.log(`全部通过：${passed} 项检查`)
