#!/usr/bin/env python3
"""把终端 ANSI 输出渲染成 PNG。逐格绘制，框线严格对齐。"""
import re
import sys

from PIL import Image, ImageDraw, ImageFont

CSI = re.compile(r"\x1b\[([0-9;?]*)([a-zA-Z])")

SCALE = 2
CW = 10          # 一个半角格子的宽（像素，1x）
FS = 17          # 字号
LH = 27          # 行高
PAD = 22

MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
CJK = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
CJK_INDEX = 2    # NotoSansCJK-Regular.ttc 里 SC 的序号

DEFAULT_FG = (200, 205, 212)
BG = (13, 17, 23)

# 方向表：(左,右,上,下)
LINES = {
    "─": (1, 1, 0, 0),
    "│": (0, 0, 1, 1),
    "┌": (0, 1, 0, 1),
    "┐": (1, 0, 0, 1),
    "└": (0, 1, 1, 0),
    "┘": (1, 0, 1, 0),
    "├": (0, 1, 1, 1),
    "┤": (1, 0, 1, 1),
    "┬": (1, 1, 0, 1),
    "┴": (1, 1, 1, 0),
    "┼": (1, 1, 1, 1),
    "═": (1, 1, 0, 0),
}

FULL_BLOCK = set("█")

d0 = ImageDraw.Draw(Image.new("RGBA", (8, 8)))

BOX_CHARS = set("─━│┃┌┍┎┏┐┑┒┓└┕┖┗┘┙┚┛├┝┞┟┠┡┢┣┤┥┦┧┨┩┪┫┬┭┮┯┰┱┲┳┴┵┶┷┸┹┺┻┼┽┾┿╀╁╂╃╄╅╆╇╈╉╊╋═║╒╓╔╕╖╗╘╙╚╛╜╝╞╟╠╡╢╣╤╥╦╧╨╩╪╫╬▁▂▃▄▅▆▇█▉▊▋▌▍▎▏▐░▒▓")


def is_wide(ch):
    o = ord(ch)
    return (
        0x1100 <= o <= 0x115F
        or 0x2E80 <= o <= 0x303E
        or 0x3041 <= o <= 0x33FF
        or 0x3400 <= o <= 0x4DBF
        or 0x4E00 <= o <= 0x9FFF
        or 0xA000 <= o <= 0xA4CF
        or 0xAC00 <= o <= 0xD7A3
        or 0xF900 <= o <= 0xFAFF
        or 0xFE30 <= o <= 0xFE6F
        or 0xFF00 <= o <= 0xFF60
        or 0xFFE0 <= o <= 0xFFE6
    )


def parse_ansi(raw):
    """返回 [(char, fg, bg, bold, dim), ...] 按行分组。"""
    rows = [[]]
    fg = None
    bg = None
    bold = dim = False

    i = 0
    while i < len(raw):
        m = CSI.match(raw, i)
        if m:
            body, kind = m.group(1), m.group(2)
            i = m.end()
            if kind != "m":
                continue
            if body == "0" or body == "":
                fg = None
                bg = None
                bold = dim = False
            elif body == "1":
                bold = True
            elif body == "2":
                dim = True
            elif body.startswith("38;2;"):
                p = body.split(";")
                fg = (int(p[2]), int(p[3]), int(p[4]))
            elif body.startswith("48;2;"):
                p = body.split(";")
                bg = (int(p[2]), int(p[3]), int(p[4]))
            continue
        ch = raw[i]
        i += 1
        if ch == "\n":
            rows.append([])
            continue
        if ch == "\r":
            continue
        rows[-1].append((ch, fg, bg, bold, dim))

    while rows and not rows[-1]:
        rows.pop()
    return rows


class Renderer:
    def __init__(self):
        self.mono = ImageFont.truetype(MONO, FS * SCALE)
        self.cjk = ImageFont.truetype(CJK, FS * SCALE, index=CJK_INDEX)
        self.bold_mono = ImageFont.truetype(MONO, FS * SCALE)
        self._cache = {}

    def glyph(self, ch, bold):
        """把字符画进一个精确 (cw, LH*SCALE) 的贴图上。"""
        key = (ch, bold)
        if key in self._cache:
            return self._cache[key]

        wide = is_wide(ch)
        cw = CW * SCALE * (2 if wide else 1)
        ch_h = LH * SCALE

        # 框线用几何绘制，保证严丝合缝
        if ch in LINES:
            img = Image.new("RGBA", (cw, ch_h), (0, 0, 0, 0))
            d = ImageDraw.Draw(img)
            lw = max(2, SCALE * 2 - 1)
            mx = cw // 2
            my = ch_h // 2
            left, right, up, down = LINES[ch]
            if left:
                d.rectangle([0, my - lw // 2, mx, my - lw // 2 + lw - 1], fill=(255, 255, 255, 255))
            if right:
                d.rectangle([mx, my - lw // 2, cw - 1, my - lw // 2 + lw - 1], fill=(255, 255, 255, 255))
            if up:
                d.rectangle([mx - lw // 2, 0, mx - lw // 2 + lw - 1, my], fill=(255, 255, 255, 255))
            if down:
                d.rectangle([mx - lw // 2, my, mx - lw // 2 + lw - 1, ch_h - 1], fill=(255, 255, 255, 255))
            self._cache[key] = img
            return img

        if ch in FULL_BLOCK:
            img = Image.new("RGBA", (cw, ch_h), (0, 0, 0, 0))
            ImageDraw.Draw(img).rectangle([0, 0, cw - 1, ch_h - 1], fill=(255, 255, 255, 255))
            self._cache[key] = img
            return img

        font = self.cjk if wide else self.mono
        try:
            bbox = d0.textbbox((0, 0), ch, font=font)
        except Exception:
            bbox = (0, 0, cw, ch_h)
        gw = max(1, bbox[2] - bbox[0])
        gh = max(1, bbox[3] - bbox[1])

        tmp = Image.new("RGBA", (gw + 4, gh + 4), (0, 0, 0, 0))
        ImageDraw.Draw(tmp).text(
            (2 - bbox[0], 2 - bbox[1]), ch, font=font, fill=(255, 255, 255, 255)
        )

        if gw > cw - 2:
            sc = (cw - 2) / gw
            tmp = tmp.resize((max(1, int(tmp.width * sc)), max(1, int(tmp.height * sc))), Image.LANCZOS)

        img = Image.new("RGBA", (cw, ch_h), (0, 0, 0, 0))
        ox = (cw - tmp.width) // 2
        oy = (ch_h - tmp.height) // 2
        img.alpha_composite(tmp, (max(0, ox), max(0, oy)))
        self._cache[key] = img
        return img

    def draw(self, rows, path):
        cols = max((len(r) for r in rows), default=1)
        w = PAD * 2 + cols * CW * SCALE
        h = PAD * 2 + len(rows) * LH * SCALE
        out = Image.new("RGB", (w, h), BG)

        for ri, row in enumerate(rows):
            y = PAD + ri * LH * SCALE
            x = PAD
            for ch, fg, bg, bold, dim in row:
                cw = CW * SCALE * (2 if is_wide(ch) else 1)
                if bg:
                    ImageDraw.Draw(out).rectangle([x, y, x + cw - 1, y + LH * SCALE - 1], fill=bg)
                if ch != " ":
                    g = self.glyph(ch, bold)
                    color = fg or DEFAULT_FG
                    if dim:
                        color = tuple(int(c * 0.62 + b * 0.38) for c, b in zip(color, BG))
                    if bold:
                        color = tuple(min(255, int(c * 1.25)) for c in color)
                    alpha = g.split()[3]
                    solid = Image.new("RGBA", g.size, color + (255,))
                    solid.putalpha(alpha)
                    out.paste(solid, (x, y), solid)
                x += cw

        out.save(path)
        print("saved", path, out.size)


def main(src, dst):
    raw = open(src, "rb").read().decode("utf-8", "replace")
    rows = parse_ansi(raw)
    Renderer().draw(rows, dst)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
