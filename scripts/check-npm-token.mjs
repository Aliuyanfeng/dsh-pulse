// 探测 npm token 是否具备「无需 OTP 即可发布」的能力。
//
// 为什么需要它：npm 已从「Classic token（Automation / Publish 二选一）」改版为
// **只有 Granular access token**，「Bypass 2FA」变成创建时的一个勾选项、默认 false。
// 勾错的表现不是创建失败，而是**发布那一刻**才报 EOTP —— 与其试一次 publish
// 再回滚认知，不如先把 token 的元数据读出来看。
//
// 用法：node _check-token.mjs <npm_token>
// 退出码 0 = 可以发布；1 = 需要 OTP 或 token 无效。

const token = process.argv[2]
if (!token) {
  console.error('用法: node _check-token.mjs <npm_token>')
  process.exit(1)
}

const headers = { Authorization: `Bearer ${token}` }

// 1. token 是否有效
const who = await fetch('https://registry.npmjs.org/-/whoami', { headers })
if (!who.ok) {
  console.error(`✗ token 无效（HTTP ${who.status}）`)
  process.exit(1)
}
const { username } = await who.json()
console.log(`✓ token 有效，用户：${username}`)

// 2. 读 token 列表，找到这一个的 bypass_2fa
const listRes = await fetch('https://registry.npmjs.org/-/npm/v1/tokens', { headers })
if (!listRes.ok) {
  console.error(`✗ 读不到 token 列表（HTTP ${listRes.status}）`)
  process.exit(1)
}
const list = await listRes.json()

// 列表里的 token 是脱敏的（npm_XXXX...XXXX），用前后缀匹配
const head = token.slice(0, 8)
const tail = token.slice(-4)
const found = (list.objects || []).find(
  (t) => typeof t.token === 'string' && t.token.startsWith(head) && t.token.endsWith(tail)
)

if (!found) {
  console.log('⚠ 列表里没找到这个 token 的条目（可能是刚创建、索引未更新）')
  console.log('  已存在的 token：')
  for (const t of list.objects || []) {
    console.log(`    ${t.name}  bypass_2fa=${t.bypass_2fa}`)
  }
  process.exit(1)
}

console.log(`  name:       ${found.name}`)
console.log(`  bypass_2fa: ${found.bypass_2fa}`)
console.log(`  expiry:     ${found.expiry}`)
console.log(`  permissions: ${(found.permissions || []).map((p) => `${p.name}:${p.action}`).join(', ')}`)

const canPublish = (found.permissions || []).some((p) => p.name === 'package' && p.action === 'write')
if (!canPublish) {
  console.error('\n✗ 缺少 package:write 权限，无法发布')
  process.exit(1)
}

if (found.bypass_2fa !== true) {
  console.error('\n✗ bypass_2fa 为 false —— 发布时会被要求输入 OTP（EOTP）')
  console.error('  解决：重新生成 token 时勾选「Bypass 2FA」，或用 npm publish --otp=<6位码>')
  process.exit(1)
}

console.log('\n✓ 可以无 OTP 发布')
