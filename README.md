# dsh-pulse-overview

[简体中文](./README.md) | [English](./README_EN.md)

[![XERJ Corpus Hub contributor](https://hub.xerj.org/contributors/Aliuyanfeng/badge.svg)](https://hub.xerj.org/contributors/Aliuyanfeng)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![npm version](https://img.shields.io/npm/v/dsh-pulse-overview)](https://www.npmjs.com/package/dsh-pulse-overview)
[![npm downloads](https://img.shields.io/npm/dm/dsh-pulse-overview)](https://www.npmjs.com/package/dsh-pulse-overview)
[![GitHub stars](https://img.shields.io/github/stars/Aliuyanfeng/dsh-pulse?style=social)](https://github.com/Aliuyanfeng/dsh-pulse/stargazers)
[![GitHub issues](https://img.shields.io/github/issues/Aliuyanfeng/dsh-pulse)](https://github.com/Aliuyanfeng/dsh-pulse/issues)
[![GitHub last commit](https://img.shields.io/github/last-commit/Aliuyanfeng/dsh-pulse)](https://github.com/Aliuyanfeng/dsh-pulse/commits)
[![GitHub repo size](https://img.shields.io/github/repo-size/Aliuyanfeng/dsh-pulse)](https://github.com/Aliuyanfeng/dsh-pulse)
[![Verify](https://github.com/Aliuyanfeng/dsh-pulse/actions/workflows/ci.yml/badge.svg)](https://github.com/Aliuyanfeng/dsh-pulse/actions/workflows/ci.yml)
[![Publish](https://github.com/Aliuyanfeng/dsh-pulse/actions/workflows/publish.yml/badge.svg)](https://github.com/Aliuyanfeng/dsh-pulse/actions/workflows/publish.yml)

给 [DeepSeek Harness](https://github.com/deepseek-ai) 的**新会话页面**加两块统计：

1. **活动概览** —— 一张 2 × 4 的指标卡，八项数据一眼看完；
2. **活跃度热力图** —— 最近一年每天有多活跃，像 GitHub 的贡献格子。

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

八项指标，一张 2 × 4 的栅格：

| 指标 | 说明 |
| --- | --- |
| 会话数 | 一共开过多少个会话 |
| 消息数 | 实际结算过的消息条数 |
| 总 Token | 累计消耗的 token |
| 活跃天数 | 有记录的天数 |
| 当前连续 | 到今天为止连续活跃了几天 |
| 最长连续 | 历史最长连续活跃记录 |
| 活跃时段 | 你最常在一天里的哪个小时干活 |
| 常用模型 | 用得最多的那个模型 |

上方可以切换 **今天 / 全部 / 365 天 / 30 天 / 7 天** 五个时间范围，默认「今天」——
打开新会话时最想先知道的是「我今天干了多少」，历史总量切到「全部」看。

**「当前连续」「最长连续」不受窗口影响**：连续天数是多日概念，按窗口截断的话
「今天」档下会恒为 1，那就不是连续天数了。所以这两个数字始终按全历史算，
其余六项跟着窗口走。

底部有一条 **24 小时消息分布**，最高那根柱子实心显示，一眼看出你的作息。

## 活跃度热力图

最近一年每天一个格子，颜色越深当天越活跃。

顶部可切换 **会话数 / Token 用量** 两种口径，共用同一张网格与日期轴，切换时格子位置不动。
鼠标悬停显示具体日期与数值。

## 「≈ N 部书」

Token 总量换算成「相当于读了多少部书」—— token 数字没有直觉，书有。

换算基于**新内容**（你实际读入的与模型生成的部分），不把重复读取的上下文算进去：
重度使用时重复读取能占到九成以上，拿它比作「读了多少书」会严重虚高。
悬停可以看到两种口径的完整数字。

书目 58 部，覆盖计算机、科学、科幻、历史、小说、传记与大型参考书，
按用量自动挑最贴切的那一部。

## 显示在哪

**新会话页面**大标题的正下方，与输入框同宽的两张卡片，上下排列：活动概览在上，热力图在下。
窗口缩放时跟着变宽变窄。

开始第一轮对话后，这个区域会随宿主一起消失 —— 这是宿主本来的行为。

## 截图

**活动概览（浅色）**

![活动概览：八项指标、四个时间范围、24 小时分布与「≈ N 部书」](./screenshots/overview-light.png)

**活动概览（深色）**

![同一张卡在深色主题下](./screenshots/overview-dark.png)

**活跃度热力图（浅色）**

![热力图：最近一年每天一格，会话数与 Token 共用同一张网格](./screenshots/heatmap-light.png)

**活跃度热力图（深色）**

![同一张网格在深色主题下](./screenshots/heatmap-dark.png)

## 安装

```bash
dsh plugin --profile web add dsh-pulse-overview
```

装完刷新页面，新开一个会话即可看到。

## 设置

**设置 → 活跃度**（左侧导航项的图标是一张柱状图，不是设置齿轮）：

- **显示活动概览** —— 开关，默认开
- **显示会话热力图** —— 开关，默认开
- **默认指标** —— 热力图默认按会话数还是 Token 显示

两个开关相互独立，可以只留其中一张卡。关掉之后不做任何统计，也不占位置。
重新打开即时生效，不需要重启。

开关与分段控件都用宿主自己的设计 token 与尺寸（36 × 20 的开关、28 高的分段轨道），
和设置页里其它栏目看起来是同一套东西：

![设置页：开关与默认指标切换（浅色 / 深色）](./screenshots/settings-preview.png)

## 隐私

全部在本地完成。

插件读取本地会话文件的时间戳；在需要 Token 与模型数据时，**在本地**解压会话日志，
只取出用量计数与模型名。不上传任何内容，不解析、不保存对话正文。

插件的 HTTP 路由接入了宿主的准入校验：只有 DSH 自己的前端能调用它们，浏览器里
其他网页发来的请求会被拒绝。DSH 0.3.0 起走 WebServer 的路由准入策略
（`auth: 'required'`）；旧版 DSH 仍保留 `connection.requestRejection` 手动校验兜底，
校验本身出错时按拒绝处理 —— 安全边界失败时关闭，而不是放行。

兼容 DSH `0.2.2-rc.5`、`0.3.0-rc.1` 与 `0.4.0-rc.1`（`peerDependencies` 范围为
`>=0.2.2-rc.5 <0.5.0-0`）。

## 许可证

MIT
