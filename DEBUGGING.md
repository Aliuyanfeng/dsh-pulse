# 调试指南

## 0. 先确认这三样

| 东西 | 位置 | 怎么看 |
| --- | --- | --- |
| 开关 | `<DSH_HOME>/pulse-overview-config.json`（默认 `~/.dsh/pulse-overview-config.json`） | 文件不存在 = 默认开启；内容应为 `{"heatmapEnabled": true}` |
| 数据 | `<DSH_HOME>/sessions/<project>/<sessionDir>/session*.jsonl.zstd` | 每个会话目录里至少有一个文件；`ls -la` 看 mtime |
| 接口 | 浏览器 DevTools → Network，过滤 `pulse` | 应看到 `/api/pulse/config` 与 `/api/pulse/activity` |

`DSH_HOME` 未设置时是 `~/.dsh`。如果你改过它，两条路径都跟着变。

## 1. 症状 → 原因

| 症状 | 最可能的原因 | 去哪看 |
| --- | --- | --- |
| 热力图完全没有 | 开关关闭 / 槽位没被宿主声明 / 客户端没加载 | 3.1 |
| 热力图跑到右侧选项行 | 没找到标题下方的挂载点，退回了行内渲染 | 3.7 |
| 有标题和「N 个会话」，但没有网格 | `total === 0`（空态分支） | 3.2 |
| 网格全是最浅的灰 | 所有 mtime 都在窗口外，或扫描根目录不对 | 3.2 |
| 格子整体偏一格（今天出现在昨天） | 用了 UTC 日期而非本地日期 | 3.3 |
| 设置页开关拨不动 / 拨了没反应 | POST 被拒（Content-Type / 类型） | 3.4 |
| 关掉后 Network 里还有 activity 请求 | 客户端缓存了旧 bundle，或槽位没注销 | 3.4 |
| 数字比预期少很多 | 只算 mtime 最新的那天、一个会话只算一次 | 3.5 |
| 进首页明显卡顿 | 会话目录极多且缓存失效 | 3.6 |

## 2. 排查步骤

### 3.1 热力图完全不出现

1. **先看开关**：

   ```bash
   cat ~/.dsh/pulse-overview-config.json
   ```

   没有这个文件是正常的（默认开启）。有文件但 `heatmapEnabled: false` → 去设置页打开。

2. **看设置页是否加载**：设置页里有没有「活跃度」分组？
   - 没有 → 客户端 bundle 压根没加载。检查 `dsh plugin --profile web list` 里是否有 `dsh-pulse-overview`，
     以及 `package.json` 的 `dsh.client.inject` 是否包含
     `@deepseek-ai/dsh-client-locale` 与 `@deepseek-ai/dsh-client-ui-conversation`。
   - 有 → 客户端已加载，问题在槽位或数据。

3. **看槽位**：热力图挂在 `conversation.hero.options`，只在**新会话 / 空态**渲染。
   已经聊过几轮的会话不会出现 —— 这是宿主行为，不是 bug。开一个新会话试试。

4. **看控制台**：`[dsh-pulse] locale.register 失败` 之类的警告不会让插件失效，
   但如果 apply 抛错（例如宿主版本不兼容 `ctx.slots.inject`），整个客户端模块不会装配。
   DevTools Console 里搜 `dsh-pulse-overview`。

### 3.2 有标题但没有网格 / 全是浅灰

- 标题右侧显示「0 个会话」→ 走的是空态分支（`total === 0`），显示「还没有会话记录」。
  这通常意味着**扫描根目录里没有会话**：
  - `DSH_HOME` 指错了（`echo $DSH_HOME`）；
  - 会话实际不在 `<DSH_HOME>/sessions` 下；
  - 会话文件不叫 `session*.jsonl.zstd`（用 `find ~/.dsh/sessions -name '*.jsonl.zstd' | head` 确认）。
- 全部是 0 档颜色但 `total > 0` → 不可能：`total` 就是窗口内计数之和。若确实如此，
  说明前端渲染了旧缓存，强制刷新页面。

### 3.3 日期整体偏一格

这是本插件历史上最需要防的错误。判据：

- 北京时间凌晨 0:00–8:00 产生的会话，**应该**落在当天。
- 如果它落在前一天，说明聚合用了 UTC 日期。

代码里唯一允许出现日期换算的地方是 `lib/activity.mjs` 的 `localDateKey()`，
它用的是 `new Date(ms).getFullYear()/getMonth()/getDate()`（本地日历分量）。
`scripts/verify-activity.mjs` 有一条断言专门用「本地 00:30」的真实时间戳验证这一点，
并且在源码里禁止出现 `toISOString`（防止有人「优化」回去）。

验证方法（不依赖界面）：

```bash
node -e "
const { buildActivity } = require('./lib/activity.mjs') // ESM 项目请用 import
"
```

更简单：直接跑 `npm run verify:activity`，看「[1] 本地日期键」与「[4] 7 × N 布局」两节。

### 3.4 开关

**拨了没反应**：

- DevTools → Network 看 `POST /api/pulse/config` 的状态码：
  - `415`：请求没带 `application/json`（宿主代理改写？）。
  - `400`：`heatmapEnabled` 不是布尔值。响应里的 `errors.heatmapEnabled` 会说明。
  - `500`：写盘失败（权限 / 磁盘满）。看响应 `error`。
- 写盘失败时 `<DSH_HOME>` 不可写。确认目录权限。

**关掉后还有 `GET /api/pulse/activity`**：

1. 客户端是在配置到位后才注册槽位的。若配置读取失败，会按默认「开启」继续 ——
   这时 activity 请求是预期行为（见 `verify-client` 的「配置读不到时保持默认开启」）。
2. 强刷页面（Ctrl+Shift+R）。旧 bundle 里的逻辑是「先注册再注销」，会有一次请求。
3. 确认 `pulse-overview-config.json` 真的是 `false`；设置页保存后会立即写盘。

**关掉后服务端还在扫目录吗**：

不会。`index.mjs` 的 activity 路由在读配置后直接返回：
`{ ok: true, enabled: false, weeks: 0, days: [], max: 0, total: 0, today: null }`。
`verify-host` 里有一条用例在磁盘上放了两个今天的会话、然后断言关闭时 `total === 0`
—— 如果哪天有人把「先扫描再判断」写回去，这条会红。

### 3.5 数字比预期少

统计口径（不是 bug）：

- **一个会话只算一次**：同一个会话目录里的 `session.v4.jsonl.zstd` 与历史版本文件，
  取最新的 mtime，只贡献一格。
- **mtime 是最后写入时间**：一个会话跨了三天，只会落在最后一天。
- **窗口边界**：默认 371 天（53 周），第一列是 52 周前的周一；更早的会话不计。
- **未来日期**：系统时钟错乱导致 mtime 在未来时，按 0 处理。

### 3.6 性能

- 扫描只做 `readdirSync` + `statSync`，不读文件内容。上千个会话通常在几十毫秒量级。
- 结果缓存 60 秒（`lib/activity.mjs` 的 `createActivityReader`），进首页不会每次都扫。
- 如果确实很慢：`~/.dsh/sessions` 下项目/会话目录数量是关键因素。可以在 Node 里单独计时：

  ```bash
  node -e "
  const t=Date.now();
  import('./lib/sessions.mjs').then(m=>{
    const list=m.scanSessionMtimes(process.env.HOME+'/.dsh/sessions');
    console.log(list.length,'sessions in',Date.now()-t,'ms');
  })
  "
  ```

### 3.7 挂载位置（标题下方）

宿主的空态结构（`app.asar` 内核对）：

```text
div._composerHero
  div._stack
    div._headline        ← 鲸鱼 + 「探索未至之境」
    div._body            ← 空容器，React 不管理它的子节点
  div._heroWorkspaceRow  ← 工作区 chip … conversation.hero.options
```

宿主**没有**标题下方的槽位，`conversation.hero.options` 只在那行工作区选项里。
所以热力图注册槽位只作为「何时显示」的开关，内容用 `createPortal` 挂进 `_body`。

排查：

1. 页面里搜 `data-dsh-pulse-hero`：
   - 在 `_body` 里 → 位置正确；
   - 在右侧那一行 → 没找到挂载点，`PORTAL_TIMEOUT_MS`（1.5 秒）后走了行内回退。
     常见原因是宿主换了类名后缀。`findHeroMount()` 认三个后缀：
     `_composerHero` / `_headline`（且必须含 `_titleGroup`）/ `_body`。
     `verify-placement` 用假 DOM 钉住了插入、清理与回退，改这里必须同步改那条测试。
2. 位置对但内容不刷新 → 是数据问题，看 3.2、3.3。
3. 宽度：hero 的栅格比输入框窄（实测 748 vs 922），所以卡片宽度不是 100%，
   而是运行时量 `[data-composer-card]` 的宽度写到 host 上（`align-self:center` 居中）。
   窗口缩放 / 侧栏开合由 ResizeObserver + resize 重算。宽度不对时先确认这个属性还在。
4. hover 滚动条：浮层必须是卡内的 `position:absolute`（相对 `.pulse-hero`），
   不能 portal 到 `body` 用 `fixed` —— 某些布局会把超出视口的 fixed 元素算进滚动区域，
   hover 时冒出滚动条。靠近卡片顶部时浮层翻到格子下方，避免盖住表头。
5. 不想要这个位置（想回到工作区那一行）：删掉 `client/index.mjs` 里
   `useHeroPortal()` 的调用与 portal 分支，组件会退回槽位内联 —— 其余逻辑不受影响。

## 4. 手动打接口

端口以 `dsh web` 实际监听为准（启动日志里有）。浏览器里最方便的是直接开 DevTools 的 Network，
或者地址栏访问：

```text
http://127.0.0.1:<port>/api/pulse/activity?weeks=1
http://127.0.0.1:<port>/api/pulse/config
```

`weeks=1` 只返回 7 天，适合肉眼核对「周一对齐 / 今天的位置 / 未来占位」。

## 5. 验证脚本

```bash
npm run verify
```

五个脚本，共 122 项断言（数字由各脚本的 `EXPECTED_ASSERTIONS` 自己守住）：

| 脚本 | 断言数 | 内容 |
| --- | --- | --- |
| `verify-config` | 27 | 默认值、迁移、输入校验、清单契约 |
| `verify-activity` | 38 | 本地时区、周一对齐、五档边界、真实 mtime 扫描、TTL 缓存 |
| `verify-host` | 21 | 真跑 `apply()` + 假 req/res，断言接口响应与落盘 |
| `verify-client` | 25 | 真跑 `apply(ctx)` + 假 fetch，断言词典、槽位、开关注销 |
| `verify-placement` | 11 | 假 hero DOM：host 插到 `_body` / 标题后、宽度同步、浮层位置、卸载清理、回退 |

加断言后忘记改数字，脚本会在最后一步失败并提示实际数量 —— 这是有意的：
「跳过/少跑」不能被报告成「通过」。

## 6. 数据源结构速查

```text
~/.dsh/
  pulse-overview-config.json                                  # 开关
  sessions/
    --D-AliuProject-dsh-plugin--/                     # 项目（路径编码后的目录名）
      session-c4f229ae-.../                           # 会话目录（两种命名）
        session.v4.jsonl.zstd                         # 只读 mtime
      01cfa264-.../
        session.v4.jsonl.zstd
```

两种会话目录命名、两种文件名都支持：

- 目录：`session-<uuid>`、`<uuid>`
- 文件：`session.jsonl.zstd`、`session.v4.jsonl.zstd`（以及未来可能出现的其他版本号）
