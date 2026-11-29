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

## 发布到 npm

### 前置：配置 `NPM_TOKEN`

发布工作流（`.github/workflows/publish.yml`）从仓库 Secrets 读 `NPM_TOKEN`。

1. 打开 <https://www.npmjs.com/settings/~/tokens> → **Generate New Token** → 选 **Automation**
   （Automation 类型才能绕过 2FA，Classic 的 Publish 类型也可以）
2. 复制 token（`npm_` 开头），**只显示一次**
3. 写入仓库 Secrets：

```bash
# 需要 repo 权限的 GitHub token
gh secret set NPM_TOKEN --repo Aliuyanfeng/dsh-pulse
# 然后粘贴 npm token
```

没有 `gh` 时，用网页：仓库 → Settings → Secrets and variables → Actions →
New repository secret → Name 填 `NPM_TOKEN`。

### 发版流程

```bash
# 1. 改版本号（三处必须一致：package.json / RELEASE_NOTES 的新段落 / tag）
npm version patch --no-git-tag-version   # 或手动改 package.json

# 2. 跑一遍校验
npm run verify

# 3. 提交并打 tag
git add -A && git commit -m "chore: release v0.3.1"
git tag v0.3.1
git push origin main --tags

# 4. 在 GitHub 上创建 Release（这一步才是真正的发布按钮）
#    Release 标题与内容照抄 RELEASE_NOTES.md 里对应版本的段落
```

`publish.yml` 在 `release: published` 时触发，会做四件事：

1. **校验 tag 与 package.json 版本一致**（`v0.3.1` ↔ `0.3.1`），不一致直接失败
2. `npm pack --dry-run` 检查打包内容
3. **跑 `npm run verify`** —— 发布不可逆（同版本号不能重发），宁可多花一分钟
4. 幂等守卫：同版本已在 npm 上就跳过（删 Release 后重发不会 403）

也可以 `workflow_dispatch` 手动触发（跳过 tag 校验那一步）。

### 为什么用 token 而不是 OIDC 可信发布

OIDC（`id-token: write` + npm 侧 trusted publisher 绑定）更安全，但需要先在 npm
网页上完成一次绑定，且 `workflow_dispatch` 手动触发时 provenance 缺 ref 容易踩坑。
`NPM_TOKEN` 在任何触发方式下都可用。想换成 OIDC 时，把 `publish.yml` 里 Publish
步骤的 `env: NODE_AUTH_TOKEN` 删掉、并在 npm 侧绑定本仓库即可（dsh-soul 就是这么做的）。

## 提交到收录仓库

### `awesome-dsh-plugin`（可提 PR）

仓库：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>

**提交物是一个文件**，不是改 README（两个 README 由脚本从 `data/plugins/*.yml` 生成）：

```
data/plugins/Aliuyanfeng__dsh-pulse.yml
```

内容（本仓库根目录的 `_awesome-entry.yml` 就是它，直接复制）：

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
