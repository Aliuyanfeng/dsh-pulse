"""Render the dsh-pulse overview + heat map preview from real payload + real theme tokens.

Draws the geometry the CSS produces (2x4 metric grid, 24-bar sparkline, 53x7 heat
map) so the visual can be reviewed without a browser (the sandbox blocks Chrome's
mojo IPC). Mirrors client/index.mjs: same tokens, same spacing, same type scale.
"""

import json
from PIL import Image, ImageDraw, ImageFont

PAYLOAD = json.load(open("D:/AliuProject/dsh-plugin/tmp/overview.json", encoding="utf-8"))

# Theme tokens copied from deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css
LIGHT = {
    "bg": "#f7f8fa",
    "card": "#ffffff",
    "layer2": (38, 49, 72, 13),
    "stroke": (0, 0, 0, 26),
    "skeleton": (0, 0, 0, 10),
    "label_primary": "#0f1115",
    "label_secondary": "#4c4f57",
    "label_tertiary": "#81858c",
    "label_caption": "#adb2b8",
    "deepseek": (65, 118, 230),
    "shadow": (0, 0, 0, 8),
}
DARK = {
    "bg": "#0f1115",
    "card": "#2c2c2e",
    "layer2": (255, 255, 255, 16),
    "stroke": (255, 255, 255, 31),
    "skeleton": (255, 255, 255, 20),
    "label_primary": "#f5f6f7",
    "label_secondary": "#adb2b8",
    "label_tertiary": "#7a808a",
    "label_caption": "#65676b",
    "deepseek": (122, 170, 255),
    "shadow": (0, 0, 0, 40),
}

LEVEL_ALPHA = {0: None, 1: 0.26, 2: 0.48, 3: 0.72, 4: 1.0}

SCALE = 2


def font(size, bold=False):
    candidates = [
        ("C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc"),
        ("C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf"),
    ]
    for path in candidates:
        try:
            return ImageFont.truetype(path, size * SCALE)
        except OSError:
            continue
    return ImageFont.load_default()


def blend(fg, alpha, bg):
    """color-mix(in srgb, fg alpha%, transparent) over bg."""
    if len(fg) == 4:
        alpha = alpha * (fg[3] / 255)
        fg = fg[:3]
    return tuple(round(fg[i] * alpha + bg[i] * (1 - alpha)) for i in range(3))


def hex_rgb(value):
    value = value.lstrip("#")
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4))


def cell_color(level, palette, card_rgb):
    if level == 0:
        return blend(palette["skeleton"], 1.0, card_rgb)
    return blend(palette["deepseek"], LEVEL_ALPHA[level], card_rgb)


def draw_segmented(draw, x, y, labels, active, palette, card_rgb, font_size=11, pad=8, height=20):
    f = font(font_size)
    widths = [draw.textlength(label, font=f) + pad * 2 * SCALE for label in labels]
    track_w = sum(widths) + 4 * SCALE
    draw.rounded_rectangle(
        [x, y, x + track_w, y + (height + 4) * SCALE],
        radius=4 * SCALE,
        fill=blend((38, 49, 72), 0.06, card_rgb) if palette is LIGHT else blend((255, 255, 255), 0.08, card_rgb),
    )
    cursor = x + 2 * SCALE
    for label, w in zip(labels, widths):
        if label == active:
            draw.rounded_rectangle(
                [cursor, y + 2 * SCALE, cursor + w, y + (height + 2) * SCALE],
                radius=4 * SCALE,
                fill=card_rgb,
            )
            draw.text((cursor + pad * SCALE, y + 3 * SCALE), label, font=f, fill=palette["label_primary"])
        else:
            draw.text((cursor + pad * SCALE, y + 3 * SCALE), label, font=f, fill=palette["label_tertiary"])
        cursor += w
    return track_w


def draw_overview(img, draw, x, y, width, palette, data):
    card_rgb = hex_rgb(palette["card"])
    pad_x, pad_top, pad_bottom = 16 * SCALE, 14 * SCALE, 12 * SCALE
    inner = width - pad_x * 2

    # --- head: title + range switch ---
    # 右侧不再重复窗口天数（左侧切换器已经表达了同一件事）；只有索引仍在补时
    # 才出现一行状态文案，预览图展示的是就绪态，所以这里是空的。
    head_y = y + pad_top
    f_title = font(13, bold=True)
    draw.text((x + pad_x, head_y - 2 * SCALE), "活动概览", font=f_title, fill=palette["label_primary"])
    title_w = draw.textlength("活动概览", font=f_title)

    range_labels = ["今天", "全部", "365 天", "30 天", "7 天"]
    draw_segmented(draw, x + pad_x + title_w + 8 * SCALE, head_y, range_labels, "今天", palette, card_rgb)

    # --- caption: 最近 N 天 · N 次会话 ---
    caption_y = head_y + 20 * SCALE + 10 * SCALE
    f_caption = font(12)
    draw.text((x + pad_x, caption_y), data["caption"], font=f_caption, fill=palette["label_tertiary"])

    # --- 2 x 4 metric grid ---
    grid_y = caption_y + 18 * SCALE + 8 * SCALE
    cols, rows = 4, 2
    gap = 8 * SCALE
    cell_w = (inner - gap * (cols - 1)) / cols
    cell_h = 56 * SCALE

    labels = ["会话数", "消息数", "总 Token", "活跃天数", "当前连续", "最长连续", "活跃时段", "常用模型"]
    values = data["values"]
    subs = data.get("subs", [None] * 8)
    accents = data.get("accents", [False] * 8)
    compact = data.get("compact", [False] * 8)

    f_label = font(11)
    f_value = font(17, bold=True)
    f_compact = font(13, bold=True)
    f_unit = font(11)
    f_sub = font(10)

    for index, (label, value) in enumerate(zip(labels, values)):
        col, row = index % cols, index // cols
        cx = x + pad_x + col * (cell_w + gap)
        cy = grid_y + row * (cell_h + gap)
        draw.rounded_rectangle([cx, cy, cx + cell_w, cy + cell_h], radius=8 * SCALE,
                               fill=blend(palette["layer2"], 1.0, card_rgb))

        label_w = draw.textlength(label, font=f_label)
        draw.text((cx + (cell_w - label_w) / 2, cy + 10 * SCALE), label, font=f_label,
                  fill=palette["label_tertiary"])

        # value + optional unit, centered as one run
        unit = "天" if index in (4, 5) else ""
        text = str(value)
        value_font = f_compact if compact[index] else f_value
        value_w = draw.textlength(text, font=value_font)
        unit_w = draw.textlength(unit, font=f_unit) if unit else 0
        run_w = value_w + unit_w
        vx = cx + (cell_w - run_w) / 2
        color = palette["deepseek"] if accents[index] else palette["label_primary"]
        draw.text((vx, cy + 25 * SCALE), text, font=value_font, fill=color)
        if unit:
            draw.text((vx + value_w, cy + 31 * SCALE), unit, font=f_unit, fill=palette["label_secondary"])

        if subs[index]:
            sub_w = draw.textlength(subs[index], font=f_sub)
            draw.text((cx + (cell_w - sub_w) / 2, cy + 45 * SCALE), subs[index], font=f_sub,
                      fill=palette["label_caption"])

    # --- 24-hour sparkline ---
    spark_y = grid_y + rows * cell_h + (rows - 1) * gap + 12 * SCALE
    spark_h = 26 * SCALE
    hours = data["hours"]
    peak = data["peakHour"]
    bar_gap = 2 * SCALE
    bar_w = (inner - bar_gap * 23) / 24
    peak_index = int(peak.split(":")[0]) if peak else -1
    max_hour = max(hours) if hours else 0
    for h, value in enumerate(hours):
        bx = x + pad_x + h * (bar_w + bar_gap)
        if value > 0 and max_hour > 0:
            bh = max(spark_h * 0.12, spark_h * value / max_hour)
        else:
            bh = 1 * SCALE
        color = palette["deepseek"] if h == peak_index else blend(palette["deepseek"], 0.22, card_rgb)
        draw.rectangle([bx, spark_y + spark_h - bh, bx + bar_w, spark_y + spark_h], fill=color)

    f_meta = font(10)
    meta_y = spark_y + spark_h + 3 * SCALE
    draw.text((x + pad_x, meta_y), "00:00", font=f_meta, fill=palette["label_caption"])
    if peak:
        peak_w = draw.textlength(peak, font=f_meta)
        draw.text((x + pad_x + (inner - peak_w) / 2, meta_y), peak, font=f_meta, fill=palette["label_caption"])
    end_w = draw.textlength("23:00", font=f_meta)
    draw.text((x + width - pad_x - end_w, meta_y), "23:00", font=f_meta, fill=palette["label_caption"])

    # --- footnote ---
    foot_y = meta_y + 16 * SCALE
    foot_text = data["footnote"]
    f_foot = font(11)
    foot_w = draw.textlength(foot_text, font=f_foot)
    draw.text((x + (width - foot_w) / 2, foot_y), foot_text, font=f_foot, fill=palette["label_caption"])

    return foot_y + 16 * SCALE + pad_bottom - y


def draw_heatmap(img, draw, x, y, width, palette, days, level_key, total_text):
    card_rgb = hex_rgb(palette["card"])
    pad_x, pad_top, pad_bottom = 16 * SCALE, 14 * SCALE, 12 * SCALE
    inner = width - pad_x * 2

    head_y = y + pad_top
    f_title = font(13, bold=True)
    draw.text((x + pad_x, head_y - 2 * SCALE), "活跃度", font=f_title, fill=palette["label_primary"])
    title_w = draw.textlength("活跃度", font=f_title)
    draw_segmented(draw, x + pad_x + title_w + 8 * SCALE, head_y, ["会话", "Token"], "会话", palette, card_rgb)

    f_total = font(12)
    f_legend = font(10)
    legend_cell, legend_gap = 8 * SCALE, 3 * SCALE
    legend_w = legend_cell * 5 + legend_gap * 4
    less_w = draw.textlength("少", font=f_legend)
    more_w = draw.textlength("多", font=f_legend)
    legend_total = less_w + 3 * SCALE + legend_w + 3 * SCALE + more_w
    total_w = draw.textlength(total_text, font=f_total)
    legend_x = x + width - pad_x - legend_total
    draw.text((legend_x - 10 * SCALE - total_w, head_y + 3 * SCALE), total_text, font=f_total,
              fill=palette["label_tertiary"])
    draw.text((legend_x, head_y + 6 * SCALE), "少", font=f_legend, fill=palette["label_caption"])
    lx = legend_x + less_w + 3 * SCALE
    for lv in range(5):
        draw.rounded_rectangle([lx, head_y + 6 * SCALE, lx + legend_cell, head_y + 6 * SCALE + legend_cell],
                               radius=2 * SCALE, fill=cell_color(lv, palette, card_rgb))
        lx += legend_cell + legend_gap
    draw.text((lx + 3 * SCALE, head_y + 6 * SCALE), "多", font=f_legend, fill=palette["label_caption"])

    grid_y = head_y + 20 * SCALE + 10 * SCALE
    gap = 3 * SCALE
    cols = 53
    cell = (inner - gap * (cols - 1)) / cols
    for i, day in enumerate(days):
        col, row = divmod(i, 7)
        cx = x + pad_x + col * (cell + gap)
        cy = grid_y + row * (cell + gap)
        draw.rounded_rectangle([cx, cy, cx + cell, cy + cell], radius=2 * SCALE,
                               fill=cell_color(day[level_key], palette, card_rgb))

    month_y = grid_y + 7 * cell + 6 * gap
    f_month = font(10)
    last_month, last_col = "", 0
    for i, day in enumerate(days):
        month = day["date"][:7]
        if month == last_month:
            continue
        last_month = month
        if i == 0 and not day["date"].endswith("-01"):
            continue
        col = i // 7
        if col <= last_col + 1:
            continue
        last_col = col
        draw.text((x + pad_x + col * (cell + gap), month_y), f"{int(month[5:])}月",
                  font=f_month, fill=palette["label_caption"])

    return month_y + 12 * SCALE + pad_bottom - y


def draw_card(img, draw, x, y, width, height, palette):
    card_rgb = hex_rgb(palette["card"])
    for i in range(3, 0, -1):
        draw.rounded_rectangle(
            [x - i, y - i + 2 * SCALE, x + width + i, y + height + i + 2 * SCALE],
            radius=(16 + i) * SCALE, fill=blend(palette["shadow"], 1.0, hex_rgb(palette["bg"])),
        )
    draw.rounded_rectangle([x, y, x + width, y + height], radius=16 * SCALE, fill=card_rgb)
    draw.rounded_rectangle([x, y, x + width, y + height], radius=16 * SCALE,
                           outline=palette["stroke"], width=1)


def render_section(palette, theme_label, data, days):
    width = 900 * SCALE
    pad_x = 40 * SCALE
    top = 36 * SCALE

    # Measure the overview card first: grid + sparkline + footnote drive its height.
    probe = Image.new("RGB", (10, 10))
    probe_draw = ImageDraw.Draw(probe)
    ov_h = draw_overview(probe, probe_draw, 0, 0, width, palette, data)

    hm_h = draw_heatmap(probe, probe_draw, 0, 0, width, palette, days, "level", f"{len(days)} 个会话")

    gap_between = 10 * SCALE
    total_h = int(ov_h + gap_between + hm_h)

    img = Image.new("RGB", (int(width + pad_x * 2), int(top + total_h + 40 * SCALE)), hex_rgb(palette["bg"]))
    draw = ImageDraw.Draw(img)
    draw.text((pad_x, 12 * SCALE), theme_label, font=font(12), fill=palette["label_tertiary"])

    card_x = pad_x
    draw_card(img, draw, card_x, top, width, int(ov_h), palette)
    draw_overview(img, draw, card_x, top, width, palette, data)

    hm_y = top + ov_h + gap_between
    draw_card(img, draw, card_x, hm_y, width, int(hm_h), palette)
    draw_heatmap(img, draw, card_x, hm_y, width, palette, days, "level", f"{data['sessionTotal']} 个会话")
    return img


# Real numbers from the live index (183-day window, 139 sessions).
# 数字缩写照抄组件里的 Intl compact 记法（中文 148.9亿 / 410万），
# 预览图必须显示浏览器里真正会出现的那串字符。
def compact_zh(value):
    if value >= 1e8:
        return f"{value / 1e8:.1f}亿"
    if value >= 1e4:
        return f"{value / 1e4:.1f}万"
    return f"{value:,}"


DATA = {
    "values": [
        str(PAYLOAD["sessions"]),
        f"{PAYLOAD['messages']:,}",
        compact_zh(PAYLOAD["tokens"]),
        str(PAYLOAD["activeDays"]),
        str(PAYLOAD["currentStreak"]),
        str(PAYLOAD["longestStreak"]),
        PAYLOAD["peakHour"] or "—",
        PAYLOAD["topModels"][0]["model"].split("/")[-1] if PAYLOAD["topModels"] else "—",
    ],
    "subs": [None, None, None, "今天", None, None, None,
             compact_zh(PAYLOAD["topModels"][0]["tokens"]) if PAYLOAD["topModels"] else None],
    "accents": [False, False, False, False, True, False, False, False],
    # 模型名是变长文本，组件给它降字号 + 省略号；预览图照做（这里按字符截断）。
    "compact": [False, False, False, False, False, False, False, True],
    "hours": PAYLOAD["hours"],
    "peakHour": PAYLOAD["peakHour"],
    "caption": f"今天 {PAYLOAD['sessions']} 次会话",
    "footnote": f"≈ {PAYLOAD['books']['count']} 部{PAYLOAD['books']['name']}",
    "sessionTotal": PAYLOAD["sessions"],
}

sections = [
    render_section(LIGHT, "浅色主题 · 活动概览 + 热力图", DATA, PAYLOAD["days"]),
    render_section(DARK, "深色主题 · 活动概览 + 热力图", DATA, PAYLOAD["days"]),
]

out = Image.new("RGB", (sections[0].width, sum(s.height for s in sections)), "#ffffff")
y = 0
for section in sections:
    out.paste(section, (0, y))
    y += section.height
out.save("D:/AliuProject/dsh-plugin/tmp/pulse-overview-preview.png")
print("saved", out.size)


# ── 单卡截图：README 的「截图」章节用 ──────────────────────────────────────
# dsh-soul 的截图章节是一张图配一句图注。合并预览图适合「一眼看全」，
# 但不适合逐块讲解 —— 一张 1960×2164 的图在 README 里被缩到看不清细节。
# 所以额外导出四张单卡图（浅色 / 深色 × 概览 / 热力图）。

def render_single(palette, which):
    width = 900 * SCALE
    pad_x = 40 * SCALE
    top = 24 * SCALE
    probe = Image.new("RGB", (10, 10))
    probe_draw = ImageDraw.Draw(probe)

    if which == "overview":
        h = draw_overview(probe, probe_draw, 0, 0, width, palette, DATA)
    else:
        h = draw_heatmap(probe, probe_draw, 0, 0, width, palette, PAYLOAD["days"], "level",
                         f"{DATA['sessionTotal']} 个会话")

    img = Image.new("RGB", (int(width + pad_x * 2), int(top + h + 24 * SCALE)), hex_rgb(palette["bg"]))
    draw = ImageDraw.Draw(img)
    draw_card(img, draw, pad_x, top, width, int(h), palette)
    if which == "overview":
        draw_overview(img, draw, pad_x, top, width, palette, DATA)
    else:
        draw_heatmap(img, draw, pad_x, top, width, palette, PAYLOAD["days"], "level",
                     f"{DATA['sessionTotal']} 个会话")
    return img


shots = [
    ("overview-light", LIGHT, "overview"),
    ("overview-dark", DARK, "overview"),
    ("heatmap-light", LIGHT, "heatmap"),
    ("heatmap-dark", DARK, "heatmap"),
]
for name, palette, which in shots:
    render_single(palette, which).save(f"D:/AliuProject/dsh-plugin/tmp/{name}.png")
print("saved", len(shots), "single-card screenshots")
