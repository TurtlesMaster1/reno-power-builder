# Art assets — drop-in guide

The game auto-loads PNGs from these folders. **Just save a correctly-named file
here and reload the page** — it replaces the procedural placeholder for that
piece. Missing files fall back to the canvas-drawn art, so you can add art one
piece at a time. No code changes, no config.

All files are **PNG with transparency (alpha)**.

---

## Tiles → `assets/tiles/`

Flat ground tiles. Ideal size: **128 × 64 px**, the whole image being the
isometric diamond face (2:1). The face is anchored on the tile center, so a
128×64 diamond lands exactly.

> Want raised terrain (cliffs, hills)? Make the image **taller** (e.g. 128×128)
> and put the 2:1 diamond face in the **bottom** of the image, transparency
> above. The bottom of the diamond always anchors to the tile.

| File | Tile |
|---|---|
| `grass.png`        | green grass |
| `desert.png`       | sandy desert |
| `urban-dense.png`  | dense city pavement |
| `urban-medium.png` | mid-density block |
| `suburban.png`     | low-density / lawn |
| `water.png`        | river / bay / ocean |
| `mountain.png`     | rocky terrain |
| `forest.png`       | pine forest |
| `industrial.png`   | flat industrial lot |

---

## Buildings → `assets/buildings/`

Drawn **above** the tile: the sprite's **bottom-center** sits on the front
corner of its footprint. Make the image **`size × 128` px wide** and put the
object bottom-centered with its base touching the bottom edge (extra height
above is free — that's the building's elevation).

| File | Footprint | Recommended px (W×H) |
|---|---|---|
| `solar.png`      | 2×2 | 256 × 256 |
| `rooftop.png`    | 1×1 | 128 × 160 |
| `wind.png`       | 1×1 | 128 × 256 (tall tower) |
| `geothermal.png` | 1×1 | 128 × 192 |
| `battery.png`    | 1×1 | 128 × 160 |
| `hydro.png`      | 1×1 | 128 × 160 |
| `nuclear.png`    | 3×3 | 384 × 384 |
| `gas.png`        | 2×2 | 256 × 256 |
| `peaker.png`     | 1×1 | 128 × 192 |
| `coal.png`       | 2×2 | 256 × 288 |
| `oil.png`        | 1×1 | 128 × 192 |
| `home.png`       | 1×1 | 128 × 160 |
| `apartment.png`  | 1×1 | 128 × 224 |
| `datacenter.png` | 2×2 | 256 × 256 |

(Width must match `size × 128`; height is up to you — taller = taller building.)

---

## Optional night variants

Add `-night.png` to any name for a baked night version
(e.g. `home-night.png`, `coal-night.png`, `grass-night.png`). The engine uses it
automatically during the night phase. If you skip them, the engine just darkens
the day art with its day/night overlay and draws procedural window-glow on
homes/apartments/data centers — so **night art is optional**.

---

## Tips
- Keep a consistent light direction (upper-left) and the same 2:1 isometric
  angle across every sprite, or they won't sit together.
- Trim transparent margins tightly and keep the object centered horizontally.
- Opening `index.html` directly (file://) works fine for images. If you serve
  over http, missing files log harmless 404s until you add them.
