// client/index.mjs — dsh-pulse Web UI 插件
//
// 两个界面位置：
//   1. 会话欢迎页（空态）的「探索未至之境」标题下方，渲染「最近一年」的
//      53 × 7 方块热力图，可在「会话 / Token」两个指标间切换；
//   2. settings.section —— 设置页的「活跃度」分组，一个开关 + 默认指标选择。
//
// 纯 JS + React jsx-runtime 手写（不依赖 JSX 构建），与 dsh-soul 保持同一套写法：
//   - 宿主用 React 17+ 的 jsx-runtime，children 必须在 props 里，不能当第三个参数；
//   - 文案走 ctx.locale.register 的 8 份词典，槽位声明 locale 后由渲染器注入 t；
//   - 组件拿到的是**位置参数**形式的 sessionId（scope:'session' 的 inject 契约），
//     不是 props 对象 —— 这里不需要会话 id，但 inject 签名不能按对象写。
//
// 开关关闭时**注销槽位**而不是隐藏：宿主按注册项生成 DOM，组件 return null 只会留下
// 一个仍被挂载、仍会发请求的空壳（更糟：热力图组件自己的 useEffect 照样会去拉数据）。
//
// ---------------------------------------------------------------------------
// 视觉：为什么长这样
// ---------------------------------------------------------------------------
// 宿主的 chrome 是**无色相**的：面板、卡片、边框、文字全部取自
// --dsw-alias-bg-* / border-* / label-* 这套灰阶，彩色只出现在表达状态的少数位置
// （dsh-tokenledger 的源码注释写得很直白：DSH's chrome is achromatic and the
// panel keeps it that way）。所以这里：
//
//   - 卡片本体：--dsw-specific-input-major 底色 + --dsw-elevation-stroke 描边
//     + --dsw-elevation-soft 投影 + --dsw-radius-panel 圆角 —— 与下方输入框
//     （InputBar 的 .card）**完全同一套 token**，两者并排看不出是两套设计；
//   - 0 档格子：--dsw-alias-bg-skeleton（宿主自己的骨架屏灰）；
//   - 1–4 档：DeepSeek 蓝（--dsw-static-deepseek-*）的透明度阶梯。
//     数据是这张卡里唯一该有颜色的东西，用品牌蓝而不是 Qoder 的绿，是为了让
//     「这是 DeepSeek Harness 的数据」成立。
//
// 之前那版用 --dsw-alias-state-success-primary（绿）做四档，绿色在宿主里是
// 「成功状态」的语义，一张 371 格的绿网格会让整个首页看起来在报成功事件；
// 换成品牌蓝之后，语义与观感都对齐了。

window.__ModuleLoader__.load({
  id: 'dsh-pulse-overview',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    // jsx-runtime：官方 client bundle 使用 jsx/jsxs/Fragment。
    // 用一个小包装 e() 让 children 写法保持直观，同时符合 jsx-runtime 约定。
    const { jsx: h, jsxs: hs } = require('react/jsx-runtime')
    const React = require('react')

    // react-dom 的 createPortal：把热力图挂到标题下方。
    //
    // require 失败不能让插件崩：降级为「留在 conversation.hero.options 那一行」，
    // 位置不理想但功能完整（见组件末尾的回退分支）。
    let createPortal = null
    try {
      const reactDom = require('react-dom')
      if (reactDom && typeof reactDom.createPortal === 'function') createPortal = reactDom.createPortal
    } catch {
      createPortal = null
    }

    const e = (type, props, ...children) => {
      const p = props || {}
      if (children.length === 0) return h(type, p)
      if (children.length === 1) return h(type, { ...p, children: children[0] })
      return hs(type, { ...p, children })
    }

    const NS = 'pulse'
    const VERSION = '0.3.13'
    // 与服务端默认值一致。改这里之前先想清楚：服务端也按 53 周聚合，传别的数字
    // 只是换窗口长度，不是换布局。
    const WEEKS = 53

    const METRIC_SESSIONS = 'sessions'
    const METRIC_TOKENS = 'tokens'

    // 活动概览的时间范围选项（与 lib/overview.mjs 的 RANGE_VALUES 一致）。
    // 1 是「今天」，0 是「全部」的哨兵值。默认「今天」—— 打开新会话时最想先知道
    // 的是「我今天干了多少」，历史总量放在「全部」里。
    const OVERVIEW_RANGES = [1, 0, 365, 30, 7]
    const OVERVIEW_RANGE_DEFAULT = 1

    // -------------------------------------------------------------------------
    // 样式
    // -------------------------------------------------------------------------
    //
    // 全部取主题 token，明暗主题自动适配；没有一个字面颜色值。
    // 尺寸跟宿主对齐：卡片圆角用 --dsw-radius-panel（28px，与输入框一致）、
    // 描边用 elevation 的 0.5px 发丝线、字阶用 13/12/11 三档。
    const STYLE_ID = 'dsh-pulse-overview-style'
    const CSS = `
.pulse-hero{position:relative;display:flex;justify-content:center;width:100%;max-width:100%;font:inherit;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.pulse-panel{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;width:100%;max-width:100%;padding:14px 16px 12px;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1));--dsw-elevation-stroke-color:var(--dsw-alias-border-l2);box-shadow:var(--dsw-elevation-stroke),var(--dsw-shadow-lv1);overflow:hidden;transition:box-shadow var(--ds-transition-duration,ease)}
.pulse-panel:hover{box-shadow:var(--dsw-elevation-stroke),var(--dsw-shadow-lv2)}
.pulse-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:20px}
.pulse-head-main{display:flex;align-items:center;gap:8px;min-width:0}
.pulse-title{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary);white-space:nowrap}
.pulse-head-right{display:flex;align-items:center;gap:10px;flex:none}
.pulse-total{font-size:12px;line-height:20px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;font-variant-numeric:tabular-nums}

/* 分段控件（指标切换 / 默认指标）：照抄宿主自己的 segmented。
   实测自宿主 dsh-experimental-client-ui-forge 的 .segmented：
     height:28px; padding:2px; gap:2px;
     border-radius:var(--dsw-radius-md); background:var(--dsw-alias-interactive-bg-hover)
   选中项用 --dsw-specific-input-major（面板底色）浮起 + lv1 阴影，
   与宿主的「浅轨道 + 浮起选中块」一致；不用边框、不用字色反转。 */
.pulse-switch{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover)}
.pulse-switch-btn{appearance:none;-webkit-appearance:none;box-sizing:border-box;margin:0;padding:0 10px;height:24px;border:0;border-radius:calc(var(--dsw-radius-md) - 2px);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:24px;font-weight:400;cursor:pointer;white-space:nowrap;transition:color var(--ds-transition-duration-fast,100ms) ease,background-color var(--ds-transition-duration-fast,100ms) ease}
.pulse-switch-btn:hover{color:var(--dsw-alias-label-secondary)}
.pulse-switch-btn[data-on="1"]{background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:var(--dsw-shadow-lv1)}
.pulse-switch-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);outline-offset:1px}

/* 网格：列数按周数动态生成（gridTemplateColumns 由组件写行内样式）。
   格子用 aspect-ratio 保持正方形，间距 3px —— 与 Qoder / GitHub 的密度一致，
   再密就分不清相邻格子，再疏 371 格会撑出卡片。 */
.pulse-grid{display:grid;grid-auto-flow:column;grid-template-rows:repeat(7,minmax(0,1fr));gap:3px;width:100%}
.pulse-cell{display:block;width:100%;aspect-ratio:1;border-radius:2px;background:var(--dsw-alias-bg-skeleton);transition:transform var(--ds-transition-duration-fast,100ms) ease,outline-color var(--ds-transition-duration-fast,100ms) ease;outline:1px solid transparent;outline-offset:1px}
.pulse-cell:hover{position:relative;z-index:1;transform:scale(1.28);outline-color:var(--dsw-alias-label-caption)}

/* 四档强度：DeepSeek 蓝的透明度阶梯。
   0 档是骨架灰（上面 .pulse-cell 的基础背景）；1–4 档递进到实心品牌蓝。
   用 color-mix 而不是写死 rgba，是为了让明暗主题各自取自己的蓝（暗色下
   --dsw-static-deepseek-400 更亮），不必维护两套值。 */
.pulse-cell[data-level="1"]{background:color-mix(in srgb, var(--dsw-static-deepseek-500) 26%, transparent)}
.pulse-cell[data-level="2"]{background:color-mix(in srgb, var(--dsw-static-deepseek-500) 48%, transparent)}
.pulse-cell[data-level="3"]{background:color-mix(in srgb, var(--dsw-static-deepseek-500) 72%, transparent)}
.pulse-cell[data-level="4"]{background:var(--dsw-static-deepseek-500)}
.pulse-cell[data-future="1"]{opacity:0;pointer-events:none}
.pulse-skeleton .pulse-cell{opacity:.5}

/* 月份标签贴在网格下方，10px 灰字。列宽由 grid 自动分配，与格子列对齐。 */
.pulse-months{display:grid;gap:0 3px;height:12px;font-size:10px;line-height:12px;color:var(--dsw-alias-label-caption)}
.pulse-months span{white-space:nowrap}

/* 图例：少 ▢▢▣▣▣ 多。放在头部右侧，与总数同一行，不额外占高度。 */
.pulse-legend{display:flex;align-items:center;gap:3px;font-size:10px;line-height:16px;color:var(--dsw-alias-label-caption);white-space:nowrap}
.pulse-legend .pulse-cell{width:8px;height:8px;aspect-ratio:auto;flex:none;pointer-events:none;outline:0}

.pulse-note{display:flex;align-items:center;justify-content:center;flex:1;min-height:118px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);text-align:center}
.pulse-error{display:flex;align-items:center;justify-content:center;flex:1;min-height:118px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}

/* 索引进度：token 视图第一次打开时数据还在补，这里给一行极轻的提示，
   不阻塞网格显示（已有部分照常画出来）。 */
.pulse-progress{display:flex;align-items:center;gap:6px;font-size:10px;line-height:14px;color:var(--dsw-alias-label-caption);white-space:nowrap}
.pulse-progress-bar{position:relative;width:56px;height:2px;border-radius:1px;background:var(--dsw-alias-bg-skeleton);overflow:hidden}
.pulse-progress-fill{position:absolute;inset:0 auto 0 0;border-radius:1px;background:var(--dsw-static-deepseek-500);transition:width var(--ds-transition-duration,200ms) ease}

/* 浮层：hover 时显示日期 + 数值。
   用 absolute 定位在卡片内部（不 portal 到 body）：固定在 body 上的浮层会被某些
   布局当成可滚动区域，hover 时冒出滚动条。 */
.pulse-tip{position:absolute;z-index:5;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:10px;min-width:170px;max-width:280px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-overlay,var(--dsw-specific-menu));box-shadow:var(--dsw-shadow-lv2);color:var(--dsw-alias-label-primary);font-size:12px;line-height:16px;pointer-events:none;transform:translate(-50%,-100%);margin-top:-8px}
.pulse-tip[data-below="1"]{transform:translate(-50%,0);margin-top:8px}
.pulse-tip-title{font-weight:500;font-variant-numeric:tabular-nums}
.pulse-tip-sub{margin-top:2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.pulse-tip-value{font-family:var(--ds-font-family-code,Consolas,Menlo,monospace);font-size:12px;line-height:16px;font-weight:500;color:var(--dsw-alias-label-primary);white-space:nowrap;font-variant-numeric:tabular-nums}

/* ---- 活动概览（overview）----
   指标栅格：2 行 × 4 列（窄卡片自动降到 2 列）。底色不是纯色块，而是
   「比卡片深一层」的 alias-bg-layer-2，这是宿主嵌套面板的层次做法；
   选中/强调只用品牌蓝的 12% 底 + 蓝字（连续天数在续期时点亮）。 */
.pulse-ov-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
@media (max-width:720px){.pulse-ov-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
/* 说明行：12px 次级灰，与指标格之间留 8px —— 它交代「窗口与样本量」，
   是读下面那张表的前提，所以放在表上方而不是塞进表头。 */
.pulse-ov-caption{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.pulse-ov-cell{box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:3px;padding:12px 6px 10px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-skeleton));min-width:0}
.pulse-ov-label{font-size:11px;line-height:14px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.pulse-ov-value{font-size:17px;line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap;font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.pulse-ov-value[data-accent="1"]{color:var(--dsw-static-deepseek-500)}
/* 模型名是变长文本（实测 provider/model 最长 29 字符），17px 在 1/4 宽的格子里
   只能显示十来个字符。降到 13px 并允许省略：宁可截断也要让前缀可读 ——
   完整名字走 title，hover 能看到。 */
.pulse-ov-value[data-compact="1"]{font-size:13px;line-height:22px;font-weight:600;letter-spacing:-.1px}
.pulse-ov-unit{font-size:11px;line-height:14px;font-weight:400;color:var(--dsw-alias-label-secondary)}
.pulse-ov-sub{font-size:10px;line-height:13px;color:var(--dsw-alias-label-caption);white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}

/* 24 小时火花线：24 根圆角小柱，0 点在最左；柱体用品牌蓝的透明度阶梯，
   与热力图同一套色语 —— 数据是卡里唯一有颜色的东西。 */
.pulse-ov-spark{display:flex;align-items:flex-end;gap:2px;height:26px;padding:0 2px}
.pulse-ov-spark-bar{flex:1 1 0;min-width:1px;border-radius:1px 1px 0 0;background:color-mix(in srgb, var(--dsw-static-deepseek-500) 22%, transparent);min-height:1px}
.pulse-ov-spark-bar[data-peak="1"]{background:var(--dsw-static-deepseek-500)}
.pulse-ov-spark-meta{display:flex;justify-content:space-between;font-size:10px;line-height:13px;color:var(--dsw-alias-label-caption)}

/* 概览卡与热力图卡都挂在 _body 里：补一个 10px 的卡间距（与卡内 gap 一致）；
   单独开启任何一张时相邻选择器不命中，不会多出空隙。 */
.pulse-panel + .pulse-panel{margin-top:10px}

/* 页脚「上下文当量」：一行 11px 的浅灰小字，居中 —— 与热力图底部的月份条
   保持同等的克制。 */
.pulse-ov-footnote{margin-top:2px;text-align:center;font-size:11px;line-height:16px;color:var(--dsw-alias-label-caption)}

/* ---- 设置页 ---- */
.pulse-section{display:flex;flex-direction:column;gap:10px;margin:24px 0}
.pulse-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.pulse-section-title{font-size:15px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}
.pulse-version{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.pulse-card{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.pulse-switch-row{display:flex;align-items:center;justify-content:space-between;gap:24px}
.pulse-switch-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.pulse-switch-label{font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
.pulse-switch-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
/* 开关：逐字照抄宿主自己的 Switch 组件（dsh-web-frontend 里的 button[role=switch]）。
   宿主源码（反混淆后）：
     <button type="button" role="switch" aria-checked={checked}
             aria-label={label} disabled={disabled}>
       <span class="thumb"/>
     </button>
   不是 input[type=checkbox]，也不是 CSS 自绘 —— 之前我照 dsh-soul 的降级路径
   画了个 input，形状和宿主的真组件永远对不上。
   权威样式（class 哈希 1ik0f，取自 dsh-web-frontend 的 dist CSS）：
     .switch { width:36px; height:20px; padding:2px; border:0;
               border-radius:999px; background:var(--dsw-alias-border-l3) }
     .switch[aria-checked=true] { background:var(--dsw-alias-brand-primary) }
     .thumb  { width:16px; height:16px; border-radius:50%;
               background:var(--dsw-alias-label-primary-foreground) }
     .switch[aria-checked=false] .thumb { background:var(--dsw-alias-switch-thumb) }
     .switch[aria-checked=true]  .thumb { transform:translate(16px) }
   注意 padding 是 2px（不是 1.5px），轨道无描边，关态轨道用 border-l3。 */
.pulse-switch-control{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);cursor:pointer}
.pulse-switch-control[aria-checked="true"]{background:var(--dsw-alias-brand-primary)}
.pulse-switch-control:disabled{cursor:default;opacity:.5}
.pulse-switch-control:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pulse-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-label-primary-foreground);transition:transform .12s ease}
.pulse-switch-control[aria-checked="false"] .pulse-switch-thumb{background:var(--dsw-alias-switch-thumb)}
.pulse-switch-control[aria-checked="true"] .pulse-switch-thumb{transform:translate(16px)}
.pulse-metric-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l1)}
.pulse-metric-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
@media (prefers-reduced-motion:reduce){.pulse-cell,.pulse-panel,.pulse-switch-btn,.pulse-progress-fill,.pulse-ov-spark-bar{transition:none}.pulse-toggle,.pulse-toggle::after{transition:none}}
`.trim()

    // 样式只插一次。宿主有 document 才插 —— 纯 Node 的校验脚本里没有 document，
    // apply 必须能在那种环境下跑完（否则 verify-client 就没法测槽位注册了）。
    //
    // 幂等且可重入：apply 时机早于 React 挂载，`document.head` 可能还不存在；
    // 早期版本在这里静默 return 之后就不管了，结果是样式永远没进 DOM ——
    // 开关退回浏览器默认的直角 checkbox，圆点变成方块（实测就是这个症状）。
    // 现在改成「谁渲染谁确保」：组件渲染时调一次，缺了就补，已有就跳过。
    function ensureStyles() {
      if (typeof document === 'undefined' || !document || !document.head) return false
      try {
        const existing = typeof document.getElementById === 'function'
          ? document.getElementById(STYLE_ID)
          : null
        if (existing) {
          // 已经是我们插的那份就什么都不做；内容被换掉（例如热更新）则重写。
          if (existing.textContent === CSS) return true
          existing.textContent = CSS
          return true
        }
        const el = document.createElement('style')
        el.id = STYLE_ID
        el.textContent = CSS
        document.head.appendChild(el)
        return true
      } catch {
        // 样式注入失败只影响外观，不该让整个客户端装配失败。
        return false
      }
    }

    // 兼容旧调用点。
    const injectStyles = ensureStyles

    // -------------------------------------------------------------------------
    // 词典（8 份，键集必须完全一致 —— 由 scripts/verify-client.mjs 钉住）
    // -------------------------------------------------------------------------
    //
    // 占位符必须逐字保留 `{date}` `{count}` `{tokens}`：fmt() 用字符串替换，
    // 键名写错不会报错，只会让用户看到 `{tokens} tokens` 这样的原文。

    const zh = {
      'nav.label': '活跃度',
      'section.title': '会话活跃度热力图',
      'switch.label': '显示会话热力图',
      'switch.hint': '在会话欢迎页显示最近一年每天的活跃度。关闭后不再注册界面、不发请求，也不扫描本地会话目录。',
      'metric.label': '默认指标',
      'metric.hint': '热力图默认显示哪个指标。Token 用量需要读取会话日志，首次切换时会后台建立索引。',
      'metric.sessions': '会话',
      'metric.tokens': 'Token',
      'chart.title': '活跃度',
      'chart.total.sessions': '{count} 个会话',
      'chart.total.tokens': '{tokens} Token',
      'chart.empty.sessions': '还没有会话记录',
      'chart.empty.tokens': '还没有 Token 用量记录',
      'chart.loading': '正在统计…',
      'chart.error': '热力图加载失败',
      'chart.indexing': '正在建立索引 {done}/{total}',
      'chart.partial': 'Token 数据仍在补齐',
      'cell.sessions': '{count} 个会话',
      'cell.tokens': '{tokens} Token',
      'legend.less': '少',
      'legend.more': '多',
      'overview.title': '活动概览',
      'overview.stat.sessions': '会话数',
      'overview.stat.messages': '消息数',
      'overview.stat.tokens': '总 Token',
      'overview.stat.activeDays': '活跃天数',
      'overview.stat.currentStreak': '当前连续',
      'overview.stat.longestStreak': '最长连续',
      'overview.stat.peakHour': '活跃时段',
      'overview.stat.topModel': '常用模型',
      'overview.range.days': '{days} 天',
'overview.range.all': '全部',
'overview.range.today': '今天',
'overview.caption.today': '今天 {sessions} 次会话',
'overview.caption.all': '全部 {sessions} 次会话',
'overview.span': '共 {days} 天',
      'overview.caption': '最近 {days} 天 · {sessions} 次会话',
      'overview.loading': '正在统计…',
      'overview.error': '概览加载失败',
      'overview.empty': '还没有活动记录',
      'overview.streak.day': '天',
      'overview.books': '≈ {count} 部{name}',
      'overview.books.under': '不到 1 部{name}',
'overview.books.beyond': '超过 {count} 部{name}的体量',
      'overview.books.title': '按新内容 {fresh} token 折算（不含重复读取的上下文）。含重复口径为 {total} token。',
      'overview.spark.caption': '24 小时活跃分布（消息数）',
      'overview.switch.label': '显示活动概览',
      'overview.switch.hint': '在会话欢迎页显示会话数、消息数、Token 用量、连续天数等活动概览。关闭后不再注册界面、不发请求，也不扫描本地会话目录。',
    }

    const en = {
      'nav.label': 'Activity',
      'section.title': 'Session activity heat map',
      'switch.label': 'Show the session heat map',
      'switch.hint': 'Shows how active each day was over the past year on the New Session screen. When off, the widget is not registered, no requests are sent, and the local session folder is not scanned.',
      'metric.label': 'Default metric',
      'metric.hint': 'Which metric the heat map shows first. Token usage reads session logs, so the first switch builds an index in the background.',
      'metric.sessions': 'Sessions',
      'metric.tokens': 'Tokens',
      'chart.title': 'Activity',
      'chart.total.sessions': '{count} sessions',
      'chart.total.tokens': '{tokens} tokens',
      'chart.empty.sessions': 'No sessions yet',
      'chart.empty.tokens': 'No token usage yet',
      'chart.loading': 'Counting…',
      'chart.error': 'Could not load the heat map',
      'chart.indexing': 'Building index {done}/{total}',
      'chart.partial': 'Token data still filling in',
      'cell.sessions': '{count} sessions',
      'cell.tokens': '{tokens} tokens',
      'legend.less': 'Less',
      'legend.more': 'More',
      'overview.title': 'Activity overview',
      'overview.stat.sessions': 'Sessions',
      'overview.stat.messages': 'Messages',
      'overview.stat.tokens': 'Total tokens',
      'overview.stat.activeDays': 'Active days',
      'overview.stat.currentStreak': 'Current streak',
      'overview.stat.longestStreak': 'Longest streak',
      'overview.stat.peakHour': 'Peak hours',
      'overview.stat.topModel': 'Top model',
      'overview.range.days': '{days} days',
'overview.range.all': 'All',
'overview.range.today': 'Today',
'overview.caption.today': 'Today · {sessions} sessions',
'overview.caption.all': 'All {sessions} sessions',
'overview.span': '{days} days total',
      'overview.caption': 'Last {days} days · {sessions} sessions',
      'overview.loading': 'Counting…',
      'overview.error': 'Could not load the overview',
      'overview.empty': 'No activity yet',
      'overview.streak.day': 'd',
      'overview.books': '≈ {count} × {name}',
      'overview.books.under': 'Less than one {name}',
'overview.books.beyond': 'More than {count} × {name}',
      'overview.books.title': 'Based on {fresh} tokens of new content (repeated context reads excluded). Including repeats: {total} tokens.',
      'overview.spark.caption': '24-hour activity (messages)',
      'overview.switch.label': 'Show the activity overview',
      'overview.switch.hint': 'Shows sessions, messages, token usage, streaks and more on the New Session screen. When off, the widget is not registered, no requests are sent, and the local session folder is not scanned.',
    }

    const ru = {
      'nav.label': 'Активность',
      'section.title': 'Тепловая карта активности сессий',
      'switch.label': 'Показывать тепловую карту сессий',
      'switch.hint': 'На экране новой сессии показывает, насколько активным был каждый день за последний год. Если выключено, виджет не регистрируется, запросы не отправляются и локальный каталог сессий не сканируется.',
      'metric.label': 'Показатель по умолчанию',
      'metric.hint': 'Какой показатель карта показывает первой. Расход токенов читает журналы сессий, поэтому при первом переключении индекс строится в фоне.',
      'metric.sessions': 'Сессии',
      'metric.tokens': 'Токены',
      'chart.title': 'Активность',
      'chart.total.sessions': 'Сессий: {count}',
      'chart.total.tokens': '{tokens} токенов',
      'chart.empty.sessions': 'Сессий пока нет',
      'chart.empty.tokens': 'Расхода токенов пока нет',
      'chart.loading': 'Подсчёт…',
      'chart.error': 'Не удалось загрузить тепловую карту',
      'chart.indexing': 'Построение индекса {done}/{total}',
      'chart.partial': 'Данные о токенах ещё пополняются',
      'cell.sessions': 'Сессий: {count}',
      'cell.tokens': 'Токенов: {tokens}',
      'legend.less': 'Меньше',
      'legend.more': 'Больше',
      'overview.title': 'Обзор активности',
      'overview.stat.sessions': 'Сессии',
      'overview.stat.messages': 'Сообщения',
      'overview.stat.tokens': 'Всего токенов',
      'overview.stat.activeDays': 'Активные дни',
      'overview.stat.currentStreak': 'Текущая серия',
      'overview.stat.longestStreak': 'Лучшая серия',
      'overview.stat.peakHour': 'Час пик',
      'overview.stat.topModel': 'Частая модель',
      'overview.range.days': '{days} дн.',
'overview.range.all': 'Всё время',
'overview.range.today': 'Сегодня',
'overview.caption.today': 'Сегодня · сессий: {sessions}',
'overview.caption.all': 'Всего сессий: {sessions}',
'overview.span': 'всего {days} дн.',
      'overview.caption': 'Последние {days} дн. · сессий: {sessions}',
      'overview.loading': 'Подсчёт…',
      'overview.error': 'Не удалось загрузить обзор',
      'overview.empty': 'Активности пока нет',
      'overview.streak.day': 'д',
      'overview.books': '≈ {count} × {name}',
      'overview.books.under': 'Меньше одного {name}',
'overview.books.beyond': 'Больше {count} × {name}',
      'overview.books.title': 'По {fresh} токенам нового содержимого (без повторных чтений контекста). С повторами: {total}.',
      'overview.spark.caption': 'Активность за 24 часа (сообщения)',
      'overview.switch.label': 'Показывать обзор активности',
      'overview.switch.hint': 'Показывает сессии, сообщения, расход токенов, серии и другое на экране новой сессии. Если выключено, виджет не регистрируется, запросы не отправляются и локальный каталог сессий не сканируется.',
    }

    const ja = {
      'nav.label': 'アクティビティ',
      'section.title': 'セッションのアクティビティヒートマップ',
      'switch.label': 'セッションのヒートマップを表示',
      'switch.hint': '新しいセッションの画面に、過去1年で各日がどれだけ活発だったかを表示します。オフにするとウィジェットは登録されず、リクエストも送信されず、ローカルのセッションフォルダーも走査しません。',
      'metric.label': '既定の指標',
      'metric.hint': 'ヒートマップが最初に表示する指標です。トークン使用量はセッションログを読むため、初回の切り替え時にバックグラウンドで索引を構築します。',
      'metric.sessions': 'セッション',
      'metric.tokens': 'トークン',
      'chart.title': 'アクティビティ',
      'chart.total.sessions': 'セッション {count} 件',
      'chart.total.tokens': '{tokens} トークン',
      'chart.empty.sessions': 'まだセッションがありません',
      'chart.empty.tokens': 'トークン使用量はまだありません',
      'chart.loading': '集計中…',
      'chart.error': 'ヒートマップを読み込めませんでした',
      'chart.indexing': '索引を作成中 {done}/{total}',
      'chart.partial': 'トークンデータを補完中です',
      'cell.sessions': 'セッション {count} 件',
      'cell.tokens': 'トークン {tokens}',
      'legend.less': '少なめ',
      'legend.more': '多め',
      'overview.title': 'アクティビティ概要',
      'overview.stat.sessions': 'セッション数',
      'overview.stat.messages': 'メッセージ数',
      'overview.stat.tokens': '合計トークン',
      'overview.stat.activeDays': 'アクティブ日数',
      'overview.stat.currentStreak': '現在の連続',
      'overview.stat.longestStreak': '最長の連続',
      'overview.stat.peakHour': 'ピーク時間帯',
      'overview.stat.topModel': 'よく使うモデル',
      'overview.range.days': '{days} 日',
'overview.range.all': '全期間',
'overview.range.today': '今日',
'overview.caption.today': '今日 {sessions} 件のセッション',
'overview.caption.all': '全期間 {sessions} 件のセッション',
'overview.span': '計 {days} 日',
      'overview.caption': '直近 {days} 日 · セッション {sessions} 件',
      'overview.loading': '集計中…',
      'overview.error': '概要を読み込めませんでした',
      'overview.empty': 'アクティビティはまだありません',
      'overview.streak.day': '日',
      'overview.books': '≈ {count} 冊の{name}',
      'overview.books.under': '{name} 1 冊未満',
'overview.books.beyond': '{count} 冊の{name}を超える量',
      'overview.books.title': '新しい内容 {fresh} トークン換算（コンテキストの再読み込みを除く）。再読み込み込みでは {total} トークン。',
      'overview.spark.caption': '24時間のアクティビティ（メッセージ数）',
      'overview.switch.label': 'アクティビティ概要を表示',
      'overview.switch.hint': '新しいセッションの画面にセッション数・メッセージ数・トークン使用量・連続日数などを表示します。オフにするとウィジェットは登録されず、リクエストも送信されず、ローカルのセッションフォルダーも走査しません。',
    }

    const es = {
      'nav.label': 'Actividad',
      'section.title': 'Mapa de actividad de sesiones',
      'switch.label': 'Mostrar el mapa de sesiones',
      'switch.hint': 'Muestra cuán activo fue cada día durante el último año en la pantalla de sesión nueva. Si se desactiva, el widget no se registra, no se envían solicitudes y no se explora la carpeta local de sesiones.',
      'metric.label': 'Métrica predeterminada',
      'metric.hint': 'Qué métrica muestra primero el mapa. El uso de tokens lee los registros de sesión, así que el primer cambio crea un índice en segundo plano.',
      'metric.sessions': 'Sesiones',
      'metric.tokens': 'Tokens',
      'chart.title': 'Actividad',
      'chart.total.sessions': '{count} sesiones',
      'chart.total.tokens': '{tokens} tokens',
      'chart.empty.sessions': 'Todavía no hay sesiones',
      'chart.empty.tokens': 'Todavía no hay uso de tokens',
      'chart.loading': 'Contando…',
      'chart.error': 'No se pudo cargar el mapa',
      'chart.indexing': 'Creando índice {done}/{total}',
      'chart.partial': 'Los datos de tokens aún se están completando',
      'cell.sessions': '{count} sesiones',
      'cell.tokens': '{tokens} tokens',
      'legend.less': 'Menos',
      'legend.more': 'Más',
      'overview.title': 'Resumen de actividad',
      'overview.stat.sessions': 'Sesiones',
      'overview.stat.messages': 'Mensajes',
      'overview.stat.tokens': 'Tokens totales',
      'overview.stat.activeDays': 'Días activos',
      'overview.stat.currentStreak': 'Racha actual',
      'overview.stat.longestStreak': 'Racha más larga',
      'overview.stat.peakHour': 'Hora punta',
      'overview.stat.topModel': 'Modelo habitual',
      'overview.range.days': '{days} días',
'overview.range.all': 'Todo',
'overview.range.today': 'Hoy',
'overview.caption.today': 'Hoy · {sessions} sesiones',
'overview.caption.all': '{sessions} sesiones en total',
'overview.span': '{days} días en total',
      'overview.caption': 'Últimos {days} días · {sessions} sesiones',
      'overview.loading': 'Contando…',
      'overview.error': 'No se pudo cargar el resumen',
      'overview.empty': 'Todavía no hay actividad',
      'overview.streak.day': 'd',
      'overview.books': '≈ {count} × {name}',
      'overview.books.under': 'Menos de un {name}',
'overview.books.beyond': 'Más de {count} × {name}',
      'overview.books.title': 'Según {fresh} tokens de contenido nuevo (sin relecturas de contexto). Incluyendo repeticiones: {total} tokens.',
      'overview.spark.caption': 'Actividad de 24 horas (mensajes)',
      'overview.switch.label': 'Mostrar el resumen de actividad',
      'overview.switch.hint': 'Muestra sesiones, mensajes, uso de tokens, rachas y más en la pantalla de sesión nueva. Si se desactiva, el widget no se registra, no se envían solicitudes y no se explora la carpeta local de sesiones.',
    }

    const fr = {
      'nav.label': 'Activité',
      'section.title': 'Carte d’activité des sessions',
      'switch.label': 'Afficher la carte des sessions',
      'switch.hint': 'Affiche l’activité de chaque jour sur la dernière année, sur l’écran de nouvelle session. Désactivé, le widget n’est pas enregistré, aucune requête n’est envoyée et le dossier local des sessions n’est pas analysé.',
      'metric.label': 'Indicateur par défaut',
      'metric.hint': 'L’indicateur affiché en premier par la carte. L’usage des jetons lit les journaux de session : le premier basculement construit un index en arrière-plan.',
      'metric.sessions': 'Sessions',
      'metric.tokens': 'Jetons',
      'chart.title': 'Activité',
      'chart.total.sessions': '{count} sessions',
      'chart.total.tokens': '{tokens} jetons',
      'chart.empty.sessions': 'Aucune session pour l’instant',
      'chart.empty.tokens': 'Aucun usage de jetons pour l’instant',
      'chart.loading': 'Comptage…',
      'chart.error': 'Impossible de charger la carte',
      'chart.indexing': 'Création de l’index {done}/{total}',
      'chart.partial': 'Les données de jetons se complètent encore',
      'cell.sessions': '{count} sessions',
      'cell.tokens': '{tokens} jetons',
      'legend.less': 'Moins',
      'legend.more': 'Plus',
      'overview.title': 'Aperçu d’activité',
      'overview.stat.sessions': 'Sessions',
      'overview.stat.messages': 'Messages',
      'overview.stat.tokens': 'Total de jetons',
      'overview.stat.activeDays': 'Jours actifs',
      'overview.stat.currentStreak': 'Série actuelle',
      'overview.stat.longestStreak': 'Série la plus longue',
      'overview.stat.peakHour': 'Heure de pointe',
      'overview.stat.topModel': 'Modèle habituel',
      'overview.range.days': '{days} jours',
'overview.range.all': 'Tout',
'overview.range.today': 'Aujourd’hui',
'overview.caption.today': 'Aujourd’hui · {sessions} sessions',
'overview.caption.all': '{sessions} sessions au total',
'overview.span': '{days} jours au total',
      'overview.caption': 'Derniers {days} jours · {sessions} sessions',
      'overview.loading': 'Comptage…',
      'overview.error': 'Impossible de charger l’aperçu',
      'overview.empty': 'Aucune activité pour l’instant',
      'overview.streak.day': 'j',
      'overview.books': '≈ {count} × {name}',
      'overview.books.under': 'Moins d’un {name}',
'overview.books.beyond': 'Plus de {count} × {name}',
      'overview.books.title': 'D’après {fresh} jetons de contenu nouveau (relectures de contexte exclues). Relances comprises : {total} jetons.',
      'overview.spark.caption': 'Activité sur 24 heures (messages)',
      'overview.switch.label': 'Afficher l’aperçu d’activité',
      'overview.switch.hint': 'Affiche sessions, messages, usage de jetons, séries et plus sur l’écran de nouvelle session. Désactivé, le widget n’est pas enregistré, aucune requête n’est envoyée et le dossier local des sessions n’est pas analysé.',
    }

    const de = {
      'nav.label': 'Aktivität',
      'section.title': 'Aktivitäts-Heatmap der Sitzungen',
      'switch.label': 'Sitzungs-Heatmap anzeigen',
      'switch.hint': 'Zeigt auf dem Bildschirm für neue Sitzungen, wie aktiv jeder Tag des letzten Jahres war. Wenn deaktiviert, wird das Widget nicht registriert, es werden keine Anfragen gesendet und der lokale Sitzungsordner wird nicht durchsucht.',
      'metric.label': 'Standardmetrik',
      'metric.hint': 'Welche Metrik die Heatmap zuerst zeigt. Die Token-Nutzung liest Sitzungsprotokolle, daher wird beim ersten Wechsel ein Index im Hintergrund aufgebaut.',
      'metric.sessions': 'Sitzungen',
      'metric.tokens': 'Token',
      'chart.title': 'Aktivität',
      'chart.total.sessions': '{count} Sitzungen',
      'chart.total.tokens': '{tokens} Token',
      'chart.empty.sessions': 'Noch keine Sitzungen',
      'chart.empty.tokens': 'Noch keine Token-Nutzung',
      'chart.loading': 'Wird gezählt…',
      'chart.error': 'Heatmap konnte nicht geladen werden',
      'chart.indexing': 'Index wird erstellt {done}/{total}',
      'chart.partial': 'Token-Daten werden noch ergänzt',
      'cell.sessions': '{count} Sitzungen',
      'cell.tokens': '{tokens} Token',
      'legend.less': 'Weniger',
      'legend.more': 'Mehr',
      'overview.title': 'Aktivitätsübersicht',
      'overview.stat.sessions': 'Sitzungen',
      'overview.stat.messages': 'Nachrichten',
      'overview.stat.tokens': 'Token gesamt',
      'overview.stat.activeDays': 'Aktive Tage',
      'overview.stat.currentStreak': 'Aktuelle Serie',
      'overview.stat.longestStreak': 'Längste Serie',
      'overview.stat.peakHour': 'Stoßzeit',
      'overview.stat.topModel': 'Häufigstes Modell',
      'overview.range.days': '{days} Tage',
'overview.range.all': 'Gesamt',
'overview.range.today': 'Heute',
'overview.caption.today': 'Heute · {sessions} Sitzungen',
'overview.caption.all': 'Insgesamt {sessions} Sitzungen',
'overview.span': '{days} Tage gesamt',
      'overview.caption': 'Letzte {days} Tage · {sessions} Sitzungen',
      'overview.loading': 'Wird gezählt…',
      'overview.error': 'Übersicht konnte nicht geladen werden',
      'overview.empty': 'Noch keine Aktivität',
      'overview.streak.day': 'T',
      'overview.books': '≈ {count} × {name}',
      'overview.books.under': 'Weniger als ein {name}',
'overview.books.beyond': 'Mehr als {count} × {name}',
      'overview.books.title': 'Nach {fresh} Token neuen Inhalts (ohne wiederholtes Lesen des Kontexts). Mit Wiederholungen: {total} Token.',
      'overview.spark.caption': '24-Stunden-Aktivität (Nachrichten)',
      'overview.switch.label': 'Aktivitätsübersicht anzeigen',
      'overview.switch.hint': 'Zeigt auf dem Bildschirm für neue Sitzungen Sitzungen, Nachrichten, Token-Nutzung, Serien und mehr. Wenn deaktiviert, wird das Widget nicht registriert, es werden keine Anfragen gesendet und der lokale Sitzungsordner wird nicht durchsucht.',
    }

    const pt = {
      'nav.label': 'Atividade',
      'section.title': 'Mapa de atividade das sessões',
      'switch.label': 'Mostrar o mapa de sessões',
      'switch.hint': 'Mostra quão ativo foi cada dia no último ano, na tela de nova sessão. Quando desativado, o widget não é registrado, nenhuma requisição é enviada e a pasta local de sessões não é verificada.',
      'metric.label': 'Métrica padrão',
      'metric.hint': 'Qual métrica o mapa mostra primeiro. O uso de tokens lê os registros de sessão, então a primeira troca cria um índice em segundo plano.',
      'metric.sessions': 'Sessões',
      'metric.tokens': 'Tokens',
      'chart.title': 'Atividade',
      'chart.total.sessions': '{count} sessões',
      'chart.total.tokens': '{tokens} tokens',
      'chart.empty.sessions': 'Ainda não há sessões',
      'chart.empty.tokens': 'Ainda não há uso de tokens',
      'chart.loading': 'Contando…',
      'chart.error': 'Não foi possível carregar o mapa',
      'chart.indexing': 'Criando índice {done}/{total}',
      'chart.partial': 'Os dados de tokens ainda estão sendo completados',
      'cell.sessions': '{count} sessões',
      'cell.tokens': '{tokens} tokens',
      'legend.less': 'Menos',
      'legend.more': 'Mais',
      'overview.title': 'Resumo de atividade',
      'overview.stat.sessions': 'Sessões',
      'overview.stat.messages': 'Mensagens',
      'overview.stat.tokens': 'Total de tokens',
      'overview.stat.activeDays': 'Dias ativos',
      'overview.stat.currentStreak': 'Sequência atual',
      'overview.stat.longestStreak': 'Sequência mais longa',
      'overview.stat.peakHour': 'Horário de pico',
      'overview.stat.topModel': 'Modelo frequente',
      'overview.range.days': '{days} dias',
'overview.range.all': 'Tudo',
'overview.range.today': 'Hoje',
'overview.caption.today': 'Hoje · {sessions} sessões',
'overview.caption.all': '{sessions} sessões no total',
'overview.span': '{days} dias no total',
      'overview.caption': 'Últimos {days} dias · {sessions} sessões',
      'overview.loading': 'Contando…',
      'overview.error': 'Não foi possível carregar o resumo',
      'overview.empty': 'Ainda não há atividade',
      'overview.streak.day': 'd',
      'overview.books': '≈ {count} × {name}',
      'overview.books.under': 'Menos de um {name}',
'overview.books.beyond': 'Mais de {count} × {name}',
      'overview.books.title': 'Com base em {fresh} tokens de conteúdo novo (releituras de contexto excluídas). Incluindo repetições: {total} tokens.',
      'overview.spark.caption': 'Atividade em 24 horas (mensagens)',
      'overview.switch.label': 'Mostrar o resumo de atividade',
      'overview.switch.hint': 'Mostra sessões, mensagens, uso de tokens, sequências e mais na tela de nova sessão. Quando desativado, o widget não é registrado, nenhuma requisição é enviada e a pasta local de sessões não é verificada.',
    }

    const DICTS = { zh, en, ru, ja, es, fr, de, pt }

    // 渲染器未注入 t 时的回退（组件可独立渲染 / 测试）。
    function fmt(text, params) {
      let out = String(text)
      if (params) {
        for (const [key, value] of Object.entries(params)) {
          out = out.split(`{${key}}`).join(String(value))
        }
      }
      return out
    }

    const FALLBACK_T = (key, params) => fmt(zh[key] !== undefined ? zh[key] : key, params)

    // 数字缩写：热力图的头部空间有限，1.4B 比 1400000000 可读得多。
    // 用 Intl.NumberFormat 的 compact 记法，语言取宿主的 <html lang>。
    function formatCount(value, locale, options) {
      const n = typeof value === 'number' && Number.isFinite(value) ? value : 0
      try {
        return new Intl.NumberFormat(locale, options).format(n)
      } catch {
        return String(n)
      }
    }

    // -------------------------------------------------------------------------
    // 控制器：配置的单一数据源
    // -------------------------------------------------------------------------
    //
    // 为什么需要一个 store 而不是在各组件里各拉一次：热力图槽位是否注册、设置页的
    // 开关状态、开/关后的即时生效，三处必须读同一份值。否则会出现「设置页显示关了、
    // 首页还在画」这种自相矛盾的状态。
    function createController() {
      let snapshot = {
        ready: false,
        heatmapEnabled: true,
        overviewEnabled: true,
        metric: METRIC_SESSIONS,
        configError: null,
        error: null
      }
      const listeners = new Set()

      const emit = () => {
        for (const listener of listeners) {
          try {
            listener(snapshot)
          } catch {
            // 一个订阅者抛错不该阻断其他订阅者（拖垮的会是整个首页）。
          }
        }
      }

      const store = {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      }

      const apply = (config) => {
        snapshot = {
          ready: true,
          heatmapEnabled: config && config.heatmapEnabled === false ? false : true,
          overviewEnabled: config && config.overviewEnabled === false ? false : true,
          metric: config && config.metric === METRIC_TOKENS ? METRIC_TOKENS : METRIC_SESSIONS,
          configError: snapshot.configError,
          error: null
        }
        emit()
      }

      async function refresh() {
        if (typeof fetch !== 'function') return snapshot
        try {
          const res = await fetch('/api/pulse/config')
          const data = await res.json()
          if (!data || data.ok !== true) throw new Error((data && data.error) || 'bad payload')
          snapshot = {
            ready: true,
            heatmapEnabled: data.config && data.config.heatmapEnabled === false ? false : true,
            overviewEnabled: data.config && data.config.overviewEnabled === false ? false : true,
            metric: data.config && data.config.metric === METRIC_TOKENS ? METRIC_TOKENS : METRIC_SESSIONS,
            configError: data.configError || null,
            error: null
          }
          emit()
        } catch (err) {
          // 读不到配置时保持当前状态（默认开启）。热力图数据端点自己也会按配置判断，
          // 所以这里静默失败不会让开关「看起来有效、实际无效」。
          snapshot = { ...snapshot, ready: true, error: String((err && err.message) || err) }
          emit()
        }
        return snapshot
      }

      async function save(patch) {
        if (typeof fetch !== 'function') throw new Error('fetch unavailable')
        const res = await fetch('/api/pulse/config', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch)
        })
        const data = await res.json()
        if (!data || data.ok !== true) throw new Error((data && data.error) || 'save failed')
        apply(data.config)
        return data.config
      }

      const setEnabled = (value) => save({ heatmapEnabled: value === true })
      const setOverviewEnabled = (value) => save({ overviewEnabled: value === true })
      const setMetric = (value) => save({ metric: value === METRIC_TOKENS ? METRIC_TOKENS : METRIC_SESSIONS })

      return { store, refresh, setEnabled, setOverviewEnabled, setMetric }
    }

    // -------------------------------------------------------------------------
    // 挂载点：标题下方
    // -------------------------------------------------------------------------
    //
    // 宿主**没有**「标题下方」的槽位。HeroShell 的真实结构（app.asar 内已核对）：
    //
    //   div._composerHero
    //     div._stack
    //       div._headline        ← 鲸鱼 + 「探索未至之境」
    //       div._body            ← 空容器；React 不管理它的子节点
    //     div._heroWorkspaceRow  ← 工作区 chip … conversation.hero.options
    //
    // hero.options 只出现在最后一行（右对齐、和 chip 同级），热力图放那儿会被挤成
    // 一小块。这里注册槽位只当「什么时候该显示」的开关，内容用 portal 放进 _body：
    // React 不会去清理它的子节点，所以额外插入的元素不会被回收。
    //
    // 类名是 CSS Module 的哈希前缀 + 稳定后缀（如 `WOwLGG_headline`），所以按
    // `[class*="_xxx"]` 匹配。宿主改结构时可能失配 —— 1.5 秒内找不到就退回行内渲染
    // （留在 hero.options 那一行），功能不丢，只是位置回到旧样子。

    const HOST_ATTR = 'data-dsh-pulse-hero'
    const PORTAL_TIMEOUT_MS = 1500

    function hasDom() {
      return typeof document !== 'undefined' && document !== null &&
        typeof document.querySelector === 'function' && typeof document.createElement === 'function'
    }

    // 找到 hero 的标题与它下面的容器。
    //
    // 只认带 _titleGroup 的 _headline：宿主里还有别的 _headline（会话标题等），
    // 插到它们下面会跑到完全无关的位置。
    function findHeroMount() {
      if (!hasDom()) return null
      const scope = document.querySelector('[class*="_composerHero"]') || document
      const headline = scope.querySelector('[class*="_headline"]')
      if (!headline || typeof headline.querySelector !== 'function') return null
      if (!headline.querySelector('[class*="_titleGroup"]')) return null
      const stack = headline.parentElement
      if (!stack) return null

      // _body 是 headline 的兄弟，且必须是直接子节点（不能用后代选择器 ——
      // 里面还嵌着别的模块，随便命中一个会把热力图塞进输入框里）。
      let body = null
      const children = stack.children
      if (children && typeof children.length === 'number') {
        for (let i = 0; i < children.length; i++) {
          const child = children[i]
          if (child === headline) continue
          if (/_body$/.test(String(child && child.className ? child.className : ''))) {
            body = child
            break
          }
        }
      }
      return { headline, stack, body }
    }

    // 返回 { host, gaveUp }：
    //   host    —— 已经挂在标题下方的容器；为 null 时组件先不渲染内容
    //   gaveUp  —— 找不到挂载点（宿主结构变了），退回行内渲染
    //
    // MutationObserver 只做一件事：hero 重挂载（换会话、切工作区）后把 host 接回去。
    // 用 rAF 节流，避免每次输入都同步跑两遍选择器。
    function useHeroPortal() {
      const [host, setHost] = React.useState(null)
      const [gaveUp, setGaveUp] = React.useState(false)

      React.useEffect(() => {
        if (!createPortal || !hasDom()) return undefined

        let node = null
        let frame = 0
        let stopped = false
        let observer = null
        let sizeObserver = null

        // 卡片的宽度要和下方输入框**完全一致**。
        //
        // 宿主给 hero 用的栅格比输入框窄（实测 748 vs 922），所以不能靠 100% 撑满；
        // 直接量输入框卡片（data-composer-card）的宽度，写到 host 上，再靠
        // align-self:center 居中 —— host 比 stack 宽时，两侧对称溢出到
        // composerHero 的留白里，正好和输入框对齐。
        const queryComposerCard = () => {
          if (!hasDom() || typeof document.querySelector !== 'function') return null
          return document.querySelector('[data-composer-seat] [data-composer-card]') ||
            document.querySelector('[data-composer-card]')
        }

        const syncWidth = () => {
          if (!node || !node.style) return
          const card = queryComposerCard()
          if (!card || typeof card.getBoundingClientRect !== 'function') {
            node.style.width = ''
            node.style.alignSelf = ''
            return
          }
          const width = Math.round(card.getBoundingClientRect().width)
          if (!(width > 0)) return
          node.style.width = `${width}px`
          node.style.alignSelf = 'center'

          if (!sizeObserver && typeof ResizeObserver === 'function') {
            sizeObserver = new ResizeObserver(() => schedule())
            sizeObserver.observe(card)
          }
        }

        const attach = () => {
          frame = 0
          if (stopped) return

          const mount = findHeroMount()
          if (!mount) return
          if (!node) {
            node = document.createElement('div')
            node.setAttribute(HOST_ATTR, '')
          }

          if (mount.body) {
            if (node.parentElement !== mount.body) mount.body.appendChild(node)
          } else if (node.parentElement !== mount.stack || node.previousElementSibling !== mount.headline) {
            // 没有 _body 的版本：插在标题后面（会被 React 看到，但只是多一个兄弟节点，
            // 不参与它的子节点对账；真出问题时还有 gaveUp 的回退）。
            if (typeof mount.headline.insertAdjacentElement === 'function') {
              mount.headline.insertAdjacentElement('afterend', node)
            }
          }

          if (node.parentElement !== null) {
            syncWidth()
            setHost((current) => (current === node ? current : node))
          }
        }

        const schedule = () => {
          if (frame !== 0 || stopped) return
          frame = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(attach)
            : setTimeout(attach, 16)
        }

        attach()
        const hasWindow = typeof window !== 'undefined' && window && typeof window.addEventListener === 'function'
        if (hasWindow) window.addEventListener('resize', schedule)

        try {
          if (typeof MutationObserver === 'function') {
            observer = new MutationObserver(schedule)
            observer.observe(document.body, { childList: true, subtree: true })
          }
        } catch {
          observer = null
        }

        const timer = setTimeout(() => {
          if (!stopped) setGaveUp(true)
        }, PORTAL_TIMEOUT_MS)

        return () => {
          stopped = true
          clearTimeout(timer)
          if (hasWindow) window.removeEventListener('resize', schedule)
          if (sizeObserver) sizeObserver.disconnect()
          if (observer) observer.disconnect()
          if (frame !== 0) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
            else clearTimeout(frame)
          }
          if (node && node.parentElement) node.parentElement.removeChild(node)
          // 不在 cleanup 里 setHost(null)：此时组件正在卸载，再 setState 只会触发
          // React 的「对已卸载组件更新」警告。
        }
      }, [])

      return { host, gaveUp }
    }

    // -------------------------------------------------------------------------
    // 组件
    // -------------------------------------------------------------------------

    // 月份标签：取每个月第一次出现的那一列。
    //
    // 只按 ISO 字符串的前 7 位分组，不做日期运算；月份名交给 Intl，语言取宿主的
    // <html lang>（宿主切换界面语言时会更新它）。
    function uiLocale() {
      if (typeof document !== 'undefined' && document && document.documentElement) {
        const lang = document.documentElement.lang
        if (typeof lang === 'string' && lang !== '') return lang
      }
      return 'en'
    }

    function monthMarks(days) {
      let formatter = null
      try {
        formatter = new Intl.DateTimeFormat(uiLocale(), { month: 'short' })
      } catch {
        formatter = null
      }

      const marks = []
      let lastMonth = ''
      let lastColumn = 0
      for (let i = 0; i < days.length; i++) {
        const date = String(days[i].date || '')
        const month = date.slice(0, 7)
        if (month === '' || month === lastMonth) continue
        lastMonth = month

        // 第一个月不完整（网格从月中开始）时不标：它的「1 号」不在网格里，
        // 标了会和第二个月的标签挤在同一列（10px 字宽 ≈ 两列）。
        if (i === 0 && !date.endsWith('-01')) continue

        const column = Math.floor(i / 7) + 1
        // 至少隔一列再标，避免 10px 的「11月」「12月」互相压住。
        if (column <= lastColumn + 1) continue
        lastColumn = column

        let label = month.slice(5)
        if (formatter) {
          const [year, index] = month.split('-').map(Number)
          try {
            label = formatter.format(new Date(year, index - 1, 1))
          } catch {
            label = month.slice(5)
          }
        }
        marks.push({ key: month, column, label })
      }
      return marks
    }

    // 网格列数。53 列 × 7 行 = 一年。
    function gridStyle(weeks) {
      return { gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }
    }

    // 单个格子。hover 用卡片浮层，不用原生 title ——
    // 原生 title 有延迟、样式跟系统走，和卡片完全不是一个质感。
    function cellOf(day, today, metric, t, onEnter) {
      const future = typeof today === 'string' && day.date > today
      const level = metric === METRIC_TOKENS ? day.tokenLevel : day.level
      const value = metric === METRIC_TOKENS ? day.tokens : day.count
      const label = future
        ? undefined
        : fmt(t(metric === METRIC_TOKENS ? 'cell.tokens' : 'cell.sessions'), {
            date: day.date,
            count: day.count,
            tokens: formatCount(day.tokens, uiLocale(), { notation: 'compact', maximumFractionDigits: 1 })
          })
      return e('span', {
        key: day.date,
        role: 'img',
        className: 'pulse-cell',
        'data-level': String(level),
        'data-future': future ? '1' : undefined,
        'data-empty': future ? undefined : (value > 0 ? undefined : '1'),
        'aria-label': label,
        onMouseEnter: future ? undefined : (event) => onEnter(event, day)
      })
    }

    function legendOf(t, metric) {
      const cells = [0, 1, 2, 3, 4].map((level) =>
        e('span', { key: `lvl-${level}`, className: 'pulse-cell', 'data-level': String(level) })
      )
      return e('div', { className: 'pulse-legend' },
        e('span', null, t('legend.less')),
        cells,
        e('span', null, t('legend.more'))
      )
    }

    // 指标切换（会话 / Token）。
    //
    // 这是「单卡双指标」的入口：同一张网格换色标与刻度，位置完全不动，
    // 用户的视线不需要重新定位。
    function metricSwitchOf(t, active, onChange) {
      const options = [
        { key: METRIC_SESSIONS, label: t('metric.sessions') },
        { key: METRIC_TOKENS, label: t('metric.tokens') }
      ]
      return e('div', { className: 'pulse-switch', role: 'tablist' },
        options.map((option) =>
          e('button', {
            key: option.key,
            type: 'button',
            role: 'tab',
            'data-on': option.key === active ? '1' : '0',
            'aria-selected': option.key === active ? 'true' : 'false',
            className: 'pulse-switch-btn',
            onClick: () => {
              if (option.key !== active) onChange(option.key)
            }
          }, option.label)))
    }

    // 开关：照抄宿主 Switch 组件的 DOM 与语义。
    //
    // 宿主实现（dsh-web-frontend，反混淆后）：
    //   <button type="button" role="switch" aria-checked={checked}
    //           aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}>
    //     <span class="thumb"/>
    //   </button>
    //
    // 为什么不能自己画 input[type=checkbox]：形状能仿，但宿主的 Switch 是
    // button + aria-checked，样式挂在 [aria-checked=true] 上；用 input 就得靠
    // :checked，两套状态语义不同，细节（padding 2px、无描边、thumb 用
    // label-primary-foreground / switch-thumb）很容易对不上 —— 我前面几版
    // 就是在这里反复改错。直接复刻结构，宿主怎么变都对得上。
    function switchOf(label, checked, onChange) {
      const on = checked === true
      return e('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': on ? 'true' : 'false',
        'aria-label': label,
        className: 'pulse-switch-control',
        // 传目标值（取反），与宿主 Switch 的 onChange(!checked) 一致。
        // 回调签名是 (next: boolean)，不是事件 —— 见 onToggle 处的说明。
        onClick: () => onChange(!on)
      }, e('span', { className: 'pulse-switch-thumb' }))
    }

    // 会话欢迎页的活动概览。
    //
    // 与热力图一样用 portal 挂进 HeroShell 标题下方的容器：两个组件各自创建
    // 自己的 host 节点，按注册顺序叠放（概览 order 15 < 热力图 20，挂载也更早，
    // 所以概览在上、热力图在下）。分两张卡还是合一张卡，取决于宿主 _body 的
    // 层叠 —— 这里保持「一个组件一个 host」的最简模型，间距由 CSS 的相邻
    // 兄弟选择器补出，任何一张卡单独开关都不会留下空洞。
    //
    // 指标栅格 2×4，与参考实现同序：会话数 / 消息数 / 总 Token / 活跃天数 /
    // 当前连续 / 最长连续 / 活跃时段 / 常用模型；右上角是时间范围切换。
    // DSH 特有的是页脚：24 小时消息火花线 + 总量的「上下文当量」换算 ——
    // token 数字没有直觉，换算成消息数之后「4.1M 是多大」第一次有了参照。
    function PulseOverview(props) {
      ensureStyles()
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const { host, gaveUp } = useHeroPortal()
      const [state, setState] = React.useState({ status: 'loading', payload: null })
      const [range, setRange] = React.useState(OVERVIEW_RANGE_DEFAULT)

      React.useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const res = await fetch(`/api/pulse/overview?range=${range}`)
            const data = await res.json()
            if (!alive) return
            if (!data || data.ok !== true) throw new Error('bad payload')
            if (data.enabled === false) {
              setState({ status: 'disabled', payload: null })
              return
            }
            setState({ status: 'ready', payload: data })
          } catch {
            if (alive) setState({ status: 'error', payload: null })
          }
        }
        void load()
        return () => { alive = false }
      }, [range])

      // token 索引在后台推进时每 3 秒追一次，齐了就停（与热力图同策略）。
      React.useEffect(() => {
        if (state.status !== 'ready') return undefined
        const index = state.payload && state.payload.index
        const pending = !index || index.partial === true || index.running === true
        if (!pending) return undefined

        let alive = true
        const timer = setInterval(async () => {
          try {
            const res = await fetch(`/api/pulse/overview?range=${range}`)
            const data = await res.json()
            if (!alive || !data || data.ok !== true || data.enabled === false) return
            setState({ status: 'ready', payload: data })
          } catch {
            // 轮询失败静默重试：下一拍还会再来。
          }
        }, 3000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [state.status, state.payload, range])

      const payload = state.payload
      const locale = uiLocale()
      const hasData = state.status === 'ready' &&
        ((payload.sessions || 0) > 0 || (payload.messages || 0) > 0 || (payload.tokens || 0) > 0)

      // 指标栅格。activeDays / streak 的单位走同一格（值 + 小单位并排），
      // 峰值时段与模型是文本值，直接作为 value。
      //
      // text 选项：变长文本（模型名）要降字号并给 title —— 实测 provider/model
      // 最长 29 字符，17px 在 1/4 宽的格子里只能显示十来个，宁可截断也要让前缀可读。
      const cell = (label, value, options = {}) => e('div', { className: 'pulse-ov-cell', key: label },
        e('span', { className: 'pulse-ov-label' }, label),
        value === null || value === undefined
          ? e('span', { className: 'pulse-ov-value' }, '—')
          : (typeof value === 'string'
            ? e('span', {
                className: 'pulse-ov-value',
                'data-accent': options.accent ? '1' : undefined,
                'data-compact': options.text ? '1' : undefined,
                title: options.title || (options.text ? value : undefined)
              }, value)
            : e('span', { className: 'pulse-ov-value', 'data-accent': options.accent ? '1' : undefined },
              String(value),
              options.unit ? e('span', { className: 'pulse-ov-unit' }, options.unit) : null)),
        options.sub ? e('span', { className: 'pulse-ov-sub' }, options.sub) : null)

      // 常用模型的格子文本。
      //
      // 格宽只有卡片的 1/4（实测 900px 卡 ≈ 213px），而 'provider/model' 全名最长
      // 29 字符 —— 即使降到 13px 也放不下。所以格子里只显示 **模型段**（provider
      // 前缀对「我最常用哪个模型」是次要信息），完整名字放 title，hover 可见。
      // 模型段本身也可能很长（'deepseek-v4.1-flash'），所以 CSS 仍保留省略号兜底。
      const shortModel = (label) => {
        if (typeof label !== 'string' || label === '') return null
        const slash = label.lastIndexOf('/')
        return slash >= 0 && slash < label.length - 1 ? label.slice(slash + 1) : label
      }

      // 时间范围文案：1 是「今天」，0 是「全部」哨兵，其余是「N 天」。
      const fmtRange = (days) =>
        days === 0 ? t('overview.range.all')
          : days === 1 ? t('overview.range.today')
            : fmt(t('overview.range.days'), { days })

      const rangeSwitch = e('div', { className: 'pulse-switch', role: 'tablist' },
        OVERVIEW_RANGES.map((days) =>
          e('button', {
            key: days,
            type: 'button',
            role: 'tab',
            'data-on': days === range ? '1' : '0',
            'aria-selected': days === range ? 'true' : 'false',
            className: 'pulse-switch-btn',
            onClick: () => {
              if (days !== range) setRange(days)
            }
          }, fmtRange(days))))

      // 24 小时火花线。消息直方图（payload.hours）由服务端按日聚合好带下来；
      // 全零时画一条基线占位，不显示「没有数据」的字样 —— 那是给整个卡片的空态用的。
      const hours = state.status === 'ready' && Array.isArray(payload.hours) ? payload.hours : []
      const hourMax = hours.reduce((m, v) => (v > m ? v : m), 0)
      const peakHour = payload && payload.peakHour ? payload.peakHour : null
      const spark = e('div', { className: 'pulse-ov-spark-wrap' },
        e('div', { className: 'pulse-ov-spark', role: 'img', 'aria-label': t('overview.spark.caption') },
          hours.map((v, h) => e('span', {
            key: h,
            className: 'pulse-ov-spark-bar',
            'data-peak': peakHour === `${String(h).padStart(2, '0')}:00` ? '1' : undefined,
            style: v > 0 && hourMax > 0
              ? { height: `${Math.max(12, Math.round((v / hourMax) * 100))}%` }
              : undefined
          }))),
        e('div', { className: 'pulse-ov-spark-meta' },
          e('span', null, '00:00'),
          e('span', null, peakHour || ''),
          e('span', null, '23:00')))

      const head = e('div', { className: 'pulse-head' },
        e('div', { className: 'pulse-head-main' },
          e('span', { className: 'pulse-title' }, t('overview.title')),
          rangeSwitch),
        e('div', { className: 'pulse-head-right' },
          // 头部右侧只放「索引仍在补」这一种状态：范围已经由左侧切换器表达，
          // 再写一遍「183 天」是同一事实的第二个出口。
          state.status === 'ready' && payload.index && payload.index.partial
            ? e('span', { className: 'pulse-total' }, t('chart.partial'))
            : null))

      let body
      if (state.status === 'loading') {
        body = e('div', { className: 'pulse-note' }, t('overview.loading'))
      } else if (state.status === 'error') {
        body = e('div', { className: 'pulse-error' }, t('overview.error'))
      } else if (!hasData) {
        body = e('div', { className: 'pulse-note' }, t('overview.empty'))
      } else {
        const model = payload.topModels && payload.topModels[0]
        // 说明行与副标题都以**组件当前的 range** 为准，而不是 payload.range：
        // 切换范围后 payload 要等一次网络往返，用 payload.range 会让说明行在那一瞬
        // 仍写着上一档（"全部 139 次会话" 配着选中的「30 天」，自相矛盾）。
        // 数字本身来自 payload，切换期间短暂显示旧数字是可接受的（下一条请求马上到）。
        //
        // 「活跃天数」的副标题交代分母：全部档写实际跨度（「共 108 天」），
        // 今天档写「1 天」，其余写「N 天」。
        const activeDaysSub = range === 0
          ? (payload.spanDays > 0 ? fmt(t('overview.span'), { days: payload.spanDays }) : null)
          : fmtRange(range)
        body = [
          // 说明行：一句话交代「这张表统计的是哪个窗口的多少次会话」。
          // 今天档说「今天 N 次会话」，比「最近 1 天 · N 次会话」自然。
          e('div', { className: 'pulse-ov-caption', key: 'caption' },
            range === 0
              ? fmt(t('overview.caption.all'), { sessions: payload.sessions })
              : range === 1
                ? fmt(t('overview.caption.today'), { sessions: payload.sessions })
                : fmt(t('overview.caption'), { days: range, sessions: payload.sessions })),
          e('div', { className: 'pulse-ov-grid', key: 'grid' },
            cell(t('overview.stat.sessions'), payload.sessions || 0),
            cell(t('overview.stat.messages'), payload.messages || 0),
            cell(t('overview.stat.tokens'), formatCount(payload.tokens || 0, locale, { notation: 'compact', maximumFractionDigits: 1 })),
            cell(t('overview.stat.activeDays'), payload.activeDays || 0, { sub: activeDaysSub }),
            cell(t('overview.stat.currentStreak'), payload.currentStreak || 0, { unit: t('overview.streak.day'), accent: (payload.currentStreak || 0) > 0 }),
            cell(t('overview.stat.longestStreak'), payload.longestStreak || 0, { unit: t('overview.streak.day') }),
            cell(t('overview.stat.peakHour'), payload.peakHour || null),
            cell(t('overview.stat.topModel'), model ? shortModel(model.model) : null, {
              text: true,
              title: model ? model.model : null,
              sub: model ? formatCount(model.tokens, locale, { notation: 'compact', maximumFractionDigits: 1 }) : null
            })),
          spark
        ]
      }

      // 页脚：把 token 换算成「多少部书」—— token 数字没有直觉，书有。
      //
      // 用「新内容」口径（payload.books 由服务端按 freshTokens 算好），而不是
      // 卡上「总 Token」那个数：后者 96% 可能是 cacheRead（同一段上下文被反复读），
      // 拿它比作「读了多少书」会严重虚高。两种口径的差异放进 title，
      // hover 就能看到完整解释 —— 主文案只留一句好读的。
      const books = payload && payload.books
      // 三档措辞：under（不到一本）/ beyond（超过「部」能表达的量级）/ 常规。
      // beyond 不是错误，是人类出版物的上限 —— 1000 亿 token ≈ 83 部《四库全书》，
      // 与其报一个失去量感的数字，不如换成「相当于一座图书馆的藏书」。
      const bookKey = books && books.under
        ? 'overview.books.under'
        : books && books.beyond ? 'overview.books.beyond' : 'overview.books'
      const footnote = state.status === 'ready' && books
        ? e('div', {
            className: 'pulse-ov-footnote',
            title: fmt(t('overview.books.title'), {
              fresh: formatCount(payload.freshTokens || 0, locale, { notation: 'compact', maximumFractionDigits: 2 }),
              total: formatCount(payload.tokens || 0, locale, { notation: 'compact', maximumFractionDigits: 2 })
            })
          }, fmt(t(bookKey), { count: books.count, name: books.name }))
        : null

      const content = e('div', { className: 'pulse-hero' },
        e('div', { className: 'pulse-panel' }, head, body, footnote))

      if (createPortal && host) return createPortal(content, host)
      if (createPortal && !host && !gaveUp) return null
      return content
    }

    // 会话欢迎页的热力图。
    //
    // 视觉参照宿主的 InputBar 卡片：与输入框同宽的圆角卡片、53 周 × 7 行、
    // 3px 间距、2px 圆角、月份标签贴在网格下方、hover 放大 + 浮层。
    function PulseHeatmap(props) {
      ensureStyles()
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const controller = props.controller
      const { host, gaveUp } = useHeroPortal()
      const [state, setState] = React.useState({ status: 'loading', payload: null })
      const [tip, setTip] = React.useState(null)

      // 默认指标来自配置；用户在本卡内切换只改本地状态（不落盘），
      // 因为「这次我想看 token」和「以后都默认 token」是两件事。
      const configMetric = controller && controller.store
        ? controller.store.getSnapshot().metric
        : METRIC_SESSIONS
      const [metric, setMetric] = React.useState(configMetric === METRIC_TOKENS ? METRIC_TOKENS : METRIC_SESSIONS)

      React.useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const res = await fetch(`/api/pulse/activity?weeks=${WEEKS}&metric=${metric}`)
            const data = await res.json()
            if (!alive) return
            if (!data || data.ok !== true) throw new Error('bad payload')
            setState({ status: 'ready', payload: data })
          } catch {
            if (alive) setState({ status: 'error', payload: null })
          }
        }
        void load()
        // 卸载即取消：开关被关掉时槽位会被注销，这次请求的结果已经没有接收者了。
        return () => { alive = false }
      }, [metric])

      // token 索引在后台推进：数据还没齐时每 3 秒追一次，齐了就停。
      // 轮询只发生在「用户正看着 token 视图且索引未就绪」这一种情况下。
      React.useEffect(() => {
        if (metric !== METRIC_TOKENS) return undefined
        const payload = state.payload
        const index = payload && payload.index
        const pending = !index || index.partial === true || index.running === true
        if (!pending) return undefined

        let alive = true
        const timer = setInterval(async () => {
          try {
            const res = await fetch(`/api/pulse/activity?weeks=${WEEKS}&metric=${METRIC_TOKENS}`)
            const data = await res.json()
            if (!alive || !data || data.ok !== true) return
            setState({ status: 'ready', payload: data })
          } catch {
            // 轮询失败静默重试：下一拍还会再来。
          }
        }, 3000)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [metric, state.payload])

      const payload = state.payload
      const ready = state.status === 'ready'
      const isTokens = metric === METRIC_TOKENS
      const total = payload && typeof payload.total === 'number' ? payload.total : 0
      const tokenTotal = payload && typeof payload.tokenTotal === 'number' ? payload.tokenTotal : 0
      const index = payload && payload.index ? payload.index : null

      const showTip = (event, day) => {
        const target = event && event.currentTarget
        if (!target || typeof target.getBoundingClientRect !== 'function') return

        // 参照物是 host（data-dsh-pulse-hero），它的左上角与 .pulse-hero 重合。
        // 浮层用 absolute 定位在卡片内部，不 portal 到 body —— 固定在 body 上的
        // 浮层会被某些布局当成可滚动区域，hover 时冒出滚动条。
        const anchor = typeof target.closest === 'function'
          ? target.closest('[data-dsh-pulse-hero]')
          : null
        if (!anchor || typeof anchor.getBoundingClientRect !== 'function') return

        const rect = target.getBoundingClientRect()
        const base = anchor.getBoundingClientRect()
        if (!(base.width > 0)) return

        const half = Math.min(140, base.width / 2)
        const x = Math.min(Math.max(rect.left - base.left + rect.width / 2, half), base.width - half)
        const y = rect.top - base.top
        const bottom = rect.bottom - base.top
        setTip({
          date: day.date,
          count: day.count,
          tokens: day.tokens,
          x,
          top: y,
          bottom,
          // 靠近卡片顶部时翻到格子下面，别盖住表头（表头 20px + 间隙 10px + 浮层高度）。
          below: y < 78
        })
      }
      const hideTip = () => setTip(null)

      // 头部：标题 + 指标切换 | 总数 + 图例。
      // 指标切换紧跟在标题后面（而不是靠右），是因为它改变的是「这张图在说什么」，
      // 属于标题的一部分；靠右会和「总数 / 图例」混在一起，读起来像三个同级控件。
      const head = e('div', { className: 'pulse-head' },
        e('div', { className: 'pulse-head-main' },
          e('span', { className: 'pulse-title' }, t('chart.title')),
          metricSwitchOf(t, metric, setMetric)),
        e('div', { className: 'pulse-head-right' },
          ready
            ? e('span', { className: 'pulse-total' },
                isTokens
                  ? formatCount(tokenTotal, uiLocale(), { notation: 'compact', maximumFractionDigits: 2 })
                  : fmt(t('chart.total.sessions'), { count: total }))
            : e('span', { className: 'pulse-total' }, t('chart.loading')),
          ready && ((isTokens ? tokenTotal : total) > 0) ? legendOf(t, metric) : null))

      let body
      if (state.status === 'loading') {
        // 骨架网格：保持卡片的形状，避免「加载中」一行字把卡片压扁。
        body = e('div', { className: 'pulse-grid pulse-skeleton', style: gridStyle(WEEKS) },
          Array.from({ length: WEEKS * 7 }, (_, index) =>
            e('span', { key: index, className: 'pulse-cell', 'data-level': '0' })))
      } else if (state.status === 'error') {
        body = e('div', { className: 'pulse-error' }, t('chart.error'))
      } else if ((isTokens ? tokenTotal : total) === 0) {
        // 没有任何数据：显示一句空态，而不是一张全灰的空网格 —— 后者看起来像加载失败。
        // token 视图在索引还没跑完时不能报「没有记录」，那是在说谎；这时显示进度。
        const indexing = isTokens && index && index.partial === true
        body = indexing
          ? e('div', { className: 'pulse-note' }, t('chart.indexing').split('{done}').join(String(index.scanned || 0)).split('{total}').join(String(index.total || 0)))
          : e('div', { className: 'pulse-note' }, t(isTokens ? 'chart.empty.tokens' : 'chart.empty.sessions'))
      } else {
        const weeks = Math.max(1, Math.floor(payload.days.length / 7))
        body = [
          e('div', { className: 'pulse-grid', style: gridStyle(weeks) },
            payload.days.map((day) => cellOf(day, payload.today, metric, t, showTip))),
          e('div', { className: 'pulse-months', style: gridStyle(weeks) },
            monthMarks(payload.days).map((mark, index2, list) =>
              e('span', {
                key: mark.key,
                style: {
                  gridColumnStart: mark.column,
                  justifySelf: index2 === list.length - 1 ? 'end' : undefined
                }
              }, mark.label)))
        ]
      }

      // token 视图的数据可能还在补：给一行极轻的进度，而不是让用户以为数字就是全部。
      const progressNode = (() => {
        if (!isTokens || !ready || !index) return null
        const pending = index.partial === true || index.running === true
        if (!pending) return null
        const done = index.scanned || 0
        const totalFiles = index.total || 0
        const pct = totalFiles > 0 ? Math.min(100, Math.round((done / totalFiles) * 100)) : 0
        return e('div', { className: 'pulse-progress' },
          e('span', { className: 'pulse-progress-bar' },
            e('span', { className: 'pulse-progress-fill', style: { width: `${pct}%` } })),
          e('span', null, totalFiles > 0
            ? fmt(t('chart.indexing'), { done, total: totalFiles })
            : t('chart.partial')))
      })()

      const tipNode = tip
        ? e('div', {
            className: 'pulse-tip',
            'data-below': tip.below ? '1' : '0',
            style: { left: `${tip.x}px`, top: `${tip.below ? tip.bottom : tip.top}px` }
          },
            e('div', null,
              e('div', { className: 'pulse-tip-title' }, tip.date),
              e('div', { className: 'pulse-tip-sub' },
                isTokens
                  ? fmt(t('cell.tokens'), { tokens: formatCount(tip.tokens, uiLocale(), { notation: 'compact', maximumFractionDigits: 2 }) })
                  : fmt(t('cell.sessions'), { count: tip.count }))),
            e('div', { className: 'pulse-tip-value' },
              isTokens
                ? formatCount(tip.tokens, uiLocale(), { notation: 'compact', maximumFractionDigits: 2 })
                : String(tip.count)))
        : null

      const content = e('div', { className: 'pulse-hero' },
        e('div', { className: 'pulse-panel', onMouseLeave: hideTip }, head, body, progressNode),
        tipNode)

      // 先等挂载点：这一瞬间返回 null，槽位包装器是空的（宿主对它用了 :empty{display:none}），
      // 不会在右对齐那一行闪一下再跳走。
      if (createPortal && host) return createPortal(content, host)
      if (createPortal && !host && !gaveUp) return null
      return content
    }

    // 设置页导航图标（DSH 0.3.0+ 的 `settings.section.icon` 槽位）。
    // 与旧版 DOM 替换兜底共用同一组路径；新宿主里图标由 React 原生渲染，
    // 不再改写 React 管理的 svg 内容。
    function PulseNavIcon(props) {
      const size = props && Number(props.size) > 0 ? Number(props.size) : 16
      const path = (d) => e('path', {
        d,
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        fill: 'none'
      })
      return e('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true'
      },
        path('M2 13.5h12'),
        path('M4 13.5V7.5'),
        path('M8 13.5V2.5'),
        path('M12 13.5V5')
      )
    }

    // 设置页：开关 + 默认指标。
    function PulseSettings(props) {
      // 渲染前确保样式在 DOM 里：apply 时机早于 React 挂载，那时 head 可能还没好。
      // 这里是设置页，正是开关样式唯一被用到的地方，兜在这一层最准。
      ensureStyles()
      const t = typeof props.t === 'function' ? props.t : FALLBACK_T
      const controller = props.controller
      const [snap, setSnap] = React.useState(() => controller.store.getSnapshot())
      const [saving, setSaving] = React.useState(false)
      // 请求在途时先用用户点的值渲染：开关是受控组件，只等 store 更新会让点击看起来没反应。
      // 保存失败时 saving 归位，checked 自动回落到 store 里的旧值 —— 开关弹回去本身就是提示。
      const [pending, setPending] = React.useState(null)
      const [pendingOverview, setPendingOverview] = React.useState(null)
      const [saveError, setSaveError] = React.useState(null)

      React.useEffect(() => controller.store.subscribe(setSnap), [])

      // 设置面板一挂载就重画导航图标。
      //
      // 这是最可靠的时机：`apply()` 里那次 paintNavIcon 跑在插件启动时，
      // 那时设置面板还没打开、导航按钮根本不存在，什么都画不到。
      // MutationObserver 理论上能兜住，但它观察的是 document.body 的
      // childList —— 导航栏若是 React 在已有节点上做属性/文本更新而非
      // 增删节点，观察器不会触发。所以在这里再补一次主动重画。
      React.useEffect(() => {
        if (typeof props.repaintNavIcon === 'function') props.repaintNavIcon()
      }, [])

      const commit = async (patch) => {
        setSaving(true)
        setSaveError(null)
        try {
          await patch()
        } catch (err) {
          setSaveError(String((err && err.message) || err))
        } finally {
          setSaving(false)
          setPending(null)
          setPendingOverview(null)
        }
      }
      // 开关回调收的是**目标值**，不是事件。
      //
      // 之前签名是 (event) => event.target.checked，那是给 input[type=checkbox]
      // 写的。换成宿主那种 button[role=switch] 之后，button 的点击事件没有
      // target.checked，于是 next 恒为 false —— 表现为「点了没反应」（实际是
      // 每次都写入 false，开着也变关，关着还是关）。
      const onToggle = (next) => {
        const value = next === true
        setPending(value)
        void commit(() => controller.setEnabled(value))
      }

      const onOverviewToggle = (next) => {
        const value = next === true
        setPendingOverview(value)
        void commit(() => controller.setOverviewEnabled(value))
      }

      const onMetric = (value) => {
        setPending(value)
        void commit(() => controller.setMetric(value))
      }

      const checked = saving && typeof pending === 'boolean' ? pending : snap.heatmapEnabled !== false
      const overviewChecked = saving && typeof pendingOverview === 'boolean'
        ? pendingOverview
        : snap.overviewEnabled !== false
      const activeMetric = saving && (pending === METRIC_TOKENS || pending === METRIC_SESSIONS)
        ? pending
        : (snap.metric === METRIC_TOKENS ? METRIC_TOKENS : METRIC_SESSIONS)

      // 保存期间**不禁用控件**。
      //
      // 之前给两个开关和分段控件都挂 `disabled: saving`，结果每次点一下，三个控件
      // 同时变到 opacity .4 再恢复 —— 视觉上就是闪一下。而 pending 已经提供了
      // 乐观显示（点了立刻按新值画），禁用在观感上是纯损失。
      //
      // 连点也不会错乱：每次 commit 都带自己的 patch，服务端按到达顺序落盘，
      // 最后一次写入即最终状态；pending 在 finally 里清空，读到的是服务端返回值。
      return e('div', { className: 'pulse-section' },
        e('div', { className: 'pulse-section-head' },
          e('span', { className: 'pulse-section-title' }, t('section.title')),
          e('span', { className: 'pulse-version' }, `v${VERSION}`)),
        e('div', { className: 'pulse-card' },
          e('div', { className: 'pulse-switch-row' },
            e('div', { className: 'pulse-switch-text' },
              e('div', { className: 'pulse-switch-label' }, t('switch.label')),
              e('div', { className: 'pulse-switch-hint' }, t('switch.hint'))),
            switchOf(t('switch.label'), checked, onToggle)),
          e('div', { className: 'pulse-switch-row' },
            e('div', { className: 'pulse-switch-text' },
              e('div', { className: 'pulse-switch-label' }, t('overview.switch.label')),
              e('div', { className: 'pulse-switch-hint' }, t('overview.switch.hint'))),
            switchOf(t('overview.switch.label'), overviewChecked, onOverviewToggle)),
          e('div', { className: 'pulse-metric-row' },
            e('div', { className: 'pulse-switch-text' },
              e('div', { className: 'pulse-switch-label' }, t('metric.label')),
              e('div', { className: 'pulse-metric-hint' }, t('metric.hint'))),
            metricSwitchOf(t, activeMetric, onMetric)),
          saveError ? e('div', { className: 'pulse-error' }, saveError) : null)
      )
    }

    // -------------------------------------------------------------------------
    // 装配
    // -------------------------------------------------------------------------

    const inject = ['slots', 'locale']

    function apply(ctx) {
      injectStyles()

      // 词典：一门语言一次 register。
      // 宿主对同一 (ns, locale) 第二次 register 会抛错，且是「先校验后写入」；
      // 拆开之后一门语言撞车只丢那一门，其余照常。注册失败只该让文案回退，
      // 不该让整个客户端 apply 抛错。
      const registerDicts = (dicts) => {
        try {
          return ctx.locale.register(NS, dicts)
        } catch (error) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[dsh-pulse] locale.register 失败（界面文案回退为 key）:', error)
          }
          return () => {}
        }
      }
      for (const [locale, dict] of Object.entries(DICTS)) {
        ctx.effect(
          () => registerDicts({ [locale]: dict }),
          `dsh-pulse: dictionaries (${locale})`
        )
      }

      const controller = createController()
      // 拉一次配置；槽位在快照 ready 之后才注册（见下面的 sync）。
      // 读不到配置时 refresh 会保持 heatmapEnabled 的默认值 true 并把 ready 置位 ——
      // 网络抖动不该让用户的热力图消失。
      void controller.refresh()

      const navT = ctx.locale.bind(NS)

      // —— 设置面板左侧导航项的图标 ——
      //
      // DSH 0.3.0 起宿主新增 `settings.section.icon` 槽位，id 与 section 对齐即可
      // 原生渲染图标。0.2.x 没有这个槽位（`settings.section` 选项只有 id / order /
      // label），导航图标由 SettingsRoot 的 `navIcon(id)` 硬编码，未知 id 一律回退
      // 到设置齿轮，只能做 DOM 替换兜底。两条路径共用同一组柱状图路径：
      //   - 新版走槽位注册（React 渲染）；
      //   - 旧版 / 槽位不存在时走 DOM 替换（只改 svg 内容，不换节点）。
      //
      // DOM 替换的三个约束（照 dsh-plugin-icon 技能的结论）：
      //   1. 只改 <svg> 的内容与 viewBox，不换节点 —— 换节点会丢掉宿主的
      //      className（flex:none）、width/height（16）与 aria-hidden；
      //      svg 一旦失去宽高会退回 300×150，把导航栏撑坏。
      //   2. 宿主 svg 上有 fill="none" 与 stroke-width="1.3"，会向下继承，
      //      所以每条 path 都写全 fill / stroke / stroke-width。
      //   3. 颜色用 currentColor，与兄弟栏目一致 —— 自动跟随主题与选中态。
      //
      // 按钮上没有 section id 属性，只能按 label 文本认；中英日等语言都要认，
      // 所以用词典现取，而不是写死字符串。
      const NAV_ICON_HTML =
        '<path d="M2 13.5h12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/>'
        + '<path d="M4 13.5V7.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/>'
        + '<path d="M8 13.5V2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/>'
        + '<path d="M12 13.5V5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/>'

      // 我们自己插过的 svg 打标记，避免重复替换与误伤。
      const NAV_DONE = 'data-pulse-nav-icon'

      let nativeIconReady = false
      let stopDomIconFallback = null

      const paintNavIcon = () => {
        // 新宿主已用原生槽位渲染图标：不要再改 React 管理的 svg。
        if (nativeIconReady) return
        // 复用 hasDom()：它已经覆盖了「document 存在且是可操作的 DOM」。
        // 离线渲染测试的 document 桩没有 querySelectorAll，缺它就当
        // 「没有导航栏可画」直接返回 —— 那不是真实宿主环境。
        if (!hasDom() || typeof document.querySelectorAll !== 'function') return
        const label = navT('nav.label')
        if (!label) return
        const want = label.trim()
        // 宿主导航按钮的结构是 <button><svg/><span>文字</span></button>，
        // 但**不能假设 span 是第一个子元素**，也不能假设只有一个 span。
        // 之前用 `querySelector('span')` 取第一个，遇到别的结构就静默跳过，
        // 表现为「代码跑了但图标没换」。改为遍历按钮内所有 span 找文本匹配，
        // 匹配到就改这个按钮里的 svg。
        const buttons = document.querySelectorAll('button')
        for (const button of buttons) {
          const spans = button.querySelectorAll('span')
          let matched = false
          for (const span of spans) {
            if (span.textContent.trim() === want) {
              matched = true
              break
            }
          }
          if (!matched) continue
          const svg = button.querySelector('svg')
          if (!svg) continue
          if (svg.getAttribute(NAV_DONE) === '1') continue
          // 只动内容和 viewBox，保留宿主给的 width/height/class/aria-hidden。
          svg.setAttribute('viewBox', '0 0 16 16')
          svg.innerHTML = NAV_ICON_HTML
          svg.setAttribute(NAV_DONE, '1')
        }
      }

      // DSH 0.3.0+ 优先注册原生 `settings.section.icon` 槽位。
      // ui-settings-general 可能在当前插件之后才声明该槽位，所以 `slots.inject`
      // 会等到声明出现再回调；回调一旦执行就停掉旧版 DOM 兜底的观察器。
      ctx.slots.inject('settings.section.icon', () => {
        nativeIconReady = true
        if (stopDomIconFallback !== null) {
          stopDomIconFallback()
          stopDomIconFallback = null
        }
        return ctx.slots.register({
          name: 'settings.section.icon',
          id: 'pulse-settings',
          order: 60,
          inject: () => ({})
        }, PulseNavIcon)
      })

      if (!nativeIconReady && hasDom() && typeof MutationObserver === 'function') {
        stopDomIconFallback = ctx.effect(() => {
          paintNavIcon()
          // React 会重建导航按钮（切换分区、重开面板），重建后标记消失，
          // 观察器负责再画一次。节流到下一帧，避免连续变更时反复查询 DOM。
          let queued = false
          const schedule = () => {
            if (queued) return
            queued = true
            const run = () => {
              queued = false
              paintNavIcon()
            }
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
            else setTimeout(run, 16)
          }
          const observer = new MutationObserver(schedule)
          observer.observe(document.body, { childList: true, subtree: true })
          return () => observer.disconnect()
        }, 'dsh-pulse: settings nav icon')
      }

      // —— 会话欢迎页的活动概览 ——
      //
      // 同一个槽位、order 15（排在人设标签 10 之后、热力图 20 之前）。
      // 开关语义与热力图一致：读不到配置时保持默认开启；关掉时真的注销。
      ctx.slots.inject('conversation.hero.options', () => {
        let overviewDispose = null
        let heatmapDispose = null

        const syncOverview = () => {
          const snapshot = controller.store.getSnapshot()
          const on = snapshot.ready === true && snapshot.overviewEnabled !== false
          if (on && overviewDispose === null) {
            overviewDispose = ctx.slots.register({
              name: 'conversation.hero.options',
              id: 'pulse-overview',
              order: 15,
              locale: NS,
              inject: () => ({})
            }, PulseOverview)
          } else if (!on && overviewDispose !== null) {
            if (typeof overviewDispose === 'function') overviewDispose()
            overviewDispose = null
          }
        }

        const syncHeatmap = () => {
          const snapshot = controller.store.getSnapshot()
          // 等配置到位再注册。
          //
          // 不能「先按默认开启注册、读到关闭再注销」：注销发生在一次网络往返之后，
          // 而宿主在这段时间里已经把组件挂上了 —— 组件自己的 useEffect 会先发一次
          // /api/pulse/activity。那正是开关关闭时最该避免的请求。
          // 代价只是开启状态下晚一个请求的时间出现（同一份配置请求）。
          const on = snapshot.ready === true && snapshot.heatmapEnabled !== false
          if (on && heatmapDispose === null) {
            heatmapDispose = ctx.slots.register({
              name: 'conversation.hero.options',
              id: 'pulse-heatmap',
              order: 20,
              locale: NS,
              inject: (sessionId) => ({
                hooks: {
                  pulseController: controller.store
                },
                controller,
                sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
              })
            }, PulseHeatmap)
          } else if (!on && heatmapDispose !== null) {
            // 真的注销，不是让组件 return null：宿主按注册项生成 DOM，
            // 留着注册项等于留着一个会 fetch 的空壳。
            if (typeof heatmapDispose === 'function') heatmapDispose()
            heatmapDispose = null
          }
        }

        syncOverview()
        syncHeatmap()
        const off = controller.store.subscribe(() => {
          syncOverview()
          syncHeatmap()
        })

        return () => {
          off()
          if (overviewDispose !== null && typeof overviewDispose === 'function') overviewDispose()
          overviewDispose = null
          if (heatmapDispose !== null && typeof heatmapDispose === 'function') heatmapDispose()
          heatmapDispose = null
        }
      })

      // —— 设置页 ——
      //
      // 与热力图**相反**：这个槽位永远注册。关掉开关后用户还得能回到这里打开，
      // 连它一起注销就成了一道死门。
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'pulse-settings',
        order: 60,
        label: () => navT('nav.label'),
        locale: NS,
        inject: () => ({
          hooks: {
            pulseController: controller.store
          },
          controller,
          // 设置面板挂载时主动重画导航图标（见 PulseSettings 里的说明）。
          repaintNavIcon: paintNavIcon
        })
      }, PulseSettings))
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  }
})
