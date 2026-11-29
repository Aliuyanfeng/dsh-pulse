# 发布说明

## 发布前检查

确认 `package.json` 包含：

- `name`（`dsh-pulse-overview`）
- `version`
- `main`（`index.mjs`）
- `dsh.bundle.patch`（`./cordis.patch.yml`）
- `files`

发布包应包含：

```text
index.mjs
lib/config.mjs
lib/activity.mjs
lib/sessions.mjs
client/index.mjs
assets/icon.svg
locale/*.json                 # 8 份插件展示名
cordis.patch.yml
scripts/lib/skip-report.mjs
scripts/verify-config.mjs
scripts/verify-activity.mjs
scripts/verify-host.mjs
scripts/verify-client.mjs
scripts/verify-placement.mjs
README.md
README_EN.md
LICENSE
package.json
```

> `LICENSE` 由 npm 默认包含（无需写进 `files` 白名单），但它必须是真实存在的文件，
> 否则 `npm pack` 会把这一行变成「找不到」的静默缺失。`PUBLISHING.md` / `DEBUGGING.md` /
> `RELEASE_NOTES.md` / `.github/` 只进仓库、不入包。

检查包内容：

```bash
npm pack --dry-run
```

发版前先跑一遍回归：`npm run verify`（全部通过时 rc=0）。
四个脚本都不依赖浏览器或本机 DSH，正常情况下不会跳过；将来若加了环境相关校验，
跳过必须显式打印未执行的断言数（见 `scripts/lib/skip-report.mjs`）。

> 这条命令现在也是 **CI 的发布门槛**：`publish.yml` 在 `npm pack --dry-run` 之后、
> 幂等检查之前会跑一次 `npm run verify`。发布不可逆（同版本号不能重发），
> 所以宁可多花一分钟，也不要把没跑过校验的代码推上 npm。

## 发布

### 自动发布（推荐）

仓库已配置 `.github/workflows/publish.yml`：**在 GitHub 上发布 Release 时自动发布到 npm**。
tag 由 GitHub 在发布 Release 时自动创建，本地无需手动打 tag。

发布使用 **OIDC 可信发布**（Trusted Publishing），CI 无需保存任何 token。
首次使用需在 npmjs.com 配置一次：

1. 打开 `https://www.npmjs.com/package/dsh-pulse` → `Settings` → 「Trusted publishing」。
2. 选择 **GitHub Actions**，填写：

   | 字段 | 值 |
   | --- | --- |
   | Organization or user | `Aliuyanfeng` |
   | Repository | `dsh-pulse-overview` |
   | Workflow filename | `publish.yml` |
   | Environment name | 留空 |
   | Allowed actions | 勾选 `npm publish` |

3. 保存。

> npm 保存时不会校验这些字段，填错只会在真正发布时报 `ENEEDAUTH`。
> 字段名区分大小写，需与仓库完全一致。

#### 发版流程

**第一步：本地更新版本号并推送**

```bash
# 1. 更新版本号（--no-git-tag-version 只改 package.json，不 commit 不打 tag）
npm version patch --no-git-tag-version

# 2. 同步 client/index.mjs 的 `const VERSION`（设置页标题旁显示）—— 漏改则版本徽标与实际不符
grep -n "const VERSION" client/index.mjs

# 3. 在 RELEASE_NOTES.md 顶部加一节

# 4. 跑校验
npm run verify

# 5. 提交并推送
git add -A
git commit -m "chore: release v0.1.1"
git push origin main
```

**第二步：在 GitHub 上发布 Release**

1. 打开仓库 → Releases → **Draft a new release**。
2. Tag 填 `v0.1.1`（必须与 `package.json` 的 version 完全一致，CI 会校验）。
3. 正文可以直接粘贴 `RELEASE_NOTES.md` 里这一节。
4. 点击 **Publish release** → `publish.yml` 自动跑校验并发布。

### 手动发布（应急）

```bash
npm run verify
npm publish --access public
```

需要本机已 `npm login`。OIDC 的溯源证明只有 CI 发布时才会生成。

## 幂等与回滚

- `publish.yml` 有幂等守卫：同版本已在 npm 上时打印 warning 并跳过，不会 403 失败。
- npm 不允许覆盖已发布版本。发现严重问题时的做法：
  - 小问题：发一个 patch 版本。
  - 严重问题：`npm deprecate dsh-pulse@0.1.0 "原因与替代版本"`，再发修复版本。
    不要尝试 `npm unpublish` —— 24 小时内也只在极少数情况下被允许，且会破坏已安装用户的锁文件。
