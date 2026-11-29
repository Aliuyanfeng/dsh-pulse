# dsh-pulse

> **包名是 `dsh-pulse-overview`，不是 `dsh-pulse`。** npm 上的 `dsh-pulse` 已被他人占用
> （`lightgrey/dsh-pulse`，功能重叠）。仓库名仍是 `dsh-pulse` —— 这个不一致是刻意的：
> 仓库名描述「这是什么」，包名必须唯一。
>
> ```bash
> dsh plugin --profile web add dsh-pulse-overview
> ```

为 [DeepSeek Harness](https://github.com/deepseek-ai) 的**会话欢迎页**加两块东西：

1. **活动概览** —— 会话数 / 消息数 / 总 Token / 活跃天数 / 当前连续 / 最长连续 /
   活跃时段 / 常用模型，八项指标一张 2 × 4 栅格，支持全部 / 365 / 30 / 7 天四个时间范围；
2. **活跃度热力图** —— 最近一年每天活跃度的方块网格，**会话数**与 **Token 用量**
   两个指标共用同一张网格。

视觉与宿主统一：卡片与下方输入框共用同一套设计 token（底色 / 发丝描边 / 圆角 / 投影），
配色遵循宿主「无色相 chrome」的原则 —— 概览与网格的强调色是 DeepSeek 品牌蓝，
0 档是宿主的骨架屏灰。

![活动概览 + 热力图预览（浅色 / 深色，真实数据）](docs/overview-preview.png)

```
┌ 活动概览  [全部] [365 天] [30 天] [7 天]              ┐
│   全部 140 次会话                                     │
│  ┌会话数┐ ┌消息数┐ ┌总 Token┐ ┌活跃天数┐             │
│  │ 140  │ │48,668│ │ 149.4亿 │ │ 58 天  │             │
│  └──────┘ └──────┘ └────────┘ └────────┘             │
│  ┌当前连续┐ ┌最长连续┐ ┌活跃时段┐ ┌常用模型┐          │
│  │  7 天  │ │  8 天  │ │ 17:00  │ │ v4.1-… │          │
│  └────────┘ └────────┘ └────────┘ └────────┘          │
│   00:00 ▁▁▂▂▅▃▁▁▂▃▃▃▆▂▂▂▁▂▃▃▁▁▂▁ 23:00               │
│              ≈ 8.9 部《二十四史》                      │
└───────────────────────────────────────────────────────┘
┌ 活跃度  [会话] [Token]                        139 个会话   少 ▢ ▢ ▣ ▣ ▣ 多 ┐
│  ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▣ ▣ ▢ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ …      │
│  1月        2月        3月        4月        5月        6月        7月 …   │
└──────────────────────────────────────────────────────────────────────────┘
```

## 活动概览

- **八项指标**：会话数 / 消息数 / 总 Token / 活跃天数 / 当前连续 / 最长连续 /
  活跃时段 / 常用模型，与主流 coding 客户端首页的概览集合对齐。
- **时间范围**：全部 / 365 / 30 / 7 天四档，**默认「全部」**。理由：「总 Token」「最长连续」
  「活跃天数」天然是全时段概念，套上半年窗口会名不副实（最长连续会被截断成「窗口内最长」）；
  放开窗口不增加任何成本（mtime 全量扫描、索引本就存了所有日期）。365 那一档与下方热力图
  的一年网格对齐。非法值回退「全部」，有限窗口的数值夹到最近一档。
- **「全部」档的活跃天数**副标题显示实际跨度（最早一条数据到今天，如「共 108 天」），
  而不是一个恒定的窗口长度。

### 「≈ N 部书」怎么算

换算基准 **1 汉字 ≈ 1.5 token**，可由参考实现反向验证（它显示「4.1M token ≈
9.1 部《三体·地球往事》」，而该书约 30 万字 → 30 万 × 1.5 = 45 万 token，
4.1M / 45 万 ≈ 9.1）。

选书规则：只考虑倍数 ≥ 1 的作品（不说「0.3 部红楼梦」），在候选里挑倍数最接近
**8** 的一本 —— 用对数距离而不是线性距离，因为「1.5 倍」和「8 倍」的观感差距
应该按比例算。三档措辞：

| 档位 | 条件 | 文案 |
| --- | --- | --- |
| 常规 | 1 ≤ 倍数 ≤ 20 | `≈ 8.9 部《二十四史》` |
| under | 倍数 < 1 | `不到 1 部《活着》` |
| beyond | 倍数 > 20 | `超过 83 部《四库全书》的体量` |

beyond 不是缺陷：现存最大的中文丛书（《四库全书》约 8 亿字 ≈ 12 亿 token）也就
这么多，再往上人类没有更大的作品可比。表按 token 当量排序，覆盖 15 万 – 1200 亿，
相邻作品差控制在 2 倍以内，倍数才能稳定落在可读区间。

书目共 **58 部**，分计算机 / 科学 / 科幻 / 历史 / 小说 / 传记 / 参考七类。
只用**中文著作**做基准：英文 1 词 ≈ 1.3 token 与中文 1 字 ≈ 1.5 token 不同量纲，
混在同一张表里会让倍数失去可比性（所以是《中国大百科全书》而不是《大英百科全书》）。
每部作品标注字数可信度（`high` = 通行且稳定，`mid` = 随译本/版本浮动）。
- **页脚（DSH 特有）**：24 小时消息直方图（峰值柱实心）+「≈ N 部书」换算 ——
  token 数字没有直觉，换算成「相当于读了多少部书」之后第一次有了参照。
  换算用 **「新内容」口径**（input + output，不含 cacheRead），两种口径的差异
  在 hover 时给出：重度使用时 cacheRead 可占 96%（同一段上下文被反复读），
  拿含重复的总量比作「读了多少书」会严重虚高。
- **口径**：会话数 / 活跃天数 / 连续天数来自会话目录的 mtime（与热力图同源）；
  消息数 / Token / 活跃时段 / 常用模型来自 token 索引的 v2 日桶（见下文），
  口径与宿主 `token-meter` 完全一致。
- **活跃时段**用**消息数**做直方图权重，而不是 token：凌晨挂一个大任务会把
  token 直方图整个拉偏，消息数更接近「人在什么时间用」。
- **常用模型**取自 assistant 消息的 `message.source`（实际结算用的 provider/model），
  而不是 `request/header`（那只是请求配置，重试/换模型后与结算不一致）；
  窗口内按累计 token 排序取前三，格子里显示模型段，完整 `provider/model`
  悬停可见。
- **开关**：设置页「显示活动概览」，默认开启；关闭后槽位注销、不发请求、
  不扫目录，与热力图开关同语义。

## 显示在哪一屏

**新会话 / 空态页**，大标题「探索未至之境」的**正下方**（工作区选项行之上、输入框之上），
水平居中，是**与下方输入框同宽**的两张圆角卡片（运行时量 `[data-composer-card]` 的宽度，
窗口缩放时跟随）：活动概览在上（order 15）、热力图在下（order 20）；概览卡是
标题与范围切换在左、说明行贴在指标栅格上方、24 小时火花线与当量换算在底部；
热力图卡是标题与指标切换在左、总数与图例在右、月份贴在网格下方。

宿主的槽位体系里没有「标题下方」这个位置，`conversation.hero.options` 只出现在下面那行
工作区选项里；所以插件注册槽位只作为「何时显示」的开关，内容用 portal 挂进 HeroShell
标题之后的容器。宿主改结构导致挂载点找不到时，会在 1.5 秒后回退到槽位内联（右侧那一行），
功能不丢，只是位置不同。

第一轮对话开始后 hero 区消失，两张卡也随之不显示 —— 这是宿主本来的行为，插件不另做入口。

设置页（**设置 → 活跃度**）有两个开关（热力图 / 活动概览）、一个「默认指标」选择，
以及说明。没有侧栏图标，不占任何常驻空间。

## 两个指标

| | 会话 | Token |
| --- | --- | --- |
| 数据来源 | 会话文件 mtime | 会话日志内的 `usage` 事件 |
| 是否解压 | 否 | **是**（zstd 帧） |
| 首屏成本 | 毫秒级 | 后台增量索引，就绪前显示进度 |
| 分档 | `0` / `1-2` / `3-5` / `6-9` / `10+` | `0` / `≥10M` / `≥50M` / `≥150M` / `≥500M` |

切换只改本卡的显示，不写回配置；「默认指标」在设置页里改。

### 为什么 Token 要建索引

会话日志是 zstd 压缩的，读 token 必须解压。本机实测：151 个会话 / 276 MB 压缩数据 /
200457 个 zstd 帧 / 解压后 1.17 GB，**冷扫一次约 20 秒**（解压是 CPU 与内存带宽瓶颈，
worker 并行实测更慢：115 秒 vs 20 秒）。

所以插件不做「请求时现算」，而是：

1. **请求永远只读内存里当前已知的按天数据** —— 实测热路径 0.15 ms；
2. **后台按 zstd 帧增量索引**，只解压新增的帧（索引记录每个文件已消费的字节偏移）；
3. **索引落盘**到 `<DSH_HOME>/pulse-overview-token-index.json`，进程重启不必重扫；
4. 索引补进新数据后立刻让活跃度缓存失效，用户不必等 60 秒。

首次进入 Token 视图时，网格上方会显示 `正在建立索引 102/139` 这样的进度，已有部分照常画出来。

### Token 口径与宿主一致

聚合规则照抄宿主 `packages/llm/token-meter/src/usage-projection.ts`：

- 只有 `assistant/message` / `assistant/attempt` 事件贡献用量；
- 用量取 `data.usage`，没有则取 `data.stream` 里**最后一个** `type:'usage'` 分片；
- `llm/retry-started` 清掉同 turn/step 的上一次采样；
- 同一 turn/step 的重复结算**替换**而非累加。

这不是可选的实现细节：直接累加所有 `type:'usage'` 分片会把流式增量重复计一遍。
实测某个会话会从 18.6M 虚增到 1.9B。本插件用 45 个真实会话与宿主的 `tokenUsage` 投影逐条比对，
**45/45 完全一致**。

## 安装

```bash
dsh plugin --profile web add dsh-pulse-overview
```

本地开发时可以直接装目录（把 `<path>` 换成 `dsh-pulse-overview` 的路径）：

```bash
dsh plugin --profile web add <path>/dsh-pulse
```

装完刷新 DSH Web 页面，新开一个会话即可看到。

## 开关

设置页里的「显示会话热力图」默认**开启**——这是插件唯一的功能。

关闭后不是用 CSS 把它藏起来，而是：

- 热力图槽位**注销**（宿主不再渲染，组件不会挂载）；
- 不再请求 `GET /api/pulse/activity`；
- 服务端即使收到请求也直接返回空数据，**不扫描**本地会话目录，也不跑 token 索引。

重新打开即时生效，不需要重启。

## 数据来源

```text
<DSH_HOME or ~/.dsh>/sessions/<project>/<sessionDir>/session*.jsonl.zstd
```

- `<sessionDir>` 有两种命名：`session-<uuid>` 与裸 `<uuid>`，都识别。
- 会话文件名带版本号（实测 `session.v4.jsonl.zstd`）。
- **同一目录里会同时存在多个世代**（实测某目录有 `session.jsonl.zstd` + `session.v3` + `session.v4`），
  旧世代是升级残留。插件只读**版本号最大**的那个 —— 两个都读会把同一批事件算两遍。
  会话的 mtime 与 token 两条链路用同一个选择，不会出现「mtime 按 v4 算、token 按 v3 算」。
- 会话视图**只读文件的 mtime，不解压、不解析**。
- mtime 是 UTC 时刻，聚合时按**本地时区**换算成日历日（不是取 ISO 字符串前 10 位——
  北京时间每天 0:00–8:00 的会话会被算到昨天）。
- 目录不存在、权限不足、单个项目读失败：跳过，返回已有数据，不报错。

统计口径：

| 值 | 含义 |
| --- | --- |
| 每天的值 | 当天有 mtime 落在该本地日历日的会话数（每个会话目录算一次） |
| 默认窗口 | 最近 53 周（371 天，一年），周一为每列第一行 |
| 最后一列 | 本周；未来日期渲染成透明占位，不参与计数 |

## HTTP 接口

插件通过宿主的 `webServer` 注册三条精确路由。

### `GET /api/pulse/overview?range=all`

活动概览的聚合数据。`range` 取 `all`（默认，也接受 `0`）/ `365` / `30` / `7`；
非法值回退 `all`，有限窗口的数值夹到最近一档。

```json
{
  "ok": true,
  "enabled": true,
  "range": 0,
  "spanDays": 108,
  "today": "2026-11-29",
  "sessions": 139,
  "messages": 48516,
  "tokens": 14887600000,
  "activeDays": 58,
  "currentStreak": 7,
  "longestStreak": 8,
  "peakHour": "17:00",
  "topModels": [{ "model": "workbuddy/deepseek-v4.1-flash", "tokens": 2940900000 }],
  "hours": [0, 0, ..., 8741, ...],
  "index": { "ready": true, "running": false, "scanned": 139, "total": 139, "partial": false }
}
```

- `range: 0` 表示「全部」；`spanDays` 是最早一条记录到今天的天数（实际跨度）。
- `hours` 是 24 个小时桶（本地时间 0–23 点）的消息数直方图；`peakHour` 是其中的峰值桶。
- 消息数 / Token / 时段 / 模型依赖 token 索引：请求会触发后台索引（有 30 秒节流），
  索引没就绪时数字照常返回、只是可能偏小，`index.partial` 为 true 时客户端轮询补齐。
- 连续天数「今天还没活跃」不断链：当前连续数到昨天为止，今天结束后自然续上。
- 开关关闭时返回 `{ ok: true, enabled: false }`，不扫目录、不读缓存。

### `GET /api/pulse/activity?weeks=53&metric=sessions`

`metric` 取 `sessions`（默认）或 `tokens`；非法值回退 `sessions`。

```json
{
  "ok": true,
  "enabled": true,
  "metric": "sessions",
  "weeks": 53,
  "days": [{ "date": "2026-11-27", "count": 3, "level": 1, "tokens": 42000000, "tokenLevel": 2 }],
  "max": 12,
  "total": 139,
  "tokenMax": 1753075386,
  "tokenTotal": 14827865992,
  "today": "2026-11-27",
  "index": { "ready": true, "running": false, "scanned": 139, "total": 139, "partial": false }
}
```

- `days` 固定为 `weeks * 7` 条，从第一列周一到最后一列周日；每条同时带 `level`（会话档）
  与 `tokenLevel`（token 档），客户端按数组顺序渲染，不做日期换算。
- 两个指标共用同一个日期轴，切换时网格位置不动。
- `today` 用于把未来日期画成透明占位。
- 服务端缓存 **60 秒**；`weeks` 非法回退 53，超出 1–53 夹取。
- `index.partial` 为 true 表示 token 数据仍在补齐，客户端据此显示进度并轮询。
- 开关关闭时返回 `{ ok: true, enabled: false, metric, weeks: 0, days: [], ... }`，
  且**不扫描目录、不跑索引**。

### `GET /api/pulse/config` / `POST /api/pulse/config`

```json
{ "ok": true, "config": { "heatmapEnabled": true, "metric": "sessions", "overviewEnabled": true }, "configError": null }
```

`POST` 只接受 `application/json`，字段按白名单校验（非法值整单拒绝）：

```bash
curl -X POST http://127.0.0.1:<port>/api/pulse/config \
  -H 'content-type: application/json' \
  -d '{"heatmapEnabled": false, "metric": "tokens"}'
```

## 配置

`<DSH_HOME>/pulse-overview-config.json`，与 `soul-config.json` 同级但**不共用**：

```json
{
  "heatmapEnabled": true,
  "metric": "sessions",
  "overviewEnabled": true
}
```

文件损坏时按默认值（全部开启 / 会话视图）运行，并在设置页返回 `configError`；修好文件后下一次读取自动恢复，不必重启。

Token 索引是**可再生的缓存**，单独放在 `<DSH_HOME>/pulse-overview-token-index.json`；
删掉它只会让下一次 Token 视图重建索引，不影响任何配置。索引文件格式版本是 **2**
（v1 没有 messages / hours / models 维度，读到 v1 会整体丢弃重建）；
重建成本见下文「为什么 Token 要建索引」。

## 配色与主题

全部取主题 token，明暗主题自动适配，**没有一个字面颜色值**：

- 卡片：`--dsw-specific-input-major` 底色 + `--dsw-elevation-stroke` 发丝描边 +
  `--dsw-shadow-lv1` 投影 + `--dsw-radius-lg` 圆角 —— 与 InputBar 的 `.card` 完全同一套；
- `0` 档：`var(--dsw-alias-bg-skeleton)`（宿主骨架屏灰）
- `1`–`3` 档：`color-mix(in srgb, var(--dsw-static-deepseek-500) N%, transparent)`，N = 26 / 48 / 72
- `4` 档：`var(--dsw-static-deepseek-500)`

为什么不是绿色：绿色在宿主里是「成功状态」的语义，一张 371 格的绿网格会让整个首页
看起来在报成功事件；品牌蓝既符合宿主的无色相 chrome，又让「这是 DeepSeek Harness 的数据」成立。

格子是正方形（`aspect-ratio: 1`）、2px 圆角、3px 间距；hover 放大到 128% 并描边，
弹出日期 + 当前指标数值的浮层（不用原生 `title`）。

## 开发

```bash
npm run verify          # 九个校验脚本，全部离线，无依赖
npm run verify:strict   # 跳过即失败（本仓库目前没有会跳过的校验）
```

| 脚本 | 覆盖 |
| --- | --- |
| `verify-config` | 默认配置、脏数据回退、输入校验、插件清单契约 |
| `verify-activity` | 本地时区聚合、周一对齐、五档边界、世代选择、真实 mtime 目录扫描、60 秒缓存 |
| `verify-token-index` | zstd 帧扫描、用量归集规则、跨日替换、增量续读、torn 尾帧、落盘复用、v2 维度（消息数 / 小时 / 模型）与同日追加回归 |
| `verify-books` | 换算系数反验、选书算法（含 under/beyond 两档）、倍数格式化、58 部表的量级覆盖无断层 |
| `verify-overview` | 范围夹取、窗口裁剪、连续天数、峰值时段（含并列中位）、常用模型排序、TTL 缓存、直方图契约 |
| `verify-host` | 真的跑 `apply()`，断言三条路由响应、开关语义、配置落盘 |
| `verify-client` | 真的跑 `apply(ctx)`，断言词典键集（40 键 × 8 语言）、槽位 order、关掉开关时注销槽位、样式契约 |
| `verify-render` | 迷你 React 真渲染两个组件：指标切换、档位、进度、浮层、概览八格 / 火花线 / 说明行 / 空态 |
| `verify-placement` | 假 hero DOM：portal 挂到标题下方、卸载清理、找不到挂载点时的回退 |

目录结构：

```text
dsh-pulse/
  index.mjs                # host：配置读写 + 三条路由 + 后台索引调度
  client/index.mjs         # 客户端：词典、槽位、两个组件、样式
  lib/config.mjs           # 默认配置、迁移、校验
  lib/activity.mjs         # 双指标聚合（纯函数）+ 60 秒缓存读取器 + HOUR_BUCKETS
  lib/overview.mjs         # 活动概览聚合（纯函数）+ 按范围分键的 TTL 读取器
  lib/books.mjs            # 「≈ N 部书」的参照表（58 部）与选书算法
  lib/sessions.mjs         # 会话目录扫描 + 世代选择
  lib/token-index.mjs      # token 归集规则 + 增量索引 + 落盘（v2：messages/hours/models）
  lib/zstd-frames.mjs      # zstd 拼接帧的结构扫描（不解压）
  scripts/                 # 九个零依赖校验脚本
  scripts/render-preview.py # 用真实数据 + 真实 token 值渲染预览图
```

预览图由 `scripts/render-preview.py` 生成（读真实 payload 与真实主题 token）；
沙箱禁止 Chrome 的 mojo IPC 时，这是唯一能核对视觉的路径。

## 已知限制

- 会话视图按 mtime 计数：一个会话目录无论多少轮对话，都只算「当天 1 个会话」。
- Token 索引首次建立约 30–45 秒（取决于历史会话体积与机器；151 会话 / 277 MB 实测
  46.8 秒，其中 JSON 解析占大头，v2 的消息 / 时段 / 模型归集只增加约 2%），
  期间显示进度；之后增量更新几乎无感。
- Token 分档阈值是按一台重度使用机器标定的固定值（10M/50M/150M/500M）。
  用量差异极大的机器上四档分布会偏斜 —— 目前不提供按个人分位数自适应的选项。
- 「常用模型」的模型名超过格宽时截断（完整名 hover 可见）；不提供按项目的细分统计，
  也没有独立的报告页。
- 「≈ N 部书」的书目字数为通行引用值，随译本 / 版本浮动（表中用 conf 标注可信度）。
  超过 200 亿 token 时倍数会超出「部」能表达的量级，改用 beyond 措辞。
- 不注册侧栏图标，不引入任何图表库。

## 隐私

全部在本地完成：插件读取 `<DSH_HOME>/sessions` 下文件的 **mtime**，以及在需要 Token 视图
或活动概览时**在本地解压**会话日志、只提取 `usage` 里的 token 计数与
`message.source` 的模型标识。不上传任何内容，不解析、不保存对话正文；
索引文件只记录「某天多少 token / 多少条消息 / 哪个小时 / 哪个模型」。

## 许可证

MIT
