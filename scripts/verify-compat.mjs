#!/usr/bin/env node
// scripts/verify-compat.mjs — DSH 版本兼容性自检
//
// DSH 装载插件前会用 @deepseek-ai/dsh-app-boot 的 evaluatePluginCompatibility 校验
// peerDependencies：
//   1. 只校验名字等于 `@deepseek-ai/dsh` 或以 `@deepseek-ai/dsh-` 开头的条目；
//   2. 被比较的一方是 **DSH 运行时版本**（dsh-app-boot 的 version），与 peer 包自身
//      版本无关 —— peer 名只是这条约束的标签；
//   3. 判定式：semver.satisfies(runtimeVersion, range, { includePrerelease: true })。
//
// 含 prerelease 的版本要求 range 里的比较器覆盖同一 major.minor.patch；因此
// `<0.4.0-0` 会把 0.4.0-rc.1 一起挡住（0.3.13 就是这样装不上 0.4.0-rc.1 的）。
// DSH 每进一条新的 minor 线，都应重跑本脚本；规则细节见 PUBLISHING.md「维护节奏」。
//
// 判定优先调用已安装 DSH 的原生实现（与本机装载判定逐字一致），取不到时退回宿主
// semver，再取不到用内置最小实现。定位不到 DSH 时诚实跳过（exit 0；--strict 下失败）。
//
// 用法：
//   node scripts/verify-compat.mjs                    # 自动定位 DSH
//   node scripts/verify-compat.mjs --dsh <目录>       # 指定 DSH 安装目录或 dsh-app-boot 目录
//   node scripts/verify-compat.mjs --runtime <版本>   # 显式指定运行时版本（优先于宿主自报）
// 退出码：0 兼容或跳过；1 不兼容（或不兼容 + --strict 下的跳过）。

import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { assertCount, skipExit } from './lib/skip-report.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_DIR = resolve(HERE, '..')
const MANIFEST = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'))
const APP_BOOT = '@deepseek-ai/dsh-app-boot'
// 两条 peer 各判定一次。定位到 DSH 且 --runtime 或宿主自报可用时，两项都应真正执行。
const NOMINAL_ASSERTIONS = 2

// ==================== 最小 semver 实现（仅在借不到宿主实现时使用）====================

function parseVersion(input) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(input).trim())
  if (!m) return null
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}

function comparePre(a, b) {
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1
    } else if (xn !== yn) {
      return xn ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

function compareVersions(a, b) {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return NaN
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1
  return comparePre(pa.pre, pb.pre)
}

/** 计算 ^ 与 ~ 的隐式上界，规则与 node-semver 一致（目标带 prerelease 时上界加 `-0`）。 */
function upperBound(op, t) {
  let cap
  if (op === '^') {
    if (t.nums[0] !== 0) cap = [t.nums[0] + 1, 0, 0]
    else if (t.nums[1] !== 0) cap = [0, t.nums[1] + 1, 0]
    else cap = [0, 0, t.nums[2] + 1]
  } else {
    if (t.nums[0] !== 0) cap = [t.nums[0], t.nums[1] + 1, 0]
    else cap = [0, t.nums[1] + 1, 0]
  }
  return `${cap[0]}.${cap[1]}.${cap[2]}${t.pre.length > 0 ? '-0' : ''}`
}

function testComparator(version, comparator) {
  const m = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(comparator.trim())
  if (!m) return false
  const op = m[1] || '='
  const raw = m[2]
  if (!parseVersion(raw) || !parseVersion(version)) return false
  const c = compareVersions(version, raw)
  switch (op) {
    case '>=': return c >= 0
    case '<=': return c <= 0
    case '>': return c > 0
    case '<': return c < 0
    case '=': return c === 0
    case '^':
    case '~': return c >= 0 && compareVersions(version, upperBound(op, parseVersion(raw))) < 0
    default: return false
  }
}

/** 等价于 semver.satisfies(v, r, { includePrerelease: true })，仅覆盖本清单用到的语法。 */
function satisfiesFallback(version, range) {
  return String(range)
    .split('||')
    .some((alt) => alt.trim().split(/\s+/).filter(Boolean).every((c) => testComparator(version, c)))
}

// ==================== 定位 DSH 运行时 ====================

const argv = process.argv.slice(2)
const argValue = (flag) => {
  const i = argv.indexOf(flag)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined
}

const checkedPeer = (name) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-')

function anchors() {
  const list = []
  const explicit = argValue('--dsh') || process.env.DSH_APP_BOOT_DIR
  if (explicit) list.push(resolve(explicit))
  // DSH_INSTALL_DIR 可能指向 Electron 的 app.asar（纯 Node 读不了）—— 仍然试一下，
  // 失败后继续找普通安装（全局 CLI、profile）。
  if (process.env.DSH_INSTALL_DIR) list.push(resolve(process.env.DSH_INSTALL_DIR))

  // 全局 CLI 安装：<prefix>/node_modules/@deepseek-ai/dsh（Windows 常见），
  // 以及 <prefix>/lib/node_modules/@deepseek-ai/dsh（*nix）。
  const execDir = dirname(process.execPath)
  list.push(join(execDir, 'node_modules', '@deepseek-ai', 'dsh'))
  list.push(join(execDir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh'))

  list.push(process.cwd(), PKG_DIR, join(PKG_DIR, 'node_modules'))

  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const profiles = join(dshHome, 'profiles')
  if (existsSync(profiles)) {
    try {
      for (const p of readdirSync(profiles)) list.push(join(profiles, p))
    } catch { /* 忽略 */ }
  }
  return list
}

function locateAppBoot() {
  const explicit = argValue('--dsh') || process.env.DSH_APP_BOOT_DIR
  if (explicit) {
    const base = resolve(explicit)
    for (const p of [
      base,
      join(base, APP_BOOT),
      join(base, 'node_modules', APP_BOOT),
      join(base, 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', APP_BOOT)
    ]) {
      const pj = join(p, 'package.json')
      if (!existsSync(pj)) continue
      try {
        if (JSON.parse(readFileSync(pj, 'utf8')).name === APP_BOOT) return p
      } catch { /* 继续 */ }
    }
  }
  for (const anchor of anchors()) {
    try {
      const req = createRequire(join(anchor, 'noop.js'))
      return dirname(req.resolve(`${APP_BOOT}/package.json`))
    } catch { /* 换下一个 */ }
  }
  return null
}

// ==================== 主流程 ====================

async function main() {
  console.log(`dsh-pulse-overview v${MANIFEST.version} — DSH 兼容性自检`)
  console.log('')

  const peers = MANIFEST.peerDependencies || {}
  console.log('peerDependencies')
  for (const [name, range] of Object.entries(peers)) {
    console.log(`  ${checkedPeer(name) ? '· 校验' : '· 忽略'}  ${name.padEnd(38)} ${range}`)
  }
  console.log('')

  const appBootDir = locateAppBoot()
  const searchAnchors = [PKG_DIR, join(PKG_DIR, 'node_modules')]
  if (appBootDir) {
    searchAnchors.unshift(appBootDir, join(appBootDir, '..', '..'), join(appBootDir, '..', '..', '..'))
  }
  searchAnchors.push(...anchors())

  // --runtime 一旦给出就不得被宿主自报的版本覆盖。
  let runtimeVersion = argValue('--runtime') || null
  let evalFn = null
  if (appBootDir) {
    const pj = JSON.parse(readFileSync(join(appBootDir, 'package.json'), 'utf8'))
    try {
      const entry = join(appBootDir, pj.main || 'lib/index.js')
      const mod = await import(pathToFileURL(entry).href)
      if (runtimeVersion === null && typeof mod.getDshRuntimeVersion === 'function') {
        try { runtimeVersion = mod.getDshRuntimeVersion() } catch { /* 回退到 package.json */ }
      }
      if (typeof mod.evaluatePluginCompatibility === 'function') evalFn = mod.evaluatePluginCompatibility
    } catch { /* 原生实现不可用：退回 semver / 内置实现 */ }
    if (runtimeVersion === null) runtimeVersion = pj.version || null
  }

  if (!runtimeVersion) {
    skipExit(
      'verify-compat（兼容性判定）',
      NOMINAL_ASSERTIONS,
      '未能定位 DSH 运行时',
      '--dsh <目录> 指定 DSH 安装目录，或用 --runtime <版本> 直接给出运行时版本'
    )
  }

  console.log(`DSH 运行时版本：${runtimeVersion}`)
  console.log(`定位来源：${appBootDir || '（--runtime 指定）'}`)

  let satisfies = null
  for (const anchor of searchAnchors) {
    try {
      const req = createRequire(join(anchor, 'noop.js'))
      const resolved = req.resolve('semver')
      const mod = await import(pathToFileURL(resolved).href)
      const m = mod.default && typeof mod.default.satisfies === 'function' ? mod.default : mod
      if (typeof m.satisfies === 'function') {
        satisfies = (v, r) => m.satisfies(v, r, { includePrerelease: true })
        break
      }
    } catch { /* 换下一个 */ }
  }

  const mode = evalFn ? 'DSH 原生 evaluatePluginCompatibility'
    : satisfies ? '宿主 semver' : '内置最小实现'
  console.log(`判定方式：${mode}`)
  console.log('')

  let passed = 0
  const failures = []
  for (const [name, range] of Object.entries(peers)) {
    if (!checkedPeer(name)) {
      console.log(`  – 忽略   ${name.padEnd(38)} ${range}   （DSH 不校验此类 peer）`)
      continue
    }
    passed += 1
    let ok
    if (evalFn) {
      let issue
      try {
        issue = evalFn({ name: MANIFEST.name, version: MANIFEST.version, peerDependencies: { [name]: range } }, {}, runtimeVersion)
      } catch (err) {
        issue = { error: String((err && err.message) || err) }
      }
      ok = issue === undefined
    } else {
      ok = satisfies ? satisfies(runtimeVersion, range) : satisfiesFallback(runtimeVersion, range)
    }
    console.log(`  ${ok ? '✓ 通过' : '✗ 不通过'} ${name.padEnd(38)} ${range}`)
    if (!ok) failures.push([name, range])
  }
  console.log('')

  const countOk = assertCount('verify-compat', passed, NOMINAL_ASSERTIONS)
  if (failures.length === 0 && countOk) {
    console.log('结果：兼容。')
    console.log('（代码层兼容性由其余离线校验覆盖；升级 DSH 后还应核对 API / 槽位 / 日志格式。）')
    process.exit(0)
  }

  console.log('结果：不兼容')
  for (const [name, range] of failures) console.log(`  peer 范围未覆盖 ${runtimeVersion}：${name} ${range}`)
  if (!countOk) console.log(`  断言数对账失败：实际 ${passed} / 声明 ${NOMINAL_ASSERTIONS}`)
  console.log('')
  console.log('处理方式：修正 peer 声明或代码后升版本重新发布；或让用户升级插件。')
  process.exit(1)
}

const invokedDirectly = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (invokedDirectly) {
  main().catch((error) => {
    console.error('自检脚本异常：', error)
    process.exit(1)
  })
}

export { satisfiesFallback }
