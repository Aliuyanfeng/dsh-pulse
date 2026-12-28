# dsh-pulse-overview Release Notes

`dsh-pulse-overview` 为 DeepSeek Harness（DSH）的**会话欢迎页**加两块本地统计：
**活动概览**（会话数 / 消息数 / 总 Token / 活跃天数 / 当前连续 / 最长连续 / 活跃时段 /
常用模型，八项指标一张 2 × 4 栅格，支持全部 / 365 / 30 / 7 天四个时间范围）与
**活跃度热力图**（最近一年每天活跃度，会话数与 Token 用量共用同一张网格）。

> 包名是 `dsh-pulse-overview` 而不是 `dsh-pulse`：npm 上的 `dsh-pulse` 已被他人占用
> （`lightgrey/dsh-pulse`，功能重叠）。**仓库名仍是 `dsh-pulse`** —— 这个不一致是刻意的。

全部数据在本地推导：读取 `<DSH_HOME>/sessions` 下会话文件的 mtime，以及在需要
Token / 消息 / 模型维度时**在本地解压**会话日志、只提取用量与模型标识。不上传任何内容，
不解析、不保存对话正文。

## 功能

**活动概览**

- 八项指标：会话数 / 消息数 / 总 Token / 活跃天数 / 当前连续 / 最长连续 / 活跃时段 / 常用模型
- 时间范围：全部 / 365 / 30 / 7 天，**默认「全部」** —— 总 Token、最长连续、活跃天数天然是
  全时段概念，套上半年窗口会名不副实（最长连续被截断成「窗口内最长」）；放开窗口不增加
  任何成本（mtime 全量扫描、索引本就存了所有日期）。365 那一档与下方热力图的一年网格对齐
- 页脚：24 小时消息直方图（峰值柱实心）+「≈ N 部书」换算
- 说明行交代窗口与样本量；「全部」档的活跃天数副标题显示实际跨度（最早记录到今天）

**「≈ N 部书」换算**

- 换算基准 **1 汉字 ≈ 1.5 token**，可由参考实现反向验证（「4.1M token ≈ 9.1 部
  《三体·地球往事》」，该书约 30 万字 → 30 万 × 1.5 = 45 万 token，4.1M / 45 万 ≈ 9.1）
- 书目 **58 部**，分计算机 / 科学 / 科幻 / 历史 / 小说 / 传记 / 参考七类
- 只用**中文著作**做基准：英文 1 词 ≈ 1.3 token 与中文 1 字 ≈ 1.5 token 不同量纲，
  混在同一张表里会让倍数失去可比性（所以是《中国大百科全书》而不是《大英百科全书》）
- 选书：只考虑倍数 ≥ 1 的作品，取对数距离最接近 **8** 倍的一本；三档措辞
  （常规 `≈ 8.9 部《二十四史》` / `不到 1 部《活着》` / `超过 83 部《四库全书》的体量`）
- **用「新内容」口径**（input + output，不含 cacheRead）：实测重度使用下 cacheRead
  可占 96%（同一段上下文被反复读），拿含重复的总量比作「读了多少书」会虚高 27.8 倍。
  两种口径的差异在 hover 时给出

**活跃度热力图**

- 最近 53 周（一年）每天活跃度，53 × 7 方块网格，周一为每列第一行
- 双指标切换：会话数（按 mtime 计数）/ Token 用量（按日志内 usage 归集），共用同一张网格
  与日期轴，切换时网格位置不动
- hover 显示日期与当前指标数值；未来日期渲染成透明占位
- Token 分档阈值（10M / 50M / 150M / 500M）按重度使用机器标定

**设置页**

- 两个独立开关：显示热力图 / 显示活动概览。关闭后**槽位真的注销**（不是 CSS 隐藏）——
  不发请求、不扫目录、不跑索引
- 「默认指标」选择（会话 / Token）
- 8 种界面语言（zh / en / ru / ja / es / fr / de / pt）

## 已知限制

- 会话数按 mtime 计数：一个会话目录无论多少轮对话，都只算「当天 1 个会话」
- Token 索引首次建立约 30–45 秒（取决于历史会话体积与机器；151 会话 / 277 MB 实测
  46.8 秒，其中 JSON 解析占大头，消息 / 时段 / 模型归集只增加约 2%），期间显示进度；
  之后增量更新几乎无感
- Token 分档阈值是按一台重度使用机器标定的固定值，用量差异极大的机器上四档分布会偏斜 ——
  目前不提供按个人分位数自适应的选项
- 「常用模型」的模型名超过格宽时截断（完整名 hover 可见）；不提供按项目的细分统计，
  也没有独立的报告页
- 「≈ N 部书」的书目字数为通行引用值，随译本 / 版本浮动（表中用 `conf` 标注可信度）。
  超过 200 亿 token 时倍数会超出「部」能表达的量级，改用 beyond 措辞 —— 这不是缺陷，
  是现存最大中文丛书（《四库全书》约 8 亿字 ≈ 12 亿 token）的物理上限
- 不注册侧栏图标，不引入任何图表库

## 兼容性

- 需要 DSH 提供 `webServer` 服务（三条 HTTP 路由）与 `conversation.hero.options` /
  `settings.section` 两个客户端槽位
- 客户端依赖宿主的 React jsx-runtime 与 `--dsw-*` 主题 token；**没有一个字面颜色值**，
  明暗主题自动适配
- 会话日志格式按宿主 `session-persistence-jsonl` 的 zstd 拼接帧容器解析；世代选择
  （`session.v4.jsonl.zstd` 优先）与宿主一致

## 版本历史

### v0.3.14（2026-12-28）

适配 DeepSeek Harness Desktop 0.4.0-rc.1。

**兼容性声明覆盖 0.4.0-rc.1**

`peerDependencies` 两个宿主包范围由 `>=0.2.2-rc.5 <0.4.0-0` 调整为
`>=0.2.2-rc.5 <0.5.0-0`。DSH 的兼容性评估使用
`semver.satisfies(..., { includePrerelease: true })`，上限 `<0.4.0-0` 会把 0.4.0
的预发布版本一并挡住；`<0.5.0-0` 覆盖 `0.4.0-rc.1`，同时不放进 0.5.0 的预发布版本。
用宿主原生 `evaluatePluginCompatibility` 在 0.4.0-rc.1 上实测：旧范围被判为不兼容，
新范围通过；`0.2.2-rc.5` / `0.3.x` / `0.4.x` 通过，`0.5.0-rc.1` 仍被拒绝。

**0.4.0-rc.1 兼容性核查（未发现需要改代码的破坏性变更）**

- host：`webServer.register`（`kind: 'exact'` / `auth: 'required'`）与 `connection`
  服务仍在；0.3.0 起 `requestRejection` 被移除后的准入路径不变
- client：`slots` 服务的 `inject` / `register`、`locale.register` / `bind`，
  以及 `settings.section` / `settings.section.icon` / `conversation.hero.options`
  三个槽位的声明与 `inject` 契约一致；`conversation.hero.options` 仍为
  `scope: 'session'` 的 list 槽位，按位置参数传 `sessionId`
- DOM：`_composerHero` / `_headline` / `_titleGroup` / `_body`、
  `[data-composer-card]` / `[data-composer-seat]`、`button[role=switch]` 与所用
  `--dsw-*` 主题 token 在 0.4.0-rc.1 中仍存在
- 会话日志：0.4.0-rc.1 仍写 `session.v4.jsonl.zstd`（zstd 拼接帧）。用插件自身的
  `foldTokenUsage` 解析升级后新写入的会话日志成功（48 条结算、模型名正常归集）

**回归**

- `scripts/verify-config.mjs`：peer 上限断言改为 `0.5.0-0`
- `npm run verify` 全部通过；本版没有改变运行期逻辑

### v0.3.13（2026-12-15）

适配 DeepSeek Harness 0.3.0-rc.1。本版包含三处修复。

**1. 0.3.0 移除 `connection.requestRejection` 导致路由全部 403**

DSH 0.3.0 把请求准入收口到 WebServer 的路由策略：旧 API
`wsCtx.connection.requestRejection(req)` 已不存在，插件里那句调用会抛
`TypeError`，被安全兜底 catch 成 403 —— 表现是首页两张卡都显示错误、设置页
开关保存失败。

- 三条路由都声明 `auth: 'required'`，由 0.3.0 WebServer 在 dispatch 前通过
  `webserver/authorize`（connection 做来源 + 凭据校验）拦截；未通过不会进 handler。
- 旧版 DSH（`connection.requestRejection` 仍是函数）保留原来的手动校验与
  「校验抛错按拒绝处理」的失败关闭语义，继续兼容 0.2.2-rc.5。
- 新增「0.3.0 宿主（connection 无 requestRejection）」测试场景，真实验证该路径
  不再依赖被移除的方法。

**2. 设置导航图标改用 0.3.0 原生 `settings.section.icon` 槽位**

0.3.0 新增 `settings.section.icon` 槽位（注册 id 与 section id 对齐即可渲染）。
现在优先走原生槽位渲染柱状图（不再改动 React 管理的 svg）；旧版没有该槽位时
保留原有的 DOM 替换兜底。

**3. 兼容性声明覆盖 0.3.0-rc.1**

`peerDependencies` 两个宿主包范围由 `>=0.2.2-rc.5 <0.3.0-0` 调整为
`>=0.2.2-rc.5 <0.4.0-0`。DSH 的兼容性评估使用
`semver.satisfies(..., { includePrerelease: true })`，因此上限到 `<0.4.0-0`
即可覆盖 `0.3.0-rc.1`，同时不放进 0.4.0 的预发布版本。设置页版本号同步为
`0.3.13`。

**回归**

- `scripts/verify-config.mjs`：断言 peer 范围上下限为 `0.2.2-rc.5` / `0.4.0-0`
- `scripts/verify-host.mjs`：新增 0.3.0 无 `requestRejection` 路径，保留旧版
  拒绝与抛错失败关闭测试
- `scripts/verify-client.mjs`：新增 `settings.section.icon` 注册与柱状图渲染断言
- `npm run verify` 全部通过（旧版 DOM 图标兜底测试仍覆盖）

### v0.3.12（2026-12-03）

开关现在与宿主「启用个性化设置」完全一致。本版包含三处修复。

**1. 点击开关没反应**

`onToggle` 的签名是给 `input[type=checkbox]` 写的：

```js
const onToggle = (event) => {
  const next = event.target.checked === true   // button 没有 .checked
}
```

换成 `button[role=switch]` 后 `event.target.checked` 恒为 `undefined`，于是
`next` 永远是 `false` —— 开着点一下变关，关着点一下还是关，看起来就是「没反应」。

改成收**目标值**（与宿主 `onChange(!checked)` 一致）。

**2. 逐属性对齐宿主，补上 `corner-shape`**

之前我的断言只检查「关键几项」，漏掉声明不会报错、只是画得不一样。现在改成
**把宿主每一个声明逐条比对**，还额外禁止「多出宿主没有的声明」。

顺带移除了一条宿主没有的轨道 `transition`。

> 说明：`corner-shape:round` 按 MDN 是**初始值**，补上它本身不改变渲染。
> 圆角真正变对，是因为整体换成了宿主的真实结构（`button` + `span.thumb`），
> 而不是某一条属性。保留 `corner-shape` 的理由是逐属性对齐 —— 宿主有、
> 我们没有就会在将来宿主改版时悄悄落后。

**3. 新增点击行为测试**

静态检查抓不到「点了没反应」这类问题 —— `onClick` 存在、签名看起来也对，
只有真的调用一次才知道值有没有传对。

`scripts/verify-switch-click.mjs` 做真实渲染 + 模拟点击，验证三件事：
状态翻转、落盘值正确、两个开关互不干扰。

**回归**

- `verify-client` 的开关断言改为逐属性核对（含「不许多余声明」）
- 新增 `verify-switch-click`（3 项）

断言 274 → **277 项**，脚本 11 → **12 个**。

判别力对照共 13 个变体全部被抓到，包括：删掉 `corner-shape`、padding 改回
1.5px、加回描边、多出 transition、`flex` 改 `none`、`onToggle` 读事件、
`switchOf` 不传取反值、传字符串而非布尔。

### v0.3.11（2026-12-03）

开关改为复刻宿主真正的 Switch 组件 —— 之前一直在仿一个不存在的东西。

**根因：宿主用的是 `button[role=switch]`，不是 `input[type=checkbox]`**

用户提供了宿主实际渲染的 DOM：

```html
<button type="button" role="switch" aria-checked="true"
        aria-label="启用个性化设置" class="_switch_1ik0f_5">
  <span class="_thumb_1ik0f_33"></span>
</button>
```

我从 `dsh-web-frontend` 的 dist 里挖出了它的组件源码与权威 CSS：

```js
function Switch({ checked, onChange, label, disabled = false, title, className }) {
  return jsx('button', {
    type: 'button', role: 'switch', 'aria-checked': checked,
    'aria-label': label, title, disabled,
    className: cx(styles.switch, className),
    onClick: () => { onChange(!checked) },
    children: jsx('span', { className: styles.thumb })
  })
}
```

```css
.switch { width:36px; height:20px; padding:2px; border:0;
          border-radius:999px; background:var(--dsw-alias-border-l3) }
.switch[aria-checked=true] { background:var(--dsw-alias-brand-primary) }
.switch:disabled { opacity:.5 }
.thumb  { width:16px; height:16px; border-radius:50%;
          background:var(--dsw-alias-label-primary-foreground);
          transition:transform .12s ease }
.switch[aria-checked=false] .thumb { background:var(--dsw-alias-switch-thumb) }
.switch[aria-checked=true]  .thumb { transform:translate(16px) }
```

**我前面几版错在哪**

| 版本 | 做法 | 为什么错 |
| --- | --- | --- |
| 0.3.6–0.3.9 | 自绘 `input[type=checkbox]` + `appearance:none` | 形状能仿，但宿主的状态挂在 `[aria-checked]` 上，不是 `:checked` |
| 0.3.10 | 照 dsh-soul 的降级路径 | dsh-soul 优先用 `ui.Switch`，**取不到时才**降级到 input；我照抄了它的降级分支 |

关键数值差异（我之前的假设 vs 宿主真值）：

| 项 | 我假设 | 宿主真值 |
| --- | --- | --- |
| 内边距 | 1.5px | **2px** |
| 轨道描边 | .5px border-l2 | **无（border:0）** |
| 关态轨道 | color-mix 22% | **border-l3** |
| 圆点关态 | label-primary | **switch-thumb** |
| 圆点开态 | bg-base | **label-primary-foreground** |
| 过渡 | .15s | **.12s** |

**回归**

断言重写为钉住宿主真值：结构必须是 `button[role=switch]` + `span.thumb`，
**不允许**出现 `type:'checkbox'`；样式逐条比对上面那六项。

判别力对照 8 个变体（改回 input、去掉 role、padding 改 1.5、加描边、关态改
color-mix、thumb 改 14px、位移改 14、关态 thumb 改 label-primary）**全部被抓到**。

断言 272 → **274 项**。

### v0.3.10（2026-12-03）

开关结构与 dsh-soul「启用个性化设置」完全对齐，去掉多余的一层包装。

**根因：多了一层 `label`，把轨道撑高了**

我原来的结构是 `label.pulse-toggle > input`，而 dsh-soul 是 **`input` 直接作为
flex 行的子项**。多出来的那层 `display:inline-flex` 会引入行盒高度 —— 实测轨道
从 20px 被撑到 21.3px，圆点占比因此变小，视觉上就显得「胖」和「方」。

这也解释了为什么前面几版改 CSS 数值都没用：**CSS 是对的，结构不对**。

**改动**

- JSX：`label.pulse-toggle > input` → `input.pulse-toggle`（去掉包装）
- CSS 选择器同步：`.pulse-toggle input[type="checkbox"]` → `.pulse-toggle`
- 行容器 `align-items: flex-start` → `center`，`gap: 16px` → `24px`
  （对齐 dsh-soul 与宿主 `DeveloperToolsRow` 的 `.row`）

**回归：不再写死规格，直接与 dsh-soul 源码逐属性比对**

`verify-client` 里那条断言改成：读本机 `dsh-soul/client/index.mjs`，把它四条
开关规则的**每个 CSS 属性**与我们逐条对比，**差异数必须为 0**。dsh-soul 不在
本机时（CI / 其他机器）跳过对比，但硬性要求仍然生效。

另外钉住结构：`input` 必须直接带 `pulse-toggle` 类，且**不允许**用 `label`
包一层 —— 那正是这次的 bug。

判别力对照 7 个变体（轨道高度、圆点尺寸、圆角、内边距、开态颜色、包回 label、
删描边）**全部被抓到**。

断言保持 **272 项**（数量不变，一条换成了更强的实现）。

### v0.3.9（2026-12-03）

修开关显示成「直角矩形 + 方块圆点」—— 样式根本没进 DOM。

**根因：样式注入只有一次机会，失败就永久放弃**

`injectStyles()` 在 `apply()` 里调用一次，第一行是：

```js
if (typeof document === 'undefined' || !document || !document.head) return
```

`apply()` 的时机早于 React 挂载，`document.head` 有可能还不存在 —— 于是直接
返回，之后**再也不会重试**。样式没进 DOM，`input[type=checkbox]` 就退回浏览器
默认外观：直角矩形轨道、方块圆点。

这也解释了为什么前几版改 CSS 都没效果 —— CSS 本身一直是对的（`border-radius:
999px` 的胶囊、`50%` 的圆点、`appearance:none` 全都在），只是从未被应用。

**修复**

- `injectStyles()` 改为 `ensureStyles()`：返回布尔、可重入、幂等；已存在且内容
  一致就跳过，内容被换掉（热更新）则重写。
- **三个组件（Overview / Heatmap / Settings）在渲染时各调一次** —— 谁渲染谁
  确保。head 晚就绪也能补上，不再依赖 `apply()` 那一个时机。

**回归**

新增 `scripts/verify-style-inject.mjs`（7 项），钉住三件事：

1. `ensureStyles` 必须是「可重入 + 内容不一致则重写」的形态，不能是「失败就
   return 到底」；
2. 三个组件都在函数开头调用它 —— 少任何一个都会在某种启动时序下丢样式；
3. 开关必须是胶囊（轨道 `999px`、圆点 `50%`）且带 `appearance:none`，否则
   浏览器默认外观会覆盖。

断言 265 → **272 项**，脚本 10 → **11 个**。

### v0.3.8（2026-12-03）

补一条回归：导航图标「设置面板挂载时主动重画」这条路径。

v0.3.7 的 `verify-nav-icon` 只验证了「替换逻辑本身有效」（`apply()` 里跑一次），
没验证「这个能力确实通过 `inject` 传进了设置面板」—— 而后者才是运行时真正
依赖的路径：`apply()` 里那次跑在插件启动时，设置面板还没打开、导航按钮不存在，
什么都画不到。

现在从注册的 `settings.section` spec 里取 `inject()`，断言它暴露
`repaintNavIcon`，且调用后能把已还原成齿轮的 svg 重新画成柱状图。

功能无变化，断言 263 → **265 项**（10 个脚本统一了「全部通过」输出格式）。

### v0.3.7（2026-12-03）

修 v0.3.6 的三处错误：开关样式改错、导航图标不生效、切换时闪烁。

**开关样式：v0.3.6 三处全改错了**

v0.3.6 凭推测改了三处，逐条对照 dsh-soul（已与宿主对齐并长期使用）都是错的：

| 项 | v0.3.6 我改的 | 实际正确 |
| --- | --- | --- |
| 轨道描边 | 删掉（以为像输入框） | **保留 `.5px border-l2`** |
| 滑块底色 | `label-on-color`（以为 `label-primary` 是黑球） | 关 `label-primary` / 开 `bg-base` |
| 滑块内边距 | `2px` | **`1.5px`** |

其余按 dsh-soul 逐字对齐：关态轨道 `color-mix(label-secondary 22%)`、开态轨道
`brand-primary`、过渡 `.15s ease`、禁用态 `.4`、reduced-motion 下关闭过渡。

只重绘原生 `input[type=checkbox]`，不改 JSX —— 无障碍语义（键盘 / 读屏 / 表单
序列化）全部照旧。

**导航图标不生效：两个原因**

1. **触发时机**。`apply()` 里那次重画跑在插件启动时，那时设置面板还没打开、
   导航按钮根本不存在。`MutationObserver` 观察的是 `document.body` 的 childList，
   若 React 在已有节点上做属性更新而非增删，观察器不会触发。
   现在在 **`PulseSettings` 挂载时**主动重画一次 —— 这是最可靠的时机。
2. **label 匹配太脆**。原来用 `button.querySelector('span')` 取第一个 span，
   遇到别的结构就静默跳过。改为遍历按钮内所有 span 找文本匹配。

**切换时闪烁**

根因是三个控件都挂了 `disabled: saving`：点一下，两个开关和分段控件同时变到
`opacity .4`，网络往返结束再恢复 —— 视觉上就是闪一下。

`pending` 已经提供了乐观显示（点了立刻按新值画），禁用在观感上是纯损失，已移除。
连点也不会错乱：每次 commit 带自己的 patch，服务端按到达顺序落盘，最后一次
写入即最终状态。

**回归**

新增 `scripts/verify-nav-icon.mjs`：用手写 DOM 桩造一个与宿主导航栏同构的
`button > svg + span`，跑真实 `apply()`，断言我们的项被换成柱状图、**邻居
（账户 / 模型）保持原样**。

`verify-client` 的开关断言改为逐条钉住真实规格。断言 261 → **263 项**，
脚本 9 → **10 个**。

判别力对照共 9 个变体（4 个导航图标 + 5 个开关），**全部被抓到**。其中两个
最初漏网，都是断言写法的缺陷：

- 「删掉轨道描边」漏网：裸 `border:` 正则被 `border-radius` 命中；
- 修正后仍漏网：滑块 `::after` 上也有同样的 `.5px border-l2`，满足断言 ——
  必须只取轨道那一条规则（到 `::after` 为止）。

### v0.3.6（2026-12-02）

设置页三处视觉修正：导航图标、开关、分段控件。

**导航图标不再是设置齿轮**

宿主的 `settings.section` 槽位选项只有 `id` / `order` / `label`，**没有 `icon`**
（见 `dsh-client-ui-settings` 的 `slots.d.ts`）。左侧导航的图标由 `SettingsRoot`
里的 `navIcon(id)` 硬编码，未知 id 一律回退成设置齿轮 —— 所以第三方栏目和我们
自己的设置项撞脸，两个齿轮挨在一起。

改成一张**柱状图**（三根柱子坐在基线上），与插件本体同源：概览卡底部是 24 小时
直方图，下方是 371 格热力图，都是「按时间统计活跃度」这一件事。

实现只能走 DOM 替换，两条不能破的规则：

1. **只改 `<svg>` 的内容与 `viewBox`，不换节点**。换节点会丢掉宿主的
   `className`（`flex:none`）、`width`/`height`（16）与 `aria-hidden`；
   svg 一旦失去宽高会退回 300×150，直接把导航栏撑坏。
2. **颜色用 `currentColor`**，与兄弟栏目一致 —— 自动跟随主题、选中态与禁用态。

按钮上没有 section id 属性，只能按 `label` 文本认（8 种语言的词典现取）。
`MutationObserver` 负责在 React 重建导航按钮后重画。

**开关：滑块不再是黑球**

原来的滑块用 `--dsw-alias-label-primary`，在浅色主题下那是近黑色 —— 滑块是一颗
黑球，宿主任何开关都不是这样。三处对齐宿主：

- 滑块恒为白（`--dsw-alias-label-on-color`），开态靠品牌蓝轨道 + lv1 阴影拉开层次；
- 关态轨道用 `--dsw-alias-interactive-bg-active`（中性灰），**去掉描边** ——
  描边会让它在卡片底色上看起来像输入框；
- 尺寸 36 × 20，滑块 16、内边距 2。

**分段控件按宿主实测值重做**

从宿主 `dsh-experimental-client-ui-forge` 的 `.segmented` 抄来真实值：

```css
height: 28px; padding: 2px; gap: 2px;
border-radius: var(--dsw-radius-md);
background: var(--dsw-alias-interactive-bg-hover);
```

按钮高 24（28 − 2×2），圆角 `radius-md − 2px`，选中项用
`--dsw-specific-input-major` 浮起。此前用的是 `radius-xs` + 20 高，比宿主紧一圈。

**回归**

新增两条断言（259 → **261 项**）：一条锁住开关/分段控件的 token 与尺寸，
一条锁住导航图标「只改内容不改节点 + currentColor + MutationObserver」。

两条都做了判别力对照：逐个改坏（滑块换回 `label-primary`、轨道换回 `radius-xs`、
轨道去 token、图标换固定色、图标改替换节点、开关加描边）共 6 个变体，
**全部被断言抓到**。其中 `radius-xs` 那个变体最初漏网 —— 断言的切片区间跨过了
轨道规则，修正区间后才真正生效。

### v0.3.5（2026-12-02）

修复 v0.3.4 引入的兼容性回归：DSH 0.2.2-rc.5 的用户被判定为不兼容。

**问题**

v0.3.4 为了让收录方移除一句提示，加了 `engines.dsh: ">=0.2.3"`。这个数字抄自
维护者的评论，没有核实它对实际版本意味着什么：

```
0.2.2-rc.5  <  0.2.2  <  0.2.3
```

于是所有 0.2.2-rc.5 的用户都会看到「与 DSH 0.2.2-rc.5 不兼容（要求 engines.dsh
>=0.2.3）」。这是我的错。

**为什么这个字段本来就不该加**

两条独立的理由：

1. **DSH 宿主根本不读 `engines`。** 兼容性判定（`evaluatePluginCompatibility`）
   只读 `peerDependencies`；搜遍 `plugin-manager` 与 `app-boot` 的源码没有任何
   `engines` 读取。所以这个字段对宿主毫无作用。
2. **dsh-market 会读它，而且对它最严格。** `discovery-compatibility.ts` 里
   `engines.dsh` 一旦存在就**取代** peer 判定，且 `declarationResult` 对
   `kind !== 'peer'` 不做任何宽松处理 —— 只有 peer 才有「宽松上界」的余地。
   写一个偏高的下限就会实打实挡住本可以用的人。

**修复**

- 移除 `engines`。
- 改为 `peerDependencies`，范围覆盖已实测的宿主版本：

  ```json
  "@deepseek-ai/dsh-client-connection": ">=0.2.2-rc.5 <0.3.0-0",
  "@deepseek-ai/dsh-host-webserver": ">=0.2.2-rc.5 <0.3.0-0"
  ```

**验证过的事**

`connection.requestRejection` 在 0.2.2-rc.5 里确实存在（从本机 `app.asar` 里
提取 `@deepseek-ai/dsh-client-connection` 的 `lib/index.js` 确认）：

```js
requestRejection(request) {
  const admission = this.admit(request)
  return 'rejection' in admission ? admission.rejection : void 0
}
```

所以 v0.3.4 的准入校验修复本身是有效的，只是不需要那个版本下限。

**回归**

新增断言 `兼容性声明用 peerDependencies，不用 engines.dsh`，检查三件事：
没有 `engines` 字段、两个 peer 都在、且每个范围的下限恰为 `0.2.2-rc.5`。
已验证判别力：把 manifest 改回旧写法时该断言确实失败。断言 258 → **259 项**。

### v0.3.4（2026-12-02）

修复一个安全问题：三条 HTTP 路由缺少宿主准入校验。

**问题**

`awesome-dsh-plugin` 的维护者在收录审查时指出（并写进了公开条目描述）：
插件调用了 `webServer.register`，但没有接入 `connection.requestRejection`，
且 `engines.dsh` 未限定。

这个判断是对的。DSH 的 Web 服务监听 localhost，而**浏览器里任意网页都能向
localhost 发请求** —— 没有准入校验时，一个恶意页面就能：

- 读走 `/api/pulse/activity` 与 `/api/pulse/overview` 的全部活动统计；
- 用 `POST /api/pulse/config` 改掉插件配置（这是可写路由，风险更高）。

**修复**

- 三条路由的 handler 开头统一调用 `connection.requestRejection(req)`，
  返回 401 / 403 时直接结束响应，不进入任何数据读取路径。
- **失败关闭**：校验本身抛错时按 403 拒绝，而不是放行。安全边界出错必须关闭。
- `ctx.inject` 的依赖从 `['webServer']` 改为 `['webServer', 'connection']`。
- `package.json` 补 `engines.dsh: ">=0.2.3"`（`connection` 服务的引入版本）。

**回归**

新增两条断言，且都验证过「故意改坏代码时确实会失败」：

- `三条路由都接入宿主准入校验，未通过时拒绝且不读数据` —— 逐条检查 403、
  拒绝响应里不夹带任何统计字段（`days` / `sessions` / `tokens` / `heatmapEnabled`
  / `metric`），并确认放行后能恢复正常（证明不是一律拒绝）。
- `准入校验抛错时按拒绝处理（失败关闭）` —— 让 `requestRejection` 真的抛错，
  断言返回 403 而不是 200。

断言 256 → **258 项**。

### v0.3.3（2026-12-01）

活动概览新增 **「今天」** 档，并设为默认。

**为什么改默认**

打开新会话时最想先知道的是「我今天干了多少」，而不是「我这辈子一共干了多少」。
默认「今天」让这个数字零点击可得，历史总量切到「全部」看。范围从四档变五档：
**今天 / 全部 / 365 / 30 / 7 天**。

**关键设计：连续天数跨窗口**

`当前连续` 与 `最长连续` 本身就是多日概念。如果跟着窗口走，「今天」档下它们
恒为 1、「7 天」档下最多 7 —— 两个数字都失去意义。所以现在单独收一份全历史
活跃日（仍排除未来日期），streak 只用它算；其余六项照常跟着窗口走。

**范围夹取的两处调整**

- **「今天」不参与「最近一档」竞争**：它是语义档而不是窗口长度。否则输入 2 天
  会被夹到「今天」（|2−1| = 1 < |2−7| = 5），一个想看「最近两天」的人会得到
  只含今天的数字。现在 2 / 4 / 6 天都落到 7 天档，只有输入正好是 1 才命中「今天」。
- 「全部」本来就不参与竞争（语义不同的另一档），行为不变。

**工程**

- 词典补 `overview.range.today` / `overview.caption.today`（8 语言 × 2 键，共 48 键）。
- 断言 253 → **256 项**：新增「今天档只统计今天」（mtime 与 token 两侧都过滤）、
  「streak 跨窗口不被压成 1」、「默认选中今天」三组回归。

### v0.3.2（2026-11-30）

文档与一处升级路径修复。功能与 v0.3.1 相同。

**README 加徽章与截图**

参考同类插件的组织方式补齐：

- **徽章 10 个**：中英切换、npm 版本与下载量、License、GitHub stars / issues /
  last commit / repo size、CI 与 Publish 工作流状态、XERJ 贡献者。
  「Listed on dsh-plugin.org」那枚**没有加** —— 它要求插件已被该站收录
  （查过：我们是 404，对照仓库是 200），挂上去就是坏图。
- **截图章节 4 张**：浅色 / 深色 × 概览 / 热力图，由 `render-preview.py` 新增的
  单卡导出生成。此前只有一张 1960×2164 的合并预览图，在 README 里被缩到看不清
  细节；拆成单卡后每块都能读。

**修复：索引文件名的向后兼容**

0.3.0 之前包名是 `dsh-pulse`，token 索引叫 `pulse-token-index.json`。改名后
路径变成 `pulse-overview-token-index.json`，老用户升级会读不到缓存、白扫一遍
（141 会话 / 277 MB 约 47 秒）。

现在读索引时，若新路径是 `ENOENT` 就回退到旧文件名；下次落盘自然写到新名字，
旧文件保留（回退旧版本时缓存还在）。回退**只在 ENOENT 触发** —— 新文件存在
但读坏了应该报错，不能静默读旧的。

### v0.3.1（2026-11-30）

只改文档。功能与 v0.3.0 完全相同。

**README 重写**

原来的 README 把内部实现当卖点写：包名为什么不是 `dsh-pulse`、三条 HTTP 路由的
请求/响应示例、配置文件字段、索引文件格式版本、槽位 order、portal 挂载点、
九个校验脚本的分工与断言数、目录结构。这些是维护者需要的东西，不是使用者需要的。

现在只讲使用者在意的：两块卡各自显示什么、四个时间范围、热力图的双口径、
「≈ N 部书」怎么理解、显示在哪一屏、怎么装、设置页有哪几个开关、隐私。

中文 377 → 62 行，英文 274 → 94 行。维护者信息保留在 `PUBLISHING.md` 与
`DEBUGGING.md` 里 —— 那里才是它们的读者所在。

### v0.3.0（2026-11-29）

首个公开发布版本。活动概览 + 活跃度热力图。

**新增：活动概览**

- 八项指标 2 × 4 栅格；时间范围 全部 / 365 / 30 / 7 天，默认「全部」
- `GET /api/pulse/overview?range=all|365|30|7`：按范围分键的 60 秒缓存；请求触发后台
  token 索引（30 秒节流），索引没就绪时数字照常返回、`index.partial` 为 true 时客户端轮询
- `overviewEnabled` 配置与设置页开关（与热力图开关相互独立）
- 页脚：24 小时消息直方图 +「≈ N 部书」换算（58 部中文著作，新内容口径）

**新增：token 索引 v2**

- 日桶新增 `messages`（结算消息数）与 `hours[24]`（本地小时直方图）
- 新增按模型的按日 token 表（`models`），取自 `message.source`（实际结算的 provider/model），
  而不是 `request/header`（请求配置，重试 / 换模型后与结算不一致）
- 读到 v1 索引会整体丢弃重建（设计行为）

**正确性**

- **修复同日追加丢增量的索引缺陷**：增量续读时传给归集器的起始日表是浅拷贝，嵌套的
  日桶与落盘索引共享引用 —— 同一 turn/step 的替换扣减会把 `known.days` 一起改掉，
  随后 `removeDays` 少扣一份，**同一天追加的会话增量全部丢失**（实测 100 → 追加 50 →
  仍是 100）。修复是深拷贝 + 模型表续传，并补了同日追加的回归用例
- 直方图桶数（24）收敛到 `activity.mjs` 的单一 `HOUR_BUCKETS`，索引与概览两边不再各写一个 24
- 说明行与活跃天数副标题以**组件当前 range** 为准，而不是 `payload.range` ——
  否则切换范围后的一瞬会出现「全部 139 次会话」配着选中「30 天」的自相矛盾状态

**工程**

- 9 个零依赖校验脚本、252 项断言：`verify-config`（28）/ `verify-activity`（40）/
  `verify-token-index`（34）/ `verify-books`（26）/ `verify-overview`（30）/
  `verify-host`（26）/ `verify-client`（29）/ `verify-render`（28）/ `verify-placement`（11）
- 真实数据端到端：140 会话 / 277 MB / 12.4 万帧全量重索引，概览四档范围输出与热力图口径
  交叉核对一致（7 天会话数 36 = 36；模型侧与日表侧 token 合计 14888.7M = 14888.7M）；
  书单三档文案实测落在 5–9 部的理想区间
- 预览图由 `scripts/render-preview.py` 用真实 payload 与真实主题 token 生成
  （沙箱禁止 Chrome 的 mojo IPC 时，这是唯一能核对视觉的路径）

**升级说明**

- 首次进入欢迎页时 token 索引会自动从 v1 重建（约 30–45 秒，与机器有关）；期间
  消息数 / Token / 活跃时段 / 常用模型可能偏小并显示「仍在补齐」，会话数 / 活跃天数 /
  连续天数不受影响（它们不依赖索引）
