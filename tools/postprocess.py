#!/usr/bin/env python3
"""
Post-process raw Blender renders (tools/_raw/<key>.png) into game assets.

Buildings -> assets/buildings/<key>.png : trim alpha, resize so width = size*128
             (engine forces this width; aspect ratio preserved). Bottom-center
             of the trimmed sprite is the footprint contact point.
Desert tile -> assets/tiles/desert.png : trim, resize to 128 wide, place into a
             128x128 canvas with the top apex aligned like the other tiles.
"""
import sys, os, json, math
from PIL import Image, ImageDraw, ImageFilter, ImageEnhance

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
RAW  = os.path.join(HERE, "_raw")
TILES = os.path.join(ROOT, "assets", "tiles")
BLDS  = os.path.join(ROOT, "assets", "buildings")

SIZE = {"solar":2,"nuclear":3,"gas":2,"coal":2,"datacenter":2}  # default 1

def trim(im, a_thresh=38):
    # threshold high enough to exclude the faint, wide shadow penumbra (which
    # otherwise inflates the bbox and crushes tall sprites); the solid contact
    # shadow under the base stays inside the crop.
    a = im.split()[3]
    bb = a.point(lambda p: 255 if p > a_thresh else 0).getbbox()
    return im.crop(bb) if bb else im

def pop(im, sat=1.10, con=1.05):
    """Mild saturation/contrast lift so the rendered set matches the punchy
    hand-authored sprites (home.png) instead of reading washed-out gray.
    Operates on RGB only; alpha is preserved untouched."""
    r, g, b, a = im.split()
    rgb = Image.merge("RGB", (r, g, b))
    rgb = ImageEnhance.Color(rgb).enhance(sat)
    rgb = ImageEnhance.Contrast(rgb).enhance(con)
    r, g, b = rgb.split()
    return Image.merge("RGBA", (r, g, b, a))

def add_contact_shadow(obj, n):
    """Composite a soft elliptical ground shadow under the sprite's base.
    The shadow is centered on the footprint CONTACT POINT — n*TILE_H/2 px
    above the bottom edge — and stays INSIDE the canvas. (It used to append
    pad rows below the object, which floated every building up by ~pad px
    because the engine anchors the PNG's bottom edge.)"""
    w, h = obj.size
    sw = int(0.60 * n * 128)              # shadow ~ footprint width
    sh = max(8, int(sw * 0.32))
    canvas = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    shimg = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(shimg)
    cx, cy = w // 2, h - n * 32            # footprint center (projected origin)
    d.ellipse([cx - sw // 2, cy - sh // 2, cx + sw // 2, cy + sh // 2],
              fill=(18, 20, 26, 115))
    shimg = shimg.filter(ImageFilter.GaussianBlur(max(2, sh * 0.16)))
    canvas = Image.alpha_composite(canvas, shimg)
    canvas.alpha_composite(obj, (0, 0))
    return canvas

def do_building(key, a_thresh=38):
    src = os.path.join(RAW, key + ".png")
    metaf = os.path.join(RAW, key + ".json")
    if not os.path.exists(src):
        print("  missing", key); return
    if not os.path.exists(metaf):
        print("  missing meta for", key, "- re-render with blender_assets.py"); return
    meta = json.load(open(metaf))
    n = SIZE.get(key, 1)
    im = Image.open(src).convert("RGBA")
    ox, oy = meta["origin"]                # projected footprint contact point
    fp_half = max(abs(c[0] - ox) for c in meta["corners"])
    a = im.split()[3]
    bb = a.point(lambda p: 255 if p > a_thresh else 0).getbbox()
    if not bb:
        print("  empty", key); return
    # Horizontal anchor = the building's actual GROUND-CONTACT center, detected
    # from the sprite, NOT the model origin. The models are not perfectly
    # centered on origin (tanks/sheds/stacks bias the base sideways), so
    # trusting the origin leaves asymmetric sprites visibly off their tile.
    # Take the lower part of the base (origin height -> bottom) and use the
    # midpoint of its silhouette (robust to one-sided tall mass).
    px = im.load()
    y_lo = max(bb[1], int(oy)); y_hi = bb[3]
    minx, maxx, acc, cnt = bb[2], bb[0], 0.0, 0
    for yy in range(y_lo, y_hi):
        for xx in range(bb[0], bb[2]):
            if px[xx, yy][3] > 120:
                if xx < minx: minx = xx
                if xx > maxx: maxx = xx
                acc += xx; cnt += 1
    if cnt:
        anchor = 0.5 * ((minx + maxx) / 2.0 + acc / cnt)   # blend silhouette mid + centroid
    else:
        anchor = ox
    # Crop SYMMETRIC about the base anchor; never narrower than the footprint
    # so the tile diamond is full width.
    half = max(anchor - bb[0], bb[2] - anchor, fp_half)
    cl = int(math.floor(anchor - half)); cr = int(math.ceil(anchor + half))
    # Bottom edge: place it crop_width/4 below the origin, so after the
    # engine-mandated resize to width n*128 the contact point sits EXACTLY
    # n*TILE_H/2 = n*32 px above the PNG bottom (the engine's anchor line).
    cb = int(round(oy + (cr - cl) / 4))
    ct = min(bb[1], int(oy))
    if bb[3] > cb + 1:
        print(f"  warn {key}: alpha extends {bb[3]-cb}px below footprint line")
    im = im.crop((cl, ct, cr, cb))         # out-of-range -> transparent pad
    w = n * 128
    h = max(1, round(im.height * (w / im.width)))
    im = im.resize((w, h), Image.LANCZOS)
    im = pop(im)
    im = add_contact_shadow(im, n)
    out = os.path.join(BLDS, key + ".png")
    im.save(out)
    print(f"  building {key:11s} -> {im.size}")

def do_tile(key="desert"):
    src = os.path.join(RAW, key + ".png")
    if not os.path.exists(src):
        print("  missing", key); return
    im = trim(Image.open(src).convert("RGBA"))
    # resize so the block silhouette is 128 wide (matches other tiles)
    w = 128
    h = max(1, round(im.height * (w / im.width)))
    im = im.resize((w, h), Image.LANCZOS)
    im = pop(im)
    # align: topmost opaque row -> y=30 (grass apex ~y32), centered horizontally
    canvas = Image.new("RGBA", (128, 128), (0,0,0,0))
    # find topmost opaque row in the resized block
    a = im.split()[3]
    top = 0
    for y in range(im.height):
        row = [a.getpixel((x,y)) for x in range(0, im.width, 4)]
        if max(row) > 30:
            top = y; break
    y_off = 30 - top
    canvas.paste(im, (0, y_off), im)
    out = os.path.join(TILES, key + ".png")
    canvas.save(out)
    print(f"  tile     {key:11s} -> 128x128 (y_off={y_off})")

def main():
    keys = sys.argv[1:] or ["all"]
    if keys == ["all"]:
        keys = ["solar","rooftop","wind","geothermal","battery","hydro","nuclear",
                "gas","peaker","coal","oil","datacenter","desert"]
    for k in keys:
        if k == "desert":
            do_tile(k)
        else:
            do_building(k)

if __name__ == "__main__":
    main()
