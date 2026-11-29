# dsh-pulse

Two additions to [DeepSeek Harness](https://github.com/deepseek-ai)'s New Session screen:

1. **Activity overview** — sessions / messages / total tokens / active days / current streak /
   longest streak / peak hours / top model in a 2 × 4 metric grid, with all / 365 / 30 / 7-day ranges;
2. **Activity heat map** — how active each day of the past year was, with **session count** and
   **token usage** sharing one grid.

The cards are built from the host's own design tokens (same fill, hairline stroke, corners and shadow
as the composer below them), and the palette follows the host's achromatic-chrome rule: accents are
DeepSeek brand blue, level 0 is the host's skeleton grey.

![Overview + heat map preview (light / dark, real data)](docs/overview-preview.png)

```
┌ Overview  [All] [365 days] [30 days] [7 days]                  ┐
│   All 140 sessions                                              │
│  ┌Sessions┐ ┌Messages┐ ┌Tokens┐ ┌Active days┐                  │
│  │  140   │ │ 48,589 │ │ 1.49B │ │   58 d    │                  │
│  └────────┘ └────────┘ └───────┘ └───────────┘                  │
│  ┌Streak┐ ┌Longest┐ ┌Peak hour┐ ┌Top model┐                    │
│  │ 7 d  │ │  8 d   │ │  17:00   │ │ v4.1-…  │                    │
│  └──────┘ └────────┘ └──────────┘ └─────────┘                    │
│   00:00 ▁▁▂▂▅▃▁▁▂▃▃▃▆▂▂▂▁▂▃▃▁▁▂▁ 23:00                          │
│              ≈ 8.9 × 《二十四史》                                │
└─────────────────────────────────────────────────────────────────┘
┌ Activity  [Sessions] [Tokens]                  139 sessions   Less ▢ ▢ ▣ ▣ ▣ More ┐
│  ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▢ ▣ ▣ ▢ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ ▣ …              │
│  Jan        Feb        Mar        Apr        May        Jun        Jul …          │
└──────────────────────────────────────────────────────────────────────────────────┘
```

## Activity overview

- **Eight metrics** aligned with mainstream coding clients' home dashboards.
- **Time range**: all / 365 / 30 / 7 days, defaulting to **all**. Total tokens, longest streak
  and active days are whole-history concepts; a half-year window silently truncates them.
  Widening costs nothing (mtimes are scanned in full and the index already stores every date).
  The 365 tier lines up with the heat map's one-year grid. Invalid values fall back to "all".
- **Active days under "all"** shows the real span (earliest data through today) as its subtitle
  instead of a constant window length.
- **Footer (DSH-specific)**: a 24-hour message histogram (peak bar solid) plus an
  "≈ N books" conversion — token counts have no intuition until expressed as how many
  books that would be. It uses the **new-content** basis (input + output, excluding
  cacheRead); the difference between the two bases appears on hover. Under heavy use
  cacheRead can be 96% (the same context re-read), so comparing the repeat-inclusive
  total to "books read" would be badly inflated.
- **Sources**: sessions / active days / streaks come from session mtimes (same source as the
  heat map); messages / tokens / peak hours / top model come from the token index's v2 day
  buckets, whose accounting matches the host's `token-meter` exactly.
- **Peak hours** weight by **messages**, not tokens: one large overnight task would skew a
  token histogram entirely; message counts track "when a human uses it".
- **Top model** comes from `message.source` on assistant messages (the provider/model that
  actually settled), not `request/header` (request config, which drifts after retries or
  model switches); ranked by windowed tokens, top three, the cell shows the model segment
  with the full `provider/model` on hover.
- **Switch**: "Show the activity overview" in settings, on by default; when off, the slot is
  unregistered, no requests are sent, and the session folder is not scanned — same semantics
  as the heat map switch.

## Where it appears

The **New Session / empty state** screen — directly below the big headline ("Into the Unknown"),
above the workspace options row and the composer, horizontally centered. It is a rounded card **as wide as the composer
below** (measured from `[data-composer-card]` at runtime, so it follows window resizes): title on
the left, total and legend on the right, month labels under the grid.

The host exposes no slot in that position (`conversation.hero.options` lives in the workspace
row below), so the plugin uses its slot registration only as a "when to show" switch and portals
the content into the container right after the hero headline. If the host structure changes and
the mount point cannot be found, it falls back to inline rendering in the workspace row after
1.5 s — still functional, just in the old spot.

Once the first turn starts the hero area disappears and the heat map goes with it (that is the
host's own behavior; this plugin adds no other entry point).

Settings (**Settings → Activity**) has a single switch and one line of explanation.
No sidebar icon, no permanent space taken.

## Install

```bash
dsh plugin --profile web add dsh-pulse-overview
```

For local development you can install the directory directly:

```bash
dsh plugin --profile web add <path>/dsh-pulse
```

Reload the DSH web page and open a new session.

## The switch

"Show the session heat map" is **on** by default — it is the plugin's only feature.

Turning it off does not hide the widget with CSS. It:

- **unregisters** the heat map slot (the host no longer renders it, the component never mounts);
- stops requesting `GET /api/pulse/activity`;
- makes the server return an empty payload without **scanning** the session folder, even if asked.

Turning it back on takes effect immediately; no restart.

## Data source

```text
<DSH_HOME or ~/.dsh>/sessions/<project>/<sessionDir>/session*.jsonl.zstd
```

- `<sessionDir>` comes in two shapes: `session-<uuid>` and bare `<uuid>`. Both are recognized.
- Session files carry a version segment (observed: `session.v4.jsonl.zstd`); the plugin matches
  `session*.jsonl.zstd` so both names work.
- **Only the file mtime is read** — nothing is decompressed or parsed. One session directory
  contributes one cell on one day.
- mtime is a UTC instant, so it is converted to a **local** calendar day. (Taking the first 10
  characters of an ISO string would push sessions between 00:00 and 08:00 in UTC+8 onto the
  previous day.)
- Missing folder, permission errors, a single unreadable project: skipped, partial data is
  returned, nothing throws.

Counting rules:

| Value | Meaning |
| --- | --- |
| Per-day value | Number of session directories whose newest file mtime falls on that local day |
| Default window | Last 53 weeks (371 days, one year), Monday on the first row of each column |
| Last column | The current week; future days render as transparent placeholders and never count |
| Levels | `0` / `1-2` / `3-5` / `6-9` / `10+` |

## HTTP API

### "≈ N books"

The basis is **1 Chinese character ≈ 1.5 tokens**, verifiable against the reference
implementation (it shows "4.1M tokens ≈ 9.1 × 《三体·地球往事》", and that book is
about 300k characters → 300k × 1.5 = 450k tokens, 4.1M / 450k ≈ 9.1).

Selection: only works with a multiple ≥ 1 are considered (never "0.3 × 红楼梦"), and
the pick minimizes log-distance to **8** — perceptual gaps between 1.5× and 8× are
proportional, not additive. Three wordings: regular (`≈ 8.9 × 《二十四史》`),
under (`Less than one 《活着》`), and beyond (`More than 83 × 《四库全书》`).

The table holds **58 works** across CS / science / sci-fi / history / fiction /
biography / reference. Only **Chinese works** set the basis: English words
(≈ 1.3 tokens each) and Chinese characters (≈ 1.5) are different units, and mixing
them makes multiples incomparable — hence 《中国大百科全书》 rather than the
Britannica. Each work carries a character-count confidence mark.

### `GET /api/pulse/overview?range=all`

Aggregated overview data. `range` accepts `all` (default, also `0`) / `365` / `30` / `7`; invalid values fall back to
`all`, finite windows snap to the nearest tier.

```json
{
  "ok": true,
  "enabled": true,
  "range": 0,
  "spanDays": 108,
  "today": "2026-11-29",
  "sessions": 139,
  "messages": 48668,
  "tokens": 14940000000,
  "freshTokens": 536000000,
  "books": { "count": "8.9", "name": "《二十四史》", "under": false, "beyond": false },
  "activeDays": 58,
  "currentStreak": 7,
  "longestStreak": 8,
  "peakHour": "17:00",
  "topModels": [{ "model": "workbuddy/deepseek-v4.1-flash", "tokens": 2940900000 }],
  "hours": [0, 0, "...", 8741],
  "index": { "ready": true, "running": false, "scanned": 139, "total": 139, "partial": false }
}
```

- `range: 0` means "all time"; `spanDays` is the real span from the earliest record through today.
- `hours` is a 24-bucket histogram of settled messages per local hour; `peakHour` is the peak bucket.
- Messages / tokens / hours / models depend on the token index: requests kick it in the
  background (throttled), numbers are returned as known while `index.partial` is true and the
  client polls until the index is ready.
- A streak does not break just because today has no activity yet: the current streak counts
  back from yesterday and resumes naturally after today ends.
- When the overview switch is off the route returns `{ "ok": true, "enabled": false }` and
  scans nothing.

### `GET /api/pulse/activity?weeks=53`

```json
{
  "ok": true,
  "enabled": true,
  "weeks": 53,
  "days": [{ "date": "2026-11-27", "count": 3, "level": 1 }],
  "max": 12,
  "total": 88,
  "today": "2026-11-27"
}
```

- `days` always has `weeks * 7` entries, from the Monday of the first column to the Sunday of
  the last. Each entry carries `level` (0–4), so the client renders in array order without any
  date math.
- `today` lets the client draw future cells as transparent placeholders.
- Results are cached server-side for **60 seconds**. Invalid `weeks` falls back to 53; values
  outside 1–53 are clamped.
- When the switch is off the route returns
  `{ "ok": true, "enabled": false, "weeks": 0, "days": [], "max": 0, "total": 0, "today": null }`
  and does **not** scan anything.

### `GET /api/pulse/config` / `POST /api/pulse/config`

```json
{ "ok": true, "config": { "heatmapEnabled": true, "overviewEnabled": true }, "configError": null }
```

`POST` requires `application/json`; booleans `heatmapEnabled` / `overviewEnabled` and the
`metric` enum are whitelist-validated.

## Configuration

`<DSH_HOME>/pulse-overview-config.json` (sibling of, and separate from, `soul-config.json`):

```json
{
  "heatmapEnabled": true
}
```

A corrupt file falls back to the defaults (enabled) and reports `configError` to the settings
page; fixing the file recovers on the next read without a restart.

## Colors

Everything comes from theme tokens, so light and dark themes both work with no literal colors:

- card: `--dsw-specific-input-major` fill + `--dsw-elevation-stroke` hairline +
  `--dsw-shadow-lv1` shadow + `--dsw-radius-lg` corners — the exact same set as InputBar's `.card`;
- level `0`: `var(--dsw-alias-bg-skeleton)` (the host's own skeleton grey)
- levels `1`–`3`: `color-mix(in srgb, var(--dsw-static-deepseek-500) N%, transparent)`
  with N = 26 / 48 / 72
- level `4`: `var(--dsw-static-deepseek-500)`

Not green: green carries the "success state" meaning in the host, and a 371-cell green grid makes
the whole New Session screen read as a stream of success events. Brand blue keeps the host's
achromatic chrome and still says "this is DeepSeek Harness data".

Cells are square (`aspect-ratio: 1`) with 2px corners and a 3px gap; hovering scales a cell to
128% with an outline and opens a card with the date and the current metric's value (no native `title`).

## Development

```bash
npm run verify          # seven offline, dependency-free checks
npm run verify:strict   # skip = failure (nothing skips today)
```

| Script | Covers |
| --- | --- |
| `verify-config` | defaults, dirty-data fallback, input validation, manifest contract |
| `verify-activity` | local-timezone aggregation, Monday alignment, level boundaries, generation choice, real mtime scan, 60s cache |
| `verify-token-index` | zstd frame scan, usage fold rules, cross-day replacement, incremental resume, torn frames, persisted reuse |
| `verify-host` | runs `apply()` for real and asserts route responses, switch semantics, config on disk |
| `verify-client` | runs `apply(ctx)` for real and asserts 8 dictionaries, slot order, unregistration when off, style contract |
| `verify-render` | renders the component with a mini React: metric switch, levels, progress, tooltip, styles |
| `verify-placement` | fake hero DOM: portal under the headline, cleanup on unmount, fallback when the mount point is missing |

## Limitations (v0.2)

- Sessions count by mtime: a session with hundreds of turns still counts as one session that day.
- The token index takes ~20s to build the first time (depends on history size); progress is shown
  meanwhile, and later updates are incremental.
- Token level thresholds (10M/50M/150M/500M per day) are fixed values calibrated on one heavily-used
  machine. Usage profiles that differ by orders of magnitude will see a skewed histogram; there is no
  per-user quantile adaptation yet.
- No per-project / per-model breakdown, no separate report page.
- No sidebar icon, no chart library.

## Privacy

Everything is local. The plugin reads **mtimes** under `<DSH_HOME>/sessions`; for the token view it
decompresses session logs locally and extracts only the `usage` counters — it never uploads anything,
never parses or stores conversation text, and the index only records how many tokens a day had.

## License

MIT
