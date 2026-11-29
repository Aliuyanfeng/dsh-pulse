// scripts/verify-books.mjs — 「≈ N 部书」换算自检（npm run verify）
//
// 这块的风险不在算法复杂度，而在**量级正确性**：
//   - 换算系数错了，所有书都会错一个数量级，而界面看起来完全正常；
//   - 选书算法只考虑「倍数 ≥ 1」，退化时（token 极少 / 极多）必须有确定答案，
//     不能返回 undefined 让客户端渲染出「≈ undefined 部」；
//   - 表格本身要有量级覆盖：某个 token 区间无书可选，那个区间的用户就看到空白。
//
// 因此本脚本既断言系数与选书行为，也断言**表的覆盖性**（这是最容易被后续改动
// 破坏、且最难在界面上发现的一条）。
//
// 零依赖，直接 `node scripts/verify-books.mjs` 运行。

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  IDEAL_MULTIPLE,
  MAX_MULTIPLE,
  TOKENS_PER_HANZI,
  WORKS,
  bookComparison,
  formatMultiple,
  pickWork
} from '../lib/books.mjs'
import { assertCount } from './lib/skip-report.mjs'

const EXPECTED_ASSERTIONS = 26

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

console.log('\n[1] 换算系数')

check('1 汉字 ≈ 1.5 token', () => {
  assert.equal(TOKENS_PER_HANZI, 1.5)
})

check('系数能被参考实现反向验证（4.1M ≈ 9.1 部 30 万字的三体）', () => {
  // 参考图显示「4.1M token ≈ 9.1 部《三体·地球往事》」。用它反推系数：
  const tokens = 4_100_000
  const work = WORKS.find((w) => w.name === '《三体·地球往事》')
  assert.ok(work, '表里没有《三体·地球往事》')
  const perBook = work.hanzi * TOKENS_PER_HANZI
  const multiple = tokens / perBook
  // 允许 ±0.3 部的偏差（参考图本身做了四舍五入）。
  assert.ok(Math.abs(multiple - 9.1) < 0.3, `反推得到 ${multiple.toFixed(2)} 部，与 9.1 差太远`)
})

console.log('\n[2] 选书算法')

check('理想倍数是 8（个位数附近最好读）', () => {
  assert.equal(IDEAL_MULTIPLE, 8)
})

check('倍数 ≥ 1 才参与比较（不说「0.3 部红楼梦」）', () => {
  // 极小量：所有书都不到 1 倍 → under 为 true，退回最小的那本。
  const result = pickWork(1000)
  assert.equal(result.under, true)
  assert.equal(result.work.name, [...WORKS].sort((a, b) => a.hanzi - b.hanzi)[0].name)
})

check('零 / 负数 / 非数字都不抛错，返回 under', () => {
  for (const value of [0, -100, NaN, undefined, null, 'abc']) {
    const result = pickWork(value)
    assert.equal(result.under, true, `${String(value)} 应返回 under`)
  }
})

check('中等量级选出个位数倍数的作品', () => {
  // 4.1M token：应选出倍数在 1–20 之间的某一本。
  const result = pickWork(4_100_000)
  assert.equal(result.under, false)
  assert.ok(result.multiple >= 1 && result.multiple <= 20, `倍数 ${result.multiple.toFixed(2)} 超出可读区间`)
})

check('超大 token 量仍能选出作品（不返回 null）', () => {
  const result = pickWork(500_000_000_000)
  assert.equal(result.under, false)
  assert.ok(result.work.name, '没有选出作品')
  assert.ok(result.multiple >= 1)
})

check('单调性：token 越多，选出的作品当量不会变小', () => {
  let previous = 0
  for (const tokens of [1e6, 1e7, 1e8, 1e9, 1e10, 1e11]) {
    const { work } = pickWork(tokens)
    const size = work.hanzi
    assert.ok(size >= previous, `token=${tokens} 选出的作品比上一个更小`)
    previous = size
  }
})

console.log('\n[3] 倍数格式化')

check('< 10 保留一位小数', () => {
  assert.equal(formatMultiple(8.14), '8.1')
  assert.equal(formatMultiple(1), '1.0')
  assert.equal(formatMultiple(9.99), '10.0')
})

check('10–99 取整', () => {
  assert.equal(formatMultiple(12.4), '12')
  assert.equal(formatMultiple(99.6), '100')
})

check('≥ 100 加千分位', () => {
  assert.equal(formatMultiple(1234.5), '1,235')
  assert.equal(formatMultiple(33199.8), '33,200')
})

check('非法输入按 0 处理', () => {
  assert.equal(formatMultiple(NaN), '0.0')
  assert.equal(formatMultiple(undefined), '0.0')
})

console.log('\n[4] 对外文案结构')

check('bookComparison 返回 { count, name, under, beyond }', () => {
  const result = bookComparison(5_360_000_000)
  assert.ok(result)
  assert.equal(typeof result.count, 'string')
  assert.equal(typeof result.name, 'string')
  assert.equal(typeof result.under, 'boolean')
})

check('bookComparison 对 0 返回 null（客户端据此不渲染页脚）', () => {
  assert.equal(bookComparison(0), null)
  assert.equal(bookComparison(null), null)
})

check('under 档的 count 是小于 1 的小数', () => {
  const result = bookComparison(50_000)
  assert.equal(result.under, true)
  assert.ok(Number(result.count) < 1, `count=${result.count} 应小于 1`)
})

console.log('\n[5] 表格覆盖性（最容易被后续改动破坏的一条）')

check('至少 50 部作品', () => {
  assert.ok(WORKS.length >= 50, `只有 ${WORKS.length} 部`)
})

check('覆盖 7 个领域（计算机 / 科学 / 科幻 / 历史 / 小说 / 传记 / 参考）', () => {
  const cats = new Set(WORKS.map((w) => w.cat))
  for (const cat of ['cs', 'science', 'scifi', 'history', 'novel', 'bio', 'reference']) {
    assert.ok(cats.has(cat), `缺少分类 ${cat}`)
  }
})

check('每部作品都有正整数字数与可信度标注', () => {
  for (const work of WORKS) {
    assert.ok(work.name && work.name.startsWith('《'), `${work.name} 书名格式不对`)
    assert.ok(Number.isFinite(work.hanzi) && work.hanzi > 0, `${work.name} 字数非法`)
    assert.ok(['high', 'mid'].includes(work.conf), `${work.name} 缺少可信度标注`)
  }
})

check('书名不重复（重复会让两个不同量级选出同一本）', () => {
  const names = WORKS.map((w) => w.name)
  assert.equal(new Set(names).size, names.length, '存在重名作品')
})

check('量级无断层：1M – 200 亿 token 每档都能选出倍数 1–20 的作品', () => {
  // 逐个数量级检查，而不是抽查几个点 —— 断层往往出现在两本书的覆盖区间之间。
  // 上界取 200 亿：《四库全书》12 亿 token × MAX_MULTIPLE 20 = 240 亿，是这张表
  // 能表达的最大量级。再往上人类没有更大的作品可比（见 books.mjs 的 MAX_MULTIPLE）。
  for (let exp = 6; exp <= 9; exp++) {
    for (const mantissa of [1, 2, 3, 5, 7]) {
      const tokens = mantissa * Math.pow(10, exp)
      const { multiple, under, beyond } = pickWork(tokens)
      assert.equal(under, false, `${tokens} token 落到 under 档（表的最小作品太大）`)
      assert.equal(beyond, false, `${tokens} token 超出可读倍数（表里缺这个量级的作品）`)
      assert.ok(multiple >= 1 && multiple <= MAX_MULTIPLE, `${tokens} token 的倍数 ${multiple.toFixed(1)} 越界`)
    }
  }
  // 200 亿这一档单独钉住（它是边界）。
  const edge = pickWork(20_000_000_000)
  assert.equal(edge.beyond, false, '200 亿 token 应仍在可读区间内')
  assert.ok(edge.multiple <= MAX_MULTIPLE)
})

check('超出最大作品 20 倍时标记 beyond（而不是继续报「83 部」）', () => {
  // 1000 亿 token ≈ 83 部《四库全书》，这个表述失去量感，应改走 beyond 文案。
  const result = pickWork(100_000_000_000)
  assert.equal(result.beyond, true)
  assert.equal(result.work.name, '《四库全书》')
  assert.ok(result.multiple > MAX_MULTIPLE)
})

check('常规量级不带 beyond 标记', () => {
  assert.equal(pickWork(5_360_000_000).beyond, false)
  assert.equal(pickWork(4_100_000).beyond, false)
})

check('不含英文词数计量的作品（量纲必须统一）', () => {
  // 英文 1 词 ≈ 1.3 token，中文 1 字 ≈ 1.5 token；混在同一张表里倍数不可比。
  const english = WORKS.filter((w) => /大英百科全书|Encyclopædia|Britannica/.test(w.name))
  assert.equal(english.length, 0, `混入了英文词数计量的作品：${english.map((w) => w.name).join(', ')}`)
})

check('含中文巨型参考书，供超大用量档使用', () => {
  const names = WORKS.map((w) => w.name)
  for (const required of ['《中国大百科全书》', '《永乐大典》', '《四库全书》']) {
    assert.ok(names.includes(required), `缺少 ${required}`)
  }
})

console.log('\n[6] 源码契约')

check('books.mjs 无外部依赖、无随机数（结果必须可复现）', () => {
  const source = readFileSync(new URL('../lib/books.mjs', import.meta.url), 'utf8')
  assert.equal(/^import /m.test(source), false, 'books.mjs 不应有 import')
  assert.equal(source.includes('Math.random'), false, '不应有随机数')
})

check('概览用「新内容」口径喂给书单（不是含 cacheRead 的总量）', () => {
  const source = readFileSync(new URL('../lib/overview.mjs', import.meta.url), 'utf8')
  assert.ok(source.includes('bookComparison(freshTotal)'), '书单没有用 freshTotal')
  assert.ok(source.includes('freshTokens: freshTotal'), '响应里没有 freshTokens')
})

if (!assertCount('verify-books', passed, EXPECTED_ASSERTIONS)) process.exit(1)

if (failures.length > 0) {
  console.log(`\n失败 ${failures.length} 项：`)
  for (const { name, err } of failures) {
    console.log(`  ✗ ${name}`)
    console.log(`    ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n    ')}`)
  }
  process.exit(1)
}

console.log(`\n全部通过：${passed} 项检查`)
