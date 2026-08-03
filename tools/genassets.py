#!/usr/bin/env python3
"""
Generate Reno Power Builder art via a local LocalAI server (SD 3.5 Medium),
then post-process into game-ready sprites:
  - tiles    -> seamless texture masked into a perfect 128x64 iso diamond (tessellates)
  - buildings-> generated on flat magenta, chroma-keyed to transparency,
                cropped, and bottom-centered on a size*128 wide canvas.

Usage:
  python genassets.py test          # 1 tile + 1 building, prints timing
  python genassets.py tiles         # all tiles only
  python genassets.py buildings     # all buildings only
  python genassets.py all           # everything (default)
"""
import sys, os, io, json, time, base64, urllib.request
from PIL import Image, ImageDraw

API   = "http://localhost:8080/v1/images/generations"
MODEL = "sd-1.5-ggml"   # SD1.5 via ggml backend: fast + low-memory on CPU
GEN   = 512          # generation resolution (square); downscaled afterwards
STEPS = 22
HERE  = os.path.dirname(os.path.abspath(__file__))
ROOT  = os.path.dirname(HERE)
TILES_DIR = os.path.join(ROOT, "assets", "tiles")
BLDS_DIR  = os.path.join(ROOT, "assets", "buildings")
os.makedirs(TILES_DIR, exist_ok=True)
os.makedirs(BLDS_DIR, exist_ok=True)

STYLE_B = ("isometric video game sprite, 2:1 dimetric view, single object centered, "
           "soft cel-shaded, clean vector illustration, subtle ambient occlusion, "
           "light from upper-left, flat solid #ff00ff magenta background, no shadow, no text")

# ---- asset prompts -------------------------------------------------------
# Flat ground tiles -> masked into a 2:1 diamond (tessellate seamlessly)
TILES = {
  "grass":        "seamless top-down texture of lush green grass, flat even daylight, no objects",
  "desert":       "seamless top-down texture of pale sandy desert with small pebbles, flat daylight, no objects",
  "water":        "seamless top-down texture of calm blue river water with gentle ripples, flat daylight",
  "mountain":     "seamless top-down texture of rocky grey mountain terrain, flat daylight, no objects",
  "forest":       "seamless top-down texture of dense dark green pine forest canopy, flat daylight",
  "industrial":   "seamless top-down texture of cracked beige industrial concrete lot, flat daylight, no objects",
}
# Density tiles -> isometric city BLOCKS with real buildings/skyline rising above
# the tile (processed like buildings: chroma-keyed, bottom-anchored, height kept).
URBAN = {
  "urban-dense":  "an isometric city block of tall glass skyscrapers and high-rise towers, dense downtown skyline on a small street base",
  "urban-medium": "an isometric city block of mid-rise apartment and office buildings four to eight stories tall on a street base",
  "suburban":     "an isometric neighborhood block of small single-family suburban houses with pitched roofs, yards and a few trees",
}
# building -> (footprint tiles, subject)
BLDS = {
  "solar":      (2, "a solar farm of tilted dark blue photovoltaic panels in neat rows on a low base"),
  "rooftop":    (1, "a small house with blue rooftop solar panels"),
  "wind":       (1, "a tall slender white wind turbine with three blades on a pole"),
  "geothermal": (1, "a small geothermal power plant with pipes and a steam vent"),
  "battery":    (1, "a row of grey industrial battery storage cabinets"),
  "hydro":      (1, "a small hydroelectric micro-dam with flowing water and a turbine house"),
  "nuclear":    (3, "a nuclear power plant with two large concrete cooling towers emitting white steam"),
  "gas":        (2, "a natural gas power plant with metal tanks and a tall chimney stack"),
  "peaker":     (1, "a small gas peaker plant with a single turbine and exhaust stack"),
  "coal":       (2, "a dark coal power plant with a tall smokestack emitting grey smoke"),
  "oil":        (1, "a small oil diesel generator plant with fuel tanks"),
  "home":       (1, "a small cozy suburban house with a pitched roof"),
  "apartment":  (1, "a tall modern apartment building with many lit windows"),
  "datacenter": (2, "a large windowless data center building with cooling units on the roof"),
}

# ---- generation ----------------------------------------------------------
def gen(prompt):
    body = json.dumps({"model": MODEL, "prompt": prompt,
                       "size": f"{GEN}x{GEN}", "n": 1, "step": STEPS}).encode()
    req = urllib.request.Request(API, body, {"Content-Type": "application/json"})
    r = json.load(urllib.request.urlopen(req, timeout=2400))
    d = r["data"][0]
    if d.get("b64_json"):
        return Image.open(io.BytesIO(base64.b64decode(d["b64_json"]))).convert("RGB")
    url = d["url"]
    if url.startswith("/"):
        url = "http://localhost:8080" + url
    raw = urllib.request.urlopen(url, timeout=120).read()
    return Image.open(io.BytesIO(raw)).convert("RGB")

# ---- post-processing -----------------------------------------------------
def make_tile(src):
    tex = src.resize((128, 128))
    out = Image.new("RGBA", (128, 64), (0, 0, 0, 0))
    tp, op = tex.load(), out.load()
    for y in range(64):
        for x in range(128):
            if abs(x - 64) / 64.0 + abs(y - 32) / 32.0 <= 1.0:   # inside 2:1 diamond
                r, g, b = tp[x, min(127, y * 2)]
                op[x, y] = (r, g, b, 255)
    return out

def make_building(src, size_tiles):
    im = src.copy()
    W, H = im.size
    sentinel = (0, 255, 1)
    for seed in [(0, 0), (W - 1, 0), (0, H - 1), (W - 1, H - 1)]:
        try:
            ImageDraw.floodfill(im, seed, sentinel, thresh=70)
        except Exception:
            pass
    rgba = im.convert("RGBA")
    rp, sp = rgba.load(), src.load()
    for y in range(H):
        for x in range(W):
            r, g, b, a = rp[x, y]
            sr, sg, sb = sp[x, y]
            if (r, g, b) == sentinel or (sr > 175 and sb > 175 and sg < 95):  # bg / residual magenta
                rp[x, y] = (0, 0, 0, 0)
    bbox = rgba.getbbox()
    if bbox:
        rgba = rgba.crop(bbox)
    tw = size_tiles * 128
    w, h = rgba.size
    nh = max(1, round(h * (tw / w)))
    return rgba.resize((tw, nh))

# ---- shared per-item generator (used by CLI and the GUI) -----------------
def generate_item(kind, key):
    """Generate + post-process one asset. Returns (save_path, seconds)."""
    t = time.time()
    if kind == "tile":
        out  = make_tile(gen(TILES[key]))
        path = os.path.join(TILES_DIR, key + ".png")
    elif kind == "urban":
        out  = make_building(gen(f"{URBAN[key]}, {STYLE_B}"), 1)
        path = os.path.join(TILES_DIR, key + ".png")
    else:  # bld
        size, subj = BLDS[key]
        out  = make_building(gen(f"{subj}, {STYLE_B}"), size)
        path = os.path.join(BLDS_DIR, key + ".png")
    out.save(path)
    return path, time.time() - t

def worklist(mode="all"):
    items = []
    if mode in ("tiles", "all"):
        items += [("tile", k) for k in TILES] + [("urban", k) for k in URBAN]
    if mode in ("buildings", "all"):
        items += [("bld", k) for k in BLDS]
    return items

# ---- drivers -------------------------------------------------------------
def do_tile(key):
    _, s = generate_item("tile", key);  print(f"  tile {key:14s} {s:5.0f}s")

def do_urban(key):
    _, s = generate_item("urban", key); print(f"  city {key:14s} {s:5.0f}s")

def do_bld(key):
    size = BLDS[key][0]
    _, s = generate_item("bld", key);   print(f"  bld  {key:14s} ({size}x{size}) {s:5.0f}s")

def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    t0 = time.time()
    if mode == "test":
        do_tile("grass"); do_bld("wind")
    if mode in ("tiles", "all"):
        for k in TILES: do_tile(k)
        for k in URBAN: do_urban(k)
    if mode in ("buildings", "all"):
        for k in BLDS: do_bld(k)
    print(f"DONE {mode} in {(time.time()-t0)/60:.1f} min")

if __name__ == "__main__":
    main()
