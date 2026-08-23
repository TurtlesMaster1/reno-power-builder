# ⚡ Reno Power Builder

**An isometric city-builder about running a real city's electricity grid.**

Congressional App Challenge 2026 · Nevada's 2nd Congressional District (NV-02)

> Place power plants, balance supply against exponentially growing demand, set the
> electricity rate, and pass policy — while a day/night cycle ticks through the years
> and the sky above your city shifts from smoggy brown to clean blue.

---

## Why this app

Northern Nevada is one of the fastest-growing data-center markets in the country. Every
new facility is a permanent, round-the-clock load added to a grid that also has to serve
a growing population — and every megawatt has to come from somewhere, at a price someone
pays, with emissions someone breathes.

That trade-off is usually argued about in abstractions: *rates*, *capacity factors*,
*renewable portfolio standards*. It's hard to feel. Reno Power Builder makes it something
you operate. You watch data centers appear on your map one by one. You watch demand curve
upward. You choose whether to meet it with a gas plant you can afford today or solar that
goes dark every night unless you also paid for storage. You raise the rate to cover it and
watch morale fall.

The numbers are not invented. Starting generation mixes, residential rates, plant costs,
and emission factors come from EIA, EPA eGRID, NREL, and utility filings — see
[Data sources](#data-sources).

---

## Play it

**[▶ Play in your browser](#)** ← *replace with your GitHub Pages URL once deployed*

Or run it locally — it's a static site with no build step and no dependencies to install:

```bash
git clone <your-repo-url>
cd reno-power-builder
python -m http.server 8000
# open http://localhost:8000
```

> **Why a server rather than double-clicking `index.html`?** Browsers block WebGL texture
> loading over `file://`. The terrain textures are inlined as data URIs in `tiles_data.js`
> specifically so the game *mostly* works from disk, but a local server is the supported
> path.

Requires a browser with WebGL (any current Chrome, Firefox, Edge, or Safari).

---

## Controls

| Action | Mouse / touch | Keyboard |
|---|---|---|
| Pan the map | Drag | **arrow keys** or **WASD** |
| Zoom | Scroll wheel · pinch | **+** / **−** |
| Re-centre on the town | Click the city map | **C** |
| Place a building | Pick it from the bottom bar, then click a tile | **Tab** to a card, **Enter**, then click |
| Cancel placement | — | **Esc** |
| Simulation speed | Buttons in the top bar | **0** pause · **1** normal · **2** double · **4** quadruple |
| Inspect a building | Hover it | — |
| Demolish | Demolish tab, then click a building | — |

Demolishing a plant costs 20% of its build price. The game plays with a mouse, on a
touchscreen, or from the keyboard alone.

**One in-game year takes about a minute** at normal speed, and a year is one full
day/night cycle. That is deliberately unhurried: the levers this game is actually
about — moving the rate, passing policy, retiring a plant and watching morale
answer over the following year — need room to be used. An earlier build ran a year
in eighteen seconds and the only move you had time for was dropping a plant. The
2x and 4x buttons are there for anyone who wants to skip ahead.

**It saves as you go.** Progress is written at every year boundary and whenever you leave
the tab, and the city-select screen offers to resume. The simulation also pauses itself
when the tab is hidden, so you can't lose a city while you're reading something else.

### Winning

Each city has a renewable target and a deadline:

| City | Target | By year | Modelled on |
|---|---|---|---|
| Reno, NV | 60% | 15 | Nevada's RPS — 50% by 2030 |
| New York City, NY | 70% | 20 | NY CLCPA — 70% renewable by 2030 |
| Seattle, WA | 96% | 15 | WA CETA — 100% clean by 2045 |
| Los Angeles, CA | 55% | 17 | CA SB100 — 60% RPS by 2030 |
| San Francisco, CA | 80% | 16 | CA SB100 |

Two things make the target harder than it looks.

**It is measured as a share of the electricity you actually deliver**, not of the capacity
you own — the same way a real Renewable Portfolio Standard is written, which is defined
against retail *sales*. A field of solar panels counts for nothing at midnight. That single
choice is what makes storage and firm generation matter instead of being optional.

**You have to hold it for three consecutive years with no blackouts.** Hitting the number
once, on a sunny afternoon, is not running a grid.

Miss the deadline and the campaign ends — the event log counts down the last three years so
it never arrives as a surprise.

---

## How the simulation works

Everything the player sees is driven by a small number of interacting models. This is the
part worth reading if you're evaluating the engineering.

**Demand grows exponentially.** Homes and data centers compound continuously at
per-city rates using Pe<sup>rt</sup>, and each one that spawns is drawn on the map — so
exponential growth is something you *watch happen* rather than read off a chart. Data
centers are enormous discrete jumps (~200,000–250,000 MWh/yr each); homes are a smooth
ramp.

**Growth responds to how you run the grid.** Rates are not fixed inputs. Each year the
housing growth rate bends on electricity price, morale and how much of the year the city
spent in blackout; the data-center growth rate bends on price *relative to that city's
own baseline*, on how clean the grid is, and — hardest of all — on reliability. Price the
grid badly and the tenants you were building for stop arriving.

**The interface tells you what the grid is made of.** The sidebar carries a live
generation mix — a stacked bar and a legend of every source, ordered by output.
A source producing nothing right now keeps its row and greys out rather than
disappearing, because "your solar is doing nothing" is the lesson, not an empty
row. Hovering any building says what it is and what it is doing at this instant:
output against rated, running cost at the current fuel price, CO₂, battery
charge, what a data centre draws.

Clean energy is reported twice, labelled, because the two numbers answer
different questions and conflating them was misleading. **This year** is the
renewable share of the energy delivered so far this year — the figure the target
is graded on. **Right now** is the instantaneous share, which on a solar-heavy
grid falls to near zero every night. A dial in the top bar shows where in the
day/night cycle you are, so "how long until dusk" is answerable at a glance.

**Solar actually sets with the sun.** A full day/night cycle is one in-game year. Solar
output follows the daylight curve to exactly zero at night, so a solar-only grid browns
out after dusk. Battery storage tracks real energy: it discharges precisely the shortfall
the rest of the grid leaves and recharges from daytime surplus at 85% round-trip
efficiency, so the charge meter is honest and blackouts can only begin once it truly hits
empty.

**Weather carries the consequences.** A prevailing wind blows from the industrial
corner back across the residential core, and it moves everything airborne: ambient
motes make the wind visible, and smoke plumes stream the full width of the map along
it. You can see which neighbourhoods are downwind of your generation.

**Blackouts are gradual.** A deficit darkens individual neighbourhoods first — visibly,
on the map, with the window lights going out — and only cascades to a full loss if it
deepens or persists.

**The city builds itself plausibly.** New buildings aren't scattered at random. A zoning
pass keeps housing away from industry, and sites are scored for desirability — families
pay for water views and avoid mountains, data centers want cheap inland land near existing
generation, solar farms prefer desert, wind farms prefer ridgelines.

Housing growth adds three more signals so the result reads as a town rather than a blob:
development stays compact around a running centroid of existing housing instead of seeding
colonies across the valley; a street-alignment bonus turns clusters into blocks with
readable frontage; and density is decided by position, so apartments concentrate in the
middle and detached houses hold the fringe. When the fringe runs out of land the core
redevelops upward rather than growth simply stalling.

The street grid is a lattice of tiles nothing may be built on, so the gaps *are* the
road network — drawn as sidewalk, carriageway and centre lines, with junctions paved
corner to corner. Only the part of the lattice development has reached is paved: a
tile becomes road once something is built within two tiles of it, so the network
grows outward with the city and the frontier ends in stubs rather than running a
full city grid of empty asphalt out into open desert.
Buildings turn to face whichever neighbouring tile is carriageway.
What gets built comes from a single 0–1 "intensity" (how central, how built-up, how the
land was zoned), so the mix shifts continuously from office towers downtown through
flats and townhouses to detached houses at the edge, with corner shops on corner plots
and a school or tower arriving every so often as a landmark.

Data centers are 3×3 and deliberately low — real hyperscale sites are single-storey sheds
covering tens of acres, with their own substation yard, not office towers.

**The world is real 3D.** An orthographic camera at 45° yaw / 30° elevation gives the
classic 2:1 dimetric look, but it's a genuine Three.js scene with a depth buffer and real
shadows, rendered to a low-resolution buffer and upscaled nearest-neighbour for a
pixel-art finish. Every building is procedural low-poly geometry — no building sprites.
Terrain is instanced voxel blocks whose UVs are cut so one 32×32 pixel-art sprite wraps
onto a real 3D box.

---

## Project structure

```
index.html          markup + HUD skeleton (asset tags carry ?v= — bump on release)
style.css           layout, theme, responsive rules
pixelfont.css       the UI typeface, inlined  (generated — tools/genfont.py)
frames.css          the UI 9-slice frames, inlined (generated — tools/genframes.py)
game.js             simulation, economy, city data, hand-authored maps, UI, input
renderer3d.js       Three.js renderer: terrain, procedural buildings, day/night, weather
tiles_data.js       terrain textures inlined as data URIs (generated)
lib/three.min.js    Three.js r15x (vendored, MIT)
assets/             source art packs (see Credits)
tools/              Python asset pipeline — see below
```

Every generated file is inlined as base64, so the page still makes no external
request and still runs from a plain static host with no build step.

### The interface is pixel art too

The world renders to a low-resolution buffer and is upscaled nearest-neighbour,
so the chrome is built out of the same size pixel and by the same rules: flat
colour, hard edges, and shadows that are offset blocks rather than blur. There
is not one gradient in `style.css`.

`tools/genfont.py` builds the typeface. It rasterises a source face at a
nine-pixel cell with anti-aliasing off and re-vectorises every lit pixel as a
square contour — a genuine bitmap font in TrueType clothing. One design pixel is
100 font units and the em is 1000, so the em box is exactly ten pixels: used at
a multiple of 10px, every glyph edge lands on a whole screen pixel instead of
being resampled to grey. The whole face is 3.8 kB.

`tools/genframes.py` builds the panel frames — carved panel, raised button,
pressed button, sunken well — as tiny bitmaps drawn one design pixel at a time
and applied with CSS `border-image`, which is what gives the corners real
pixel-art detail instead of a border radius.

That constrains the type scale to two steps, 10px and 20px, since those are the
only sizes the face is crisp at. Hierarchy comes from that jump and from ink
colour; there is no half-step, because 12px or 14px would land the glyph grid
between screen pixels and undo the point.

### `tools/simtest.mjs` — headless simulation tests

`game.js` is a browser script, so the simulation normally can't be tested without a
browser. `tools/simtest.mjs` stubs the DOM and the renderer, evaluates `game.js` in a Node
VM context, and drives `newState` / `update` / `yearEnd` directly — which turns balance
questions into arithmetic:

```bash
node tools/simtest.mjs            # 68 checks
node tools/simtest.mjs --verbose  # plus a year-by-year ledger per city
```

It covers startup sanity for every city, that passive play can't coast to a win, that
revenue scales with the customer base, that saves round-trip exactly, that the
demolish-to-win exploit stays closed, and that no NaN can reach the HUD under stress. It
also reports how much capital a winning build-out costs against how much each city
actually earns.

Two real bugs were found by these tests rather than by playing: `restoreState` rebuilt
generation before demand, so a resumed grid came back with its battery storage idle; and
the win condition could be satisfied on a single frame by demolishing fossil plants.

Two more were found by building the end-of-run scorecard, which forced a comparison
between where a city started and where it finished. The year-end log had been
reporting the renewable share sampled *at* the year boundary — always midnight,
where solar is zero — rather than the year average the win is judged on. And the
city-select cards advertised a *nameplate* renewable share while the game measures
delivered energy, so LA promised 39% and then opened on a meter reading 27%. Both
now report the same thing the target is graded against.

### `tools/` — the art pipeline

The building models are not hand-placed in a 3D editor. `tools/blender_assets.py` defines
every plant as code (boxes, cylinders, lathes, prisms in Blender coordinates), and
`renderer3d.js` is a direct port of that same description into Three.js — which is why the
in-game models match the Blender renders exactly. The rest of the pipeline
(`genassets.py`, `postprocess.py`, `montage.py`, `gen_gui.py`) renders, trims, and
contact-sheets sprites for reference.

These scripts are development tooling, not required to run the game.

---

## Data sources

| Metric | Value | Source |
|---|---|---|
| Nevada renewable share | ~39% | EIA State Electricity Profiles 2024 |
| NYC renewable share | ~14% | NYISO 2024 |
| Seattle renewable share | ~91% | Seattle City Light 2024 |
| Natural gas emission factor | 410 kg CO₂/MWh | EPA eGRID WECC |
| Coal emission factor | 910 kg CO₂/MWh | EPA eGRID |
| Avg Reno home annual electricity | 12,000 kWh | EIA RECS, Mountain region |
| NV Energy residential rate | ~$0.12/kWh | NV Energy tariff |
| ConEd NYC residential rate | ~$0.21/kWh | ConEd 2024 |
| Seattle City Light rate | ~$0.10/kWh | SCL 2024 |
| Utility-scale solar cost | ~$20M / 50MW | NREL ATB 2024 |
| Utility-scale wind cost | ~$25M / 50MW | NREL ATB 2024 |
| Battery storage cost | ~$15M / 50MWh | NREL ATB 2024 |
| Typical data-center PUE | 1.5 | Uptime Institute Global Survey 2024 |
| Avg US car CO₂ per year | 4.6 tons | EPA |

Values are rounded and tuned for playability — this is a game that argues from real
numbers, not a forecasting tool.

---

## Credits

**Code, game design, simulation model, and 3D building models:** original work by the author.

**Third-party:**

| What | Used for | Licence |
|---|---|---|
| [Three.js](https://threejs.org) r15x | 3D rendering | MIT |
| "Isometric Tileset" pixel-art pack | ground/terrain block textures | ⚠️ **needs filling in — see below** |

`assets/buildings/` and `assets/tiles/` are **output of this project's own pipeline**
(`tools/postprocess.py` writes them), not third-party art.

A 500-file "Isometric City – Starter Set" pack was previously committed here. It was left
over from an earlier 2D-sprite version, was not referenced by any code, and has been
removed — it is recoverable from the first commit if it is ever wanted again.

> ### ⚠️ One thing to do before submitting
>
> The terrain tileset pack did not ship a licence file, and the CAC rules require you to
> disclose third-party assets. Find where you downloaded it (itch.io / Kenney /
> OpenGameArt / a marketplace) and record the creator's name, a link and the licence terms
> in the table above. Everything else in the project is either yours or MIT-licensed.

---

## Developer sandbox

A sandbox panel (budget cheats, growth-rate sliders, time-of-day scrub, instant win/lose)
is built in for testing and for demoing specific scenarios without playing to them.

- Press the **`` ` ``** (backtick) key at any time, or
- add `?dev` to the URL to also show a gear button.

It is hidden by default so it never appears during normal play.

Other URL parameters, handy for recording a demo video:

| Parameter | Effect |
|---|---|
| `?city=reno` | jump straight into a city (`reno`, `nyc`, `seattle`, `la`, `sf`) |
| `&t=5` | start at a given time offset (seconds) — controls time of day |
| `&pause` | start paused |
| `&zoom=1.5` | start zoomed |
| `&px=3` | chunkier pixels (larger upscale factor) |
| `&capture` | keep the WebGL buffer so screenshots capture the map |

> **Screenshots come out black without `?capture`.** WebGL clears its drawing
> buffer after compositing, so any screenshot tool grabs an empty canvas. Add
> `?capture` before taking stills for a write-up or recording a demo.

---

## Licence

Original code and assets © the author. Third-party assets remain under their own licences —
see [Credits](#credits).
