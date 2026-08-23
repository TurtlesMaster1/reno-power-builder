/* =========================================================================
   Headless simulation harness for Reno Power Builder.

   game.js is a browser script: it reaches for document, window and the WebGL
   renderer. This harness stubs all three, evaluates game.js in a fresh VM
   context, and then drives the pure simulation (newState / update / yearEnd)
   with no browser at all — so the economy and the win/lose conditions can be
   checked as arithmetic instead of by playing.

     node tools/simtest.mjs            run every check
     node tools/simtest.mjs --verbose  also print a year-by-year ledger

   Exits non-zero if any check fails.
   ========================================================================= */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VERBOSE = process.argv.includes('--verbose');

/* --------------------------- browser stubs ---------------------------- */
function makeElement() {
  const el = {
    style: {}, dataset: {}, textContent: '', innerHTML: '', value: 0,
    checked: false, disabled: false, title: '', className: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {}, removeChild() {}, setAttribute() {}, remove() {},
    addEventListener() {}, focus() {},
    querySelector: () => makeElement(), querySelectorAll: () => [],
    getContext: () => ctx2d,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
    clientWidth: 1280, clientHeight: 720, width: 1280, height: 720,
  };
  return el;
}
const ctx2d = new Proxy({}, { get: () => () => {} });

function makeContext() {
  const R3Dstub = new Proxy({}, {
    get: (_, k) => (k === 'pickTile' ? () => null : () => {}),
  });
  const doc = {
    getElementById: () => makeElement(),
    createElement: () => makeElement(),
    querySelector: () => makeElement(),
    querySelectorAll: () => [],
    addEventListener() {},
    head: makeElement(), body: makeElement(),
    activeElement: null, hidden: false,
  };
  const win = {
    addEventListener() {}, removeEventListener() {},
    requestAnimationFrame: () => 0,
    /* The game debounces its save on deliberate player actions, so it wants
       timers to exist. They are deliberately inert here: firing them would
       serialise the entire board on every build, and the greedy-player tests
       put up hundreds of plants -- it took the suite from seconds to minutes.
       The year-boundary save still runs, which is the path worth exercising. */
    setTimeout: () => 0,
    clearTimeout: () => {},
    location: { search: '' },
    URLSearchParams,
    document: doc,
    innerWidth: 1280, innerHeight: 720,
    console,
  };
  win.window = win;
  const ctx = vm.createContext(win);
  ctx.R3D = R3Dstub;
  ctx.TILE_TEX = {};
  // The sim calls Math.random() in two places that matter: findZonedSpot picks
  // among near-equal sites, and yearEnd walks the fuel price. Left alone the
  // whole suite is flaky — a marginal city wins on one run and loses on the
  // next. Seed it so a failure is a real regression rather than a dice roll.
  let seed = 0x2f6e2b1;
  ctx.Math = Object.create(Math);
  ctx.Math.random = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0;
    return seed / 4294967296;
  };
  ctx.__reseed = (s) => { seed = s >>> 0 || 1; };
  return ctx;
}

function loadGame() {
  const ctx = makeContext();
  const src = fs.readFileSync(path.join(ROOT, 'game.js'), 'utf8');
  // 'use strict' + top-level let/const stay inside the context's global lexical
  // scope, so re-expose the few symbols the harness drives via globalThis.
  vm.runInContext(src + `
    ;globalThis.__api = { newState, update, yearEnd, recalcGeneration, currentDemand,
      annualCosts, PLANTS, CITIES, POLICIES, RENEW_SOURCES, YEAR_SECONDS,
      placeBuildingObj, findZonedSpot, bgroupOf, tryPlace, tryDemolish, footprintFree,
      serializeState, restoreState, getSolarMult, windProfile, SOLAR_DUTY,
      DAY_START, DAY_END, updateSmog, smogAt, GRID, densifyCore, RES_KINDS,
      WIN_HOLD_YEARS, deliveredMWh,
      get S(){ return S; }, set S(v){ S = v; } };
    globalThis.__api.reseed = globalThis.__reseed;
  `, ctx, { filename: 'game.js' });
  ctx.__api.reseed = ctx.__reseed;
  return ctx.__api;
}

/* --------------------------- test helpers ----------------------------- */
let failures = 0, checks = 0;
function check(name, ok, detail = '') {
  checks++;
  if (ok) { console.log(`  \x1b[32mPASS\x1b[0m ${name}`); }
  else { failures++; console.log(`  \x1b[31mFAIL\x1b[0m ${name}${detail ? '\n       ' + detail : ''}`); }
}
const M = v => (v / 1e6).toFixed(1) + 'M';
const pct = v => (v * 100).toFixed(1) + '%';

/* Run a city forward `years` in-game years at a fixed timestep, optionally
   applying a per-year strategy callback. Returns a per-year ledger. */
function simulate(api, cityKey, years, opts = {}) {
  const { onYear = null, dt = 1 / 30, price = null, seed = 0x2f6e2b1 } = opts;
  // Every city draws from one shared RNG stream, so without this a change to
  // one city's deadline silently shifts the dice for every city after it and
  // unrelated checks flip. Reseed per run: each city is then independent and a
  // failure means that city actually regressed.
  if (api.reseed) api.reseed(seed);
  api.S = api.newState(cityKey);
  const S = api.S;
  if (price != null) S.price = price;
  const ledger = [];
  let lastYear = S.year;
  const steps = Math.ceil((years * api.YEAR_SECONDS) / dt);
  for (let i = 0; i < steps; i++) {
    api.update(dt);
    if (S.over) break;
    if (S.year !== lastYear) {
      lastYear = S.year;
      ledger.push({
        year: S.year, budget: S.budget, morale: S.morale, renewPct: S.renewPct,
        demand: S.demand, gen: S.gen, homes: S.homesNow, dcs: S.dcsNow,
      });
      if (onYear) onYear(S, api);
    }
  }
  return { S, ledger, over: S.over, won: S.won };
}

/* ============================== CHECKS ================================= */
console.log('\nReno Power Builder — headless simulation checks\n');

const api = loadGame();
const CITY_KEYS = Object.keys(api.CITIES);
/* Sandbox is free play: unlimited funds, no win and no fail state, and a
   deliberately unreachable target year. Campaign checks (winnability, capital,
   passive-loss, the demolish exploit) are meaningless there, and simulating to
   its year_target would run ten thousand in-game years. It still goes through
   startup, numeric stability and the save round-trip, which is where it can
   actually break. */
const CAMPAIGN_KEYS = CITY_KEYS.filter(k => !api.CITIES[k].sandbox);

/* ---- 1. every city boots into a survivable state ---- */
console.log('Startup:');
const startShare = {};
for (const key of CITY_KEYS) {
  if (api.reseed) api.reseed(0x2f6e2b1);
  const S = api.newState(key);
  api.recalcGeneration(S);
  const d = api.currentDemand(S).d;
  const finite = [S.budget, S.morale, S.gen, d, S.renewPct].every(Number.isFinite);
  check(`${key}: state is finite`, finite,
    `budget=${S.budget} morale=${S.morale} gen=${S.gen} demand=${d} renew=${S.renewPct}`);
  check(`${key}: starts with a supply margin`, S.gen >= d,
    `supply ${M(S.gen)} vs demand ${M(d)} MWh`);
  check(`${key}: does not start already at its renewable target`,
    S.renewPct < S.city.target,
    `starts ${pct(S.renewPct)}, target ${pct(S.city.target)}`);
  startShare[key] = S.renewPct;
}

/* ---- 2. doing nothing must eventually cost you the city ---- */
console.log('\nDo-nothing run (no builds, no policies, baseline price):');
for (const key of CAMPAIGN_KEYS) {
  const r = simulate(api, key, 25);
  const outcome = r.won ? 'WON' : r.over ? 'LOST' : 'still running';
  check(`${key}: passive play does not coast to a win`, !r.won,
    `outcome after 25 years: ${outcome}`);
  if (VERBOSE) {
    console.log(`       ${key}: ${outcome} at year ${r.S.year}; ` +
      `budget ${M(r.S.budget)} morale ${r.S.morale.toFixed(0)} renew ${pct(r.S.renewPct)}`);
    for (const l of r.ledger.slice(0, 8))
      console.log(`         yr${String(l.year).padStart(2)} budget ${M(l.budget).padStart(8)} ` +
        `demand ${M(l.demand)} gen ${M(l.gen)} renew ${pct(l.renewPct)}`);
  }
}

/* ---- 3. revenue must scale with the customer base ----
   The bug this guards: revenueBase was frozen at its year-1 value, so a city
   could double in size and earn exactly the same. Compare year-1 revenue to
   year-N revenue at identical price and full service. */
console.log('\nRevenue scales with the city:');
for (const key of ['reno', 'la']) {
  const S = api.newState(key);
  const startDemand = S.demandStart;
  check(`${key}: demandStart is recorded`, Number.isFinite(startDemand) && startDemand > 0,
    `demandStart=${startDemand}`);
  // simulate growth by advancing the customer base directly
  const grown = startDemand * 1.75;
  const rev = (sold) => S.revenueBase * (sold / S.demandStart) * (S.price / S.city.baseline);
  check(`${key}: 75% more demand yields ~75% more revenue`,
    Math.abs(rev(grown) / rev(startDemand) - 1.75) < 0.001,
    `ratio = ${(rev(grown) / rev(startDemand)).toFixed(3)}`);
  check(`${key}: an unserved grid earns less`, rev(startDemand * 0.5) < rev(startDemand));
}

/* ---- 4. the renewable metric cannot be gamed by storage alone ----
   Batteries have cap:0 but add their store to BOTH sides of the renewable
   ratio. Confirm how far pure battery-spam can actually move the needle. */
console.log('\nRenewable-metric integrity:');
{
  const S = api.newState('reno');
  api.recalcGeneration(S);
  const before = S.renewPct;
  const p = api.PLANTS.battery;
  let placed = 0;
  for (let i = 0; i < 40; i++) {
    const spot = api.findZonedSpot(S, p, 'plant');
    if (!spot) break;
    api.placeBuildingObj(S, spot.col, spot.row, 'plant', 'battery');
    placed++;
  }
  api.recalcGeneration(S);
  const after = S.renewPct;
  const costFor = placed * p.build;
  check(`40 batteries do not reach the renewable target`,
    after < S.city.target,
    `renew ${pct(before)} -> ${pct(after)} after ${placed} batteries ` +
    `(costing $${M(costFor)}, budget is $${M(S.city.budget)})`);
  check(`battery spam is unaffordable anyway`, costFor > S.city.budget,
    `${placed} batteries cost $${M(costFor)} vs $${M(S.city.budget)} budget`);
  if (VERBOSE) console.log(`       renewPct ${pct(before)} -> ${pct(after)} (+${pct(after - before)})`);
}

/* ---- 3b. the rate slider has to be a real decision ----
   For a long time it was not. Morale ignored the rate entirely below 1.2x
   baseline and moved in fixed steps above it, and the growth model weighted
   morale at 0.0004 per point -- so charging the city half as much again cost
   almost nothing, and revenue is a straight multiple of the rate. These pin the
   trade in place: charging more must cost you the city's goodwill and its
   growth, and charging less must buy them back. */
console.log('\nThe rate is a trade, not free money:');
{
  const runAt = (mult) => {
    const r = simulate(api, 'reno', 8, { price: api.CITIES.reno.baseline * mult });
    return r.S;
  };
  const cheap = runAt(0.85), base = runAt(1.0), dear = runAt(1.6);
  check('charging more than baseline costs morale',
    dear.morale < base.morale - 5,
    `morale after 8 years: baseline ${base.morale.toFixed(0)}, 1.6x ${dear.morale.toFixed(0)}`);
  check('charging less than baseline buys morale',
    cheap.morale > base.morale,
    `baseline ${base.morale.toFixed(0)}, 0.85x ${cheap.morale.toFixed(0)}`);
  check('an expensive city grows more slowly',
    dear.homeRate < base.homeRate,
    `housing rate: baseline ${pct(base.homeRate)}/yr, 1.6x ${pct(dear.homeRate)}/yr`);
}
{
  // and the gate: an unhappy city stops attracting anyone at all
  const S = api.newState('reno');
  api.S = S;
  S.morale = 6;
  S.dev.noBankrupt = true;
  api.yearEnd();
  check('a miserable city stops growing',
    S.dcRate === 0 && S.homeRate <= 0.02,
    `at 6% morale: housing ${pct(S.homeRate)}/yr, data centres ${pct(S.dcRate)}/yr`);
}

/* ---- 4b. the clean sources have to be different from each other ----
   For a long time there was exactly one correct renewable: the solar farm was
   both the cheapest capital per delivered megawatt-hour AND the cheapest to
   run, so wind, geothermal and hydro were decoration. These checks pin the two
   properties that stop that happening again -- wind and solar have to be
   ANTI-correlated over the day, and no clean source may be dominated on price
   badly enough that its shape stops mattering. */
console.log('\nThe clean sources are actually different:');
{
  const noon = (api.DAY_START + api.DAY_END) / 2;
  const midnight = (noon + 0.5) % 1;
  check('wind blows hardest when the sun is down',
    api.windProfile(midnight) > 1.2 && api.windProfile(noon) < 0.8,
    `midnight x${api.windProfile(midnight).toFixed(2)}, noon x${api.windProfile(noon).toFixed(2)}`);
  // the mean has to stay 1, or city.windMult silently stops meaning what it says
  let m = 0; const N = 720;
  for (let i = 0; i < N; i++) m += api.windProfile(i / N);
  check('the wind profile averages out to its nameplate', Math.abs(m / N - 1) < 0.005,
    `mean x${(m / N).toFixed(4)}`);

  // capital per delivered MWh/yr, which is the number a player is really
  // choosing between. Nuclear is excluded: it is the locked endgame prize and
  // is SUPPOSED to dominate once you have paid the political price for it.
  const delivered = (k) => {
    const p = api.PLANTS[k];
    return p.cap * (p.solar ? api.SOLAR_DUTY : 1);
  };
  const CLEAN = ['solar', 'wind', 'geothermal', 'hydro'];
  const cost = CLEAN.map(k => api.PLANTS[k].build / delivered(k));
  const spread = Math.max(...cost) / Math.min(...cost);
  check('no clean source is priced out of the conversation', spread < 1.35,
    CLEAN.map((k, i) => `${k} $${cost[i].toFixed(1)}/MWh`).join(', ') +
    ` -> spread ${spread.toFixed(2)}x`);
}

{
  /* And the consequence that matters: an all-solar grid must fail overnight
     where the same money spent half on wind does not. This is the whole reason
     the renewable share is measured as delivered energy. */
  const nightShare = (mix) => {
    if (api.reseed) api.reseed(0x51a7c3);
    const S = api.newState('reno');
    S.dev.noBankrupt = true; S.budget = 1e12;
    for (const [key, n] of mix) {
      const p = api.PLANTS[key];
      for (let i = 0; i < n; i++) {
        const spot = api.findZonedSpot(S, p, api.bgroupOf('plant', key));
        if (!spot) break;
        api.placeBuildingObj(S, spot.col, spot.row, 'plant', key);
      }
    }
    const midnight = (((api.DAY_START + api.DAY_END) / 2) + 0.5) % 1;
    api.recalcGeneration(S, midnight);
    return S.renewPct;
  };
  // matched capital: 12 solar farms (26M) vs 7 solar + 8 wind (~26M/22M)
  const allSolar = nightShare([['solar', 12]]);
  const mixed = nightShare([['solar', 7], ['wind', 8]]);
  check('an all-solar grid collapses after dark', allSolar < 0.45,
    `renewable share at midnight ${pct(allSolar)} with twelve solar farms`);
  check('spending the same money on wind holds the night', mixed > allSolar + 0.10,
    `all-solar ${pct(allSolar)} vs solar+wind ${pct(mixed)} at midnight`);
}

/* ---- 4c. the smoke has to do something ----
   Fossil plants used to emit a decorative plume and nothing else: you could
   park four coal stations directly upwind of the densest housing on the board
   and suffer only a number in the CO2 readout. These pin the three consequences
   -- the land goes bad downwind and not upwind, it recovers once the source is
   gone, and it costs the city its morale and its growth. */
console.log('\nSmoke does something:');
// the prevailing wind, as game.js reads it off the renderer (which is absent here)
const WIND_U = (() => { const l = Math.hypot(-38, 15); return { x: -38 / l, z: 15 / l }; })();
{
  const S = api.newState('reno');
  api.S = S;
  S.dev.noBankrupt = true; S.budget = 1e12;
  // Reno starts with a fossil fleet already on the board; clear it so this
  // measures one plume rather than the sum of six.
  S.buildings = S.buildings.filter(b => b.kind !== 'plant');
  api.placeBuildingObj(S, 20, 20, 'plant', 'coal');
  for (let y = 0; y < 4; y++) api.updateSmog(S);

  // coal is 2x2, so its plume starts from the centre of the footprint
  const at = (d) => api.smogAt(S, Math.round(20.5 + WIND_U.x * d), Math.round(20.5 + WIND_U.z * d));
  const down = at(4), up = at(-4);
  check('a coal plant poisons the ground downwind of it', down > 0.4,
    `four tiles downwind: ${down.toFixed(2)}`);
  check('and leaves the ground upwind alone', up < 0.05,
    `four tiles upwind: ${up.toFixed(3)} vs ${down.toFixed(3)} downwind`);
  check('a plume thins with distance', at(2) > at(7) && at(7) > 0,
    `2 tiles ${at(2).toFixed(2)}, 7 tiles ${at(7).toFixed(2)}`);

  const dirty = down;
  S.buildings = S.buildings.filter(b => b.plant !== 'coal');
  for (let y = 0; y < 4; y++) api.updateSmog(S);
  check('and the land recovers once the plant is gone', at(4) < dirty * 0.35,
    `${dirty.toFixed(2)} -> ${at(4).toFixed(2)} four years after demolition`);
}
{
  /* And it has to reach the people. Comparing a coal city against a clean one
     would measure the wrong thing -- the coal city has more supply and browns
     out less, which is worth more morale than the smog costs. So both runs
     build the SAME three coal plants and differ only in where: upwind of the
     houses, where the plume blows over them, or downwind, where it blows away.
     That is exactly the decision the model exists to make matter. */
  const run = (side) => {
    if (api.reseed) api.reseed(0x77aa31);
    api.S = api.newState('reno');
    const S = api.S;
    S.dev.noBankrupt = true; S.budget = 1e12;
    let n = 0, cx = 0, cy = 0;
    for (const b of S.buildings) if (b.kind !== 'plant') { cx += b.col; cy += b.row; n++; }
    cx = n ? cx / n : 20; cy = n ? cy / n : 20;
    const sgn = side === 'upwind' ? -1 : 1;
    let built = 0;
    for (const d of [4, 6, 8]) {
      // nudge around the target until a 2x2 actually fits, so both sides end up
      // with the same number of plants and only their siting differs
      const c0 = Math.round(cx + sgn * WIND_U.x * d), r0 = Math.round(cy + sgn * WIND_U.z * d);
      let placed = false;
      for (let ring = 0; ring <= 3 && !placed; ring++)
        for (let dr = -ring; dr <= ring && !placed; dr++)
          for (let dc = -ring; dc <= ring && !placed; dc++) {
            const c = c0 + dc, r = r0 + dr;
            if (c < 0 || r < 0 || c >= api.GRID - 1 || r >= api.GRID - 1) continue;
            if (!api.footprintFree(S, c, r, 2, api.PLANTS.coal)) continue;
            api.placeBuildingObj(S, c, r, 'plant', 'coal'); built++; placed = true;
          }
    }
    for (let i = 0; i < api.YEAR_SECONDS * 30 * 8; i++) { api.update(1 / 30); if (S.over) break; }
    return { S, built };
  };
  const up = run('upwind'), down = run('downwind');
  check('the same coal plants sited upwind of the houses cost more morale',
    up.built === down.built && up.S.morale < down.S.morale - 3,
    `${up.built} vs ${down.built} plants: upwind ${up.S.morale.toFixed(0)}% morale ` +
    `(exposure ${pct(up.S.smogExposure)}), downwind ${down.S.morale.toFixed(0)}% ` +
    `(exposure ${pct(down.S.smogExposure)})`);
  check('and the city grows more slowly under the plume',
    up.S.homesNow < down.S.homesNow,
    `homes after 8 years: upwind ${M(up.S.homesNow)}, downwind ${M(down.S.homesNow)}`);
}

/* ---- 4d. the town has to grow into something believable ----
   Two long-standing eyesores: a glass office tower landing in the middle of a
   street of bungalows -- which happened constantly, because the densest and
   most central blocks score best for BOTH -- and a detached house being
   replaced by a twenty-four-flat block in a single step. */
console.log('\nThe town grows into something believable:');
{
  if (api.reseed) api.reseed(0x4c1d99);
  api.S = api.newState('reno');
  const S = api.S;
  S.dev.noBankrupt = true; S.budget = 1e12;
  for (let i = 0; i < api.YEAR_SECONDS * 30 * 14; i++) { api.update(1 / 30); if (S.over) break; }

  const BIG = new Set(['office', 'warehouse', 'datacenter']);
  const at = (c, r) => (S.tiles[r] && S.tiles[r][c] && S.tiles[r][c].building) || null;
  let clashes = 0, bigs = 0;
  for (const b of S.buildings) {
    if (!BIG.has(b.kind)) continue;
    bigs++;
    const sz = b.size || 1;
    outer:
    for (let r = b.row - 1; r < b.row + sz + 1; r++)
      for (let c = b.col - 1; c < b.col + sz + 1; c++) {
        const n = at(c, r);
        if (n && n.kind === 'home') { clashes++; break outer; }
      }
  }
  check('no office or warehouse backs onto a detached house',
    clashes === 0, `${clashes} of ${bigs} big buildings after 14 years`);
  check('and the town built some anyway', bigs >= 2,
    `${bigs} offices/warehouses/data centres`);
}
{
  // the density ladder: one rung per pass, never house straight to flats
  if (api.reseed) api.reseed(0x4c1d99);
  api.S = api.newState('reno');
  const S = api.S;
  // Clear the seeded fabric: the city starts with townhouses and flats already
  // on the board, and this is a question about what ONE rung of the ladder does
  // to a street of detached houses.
  for (const b of S.buildings) if (api.RES_KINDS.has(b.kind)) {
    for (let dr = 0; dr < (b.size || 1); dr++) for (let dc = 0; dc < (b.size || 1); dc++) {
      const t = S.tiles[b.row + dr][b.col + dc];
      t.occupied = false; t.bgroup = null; t.building = null;
    }
  }
  S.buildings = S.buildings.filter(b => !api.RES_KINDS.has(b.kind));
  // a solid block of detached houses with enough neighbours to qualify
  for (let r = 16; r < 22; r++) for (let c = 16; c < 22; c++) {
    const t = S.tiles[r][c];
    if (!t.street && !t.building && !t.occupied && t.type !== 'water')
      api.placeBuildingObj(S, c, r, 'home', null);
  }
  const count = (k) => S.buildings.filter(b => b.kind === k).length;
  const before = { home: count('home'), townhouse: count('townhouse'), apartment: count('apartment') };
  api.densifyCore(S, 6);
  const mid = { home: count('home'), townhouse: count('townhouse'), apartment: count('apartment') };
  check('densifying a street of houses makes townhouses, not tower blocks',
    before.home - mid.home === 6 && mid.townhouse === 6 && mid.apartment === 0,
    `one pass over ${before.home} detached houses: ${mid.home} homes, ` +
    `${mid.townhouse} townhouses, ${mid.apartment} flats`);
  api.densifyCore(S, 6);
  const after = { home: count('home'), townhouse: count('townhouse'), apartment: count('apartment') };
  check('and the townhouses go up next', after.apartment > 0,
    `two passes: ${after.home} homes, ${after.townhouse} townhouses, ${after.apartment} flats`);
}

/* ---- 4e. the road grid is not buildable ----
   The growth model always respected this; the player's placement never checked
   it, so you could drop a wind farm in the middle of a carriageway -- while the
   hover panel was telling you nothing is ever built on a street. */
console.log('\nNothing gets built on the road:');
{
  const S = api.newState('reno');
  api.S = S;
  let street = null;
  for (let r = 2; r < 38 && !street; r++) for (let c = 2; c < 38; c++) {
    const t = S.tiles[r][c];
    if (t.street && t.type !== 'water' && !t.occupied) { street = t; break; }
  }
  check('a street tile exists to test against', !!street);
  check('a plant will not fit on a street tile',
    !api.footprintFree(S, street.col, street.row, 1, api.PLANTS.geothermal),
    `tile ${street.col},${street.row}`);
  check('nor will a footprint that merely overlaps one', (() => {
    // walk left until the 2x2 starting here would cover the street tile
    const c = street.col - 1, r = street.row;
    if (c < 0) return true;
    return !api.footprintFree(S, c, r, 2, api.PLANTS.solar);
  })(), 'a 2x2 straddling the kerb');
  check('and no city starts with one already there',
    S.buildings.every(b => b.plant === 'hydro' || !S.tiles[b.row][b.col].street),
    S.buildings.filter(b => b.plant !== 'hydro' && S.tiles[b.row][b.col].street)
      .map(b => b.plant || b.kind).join(', ') || 'none');
}

/* ---- 4f. the deadline means what the card says it means ----
   Both endings used to be judged against the year that had just STARTED rather
   than the one yearEnd() had just scored, so completing the final hold during
   the target year scored the win one frame after the deadline test had begun
   rejecting it: "60% by Year 15" really meant "hold it through Year 14". */
console.log('\nThe advertised deadline is the real one:');
{
  const S = api.newState('reno');
  api.S = S;
  S.dev.noBankrupt = true;
  const target = S.city.year_target;
  // stand at the very end of the target year, one hold short of the win
  S.targetHeldYears = api.WIN_HOLD_YEARS - 1;
  S.year = target;
  S.time = target * api.YEAR_SECONDS - 0.001;
  S.yrGen = 1e6; S.yrRenew = 1e6;        // a perfect final year
  S.blackoutYear = 0;
  api.update(0.01);                       // crosses into the next year
  check('holding the target through the final year still wins',
    S.won === true, `won=${S.won} over=${S.over} year=${S.year}`);
}
{
  const S = api.newState('reno');
  api.S = S;
  S.dev.noBankrupt = true;
  const target = S.city.year_target;
  S.targetHeldYears = 0;
  S.year = target;
  S.time = target * api.YEAR_SECONDS - 0.001;
  api.update(0.01);
  check('and missing it still loses at the same boundary',
    S.over === true && S.won !== true, `won=${S.won} over=${S.over}`);
}

/* ---- 4g. a battery is only as clean as what charged it ----
   Discharge counted as renewable unconditionally, so a gas-fired grid could
   bank its daytime surplus and launder it into a renewable night. */
console.log('\nStorage does not launder fossil energy:');
{
  const S = api.newState('reno');
  api.S = S;
  S.dev.noBankrupt = true; S.budget = 1e12;
  const p = api.PLANTS.battery;
  for (let i = 0; i < 3; i++) {
    const spot = api.findZonedSpot(S, p, api.bgroupOf('plant', 'battery'));
    if (spot) api.placeBuildingObj(S, spot.col, spot.row, 'plant', 'battery');
  }
  const midnight = (((api.DAY_START + api.DAY_END) / 2) + 0.5) % 1;

  // the bank only discharges into a shortfall, so make one
  api.recalcGeneration(S, midnight);
  S.demand = S.gen * 1.4;
  S.batterySoC = 1;

  S.batteryClean = 0;                     // bank filled entirely by fossil
  api.recalcGeneration(S, midnight);
  const dirty = S.renewPct;

  S.batteryClean = 1;                     // same bank, filled by renewables
  api.recalcGeneration(S, midnight);
  const cleanBank = S.renewPct;

  check('a fossil-charged bank does not count as renewable', cleanBank > dirty + 0.02,
    `midnight share: fossil-charged ${pct(dirty)}, renewable-charged ${pct(cleanBank)}`);
}

/* ---- 4h. no starting plant exceeds its own nameplate ---- */
console.log('\nThe starting fleet is built to spec:');
for (const key of CITY_KEYS) {
  const S = api.newState(key);
  const over = S.buildings.filter(b => b.kind === 'plant' && b.cap > api.PLANTS[b.plant].cap * 1.001)
    .map(b => `${b.plant} ${(b.cap / api.PLANTS[b.plant].cap * 100).toFixed(0)}%`);
  check(`${key}: no plant is rated above 100% of its own capacity`, over.length === 0,
    over.join(', ') || 'all within nameplate');
}

/* ---- 4i. an ending has to say what actually happened ----
   The loss text was one hardcoded sentence, "short of the N% target", printed
   whatever the numbers were -- so finishing at 67% against a 60% target with
   the hold streak broken by a blackout told the player 67% was short of 60%. */
console.log('\nThe ending explains itself:');
{
  const S = api.newState('reno');
  api.S = S;
  S.dev.noBankrupt = true;
  const target = S.city.year_target;
  S.year = target; S.time = target * api.YEAR_SECONDS - 0.001;
  // past the target, but the streak was broken along the way
  S.yrGen = 1e6; S.yrRenew = 0.9e6; S.targetHeldYears = 1; S.blackoutYear = 0;
  api.update(0.01);
  check('beating the target but missing the hold says so',
    /held it cleanly for only/.test(S.endMsg || ''), S.endMsg || '(no ending)');
}

/* ---- 5. a win must actually be reachable ----
   Build out renewables with an unlimited budget and confirm the win fires. */
console.log('\nWin reachability (sandbox budget):');
for (const key of CAMPAIGN_KEYS) {
  if (api.reseed) api.reseed(0x2f6e2b1);
  api.S = api.newState(key);
  const S = api.S;
  S.dev.noBankrupt = true; S.dev.freeBuild = true;
  S.budget = 1e12;
  // blanket the map with the city's best renewable
  const best = S.city.solarMult >= S.city.windMult ? 'solar' : 'wind';
  const p = api.PLANTS[best];
  let built = 0;
  for (let i = 0; i < 400; i++) {
    const spot = api.findZonedSpot(S, p, api.bgroupOf('plant', best));
    if (!spot) break;
    api.placeBuildingObj(S, spot.col, spot.row, 'plant', best);
    built++;
  }
  // Measure the YEAR AVERAGE, not the instant. renewPct is now an energy share,
  // and this loop starts at t=0 — midnight — where solar output is zero, so
  // sampling it directly would report a map covered in solar farms as 0% solar.
  let g = 0, r = 0;
  for (let i = 0; i < api.YEAR_SECONDS * 30; i++) {
    api.update(1 / 30);
    if (S.over) break;
    const yf = (1 / 30) / api.YEAR_SECONDS;
    g += S.gen * yf; r += S.renewGen * yf;
  }
  const yearShare = g > 0 ? r / g : 0;
  check(`${key}: renewable target is reachable by building ${best}`,
    yearShare >= S.city.target,
    `reached ${pct(yearShare)} across the year with ${built} ${best} plants; target ${pct(S.city.target)}`);
}

/* ---- 5b. a competent player must be able to win, on the real budget ----
   This is the balance question that matters: not "is the target reachable with
   infinite money" but "can someone playing sensibly get there by the deadline
   without going bankrupt or blacking the city out". The strategy below is
   deliberately simple — build the city's best renewable whenever it is
   affordable, retire the dirtiest fossil plant once doing so still leaves a
   supply margin, and nudge the rate up only if the budget is running dry. */
// firm (always-on) renewable capacity — what the grid can lean on after dark
function firmRenewable(api, S) {
  let firm = S.offmap.renewGen;
  for (const b of S.buildings) {
    if (b.kind !== 'plant') continue;
    const p = api.PLANTS[b.plant];
    if (!api.RENEW_SOURCES.has(b.plant) || p.solar) continue;   // solar is not firm
    firm += b.cap * (p.wind ? S.city.windMult : 1);
  }
  return firm;
}
function buy(api, S, key, n = 1) {
  const p = api.PLANTS[key];
  let built = 0;
  for (let i = 0; i < n; i++) {
    if (S.budget < p.build) break;
    const spot = api.findZonedSpot(S, p, api.bgroupOf('plant', key));
    if (!spot) break;
    api.placeBuildingObj(S, spot.col, spot.row, 'plant', key);
    S.budget -= p.build; built++;
  }
  return built;
}

function greedyPlayer(api, S) {
  const best = S.city.solarMult >= S.city.windMult ? 'solar' : 'wind';

  // efficiency policies first — they are cheap and permanently cut demand
  for (const pol of api.POLICIES) {
    if (S.policies.has(pol.id)) continue;
    if ((pol.demand || 0) >= 0) continue;                 // demand-cutting only
    if (S.budget < pol.cost * 3) continue;
    S.budget -= pol.cost; S.policies.add(pol.id);
    S.demandMult *= 1 + pol.demand;
    S.morale = Math.max(0, Math.min(100, S.morale + (pol.morale || 0)));
  }

  // Storage is what actually lets a solar-heavy grid retire fossil, because
  // solar output is zero at night. Keep enough firm capacity + storage to cover
  // the dark hours before buying more panels.
  /* Now that the renewable share is measured on delivered ENERGY, solar alone
     cannot win: it contributes nothing for roughly half of every year. A
     competent player answers the night with firm generation and storage, so
     that is what this models — spend on geothermal and batteries while the
     night is short of cover, and only then add panels for the daytime share. */
  const firm = firmRenewable(api, S);
  const nightGap = Math.max(0, S.demand * 1.1 - firm);
  const stored = S.batteryStore || 0;
  if (nightGap > 0) {
    if (stored < nightGap * 0.6 && S.budget > api.PLANTS.battery.build * 2) {
      buy(api, S, 'battery', 4);
    }
    if (S.city.key !== 'seattle') buy(api, S, 'geothermal', 5);   // firm, round-the-clock
  }
  buy(api, S, best, 6);
  api.recalcGeneration(S);

  // Retire fossil once firm renewables plus storage can carry the night.
  const canCarry = firmRenewable(api, S) + (S.batteryStore || 0) * 0.35;
  const fossil = S.buildings.filter(b => b.kind === 'plant' && api.PLANTS[b.plant].co2 > 0)
    .sort((a, b) => api.PLANTS[b.plant].co2 * b.capRatio - api.PLANTS[a.plant].co2 * a.capRatio);
  for (const b of fossil) {
    const cost = api.PLANTS[b.plant].build * 0.20;
    if (S.budget < cost * 2) break;
    if (canCarry < S.demand * 1.05) break;
    api.S = S; api.tryDemolish(S.tiles[b.row][b.col]);
    api.recalcGeneration(S);
  }

  // raise the rate if the fund is thin (morale cost is accepted)
  if (S.budget < S.city.budget * 0.6) S.price = Math.min(0.35, S.price * 1.06);
  else if (S.morale < 45) S.price = Math.max(S.city.baseline, S.price * 0.96);
}

console.log('\nWinnability by a greedy player (real budget, real rules):');
for (const key of CAMPAIGN_KEYS) {
  const city = api.CITIES[key];
  const r = simulate(api, key, city.year_target + 1, { onYear: (S, a) => greedyPlayer(a, S) });
  const S = r.S;
  const outcome = r.won ? `WON in year ${S.year}`
    : r.over ? `LOST in year ${S.year}`
    : `missed: ${pct(S.renewPct)} of ${pct(city.target)} by year ${S.year}`;
  check(`${key}: a greedy build-out wins by year ${city.year_target}`, r.won, outcome);
  if (VERBOSE) console.log(`       ${key}: ${outcome}; budget $${M(S.budget)}, ` +
    `morale ${S.morale.toFixed(0)}, renew ${pct(S.renewPct)}, price $${S.price.toFixed(2)}`);
}

/* ---- 5c. capital required vs capital available ----
   Diagnostic, not a pass/fail: how much money a winning build-out costs,
   against how much the city actually earns before its deadline. A ratio above
   1.0 means the target cannot be paid for, no matter how well it is played. */
console.log('\nCapital required vs available:');
{
  const rows = [];
  for (const key of CAMPAIGN_KEYS) {
    const city = api.CITIES[key];
    // (a) cost of a winning build-out, with money removed as a constraint
    if (api.reseed) api.reseed(0x2f6e2b1);
    api.S = api.newState(key);
    const Sw = api.S;
    Sw.dev.noBankrupt = true;
    // Track capital spent directly: revenue keeps flowing into S.budget each
    // year, so the budget delta alone would not isolate what the build-out cost.
    let spent = 0;
    const BIG = 1e12;
    Sw.budget = BIG;
    let spendAtWin = null, lastYear = 1;
    for (let i = 0; i < Math.ceil((city.year_target + 4) * api.YEAR_SECONDS * 30); i++) {
      api.update(1 / 30);
      if (Sw.year !== lastYear) {
        lastYear = Sw.year;
        const before = Sw.budget;
        greedyPlayer(api, Sw);
        spent += Math.max(0, before - Sw.budget);   // what the player chose to buy
        Sw.budget = BIG;                            // keep money a non-constraint
      }
      if (Sw.renewPct >= city.target) { spendAtWin = spent; break; }
      if (Sw.over) break;
    }
    // (b) money the city actually accumulates doing nothing, by the deadline
    const passive = simulate(api, key, city.year_target);
    const available = passive.S.budget;
    const needed = spendAtWin;
    rows.push({ key, needed, available, year: passive.S.year, ended: passive.over });
  }
  for (const r of rows) {
    const ratio = r.needed == null ? null : r.needed / Math.max(1, r.available);
    const verdict = r.needed == null ? 'target not reached even unfunded'
      : ratio > 1 ? `\x1b[31mUNAFFORDABLE (${ratio.toFixed(1)}x)\x1b[0m`
      : `affordable (${(ratio * 100).toFixed(0)}% of funds)`;
    console.log(`  ${r.key.padEnd(8)} needs $${(r.needed == null ? 0 : r.needed / 1e6).toFixed(0).padStart(5)}M · ` +
      `earns $${(r.available / 1e6).toFixed(0).padStart(5)}M by yr ${api.CITIES[r.key].year_target} · ${verdict}`);
  }
}

/* ---- 5e. the demolish-to-win exploit must be closed ----
   renewPct is a ratio of nameplate capacity, so deleting fossil plants shrinks
   the denominator and the renewable share leaps without a clean megawatt being
   built. Seattle went 91.8% -> 100% for one $6M click. Check that clearing the
   fossil fleet on turn one no longer wins the game outright. */
console.log('\nDemolish-to-win exploit:');
for (const key of CAMPAIGN_KEYS) {
  let wonInstantly = false, detail = '';
  for (const t0 of [0, 0.15, 0.30, 0.45]) {     // solar output changes the outcome
    if (api.reseed) api.reseed(0x2f6e2b1);
    api.S = api.newState(key);
    const S = api.S;
    S.time = t0 * api.YEAR_SECONDS;
    api.update(1 / 30);
    const before = S.renewPct;
    for (const b of S.buildings.filter(b => b.kind === 'plant' && api.PLANTS[b.plant].co2 > 0)) {
      S.budget += 1e9;                          // afford every demolition
      api.tryDemolish(S.tiles[b.row][b.col]);
    }
    api.recalcGeneration(S);
    for (let i = 0; i < 90 && !S.over; i++) api.update(1 / 30);
    if (S.won) { wonInstantly = true; detail = `t=${t0}: ${pct(before)} -> ${pct(S.renewPct)}, won in year ${S.year}`; break; }
  }
  check(`${key}: clearing the fossil fleet does not instantly win`, !wonInstantly, detail);
}

/* ---- 5d. a save must round-trip exactly ----
   S.tiles and S.buildings share object references, so a naive JSON dump would
   duplicate every building and desync the map from the simulation. Confirm the
   descriptor-and-replay approach reproduces the grid it came from. */
console.log('\nSave / restore round-trip:');
for (const key of ['reno', 'nyc', 'seattle']) {
  // play a while so there is real state to lose: growth, policies, new plants
  if (api.reseed) api.reseed(0x2f6e2b1);
  api.S = api.newState(key);
  const A = api.S;
  for (let i = 0; i < api.YEAR_SECONDS * 30 * 4; i++) api.update(1 / 30);
  greedyPlayer(api, A);
  // greedyPlayer can pass demand-cutting policies, and S.demand is only
  // refreshed by update(); refresh it here so A and B are compared at the same
  // policy state rather than one tick apart.
  A.demand = api.currentDemand(A).d;
  api.recalcGeneration(A);

  const blob = JSON.parse(JSON.stringify(api.serializeState(A)));
  const B = api.restoreState(blob);
  api.recalcGeneration(B);

  const same = (f, tol = 1e-6) => Math.abs(f(A) - f(B)) <= tol * Math.max(1, Math.abs(f(A)));
  check(`${key}: building count survives`, A.buildings.length === B.buildings.length,
    `${A.buildings.length} -> ${B.buildings.length}`);
  check(`${key}: generation survives`, same(s => s.gen),
    `${M(A.gen)} -> ${M(B.gen)}`);
  check(`${key}: renewable share survives`, same(s => s.renewPct),
    `${pct(A.renewPct)} -> ${pct(B.renewPct)}`);
  check(`${key}: budget/year/morale survive`,
    A.budget === B.budget && A.year === B.year && A.morale === B.morale,
    `budget ${M(A.budget)}->${M(B.budget)}, yr ${A.year}->${B.year}, morale ${A.morale}->${B.morale}`);
  check(`${key}: policies survive`, A.policies.size === B.policies.size &&
    [...A.policies].every(p => B.policies.has(p)),
    `${[...A.policies].join(',')} -> ${[...B.policies].join(',')}`);
  check(`${key}: the smog field survives`,
    (() => { let d = 0; for (let i = 0; i < A.smog.length; i++)
      d = Math.max(d, Math.abs(A.smog[i] - B.smog[i]));
      /* Two expected sources of loss, both deliberate: the field is stored as
         one byte per tile, and tiles under 0.01 are dropped from the save
         entirely to keep it small. Both are far below the 0.03 at which the
         ground starts to discolour, so neither is visible. */
      return d <= 0.011 && Math.abs(A.smogExposure - B.smogExposure) < 1e-9; })(),
    `exposure ${pct(A.smogExposure)} -> ${pct(B.smogExposure)}`);
  check(`${key}: no tile is occupied without a building`,
    B.tiles.flat().every(t => !t.occupied || B.buildings.some(b =>
      t.col >= b.col && t.col < b.col + b.size && t.row >= b.row && t.row < b.row + b.size)),
    'orphaned occupied tiles would block future placement');
}

/* ---- 6. no NaN/Infinity can reach the HUD under stress ---- */
console.log('\nNumeric stability under stress:');
{
  const cases = [
    ['max price', s => { s.price = 0.35; }],
    ['min price', s => { s.price = 0.05; }],
    ['zero morale', s => { s.morale = 0.01; }],
    ['all policies', (s, a) => { for (const pol of a.POLICIES) { s.policies.add(pol.id); s.demandMult *= 1 + (pol.demand || 0); } }],
  ];
  for (const [label, mutate] of cases) {
    api.S = api.newState('reno');
    mutate(api.S, api);
    let bad = null;
    for (let i = 0; i < 600 && !api.S.over; i++) {
      api.update(1 / 30);
      const S = api.S;
      for (const [k, v] of Object.entries({ budget: S.budget, morale: S.morale, gen: S.gen,
        demand: S.demand, renewPct: S.renewPct, co2: S.co2, batterySoC: S.batterySoC })) {
        if (!Number.isFinite(v)) { bad = `${k}=${v}`; break; }
      }
      if (bad) break;
    }
    check(`${label}: all HUD values stay finite`, !bad, bad || '');
  }
}

/* ------------------------------ summary ------------------------------- */
console.log(`\n${checks - failures}/${checks} checks passed\n`);
process.exit(failures ? 1 : 0);
