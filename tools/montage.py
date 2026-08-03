#!/usr/bin/env python3
"""
Build a verification montage that places each building sprite onto real ground
tiles using the SAME anchor math as game.js, so alignment/sizing/style can be
checked without a browser. Output: tools/_montage.png
"""
import os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TILES = os.path.join(ROOT, "assets", "tiles")
BLDS  = os.path.join(ROOT, "assets", "buildings")

TILE_W, TILE_H = 128, 64

PLANTS = {  # key: (footprint, ground tile)
    "solar":(2,"desert"), "rooftop":(1,"suburban"), "wind":(1,"mountain"),
    "geothermal":(1,"grass"), "battery":(1,"industrial"), "hydro":(1,"water"),
    "nuclear":(3,"grass"), "gas":(2,"industrial"), "peaker":(1,"industrial"),
    "coal":(2,"industrial"), "oil":(1,"industrial"),
    "home":(1,"suburban"), "apartment":(1,"urban-medium"), "datacenter":(2,"industrial"),
}
ORDER = ["solar","wind","geothermal","battery","hydro","nuclear","rooftop",
         "gas","peaker","coal","oil","home","apartment","datacenter"]

def load(p):
    return Image.open(p).convert("RGBA") if os.path.exists(p) else None

def iso(col, row, ox, oy):
    return ((col-row)*TILE_W//2 + ox, (col+row)*TILE_H//2 + oy)

def draw_tile(canvas, img, cx, cy):
    # game.js drawTileImg: w=128, h=aspect, drawn at (cx-64, cy-32)
    h = round(img.height / img.width * TILE_W)
    canvas.alpha_composite(img.resize((TILE_W, h)), (cx - TILE_W//2, cy - TILE_H//2))

def cell(key):
    n, tile = PLANTS[key]
    timg = load(os.path.join(TILES, tile+".png")) or load(os.path.join(TILES,"grass.png"))
    bimg = load(os.path.join(BLDS, key+".png"))
    # local canvas big enough
    W, H = 360, 380
    cv = Image.new("RGBA",(W,H),(70,80,95,255))
    ox, oy = W//2, 150
    # draw an (n+2)x(n+2) ground patch back-to-front
    span = range(-1, n+1)
    for s in range(-2, 2*n+2):
        for col in span:
            row = s - col
            if row in span:
                cx, cy = iso(col,row,ox,oy)
                draw_tile(cv, timg, cx, cy)
    if bimg:
        # footprint center = average of the n x n cells (0..n-1)
        fc = (n-1)/2.0
        ccx, ccy = iso(fc, fc, ox, oy)
        w = n*TILE_W
        h = round(bimg.height/bimg.width*w)
        # drawBuildingImg: (cx - w/2, cy + n*TILE_H/2 - h)
        cv.alpha_composite(bimg.resize((w,h)), (round(ccx - w/2), round(ccy + n*TILE_H//2 - h)))
    return cv

def main():
    cells = [cell(k) for k in ORDER]
    cw, ch = cells[0].size
    cols = 4
    rows = (len(cells)+cols-1)//cols
    sheet = Image.new("RGBA",(cols*cw, rows*ch),(40,46,58,255))
    for i,c in enumerate(cells):
        sheet.alpha_composite(c, ((i%cols)*cw, (i//cols)*ch))
    out = os.path.join(HERE, "_montage.png")
    sheet.convert("RGB").save(out)
    print("wrote", out, sheet.size)

if __name__ == "__main__":
    main()
