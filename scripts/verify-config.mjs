// scripts/verify-config.mjs — 配置层与清单契约自检（npm run verify）
//
// 覆盖：
//   - lib/config.mjs 的默认值、migrateConfig（磁盘脏数据回退）、
//     sanitizeConfig（外部输入的接受 / 拒绝路径）
//   - package.json / cordis.patch.yml 的插件清单契约（包名、版本、入口、bundle patch）
//
// 零依赖，直接 `node scripts/verify-config.mjs` 运行。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CONFIG_KEYS, DEFAULT_CONFIG, migrateConfig, sanitizeConfig } from '../lib/config.mjs'
import { assertCount } from './lib/skip-report.mjs'

// 基线运行应跑出的断言数。跑完时校验，防止「脚本加/删用例」与文档口径悄悄脱节。
// 本脚本只读仓库内的文件与纯函数，不依赖浏览器 / DSH / 平台能力，
// 所以 `--strict` 对它是空操作（事实描述，不是缺陷）。
const EXPECTED_ASSERTIONS = 28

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
    console.log(`      ${String((err && err.message) || err).split('\n')[0]}`)
  }
}

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

console.log('\n[1] 默认配置')

check('heatmapEnabled 默认 true', () => {
  // 本插件唯一的功能。默认关 = 装了个空插件，用户会以为坏了。
  assert.equal(DEFAULT_CONFIG.heatmapEnabled, true)
})

check('overviewEnabled 默认 true', () => {
  // 活动概览与热力图同语义：默认开启，设置页可关。
  assert.equal(DEFAULT_CONFIG.overviewEnabled, true)
})

check('配置字段全集是 heatmapEnabled + overviewEnabled + metric', () => {
  // 写死清单：新增字段必须显式改这里，防止「顺手多存一个字段」。
  assert.deepEqual([...CONFIG_KEYS].sort(), ['heatmapEnabled', 'metric', 'overviewEnabled'])
})

check('metric 默认 sessions（成本最低的那个）', () => {
  assert.equal(DEFAULT_CONFIG.metric, 'sessions')
})

console.log('\n[2] migrateConfig：磁盘脏数据回退')

check('null / undefined / 数组 → 默认配置', () => {
  const expected = { heatmapEnabled: true, metric: 'sessions', overviewEnabled: true }
  assert.deepEqual(migrateConfig(null), expected)
  assert.deepEqual(migrateConfig(undefined), expected)
  assert.deepEqual(migrateConfig([]), expected)
})

check('缺字段 → 默认开启', () => {
  assert.deepEqual(migrateConfig({}), { heatmapEnabled: true, metric: 'sessions', overviewEnabled: true })
})

check('显式 false 被保留', () => {
  assert.equal(migrateConfig({ heatmapEnabled: false }).heatmapEnabled, false)
})

check('字符串 "false" 不被当成关闭（回退默认）', () => {
  assert.equal(migrateConfig({ heatmapEnabled: 'false' }).heatmapEnabled, true)
})

check('数字 0 / null / 对象 → 回退默认', () => {
  assert.equal(migrateConfig({ heatmapEnabled: 0 }).heatmapEnabled, true)
  assert.equal(migrateConfig({ heatmapEnabled: null }).heatmapEnabled, true)
  assert.equal(migrateConfig({ heatmapEnabled: {} }).heatmapEnabled, true)
})

check('未知字段被丢弃', () => {
  const config = migrateConfig({ heatmapEnabled: false, weeks: 30, x: 1 })
  assert.deepEqual(config, { heatmapEnabled: false, metric: 'sessions', overviewEnabled: true })
})

check('overviewEnabled 显式 false 被保留、脏数据回退 true', () => {
  assert.equal(migrateConfig({ overviewEnabled: false }).overviewEnabled, false)
  assert.equal(migrateConfig({ overviewEnabled: 'false' }).overviewEnabled, true)
  assert.equal(migrateConfig({ overviewEnabled: 0 }).overviewEnabled, true)
})

check('metric 脏数据回退 sessions', () => {
  assert.equal(migrateConfig({ metric: 'nope' }).metric, 'sessions')
  assert.equal(migrateConfig({ metric: 1 }).metric, 'sessions')
  assert.equal(migrateConfig({ metric: 'tokens' }).metric, 'tokens')
})

check('返回新对象，不修改输入', () => {
  const raw = { heatmapEnabled: false }
  const config = migrateConfig(raw)
  assert.notEqual(config, raw)
  config.heatmapEnabled = true
  assert.equal(raw.heatmapEnabled, false)
})

check('返回值与 DEFAULT_CONFIG 不共享引用', () => {
  const a = migrateConfig(null)
  a.heatmapEnabled = false
  assert.equal(DEFAULT_CONFIG.heatmapEnabled, true)
})

console.log('\n[3] sanitizeConfig：外部输入校验')

check('只含白名单字段的补丁被接受', () => {
  const { patch: accepted, errors } = sanitizeConfig({ heatmapEnabled: false })
  assert.deepEqual(accepted, { heatmapEnabled: false })
  assert.deepEqual(errors, {})
})

check('metric 合法值被接受', () => {
  const { patch: accepted, errors } = sanitizeConfig({ metric: 'tokens' })
  assert.deepEqual(accepted, { metric: 'tokens' })
  assert.deepEqual(errors, {})
})

check('metric 非法值被拒绝并给出原因', () => {
  const { patch: accepted, errors } = sanitizeConfig({ metric: 'nope' })
  assert.deepEqual(accepted, {})
  assert.ok(errors.metric)
})

check('非布尔 heatmapEnabled 被拒绝', () => {
  const { errors } = sanitizeConfig({ heatmapEnabled: 'yes' })
  assert.ok(errors.heatmapEnabled)
})

check('非布尔 overviewEnabled 被拒绝', () => {
  const { patch: accepted, errors } = sanitizeConfig({ overviewEnabled: 'yes' })
  assert.deepEqual(accepted, {})
  assert.ok(errors.overviewEnabled)
})

check('overviewEnabled 合法值被接受', () => {
  const { patch: accepted, errors } = sanitizeConfig({ overviewEnabled: false })
  assert.deepEqual(accepted, { overviewEnabled: false })
  assert.deepEqual(errors, {})
})

check('未知字段不进补丁', () => {
  const { patch: accepted } = sanitizeConfig({ nonsense: 1 })
  assert.deepEqual(accepted, {})
})

check('非对象输入返回错误而不是抛错', () => {
  assert.ok(sanitizeConfig(null).errors._)
  assert.ok(sanitizeConfig([]).errors._)
  assert.ok(sanitizeConfig('x').errors._)
})

check('返回的补丁与输入不共享引用', () => {
  const raw = { heatmapEnabled: true }
  const { patch: accepted } = sanitizeConfig(raw)
  assert.notEqual(accepted, raw)
})

console.log('\n[4] 插件清单契约')

check('包名与版本', () => {
  // 包名是 dsh-pulse-overview 而不是 dsh-pulse：npm 上的 dsh-pulse 已被他人占用
  // （lightgrey/dsh-pulse，功能重叠）。仓库名仍是 dsh-pulse —— 这个不一致是刻意的。
  assert.equal(pkg.name, 'dsh-pulse-overview')
  // 版本号只断言形状，不钉死具体值 —— 钉死会让每次发版都得改测试，
  // 而「版本号是不是 semver」才是真正值得守的约束（npm 拒绝非法版本号）。
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
})

check('入口是 index.mjs（ESM）', () => {
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, 'index.mjs')
  assert.equal(pkg.exports['.'].default, './index.mjs')
})

check('bundle patch 指向 cordis.patch.yml', () => {
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(patch.includes('dsh-pulse'))
})

check('client 平台声明为 web', () => {
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(Array.isArray(pkg.dsh.client.inject))
})

check('files 覆盖全部运行期产物', () => {
  // 少列一个目录 = 发布包里少一个文件 = 装完静默坏掉。
  for (const required of ['index.mjs', 'lib', 'client', 'locale']) {
    assert.ok(pkg.files.includes(required), `files 缺少 ${required}`)
  }
})

if (!assertCount('verify-config', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
