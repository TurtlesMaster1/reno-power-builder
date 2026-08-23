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
| Inspect a building or a tile | Hover it | — |
| Demolish | Demolish tab, then click a building | — |

Demolishing a plant costs 20% of its build price. The game plays with a mouse, on a
touchscreen, or from the keyboard alone.

**One in-game year takes about a minute** at normal speed, and a year is one full
day/night cycle, about two thirds of it daylight. That is deliberately unhurried: the levers this game is actually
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

**The rate is a trade, not free money.** Morale used to be a four-rung ladder that
ignored the price entirely below 1.2× baseline, so you could charge the city twenty
percent over the odds forever and nobody minded — while revenue is a straight multiple of
the rate. It is continuous now and made of three named pressures: price against the
city's own baseline, how many hours of the year the lights were out, and smog exposure.
The top bar names whichever one is hurting, because a bar that falls every year with no
stated cause reads as the game punishing you arbitrarily. And morale *gates growth* —
full speed at 35%, nothing at all below 10% — so a city that hates you stops paying for
your grid.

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

**Every clean source has a job the others cannot do.** For a long time this was not
true: the solar farm was both the cheapest capital per delivered megawatt-hour *and*
the cheapest to run, so there was one correct renewable and six decorations. Their
capital costs now sit within a few dollars a megawatt-hour of each other, which makes
*when* a plant produces the deciding factor rather than what it costs. Wind runs on a
diurnal profile that lulls in the afternoon and freshens after dark — 0.58× at midday,
1.42× in the small hours, averaging exactly 1 — so it is the natural partner to solar
rather than a worse copy of it, and the night, which is where a renewable target is
actually lost, becomes something you can plan for. Geothermal and hydro are clean firm
capacity; storage moves the midday surplus into the small hours; nuclear is the endgame
prize behind a policy fight.

Each build card leads with the two numbers a player is really choosing between —
**dollars per delivered megawatt-hour** and **the shape of the output**: *Daytime only —
nothing at all after dusk*, *Night-weighted*, *Firm*, *Storage*. Both are derived from
the plant table and the day curve, so a card can never quietly disagree with the
simulation behind it.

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

**And the smoke does something.** Each fossil plant lays a plume down that same wind
vector — the renderer owns it and the simulation reads it, so the model and the picture
cannot drift apart — thinning and spreading with distance, so a stack three tiles upwind
of you is far worse than one eight tiles away. It is scored on soot rather than carbon: a
gas turbine and a coal station are within a factor of two on CO₂ per year and nowhere
near it on what lands on the neighbourhood downwind, and scoring it on CO₂ would have
removed the reason to prefer gas when you have to burn something.

Three consequences, the three a real neighbourhood downwind of a stack suffers. The
ground dries out — grass to straw to bare dirt, reversing on its own over about three
years once the plant is gone. The people who live under it are angry, measured where the
*houses* are rather than as a board average, so an industrial corner choking on its own
smoke costs nothing if nobody lives there. And nobody new moves in, which shows up as a
hole in the map where the town refused to grow. **Where you put a fossil plant is now a
decision**, not just how many megawatts it is.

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
Where a road meets water it now crosses it. A water tile is spanned when the run of
water it belongs to has paved road on both banks along the same axis, so a bridge appears
only where a road genuinely wanted to cross and a river past an undeveloped block stays a
river. Buildings turn to face whichever neighbouring tile is carriageway.

Cars drive on the paved set — the same array the road geometry is built from — so traffic
appears exactly where development has reached, finds new streets as the town opens them,
and crosses the bridges without knowing what a bridge is. At a junction a car carries
straight on and turns only when it has to; picking uniformly looks like a drunken walk.
Street lamps stand on the kerb along the same set. Night used to be the town switching
off, with window emissives carrying it alone, which meant the roads — the thing that
gives the place its shape — vanished at dusk.
What gets built comes from a single 0–1 "intensity" (how central, how built-up, how the
land was zoned), so the mix shifts continuously from office towers downtown through
flats and townhouses to detached houses at the edge, with corner shops on corner plots
and a school or tower arriving every so often as a landmark.

Two rules keep that from producing the classic generated-town eyesore, a glass tower in
the middle of a street of bungalows. It used to happen constantly, because the densest,
most central blocks score best for *both*. A big building — tower, warehouse, data centre
— needs a ring with no detached houses in it, and the rule is not relaxed in the
last-resort placement path; a landmark the town cannot site properly simply is not built
this year. Symmetrically, a plot backing onto something big is inner-city land, so what
grows there is inner-city housing. And redevelopment climbs one rung at a time — house,
townhouse, flats — rather than turning a bungalow straight into a twenty-four-flat block,
which is the same mistake spread over two years.

Data centers are 3×3 and deliberately low — real hyperscale sites are single-storey sheds
covering tens of acres, with their own substation yard, not office towers.

**The world is real 3D.** An orthographic camera at 45° yaw / 30° elevation gives the
classic 2:1 dimetric look, but it's a genuine Three.js scene with a depth buffer and real
shadows, rendered to a low-resolution buffer and upscaled nearest-neighbour for a
pixel-art finish. Every building is procedural low-poly geometry — no building sprites.
Terrain is instanced voxel blocks whose UVs are cut so one 32×32 pixel-art sprite wraps
onto a real 3D box.

The shadows are deliberately *hard*. A percentage-closer filter spends its whole budget
producing a gradient two screen pixels wide that the nearest-neighbour upscale then turns
to mush; unfiltered edges land on the pixel grid like everything else. The shadow frustum
fits the built-up area rather than the whole board, which roughly doubles its effective
resolution for free. Tone mapping is Linear at exposure 1.0 — identical to none at all,
so daylight is untouched and exposure exists only to lift the small hours. ACES was the
obvious choice and it is the wrong one here: it desaturates, and a flat pixel-art palette
whose appeal is saturated colour comes out looking bleached.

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

`tools/genfont.py` builds the typeface. It rasterises a source face at an
eleven-pixel cell with anti-aliasing off and re-vectorises every lit pixel as a
square contour — a genuine bitmap font in TrueType clothing. One design pixel is
100 font units and the em is CELL+1 pixels, so used at a multiple of that every
glyph edge lands on a whole screen pixel instead of being resampled to grey. The
whole face is 4 kB.

The cell was nine pixels, and nine is under the height at which lowercase with a
descender resolves: the counters in *a*, *e* and *s* close up into blobs and *rn*
runs together into *m*, so every label had to be decoded rather than read. Eleven
costs about a fifth more width and gives every glyph a clear interior.

`tools/genframes.py` builds the panel frames — carved panel, raised button,
pressed button, sunken well — as tiny bitmaps drawn one design pixel at a time
and applied with CSS `border-image`, which is what gives the corners real
pixel-art detail instead of a border radius.

That constrains the type scale to two steps, 12px and 24px, since those are the
only sizes the face is crisp at. Hierarchy comes from that jump and from ink
colour; there is no half-step, because anything between would land the glyph grid
between screen pixels and undo the point.

The palette is keyed to the world rather than to a woodgrain UI kit. It was
orange-brown stained timber over a board of green grass and red desert, which
made the chrome read as a separate object laid on top of the game; the frames are
painted, weathered fence timber now and the face is a bone parchment, both taken
from colours already on the map. Gold is untouched — it is the one accent that
carries meaning, money and power, and it reads better against green than it ever
did against brown.

### `tools/simtest.mjs` — headless simulation tests

`game.js` is a browser script, so the simulation normally can't be tested without a
browser. `tools/simtest.mjs` stubs the DOM and the renderer, evaluates `game.js` in a Node
VM context, and drives `newState` / `update` / `yearEnd` directly — which turns balance
questions into arithmetic:

```bash
node tools/simtest.mjs            # 90 checks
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
