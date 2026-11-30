# dsh-pulse-overview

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

Switch the range with **All / 365 / 30 / 7 days**; the default is **All**.
Total tokens, longest streak and active days are whole-history concepts, so no
window is applied by default — drop to 30 or 7 days when you want the recent picture.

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

## Install

```bash
dsh plugin --profile web add dsh-pulse-overview
```

Refresh the page and open a new session.

## Settings

**Settings → Activity**:

- **Show the activity overview** — on by default
- **Show the session heat map** — on by default
- **Default metric** — whether the heat map opens on sessions or tokens

The two switches are independent; either card can be turned off alone. Turning one
off does no computation and frees the space. Changes apply immediately, no restart.

## Privacy

Everything stays local.

The plugin reads timestamps from your local session files; when token and model data
are needed it **decompresses those logs locally** and takes only usage counts and
model names. Nothing is uploaded, and no conversation text is parsed or stored.

## License

MIT
