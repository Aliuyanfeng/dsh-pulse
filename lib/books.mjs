// lib/books.mjs — 「累积用量相当于多少部书」的参照表（纯函数，无依赖）
//
// 为什么需要这张表：token 数字没有直觉。149 亿 token 是多大？换算成「多少部你读过的
// 书」之后第一次有了参照 —— 这也是主流 AI 客户端首页的做法。
//
// ---------------------------------------------------------------------------
// 换算基准：1 汉字 ≈ 1.5 token
// ---------------------------------------------------------------------------
// 这个系数不是拍的，可以用参考实现反向验证：它显示「4.1M token ≈ 9.1 部《三体·地球
// 往事》」，而《三体·地球往事》约 30 万字 → 30 万 × 1.5 = 45 万 token，
// 4.1M / 45 万 ≈ 9.1。系数吻合。
//
// 只用汉字字数做基准，不做「英文词数」的混合换算：混合单位会让同一张表里的倍数
// 失去可比性（英文 1 词 ≈ 1.3 token，中文 1 字 ≈ 1.5 token，差 15%）。
// 因此巨型参考书一律选中文著作（《中国大百科全书》而不是《大英百科全书》）。
//
// ---------------------------------------------------------------------------
// 字数可信度：conf
// ---------------------------------------------------------------------------
//   high —— 通行且稳定（古籍、经典长篇，各家引用一致）
//   mid  —— 常见引用值，但随译本 / 版本浮动（如《战争与和平》中译本 100–140 万字）
// 两档都参与选书，因为「≈ 8 部」这种粗粒度表达下 ±20% 的字数误差不影响观感；
// 标注出来的用途是：日后若要收紧，可以只留 high。

// 1 个汉字对应的 token 数。改这里之前先想清楚：它同时决定所有书的 token 当量。
export const TOKENS_PER_HANZI = 1.5

// 选书的理想倍数：让「≈ N 部」落在个位数附近最好读（1 部太少没有量感，
// 100 部以上又要数位数）。取 8 是经验值 —— 参考实现用的是 9.1。
export const IDEAL_MULTIPLE = 8

// 「部」这个量词能撑住的上限倍数。超过它，「83 部四库全书」这种表述会失去量感，
// 客户端改用「相当于 N 座图书馆」之类的措辞（见 bookComparison 的 beyond）。
//
// 这不是表格缺陷，是人类出版物的物理上限：现存最大的中文丛书（《四库全书》
// 约 8 亿字 ≈ 12 亿 token）也就这么多。再往上没有真实作品可比。
export const MAX_MULTIPLE = 20

// 候选作品表。hanzi 是汉字字数，conf 是字数可信度。
//
// 分类只是给维护者看的（也是 README 里那张审核表的来源），运行时不按分类筛选 ——
// 选书只看 token 当量。想要「每次随机换一本」的话，分类才有用。
export const WORKS = [
  // —— 计算机 ——
  { name: '《人月神话》', cat: 'cs', hanzi: 200_000, conf: 'mid' },
  { name: '《UNIX 编程艺术》', cat: 'cs', hanzi: 300_000, conf: 'mid' },
  { name: '《重构：改善既有代码的设计》', cat: 'cs', hanzi: 400_000, conf: 'mid' },
  { name: '《设计数据密集型应用》', cat: 'cs', hanzi: 450_000, conf: 'mid' },
  { name: '《计算机程序的构造和解释》', cat: 'cs', hanzi: 500_000, conf: 'mid' },
  { name: '《代码大全》', cat: 'cs', hanzi: 1_000_000, conf: 'mid' },
  { name: '《深入理解计算机系统》', cat: 'cs', hanzi: 1_000_000, conf: 'mid' },
  { name: '《算法导论》', cat: 'cs', hanzi: 1_300_000, conf: 'mid' },
  { name: '《计算机程序设计艺术》', cat: 'cs', hanzi: 3_000_000, conf: 'mid' },

  // —— 科学 ——
  { name: '《时间简史》', cat: 'science', hanzi: 200_000, conf: 'high' },
  { name: '《自私的基因》', cat: 'science', hanzi: 300_000, conf: 'mid' },
  { name: '《宇宙的琴弦》', cat: 'science', hanzi: 300_000, conf: 'mid' },
  { name: '《物种起源》', cat: 'science', hanzi: 400_000, conf: 'mid' },
  { name: '《自然哲学的数学原理》', cat: 'science', hanzi: 500_000, conf: 'mid' },
  { name: '《哥德尔、艾舍尔、巴赫》', cat: 'science', hanzi: 700_000, conf: 'mid' },
  { name: '《费曼物理学讲义》', cat: 'science', hanzi: 1_500_000, conf: 'mid' },

  // —— 科幻 ——
  { name: '《华氏 451》', cat: 'scifi', hanzi: 120_000, conf: 'mid' },
  { name: '《银河系漫游指南》', cat: 'scifi', hanzi: 120_000, conf: 'mid' },
  { name: '《美丽新世界》', cat: 'scifi', hanzi: 150_000, conf: 'mid' },
  { name: '《1984》', cat: 'scifi', hanzi: 200_000, conf: 'high' },
  { name: '《基地》', cat: 'scifi', hanzi: 200_000, conf: 'mid' },
  { name: '《神经漫游者》', cat: 'scifi', hanzi: 200_000, conf: 'mid' },
  { name: '《球状闪电》', cat: 'scifi', hanzi: 220_000, conf: 'high' },
  { name: '《三体·地球往事》', cat: 'scifi', hanzi: 300_000, conf: 'high' },
  { name: '《海伯利安》', cat: 'scifi', hanzi: 450_000, conf: 'mid' },
  { name: '《沙丘》', cat: 'scifi', hanzi: 500_000, conf: 'mid' },
  { name: '《三体》三部曲', cat: 'scifi', hanzi: 880_000, conf: 'high' },

  // —— 历史 ——
  { name: '《万历十五年》', cat: 'history', hanzi: 200_000, conf: 'high' },
  { name: '《人类简史》', cat: 'history', hanzi: 400_000, conf: 'mid' },
  { name: '《枪炮、病菌与钢铁》', cat: 'history', hanzi: 400_000, conf: 'mid' },
  { name: '《史记》', cat: 'history', hanzi: 520_000, conf: 'high' },
  { name: '《历史》（希罗多德）', cat: 'history', hanzi: 600_000, conf: 'mid' },
  { name: '《资治通鉴》', cat: 'history', hanzi: 3_000_000, conf: 'high' },
  { name: '《罗马帝国衰亡史》', cat: 'history', hanzi: 3_000_000, conf: 'mid' },

  // —— 小说 ——
  { name: '《了不起的盖茨比》', cat: 'novel', hanzi: 100_000, conf: 'mid' },
  { name: '《活着》', cat: 'novel', hanzi: 120_000, conf: 'high' },
  { name: '《围城》', cat: 'novel', hanzi: 250_000, conf: 'high' },
  { name: '《百年孤独》', cat: 'novel', hanzi: 300_000, conf: 'mid' },
  { name: '《白鹿原》', cat: 'novel', hanzi: 500_000, conf: 'high' },
  { name: '《卡拉马佐夫兄弟》', cat: 'novel', hanzi: 700_000, conf: 'mid' },
  { name: '《红楼梦》', cat: 'novel', hanzi: 730_000, conf: 'high' },
  { name: '《平凡的世界》', cat: 'novel', hanzi: 1_000_000, conf: 'high' },
  { name: '《战争与和平》', cat: 'novel', hanzi: 1_300_000, conf: 'mid' },
  { name: '《追忆似水年华》', cat: 'novel', hanzi: 2_400_000, conf: 'mid' },

  // —— 传记 ——
  { name: '《富兰克林自传》', cat: 'bio', hanzi: 200_000, conf: 'mid' },
  { name: '《苏东坡传》', cat: 'bio', hanzi: 200_000, conf: 'high' },
  { name: '《渴望生活：梵高传》', cat: 'bio', hanzi: 300_000, conf: 'mid' },
  { name: '《乔布斯传》', cat: 'bio', hanzi: 500_000, conf: 'mid' },
  { name: '《邓小平时代》', cat: 'bio', hanzi: 500_000, conf: 'mid' },
  // 毛泽东传记：以中央文献出版社《毛泽东传》(全六卷) 为参照，约 250 万字。
  { name: '《毛泽东传》', cat: 'bio', hanzi: 2_500_000, conf: 'mid' },

  // —— 大型史书（千万字级，供 1000 万 – 1 亿 token 档）——
  // 缺了这一段，1 亿 token 会直接跳到「22 部《计算机程序设计艺术》」，失去量感。
  // 密度按「相邻作品差 ≤ 2 倍」控制，倍数才稳定落在 1–20。
  { name: '《明史》', cat: 'history', hanzi: 2_800_000, conf: 'high' },
  { name: '《清史稿》', cat: 'history', hanzi: 8_000_000, conf: 'mid' },
  { name: '《宋史》', cat: 'history', hanzi: 16_000_000, conf: 'mid' },
  { name: '《册府元龟》', cat: 'history', hanzi: 27_000_000, conf: 'mid' },

  // —— 巨型参考书 ——
  // 只用中文著作：英文词数换算与汉字字数不同量纲，混在同一张表里会让倍数不可比。
  //
  // 这一档的密度比前面稀得多：百万字级之上就是千万、亿级，中间必须有过渡作品，
  // 否则倍数会窜到 20 以上（「22 部」读起来没有量感）。下面按 token 当量排序
  // 覆盖 15M – 1200 亿：
  //   《计算机程序设计艺术》  450 万 token
  //   《二十四史》           6000 万 token
  //   《古今图书集成》        1.5 亿 token
  //   《中国大百科全书》      1.8 亿 token
  //   《永乐大典》           5.6 亿 token
  //   《中华大典》            10.5 亿 token
  //   《四库全书》            12 亿 token
  { name: '《二十四史》', cat: 'reference', hanzi: 40_000_000, conf: 'mid' },
  { name: '《古今图书集成》', cat: 'reference', hanzi: 100_000_000, conf: 'mid' },
  { name: '《中国大百科全书》', cat: 'reference', hanzi: 120_000_000, conf: 'mid' },
  { name: '《永乐大典》', cat: 'reference', hanzi: 370_000_000, conf: 'mid' },
  { name: '《中华大典》', cat: 'reference', hanzi: 700_000_000, conf: 'mid' },
  { name: '《四库全书》', cat: 'reference', hanzi: 800_000_000, conf: 'mid' }
]

// 预计算每部作品的 token 当量（避免每次请求重复乘法）。
const TABLE = WORKS.map((work) => ({
  ...work,
  tokens: work.hanzi * TOKENS_PER_HANZI
})).sort((a, b) => a.tokens - b.tokens)

/**
 * 选出「最合适的那一部」作品。
 *
 * 规则：只考虑倍数 ≥ 1 的作品（不说「0.3 部红楼梦」），在候选里挑倍数最接近
 * IDEAL_MULTIPLE 的一本。用对数距离而不是线性距离 —— 「1.5 倍」和「8 倍」的观感
 * 差距应该按比例算，按差值算会让 1 倍的候选莫名其妙地胜出。
 *
 * 倍数超过 MAX_MULTIPLE 时不换书：表里最大的作品已经是最贴切的参照物，
 * 报「83 部四库全书」虽然大，但比「0.9 部某不存在的书」诚实。客户端会用
 * beyond 标记换一种措辞（见 bookComparison）。
 *
 * @param {number} tokens 参与比较的 token 数
 * @returns {{work: object, multiple: number, under: boolean, beyond: boolean}}
 *   under 为 true 表示连最小的那部书都不到；beyond 为 true 表示超过最大作品
 *   的可读倍数（此时 multiple 仍然有效，只是措辞要换）
 */
export function pickWork(tokens) {
  const value = typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0 ? tokens : 0
  let best = null
  for (const work of TABLE) {
    const multiple = value / work.tokens
    if (multiple < 1) continue
    const score = Math.abs(Math.log(multiple / IDEAL_MULTIPLE))
    if (best === null || score < best.score) best = { work, multiple, score }
  }
  if (best === null) {
    const smallest = TABLE[0]
    return { work: smallest, multiple: value / smallest.tokens, under: true, beyond: false }
  }
  return {
    work: best.work,
    multiple: best.multiple,
    under: false,
    beyond: best.multiple > MAX_MULTIPLE
  }
}

/**
 * 把倍数格式化成可读的计数。
 *
 * 分档：< 10 保留一位小数（8.1），10–99 取整（12），≥ 100 加千分位（1,234）。
 * 一位小数在个位数区间有意义（9.1 和 9 是不同的观感），到了三位数就没意义了。
 *
 * @param {number} multiple 倍数
 * @returns {string} 格式化后的计数（不含「部」字）
 */
export function formatMultiple(multiple) {
  const value = typeof multiple === 'number' && Number.isFinite(multiple) ? multiple : 0
  if (value < 10) return value.toFixed(1)
  if (value < 100) return String(Math.round(value))
  return Math.round(value).toLocaleString('en-US')
}

/**
 * 生成「≈ N 部《书名》」这一行文案。
 *
 * 只产出结构与数字，不产出自然语言 —— 文案模板由客户端词典提供，
 * 这样 8 种界面语言只需要翻译模板，不需要翻译书名（书名是专有名词，保持原文）。
 *
 * 三种档位，客户端按 under / beyond 选不同模板：
 *   under  —— token 太少，连最小的那本都不到（「不到 1 部《活着》」）
 *   beyond —— 超过「部」能表达的量级（「83 部《四库全书》」不好读，换措辞）
 *   常规   —— 「≈ 8.1 部《大英百科全书》」
 *
 * @param {number} tokens 参与比较的 token 数
 * @returns {{count: string, name: string, under: boolean, beyond: boolean}|null}
 *   无有效输入时返回 null
 */
export function bookComparison(tokens) {
  const value = typeof tokens === 'number' && Number.isFinite(tokens) ? tokens : 0
  if (value <= 0) return null
  const { work, multiple, under, beyond } = pickWork(value)
  return { count: formatMultiple(multiple), name: work.name, under, beyond }
}
