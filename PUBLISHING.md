# 发布与收录

这份文档说明两件事：怎么把新版本发到 npm，以及怎么把插件提交到各个收录仓库。

## 包名为什么是 `dsh-pulse-overview`

npm 上的 `dsh-pulse` **已被他人占用**（`lightgrey/dsh-pulse`，功能与本插件重叠：
usage/cost observatory + heatmap）。因此：

| | 值 |
| --- | --- |
| npm 包名 | `dsh-pulse-overview` |
| GitHub 仓库名 | `dsh-pulse` |
| 安装命令 | `dsh plugin --profile web add dsh-pulse-overview` |

**这个不一致是刻意的**：仓库名描述「这是什么」，包名必须全局唯一。改包名时
`verify-config` 会检查它（见 `scripts/verify-config.mjs` 的「包名与版本」）。

配置文件名也随之改了（`pulse-overview-config.json` / `pulse-overview-token-index.json`），
避免与别人的 `dsh-pulse` 共用同一份配置。

## 维护节奏：DSH 升级后先跑兼容性自检

DSH 装载插件前会用 `@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility`
校验 `peerDependencies`（只校验 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*` 开头的
条目，比较对象是 DSH 运行时版本，判定式为
`semver.satisfies(runtime, range, { includePrerelease: true })`）。
因此每进一条新的 minor 线（0.3 → 0.4），都要重跑一次自检：

```bash
# 只看某个运行时版本（desktop 的 app.asar 路径纯 Node 读不了时用这个）
node scripts/verify-compat.mjs --runtime 0.4.0-rc.1

# 有可读的 DSH 安装时，对着宿主原生判定（--dsh 可指定安装目录或 dsh-app-boot 目录）
node scripts/verify-compat.mjs
node scripts/verify-compat.mjs --dsh "D:\...\node_modules\@deepseek-ai\dsh"

# 全量回归
npm run verify
```

- 通过 → 无需动作。
- 不通过 → 推荐把上界放宽为 `>=<最低支持版本> <下一条线>-0`，升版本再发。
  **别只改范围**：peer 通过 ≠ 代码兼容，还要逐项核对插件用到的宿主 API / 槽位 /
  DOM 挂载点 / 主题 token / 会话日志格式，核查清单见 `RELEASE_NOTES.md` 中
  0.3.13 与 0.3.14 的段落。
- `npm run verify` 已包含 `verify-compat`：定位不到 DSH 时它会明确打印跳过
  （不算通过）；CI 上没有 DSH 因此是跳过，本地 `npm run verify:strict` 把跳过当失败。

## 发布到 npm

发布使用 **OIDC 可信发布（Trusted Publishing）**：CI **不保存任何 token**，
也不需要 `NPM_TOKEN` secret。runner 用 `id-token: write` 拿一份短期 OIDC 令牌，
npm 侧凭「仓库 + 工作流文件名」的绑定关系认这份令牌；溯源证明（provenance）
自动生成，无需 `--provenance` 参数。

### 首次配置：在 npmjs.com 上绑定一次（只需一次，不进代码）

1. 先把包发布一次**建立条目**（OIDC 只能在已存在的包上绑定）：

   ```bash
   # 本地手动发第一次（需要一个 Automation token，只用这一次）
   npm login                    # 或 npm config set //registry.npmjs.org/:_authToken=npm_xxx
   npm publish --access public
   ```

   > 这一步无法用 OIDC 完成 —— 包还不存在时没有 Settings 页面可绑。
   > 之后的所有版本都走 CI，不再需要 token。

   **创建 token 时必须勾选「Bypass 2FA」。** npm 已从「Classic token（Automation /
   Publish 二选一）」改版为**只有 Granular access token**，「Bypass 2FA」是创建时的
   一个勾选项、**默认关闭**。不勾的表现不是创建失败，而是发布那一刻报 `EOTP`：

   ```text
   npm error code EOTP
   npm error This operation requires a one-time password.
   ```

   勾错两次才发现很浪费，所以仓库根目录留了一个探测脚本：

   ```bash
   node scripts/check-npm-token.mjs <npm_token>
   # ✓ token 有效，用户：aliuyanfeng
   #   bypass_2fa: true
   # ✓ 可以无 OTP 发布
   ```

   它读 `/-/npm/v1/tokens` 的元数据判断，不试发布、不改任何状态。
   临时绕过也可以：`npm publish --otp=<6位码>`。

2. 打开 `https://www.npmjs.com/package/dsh-pulse-overview` → **Settings** →
   **Trusted publishing**。

3. 选择 **GitHub Actions**，填写：

   | 字段 | 值 |
   | --- | --- |
   | Organization or user | `Aliuyanfeng` |
   | Repository | `dsh-pulse` |
   | Workflow filename | `publish.yml` |
   | Environment name | 留空 |
   | Allowed actions | 勾选 `npm publish` |

4. 保存。

> npm 保存时**不会校验**这些字段，填错只会在真正发布时报 `ENEEDAUTH`。
> 字段名区分大小写，需与仓库完全一致（注意 `Repository` 填 `dsh-pulse`，
> 不是包名 `dsh-pulse-overview`）。

### 发版流程

```bash
# 1. 改版本号（package.json 与 RELEASE_NOTES.md 的新段落要一致）
npm version patch --no-git-tag-version   # 或手动改 package.json

# 2. 跑一遍校验
npm run verify

# 3. 提交
git add -A && git commit -m "chore: release v0.3.1"
git push origin main
```

4. **在 GitHub 上创建 Release**（这一步才是真正的发布按钮）：
   - Tag 填 `v0.3.1`（GitHub 会自动创建这个 tag，本地不用手动打）
   - 标题与内容照抄 `RELEASE_NOTES.md` 里对应版本的段落

`publish.yml` 在 `release: published` 时触发，会做五件事：

1. 升级 npm CLI（OIDC 要求 ≥ 11.5.1）
2. **校验 tag 与 package.json 版本一致**（`v0.3.1` ↔ `0.3.1`），不一致直接失败
3. `npm pack --dry-run` 检查打包内容
4. **跑 `npm run verify`** —— 发布不可逆（同版本号不能重发），宁可多花一分钟
5. 幂等守卫：同版本已在 npm 上就跳过（删 Release 后重发不会 403）

### 发布后必须做的验证

`npm view` 能查到版本 **不等于**包可用。首次发布（0.3.0）踩过的坑：

**tarball 有 CDN 传播延迟，约 3 分钟。** 这段时间里 `npm view` 已经返回
正确的版本号与 tarball URL，但实际 GET 那个 URL 是 404，`npm pack` 会报一条
**误导性**的错误：

```text
npm error 404 This package name is not valid, because
npm error 404  1. name can only contain URL-containing characters
```

这不是名字问题（名字明明是合法的）。判断发布是否真的成功，看元数据里的
`time` 字段有没有这一版，而不是看 tarball 能否立刻下载：

```bash
npm view dsh-pulse-overview time --json | grep '"0.3.0"'
```

**三件套验证**（缺一不可）：

```bash
# 1. 真从 npm 下载（不是读缓存）
npm pack dsh-pulse-overview@0.3.0

# 2. 解包并确认运行期文件齐全
tar -xzf dsh-pulse-overview-0.3.0.tgz
ls package/index.mjs package/client/index.mjs package/cordis.patch.yml

# 3. 入口可加载
node --input-type=module -e "import('file:///<abs>/package/index.mjs').then(m => console.log(Object.keys(m)))"
# → [ 'apply', 'name' ]
```

### 关于 `0.0.0-stage`

包不存在时首次 `npm publish`，npm 会先建一个 **`0.0.0-stage` 占位版本**
（staged publishing 机制）。它公开可见，且**删不掉**：

```text
npm error 403 Granular access tokens that bypass two-factor authentication
may not perform this action.
```

`bypass_2fa` 的 granular token 被禁止 unpublish（见 npm 的
`npm-gat-bypass2fa-deprecation`）。它无害 —— `latest` 指向的是真正的版本，
占位符只是历史遗留。留着即可。

也可以 `workflow_dispatch` 手动触发（跳过 tag 校验那一步）。

### 与 dsh-soul 的差异

没有差异 —— `publish.yml` 与 `dsh-soul` 是同一套（同为 OIDC、同样五道闸门）。
`dsh-soul` 从 2026-09-01 的 `d6e63cf` 起就是 OIDC，从未用过 `NPM_TOKEN`。

## 提交到收录仓库

### `awesome-dsh-plugin`（可提 PR）

仓库：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>

**提交物是一个文件**，不是改 README（两个 README 由脚本从 `data/plugins/*.yml` 生成）：

```
data/plugins/Aliuyanfeng__dsh-pulse.yml
```

内容就在本仓库的 `contrib/awesome-dsh-plugin.yml`，直接复制：

```yaml
url: https://github.com/Aliuyanfeng/dsh-pulse
name: Aliuyanfeng/dsh-pulse
category: usage
icon: https://raw.githubusercontent.com/Aliuyanfeng/dsh-pulse/main/assets/icon-180.png
description:
  en: '...'
  zh: '...'
```

CI 会自动检查这几点（不合格直接红叉，不经过人）：

- **文件名**必须等于 `url` 推出的 slug：`owner__repo.yml`
- **url** 必须是 `https://github.com/owner/repo` 形状
- **category** 必须是 24 个合法值之一（`agi` `ui` `usage` `theme` `model` `identity`
  `session` `memory` `tools` `wsl` `browser` `vision` `voice` `docs` `skill` `workflow`
  `git` `notify` `dev` `security` `remote` `market` `fun`）
- **description.en** 必填、非空、**单行**、以句号结尾
- **icon / tarball** 出现时必须托管在 GitHub，且类型正确（位图 `.png/.jpg/.jpeg/.webp`，
  **不收 SVG** —— 所以仓库里放了 `assets/icon-180.png`）
- **不要在文件里写注释**：YAML 里的东西就是数据

分类选 `usage` 而不是 `ui`：同类的 `dsh-heatmap`、`dsh-usage-analytics`、
`dsh-usage-dashboard-plus` 都用 `usage`。

本地预检（不装依赖也能跑）：`node scripts/generate-readme.mjs` 会跑与 CI 同一套校验。

### `dsh-market`（不能提 PR）

仓库：<https://github.com/dsh-market/dsh-market>

这是**市场客户端本身**，不是收录清单 —— 它从 npm registry 抓包。**发到 npm 就等于
被它收录**，不需要 PR。

### `LivXue/dsh-plugin-shop`（可提 issue / PR）

仓库：<https://github.com/LivXue/dsh-plugin-shop>（665 stars，每日刷新，发布前人工审核）

描述写的是「sourced across the Internet, reviewed before publishing」，即**自动抓取
+ 人工审核**。它的 `pull_request_creation_policy` 是 `all`，所以也可以提 PR 或 issue
主动告知，但不保证有固定格式。

### `zhu1090093659/dsh-web`（不能直接提 PR）

仓库：<https://github.com/zhu1090093659/dsh-web>（10687 stars，`pull_request_creation_policy: collaborators_only`）

**只接受协作者 PR**。想收录只能开 issue 请求，或等它自己抓取。
