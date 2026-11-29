// scripts/lib/skip-report.mjs — 「跳过」的统一语义
//
// 为什么需要它：绕过环境差异的校验脚本（需要浏览器 / 需要本机 DSH）在没有条件时会
// **跳过**并返回 0，串在 `npm run verify` 的 `&&` 链里看起来一片绿 —— 实际有几十项
// 断言根本没跑。这是最误导人的一种报告：它把「没有验证」显示成了「验证通过」。
//
// 约定：
//   1. 跳过时必须显式打印「有 N 项断言本次未执行」，而不是静默退出 0；
//   2. 传 `--strict` 时跳过按失败处理（rc=1）；
//   3. 断言数量由各脚本自己声明（`EXPECTED_ASSERTIONS`），并在真正跑完时用
//      `assertCount` 校验 —— 脚本加了断言却忘了更新数字时，跑得起来的那一次会失败。
//
// dsh-pulse 的四个脚本都不依赖浏览器或本机 DSH，所以目前没有整脚本跳过；
// 保留这个模块是为了与 dsh-soul 的门禁风格一致，将来加渲染层校验时直接可用。

export function strictMode() {
  return process.argv.includes('--strict')
}

export function skipExit(tool, assertions, reason, hint) {
  console.log('')
  console.log(`  ⚠ 跳过 ${tool}：${reason}`)
  console.log(`    → 本次有 ${assertions} 项断言**未执行**。跳过不等于通过。`)
  if (hint) console.log(`    → 补跑：${hint}`)
  if (strictMode()) {
    console.log('结果：跳过（--strict 模式下按失败处理）。')
    process.exit(1)
  }
  console.log('结果：跳过（不算通过）。加 --strict 可让跳过直接失败。')
  process.exit(0)
}

export function assertCount(tool, actual, declared) {
  if (actual === declared) return true
  console.log('')
  console.log(`  ✗ ${tool} 的断言数与脚本声明不一致：实际 ${actual} 项，声明 ${declared} 项。`)
  console.log('    本次运行并不可信；请把脚本里的 EXPECTED_ASSERTIONS 更新为实际值后重跑。')
  return false
}

export function skipNote(tool, assertions, reason, hint) {
  console.log(`  ⚠ 跳过 ${tool}：${reason}`)
  console.log(`    → 本次有 ${assertions} 项断言**未执行**。跳过不等于通过。`)
  if (hint) console.log(`    → 补跑：${hint}`)
  return !strictMode()
}
