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

Two statistics panels for [DeepSeek Harness](https://github.com/deepseek-ai)'s **New Session** screen:

1. **Activity overview** — a 2 × 4 metric grid, eight numbers at a glance;
2. **Activity heat map** — how active each day of the past year was, like GitHub's contribution graph.

![Overview + heat map preview (light / dark, real data)](docs/overview-preview.png)

```
┌ Overview  [All] [365 days] [30 days] [7 days]                  ┐
│   All 140 sessions                                             │
│  ┌Sessions┐ ┌Messages┐ ┌Tokens┐ ┌Active days┐                  │
│  │  140   │ │ 48,668 │ │ 1.49B │ │   58 d    │                  │
│  └────────┘ └────────┘ └───────┘ └───────────┘                  │
│  ┌Streak┐ ┌Longest┐ ┌Peak hour┐ ┌Top model┐                    │
│  │ 7 d  │ │  8 d   │ │  17:00   │ │ v4.1-…  │                    │
│  └──────┘ └────────┘ └──────────┘ └─────────┘                    │
│   00:00 ▁▁▂▂▅▃▁▁▂▃▃▃▆▂▂▂▁▂▃▃▁▁▂▁ 23:00                          │
│              ≈ 8.9 × 《二十四史》                                 │
└─────────────────────────────────────────────────────────────────┘
┌ Activity  [Sessions] [Tokens]                  139 sessions   Less ▢ ▢ ▣ ▣ ▣ More ┐
│  ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▣ ▣ ▢ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ …              │
│  Jan        Feb        Mar        Apr        May        Jun        Jul …          │
└──────────────────────────────────────────────────────────────────────────────────┘
```

## Activity overview

Eight metrics in a 2 × 4 grid:

| Metric | Meaning |
| --- | --- |
| Sessions | How many conversations you have started |
| Messages | How many messages actually settled |
| Tokens | Cumulative token spend |
| Active days | Days with any activity |
| Current streak | Consecutive active days up to today |
| Longest streak | Your all-time longest run |
| Peak hours | The hour of day you work most |
| Top model | The model you reach for most |

Switch the range with **Today / All / 365 / 30 / 7 days**; the default is **Today** —
what you want first when opening a new session is "how much did I do today"; the
all-time total is one click away.

**Current and longest streak ignore the window**: a streak is inherently a multi-day
concept. Truncating it to the window would pin it at 1 in the Today view, which is no
longer a streak. Those two always use the full history; the other six follow the window.

A **24-hour message histogram** sits at the bottom, peak bar filled solid, so your
daily rhythm is visible at a glance.

## Activity heat map

One cell per day for the past year; darker means more active that day.

Toggle between **session counts** and **token usage** at the top — both share the same
grid and date axis, so cells never move when you switch. Hover shows the exact date
and value.

## "≈ N books"

Total tokens expressed as how many books that would fill — raw token counts have no
intuition, books do.

The conversion uses **new content** (what you actually read in and what the model
generated), excluding repeated context reads: under heavy use, re-reads can account
for more than ninety percent, and counting them would badly inflate "books read".
Hover to see both figures.

The shelf holds 58 works across computer science, science, sci-fi, history, fiction,
biography and large reference collections; the closest-fitting one is picked
automatically from your volume.

## Where it appears

Directly beneath the big heading on the **New Session** screen: two cards stacked
vertically, as wide as the composer below them, resizing with the window.

Once the first exchange begins, this area disappears along with the host's own
hero region — that is the host's behaviour, not something this plugin adds.

## Screenshots

**Activity overview (light)**

![Activity overview: eight metrics, four ranges, 24-hour histogram and "≈ N books"](./screenshots/overview-light.png)

**Activity overview (dark)**

![The same card in dark mode](./screenshots/overview-dark.png)

**Activity heat map (light)**

![Heat map: one cell per day for the past year, sessions and tokens share one grid](./screenshots/heatmap-light.png)

**Activity heat map (dark)**

![The same grid in dark mode](./screenshots/heatmap-dark.png)

## Install

```bash
dsh plugin --profile web add dsh-pulse-overview
```

Refresh the page and open a new session.

## Settings

**Settings → Activity** (its nav item shows a bar-chart glyph, not the settings gear):

- **Show the activity overview** — on by default
- **Show the session heat map** — on by default
- **Default metric** — whether the heat map opens on sessions or tokens

The two switches are independent; either card can be turned off alone. Turning one
off does no computation and frees the space. Changes apply immediately, no restart.

The switches and the segmented control use the host's own design tokens and
dimensions (a 36 × 20 switch, a 28-high segmented track), so this section looks like
the same family as every other settings section:

![Settings: switches and default-metric segmented control (light / dark)](./screenshots/settings-preview.png)

## Privacy

Everything stays local.

The plugin reads timestamps from your local session files; when token and model data
are needed it **decompresses those logs locally** and takes only usage counts and
model names. Nothing is uploaded, and no conversation text is parsed or stored.

The plugin's HTTP routes go through the host's access check: only DSH's own front
end can call them, and requests from other pages open in your browser are rejected.
DSH 0.3.0 and newer enforce this through the WebServer route admission policy
(`auth: 'required'`); older DSH versions still use the manual
`connection.requestRejection` check as a fallback, and a throwing check fails closed
rather than open.

Supports DSH `0.2.2-rc.5`, `0.3.0-rc.1` and `0.4.0-rc.1` (`peerDependencies` range
`>=0.2.2-rc.5 <0.5.0-0`).

## License

MIT
