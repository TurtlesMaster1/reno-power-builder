#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the interface's pixel font.

The UI is drawn over a world that is rendered at half resolution and upscaled
nearest-neighbour. Setting that next to anti-aliased system text makes the text
look like it belongs to a different program, so the chrome needs a real bitmap
face -- not a smooth font at a small size.

Rather than hand-designing ninety-five glyphs, this rasterises a source face at
an 11-pixel cell with anti-aliasing OFF, then re-vectorises each lit pixel as a
square. The result is a genuine bitmap font in TrueType clothing: every contour
edge lands on the pixel grid, so at any integer multiple of the design size it
scales with hard edges and no blur, exactly like the map does.

The cell was nine pixels and it was too small to read. Nine is under the height
at which lowercase with a descender resolves: the counters in a, e and s close
up into blobs and rn runs together into m, so every label had to be puzzled out
rather than read. Eleven costs about a fifth more width and gives every glyph a
clear interior, which is the whole difference between decorative and legible.

Tahoma Bold is the source because it resolves to clean stems with no isolated
grey -- which is what a pixel font is. Anything lighter breaks up at this size.

Geometry: one design pixel is 100 font units and the em is CELL+1 pixels, so
the em box is a whole number of design pixels. Use the font at a multiple of
that -- 12px and 24px, as style.css does -- and every glyph pixel lands on a
whole number of screen pixels. Change CELL and the type scale in style.css has
to move with it.

    python tools/genfont.py

Writes pixelfont.css (an @font-face with the font inlined as base64, so the
page still has no external requests) next to index.html.
"""

import base64
import io
import os
import sys

from PIL import Image, ImageDraw, ImageFont
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, os.pardir, "pixelfont.css")

SRC = "C:/Windows/Fonts/tahomabd.ttf"
CELL = 11           # rasterise at this pixel height
PX = 100            # font units per design pixel
UPEM = (CELL + 1) * PX   # ...so the em box is a whole number of design pixels
FAMILY = "RPB Pixel"

# ASCII, plus the handful of symbols the interface actually prints. Anything the
# source face does not carry is skipped rather than emitted as a blank box.
CHARS = [chr(c) for c in range(0x20, 0x7F)] + list(
    "\u00b0\u00b7\u00d7\u00b2\u2082\u2013\u2014\u2192\u2248\u2212"
    "\u2605\u2606\u00a3\u20ac\u2026\u00bd\u00a9"
)


def runs(bits, w):
    """Merge each row of lit pixels into horizontal runs.

    One contour per pixel would be correct and produce a font with tens of
    thousands of contours; merging runs first cuts that by roughly the stem
    width for free, and the outline is identical.
    """
    out = []
    for y, row in enumerate(bits):
        x = 0
        while x < w:
            if row[x]:
                x0 = x
                while x < w and row[x]:
                    x += 1
                out.append((x0, x, y))
            else:
                x += 1
    return out


def build():
    if not os.path.exists(SRC):
        sys.exit("source font not found: %s" % SRC)
    f = ImageFont.truetype(SRC, CELL)
    ascent, descent = f.getmetrics()
    pad = 4
    H = ascent + descent + pad * 2

    glyphs, widths, cmap = {}, {}, {}
    order = [".notdef"]

    pen = TTGlyphPen(None)
    glyphs[".notdef"] = pen.glyph()
    widths[".notdef"] = 6 * PX

    for ch in CHARS:
        try:
            adv = int(round(f.getlength(ch)))
        except Exception:
            continue
        if ch != " " and f.getbbox(ch) is None:
            continue
        adv = max(1, adv)
        W = adv + pad * 2
        img = Image.new("1", (W, H), 0)
        d = ImageDraw.Draw(img)
        d.fontmode = "1"                      # no anti-aliasing: hard pixels only
        d.text((pad, pad), ch, font=f, fill=1)

        px = img.load()
        bits = [[px[x, y] for x in range(W)] for y in range(H)]
        baseline = pad + ascent

        pen = TTGlyphPen(None)
        for x0, x1, y in runs(bits, W):
            # a lit pixel at row y occupies the band between baseline-y-1 and
            # baseline-y, measured upward from the baseline
            gx0 = (x0 - pad) * PX
            gx1 = (x1 - pad) * PX
            gy0 = (baseline - y - 1) * PX
            gy1 = (baseline - y) * PX
            pen.moveTo((gx0, gy0))
            pen.lineTo((gx1, gy0))
            pen.lineTo((gx1, gy1))
            pen.lineTo((gx0, gy1))
            pen.closePath()

        name = "uni%04X" % ord(ch)
        glyphs[name] = pen.glyph()
        widths[name] = adv * PX
        cmap[ord(ch)] = name
        order.append(name)

    fb = FontBuilder(UPEM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics({g: (widths[g], 0) for g in order})
    fb.setupHorizontalHeader(ascent=UPEM - 2 * PX, descent=-2 * PX, lineGap=0)
    fb.setupNameTable({
        "familyName": FAMILY, "styleName": "Regular",
        "psName": "RPBPixel-Regular",
        "copyright": "Generated by tools/genfont.py from Tahoma Bold metrics.",
    })
    fb.setupOS2(sTypoAscender=UPEM - 2 * PX, sTypoDescender=-2 * PX,
                usWinAscent=UPEM - 2 * PX, usWinDescent=2 * PX)
    fb.setupPost()

    buf = io.BytesIO()
    try:
        fb.font.flavor = "woff2"
        fb.save(buf)
        fmt, mime = "woff2", "font/woff2"
    except Exception:
        buf = io.BytesIO()
        fb.font.flavor = "woff"
        fb.save(buf)
        fmt, mime = "woff", "font/woff"

    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    css = (
        "/* GENERATED by tools/genfont.py -- do not edit by hand.\n"
        "   A real bitmap face: every glyph is a set of square contours on an\n"
        "   %d-pixel grid, one design pixel = %d units, em = %d. Use it at a\n"
        "   multiple of %dpx and every pixel lands on a whole screen pixel.\n"
        "   Inlined as base64 so the page still makes no external requests. */\n"
        "@font-face{\n"
        "  font-family:'%s';\n"
        "  src:url(data:%s;base64,%s) format('%s');\n"
        "  font-weight:normal; font-style:normal; font-display:block;\n"
        "}\n" % (CELL, PX, UPEM, UPEM // PX, FAMILY, mime, b64, fmt)
    )
    with io.open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(css)
    print("wrote %s  (%s, %d glyphs, %.1f kB)"
          % (os.path.normpath(OUT), fmt, len(order), len(b64) * 0.75 / 1024))


if __name__ == "__main__":
    build()
