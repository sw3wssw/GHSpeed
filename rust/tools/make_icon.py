#!/usr/bin/env python3
"""GHSpeed 3.0.0 图标生成器：液态玻璃风（深空蓝紫渐变 + 磨砂高光 + 白色向上箭头）。
用法：python make_icon.py <输出目录>  （需要 Pillow）
"""
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

S = 2048  # 超采样画布
SS = S // 1024.0


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def gradient(w, h, stops, angle_deg=125.0):
    """线性多段渐变，先画小图再放大，速度快。"""
    sw, sh = 256, 256
    small = Image.new("RGB", (sw, sh))
    px = small.load()
    ang = math.radians(angle_deg)
    dx, dy = math.cos(ang), math.sin(ang)
    # 归一化投影范围
    corners = [(0, 0), (sw, 0), (0, sh), (sw, sh)]
    projs = [x * dx + y * dy for x, y in corners]
    lo, hi = min(projs), max(projs)
    for y in range(sh):
        for x in range(sw):
            t = ((x * dx + y * dy) - lo) / (hi - lo)
            t = max(0.0, min(1.0, t))
            # 找所在段
            for i in range(len(stops) - 1):
                p0, c0 = stops[i]
                p1, c1 = stops[i + 1]
                if t <= p1 or i == len(stops) - 2:
                    k = 0 if p1 == p0 else (t - p0) / max(1e-6, p1 - p0)
                    k = max(0.0, min(1.0, k))
                    px[x, y] = lerp(c0, c1, k)
                    break
    return small.resize((w, h), Image.BICUBIC)


def rounded_mask(w, h, box, radius):
    m = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle(box, radius=radius, fill=255)
    return m


def thick_round_line(layer, p0, p1, width, fill):
    d = ImageDraw.Draw(layer)
    d.line([p0, p1], fill=fill, width=width)
    r = width / 2.0
    for (x, y) in (p0, p1):
        d.ellipse([x - r, y - r, x + r, y + r], fill=fill)


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else "."
    os.makedirs(out_dir, exist_ok=True)

    # 1) 圆角方形（squircle 感觉）底板
    margin = int(70 * SS)
    box = [margin, margin, S - margin, S - margin]
    radius = int(225 * SS)
    base_mask = rounded_mask(S, S, box, radius)

    grad = gradient(
        S,
        S,
        [
            (0.00, (110, 231, 249)),   # 浅青
            (0.42, (47, 124, 246)),    # 亮蓝
            (0.78, (91, 61, 245)),     # 蓝紫
            (1.00, (124, 58, 237)),    # 紫
        ],
        angle_deg=118.0,
    )
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    canvas.paste(grad, (0, 0), base_mask)

    # 2) 磨砂玻璃斜向流光条
    streaks = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(streaks)
    for (x0, w, alpha) in [(int(120 * SS), int(120 * SS), 44), (int(360 * SS), int(46 * SS), 26), (int(1180 * SS), int(170 * SS), 30)]:
        sd.polygon(
            [(x0, 0), (x0 + w, 0), (x0 + w - int(420 * SS), S), (x0 - int(420 * SS), S)],
            fill=(255, 255, 255, alpha),
        )
    streaks = streaks.filter(ImageFilter.GaussianBlur(14 * SS))
    canvas = Image.alpha_composite(canvas, Image.composite(streaks, Image.new("RGBA", (S, S), (0, 0, 0, 0)), base_mask))

    # 3) 顶部柔光 + 左上高光团
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-int(260 * SS), -int(420 * SS), int(1120 * SS), int(520 * SS)], fill=(255, 255, 255, 92))
    gd.ellipse([int(120 * SS), int(60 * SS), int(640 * SS), int(400 * SS)], fill=(255, 255, 255, 70))
    glow = glow.filter(ImageFilter.GaussianBlur(70 * SS))
    canvas = Image.alpha_composite(canvas, Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), base_mask))

    # 4) 底部压暗，增加纵深感
    shade = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    shd = ImageDraw.Draw(shade)
    shd.ellipse([-int(200 * SS), int(760 * SS), S + int(200 * SS), S + int(280 * SS)], fill=(20, 8, 80, 110))
    shade = shade.filter(ImageFilter.GaussianBlur(90 * SS))
    canvas = Image.alpha_composite(canvas, Image.composite(shade, Image.new("RGBA", (S, S), (0, 0, 0, 0)), base_mask))

    # 5) 内描边：上亮下柔的玻璃边
    border = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(border)
    inset = int(10 * SS)
    bd.rounded_rectangle(
        [box[0] + inset, box[1] + inset, box[2] - inset, box[3] - inset],
        radius=radius - inset,
        outline=(255, 255, 255, 120),
        width=max(2, int(7 * SS)),
    )
    # 底部内阴影
    inner_shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ish = ImageDraw.Draw(inner_shadow)
    ish.rounded_rectangle([box[0], box[1], box[2], box[3]], radius=radius, outline=(10, 10, 60, 90), width=int(16 * SS))
    inner_shadow = inner_shadow.filter(ImageFilter.GaussianBlur(10 * SS))
    canvas = Image.alpha_composite(canvas, Image.composite(inner_shadow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), base_mask))
    canvas = Image.alpha_composite(canvas, Image.composite(border, Image.new("RGBA", (S, S), (0, 0, 0, 0)), base_mask))

    # 6) 白色向上箭头（带投影和顶部高光渐变）
    cx = int(512 * SS)
    glyph_mask = Image.new("L", (S, S), 0)
    gm = ImageDraw.Draw(glyph_mask)
    lw = int(96 * SS)
    # 竖杆
    top_y = int(372 * SS)
    bot_y = int(742 * SS)
    gm.line([(cx, bot_y), (cx, top_y + int(40 * SS))], fill=255, width=lw)
    # 箭头两翼
    gm.line([(int(322 * SS), int(576 * SS)), (cx, top_y)], fill=255, width=lw)
    gm.line([(int(702 * SS), int(576 * SS)), (cx, top_y)], fill=255, width=lw)
    # 圆头
    r = lw / 2.0
    for (x, y) in [
        (cx, bot_y),
        (cx, top_y),
        (int(322 * SS), int(576 * SS)),
        (int(702 * SS), int(576 * SS)),
    ]:
        gm.ellipse([x - r, y - r, x + r, y + r], fill=255)

    # 投影
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    shadow.paste((10, 16, 60, 120), (0, int(14 * SS)), glyph_mask)
    shadow = shadow.filter(ImageFilter.GaussianBlur(18 * SS))
    canvas = Image.alpha_composite(canvas, Image.composite(shadow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), base_mask))

    # 箭头本体：白 → 淡蓝渐变
    ggrad = gradient(
        S, S,
        [(0.0, (255, 255, 255)), (0.55, (246, 251, 255)), (1.0, (206, 228, 255))],
        angle_deg=90.0,
    )
    arrow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    arrow.paste(ggrad, (0, 0), glyph_mask)
    canvas = Image.alpha_composite(canvas, arrow)

    # 箭头内高光（左上边缘）
    hl = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    hd = ImageDraw.Draw(hl)
    hd.line([(cx - int(18 * SS), bot_y - int(26 * SS)), (cx - int(18 * SS), top_y + int(70 * SS))], fill=(255, 255, 255, 130), width=int(14 * SS))
    hl = hl.filter(ImageFilter.GaussianBlur(6 * SS))
    hl_masked = Image.composite(hl, Image.new("RGBA", (S, S), (0, 0, 0, 0)), glyph_mask)
    canvas = Image.alpha_composite(canvas, hl_masked)

    # 7) 小光点（玻璃反光）
    spark = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    spd = ImageDraw.Draw(spark)
    spd.ellipse([int(742 * SS), int(238 * SS), int(806 * SS), int(302 * SS)], fill=(255, 255, 255, 190))
    spd.ellipse([int(716 * SS), int(330 * SS), int(752 * SS), int(366 * SS)], fill=(255, 255, 255, 130))
    spark = spark.filter(ImageFilter.GaussianBlur(4 * SS))
    canvas = Image.alpha_composite(canvas, Image.composite(spark, Image.new("RGBA", (S, S), (0, 0, 0, 0)), base_mask))

    # 8) 最终裁切到圆角外透明
    final_alpha = Image.composite(canvas.getchannel("A"), Image.new("L", (S, S), 0), base_mask)
    canvas.putalpha(final_alpha)

    master = canvas.resize((1024, 1024), Image.LANCZOS)
    master.save(os.path.join(out_dir, "icon.png"))

    # 各尺寸 PNG + ICO
    png_sizes = {
        "32x32.png": 32,
        "128x128.png": 128,
        "128x128@2x.png": 256,
    }
    for name, sz in png_sizes.items():
        master.resize((sz, sz), Image.LANCZOS).save(os.path.join(out_dir, name))

    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    # 每个尺寸单独高质量缩放后再打包
    frames = [master.resize(sz, Image.LANCZOS) for sz in ico_sizes]
    frames[-1].save(os.path.join(out_dir, "icon.ico"), format="ICO", sizes=ico_sizes, append_images=frames[:-1])
    print("icon written to", out_dir)


if __name__ == "__main__":
    main()