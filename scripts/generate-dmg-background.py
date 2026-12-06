#!/usr/bin/env python3
"""
Build the disk-image background.

One sentence says what to do ("To install, drag Feynest to Applications"), and
a hand-drawn arrow points from the app to a dashed drop spot under the
Applications link. No cards, no grid: a quiet page, like the app's canvas.

Two sizes are produced. macOS picks `@2x` on a Retina display; without it the
text is visibly soft on exactly the machines this ships to. Each is drawn at
four times its size and scaled down, because Pillow's lines are not
anti-aliased.
"""

from __future__ import annotations

import math
import pathlib

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"

# Matches the window size declared in electron-builder.yml. If one changes the
# other must, or macOS scales the background and the text lands off-centre.
WIDTH, HEIGHT = 560, 400

# A warm paper a shade darker than the app icon's own tile, so the icon still
# reads as an object on it. Finder draws the icon labels in black.
PAPER = (241, 237, 228, 255)
INK = (24, 23, 21, 255)
ARROW = (24, 23, 21, 255)
DROP_FILL = (235, 230, 219, 255)
DROP_EDGE = (214, 207, 193, 255)
FOLDER_LINE = (204, 197, 182, 255)

# The icon slots in electron-builder.yml (centres, in points).
APP_AT, APPS_AT = (150, 262), (410, 262)

SERIF = "/System/Library/Fonts/NewYork.ttf"
SERIF_ITALIC = "/System/Library/Fonts/NewYorkItalic.ttf"

SUPER = 4


def serif(size: float, italic: bool = False) -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(SERIF_ITALIC if italic else SERIF, round(size))
    try:
        # Optical size follows the point size: display cuts for a headline.
        f.set_variation_by_axes([min(256, max(12, size / SUPER)), 400, 0])
    except (OSError, ValueError):
        pass
    return f


def line_of(draw: ImageDraw.ImageDraw, baseline: float, parts: list, s: float) -> None:
    """
    Draw roman and italic runs as one centred line on a shared baseline. A
    number among the runs is extra space in points: an italic leans into the
    roman word after it.
    """
    widths = [p * s if isinstance(p, (int, float)) else draw.textlength(p[0], font=p[1]) for p in parts]
    x = (WIDTH * s - sum(widths)) / 2
    for p, w in zip(parts, widths):
        if not isinstance(p, (int, float)):
            draw.text((x, baseline * s), p[0], font=p[1], fill=INK, anchor="ls")
        x += w


def bezier(p0, p1, p2, p3, n=60):
    out = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        out.append((
            u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
            u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1],
        ))
    return out


def stroke(draw: ImageDraw.ImageDraw, points, width: float, fill) -> None:
    """A round-capped, round-jointed stroke through `points`."""
    draw.line(points, fill=fill, width=round(width), joint="curve")
    r = width / 2
    for x, y in (points[0], points[-1]):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=fill)


def arrow(draw: ImageDraw.ImageDraw, s: float) -> None:
    """A pen stroke that dips, loops once and runs on to the drop spot."""
    path = (
        bezier((222, 252), (224, 282), (258, 288), (274, 268))
        + bezier((274, 268), (284, 254), (264, 244), (260, 258))[1:]
        + bezier((260, 258), (256, 276), (300, 280), (336, 262))[1:]
    )
    pts = [(x * s, y * s) for x, y in path]
    width = 2.3 * s
    stroke(draw, pts, width, ARROW)
    # An open arrowhead along the stroke's last direction.
    (ax, ay), (bx, by) = path[-4], path[-1]
    angle = math.atan2(by - ay, bx - ax)
    head = 10
    for turn in (2.55, -2.55):
        tip = (bx * s, by * s)
        end = ((bx + head * math.cos(angle + turn)) * s, (by + head * math.sin(angle + turn)) * s)
        stroke(draw, [end, tip], width, ARROW)


def drop_spot(draw: ImageDraw.ImageDraw, s: float) -> None:
    """
    A dashed rounded square where the Applications link sits, with a faint
    folder outline inside it. macOS 26 Finder sometimes doesn't draw the icon
    of a disk image's Applications link (create-dmg#202); then the outline is
    what shows. When Finder does draw it, the real folder covers it.
    """
    cx, cy = APPS_AT
    half, radius = 58, 24
    x0, y0, x1, y1 = cx - half, cy - half, cx + half, cy + half
    draw.rounded_rectangle([x0 * s, y0 * s, x1 * s, y1 * s], radius * s, fill=DROP_FILL)

    # Dashes: walk the rounded outline and draw every other stretch.
    outline = []
    straight = 2 * (half - radius)
    corners = [(x1 - radius, y0 + radius, -90), (x1 - radius, y1 - radius, 0), (x0 + radius, y1 - radius, 90), (x0 + radius, y0 + radius, 180)]
    starts = [(x0 + radius, y0, 1, 0), (x1, y0 + radius, 0, 1), (x1 - radius, y1, -1, 0), (x0, y1 - radius, 0, -1)]
    for (sx, sy, dx, dy), (ccx, ccy, a0) in zip(starts, corners):
        for i in range(0, int(straight * 4)):
            outline.append((sx + dx * i / 4, sy + dy * i / 4))
        for i in range(0, 60):
            a = math.radians(a0 + 90 * i / 60)
            outline.append((ccx + radius * math.cos(a), ccy + radius * math.sin(a)))
    total = 0.0
    seg, dash, gap = [outline[0]], 9.0, 6.0
    on = True
    for a, b in zip(outline, outline[1:]):
        total += math.dist(a, b)
        if on:
            seg.append(b)
        if total >= (dash if on else gap):
            if on and len(seg) > 1:
                stroke(draw, [(x * s, y * s) for x, y in seg], 2.2 * s, DROP_EDGE)
            on, total, seg = not on, 0.0, [b]

    # The folder outline, small enough that the real icon hides it entirely.
    lw = 2.0 * s
    fx0, fy0, fx1, fy1 = cx - 28, cy - 16, cx + 28, cy + 22
    draw.rounded_rectangle([fx0 * s, (fy0 - 6) * s, (fx0 + 22) * s, (fy0 + 6) * s], 4 * s, outline=FOLDER_LINE, width=round(lw))
    draw.rounded_rectangle([fx0 * s, fy0 * s, fx1 * s, fy1 * s], 6 * s, fill=DROP_FILL, outline=FOLDER_LINE, width=round(lw))


def build(scale: int) -> Image.Image:
    s = scale * SUPER
    canvas = Image.new("RGBA", (WIDTH * s, HEIGHT * s), PAPER)
    draw = ImageDraw.Draw(canvas)

    size = 34 * s
    roman, italic = serif(size), serif(size, italic=True)
    line_of(draw, 98, [("To install, ", roman), ("drag", italic), 3, (" Feynest", roman)], s)
    line_of(draw, 144, [("to Applications", roman)], s)

    drop_spot(draw, s)
    arrow(draw, s)

    return canvas.resize((WIDTH * scale, HEIGHT * scale), Image.LANCZOS)


def main() -> None:
    BUILD.mkdir(parents=True, exist_ok=True)
    build(1).convert("RGB").save(BUILD / "dmg-background.png")
    build(2).convert("RGB").save(BUILD / "dmg-background@2x.png")
    print("wrote build/dmg-background.png and @2x")


if __name__ == "__main__":
    main()
