/* =========================================================================
   RENO POWER BUILDER — isometric energy-grid city builder
   Simulation + UI (this file) with real-time 3D rendering via Three.js
   (renderer3d.js). Building models are procedural low-poly geometry.
   ========================================================================= */
'use strict';

/* ----------------------------- CONSTANTS ------------------------------- */
const TILE_W = 128, TILE_H = 64;
const GRID = 40;
/* One in-game year is one day/night cycle. At 18s a year the campaign was over
   in four minutes: by the time you had read a plant card and picked a tile the
   year had turned, and the slower levers the game is actually about — moving the
   price, passing policy, retiring a fossil plant and watching morale answer —
   never had room to land. A year is now long enough to make a decision inside,
   and the 2x/4x buttons are there for players who want to skip ahead. */
const YEAR_SECONDS = 55;

/* Economy tuning. revenueBase is calibrated in newState() so that, at the city's
   own baseline price and with the grid fully serving demand, year-1 revenue
   covers year-1 operating costs times REVENUE_MARGIN, plus REVENUE_FLOOR.
   Raising these makes the game more forgiving; lowering them makes the price
   slider matter more and brings the bankruptcy lose-condition into reach.
   Measured with tools/simtest.mjs (Reno, do nothing, baseline price):
   Swept against the share a competent build-out can actually reach by the
   deadline (tools/simtest.mjs reports this):
       1.12 -> reno 52%  nyc 42%  la 30%  sf 57%   (targets unreachable)
       1.50 -> reno 62%  nyc 78%  la 46%  sf 100%
       1.80 -> reno 67%  nyc 80%  la 57%  sf 100%  (targets reachable)
       2.80 -> reno 77%  nyc 79%  la 70%  sf 100%  (diminishing returns)
   At 1.8 the budget stopped being a constraint at all: playing Reno passively,
   changing nothing, banked $583M by year nine while the city browned out every
   single night. If doing nothing pays that well then the rate slider is free
   money and there is no reason ever to touch it. 1.35 is the highest value at
   which every city is still winnable by the greedy-player test and a passive
   run does not accumulate a war chest. */
const REVENUE_MARGIN = 1.45;

/* Below this, a city has stopped believing in you: nobody moves in, no data
   centre signs a lease, and growth -- which is the engine the whole economy
   runs on -- stalls until you fix whatever is making people angry. */
const MORALE_STALL = 35;

// Where morale settles for a city with nothing to complain about.
const MORALE_CONTENT = 76;
const REVENUE_FLOOR  = 2e6;

// Consecutive blackout-free years the renewable target must be held to win.
// Anything less lets a player win on a single frame's worth of a ratio.
const WIN_HOLD_YEARS = 3;
const RENEW_SOURCES = new Set(['solar','wind','geothermal','hydro','rooftop','micro_hydro']);

/* ----------------------------- PLANT TYPES ----------------------------- */
// cap = MWh/yr capacity. fuel/op in $/yr. co2 tons/yr (fossil only).
/* Every clean source used to lose to the solar farm on both axes at once --
   cheapest capital per delivered megawatt-hour AND the cheapest to run -- so
   there was one correct renewable and six decorations. The fix is not to nerf
   solar into uselessness but to give each source a job solar cannot do, and to
   put their capital costs close enough together that the job is the deciding
   factor rather than the price:

     solar       cheapest bulk energy, and none of it after dusk
     wind        slightly cheaper still, and it BLOWS AT NIGHT (windProfile)
     geothermal  firm around the clock -- the only clean baseload you can build
                 without a policy fight
     hydro       cheap and firm, hard-capped by how much water the map has
     battery     no energy of its own; it moves the day's surplus into the night
     nuclear     by far the cheapest at scale, gated behind a policy and 3x3

   The `blurb` is the one-line "what is this for" the build card prints. Costs
   below are per delivered MWh/yr so they can be compared at a glance:
   solar $25.6, wind $21.0, geothermal $21.4, hydro $22.9, nuclear $15.0. */
const PLANTS = {
  solar:    { name:'Solar Farm',     cat:'renewable', build:26e6, cap:1_750_000, op:0.5e6, fuel:0, co2:0, size:2, h:30,  color:'#3a6ea5', solar:true,  blurb:'Cheap daytime bulk. Produces nothing after dusk.', tiles:['desert','grass','industrial','suburban','urban-medium'] },
  /* Rooftop was rated at 350,000 MWh/yr for a single "house upgrade" -- against
     a city where a home uses twelve. One click produced the annual consumption
     of twenty-nine THOUSAND households, which is not a rooftop, it is a
     power station on a bungalow. Each house on the board stands for roughly a
     thousand real ones, so 60,000 MWh/yr -- about five thousand homes' worth of
     panels across that neighbourhood -- is the defensible figure, and the price
     comes down with it to keep the cost per delivered MWh in line with the
     others. It is now the fine-grained option it should always have been:
     cheap, land-free, and you need a lot of them. */
  rooftop:  { name:'Rooftop Solar',  cat:'renewable', build:0.9e6, cap:60_000,    op:0.02e6,fuel:0, co2:0, size:1, h:30,  color:'#4f86c6', solar:true,  upgrade:true, blurb:'Panels across one neighbourhood. No land, no planning fight.' },
  wind:     { name:'Wind Farm',      cat:'renewable', build:22e6, cap:1_050_000, op:0.8e6, fuel:0, co2:0, size:1, h:150, color:'#dfe7f0', wind:true,   blurb:'Freshens after dark. The natural partner to solar.', tiles:['mountain','grass','industrial','desert'] },
  geothermal:{name:'Geothermal',     cat:'renewable', build:30e6, cap:1_400_000, op:1.0e6, fuel:0, co2:0, size:1, h:70,  color:'#7d9c6b', firm:true, blurb:'No fuel, no weather, no fuss. Expensive to sink the wells.', tiles:['industrial','grass','mountain','desert'] },
  battery:  { name:'Battery Storage',cat:'renewable', build:15e6, cap:0,         op:0.3e6, fuel:0, co2:0, size:1, h:48,  color:'#caa64a', store:1_200_000, blurb:'Banks the midday surplus and spends it overnight.', tiles:['industrial','grass','suburban','urban-medium'] },
  hydro:    { name:'Micro-Hydro',    cat:'renewable', build:16e6, cap:700_000,   op:0.35e6,fuel:0, co2:0, size:1, h:40,  color:'#3f8fb0', water:true, firm:true, blurb:'Firm clean power for less than a gas plant — if you have the river.', tiles:['water'] },
  nuclear:  { name:'Nuclear',        cat:'renewable', build:120e6,cap:8_000_000, op:5e6,   fuel:0, co2:0, size:3, h:150, color:'#9fb0c4', locked:true, firm:true, blurb:'One plant can carry a whole city. Needs a policy fight and 3x3 of land.', tiles:['industrial','grass'] },

  gas:      { name:'Natural Gas',    cat:'fossil', build:30e6, cap:6_400_000, op:1e6,  fuel:14e6, co2:2_624_000, size:2, h:100, color:'#8a93a3', firm:true, blurb:'Cheap to build and expensive to run. The default answer to a shortfall.', tiles:['industrial','grass'] },
  peaker:   { name:'Peaker Gas',     cat:'fossil', build:15e6, cap:1_500_000, op:0.5e6,fuel:5e6,  co2:615_000,   size:1, h:90,  color:'#9aa0ab', firm:true, blurb:'A small, quick patch for a nightly shortfall.', tiles:['industrial','grass'] },
  coal:     { name:'Coal',           cat:'fossil', build:20e6, cap:3_500_000, op:1e6,  fuel:7e6,  co2:3_185_000, size:2, h:120, color:'#5c5c63', smoke:true, firm:true, blurb:'The dirtiest megawatt on the board, and it poisons the land downwind.', tiles:['industrial','grass'] },
  oil:      { name:'Oil / Diesel',   cat:'fossil', build:10e6, cap:800_000,   op:0.5e6,fuel:5e6,  co2:680_000,   size:1, h:80,  color:'#6e5a4a', firm:true, blurb:'The cheapest thing you can put up in a hurry. Nothing else to like.', tiles:['industrial','grass'] },
};
// non-plant building sprites
/* Non-plant buildings. Everything except the data center is fabric: it draws no
   power of its own and carries no simulation state, it exists so that a grown
   block looks like a neighbourhood instead of a field of identical houses.
   `res` marks the ones that count as housing for the demand model. */
const SPRITES = {
  home:       { h:42,  color:'#c98a5a', size:1, res:true },
  townhouse:  { h:70,  color:'#b8815c', size:1, res:true },
  apartment:  { h:92,  color:'#b07a52', size:1, res:true },
  shop:       { h:34,  color:'#d6a24a', size:1 },
  civic:      { h:82,  color:'#c58c5c', size:2 },
  office:     { h:170, color:'#7e8b9c', size:2 },
  warehouse:  { h:44,  color:'#dfe3e8', size:2 },
  datacenter: { h:70,  color:'#5566aa', size:3 },   // low, wide hyperscale shed
};
const RES_KINDS = new Set(Object.keys(SPRITES).filter(k => SPRITES[k].res));

/* ----------------------------- TILE COLORS (minimap) ------------------- */
const TILE_COLORS = {
  grass:'#5f9e44', desert:'#cda35a', 'urban-dense':'#7d7d86', 'urban-medium':'#8f8f8f',
  suburban:'#79a86a', water:'#3b78bd', mountain:'#8a7d6c', forest:'#2f6b35',
  industrial:'#9a8c78', road:'#777',
};

/* ----------------------------- POLICIES -------------------------------- */
const POLICIES = [
  { id:'lights',   name:'Lights-Off Campaign',      cost:1e6,  annual:0,     demand:-0.02, morale:2,  tag:'green',  desc:'Public education to cut household waste. Cheap, small impact.' },
  { id:'code',     name:'Building Energy Code',     cost:5e6,  annual:0,     demand:-0.04, morale:1,  tag:'green',  desc:'Efficiency standards lower demand from new construction.' },
  { id:'ev',       name:'EV Incentives',            cost:8e6,  annual:0,     demand:-0.01, morale:3,  tag:'green',  desc:'Managed charging moves load into daylight, easing the night.', loadShift:0.07 },
  { id:'carbon',   name:'Carbon Tax',               cost:0,    annual:10e6,  demand:0,     morale:-3, tag:'yellow', desc:'Generates revenue, but unpopular and politically risky.' },
  { id:'weather',  name:'Weatherization',           cost:15e6, annual:0,     demand:-0.08, morale:8,  tag:'green',  desc:'Insulation for low-income homes. Big demand cut, big morale gain.' },
  { id:'greendc',  name:'Green DC Incentive',       cost:0,    annual:-5e6,  demand:0,     morale:0,  tag:'yellow', desc:'Attracts data centers that must run clean — see the growth outlook.' },
  { id:'response', name:'Demand Response',          cost:3e6,  annual:0,     demand:0,     morale:0,  tag:'green',  desc:'Shave 12% off peak deficit — a buffer against blackouts.', peakShave:0.12 },
  { id:'rate',     name:'Rate Assistance',          cost:0,    annual:-8e6,  demand:0,     morale:5,  tag:'yellow', desc:'Subsidizes bills for low income; softens anger about the RATE only.', moraleBuffer:true },
  { id:'nuclear',  name:'Nuclear Approval',         cost:10e6, annual:0,     demand:0,     morale:-5, tag:'red',    desc:'Overcome NIMBY politics to unlock nuclear plants in the menu.', unlockNuclear:true },
  { id:'coalban',  name:'Coal Phase-Out Law',       cost:0,    annual:5e6,   demand:0,     morale:-2, tag:'yellow', desc:'Bans new coal, and levies a rising charge on the plants you keep.', banCoal:true },
];

/* ------------------- WHAT A PLANT IS ACTUALLY FOR ----------------------
   Knowing that a solar farm costs $26M and is rated at 1.75 TWh/yr tells a new
   player nothing they can act on: the rating is nameplate, the game grades
   delivered energy, and the interesting difference between two plants at the
   same price is WHEN they produce, not how much. Both numbers below are derived
   from the PLANTS table and the day curve, so a card can never disagree with
   the simulation behind it -- which is exactly what happened when the delivered
   share was a constant typed in by hand.

   deliveredMWh is what a plant actually puts on the grid across a year, after
   the solar duty cycle and the city's own sun and wind. Wind's diurnal swing
   averages to 1 by construction, so only windMult enters here. */
function deliveredMWh(p, city){
  if(p.store) return 0;
  let v = p.cap;
  if(p.solar) v *= SOLAR_DUTY * (city ? city.solarMult : 1);
  else if(p.wind) v *= (city ? city.windMult : 1);
  return v;
}
function costPerMWh(p, city){
  const d = deliveredMWh(p, city);
  return d > 0 ? p.build / d : 0;
}
/* The shape of a plant's output over the day -- the thing that decides whether
   it can hold a renewable target overnight, which is where targets are lost. */
function shapeOf(p){
  if(p.store)  return { cls:'store', label:'Storage',        night:'spends what it banked by day' };
  if(p.solar)  return { cls:'sun',   label:'Daytime only',   night:'nothing at all after dusk' };
  if(p.wind)   return { cls:'night', label:'Night-weighted', night:'strongest in the small hours' };
  return         { cls:'firm',  label:'Firm',           night:'the same output at 3am as at noon' };
}

/* ----------------------------- CITIES ---------------------------------- */
const CITIES = {
  reno: {
    key:'reno', name:'Reno, NV', sub:'The Biggest Little City',
    generation:{ natural_gas:19_250_000, solar:7_000_000, geothermal:4_200_000, wind:1_400_000, hydro:1_050_000, coal:1_050_000, other:1_050_000 },
    homes_start:180_000, r_homes:0.060, dc_start:3, r_dc:0.075, mwh_home:12, mwh_dc:250_000,
    baseline:0.12, morale_start:70, budget:50e6,
    target:0.60, year_target:15, solarMult:1.15, windMult:1.0,
    win:"Reno's grid delivered 60% of its electricity from renewables — past Nevada's 50%-by-2030 standard, and the sky above the Biggest Little City is the clearest in decades.",
  },
  nyc: {
    key:'nyc', name:'New York City, NY', sub:'The City That Never Stops Using Power',
    generation:{ natural_gas:45_000_000, nuclear:20_000_000, hydro:8_000_000, solar:2_000_000, wind:2_000_000, oil:5_000_000 },
    homes_start:3_400_000, r_homes:0.020, dc_start:45, r_dc:0.030, mwh_home:6, mwh_dc:200_000,
    baseline:0.21, morale_start:65, budget:90e6,
    target:0.70, year_target:20, solarMult:0.9, windMult:1.0,
    win:"New York delivered 70% of its power from renewables — the CLCPA target, met on the densest grid in America.",
  },
  seattle: {
    key:'seattle', name:'Seattle, WA', sub:'The Emerald City',
    generation:{ hydro:16_000_000, natural_gas:1_500_000, wind:500_000, solar:200_000 },
    homes_start:380_000, r_homes:0.040, dc_start:15, r_dc:0.080, mwh_home:10, mwh_dc:210_000,
    baseline:0.10, morale_start:75, budget:55e6,
    target:0.96, year_target:15, solarMult:0.55, windMult:1.25,
    win:"Seattle stayed 96% clean through the data-center boom. The Emerald City lives up to its name.",
  },
  la: {
    key:'la', name:'Los Angeles, CA', sub:'City of Angels (and Sunshine)',
    generation:{ natural_gas:50_000_000, solar:18_000_000, wind:6_000_000, nuclear:4_000_000, geothermal:2_000_000, hydro:3_000_000 },
    homes_start:1_500_000, r_homes:0.025, dc_start:22, r_dc:0.035, mwh_home:8, mwh_dc:220_000,
    baseline:0.25, morale_start:68, budget:80e6,
    target:0.55, year_target:17, solarMult:1.3, windMult:1.0,
    win:"LA delivered 55% of its electricity from renewables — clearing California's SB100 milestone by turning sunshine into the backbone of the grid.",
  },
  sf: {
    key:'sf', name:'San Francisco, CA', sub:'Fog City',
    generation:{ natural_gas:12_000_000, hydro:8_000_000, solar:4_000_000, wind:3_000_000, geothermal:1_000_000 },
    homes_start:420_000, r_homes:0.015, dc_start:18, r_dc:0.030, mwh_home:7, mwh_dc:180_000,
    baseline:0.27, morale_start:66, budget:65e6,
    target:0.80, year_target:16, solarMult:0.70, windMult:1.40,
    win:"Fog City delivered 80% of its power from renewables, riding the Bay's wind and the Sierra's water.",
  },
  /* Sandbox: flat open ground from edge to edge, unlimited funds, and no way
     to win or lose. It exists to test the simulation and to try a build order
     without committing to a 15-year campaign — every plant is free, so you can
     put down a hundred of anything and watch what the grid does. The terrain is
     deliberately featureless: no water, no mountains, no terrain bonuses, so
     what you see is the model and nothing else. */
  sandbox: {
    key:'sandbox', name:'Sandbox', sub:'Flat ground · unlimited funds · no fail state',
    generation:{ natural_gas:12_000_000, coal:4_000_000, solar:2_000_000, wind:2_000_000 },
    homes_start:250_000, r_homes:0.045, dc_start:4, r_dc:0.060, mwh_home:11, mwh_dc:220_000,
    baseline:0.12, morale_start:100, budget:1e12,
    target:0.95, year_target:9999, solarMult:1.0, windMult:1.0,
    sandbox:true,
    win:"Sandbox: nothing to win here — that is the point.",
  },
};
// Difficulty hint for cards. Stored as a count rather than a "★★☆" string: the
// hollow star (U+2606) falls back to a filled glyph in the default Windows UI
// font, so every city advertised the same three solid stars.
const DIFFICULTY = { reno:{n:2, label:'Balanced'}, nyc:{n:3, label:'Hard (dense)'},
  seattle:{n:1, label:'Stay clean'}, la:{n:2, label:'Solar-rich'},
  sf:{n:3, label:'Tight & pricey'}, sandbox:{n:0, label:'Free play'} };

// Policy tags were bare colour words ("green"/"yellow"/"red") with no legend,
// which meant nothing on their own and nothing at all to a colourblind player.
const TAG_LABEL = { green:'popular', yellow:'mixed', red:'risky' };

const GEN_TO_PLANT = { natural_gas:'gas', solar:'solar', geothermal:'geothermal', wind:'wind',
  hydro:'hydro', coal:'coal', oil:'oil', nuclear:'nuclear' };

/* ----------------------------- STATE ----------------------------------- */
let S = null;
let canvas, mini, mctx;

function newState(cityKey){
  const c = CITIES[cityKey];
  const s = {
    city:c, tiles:[], buildings:[], offmap:{ gen:0, renewGen:0, co2:0, bySrc:{} },
    time:0, year:1, speed:1, paused:false,
    budget:c.budget, morale:c.morale_start, price:c.baseline,
    fuelMult:1.0, demandMult:1.0,
    placeMode:null, tab:'renewable',
    hover:null, log:[],
    // live computed
    gen:0, renewGen:0, cleanGen:0, demand:0, co2:0, served:1, deficitPct:0, renewPct:0,
    blackoutTimer:0, blackoutSet:new Set(), blackout:false,
    yrSold:0, yrHours:0,        // energy actually billed this year (see yearEnd)
    yrGen:0, yrRenew:0,         // energy generated / renewable share, this year
    yrRevenue:0, yrCosts:0, yrPolicy:0,   // money accrued this year, for the ledger
    netRate:0,                  // current annualised net, for the top bar
    yearRenewShare:0,           // last completed year's renewable share
    co2Start:0, renewStart:0,   // the grid as inherited, for the end-of-run card
    mix:{},                     // live generation by source, rebuilt each frame
    targetHeldYears:0,          // consecutive clean years at/above the target
    homeSprites:0, dcSprites:0, dcRate:c.r_dc, homeRate:c.r_homes,
    homesNow:c.homes_start, dcsNow:c.dc_start, blackoutYear:0,
    // banks arrive 60% charged: a battery bought at dusk that could do nothing
    // until the following noon would read as broken rather than as empty
    batterySoC:0.6, batteryStore:0, batteryDispatch:0,
    // renewable fraction of the energy currently in the bank (see recalcGeneration)
    batteryClean:1,
    smog:newSmog(), smogExposure:0, smogPeak:0,
    policies:new Set(), policyAnnual:0, peakShave:0, moraleBuffer:false,
    loadShift:0, coalPenalty:0,
    bankruptYears:0, nuclearUnlocked:false, coalBanned:false,
    won:false, over:false, demandScale:1, revenueBase:0,
    // developer-mode overrides (see DEV PANEL section)
    dev:{ noBankrupt:false, freeBuild:false, freezeMorale:false, dcFreeze:false, homeFreeze:false },
  };
  // Sandbox runs with the cheats already on: everything is free and the budget
  // never binds, which is the whole point of it.
  if(c.sandbox){ s.dev.freeBuild = true; s.dev.noBankrupt = true; }
  // street-grid phase, keyed off the city name so no two cities share a grid
  let h = 0;
  for(let i=0;i<cityKey.length;i++) h = (h*31 + cityKey.charCodeAt(i)) & 0xffff;
  s.streetOx = h % BLOCK_W;
  s.streetOy = (h >> 4) % BLOCK_H;
  buildMap(s);
  placeStartingPlants(s);
  seedStartingHomes(s, 30);   // visual stand-ins for the existing housing stock
  // normalize demand against NIGHTTIME generation (solar=0) so the grid
  // survives the first few nights; daytime solar then provides visible surplus.
  recalcGeneration(s, 0.8); // night reference, solar contributes nothing
  const rawDemand = c.homes_start*c.mwh_home + c.dc_start*c.mwh_dc;
  s.demandScale = (s.gen * 0.82) / rawDemand;
  // economy: revenue base covers starting costs + ~30% margin at baseline price.
  // demandStart pins that calibration to the year-1 customer base so revenue can
  // scale with the city instead of staying frozen (see yearEnd).
  // Snapshot the grid as it was handed over, so the ending can report what the
  // player changed rather than only where they finished. CO2 is a flat annual
  // rate and can be read straight off; the renewable share cannot, because the
  // reading above was deliberately taken at night — see avgRenewShare().
  s.co2Start = s.co2;
  s.renewStart = avgRenewShare(s);
  recalcGeneration(s, 0.8);       // put the night reference back
  const startCost = annualCosts(s);
  s.revenueBase = startCost * REVENUE_MARGIN + REVENUE_FLOOR;
  s.demandStart = rawDemand * s.demandScale;
  return s;
}

/* ----------------------------- CITY MAPS --------------------------------
   Hand-built 40x40 maps, one character per tile. Row 0 is the north edge,
   column 0 the west edge. Edit the strings to reshape a city.
   Legend: . grass   s suburban   m urban-medium   d urban-dense
           i industrial   W water   M mountain   f forest   D desert     */
const MAP_CHARS = { '.':'grass', s:'suburban', m:'urban-medium', d:'urban-dense',
  i:'industrial', W:'water', M:'mountain', f:'forest', D:'desert' };

const CITY_MAPS = {
  // Reno: Sierra Nevada along the west edge, the Truckee River winding east
  // through downtown toward the high desert, Sparks industrial corridor NE.
  reno: [
    'MMMMff..................DDDDDDDDDDDDDDDD',
    'MMMMff..................DDDDDDDDDDDDDDDD',
    'MMMMff..................DDDDDDDDDDDDDDDD',
    'MMMMff..................DDDDDDDDDDDDDDDD',
    'MMMMff..................DDDDDDDDDDDDDDDD',
    'MMMMff..................DDDDDDDDDDDDDDDD',
    'MMMMff....................DDDDDDDDDDDDDD',
    'MMMMff....................DDDDDDDDDDDDDD',
    'MMMMffssssssssss..........DDDDDDDDDDDDDD',
    'MMMMffssssssssss..........DDDDDDDDDDDDDD',
    'MMMMffssssssssss..........DDDDDDDDDDDDDD',
    'MMMMffssssssssss..........DDDDDDDDDDDDDD',
    'MMMMffssssssssss..........DDDDDDDDDDDDDD',
    'MMMMffssssssssss...........iiiiiiiiDDDDD',
    'MMMMffssssssssss...........iiiiiiiiDDDDD',
    'MMMMffssssssssss...........iiiiiiiiDDDDD',
    'MMMMff.......mmmmmmmmmm....iiiiiiii.....',
    'MMMMff.......mmmmmmmmmm....iiiiiiii.....',
    'MMMMff.......mmmmmmmmmm....iiiiiiii.....',
    'MMMMfWWWWW...mmddddddmm............WWWWW',
    'MMMMff...WWWWWWWWWdddmm.......WWWWWW....',
    'MMMMff.......mmmmWWWWWWWWWWWWWW.........',
    'MMMMff.......mmddddddmm.................',
    'MMMMff.......mmddddddmm.................',
    'MMMMff.......mmmmmmmmmm.................',
    'MMMMff.......mmmmmmmmmm.................',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMff..sssssssssssssssssss.............',
    'MMMMMMff................................',
    'MMMMMMff................................',
    'MMMMMMff................................',
    'MMMMMMMMff..............................',
    'MMMMMMMMff..............................',
    'MMMMMMMMff..............................',
  ],
  // NYC: Manhattan as a dense island between the Hudson and East River, with
  // Central Park, the Jersey industrial waterfront, Brooklyn/Queens east, and
  // the harbor opening south.
  nyc: [
    'mmmmmmmWWWWmmmmmmmmmmmmmmmmmmmmmmmmmmmmm',
    'mmmmmmmWWWWmmmmmmmmmmmmmmmmmmmmmmmmmmmmm',
    'mmmmmmmWWWWWWWWWWWWWmmmmmmmmmmmmmmmmmmmm',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWd....dWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWd....dWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWd....dWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWd....dWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWd....dWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWd....dWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWd....dWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWd....dWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWddddddWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWddddddWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWddddddWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWddddddWWWddddmmmmmmmmssssssss',
    'iiiiiiiWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWddddddWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWWddddWWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWWddddWWWWddddmmmmmmmmssssssss',
    'mmmmmmmWWWWWWWWWWWWWddddmmmmmmmmssssssss',
    'mmmmmWWWWWWWWWWWWWWWWWmmmmmmssssssssssss',
    'mmmmmWWWWWWWWWWWWWWWWWmmmmmmssssssssssss',
    'mmmmmWWWWWWWWWWWWWWWWWmmmmmmssssssssssss',
    'mmmmmWWWWWWWWWWWWWWWWWmmmmmmssssssssssss',
    'ssssWWWWWWWWWWWWWWWWWWmmmmmmssssssssssss',
    'ssssWWWWWWWWWWWWWWWWWWmmmmmmssssssssssss',
    'ssssWWWWWWWWWWWWWWWWWWmmmmmmssssssssssss',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWssssssssss',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWssssssssss',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWssssssssss',
  ],
  // Seattle: Puget Sound down the west side, downtown on the waterfront,
  // SODO industrial south of it, Lake Washington as the long north-south
  // lake with Bellevue beyond, Cascades/Rainier in the southeast.
  seattle: [
    'WWWWWWWWWfffffffffffffff.......fffffffff',
    'WWWWWWWWWfffffffffffffff.......fffffffff',
    'WWWWWWWWWfffffffffffffff.......fffffffff',
    'WWWWWWWWWfffffffffffffff.......fffffffff',
    'WWWWWWWWWsssssssss..........WWWWssssffff',
    'WWWWWWWWWsssssssss..........WWWWssssffff',
    'WWWWWWWWWsssssssss..........WWWWssssffff',
    'WWWWWWWWWsssssssss..........WWWWssssffff',
    'WWWWWWWWWsssssssss..........WWWWssssffff',
    'WWWWWWWWWsssssssss..........WWWWssssffff',
    'WWWWWWWWWmmmmmmsssssssss....WWWWmmmmffff',
    'WWWWWWWWWmmmmmmsssssssss....WWWWmmmmffff',
    'WWWWWWWWWmmmmmmsssssssss....WWWWmmmmffff',
    'WWWWWWWWWmmmmmmsssssssss....WWWWmmmmffff',
    'WWWWWWWWWdddddmmmmmmssss....WWWWmmmmffff',
    'WWWWWWWWWdddddmmmmmmssss....WWWWmmmmffff',
    'WWWWWWWWWdddddmmmmmmssss....WWWWmmmmffff',
    'WWWWWWWWWdddddmmmmmmssss....WWWWmmmmffff',
    'WWWWWWWWWdddddmmmmmmssss....WWWWmmmmffff',
    'WWWWWWWWWdddddmmmmmmssss....WWWWmmmmffff',
    'WWWWWWWWWdddddmmmmmmssss....WWWWmmmmffff',
    'WWWWWWWWWiiiiiimmmmsssss....WWWWssssffff',
    'WWWWWWWWWiiiiiimmmmsssss....WWWWssssffff',
    'WWWWWWWWWiiiiiimmmmsssss....WWWWssssffff',
    'WWWWWWWWWiiiiiimmmmsssss....WWWWssssffff',
    'WWWWWWWWWiiiiiimmmmsssss....WWWWssssffff',
    'WWWWWWWWWiiiiiimmmmsssss....WWWWssssffff',
    'WWWWWWWWWiiiiiimmmmsssss....WWWWssssffff',
    'WWWWWWWWWssssssssss.........WWWWssssffff',
    'WWWWWWWWWssssssssss.........WWWWssssffff',
    'WWWWWWWWWssssssssss.........WWWWssssffff',
    'WWWWWWWWWssssssssss.........WWWWssssffff',
    'WWWWWWWWWssssssssss.........WWWWssssffff',
    'WWWWWWWWWssssssssss.........WWWWssssffff',
    'WWWWWWWWWssssssssss.............ssssffff',
    'WWWWWWWWWssssssssss.............ssssffff',
    'WWWWWWffff......MMMMMMMMMMMMMMffffffffff',
    'WWWWWWffff......MMMMMMMMMMMMMMffffffffff',
    'WWWWWWffff......MMMMMMMMMMMMMMffffffffff',
    'WWWWWWffff......MMMMMMMMMMMMMMffffffffff',
  ],
  // LA: San Gabriel mountains across the north with the Mojave behind them,
  // endless suburban sprawl in the basin, downtown towers in the middle,
  // the port/industrial harbor south, Pacific along the southwest.
  la: [
    'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMDDDDDDDDDD',
    'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMDDDDDDDDDD',
    'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMDDDDDDDDDD',
    'MMMMMMMMMMMMMMMMMMMM..........DDDDDDDDDD',
    'MMMMMMMMMMMMMMMMMMMM..........DDDDDDDDDD',
    '..MMMMMMMMMMssssssssssssssssss....DDDDDD',
    '..MMMMMMMMMMssssssssssssssssss....DDDDDD',
    '..MMMMMMMMMMssssssssssssssssss....DDDDDD',
    'WWssssssssssssssssssssssssssss....DDDDDD',
    'WWssssssssssssssssssssssssssss....DDDDDD',
    'WWssssssssssssssssssssssssssss....DDDDDD',
    'WWssssssssssssssssssssssssssss....DDDDDD',
    'WWssssssssssssssssssssssssssss....DDDDDD',
    'WWWsssssssssssssmmmdddddmmmsssssssss....',
    'WWWsssssssssssssmmmdddddmmmsssssssss....',
    'WWWsssssssssssssmmmdddddmmmsssssssss....',
    'WWWsssssssssssssmmmdddddmmmsssssssss....',
    'WWWsssssssssssssmmmdddddmmmsssssssss....',
    'WWWsssssssssssssmmmmmmmmmmmsssssssss....',
    'WWWsssssssssssssmmmmmmmmmmmsssssssss....',
    'WWWsssssssssssssmmmmmmmmmmmsssssssss....',
    'WWWsssssssssssssmmmmmmmmmmmsssssssss....',
    'WWWsssssssssssssmmmmmmmmmmmsssssssss....',
    'WWWWssssssssssssssssssssssssssssss......',
    'WWWWssssssssssssssssssssssssssssss......',
    'WWWWssssssssssssssssssssssssssssss......',
    'WWWWssssssssssssssssssssssssssssss......',
    'WWWWssssssssssssssssssssssssssssss......',
    'WWWWssssssssssiiiiiiiissssssssssss......',
    'WWWWssssssssssiiiiiiiissssssssssss......',
    'WWWWssssssssssiiiiiiiissssssssssss......',
    'WWWWssssssssssiiiiiiiissssssssssss......',
    'WWWWWWssssssssWWWWssssssssssssss........',
    'WWWWWWssssssssWWWWssssssssssssss........',
    'WWWWWWssssssssWWWWssssssssssssss........',
    'WWWWWWssssssssWWWWssssssssssssss........',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWssssssss....',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWssssssss....',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWssssssss....',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWssssssss....',
  ],
  // SF: the peninsula with ocean west and the Bay east, the Golden Gate
  // strait separating it from the Marin headlands, downtown at the NE tip,
  // Golden Gate Park, South SF industrial, and the East Bay hills beyond.
  sf: [
    'WWWWWWMMMMMMffffffWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWMMMMMMffffffWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWMMMMMMffffffWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWMMMMMMffffffWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWMMMMMMffffffWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWmmmmmmMMM',
    'WWWWWWsssssmmmmddddddWWWWWWWWWWmmmmmmMMM',
    'WWWWWWsssssmmmmddddddWWWWWWWWWWmmmmmmMMM',
    'WWWWWWsssssmmmmddddddWWWWWWWWWWmmmmmmMMM',
    'WWWWWWsssssmmmmddddddWWWWWWWWWWmmmmmmMMM',
    'WWWWWWsssssmmmmddddddWWWWWWWWWWmmmmmmMMM',
    'WWWWWWs.......mmmmmmmWWWWWWWWWWmmmmmmMMM',
    'WWWWWWs.......mmmmmmmWWWWWWWWWWmmmmmmMMM',
    'WWWWWWs.......mmmmmmmWWWWWWWWWWmmmmmmMMM',
    'WWWWWWsssssssssmmmmmmWWWWWWWWWWiiimmmMMM',
    'WWWWWWsssssssssmmmmmmWWWWWWWWWWiiimmmMMM',
    'WWWWWWsssssssssmmmmmmWWWWWWWWWWiiimmmMMM',
    'WWWWWWsssssssssmmmmmmWWWWWWWWWWiiimmmMMM',
    'WWWWWWsssssssssmmmmmmWWWWWWWWWWiiimmmMMM',
    'WWWWWWsssssssssmmmmmmWWWWWWWWWWiiimmmMMM',
    'WWWWWWsssssssssmmiiiiWWWWWWWWWWiiisssMMM',
    'WWWWWWsssssssssmmiiiiWWWWWWWWWWiiisssMMM',
    'WWWWWWsssssssssmmiiiiWWWWWWWWWWiiisssMMM',
    'WWWWWWsssssssssmmiiiiWWWWWWWWWWiiisssMMM',
    'WWWWWWsssssssssmmiiiiWWWWWWWWWWiiisssMMM',
    'WWWWWWsssssssssmmiiiiWWWWWWWWWWiiisssMMM',
    'WWWWWWsssssssssssmmmm..WWWWWWssssssssMMM',
    'WWWWWWsssssssssssmmmm..WWWWWWssssssssMMM',
    'WWWWWWsssssssssssmmmm..WWWWWWssssssssMMM',
    'WWWWWWsssssssssssmmmm..WWWWWWssssssssMMM',
    'WWWWWWsssssssssssmmmm..WWWWWWssssssssMMM',
    'WWWWWWsssssssssssmmmm..WWWWWWssssssssMMM',
    'WWWWWWssssssssssssmmm...WWWssssssssssMMM',
    'WWWWWWssssssssssssmmm...WWWssssssssssMMM',
    'WWWWWWssssssssssssmmm...WWWssssssssssMMM',
    'WWWWWWssssssssssssmmm...WWWssssssssssMMM',
    'WWWWWWssssssssssssmmm...WWWssssssssssMMM',
    'WWWWWWssssssssssssmmm...WWWssssssssssMMM',
  ],
  // Sandbox: nothing but open ground, in every direction.
  sandbox: [
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
    '........................................',
  ],
};

function buildMap(s){
  const map = CITY_MAPS[s.city.key];
  for(let r=0;r<GRID;r++){
    s.tiles[r]=[];
    const line = map[r] || '';
    for(let col=0;col<GRID;col++){
      const ch = line[col];
      const type = MAP_CHARS[ch] || 'grass';
      if(!(ch in MAP_CHARS)) console.warn(`map ${s.city.key}: bad tile '${ch}' at row ${r} col ${col}`);
      s.tiles[r][col] = { col, row:r, type, building:null, occupied:false,
        // the renderer paves street tiles that fall on developable ground, so
        // the gaps in the block structure read as roads rather than lawn
        street: isStreet(s, col, r),
        nb: Math.floor(col/8)*100 + Math.floor(r/8) };
    }
  }
  // distance to the nearest water tile (BFS) — drives waterfront desirability
  const q=[];
  for(const t of s.tiles.flat()){ t.waterDist = t.type==='water' ? 0 : Infinity; if(t.waterDist===0) q.push(t); }
  for(let i=0;i<q.length;i++){
    const t=q[i];
    for(const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const n = s.tiles[t.row+dr] && s.tiles[t.row+dr][t.col+dc];
      if(n && n.waterDist>t.waterDist+1){ n.waterDist=t.waterDist+1; q.push(n); }
    }
  }
}

// Only the water/land distinction matters: water plants need water, everything
// else can go on any non-water tile (no grass/stone/etc. restriction).
function buildable(tile, p){
  if(tile.occupied || tile.building) return false;
  if(p.water) return tile.type==='water';   // water plants (hydro) need water
  if(tile.type==='water') return false;
  /* Not on the road. The growth model has always respected this -- offStreet()
     keeps every building the city puts up off the lattice -- but the PLAYER's
     placement never checked it, so you could drop a wind farm in the middle of
     a carriageway. The hover panel even said you couldn't ("Nothing is ever
     built on one"), which made it a rule the game stated, enforced against
     itself, and then let you break. */
  return !tile.street;
}
function footprintFree(s, col, row, size, p){
  for(let dr=0;dr<size;dr++)for(let dc=0;dc<size;dc++){
    const t = s.tiles[row+dr] && s.tiles[row+dr][col+dc];
    if(!t) return false;
    if(dr===0&&dc===0){ if(!buildable(t,p)) return false; }
    else if(t.occupied||t.building||t.type==='water') return false;
    else if(t.street && !p.water) return false;   // no part of it on the road
  }
  return true;
}
function findSpot(s, p, kind){
  // random scan
  for(let tries=0;tries<400;tries++){
    const col = Math.floor(Math.random()*(GRID-p.size));
    const row = Math.floor(Math.random()*(GRID-p.size));
    if(!footprintFree(s,col,row,p.size,p)) continue;
    if(kind && !bigFitsHere(s,col,row,p.size,kind)) continue;
    return {col,row};
  }
  return null;
}

// Prefer empty buildable tiles ADJACENT to existing development so the city
// grows as a connected, dense core instead of scattering. Favors the most-
// surrounded openings (fills gaps first). Falls back to a random seed.
/* ----------------------------- ZONING ---------------------------------
   Houses, data centers, and power plants each grow in clusters of their own
   kind. Residential ('res') is kept a few tiles away from industrial ('ind' =
   data centers + power plants), and vice-versa, so neighborhoods don't mix. */
function bgroupOf(kind, plantKey){
  // shops, townhouses, offices and civic buildings are all part of the
  // residential fabric for zoning purposes — they belong on the same streets
  if(kind==='home'||kind==='apartment'||kind==='townhouse'
     ||kind==='shop'||kind==='office'||kind==='civic') return 'house';
  if(kind==='warehouse') return 'dc';       // sheds belong with the industry
  if(kind==='datacenter') return 'dc';
  if(plantKey==='solar') return 'solar';   // utility solar farms — own zone
  if(plantKey==='wind')  return 'wind';     // wind farms — own zone
  return plantKey ? 'plant' : null;
}
// zones are kept apart from one another: residential, industrial (data
// centers + fossil/other plants), and solar & wind (each isolated in open land).
function zoneOf(group){
  if(group==='house') return 'res';
  if(group==='solar') return 'sol';
  if(group==='wind')  return 'wnd';
  return group ? 'ind' : null;
}

// true if no opposite-zone building sits within `radius` tiles of the footprint
function zoneClear(s, col, row, size, myZone, radius){
  for(let r=row-radius; r<row+size+radius; r++){
    const rowArr = s.tiles[r]; if(!rowArr) continue;
    for(let c=col-radius; c<col+size+radius; c++){
      const t = rowArr[c];
      if(t && t.bgroup){ const z = zoneOf(t.bgroup); if(z && z!==myZone) return false; }
    }
  }
  return true;
}
// number of same-group building tiles within `radius` (the cluster pull)
function clusterScore(s, col, row, size, group, radius){
  let n=0;
  for(let r=row-radius; r<row+size+radius; r++){
    const rowArr = s.tiles[r]; if(!rowArr) continue;
    for(let c=col-radius; c<col+size+radius; c++){
      const t = rowArr[c]; if(t && t.bgroup===group) n++;
    }
  }
  return n;
}
// Site desirability beyond zoning: families pay extra for water views and
// avoid harsh terrain; data centers want cheap inland land near the grid;
// solar farms favor sunny desert, wind farms favor ridgelines.
function siteScore(s, col, row, size, group){
  const t = s.tiles[row][col];
  const wd = t.waterDist;
  let sc = 0;
  // Nobody chooses to move in under a plume. Heavy enough and the tile is not
  // a candidate at all, which is what makes a badly sited coal plant show up as
  // a hole in the map where the town refused to grow.
  if(group==='house' || group==='dc'){
    const sm = smogAt(s, col, row);
    if(sm > 0.55) return -1e6;
    sc -= sm * 14;
  }
  if(group==='house'){
    if(wd<=1) sc += 6; else if(wd<=2) sc += 4; else if(wd<=4) sc += 2;  // sea/river views
    if(t.type==='forest') sc += 1;
    if(t.type==='desert') sc -= 2;
    if(t.type==='mountain') sc -= 3;
    // compact growth: the further from the built-up area, the less attractive.
    // Without this the city seeds detached colonies wherever terrain happens to
    // score well, which is not how a town spreads.
    const hc = housingCentre(s);
    sc -= Math.hypot(col-hc.col, row-hc.row) * 0.55;
  } else if(group==='dc'){
    sc -= Math.max(0, 3-wd);             // waterfront is wasted on a windowless box
    if(t.type==='industrial') sc += 4;   // cheap pre-zoned land
    if(t.type==='mountain') sc -= 3;
    sc += Math.min(3, clusterScore(s,col,row,size,'plant',3));  // hug the grid
  } else if(group==='solar'){
    if(t.type==='desert') sc += 4; else if(t.type==='grass') sc += 1;
  } else if(group==='wind'){
    if(t.type==='mountain') sc += 4;
  } else if(group==='plant'){
    if(t.type==='industrial') sc += 2;
  }
  return sc;
}
/* =========================== POLLUTION ================================
   The smoke plumes were decoration. You could park four coal plants directly
   upwind of the densest housing on the board and the only consequence was a
   number in the CO2 readout -- which is a strange thing for a game about the
   sky above a city to be silent on, and it removed the one reason to care
   WHERE a fossil plant goes rather than just how many megawatts it is.

   A smog field on the tile grid fixes that. Each fossil plant lays a plume
   downwind along the same vector the renderer leans its smoke along, weighted
   by how dirty it is, spreading and thinning with distance. The field decays
   year on year, so a plant that is demolished leaves land that recovers over
   about three years rather than a permanent scar.

   Three consequences, which are the three things a real neighbourhood downwind
   of a stack actually suffers: the ground dries out and dies (the renderer
   tints it, see setSmog), the people who live in it are angry (morale), and
   nobody new moves in (growth). */

/* Taken from renderer3d.js, which loads first and owns it: the plume has to lie
   along the vector the visible smoke leans down, or the game contradicts its
   own picture. Magnitude is the renderer's business -- only the direction
   matters here. The fallback is for the headless test harness, which has no
   renderer to ask. */
const WIND_VEC = window.WIND_VEC || { x:-38, z:15 };
const WIND_UNIT = (() => {
  const l = Math.hypot(WIND_VEC.x, WIND_VEC.z);
  return { x: WIND_VEC.x/l, z: WIND_VEC.z/l };
})();

const PLUME_LEN = 8;        // tiles downwind before a plume has thinned to nothing
const SMOG_DECAY = 0.70;    // survives year to year; ~3 years to clear once the source goes
/* How much of a year's emission sticks. This was 0.35, and the arithmetic on
   that is unforgiving: with 30% decaying away each year the field only reaches
   30% of its eventual level in the first year and 66% by the third, so the
   ground took four or five minutes of play to visibly turn -- long enough that
   nobody connects the dead grass to the plant that killed it. At 0.70 a coal
   stack browns the ground under its plume inside one year and sterilises it
   inside two, which is the timescale the rest of the game runs on.

   It also separates the fossil plants properly, which the old value did not.
   Around a gas turbine the field settles just under the 0.55 no-build
   threshold: the grass goes yellow and stays yellow. Around coal it saturates.
   Gas spoils the land; coal kills it. */
const SMOG_GAIN  = 0.70;

/* Local air quality is soot, not carbon. A gas turbine and a coal station are
   within a factor of two of each other on CO2 per year and nowhere near it on
   what actually lands on the neighbourhood downwind -- particulates, sulphur,
   the visible plume. Scoring the plume on CO2 would have made the cleanest
   fossil plant in the game poison the map almost as fast as the dirtiest, which
   is both wrong and removes the reason to prefer gas to coal when you have to
   burn something. Coal is the unit. */
const SOOT = { coal:1.0, oil:0.75, peaker:0.30, gas:0.28 };

function newSmog(){ return new Float32Array(GRID*GRID); }

/* One year of emission and decay. Called from yearEnd(), before growth is
   scored, so a block that went bad this year is already unattractive. */
function updateSmog(s){
  const N = GRID, field = s.smog;
  const emit = new Float32Array(N*N);
  for(const b of s.buildings){
    if(b.kind!=='plant') continue;
    const p = PLANTS[b.plant];
    if(!p.co2) continue;
    const strength = (SOOT[b.plant] || 0.3) * (b.capRatio||1);
    const sz = b.size||1;
    const ox = b.col + (sz-1)/2, oz = b.row + (sz-1)/2;
    for(let d=1; d<=PLUME_LEN; d++){
      // thins with distance, and spreads across the wind as it goes -- which is
      // why a plant three tiles upwind of you is much worse than one eight
      const fall = strength * (1 - d/(PLUME_LEN+1));
      const spread = Math.max(1, Math.round(d*0.45));
      const cx = ox + WIND_UNIT.x*d, cz = oz + WIND_UNIT.z*d;
      for(let k=-spread; k<=spread; k++){
        const w = fall * (1 - Math.abs(k)/(spread+1));
        // step across the wind, not across the grid
        const px = Math.round(cx - WIND_UNIT.z*k), pz = Math.round(cz + WIND_UNIT.x*k);
        if(px<0||pz<0||px>=N||pz>=N) continue;
        emit[pz*N+px] += w;
      }
    }
  }
  let exposure = 0, homes = 0;
  for(let i=0;i<field.length;i++){
    field[i] = clamp(field[i]*SMOG_DECAY + emit[i]*SMOG_GAIN, 0, 1);
  }
  /* Exposure is what the PEOPLE breathe, not the board average: an industrial
     corner choking on its own smoke costs nothing if nobody lives there, and
     that asymmetry is the whole reason siting matters. */
  for(const b of s.buildings){
    if(!RES_KINDS.has(b.kind)) continue;
    homes++; exposure += field[b.row*N+b.col];
  }
  s.smogExposure = homes>0 ? exposure/homes : 0;
  s.smogPeak = 0;
  for(let i=0;i<field.length;i++) if(field[i]>s.smogPeak) s.smogPeak = field[i];
}

function smogAt(s, col, row){
  if(!s.smog) return 0;
  if(col<0||row<0||col>=GRID||row>=GRID) return 0;
  return s.smog[row*GRID+col];
}

/* ----------------------------- STREET GRID ------------------------------
   Cities are not solid masses of building. They are blocks separated by
   streets, and that structure is most of what makes a settlement read as a
   settlement rather than a heap — without it, compact growth just produces a
   dense amorphous blob with a ragged edge.

   Nothing is ever built on a street tile, so the gaps ARE the road network:
   no extra geometry, no pathfinding, just a rule about where building is
   allowed. The period is 5x5, which leaves 4x4 blocks. It was 5x4 — blocks a
   tile shallower than they were wide — and a 2x2 plant, which is most of them,
   could never sit squarely in one: it always had to hug an edge, so plants read
   as things wedged into a gap rather than as sites. Square blocks also stop the
   grid reading as corduroy at a distance. The largest footprint in the game is
   3x3, so everything still fits inside a block. The offset is derived from the
   city name so the grids do not line up across cities. */
const BLOCK_W = 5, BLOCK_H = 5;
function isStreet(s, col, row){
  return ((col + s.streetOx) % BLOCK_W) === 0 || ((row + s.streetOy) % BLOCK_H) === 0;
}
function offStreet(s, col, row, size){
  for(let dr=0; dr<size; dr++) for(let dc=0; dc<size; dc++)
    if(isStreet(s, col+dc, row+dr)) return false;
  return true;
}

/* ----------------------------- URBAN FORM -------------------------------
   Cities do not grow by dropping a house on whichever free tile scores best
   in isolation — which is what the plain cluster score did, giving a spongy
   blob with holes in it. Three extra signals shape the growth instead:

     centre   a running centroid of existing housing, so development stays
              compact and pushes outward from the built-up area rather than
              starting new colonies across the valley
     align    a bonus for continuing an existing row, which produces street
              frontage and block edges instead of amorphous clumps
     density  what gets built is decided by where it is — apartments in the
              dense middle, detached houses out at the fringe — instead of a
              flat 30% coin flip everywhere                                */
function housingCentre(s){
  if(s._hcAt === s.buildings.length && s._hc) return s._hc;
  let n=0, cx=0, cy=0;
  for(const b of s.buildings){
    if(!RES_KINDS.has(b.kind)) continue;
    cx+=b.col; cy+=b.row; n++;
  }
  s._hc = n ? {col:cx/n, row:cy/n, n} : {col:GRID/2, row:GRID/2, n:0};
  s._hcAt = s.buildings.length;
  return s._hc;
}
// reward continuing a straight run of the same kind — this is what turns
// clusters into blocks with readable street edges
function alignScore(s, col, row, group){
  let a=0;
  for(const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const t1=s.tiles[row+dr] && s.tiles[row+dr][col+dc];
    if(!(t1 && t1.bgroup===group)) continue;
    a += 1.3;
    const t2=s.tiles[row+dr*2] && s.tiles[row+dr*2][col+dc*2];
    if(t2 && t2.bgroup===group) a += 0.9;      // three in a line reads as a street
  }
  return a;
}
/* What gets built on a given plot.

   A real street is not one building type repeated — it is houses with a corner
   shop, a school every few blocks, flats where the land is worth more, towers
   where it is worth most. `intensity` is a single 0..1 measure of how urban a
   plot is (how central, how built-up, what the terrain was zoned for) and the
   ladder below reads off it, so the mix shifts continuously from towers in the
   middle to detached houses at the edge instead of switching abruptly.

   Corner plots — those touching two streets — get the shops, which is where
   corner shops actually are. */
function houseKindFor(s, col, row){
  const t = s.tiles[row][col];
  const hc = housingCentre(s);
  const d = Math.hypot(col-hc.col, row-hc.row);
  // clusterScore over a 5x5 window tops out around 24, so it has to be
  // normalised — weighted raw it saturated and produced a city that was 95%
  // apartments everywhere, fringe included.
  const near = clusterScore(s, col, row, 1, 'house', 2) / 24;   // 0..1
  let intensity = clamp(0.34 - d*0.048 + near*0.62, 0, 1);
  if(t.type==='urban-dense')  intensity = Math.max(intensity, 0.86);
  else if(t.type==='urban-medium') intensity *= 1.20;
  else if(t.type==='suburban') intensity *= 0.42;               // suburbs stay low-rise
  else if(t.type==='grass' || t.type==='desert') intensity *= 0.58;

  /* Checking the rule only when the tower goes up is half a rule: the tower
     lands on a clear block and then the town grows bungalows around it, which
     looks exactly as wrong. A plot backing onto something big is inner-city
     land, so what gets built there is inner-city housing. */
  if(nextToBig(s, col, row)) intensity = Math.max(intensity, 0.72);

  const r = Math.random();
  // a corner plot on a busy street is where the shop goes
  const corner = (isStreet(s,col-1,row) || isStreet(s,col+1,row))
              && (isStreet(s,col,row-1) || isStreet(s,col,row+1));
  if(corner && intensity > 0.18 && r < 0.42) return 'shop';
  if(intensity > 0.62 && r < 0.30) return 'apartment';
  if(intensity > 0.34 && r < 0.34) return 'townhouse';
  if(intensity > 0.50 && r < 0.52) return 'apartment';
  // never a detached house against a tower, whatever the dice said
  return nextToBig(s, col, row) ? 'townhouse' : 'home';
}

/* Buildings that occupy a whole 2x2 plot: an office tower downtown, a school
   out in the neighbourhoods. Placed occasionally rather than every year, so
   they stay landmarks rather than becoming the fabric themselves. */
function bigKindFor(s){
  const built = s.buildings;
  const offices = built.filter(b=>b.kind==='office').length;
  const civics  = built.filter(b=>b.kind==='civic').length;
  const homes   = built.filter(b=>RES_KINDS.has(b.kind)).length;
  // roughly one school per 22 dwellings, one tower per 30, downtown-weighted
  if(civics * 22 < homes && Math.random() < 0.5) return 'civic';
  if(offices * 30 < homes) return 'office';
  return null;
}
/* Once the fringe runs out of room a real city builds UP, not further out.

   It used to turn a detached house straight into an apartment block, which is
   the same mistake as dropping a tower on a street of bungalows -- just spread
   over two years. Blocks go up a rung at a time now: house, townhouse, flats.
   The densest, most central plots move first and move furthest, so the core
   climbs the ladder while the fringe is still on the bottom rung, and by the
   time the core is dense enough for a tower bigFitsHere() will allow one.

   A house that has had rooftop solar fitted is left alone: the player paid for
   those panels and knocking the house down to replace them is not an upgrade. */
const DENSIFY_NEXT = { home:'townhouse', townhouse:'apartment' };
function densifyCore(s, n){
  const hc = housingCentre(s);
  const cands = [];
  for(const b of s.buildings){
    const next = DENSIFY_NEXT[b.kind];
    if(!next || b.rooftop) continue;                       // keep upgraded roofs
    const d = Math.hypot(b.col-hc.col, b.row-hc.row);
    const near = clusterScore(s, b.col, b.row, 1, 'house', 2);
    if(near < 5) continue;                                 // only real blocks densify
    // a townhouse in the middle of town is a better candidate for flats than a
    // bungalow on the edge is for a townhouse, so the core climbs first
    const rung = b.kind === 'townhouse' ? 4 : 0;
    cands.push({b, next, score: near + rung - d*0.7});
  }
  if(!cands.length) return 0;
  cands.sort((x,y)=>y.score-x.score);
  let done=0;
  for(const c of cands.slice(0, n)){
    c.b.kind = c.next;
    if(window.R3D) R3D.refreshBuilding(s, c.b);
    done++;
  }
  return done;
}

// Find a buildable footprint that (a) keeps clear of the opposite zone,
// (b) prefers to sit beside same-kind buildings, and (c) weighs site
// desirability (water views, terrain, grid access). Relaxes the keep-out
// radius if space gets tight, so growth never hard-stalls.
/* Nothing detached may sit shoulder to shoulder with something enormous.

   Growth used to score every 2x2 plot the same way, so an office tower or a
   warehouse would land in the middle of a street of bungalows -- which is the
   single most unconvincing thing a generated town can do, and it happened
   constantly because the densest, most central blocks score best for BOTH. A
   real block densifies first: the houses become townhouses, the townhouses
   become flats, and only then does a tower turn up. This is that rule, checked
   at placement: a big building needs a ring with no detached houses in it.
   densifyCore() supplies the missing step. */
const BIG_KINDS = new Set(['office', 'warehouse', 'datacenter']);

/* Which building COVERS this tile. placeBuildingObj only hangs the record off
   the origin tile of a footprint and marks the rest merely occupied, so reading
   tile.building answers "does a building start here", not "is there a building
   here" -- and for a 3x3 data center those differ on eight tiles out of nine.
   Every adjacency rule below needs the second question, so it walks back to
   find the origin, the way buildingAt() does for the mouse. */
const MAX_FOOTPRINT = 3;
function buildingCovering(s, col, row){
  for(let dr=0; dr<MAX_FOOTPRINT; dr++) for(let dc=0; dc<MAX_FOOTPRINT; dc++){
    const t = s.tiles[row-dr] && s.tiles[row-dr][col-dc];
    const b = t && t.building;
    if(b && col < b.col+b.size && row < b.row+b.size) return b;
  }
  return null;
}
function nextToBig(s, col, row){
  for(let r=row-1; r<=row+1; r++){
    if(!s.tiles[r]) continue;
    for(let c=col-1; c<=col+1; c++){
      if(!s.tiles[r][c]) continue;
      const b = buildingCovering(s, c, r);
      if(b && BIG_KINDS.has(b.kind)) return true;
    }
  }
  return false;
}
function bigFitsHere(s, col, row, size, kind){
  if(!BIG_KINDS.has(kind)) return true;
  for(let r=row-1; r<row+size+1; r++){
    if(!s.tiles[r]) continue;
    for(let c=col-1; c<col+size+1; c++){
      if(!s.tiles[r][c]) continue;
      const b = buildingCovering(s, c, r);
      if(b && b.kind === 'home') return false;
    }
  }
  return true;
}

function findZonedSpot(s, p, group, kind){
  const myZone = zoneOf(group);
  for(const avoidR of [4,2,1,0]){
    const cands = [];
    for(let row=0; row<GRID-p.size+1; row++){
      for(let col=0; col<GRID-p.size+1; col++){
        if(!footprintFree(s,col,row,p.size,p)) continue;
        if(!p.water && !offStreet(s,col,row,p.size)) continue;   // keep the roads clear
        if(avoidR>0 && !zoneClear(s,col,row,p.size,myZone,avoidR)) continue;
        if(kind && !bigFitsHere(s,col,row,p.size,kind)) continue;
        // Street frontage is a residential idea: houses line up along a road,
        // power plants are sited by resource and grid access. Applying it to
        // plants as well just shuffled where generation landed for no gain.
        const score = clusterScore(s,col,row,p.size,group,2)*2
                    + (group==='house' ? alignScore(s,col,row,group) : 0)
                    + siteScore(s,col,row,p.size,group);
        cands.push({col,row,score});
      }
    }
    if(!cands.length) continue;          // keep-out too strict here -> relax it
    cands.sort((a,b)=>b.score-a.score);
    const top = cands.filter(c=>c.score>=cands[0].score-1);  // near-best sites
    return top[Math.floor(Math.random()*top.length)];
  }
  /* Last resort: anywhere buildable. The keep-out rule for big buildings is NOT
     relaxed here -- it was, and that is where every remaining tower-next-to-a-
     bungalow came from. A landmark the town cannot site properly is simply not
     built this year; there will be another chance next year, by which time the
     block will have densified. */
  return findSpot(s, p, kind);
}

function placeBuildingObj(s, col, row, kind, plantKey, capOverride){
  const def = plantKey ? PLANTS[plantKey] : SPRITES[kind];
  const size = def.size||1;
  const b = { col, row, kind, plant:plantKey||null, size,
    cap: capOverride!=null ? capOverride : (def.cap||0),
    frontCol: col+size-1, frontRow: row+size-1, age:0, scale:0,
    co2base: plantKey?PLANTS[plantKey].co2:0,
    capRatio: (plantKey&&PLANTS[plantKey].cap)? (capOverride!=null?capOverride/PLANTS[plantKey].cap:1):1 };
  const grp = bgroupOf(kind, plantKey);   // 'house' | 'dc' | 'plant' — drives zoning
  for(let dr=0;dr<size;dr++)for(let dc=0;dc<size;dc++){
    const t=s.tiles[row+dr][col+dc]; t.occupied=true; t.bgroup=grp;
    if(dr===0&&dc===0) t.building=b; else t.occupied=true;
  }
  s.buildings.push(b);
  R3D.addBuilding(s, b);   // no-op until the 3D world is built for this state
  return b;
}

function placeStartingPlants(s){
  const gen = s.city.generation;
  for(const src in gen){
    const total = gen[src];
    const plantKey = GEN_TO_PLANT[src];
    if(!plantKey){ // 'other' or unmapped -> off-map fixed
      s.offmap.gen += total;
      if(RENEW_SOURCES.has(src)) s.offmap.renewGen += total;
      s.offmap.bySrc[src] = (s.offmap.bySrc[src]||0) + total;
      continue;
    }
    const p = PLANTS[plantKey];
    /* Split the city's output for this source into whole plants of AT MOST
       their own nameplate rating.

       It used to divide the whole figure across at most three objects with no
       ceiling on each, so Seattle's hydro became three dams running at 762% of
       their rating, LA's solar three farms at 343%, and NYC's gas fleet 234%.
       Every figure derived from those was wrong by the same factor -- the Rated
       line in the inspector, running costs, CO2 per plant -- and the flat 20%
       decommissioning fee let you scrap a 762% dam for the price of a normal
       one. Whatever will not fit on the board is imported instead, which is
       exactly what a city with more hydro than land actually does. */
    const MAX_ON_MAP = 8;
    const want = Math.max(1, Math.min(MAX_ON_MAP, Math.round(total/p.cap)));
    const per = Math.min(p.cap, total/want);
    let onMap = 0;
    for(let i=0;i<want;i++){
      const spot = findZonedSpot(s, p, bgroupOf('plant', plantKey));
      if(!spot) break;                       // no room left: the rest is imported
      const b = placeBuildingObj(s, spot.col, spot.row, 'plant', plantKey, per);
      b.scale = 1; onMap++;
    }
    const rest = total - onMap*per;
    if(rest > 1){
      s.offmap.gen += rest;
      if(RENEW_SOURCES.has(plantKey)) s.offmap.renewGen += rest;
      s.offmap.co2 += p.co2 * (rest/p.cap);
      s.offmap.bySrc[plantKey] = (s.offmap.bySrc[plantKey]||0) + rest;
    }
  }
}

function seedStartingHomes(s, n){
  for(let i=0;i<n;i++){
    const spot = findZonedSpot(s, {size:1}, 'house');
    if(!spot) break;
    const b = placeBuildingObj(s, spot.col, spot.row, houseKindFor(s, spot.col, spot.row), null);
    b.scale = 1;   // already built — no pop-in
  }
}

/* ----------------------------- PICKING --------------------------------- */
// 3D raycast against the ground plane (renderer3d.js) -> tile object
function screenToTile(mx, my){
  const p = R3D.pickTile(mx, my);
  return p ? S.tiles[p.row][p.col] : null;
}

/* ----------------------------- SIMULATION ------------------------------ */
/* THE DAY CURVE - one definition, shared with the renderer.

   The sky in renderer3d.js and the solar output here have to be the same
   function or the game contradicts itself: panels producing at full tilt under
   a black sky is exactly the kind of thing that makes a simulation feel fake.
   It used to be written out twice, in two files, with the constants inline in
   both. It is written once here and published on `window` for the renderer,
   which is the only cross-file coupling in the project and is worth it.

   Day used to run t in [0.05, 0.55] - an even split, which meant half of every
   playthrough was spent in the dark watching nothing happen. Daylight now runs
   from 0.04 to 0.72, so roughly two thirds of the cycle is day. Dawn and dusk
   still take a tenth of the cycle each to ramp, which is what gives the long
   golden light at either end.

   Anything reading the AVERAGE of this curve (SOLAR_DUTY, the city cards) has
   to be recomputed when these numbers move - the mean is
   (DAY_END - DAY_START) - (DAWN + DUSK)/2. */
const DAY_START = 0.04, DAY_END = 0.72, DAWN = 0.10, DUSK = 0.10;

/* Where in the day/night cycle a new year begins.

   It began at zero, which is midnight: the first thing a new player saw was a
   black board, a solar readout of nothing, and a renewable figure that
   disagreed with the city card they had just clicked. Offsetting the clock --
   rather than starting the simulation part-way through a year -- keeps every
   year a full year long and simply opens the game in the morning light. */
const DAY_PHASE = 0.20;
function yearPhase(s){ return (((s || S).time / YEAR_SECONDS) + DAY_PHASE) % 1; }
function dayAmount(t){
  if(t <= DAY_START || t >= DAY_END) return 0;
  if(t < DAY_START + DAWN) return (t - DAY_START) / DAWN;
  if(t > DAY_END - DUSK)   return (DAY_END - t) / DUSK;
  return 1;
}
/* Mean of dayAmount over a whole cycle: what a solar plant delivers against its
   nameplate across a full year. Derived, never typed in by hand - it was a
   hand-entered 0.40 sitting two hundred lines away from the curve it described,
   and the city cards quietly lie about every plant the moment the two drift. */
const SOLAR_DUTY = (DAY_END - DAY_START) - (DAWN + DUSK) / 2;
window.DAY = { start:DAY_START, end:DAY_END, dawn:DAWN, dusk:DUSK, amount:dayAmount };

function getSolarMult(t){ return dayAmount(t); }

/* WIND, over the same cycle.

   A flat multiplier made the wind farm a solar farm with a worse price, and the
   whole grid then had one shape: everything on at noon, nothing on at midnight.
   Real wind runs the other way -- it lulls in the afternoon heat and freshens
   after sunset -- and that is exactly the shape this game needs, because the
   night is where a renewable target is actually lost.

   Written as a cosine centred half a cycle away from solar noon, so its mean
   over a full cycle is exactly 1 and city.windMult stays a plain multiplier
   that means what it says. It runs between 0.58 at midday and 1.42 in the small
   hours: enough that a wind-and-solar grid holds overnight where either alone
   cannot, which is the lesson the whole renewable target is built around. */
const WIND_SWING = 0.42;
function windProfile(t){
  const solarNoon = (DAY_START + DAY_END) / 2;
  return 1 + WIND_SWING * Math.cos(2 * Math.PI * (t - solarNoon - 0.5));
}
function recalcGeneration(s, tOverride){
  const t = tOverride!=null ? tOverride : yearPhase(s);
  const solarMult = getSolarMult(t) * s.city.solarMult;
  let gen=0, renew=0, clean=0, co2=0, battery=0;
  /* Per-source breakdown, accumulated in the same pass that sums the total.
     The grid balance panel could always tell you whether supply covered demand
     but never what supply was MADE of, which is the one question the whole game
     is about — and at night it is the difference between a margin you can trust
     and one that is 70% solar and about to vanish. */
  const mix = s.mix; for(const k in mix) delete mix[k];
  const add = (k, v) => { mix[k] = (mix[k]||0) + Math.max(0, v); };
  for(const b of s.buildings){
    if(b.rooftop){            // houses upgraded with rooftop solar panels
      const out = PLANTS.rooftop.cap * solarMult;
      gen += out; renew += out; clean += out;
      add('rooftop', out);    // listed at zero after dusk, not dropped
    }
    if(b.kind!=='plant') continue;
    const p = PLANTS[b.plant];
    if(p.store){ battery += p.store; continue; }
    let out = b.cap;
    if(p.solar) out *= solarMult;
    else if(p.wind) out *= s.city.windMult * windProfile(t);
    gen += out;
    add(b.plant, out);
    if(RENEW_SOURCES.has(b.plant)) renew += out;
    if(p.co2===0) clean += out;
    co2 += p.co2 * b.capRatio;
  }
  // off-map fixed
  gen += s.offmap.gen; renew += s.offmap.renewGen; co2 += s.offmap.co2;
  clean += s.offmap.renewGen;
  for(const k in s.offmap.bySrc) add(k, s.offmap.bySrc[k]);
  // battery dispatches on demand: it covers exactly the shortfall the rest of
  // the grid leaves, for as long as charge remains. Depletion (tracked as real
  // energy in update()) is the only limit — no blackouts above 0% charge.
  const soc = s.batterySoC!=null ? s.batterySoC : 1;
  const batt = (battery>0 && soc>0) ? Math.max(0, s.demand - gen) : 0;
  /* Storage is not a source, it is a pipe: what comes out is as clean as what
     went in. Counting every discharged megawatt-hour as renewable was a free
     pass -- run the grid on gas all day, bank the surplus, and the battery
     laundered it into a renewable night. s.batteryClean tracks the mix of what
     charged the bank (maintained in update()) and the discharge is credited at
     that fraction. */
  const bClean = s.batteryClean != null ? s.batteryClean : 1;
  gen += batt; renew += batt * bClean; clean += batt * bClean;
  if(battery>0) add('battery', batt);   // only once storage has been built
  s.batteryDispatch = batt;
  s.batteryStore = battery;        // total storage capacity (for the SoC meter)
  s.gen=gen; s.renewGen=renew; s.cleanGen=clean; s.co2=co2;
  /* Renewable share is measured as a share of the energy the grid is ACTUALLY
     producing right now, not as a share of nameplate plate capacity.

     The nameplate version was the root of four separate defects: solar counted
     at full output at midnight, so the meter contradicted the darkened sky the
     game is built around; batteries added their storage to both sides of the
     ratio and mathematically inflated it; demolishing a fossil plant shrank the
     denominator so the share leapt without a clean megawatt being built (the
     ten-second win); and efficiency policies, which are supposed to be a real
     lever, could not move it at all. Measuring delivered energy makes storage
     and firm capacity matter, which is the actual lesson. */
  s.renewPct = gen>0 ? renew/gen : 0;
}
/* Renewable share of a full day's generation, sampled across the daylight
   curve rather than read off a single instant.

   Any one reading is the wrong number to keep: at midnight solar contributes
   nothing and the share collapses, at noon it is at its best. The end-of-run
   card compares where the city finished against where it started, and it was
   taking the starting figure from the NIGHT reference newState() uses to size
   demand — so Reno, a 41% city, was being reported as having started at 24%
   and the player was credited for a rise that never happened.

   Sampling is honest and it costs nothing: this runs once, at city creation.
   recalcGeneration() is a pure function of (buildings, time, demand, charge),
   so the caller restores the live figures by simply calling it again. */
function avgRenewShare(s){
  const N = 24;
  let g = 0, r = 0;
  for(let i=0;i<N;i++){ recalcGeneration(s, (i+0.5)/N); g += s.gen; r += s.renewGen; }
  return g>0 ? r/g : 0;
}

function currentDemand(s){
  // homesNow/dcsNow compound incrementally in update(), so rate changes (price,
  // morale, outages…) only bend FUTURE growth instead of rescaling history
  const c=s.city;
  const dcLive = c.dc_start + s.dcSprites;                // demand counts only DCs that actually opened
  let d = (s.homesNow*c.mwh_home + dcLive*c.mwh_dc) * s.demandScale * s.demandMult;
  /* Managed EV charging: the same energy, moved into the daylight. Written as a
     deviation from the day curve's own mean, so it adds nothing to annual
     consumption and purely changes WHEN the load lands -- more at noon, less in
     the small hours, which is exactly the help a solar-heavy grid needs and
     exactly what the policy card claims. */
  if(s.loadShift) d *= 1 + s.loadShift * (dayAmount(yearPhase(s)) - SOLAR_DUTY);
  return { d, homes:s.homesNow, dcs:s.dcsNow };
}
function annualCosts(s){
  let total=0;
  for(const b of s.buildings){
    if(b.rooftop) total += PLANTS.rooftop.op;
    if(b.kind!=='plant') continue;
    const p=PLANTS[b.plant];
    total += p.op*b.capRatio + p.fuel*b.capRatio*s.fuelMult;
    // the Phase-Out Law's rising levy on the coal you chose to keep
    if(b.plant==='coal' && s.coalPenalty) total += p.op*b.capRatio*s.coalPenalty;
  }
  return total;
}

function update(dt){
  if(S.over) return;
  const eff = S.paused ? 0 : dt*S.speed;
  S.time += eff;
  // animate building pop-in — on the game clock, so a paused game is a still
  for(const b of S.buildings) if(b.scale<1){ b.scale=Math.min(1,b.scale+eff*3); }

  // compound growth at the current (factor-driven) rates
  const g = eff/YEAR_SECONDS;
  S.homesNow *= Math.exp(S.homeRate*g);
  S.dcsNow   *= Math.exp(S.dcRate*g);

  const dem = currentDemand(S); S.demand = dem.d;   // demand first: dispatch needs it
  recalcGeneration(S);
  // battery state-of-charge tracks real energy: discharging removes exactly
  // the energy dispatched (MWh), so the % meter is honest — blackouts can only
  // start once it truly hits 0%. Charging needs grid surplus (85% efficient,
  // capped at 4x capacity per year), so a sunny-day surplus refills the bank.
  if(S.batteryStore>0){
    const yearFrac = eff/YEAR_SECONDS;
    if(S.batteryDispatch>0){
      S.batterySoC = clamp(S.batterySoC - S.batteryDispatch*yearFrac/S.batteryStore, 0, 1);
    } else {
      const surplus = Math.max(0, S.gen - S.demand);
      const charge = Math.min(surplus, S.batteryStore*4);
      const added = charge*0.85*yearFrac;
      /* Blend the incoming mix into the bank, weighted by energy. Charging only
         happens when there is a surplus, and the battery contributes nothing
         while charging, so S.renewGen/S.gen here is purely the generating
         fleet's own mix. */
      if(added > 0){
        const held = S.batterySoC * S.batteryStore;
        const inClean = S.gen>0 ? S.renewGen/S.gen : 0;
        S.batteryClean = (held*(S.batteryClean!=null?S.batteryClean:1) + added*inClean)
                       / Math.max(1e-9, held + added);
      }
      S.batterySoC = clamp(S.batterySoC + added/S.batteryStore, 0, 1);
    }
  }
  S.served = S.demand>0 ? Math.min(1, S.gen/S.demand) : 1;
  // Integrate the energy actually delivered across the year. Sampling this only
  // at the year boundary would read it at t=0 — midnight — where solar is always
  // zero, so a solar-heavy grid would look like it sold nothing all year.
  { const yf = eff/YEAR_SECONDS;
    S.yrSold  += Math.min(S.gen, S.demand) * yf;
    S.yrHours += yf;
    // and the renewable share of it, so the win is judged on the whole year
    // rather than on whatever the meter happened to read at the year boundary
    // (which always lands at midnight, where solar output is zero)
    S.yrGen   += S.gen * yf;
    S.yrRenew += S.renewGen * yf;

    /* MONEY ARRIVES CONTINUOUSLY.

       Revenue and operating costs used to be settled in a single lump at the
       year boundary: the budget sat frozen for a whole minute and then jumped.
       That hides the thing the number is for -- you could not see a plant start
       paying for itself, or watch a blackout cost you while it was happening,
       and every financial consequence of a decision arrived detached from the
       decision by up to a minute of play. A utility bills continuously, so this
       does too: each frame accrues its own slice of the annual rates.

       The yearly total is unchanged for revenue -- integrating the rate gives
       exactly the average the old code computed from yrSold/yrHours -- but
       costs are genuinely different, and better: a plant built in the eleventh
       month used to be charged a full year of fuel and maintenance the moment
       the year turned, and is now charged for the two weeks it actually ran.

       Build costs stay lump-sum. Those are purchases, not accruals. */
    const soldNow  = Math.min(S.gen, S.demand);
    const customers = S.demandStart>0 ? soldNow/S.demandStart : 1;
    const revRate  = S.revenueBase * customers * (S.price/S.city.baseline);
    const costRate = annualCosts(S);
    S.netRate = revRate - costRate + S.policyAnnual;
    S.budget   += S.netRate * yf;
    S.yrRevenue += revRate * yf;
    S.yrCosts   += costRate * yf;
    S.yrPolicy  += S.policyAnnual * yf; }
  let deficit = (S.demand - S.gen)/Math.max(1,S.demand);
  deficit = Math.max(0, deficit - S.peakShave);   // demand-response buffer
  S.deficitPct = deficit;

  // blackout handling (continuous)
  if(deficit > 0.08){
    S.blackoutTimer += eff;
    S.blackoutYear += eff;     // this year's outage time (drives growth outlook)
    const nbCount = Math.ceil(deficit * 12);
    selectBlackouts(nbCount);
    S.blackout = true;
    if(deficit > 0.30){ return gameOver(false, "GRID COLLAPSE: generation fell 30% below demand. Total blackout."); }
    if(S.blackoutTimer > YEAR_SECONDS*0.6){ return gameOver(false, "PROLONGED BLACKOUT: the grid stayed in deficit too long. The city went dark."); }
  } else {
    S.blackoutTimer = Math.max(0, S.blackoutTimer - eff*2);
    if(S.blackoutTimer===0){ S.blackout=false; S.blackoutSet.clear(); }
  }

  // demand spawns (visual)
  spawnGrowth(dem);

  /* Year boundary, and the two endings that hang off it.

     Both are judged against the year that just FINISHED, not the one that has
     just begun. They used to read S.year, which yearEnd() has already ticked
     over -- so completing the third consecutive hold during the target year
     scored the win one frame after the deadline test had started rejecting it.
     A city advertised as "60% by Year 15" was really "hold it through Year 14",
     and the FINAL YEAR warning in yearEnd() fired after the last chance to act
     on it had gone.

     Winning means HOLDING the target for WIN_HOLD_YEARS consecutive years on a
     grid that stayed up (see yearEnd). It used to fire the instant renewPct
     crossed the target on any frame, which made the game winnable in about ten
     seconds by deleting the starting fossil plants: the share is a ratio, so
     shrinking the denominator jumps it without a clean megawatt being built. */
  const yr = Math.floor(S.time/YEAR_SECONDS)+1;
  if(yr>S.year){
    const finished = S.year;          // the year yearEnd() is about to score
    S.year = yr;
    yearEnd();
    if(!S.won && S.targetHeldYears>=WIN_HOLD_YEARS && finished<=S.city.year_target){
      S.won=true; return gameOver(true, S.city.win);
    }
    if(!S.won && finished>=S.city.year_target){
      /* Say which of the two ways you lost.

         This was one hardcoded sentence -- "short of the N% target" -- printed
         whatever the numbers were. Finish on 67% against a 60% target with the
         hold streak broken by a blackout and the game told you 67% was short of
         60%, which reads as the game failing to count rather than as you having
         missed a rule it never mentioned. */
      const got = Math.round(shareOr(S.renewPct)*100), need = Math.round(S.city.target*100);
      return gameOver(false, got >= need
        ? `DEADLINE MISSED: ${S.city.name} reached ${got}% renewable — past the ${need}% target — `
          + `but held it cleanly for only ${S.targetHeldYears} of the ${WIN_HOLD_YEARS} years required. `
          + `Blackouts reset the streak.`
        : `DEADLINE MISSED: ${S.city.name} averaged ${got}% renewable by `
          + `Year ${S.city.year_target} — short of the ${need}% target.`);
    }
  }
}

function selectBlackouts(count){
  // pick residential neighborhoods to darken (rotate a bit by year)
  const nbs=[...new Set(S.tiles.flat().map(t=>t.nb))];
  const start=(S.year*3)%nbs.length;
  S.blackoutSet=new Set();
  for(let i=0;i<count&&i<nbs.length;i++) S.blackoutSet.add(nbs[(start+i)%nbs.length]);
}

function spawnGrowth(dem){
  const c=S.city;
  const wantHomes = Math.min(300, Math.floor((dem.homes/c.homes_start - 1)*140));
  while(S.homeSprites < wantHomes){
    const spot = findZonedSpot(S, {size:1, tiles:['suburban','urban-medium','urban-dense','grass']}, 'house');
    if(!spot){
      // No room left on the fringe — the city builds up instead of out.
      if(densifyCore(S, Math.min(4, wantHomes - S.homeSprites))) S.homeSprites++;
      break;
    }
    placeBuildingObj(S, spot.col, spot.row, houseKindFor(S, spot.col, spot.row), null);
    S.homeSprites++;
    // now and then the block gets a landmark instead of more of the same
    if(S.homeSprites % 9 === 0){
      const big = bigKindFor(S);
      if(big){
        const bs = findZonedSpot(S, {size:2}, 'house', big);
        if(bs) placeBuildingObj(S, bs.col, bs.row, big, null);
      }
    }
  }
  const wantDC = Math.floor(dem.dcs) - c.dc_start;
  while(S.dcSprites < wantDC){
    const spot = findZonedSpot(S, {size:3, tiles:['industrial','grass','suburban']}, 'dc', 'datacenter');
    if(!spot) break;
    placeBuildingObj(S, spot.col, spot.row, 'datacenter', null);
    S.dcSprites++;
    // logistics follows the industry
    const ws = findZonedSpot(S, {size:2}, 'dc', 'warehouse');
    if(ws) placeBuildingObj(S, ws.col, ws.row, 'warehouse', null);
    log(`A data center opened. Demand jumps by ${fmtMWh(c.mwh_dc*S.demandScale)}.`, 'warn');
  }
}

function yearEnd(){
  // fuel price random walk
  S.fuelMult = clamp(S.fuelMult*(1+(Math.random()-0.5)*0.18), 0.6, 1.7);
  // Growth outlook: development responds to conditions (dev sliders freeze it)
  const outage = Math.min(1, S.blackoutYear/YEAR_SECONDS);  // fraction of the year spent in blackout

  // Progress toward the win: the target has to be held on a grid that stayed up
  // all year. A year with any blackout resets the streak, so capacity you cannot
  // actually dispatch after dark never counts toward the goal.
  S.yearRenewShare = S.yrGen>0 ? S.yrRenew/S.yrGen : S.renewPct;
  const share = S.yearRenewShare;
  S.yrGen = 0; S.yrRenew = 0;
  const heldThisYear = share >= S.city.target && outage === 0;
  S.targetHeldYears = heldThisYear ? S.targetHeldYears + 1 : 0;
  if(heldThisYear && S.targetHeldYears < WIN_HOLD_YEARS)
    log(`Target held for ${S.targetHeldYears} of ${WIN_HOLD_YEARS} years — keep the grid clean and stable.`, 'good');
  else if(!heldThisYear && share >= S.city.target && outage > 0)
    log(`${Math.round(share*100)}% renewable across the year, but blackouts reset your streak.`, 'bad');
  /* Morale gates growth. It used to be worth 0.0004 per point -- forty points
     of public fury moved the housing rate by 1.6 percentage points, which is
     nothing -- so the meter could sit at 20% for a decade with no consequence.
     Below MORALE_STALL, in-migration is scaled toward zero instead: an angry
     city stops growing, growth is what the revenue base is made of, and that is
     the loop that makes the rate slider a real decision rather than free money.
     A shrinking city can still shrink, so the gate only damps positive rates.
     Full effect at MORALE_STALL, nothing at all below MORALE_FLOOR: a city in
     open revolt does not merely grow slowly, it stops. */
  const MORALE_FLOOR = 10;
  const gate = clamp((S.morale - MORALE_FLOOR) / (MORALE_STALL - MORALE_FLOOR), 0, 1);
  // smog first: growth is scored against it, and morale reads it below
  updateSmog(S);
  if(window.R3D && R3D.setSmog) R3D.setSmog(S);   // repaint the ground
  miniGroundFor = null;                            // ...and the minimap's copy of it
  if(S.smogExposure > 0.28)
    log(`Smog is settling over the neighbourhoods downwind of your fossil plants `
      +`(${Math.round(S.smogExposure*100)}% exposure). The land is drying out and nobody is moving in.`, 'bad');

  if(!S.dev.homeFreeze){
    let r = S.city.r_homes;
    // measured against the CITY's baseline, not an absolute cent figure: 3c
    // over baseline is a rounding error in SF and a scandal in Seattle
    r -= (S.price/S.city.baseline - 1) * 0.045;
    r += (S.morale - 60) * 0.0006;
    r -= outage * 0.05;
    S.homeRate = clamp(r, -0.02, 0.10);
    if(S.homeRate > 0) S.homeRate *= gate;
  }
  if(!S.dev.dcFreeze){
    let r = S.city.r_dc;
    // price elasticity vs the LOCAL baseline (a flat $0.10 reference froze
    // DC growth permanently in expensive cities like NYC/LA/SF)
    if(S.price>S.city.baseline) r -= (S.price-S.city.baseline)*3.0;
    else r += (S.city.baseline-S.price)*2.0;
    // the year's delivered share, not whatever the meter read on the frame the
    // year happened to tick over -- that is the figure the tenants would see
    r += (share - 0.5) * 0.04;                 // clean grids attract tech tenants
    r -= outage * 0.15;                        // DCs demand reliability above all
    if(S.policies.has('greendc')) r += 0.05;
    S.dcRate = Math.max(0, r) * gate;
  }
  S.blackoutYear = 0;
  log(`Growth outlook — housing ${(S.homeRate>=0?'+':'')}${(S.homeRate*100).toFixed(1)}%/yr, data centers +${(S.dcRate*100).toFixed(1)}%/yr.`);

  /* Economics -- the GDD's "revenue = units sold x price", rescaled so the money
     stays in the tens-of-millions range the budget is denominated in. Billing
     the energy actually delivered means a city that grows earns more, and a grid
     that browns out earns less, instead of revenue being frozen at its year-1
     value.

     Nothing is settled here any more: update() has been accruing all of it
     frame by frame (see MONEY ARRIVES CONTINUOUSLY). This only closes the books
     and reports them, so the year-end log still gives you the ledger in one
     place even though the budget got there a slice at a time. */
  const revenue = S.yrRevenue, costs = S.yrCosts;
  const net = revenue - costs + S.yrPolicy;
  S.yrSold = 0; S.yrHours = 0;
  S.yrRevenue = 0; S.yrCosts = 0; S.yrPolicy = 0;

  // morale from price, outages and smog — computed before blackoutYear is
  // cleared for the new year
  updateMorale(outage);

  // coal phase-out penalty
  if(S.coalBanned){
    S.morale = clamp(S.morale-0.5,0,100);
    // "over time": the levy compounds, so keeping coal gets steadily dearer
    S.coalPenalty = Math.min(3, S.coalPenalty + 0.35);
  }

  // bankruptcy (disabled in dev mode)
  if(S.budget<0 && !S.dev.noBankrupt){ S.bankruptYears++; if(S.bankruptYears>=2)
      return gameOver(false,"BANKRUPTCY: the city ran a deficit two years running and the grid fund collapsed."); }
  else S.bankruptYears=0;

  // deadline countdown — the target year used to arrive with no warning at all
  const left = S.city.year_target - S.year;
  if(!S.won && left>=0 && left<=3){
    const gap = S.city.target - shareOr(S.renewPct);
    if(left===0) log(`FINAL YEAR — ${Math.round(shareOr(S.renewPct)*100)}% of the `
      +`${Math.round(S.city.target*100)}% target. This is your last chance.`, 'bad');
    else log(`${left} year${left>1?'s':''} to the deadline — `
      +`${Math.round(shareOr(S.renewPct)*100)}% of ${Math.round(S.city.target*100)}%`
      +`${gap>0?`, ${Math.round(gap*100)} points short`:''}.`, gap>0?'warn':'good');
  }

  const sign = net>=0?'+':'−';
  log(`Year ${S.year}: revenue ${fmtMoney(revenue)}, costs ${fmtMoney(costs)} → net ${sign}${fmtMoney(Math.abs(net))}. `
     +`Renewable ${(share*100).toFixed(0)}% of energy delivered.`, net>=0?'good':'bad');
  if(S.fuelMult>1.15) log(`Fuel prices are running hot (×${S.fuelMult.toFixed(2)}) — fossil plants cost more this year.`, 'warn');
  /* Autosave LAST. It used to run in the middle of yearEnd, before morale, the
     coal levy and the bankruptcy check had been applied, so a reload replayed
     the year's ending from a half-scored state. */
  saveGame();
}

/* MORALE

   This used to be a four-rung ladder: nothing at all until the rate passed
   1.2x baseline, then a step, then another. Two consequences, both bad. Inside
   the dead band the slider was free revenue -- you could take 20% more money
   off the city every year and nobody minded -- and outside it the number moved
   in jumps you could not connect to anything you had done.

   It is continuous now, and it is the sum of three named pressures so the
   interface can say WHICH one is hurting rather than showing a falling bar with
   no explanation. Blackouts count by how much of the year the lights were
   actually out, not as a yes/no flag sampled at the moment the year ticked
   over, which was luck. Smog is filled in by the pollution model.

   Called once a year from yearEnd(), after the outage total for the year is
   known and before it is cleared. */
/* A city that delivered no renewable energy at all last year has a share of
   zero, and `S.yearRenewShare || fallback` treated that as "no data" and
   quietly substituted the live reading -- flattering exactly the city that
   deserved it least. */
function shareOr(fallback){
  return Number.isFinite(S.yearRenewShare) ? S.yearRenewShare : fallback;
}

function updateMorale(outage){
  if(S.dev.freezeMorale){ S.moraleWhy = null; return; }
  const ratio = S.price/S.city.baseline;

  // Price. Zero at the baseline rate, so the city's own normal costs nothing.
  // Cheap power buys real goodwill; the curve steepens above baseline, so
  // doubling the rate is much worse than twice as bad as a 20% rise.
  const dPrice = ratio <= 1 ? (1 - ratio) * 6
                            : -Math.pow(ratio - 1, 1.4) * 14;
  const dOut  = -Math.min(1, outage || 0) * 14;   // a year fully dark costs 14
  const dSmog = -(S.smogExposure || 0) * 24;      // 0..1, see the pollution model

  /* A gentle pull back toward contentment. Without it, a city with the rate at
     baseline, no blackouts and no smog scored exactly zero and the meter sat
     frozen on its starting value for the entire campaign -- which reads as a
     dial that is not wired to anything. It also means fixing a problem earns
     the goodwill back over a few years instead of the damage being permanent. */
  const dDrift = (MORALE_CONTENT - S.morale) * 0.07;

  let d = dPrice + dOut + dSmog + dDrift;
  if(S.moraleBuffer && d < 0) d *= 0.5;           // Rate Assistance softens it
  S.morale = clamp(S.morale + d, 0, 100);

  /* What to name in the top bar. Only ever name a pressure that is actually
     driving the number: reporting the worst grievance while morale is RISING
     produced "smog" next to an up arrow, and reporting "cheap power" for what
     was really the contentment drift credited the rate slider for something it
     had not done. */
  const worst = [['prices', dPrice], ['blackouts', dOut], ['smog', dSmog]]
    .filter(x => x[1] < -0.15).sort((a,b) => a[1]-b[1])[0];
  S.moraleWhy = Math.abs(d) < 0.25 ? null
              : d < 0 ? (worst ? worst[0] : null)
              : dPrice > 0.15 ? 'cheap power'
              : 'recovering';
  S.moraleTrend = d;

  if(S.morale<=0) gameOver(false,"MORALE COLLAPSE: residents left in droves and the city emptied out.");
  else if(S.morale<20 && d<0) log(`Morale is critically low (${S.morale.toFixed(0)}%) — the city is furious about ${S.moraleWhy||'the state of the grid'}.`, 'bad');
  else if(S.morale<MORALE_STALL && d<0) log(`Morale ${S.morale.toFixed(0)}% — growth has stalled while the city is unhappy about ${S.moraleWhy||'the grid'}.`, 'warn');
}

function gameOver(win, msg, force){
  /* Sandbox is free play: no bankruptcy, no morale collapse, no blackout loss
     and nothing to win. Guarding here rather than at each of the six call
     sites means a new ending condition added later cannot accidentally end a
     sandbox run. The dev panel passes force so it can still exercise the
     overlay itself. */
  if(S.city.sandbox && !force) return;
  S.over=true; S.paused=true;
  S.endMsg = msg || '';        // kept on the state so a test can read the ending

  clearSave();                 // a finished campaign should not be resumable
  const box=document.getElementById('end-overlay');
  const title=document.getElementById('end-title');
  title.textContent = win?'🎉 You Win!':'Game Over';
  title.className = win?'win':'lose';
  document.getElementById('end-msg').textContent = msg || '';
  document.getElementById('end-stats').innerHTML = endStats();
  box.classList.remove('hidden');
}

/* The end-of-run scorecard. Everything is reported against where the city
   started, because "62% renewable" means nothing without "you were handed
   41%", and the CO2 line is the one the whole game is an argument about. */
function endStats(){
  const share = S.yearRenewShare || ytdRenewShare();
  const tgt = S.city.target;
  const rows = [];
  const row = (k, v, cls) => rows.push(`<span>${k}</span><b class="${cls||''}">${v}</b>`);

  // S.year has already ticked past the year that ended the run
  row('Years run', `${Math.min(S.year, S.city.year_target)} of ${S.city.year_target}`);
  row('Renewable share',
      `${Math.round(S.renewStart*100)}% → ${Math.round(share*100)}%`,
      share >= tgt ? 'good' : 'bad');
  row('Target', `${Math.round(tgt*100)}%`);
  if(S.targetHeldYears>0)
    row('Held for', `${S.targetHeldYears} yr${S.targetHeldYears>1?'s':''}`, 'good');

  // CO2 as a rate, then as something a person can picture. 4.6 t/yr is the EPA
  // figure for an average US car, the same conversion the build log uses.
  const cut = S.co2Start - S.co2;
  row('CO₂ each year', `${fmtTons(S.co2Start)} → ${fmtTons(S.co2)}`, cut>0?'good':cut<0?'bad':'');
  if(Math.abs(cut) > 1000)
    row(cut>0 ? 'Equivalent to taking off the road' : 'Equivalent to putting on the road',
        `${Math.round(Math.abs(cut)/4.6).toLocaleString()} cars`, cut>0?'good':'bad');

  const dp = S.price - S.city.baseline;
  row('Electricity price',
      `$${S.city.baseline.toFixed(2)} → $${S.price.toFixed(2)}`,
      Math.abs(dp) < 0.005 ? '' : dp>0 ? 'bad' : 'good');
  row('Morale', `${Math.round(S.morale)}%`,
      S.morale>=60 ? 'good' : S.morale<35 ? 'bad' : '');
  row('Budget left', S.city.sandbox ? '∞' : fmtMoney(S.budget), S.budget<0?'bad':'');
  return rows.join('');
}

/* ----------------------------- ACTIONS --------------------------------- */
function houseAt(tile){
  let b=tile.building;
  if(!b && tile.occupied){ // non-anchor cell of a multi-tile building
    b = S.buildings.find(x => tile.col>=x.col && tile.col<x.col+x.size
                           && tile.row>=x.row && tile.row<x.row+x.size);
  }
  return (b && RES_KINDS.has(b.kind)) ? b : null;
}
function tryUpgradeRooftop(tile, p){
  const b = houseAt(tile);
  if(!b){ log('Rooftop solar installs on existing houses — click a home or apartment.', 'bad'); return; }
  if(b.rooftop){ log('That house already has rooftop solar.', 'bad'); return; }
  if(S.budget < p.build && !S.dev.freeBuild){ log(`Not enough budget for ${p.name} (${fmtMoney(p.build)}).`, 'bad'); return; }
  if(!S.dev.freeBuild) S.budget -= p.build;
  b.rooftop = true;
  R3D.refreshBuilding(S, b);
  recalcGeneration(S);
  log(`${p.name} installed (−${fmtMoney(p.build)}). +${fmtMWh(deliveredMWh(p, S.city))}/yr delivered.`, 'good');
  refreshBuildMenu();
}
function tryPlace(tile){
  const key=S.placeMode;
  if(key==='demolish') return tryDemolish(tile);
  const p=PLANTS[key];
  if(!p) return;
  if(p.upgrade) return tryUpgradeRooftop(tile, p);
  if(p.locked && !S.nuclearUnlocked){ log('Nuclear is locked. Pass the Nuclear Approval policy first.', 'bad'); return; }
  if(key==='nuclear' && S.year<5){ log('Nuclear unlocks in Year 5+.', 'bad'); return; }
  if(S.coalBanned && key==='coal'){ log('Coal is banned under the Phase-Out Law.', 'bad'); return; }
  if(S.budget < p.build && !S.dev.freeBuild){ log(`Not enough budget for ${p.name} (${fmtMoney(p.build)}).`, 'bad'); return; }
  if(!footprintFree(S, tile.col, tile.row, p.size, p)){
    log(`Can't build ${p.name} there — needs ${p.size}×${p.size} of ${p.water?'water':'open land'}.`, 'bad'); return;
  }
  if(!S.dev.freeBuild) S.budget -= p.build;
  placeBuildingObj(S, tile.col, tile.row, 'plant', key);
  recalcGeneration(S);
  /* Quote what the CARD quoted. The log used to report nameplate capacity
     while the card two inches below it reported delivered energy, so buying a
     solar farm advertised at "1.2M MWh/yr delivered" produced a receipt for
     "+1.8M MWh capacity" and no way to tell which number was the lie. */
  const delivered = deliveredMWh(p, S.city);
  const co2cut = p.co2===0 && delivered>0 ? delivered*0.41 : 0;
  let m = `${p.name} built (−${fmtMoney(p.build)}). +${fmtMWh(delivered)}/yr delivered.`;
  // rounded to two figures: "155,978 cars" is a made-up precision on an
  // estimate built out of two rules of thumb
  if(co2cut>0) m += ` Could displace ~${fmtTons(co2cut)} CO₂/yr (≈${fmtCars(co2cut/4.6)}).`;
  log(m, 'good');
  refreshBuildMenu();
  saveSoon();
}
function tryDemolish(tile){
  let b=tile.building;
  if(!b && tile.occupied){ // clicked a non-anchor cell of a multi-tile building
    b = S.buildings.find(x => tile.col>=x.col && tile.col<x.col+x.size
                           && tile.row>=x.row && tile.row<x.row+x.size);
  }
  if(!b) return;
  const isPlant=b.kind==='plant';
  const def=isPlant?PLANTS[b.plant]:SPRITES[b.kind];
  // 20% of what this plant actually is, not of the catalogue entry: a starting
  // plant built at a fraction of nameplate should not cost a full one to retire
  const cost=isPlant?(def.build*0.20*(b.capRatio||1)):0;
  if(isPlant && S.budget<cost){ log(`Can't afford demolition (${fmtMoney(cost)}).`,'bad'); return; }
  S.budget-=cost;
  // free tiles
  for(let dr=0;dr<b.size;dr++)for(let dc=0;dc<b.size;dc++){
    const t=S.tiles[b.row+dr]&&S.tiles[b.row+dr][b.col+dc];
    if(t){ t.occupied=false; t.bgroup=null; if(dr===0&&dc===0)t.building=null; }
  }
  /* Keep the sprite counters honest. dcSprites feeds currentDemand() directly,
     so bulldozing a data center used to leave its 250,000 MWh/yr on the grid
     for the rest of the campaign -- an invisible load you were billed for and
     could never get rid of. homeSprites only gates how many house sprites the
     growth model has placed, but letting it drift means the map and the model
     disagree about how built-out the city is. */
  if(b.kind==='datacenter') S.dcSprites = Math.max(0, S.dcSprites-1);
  else if(RES_KINDS.has(b.kind)) S.homeSprites = Math.max(0, S.homeSprites-1);
  S.buildings = S.buildings.filter(x=>x!==b);
  R3D.removeBuilding(b);
  S.demand = currentDemand(S).d;      // the load list changed; re-read it now
  recalcGeneration(S);
  if(isPlant) log(`${def.name} demolished (−${fmtMoney(cost)} decommissioning).`, 'warn');
  refreshBuildMenu();
  saveSoon();
}

/* ============================== SAVE / LOAD =============================
   A campaign runs 12-20 in-game years, so losing it to a closed tab or an
   accidental refresh was a real cost. The save is a compact descriptor rather
   than a dump of the state object: S.tiles and S.buildings share references
   (tile.building points at the same object the buildings array holds), so a
   naive JSON round-trip would duplicate every building and silently desync the
   map from the simulation. Instead we record what was built and replay it onto
   a freshly generated map. The per-city calibration constants newState()
   derives (demandScale, revenueBase, demandStart) depend only on the city's
   generation table, not on where plants happened to land, so rebuilding is
   safe.                                                                    */
/* One slot per city, not one slot for the whole game.

   A single global slot meant starting any other city silently destroyed the
   campaign you had in progress -- and the dev panel's forced ending, which runs
   past the sandbox guard on purpose, cleared it from inside the sandbox. Keying
   by city costs nothing and makes both impossible. The legacy single-slot key
   is still read once so an in-progress campaign survives this change. */
const SAVE_PREFIX = 'rpb.save.v2.';
const LEGACY_SAVE_KEY = 'rpb.save.v1';
const saveKeyFor = city => SAVE_PREFIX + city;

function serializeState(s){
  return {
    v:1, city:s.city.key, savedAt:Date.now(),
    time:s.time, year:s.year, speed:s.speed,
    budget:s.budget, morale:s.morale, price:s.price,
    fuelMult:s.fuelMult, demandMult:s.demandMult,
    homesNow:s.homesNow, dcsNow:s.dcsNow, homeRate:s.homeRate, dcRate:s.dcRate,
    homeSprites:s.homeSprites, dcSprites:s.dcSprites,
    batterySoC:s.batterySoC, blackoutYear:s.blackoutYear,
    smogExposure:s.smogExposure, smogPeak:s.smogPeak,
    // the books are open mid-year now, so a save has to carry them
    yrRevenue:s.yrRevenue, yrCosts:s.yrCosts, yrPolicy:s.yrPolicy,
    yrSold:s.yrSold, yrHours:s.yrHours,
    /* The energy integral the WIN is graded on. Leaving it out meant a mid-year
       autosave resumed with yrGen at zero, so that year was scored off whatever
       the meter happened to read on the frame the year turned -- which could
       hand you a hold-streak year you had not earned, or take one you had.
       blackoutTimer likewise: without it, reloading reset the prolonged-blackout
       countdown and a city could sit in permanent deficit forever. */
    yrGen:s.yrGen, yrRenew:s.yrRenew, blackoutTimer:s.blackoutTimer,
    batteryClean:s.batteryClean, loadShift:s.loadShift, coalPenalty:s.coalPenalty,
    // sparse: a clean map stores nothing, and a smoggy one stores a few hundred
    // bytes rather than sixteen hundred zeroes
    smog:(()=>{ const out=[]; for(let i=0;i<s.smog.length;i++)
      if(s.smog[i]>0.01) out.push(i, Math.round(s.smog[i]*255)); return out; })(),
    bankruptYears:s.bankruptYears, targetHeldYears:s.targetHeldYears,
    yearRenewShare:s.yearRenewShare,
    co2Start:s.co2Start, renewStart:s.renewStart,
    peakShave:s.peakShave, moraleBuffer:s.moraleBuffer,
    nuclearUnlocked:s.nuclearUnlocked, coalBanned:s.coalBanned,
    policies:[...s.policies],
    offmap:{ gen:s.offmap.gen, renewGen:s.offmap.renewGen, co2:s.offmap.co2,
             bySrc:Object.assign({}, s.offmap.bySrc) },
    buildings:s.buildings.map(b=>({
      col:b.col, row:b.row, kind:b.kind, plant:b.plant, cap:b.cap,
      rooftop:!!b.rooftop })),
  };
}

/* Autosave runs at the year boundary, which is up to a minute of play away.
   Anything the player deliberately DID -- moved the rate, passed a policy, put
   up or pulled down a plant -- is saved immediately as well, debounced so that
   dragging the price slider does not write on every pixel. Losing a rate change
   to a reload is a small betrayal and an avoidable one. */
let _saveTimer = null;
function saveSoon(){
  if(!S || S.over) return;
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(saveGame, 400);
}
function saveGame(){
  clearTimeout(_saveTimer);
  if(!S || S.over) return;
  try { localStorage.setItem(saveKeyFor(S.city.key), JSON.stringify(serializeState(S))); }
  catch(e){ /* private mode / quota — saving is best-effort */ }
}
function parseSave(raw){
  if(!raw) return null;
  try {
    const d = JSON.parse(raw);
    return (d && d.v===1 && CITIES[d.city] && Number.isFinite(d.year)) ? d : null;
  } catch(e){ return null; }
}
/* The most recently saved campaign across all cities -- that is the one the
   Resume card offers. Anything that fails to parse is DELETED rather than left
   to be re-parsed and rejected on every visit to the title screen. */
function readSave(){
  let best = null;
  try {
    for(const key in CITIES){
      const k = saveKeyFor(key), raw = localStorage.getItem(k);
      if(raw == null) continue;
      const d = parseSave(raw);
      if(!d){ try { localStorage.removeItem(k); } catch(e){} continue; }
      if(!best || (d.savedAt||0) > (best.savedAt||0)) best = d;
    }
    // one-time migration from the old single global slot
    const legacy = parseSave(localStorage.getItem(LEGACY_SAVE_KEY));
    if(legacy){
      localStorage.setItem(saveKeyFor(legacy.city), JSON.stringify(legacy));
      localStorage.removeItem(LEGACY_SAVE_KEY);
      if(!best || (legacy.savedAt||0) > (best.savedAt||0)) best = legacy;
    } else if(localStorage.getItem(LEGACY_SAVE_KEY) != null){
      localStorage.removeItem(LEGACY_SAVE_KEY);
    }
  } catch(e){ return null; }
  return best;
}
// only ever the city that just ended -- a finished sandbox must not take a
// campaign with it
function clearSave(city){
  const key = city || (S && S.city && S.city.key);
  if(!key) return;
  try { localStorage.removeItem(saveKeyFor(key)); } catch(e){}
}

function restoreState(d){
  const s = newState(d.city);          // fresh map + per-city calibration
  // A save is untrusted input: it survives across releases, and a half-written
  // or hand-edited one used to throw here and leave the Resume button silently
  // dead with no way for the player to tell why.
  if(!d.offmap) d.offmap = {};
  if(!Array.isArray(d.buildings)) d.buildings = [];
  // clear everything newState generated, then replay the save
  for(const b of s.buildings){
    for(let dr=0;dr<b.size;dr++)for(let dc=0;dc<b.size;dc++){
      const t=s.tiles[b.row+dr]&&s.tiles[b.row+dr][b.col+dc];
      if(t){ t.occupied=false; t.bgroup=null; t.building=null; }
    }
  }
  s.buildings = [];
  const num = (v, dflt) => Number.isFinite(v) ? v : dflt;
  s.offmap = { gen:num(d.offmap.gen,0), renewGen:num(d.offmap.renewGen,0),
               co2:num(d.offmap.co2,0), bySrc:Object.assign({}, d.offmap.bySrc||{}) };
  for(const sb of d.buildings){
    const t = s.tiles[sb.row] && s.tiles[sb.row][sb.col];
    if(!t) continue;                                   // map changed — skip
    const b = placeBuildingObj(s, sb.col, sb.row, sb.kind, sb.plant, sb.cap);
    b.rooftop = sb.rooftop; b.scale = 1;
  }
  const scalars = ['time','year','speed','budget','morale','price','fuelMult','demandMult',
    'homesNow','dcsNow','homeRate','dcRate','homeSprites','dcSprites','batterySoC',
    'blackoutYear','bankruptYears','targetHeldYears','yearRenewShare','peakShave','moraleBuffer','nuclearUnlocked','coalBanned',
    'co2Start','renewStart','smogExposure','smogPeak',
    'yrRevenue','yrCosts','yrPolicy','yrSold','yrHours',
    'yrGen','yrRenew','blackoutTimer','batteryClean','loadShift','coalPenalty'];
  for(const k of scalars) if(Number.isFinite(d[k]) || typeof d[k]==='boolean') s[k]=d[k];
  s.smog = newSmog();
  // pairs, so an odd-length array would read undefined and poison the field
  if(Array.isArray(d.smog)) for(let i=0;i+1<d.smog.length;i+=2){
    const idx=d.smog[i], v=d.smog[i+1];
    if(Number.isFinite(idx) && Number.isFinite(v) && idx>=0 && idx<s.smog.length)
      s.smog[idx] = v/255;
  }
  s.policies = new Set(d.policies||[]);
  recomputePolicyAnnual(s);
  // demand must be rebuilt BEFORE generation: battery dispatch is defined as the
  // shortfall demand leaves, so recalcGeneration against a stale demand of 0
  // would restore the grid with its storage idle and the supply readout wrong.
  s.demand = currentDemand(s).d;
  recalcGeneration(s);
  return s;
}

function passPolicy(pol){
  if(S.policies.has(pol.id)) return;
  if(S.budget < pol.cost && !S.dev.freeBuild){ log(`Not enough budget for ${pol.name}.`,'bad'); return; }
  if(!S.dev.freeBuild) S.budget -= pol.cost;
  S.policies.add(pol.id);
  recomputePolicyAnnual();   // carbon tax = +revenue, others = ongoing cost/subsidy
  S.demandMult *= (1+ (pol.demand||0));
  S.morale = clamp(S.morale + (pol.morale||0), 0, 100);
  if(pol.peakShave) S.peakShave += pol.peakShave;
  if(pol.loadShift) S.loadShift += pol.loadShift;
  if(pol.moraleBuffer) S.moraleBuffer=true;
  if(pol.unlockNuclear) S.nuclearUnlocked=true;
  if(pol.banCoal) S.coalBanned=true;
  log(`Policy passed: ${pol.name}.`, pol.tag==='red'?'warn':'good');
  refreshBuildMenu();
  saveSoon();
}
function recomputePolicyAnnual(s){
  s = s || S;
  let a=0;
  for(const id of s.policies){
    const p=POLICIES.find(x=>x.id===id);
    if(!p) continue;
    if(p.id==='carbon') a += 10e6;        // revenue
    else a -= Math.abs(p.annual);          // ongoing cost / subsidy
  }
  s.policyAnnual=a;
}

/* ----------------------------- RENDER (3D) ------------------------------
   All drawing happens in renderer3d.js (Three.js). Here we only feed it the
   hover/placement highlight and the time-of-day, then hand off the frame. */
function render(dt){
  const t=yearPhase(S);
  if(S.hover && S.placeMode && PLANTS[S.placeMode]){
    const p=PLANTS[S.placeMode];
    const hb = p.upgrade ? houseAt(S.hover) : null;
    const ok = p.upgrade ? !!(hb && !hb.rooftop)
                         : footprintFree(S, S.hover.col, S.hover.row, p.size, p);
    R3D.setHover(S.hover.col, S.hover.row, p.upgrade?1:p.size, ok?'ok':'bad');
  } else if(S.hover && S.placeMode==='demolish'){
    R3D.setHover(S.hover.col, S.hover.row, 1, 'bad');
  } else if(S.hover){
    R3D.setHover(S.hover.col, S.hover.row, 1, 'plain');
  } else R3D.setHover(null);
  updateInspect();
  R3D.render(S, t, dt);
}

/* ----------------------------- INSPECT ----------------------------------
   Hovering a tile says what is on it and what it is doing RIGHT NOW. Without
   this everything the player builds is write-only: you place a solar farm,
   watch it appear, and then have no way to find out that after dusk it is
   contributing nothing — which is the single fact the game most wants you to
   internalise. */

// tiles record their building only at the footprint origin, so walk back up to
// the largest footprint in the game to find the one covering this tile
function buildingAt(tile){
  return (tile && S) ? buildingCovering(S, tile.col, tile.row) : null;
}

// what this one plant is generating at this instant — the same derating
// recalcGeneration() applies, for one building instead of all of them
function liveOutput(b){
  const p = b.plant && PLANTS[b.plant];
  if(!p || p.store) return 0;
  let out = b.cap;
  const t = yearPhase(S);
  if(p.solar) out *= getSolarMult(t) * S.city.solarMult;
  else if(p.wind) out *= S.city.windMult * windProfile(t);
  return out;
}

const HOUSE_LABEL = { home:'Detached house', townhouse:'Townhouse', apartment:'Apartment block',
  shop:'Corner shop', civic:'School', office:'Office tower', warehouse:'Warehouse',
  datacenter:'Data center' };

function inspectHTML(b){
  const row=(k,v)=>`<div class="insp-row"><span>${k}</span><b>${v}</b></div>`;
  if(b.plant){
    const p = PLANTS[b.plant];
    const out = liveOutput(b), rated = p.store ? 0 : b.cap;
    let h = `<div class="insp-title">${p.name}</div>`;
    if(p.store){
      h += row('Stores', fmtMWh(p.store));
      h += row('Charge', Math.round(S.batterySoC*100)+'%');
      h += row('Dispatching', fmtMWh(S.batteryStore>0 ? S.batteryDispatch*(p.store/S.batteryStore) : 0));
    } else {
      h += row('Output now', fmtMWh(out));
      if(out < rated*0.999) h += row('Rated', fmtMWh(rated));
      // the same two figures the build card leads with, so a plant on the map
      // and a plant in the menu can be compared without doing arithmetic
      h += row('Delivers', fmtMWh(deliveredMWh(p, S.city)*b.capRatio)+'/yr');
    }
    h += row('Running cost', fmtMoney(p.op*b.capRatio + p.fuel*b.capRatio*S.fuelMult)+'/yr');
    if(p.co2>0) h += row('CO₂', fmtTons(p.co2*b.capRatio)+'/yr');
    const sh = shapeOf(p);
    if(p.solar && out<=0) h += `<div class="insp-note bad">The sun is down. This is producing nothing.</div>`;
    else h += `<div class="insp-note">${sh.label} — ${sh.night}.</div>`;
    if(S.placeMode==='demolish') h += `<div class="insp-note">Click to demolish · ${fmtMoney(p.build*0.2)}</div>`;
    return h;
  }
  const label = HOUSE_LABEL[b.kind] || b.kind;
  let h = `<div class="insp-title">${label}</div>`;
  if(b.kind==='datacenter'){
    h += row('Draws', fmtMWh(S.city.mwh_dc));
    h += `<div class="insp-note">Round the clock, every day of the year.</div>`;
  } else if(RES_KINDS.has(b.kind)){
    h += row('Homes here', b.kind==='apartment' ? '~24' : b.kind==='townhouse' ? '~4' : '1');
    h += row('Rooftop solar', b.rooftop ? 'fitted' : 'none');
    if(!b.rooftop && S.placeMode==='rooftop') h += `<div class="insp-note">Click to fit panels.</div>`;
  } else {
    h += `<div class="insp-note">Part of the neighbourhood — draws no power of its own.</div>`;
  }
  return h;
}

/* What an EMPTY tile is worth. The hover panel only ever spoke about buildings,
   so the ground -- which is what you spend most of the game choosing between --
   was the one thing you could not ask a question about. Everything here is read
   from the same fields the placement rules and the site scorer use, so the
   tooltip cannot promise a tile the game will then refuse. */
const TERRAIN_LABEL = { grass:'Grassland', desert:'Desert', water:'Water',
  mountain:'Mountain', forest:'Forest', industrial:'Industrial land',
  suburban:'Suburban lot', 'urban-medium':'Inner suburb', 'urban-dense':'City block' };

function terrainHTML(t){
  const row=(k,v,cls)=>`<div class="insp-row"><span>${k}</span><b class="${cls||''}">${v}</b></div>`;
  let h = `<div class="insp-title">${TERRAIN_LABEL[t.type] || t.type}</div>`;

  if(t.street){
    h += `<div class="insp-note">Street. Nothing is ever built on one — this is how the road grid stays open.</div>`;
    return h;
  }

  // What is worth putting here, in the terms the plant cards use.
  if(t.type === 'water'){
    h += row('Best use', 'Micro-hydro');
    h += `<div class="insp-note">Only micro-hydro can be built on water.</div>`;
  } else {
    const sun = Math.round(S.city.solarMult * 100), wind = Math.round(S.city.windMult * 100);
    h += row('Sun', sun + '% of nominal', sun>=110?'good':sun<80?'bad':'');
    h += row('Wind', wind + '% of nominal', wind>=110?'good':wind<80?'bad':'');
    // the two site bonuses siteScore() actually pays out, said plainly
    const pref = [];
    for(const k in PLANTS){
      const pl = PLANTS[k];
      if(pl.water || pl.upgrade) continue;
      if(pl.tiles && pl.tiles.indexOf(t.type) === 0) pref.push(pl.name);
    }
    if(pref.length) h += row('Favours', pref.join(', '));
  }

  if(t.waterDist != null && t.waterDist !== Infinity && t.type !== 'water')
    h += row('Water', t.waterDist + (t.waterDist === 1 ? ' tile away' : ' tiles away'));

  const sm = smogAt(S, t.col, t.row);
  if(sm > 0.03){
    h += row('Smog', Math.round(sm*100) + '%', sm>0.5?'bad':'');
    h += sm > 0.55
      ? `<div class="insp-note bad">Too polluted to live on. Nothing will be built here until it clears.</div>`
      : `<div class="insp-note">Downwind of a fossil plant. The land is drying out.</div>`;
  }

  if(S.placeMode && S.placeMode !== 'demolish' && S.placeMode !== 'rooftop'){
    const pl = PLANTS[S.placeMode];
    const ok = buildable(t, pl) && footprintFree(S, t.col, t.row, pl.size, pl);
    h += ok ? `<div class="insp-note good">${pl.name} fits here.</div>`
            : `<div class="insp-note bad">${pl.name} will not fit here.</div>`;
  }
  return h;
}

function updateInspect(){
  const el = document.getElementById('inspect');
  // suppressed while placing: the placement highlight and the hint bar are
  // already saying what will happen, and a second floating panel fights them
  const busy = S.placeMode && S.placeMode!=='demolish' && S.placeMode!=='rooftop';
  const b = buildingAt(S.hover);
  // While placing, a building under the cursor is not the question being asked
  // -- "will it go here" is -- so the terrain panel wins in that mode.
  const html = (b && !busy) ? inspectHTML(b) : (S.hover ? terrainHTML(S.hover) : null);
  if(!html || !S.hoverPx){ el.classList.add('hidden'); return; }
  /* Only touch the DOM when the text actually changed. Reassigning innerHTML
     every frame reparsed the panel and forced a layout for offsetWidth below,
     sixty times a second, for a tooltip that changes when the cursor moves to
     a different tile. */
  if(html !== el._html){ el.innerHTML = html; el._html = html; }
  el.classList.remove('hidden');
  // keep it inside the map: flip to the other side of the cursor near an edge
  const wrap = el.parentElement.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight, PAD = 8, OFF = 16;
  /* The placement hint sits at the foot of the map, so while it is up the
     tooltip has to flip above the cursor sooner -- otherwise the panel
     explaining the tile lands on top of the bar explaining the mode. */
  const hint = document.getElementById('place-hint');
  const floorPad = hint.classList.contains('hidden') ? PAD : hint.offsetHeight + 20;
  let x = S.hoverPx.x + OFF, y = S.hoverPx.y + OFF;
  if(x + w + PAD > wrap.width)  x = S.hoverPx.x - w - OFF;
  if(y + h + floorPad > wrap.height) y = S.hoverPx.y - h - OFF;
  el.style.left = Math.max(PAD, x)+'px';
  el.style.top  = Math.max(PAD, y)+'px';
}

/* Repaint the enabled/disabled state of the build cards without rebuilding
   them. Called from updateHUD, which runs every frame: rebuilding the DOM at
   that rate would throw away scroll position and hover state sixty times a
   second, but a class toggle on seven elements costs nothing. */
function syncAffordability(){
  const wrap = document.getElementById('build-items');
  if(!wrap || S.tab==='policies' || S.tab==='demolish') return;
  for(const card of wrap.children){
    const key = card.dataset.plant;
    if(!key) continue;
    const p = PLANTS[key];
    const locked = p.locked && !S.nuclearUnlocked;
    const bad = locked || (S.budget < p.build && !S.dev.freeBuild);
    if(card.classList.contains('disabled') !== bad) card.classList.toggle('disabled', bad);
  }
}

/* ----------------------------- MINIMAP ---------------------------------
   The terrain never changes once a city is built, but this used to repaint all
   sixteen hundred tiles of it sixty times a second underneath a handful of
   building dots. The ground is drawn once into an offscreen canvas and blitted;
   only the buildings and the camera quad are live. Smog repaints the ground
   layer, which happens once a year. */
let miniGround = null, miniGroundFor = null;
function paintMiniGround(){
  const w=mini.width,h=mini.height;
  if(!miniGround){ miniGround = document.createElement('canvas'); }
  miniGround.width = w; miniGround.height = h;
  const g = miniGround.getContext('2d');
  g.fillStyle='#1a2a1e'; g.fillRect(0,0,w,h);
  const cell=Math.min(w/GRID,h/GRID);
  for(let r=0;r<GRID;r++)for(let c=0;c<GRID;c++){
    g.fillStyle = shadeMini(S.tiles[r][c].type);
    g.fillRect(c*cell, r*cell, cell, cell);
  }
  miniGroundFor = S;
}
function renderMini(){
  const w=mini.width,h=mini.height;
  const cell=Math.min(w/GRID,h/GRID);
  if(miniGroundFor !== S || !miniGround) paintMiniGround();
  mctx.drawImage(miniGround, 0, 0);
  for(const b of S.buildings){
    mctx.fillStyle = b.kind==='plant' ? '#ffd96b' : '#cf8';
    mctx.fillRect(b.col*cell, b.row*cell, cell*(b.size||1), cell*(b.size||1));
  }
  /* Where the camera is looking. Without it the minimap was a decoration: it
     showed the same picture whatever the main view was doing, so it could not
     answer the one question a minimap is for — which part of this am I looking
     at. Under a 45-degree yaw the visible region is a diamond, so this is the
     real unprojected quad rather than a box. */
  const q = R3D.viewQuad && R3D.viewQuad();
  if(q){
    mctx.beginPath();
    mctx.moveTo(q[0].col*cell, q[0].row*cell);
    for(let i=1;i<4;i++) mctx.lineTo(q[i].col*cell, q[i].row*cell);
    mctx.closePath();
    mctx.strokeStyle='rgba(0,0,0,.65)'; mctx.lineWidth=3; mctx.stroke();
    mctx.strokeStyle='#f2f7e8';         mctx.lineWidth=1; mctx.stroke();
  }
}
function shadeMini(type){ return TILE_COLORS[type]||'#555'; }

/* ----------------------------- HUD ------------------------------------- */
function fmtMoney(v){ const m=v/1e6; return (m<0?'−$':'$')+Math.abs(m).toFixed(m>=100?0:1)+'M'; }
function fmtMWh(v){ // v in MWh/yr
  if(v>=1e6) return (v/1e6).toFixed(1)+'M MWh';
  if(v>=1e3) return (v/1e3).toFixed(0)+'k MWh';
  return Math.round(v)+' MWh';
}
function fmtTons(v){ if(v>=1e6) return (v/1e6).toFixed(1)+'M t'; return (v/1e3).toFixed(0)+'k t'; }
function fmtCars(n){
  if(n>=1e6) return (n/1e6).toFixed(1)+'M cars';
  if(n>=1e3) return Math.round(n/1e3)+'k cars';
  return Math.round(n)+' cars';
}
function clamp(v,a,b){return Math.max(a,Math.min(b,v));}

/* Colours for the generation mix. Deliberately NOT the PLANTS[].color values —
   those are what the models are painted, chosen so a gas turbine and a wind
   mast look right next to each other on the map, which makes them useless as
   a data key (solar and hydro are both blue). These are keyed to the fuel:
   yellow sun, blue water, green earth, grey gas, black coal. */
const MIX_COLORS = {
  solar:'#e8b33a', rooftop:'#f2cf72', wind:'#8fc7e8', hydro:'#3f8fb0',
  geothermal:'#6e9c58', nuclear:'#b48ec9',
  battery:'#caa64a', gas:'#8a93a3', natural_gas:'#8a93a3', peaker:'#a8adb6',
  coal:'#4a4a52', oil:'#6e5a4a', other:'#9a8c78',
};
/* Short enough to survive a two-column legend in a 240px sidebar. The full
   name is still on the row's title attribute. */
const MIX_LABELS = {
  solar:'Solar', rooftop:'Rooftop', wind:'Wind', hydro:'Hydro',
  geothermal:'Geotherm', nuclear:'Nuclear',
  battery:'Battery', gas:'Gas', natural_gas:'Gas',
  peaker:'Peaker', coal:'Coal', oil:'Oil', other:'Imported',
};
const MIX_LONG = {
  rooftop:'Rooftop solar', geothermal:'Geothermal', gas:'Natural gas',
  natural_gas:'Natural gas', peaker:'Peaker gas', oil:'Oil / diesel',
  other:'Imported from off-map',
};
const mixColor = k => MIX_COLORS[k] || '#9a8c78';
const mixLabel = k => MIX_LABELS[k] || k;

/* Fold the raw per-source numbers into what the panel shows: hydro and
   micro-hydro are one line, anything under a rounding error of the total is
   swept into "other", and the result is sorted biggest first. */
function mixRows(){
  const merged = {};
  for(const k in S.mix){
    const key = k === 'micro_hydro' ? 'hydro' : k;
    merged[key] = (merged[key]||0) + S.mix[k];
  }
  const total = Object.values(merged).reduce((a,b)=>a+b, 0);
  const rows = [];
  let swept = 0;
  for(const k in merged){
    // a source at exactly zero is idle, not negligible: it keeps its own row so
    // the player can see that the capacity is there and doing nothing
    if(merged[k] > 0 && total > 0 && merged[k]/total < 0.01){ swept += merged[k]; continue; }
    rows.push({ key:k, mwh:merged[k], pct: total>0 ? merged[k]/total : 0 });
  }
  if(swept>0) rows.push({ key:'other', mwh:swept, pct: total>0 ? swept/total : 0 });
  // biggest first, but idle sources sink to the bottom rather than tying at the
  // top of a list sorted only by output
  rows.sort((a,b) => b.mwh - a.mwh);
  return { rows, total };
}

/* The panel is rebuilt from scratch each time the SHAPE changes (a new source
   came online, one dropped out) and otherwise only has its widths and numbers
   written, so the DOM is not thrashed sixty times a second for a bar that
   mostly does not move. */
let _mixKey = '';
function renderMix(){
  const { rows, total } = mixRows();
  const bar = document.getElementById('mix-bar');
  const legend = document.getElementById('mix-legend');
  const key = rows.map(r=>r.key).join(',');
  if(key !== _mixKey){
    _mixKey = key;
    bar.innerHTML = rows.map(r =>
      `<div class="mix-seg" data-k="${r.key}" style="background:${mixColor(r.key)}"></div>`).join('');
    legend.innerHTML = rows.map(r =>
      `<div class="mix-row" data-k="${r.key}">`
      + `<span class="mix-dot" style="background:${mixColor(r.key)}"></span>`
      + `<span>${mixLabel(r.key)}</span><b>0%</b></div>`).join('');
  }
  const segs = bar.children, legs = legend.children;
  for(let i=0;i<rows.length;i++){
    const r = rows[i];
    if(segs[i]) segs[i].style.width = (r.pct*100).toFixed(2)+'%';
    const row = legs[i];
    if(!row) continue;
    row.classList.toggle('idle', r.mwh <= 0);
    row.lastElementChild.textContent = Math.round(r.pct*100)+'%';
    row.title = `${MIX_LONG[r.key]||mixLabel(r.key)} — ${fmtMWh(r.mwh)} of ${fmtMWh(total)} right now`;
  }
}
/* Renewable share of the energy delivered SO FAR THIS YEAR — the running
   version of the number yearEnd() grades the target against. Early in a year
   the integrator has barely any energy in it and the ratio is dominated by
   whatever midnight looked like, so fall back to the live share until enough of
   the year has accumulated to mean anything. */
/* Named to the same breakpoints getSolarMult() interpolates between, so the
   label never disagrees with what the sun is actually doing. */
/* Named off the same constants as the curve, as fractions of daylight rather
   than absolute times, so lengthening the day moves the labels with it instead
   of leaving 'Dusk' announcing itself two hours before sunset. */
function phaseOfDay(t){
  if(t <= DAY_START || t >= DAY_END) return 'Night';
  if(t < DAY_START + DAWN) return 'Dawn';
  if(t > DAY_END - DUSK)   return 'Dusk';
  const p = (t - DAY_START - DAWN) / ((DAY_END - DUSK) - (DAY_START + DAWN));
  return p < 0.30 ? 'Morning' : p < 0.62 ? 'Midday' : 'Afternoon';
}
function ytdRenewShare(){
  if(S.yrHours > 0.04 && S.yrGen > 0) return S.yrRenew/S.yrGen;
  /* Before the year has enough hours in it to average, fall back to the share
     across a WHOLE day -- the figure the city card quotes -- not to whatever
     the meter reads at this instant. Reno's card promised 35% and the sidebar
     said 25% the moment you arrived, because the instant in question was
     midnight and the city is a quarter solar. */
  return S.renewStart != null ? S.renewStart : S.renewPct;
}

function updateHUD(){
  document.getElementById('hud-year').textContent=S.year;
  document.getElementById('hud-budget').textContent = S.city.sandbox ? '∞' : fmtMoney(S.budget);
  document.getElementById('hud-budget').style.color = S.budget<0?'var(--red)':'';
  syncAffordability();     // a card must never claim you cannot afford it
  { const el = document.getElementById('hud-budget-rate');
    const r = S.netRate || 0;
    // annualised, because that is the unit every cost in the game is quoted in
    el.textContent = S.city.sandbox ? '' :
      (r>=0?'+':'−') + fmtMoney(Math.abs(r)).replace('−','') + '/yr';
    el.className = S.city.sandbox ? '' : (r>=0 ? 'good' : 'bad'); }
  /* The bar FILL carries the state through its colour. The old stylesheet put a
     red-amber-green gradient inside the fill, which meant a nearly-empty morale
     bar still ended in green and read as healthy at a glance — the opposite of
     what it was reporting. */
  const mn=Math.round(S.morale);
  document.getElementById('hud-morale-num').textContent=mn+'%';
  const mf=document.getElementById('hud-morale-fill');
  mf.style.width=mn+'%';
  mf.style.background = mn<25 ? 'var(--red)' : mn<50 ? 'var(--amber)' : 'var(--green)';
  /* Say what is moving it. A bar that falls every year with no stated cause
     reads as the game punishing you arbitrarily; naming the pressure turns it
     into something you can act on, and the three causes map exactly onto the
     three levers (the rate slider, building enough firm capacity, and where you
     put the fossil plants). */
  { const why=document.getElementById('hud-morale-why');
    const w=S.moraleWhy, up=S.moraleTrend>0;
    why.textContent = w ? (up?'▲ ':'▼ ')+w : '';
    why.className = w ? (up?'good':'bad') : '';
    const stalled = mn < MORALE_STALL;
    document.getElementById('hud-morale-num').className = stalled ? 'bad' : '';
    why.title = stalled ? 'Growth has stalled: nobody is moving in while morale is this low.' : ''; }
  /* Two renewable readouts, because they answer different questions and
     conflating them was actively misleading. The TARGET is defined against the
     energy actually delivered across a whole year, so that year-to-date share is
     the primary meter and the one coloured against the target. The live
     instantaneous share is what the sky and the plants on the map are doing
     right now — it swings to near zero every night on a solar-heavy grid, which
     is the lesson, but it is not what you are graded on. */
  const rTarget=Math.round(S.city.target*100);
  const rp=Math.round(ytdRenewShare()*100);
  document.getElementById('hud-renew-num').textContent=rp+'%';
  const rf=document.getElementById('hud-renew-fill');
  rf.style.width=rp+'%';
  rf.style.background = rp>=rTarget ? 'var(--green)' : rp>=rTarget*0.6 ? 'var(--amber)' : 'var(--text-3)';
  const lv=Math.round(S.renewPct*100);
  document.getElementById('hud-renew-live').textContent=lv+'%';
  document.getElementById('hud-renew-live-fill').style.width=lv+'%';
  // show progress toward the hold requirement, not just the raw target
  const tgt=document.getElementById('hud-target');
  /* The win is "hold the target for WIN_HOLD_YEARS blackout-free years", and
     the only place that was ever written down was a source comment. A player
     who read "60% by Yr 15" and hit 67% had every reason to feel cheated. */
  tgt.textContent = S.targetHeldYears>0
    ? `held ${S.targetHeldYears}/${WIN_HOLD_YEARS} clean yrs at ${Math.round(S.city.target*100)}%`
    : `${Math.round(S.city.target*100)}% by Yr ${S.city.year_target}, held ${WIN_HOLD_YEARS} clean yrs`;
  tgt.style.color = S.targetHeldYears>0 ? 'var(--green)' : '';
  document.getElementById('hud-supply').textContent=fmtMWh(S.gen);
  document.getElementById('hud-demand').textContent=fmtMWh(S.demand);
  const margin=S.gen-S.demand;
  const me=document.getElementById('hud-margin');
  me.textContent=(margin>=0?'+':'−')+fmtMWh(Math.abs(margin));
  me.style.color = margin>=0?'var(--green)':'var(--red)';
  document.getElementById('hud-co2').textContent=fmtTons(S.co2);
  // day/night dial: position in the year IS position in the day
  { const t=yearPhase(S);
    document.getElementById('hud-clock-mark').style.left=(t*100).toFixed(1)+'%';
    document.getElementById('hud-clock-label').textContent = phaseOfDay(t); }
  // battery state-of-charge meter (only when storage is built)
  const bwrap=document.getElementById('hud-battery-wrap');
  if(S.batteryStore>0){
    bwrap.style.display='';
    const pct=Math.round(S.batterySoC*100);
    document.getElementById('hud-battery-num').textContent=pct+'%';
    document.getElementById('hud-battery-fill').style.width=pct+'%';
  } else bwrap.style.display='none';
  renderMix();
  document.getElementById('blackout-warn').classList.toggle('hidden', !S.blackout);
}

let _logId=0;
function log(msg, cls){
  /* Repeats collapse into a count. Clicking a plant you cannot afford three
     times used to push three identical lines, which buried the year summary
     under its own error message. */
  const head = S.log[0];
  if(head && head.msg === msg){ head.n = (head.n || 1) + 1; }
  else {
    S.log.unshift({msg,cls,id:_logId++});
    if(S.log.length>5) S.log.pop();
  }
  const el=document.getElementById('event-log');
  el.innerHTML=S.log.map(l=>`<div class="log-item frame-panel ${l.cls||''}">${l.msg}`
    + (l.n>1?` <b class="log-x">x${l.n}</b>`:'') + `</div>`).join('');
}

/* Switch the bottom bar. Named rather than inlined in the click handler
   because Escape has to leave the Demolish tab as well as the demolish mode,
   and two copies of this is how the tab strip and the actual mode drift apart. */
function setTab(name){
  if(!S) return;
  S.tab = name;
  document.querySelectorAll('.tab').forEach(x=>{
    const on = x.dataset.tab===name;
    x.classList.toggle('active', on);
    x.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  if(name==='demolish') S.placeMode='demolish';
  else if(S.placeMode==='demolish') S.placeMode=null;
  updatePlaceHint(); refreshBuildMenu();
}

/* ----------------------------- BUILD MENU ------------------------------ */
function refreshBuildMenu(){
  const wrap=document.getElementById('build-items');
  wrap.innerHTML='';
  /* The policy list wraps into rows and scrolls vertically, and the bar grows
     to hold two of those rows -- see style.css. The map has to be told, because
     nothing fires a window resize when a CSS grid row changes size. */
  wrap.classList.toggle('policies', S.tab==='policies');
  const wasOpen = document.body.classList.contains('policies-open');
  const isOpen = S.tab==='policies';
  document.body.classList.toggle('policies-open', isOpen);
  if(wasOpen !== isOpen && S && !S.over) resize();
  if(S.tab==='policies'){ renderPolicies(wrap); return; }
  if(S.tab==='demolish'){
    wrap.innerHTML=`<div class="build-card frame-panel" style="cursor:default"><div class="bc-name">Demolish mode</div>
      <div class="bc-line">Click any building on the map to remove it. Plants cost 20% of build price to decommission.</div></div>`;
    return;
  }
  const cat=S.tab; // renewable | fossil
  for(const key in PLANTS){
    const p=PLANTS[key];
    if(p.cat!==cat) continue;
    const locked = p.locked && !S.nuclearUnlocked;
    const cantAfford = S.budget<p.build && !S.dev.freeBuild;
    const card=document.createElement('button');
    card.type='button';
    card.className='build-card frame-panel'+(S.placeMode===key?' selected':'')+((locked||cantAfford)?' disabled':'');
    card.setAttribute('aria-pressed', S.placeMode===key?'true':'false');
    /* Delivered energy and price per megawatt-hour, not nameplate: it takes a
       lot of play to work out on your own that a $26M solar farm and a $22M
       wind farm are within a few dollars a megawatt-hour of each other and that
       the real choice between them is what happens at midnight. The card says
       so outright. */
    const sh = shapeOf(p);
    const delivered = deliveredMWh(p, S.city);
    const perMWh = costPerMWh(p, S.city);
    const size = p.upgrade ? 'house upgrade' : `${p.size}×${p.size}`;
    const rate = perMWh>0 ? `$${perMWh.toFixed(0)}/MWh` : `stores ${fmtMWh(p.store)}`;
    let lines = delivered>0 ? `${fmtMWh(delivered)}/yr delivered` : (p.store?'no output of its own':'');
    let cost2 = p.fuel>0 ? `fuel ~${fmtMoney(p.fuel*S.fuelMult)}/yr` : `op ${fmtMoney(p.op)}/yr`;
    if(p.co2>0) cost2 += ` · CO₂ ${fmtTons(p.co2)}/yr`;
    let windy = (p.wind && S.city.windMult!==1)
      ? ` · ${S.city.windMult>1?'+':''}${Math.round((S.city.windMult-1)*100)}% here` : '';
    if(p.solar && S.city.solarMult!==1)
      windy = ` · ${S.city.solarMult>1?'+':''}${Math.round((S.city.solarMult-1)*100)}% here`;
    card.innerHTML=`<div class="bc-top"><span class="bc-swatch" style="background:${p.color}"></span>
      <span class="bc-name">${p.name}</span>${locked?'<span class="bc-lock">locked</span>':''}</div>
      <div class="bc-cost">${fmtMoney(p.build)} <span class="bc-rate">${rate}</span></div>
      <div class="bc-line">${lines} · ${size}${windy}</div>
      <div class="bc-shape sh-${sh.cls}">${sh.label} — ${sh.night}</div>
      <div class="bc-line">${cost2}</div>
      ${p.blurb?`<div class="bc-desc">${p.blurb}</div>`:''}`;
    // A locked card used to be a dead click with no explanation. Say why.
    /* Affordability is re-read at CLICK time, not captured when the card was
       drawn. Money accrues every frame now, so a card built while you were
       broke stayed dead for the rest of the game -- I played to year seven with
       $338M in the bank and a greyed-out $26M solar farm that refused to be
       selected. syncAffordability() below keeps the LOOK in step; this keeps
       the behaviour in step. */
    card.dataset.plant = key;
    card.onclick=()=>{
      if(locked){ log(`${p.name} is locked — pass the Nuclear Approval policy to unlock it.`,'warn'); return; }
      if(S.budget < p.build && !S.dev.freeBuild){
        log(`${p.name} costs ${fmtMoney(p.build)}; you have ${fmtMoney(S.budget)}.`,'bad'); return; }
      S.placeMode = S.placeMode===key?null:key; updatePlaceHint(); refreshBuildMenu();
    };
    card.title = locked ? `Locked — pass the Nuclear Approval policy first`
               : cantAfford ? `Costs ${fmtMoney(p.build)} — over budget`
               : `${p.name} — ${fmtMoney(p.build)} to build`;
    wrap.appendChild(card);
  }
}
function renderPolicies(wrap){
  for(const pol of POLICIES){
    const passed=S.policies.has(pol.id);
    const card=document.createElement('div');
    card.className='build-card policy-card frame-panel';
    card.title=`${pol.name}\n\n${pol.desc}`;   // full text — the card clamps it to 2 lines
    const ann = pol.id==='carbon'?`+${fmtMoney(10e6)}/yr`:(pol.annual?`−${fmtMoney(Math.abs(pol.annual))}/yr`:'one-time');
    const eff = [];
    if(pol.demand) eff.push(`${pol.demand>0?'+':''}${Math.round(pol.demand*100)}% demand`);
    if(pol.morale) eff.push(`${pol.morale>0?'+':''}${pol.morale} morale`);
    card.innerHTML=`<div class="bc-name">${pol.name}</div>
      <div class="pc-meta"><span class="policy-tag tag-${pol.tag}">${TAG_LABEL[pol.tag]||pol.tag}</span>
      <span>${pol.cost>0?fmtMoney(pol.cost):'Free'} · ${ann}</span></div>
      ${eff.length?`<div class="bc-line bc-eff">${eff.join(' · ')}</div>`:''}
      <div class="bc-desc">${pol.desc}</div>`;
    const btn=document.createElement('button');
    btn.className='pass-btn frame-btn'+(passed?' active':'');
    btn.textContent=passed?'✓ Active':'Pass';
    btn.disabled=passed || (S.budget<pol.cost && !S.dev.freeBuild);
    btn.onclick=()=>passPolicy(pol);
    card.appendChild(btn);
    wrap.appendChild(card);
  }
}
function updatePlaceHint(){
  const hint=document.getElementById('place-hint');
  if(S.placeMode==='demolish'){ hint.textContent='Click a building to demolish'; hint.classList.remove('hidden'); canvas.classList.add('placing'); }
  else if(S.placeMode && PLANTS[S.placeMode].upgrade){ hint.textContent='Installing '+PLANTS[S.placeMode].name+' — click an existing house (Esc to cancel)';
    hint.classList.remove('hidden'); canvas.classList.add('placing'); }
  else if(S.placeMode){ hint.textContent='Placing '+PLANTS[S.placeMode].name+' — click a valid tile (Esc to cancel)';
    hint.classList.remove('hidden'); canvas.classList.add('placing'); }
  else { hint.classList.add('hidden'); canvas.classList.remove('placing'); }
}

/* ----------------------------- INPUT ----------------------------------- */
let panFromKeys=null, autoPaused=false;

function setSpeed(sp){
  if(!S) return;
  S.paused = sp===0;
  if(sp>0) S.speed=sp;
  autoPaused=false;
  syncSpeedButtons(sp);
}
function syncSpeedButtons(sp){
  document.querySelectorAll('.spd').forEach(x=>{
    const on = +x.dataset.speed===sp;
    x.classList.toggle('active',on);
    x.setAttribute('aria-pressed', on?'true':'false');
  });
}
function zoomCenter(f){
  R3D.zoomAt(canvas.clientWidth/2, canvas.clientHeight/2, f);
}

function setupInput(){
  /* ---- Pointer input.
     This replaces the old mouse-only handling, which had four separate faults:
       * dragMoved was set from the delta of a SINGLE mousemove, so a slow drag
         panned the map while every step stayed under the 3px threshold — and
         then spent money placing a building when the button came up.
       * mouseup was bound to window and read e.offsetX, which is relative to
         whatever element is under the cursor. Releasing over the HUD placed a
         building at a wildly wrong tile.
       * mouseup did not check e.button, so right- and middle-click both built.
       * there was no touch handling at all, so the game was unplayable on a
         tablet or touchscreen laptop.
     Pointer events cover mouse, touch and pen at once; pointer capture keeps
     every coordinate in the canvas' own space until the gesture ends. */
  const DRAG_SLOP = 5;                    // px of total travel that still counts as a click
  const pointers = new Map();             // active pointers, for pinch-zoom
  let dragId=null, dragMoved=false, lastX=0, lastY=0, startX=0, startY=0, pinchDist=0;

  const local = e => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  canvas.addEventListener('pointerdown', e=>{
    const p = local(e);
    pointers.set(e.pointerId, p);
    if(pointers.size===2){                // second finger down: start a pinch
      const [a,b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x-b.x, a.y-b.y);
      dragId = null;                      // cancel the pan/click gesture
      return;
    }
    if(pointers.size>2 || e.button!==0) return;   // only the primary button builds
    dragId = e.pointerId; dragMoved = false;
    startX = lastX = p.x; startY = lastY = p.y;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', e=>{
    const p = local(e);
    if(pointers.has(e.pointerId)) pointers.set(e.pointerId, p);

    if(pointers.size===2){                // pinch to zoom
      const [a,b] = [...pointers.values()];
      const d = Math.hypot(a.x-b.x, a.y-b.y);
      if(pinchDist>0 && d>0){
        R3D.zoomAt((a.x+b.x)/2, (a.y+b.y)/2, d/pinchDist);
        pinchDist = d;
      }
      return;
    }
    if(e.pointerId===dragId){
      // measure travel from the ORIGIN, not from the previous event, so a slow
      // drag is still recognised as a drag
      if(Math.hypot(p.x-startX, p.y-startY) > DRAG_SLOP){
        dragMoved = true; canvas.classList.add('grabbing');
      }
      /* Pan only once the gesture has been recognised as a drag. This used to
         run unconditionally, so the two or three pixels of hand-jitter in an
         ordinary click slid the map under the cursor every single time you
         placed a building. */
      if(dragMoved){ R3D.pan(lastX, lastY, p.x, p.y); }
      lastX = p.x; lastY = p.y;
      S.hover = screenToTile(p.x, p.y);
    } else if(dragId===null){
      S.hover = screenToTile(p.x, p.y);
    }
    S.hoverPx = p;               // the inspect tooltip follows the cursor
  });

  const endPointer = e=>{
    const wasDrag = e.pointerId===dragId;
    pointers.delete(e.pointerId);
    if(pointers.size<2) pinchDist = 0;
    if(!wasDrag) return;
    dragId = null;
    canvas.classList.remove('grabbing');
    try { canvas.releasePointerCapture(e.pointerId); } catch(err){}
    if(e.type==='pointercancel' || dragMoved) return;   // a pan is not a click
    if(e.button!==0 && e.pointerType==='mouse') return;
    const p = local(e);
    const tile = screenToTile(p.x, p.y);
    if(tile && S && S.placeMode) tryPlace(tile);
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  // the highlight used to stick on the last hovered tile after leaving the map
  canvas.addEventListener('pointerleave', ()=>{ if(dragId===null && S){ S.hover=null; S.hoverPx=null; } });
  // right-click is a camera gesture here, not a context menu
  canvas.addEventListener('contextmenu', e=>e.preventDefault());

  /* The minimap is a control, not a picture: click or drag anywhere on it to
     put the camera there. Pointer capture means a drag that leaves the canvas
     keeps steering instead of stopping at the edge. */
  {
    const jump = e => {
      if(!S) return;
      const r = mini.getBoundingClientRect();
      const cell = Math.min(mini.width, mini.height) / GRID;
      const col = ((e.clientX - r.left) / r.width  * mini.width)  / cell;
      const row = ((e.clientY - r.top)  / r.height * mini.height) / cell;
      if(col<0 || row<0 || col>=GRID || row>=GRID) return;
      R3D.lookAtTile(col, row);
    };
    let miniDrag = false;
    mini.addEventListener('pointerdown', e=>{
      miniDrag = true; mini.setPointerCapture(e.pointerId); jump(e); e.preventDefault();
    });
    mini.addEventListener('pointermove', e=>{ if(miniDrag) jump(e); });
    const stop = e=>{ miniDrag=false; try{ mini.releasePointerCapture(e.pointerId); }catch(err){} };
    mini.addEventListener('pointerup', stop);
    mini.addEventListener('pointercancel', stop);
  }

  canvas.addEventListener('wheel',e=>{
    e.preventDefault();
    const p = local(e);
    R3D.zoomAt(p.x, p.y, e.deltaY<0?1.12:0.89);
  },{passive:false});
  /* ---- keyboard: the map was mouse-only, so a trackpad-less or keyboard-only
     player could not move the camera at all. Arrows/WASD pan, +/- zoom,
     0-4 set speed, Tab-order handled by the build cards being real buttons. */
  const held=new Set();
  const PAN_KEYS={ arrowup:[0,-1], w:[0,-1], arrowdown:[0,1], s:[0,1],
                   arrowleft:[-1,0], a:[-1,0], arrowright:[1,0], d:[1,0] };
  const typing = e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  window.addEventListener('keydown',e=>{
    if(typing(e)) return;
    const k=e.key.toLowerCase();
    // ` / ~ toggles developer mode, and works with no game running
    if(k==='`'||k==='~'){ e.preventDefault(); toggleDev(); return; }
    /* Everything below needs a live game. Escape used to be handled ABOVE this
       guard, so pressing it on the title screen threw on `S.placeMode` -- once
       per keypress, before the player had even chosen a city. */
    if(!S || S.over) return;
    if(e.key==='Escape'){
      /* Leaving Demolish selected in the tab strip after Esc had turned the
         mode off left the interface claiming a mode the game was no longer in. */
      if(S.tab==='demolish') setTab('renewable');
      S.placeMode=null; updatePlaceHint(); refreshBuildMenu(); return;
    }
    if(PAN_KEYS[k]){ held.add(k); e.preventDefault(); return; }
    if(k==='='||k==='+'){ e.preventDefault(); zoomCenter(1.15); return; }
    if(k==='-'||k==='_'){ e.preventDefault(); zoomCenter(0.87); return; }
    if(k==='c'){ e.preventDefault(); R3D.centerOn(); return; }
    if('01234'.includes(k) && !e.ctrlKey && !e.metaKey){
      e.preventDefault();
      // 0/1/2/4 are the four speeds; 3 is accepted as a synonym for 4 because
      // it is between them on the keyboard and people reach for it
      const sp = k==='3' ? 4 : +k;
      setSpeed(sp);
    }
  });
  window.addEventListener('keyup',e=>held.delete(e.key.toLowerCase()));
  window.addEventListener('blur',()=>held.clear());
  // drain the held-key set each frame from the main loop
  panFromKeys=(dt)=>{
    if(!held.size) return;
    let dx=0,dy=0;
    for(const k of held){ const v=PAN_KEYS[k]; if(v){ dx+=v[0]; dy+=v[1]; } }
    if(!dx&&!dy) return;
    const speed=520*dt;                        // px/sec of screen movement
    const cx=canvas.clientWidth/2, cy=canvas.clientHeight/2;
    R3D.pan(cx, cy, cx-dx*speed, cy-dy*speed);
  };

  /* ---- pause when the tab is hidden. The sim runs on requestAnimationFrame,
     which browsers throttle but do not always stop; leaving the tab could let
     years tick by (and the city black out) while the player was away. */
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      saveGame();
      if(S && !S.over && !S.paused){ S.paused=true; autoPaused=true;
        syncSpeedButtons(0); log('Paused — tab lost focus.','warn'); }
    } else if(autoPaused){ autoPaused=false; S.paused=false; syncSpeedButtons(S.speed); }
  });
  window.addEventListener('pagehide', saveGame);   // covers refresh and tab close

  // tabs
  document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>setTab(t.dataset.tab));
  // speed
  document.querySelectorAll('.spd').forEach(b=>b.onclick=()=>setSpeed(+b.dataset.speed));
  // price slider
  const slider=document.getElementById('price-slider');
  slider.oninput=()=>{ S.price=+slider.value/100;
    document.getElementById('price-val').textContent='$'+S.price.toFixed(2);
    saveSoon(); };
}

/* ----------------------------- SCREENS --------------------------------- */
function buildCityCards(){
  const wrap=document.getElementById('city-cards');
  wrap.innerHTML='';
  // resume card first, when there is a campaign in progress
  const save=readSave();
  if(save){
    const c=CITIES[save.city];
    const card=document.createElement('div');
    card.className='city-card resume-card frame-panel';
    card.tabIndex=0;
    card.innerHTML=`<div class="resume-tag">In progress</div>
      <h3>Continue</h3><div class="sub">${c.name}</div>
      <div class="stat"><span>Year</span><b>${save.year} of ${c.year_target}</b></div>
      <div class="stat"><span>Budget</span><b>$${(save.budget/1e6).toFixed(0)}M</b></div>
      <div class="stat"><span>Morale</span><b>${Math.round(save.morale)}%</b></div>
      <div class="stat"><span>Saved</span><b>${timeAgo(save.savedAt)}</b></div>
      <div class="difficulty">▶ Resume this campaign</div>`;
    const go=()=>resumeGame(save);
    card.onclick=go;
    card.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); go(); } };
    wrap.appendChild(card);
  }
  for(const key in CITIES){
    const c=CITIES[key];
    const rp=Math.round(rawRenewPct(c)*100);
    const card=document.createElement('div');
    card.className='city-card frame-panel';
    card.tabIndex=0;
    card.setAttribute('role','button');
    card.setAttribute('aria-label',
      `Play ${c.name}. Starts at ${rp}% renewable, goal ${Math.round(c.target*100)}% by year ${c.year_target}.`);
    card.innerHTML = c.sandbox
      ? `<div class="resume-tag sandbox-tag">Sandbox</div>
         <h3>${c.name}</h3><div class="sub">${c.sub}</div>
         <div class="stat"><span>Terrain</span><b>Open, 40×40</b></div>
         <div class="stat"><span>Budget</span><b>Unlimited</b></div>
         <div class="stat"><span>Build cost</span><b>Free</b></div>
         <div class="stat"><span>Fail states</span><b>None</b></div>
         <div class="difficulty">▶ Free play &amp; testing</div>`
      : `<h3>${c.name}</h3><div class="sub">${c.sub}</div>
      <div class="stat"><span>Start renewable</span><b>${rp}%</b></div>
      <div class="stat"><span>Goal</span><b>${Math.round(c.target*100)}% / Yr ${c.year_target}</b></div>
      <div class="stat"><span>Hold it</span><b>${WIN_HOLD_YEARS} clean years</b></div>
      <div class="stat"><span>Elec. rate</span><b>$${c.baseline.toFixed(2)}/kWh</b></div>
      <div class="stat"><span>Budget</span><b>$${(c.budget/1e6).toFixed(0)}M</b></div>
      <div class="difficulty">${stars(DIFFICULTY[key].n)} ${DIFFICULTY[key].label}</div>`;
    if(c.sandbox) card.classList.add('sandbox-card');
    card.onclick=()=>startGame(key);
    card.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); startGame(key); } };
    wrap.appendChild(card);
  }
}
function timeAgo(ts){
  if(!ts) return 'earlier';
  const m=Math.round((Date.now()-ts)/60000);
  if(m<1) return 'just now';
  if(m<60) return `${m} min ago`;
  const h=Math.round(m/60);
  if(h<24) return `${h} hr ago`;
  return `${Math.round(h/24)} d ago`;
}
// Filled/empty stars as styled spans, so the rating does not depend on the font
// having a distinct hollow-star glyph.
/* Difficulty pips. Drawn as CSS blocks rather than a star glyph: the generated
   pixel face is rasterised from a source that has no star, so U+2605 came out
   as an empty box. A filled square is also just a better shape at this size —
   a star is mush once it is nine pixels tall. */
function stars(n){
  let out='';
  for(let i=1;i<=3;i++) out += `<span class="pip${i<=n?' on':''}"></span>`;
  return out;
}
// Starting renewable share advertised on the card. This has to mirror
// recalcGeneration()'s nameplate maths — including the city's solar and wind
// multipliers — or the card promises one number and the HUD shows another a
// second later (LA was off by 4 points).
/* Mean of getSolarMult() over a full cycle: it is zero until 0.05, ramps to
   full by 0.15, holds to 0.45, ramps back to zero by 0.55, and is zero after.
   The two ramps average a half over 0.10 each and the plateau runs 0.30, so
   0.05 + 0.30 + 0.05. Written as a constant rather than integrated at runtime
   because it is a property of that curve, and if the curve changes this has to
   be revisited deliberately. */

/* The renewable share a city starts with, measured the way the target is: as a
   share of the energy DELIVERED across a day, not of nameplate capacity.

   The two differ by a lot. Nameplate counts a solar farm at full output at
   midnight, which is exactly the accounting error the simulation was rewritten
   to stop making — so advertising "39% renewable" on the LA card and then
   opening the game on a meter reading 27% made the interface look broken when
   it was the card that was wrong. */
function rawRenewPct(c){
  let tot=0,ren=0;
  for(const s in c.generation){
    let v=c.generation[s];
    if(s==='solar') v*=c.solarMult*SOLAR_DUTY; else if(s==='wind') v*=c.windMult;
    tot+=v; if(RENEW_SOURCES.has(s)) ren+=v;
  }
  return tot>0?ren/tot:0;
}

function startGame(key){
  enterGame(newState(key));
  log(`Welcome to ${S.city.name}. Goal: ${Math.round(S.city.target*100)}% renewable by Year ${S.city.year_target} — `
     +`and hold it for ${WIN_HOLD_YEARS} straight years with no blackouts.`,'good');
}
function resumeGame(save){
  enterGame(restoreState(save));
  log(`Resumed ${S.city.name} at Year ${S.year}. `
     +`${Math.round(S.renewPct*100)}% renewable, target ${Math.round(S.city.target*100)}% by Year ${S.city.year_target}.`,'good');
}
// shared screen/HUD setup for both a new campaign and a resumed one
function enterGame(state){
  S=state;
  document.getElementById('select-screen').classList.add('hidden');
  document.getElementById('game-screen').classList.remove('hidden');
  document.getElementById('end-overlay').classList.add('hidden');
  document.getElementById('tb-city').textContent=S.city.name;
  document.getElementById('price-slider').value=Math.round(S.price*100);
  document.getElementById('price-val').textContent='$'+S.price.toFixed(2);
  document.getElementById('price-base').textContent='per kWh · baseline $'+S.city.baseline.toFixed(2);
  S.tab='renewable';
  document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('active',x.dataset.tab==='renewable'));
  autoPaused=false; syncSpeedButtons(S.paused?0:(S.speed||1));
  resize();
  R3D.buildWorld(S, GRID);   // build the 3D world (terrain, decorations, buildings)
  R3D.setSmog(S);            // a resumed save can start with poisoned ground
  refreshBuildMenu();
  devSync();                 // reflect this city's defaults into the dev panel
}

function resize(){
  const wrap=document.getElementById('map-wrap');
  R3D.resize(wrap.clientWidth, wrap.clientHeight);
}

/* ============================== DEV PANEL ==============================
   A self-contained cheat/sandbox overlay. Toggle with the ` (backtick) key
   or the ⚙ button. All controls drive the same simulation knobs the game
   uses (S.budget, S.homeRate, S.dcRate, S.morale, S.dev.*), so everything
   stays consistent with the normal rules.                                */
let devOpen=false, devBuilt=false;
// the sandbox gear is opt-in: ?dev in the URL. The ` shortcut works regardless.
const DEV_VISIBLE = new URLSearchParams(location.search).has('dev');
const DEV_TOGGLES = [
  ['noBankrupt',   'No bankruptcy'],
  ['freeBuild',    'Free builds & policies'],
  ['freezeMorale', 'Freeze morale'],
  ['dcFreeze',     'Freeze data-center rate'],
  ['homeFreeze',   'Freeze housing rate'],
];
function buildDevPanel(){
  if(devBuilt) return;
  const style=document.createElement('style');
  style.textContent=`
  #dev-fab{ position:fixed; left:12px; bottom:12px; z-index:50; width:38px; height:38px;
    border-radius:9px; border:1px solid #3a4a66; background:#161c28cc; color:#9fb4d6;
    font-size:18px; cursor:pointer; backdrop-filter:blur(3px); }
  #dev-fab:hover{ color:#fff; border-color:#5b8fb9; }
  #dev-panel{ position:fixed; top:60px; right:14px; z-index:51; width:280px; max-height:84vh;
    overflow-y:auto; background:#0f1420f2; border:1px solid #2b3b58; border-radius:12px;
    color:#dce4f0; font:12px/1.4 system-ui,sans-serif; padding:12px 14px 16px;
    box-shadow:0 10px 40px #000a; }
  #dev-panel.hidden{ display:none; }
  #dev-panel h3{ margin:0 0 4px; font-size:14px; color:#7fd1ff; letter-spacing:.5px; }
  #dev-panel .dev-hint{ color:#7388a4; font-size:10.5px; margin-bottom:10px; }
  #dev-panel .dev-sec{ border-top:1px solid #212b40; padding:9px 0 4px; }
  #dev-panel .dev-sec:first-of-type{ border-top:0; }
  #dev-panel label.dev-row{ display:flex; align-items:center; gap:7px; margin:5px 0; cursor:pointer; }
  #dev-panel .dev-val{ color:#ffd96b; font-weight:700; }
  #dev-panel .dev-big{ font-size:15px; color:#7CFC9A; font-weight:700; }
  #dev-panel input[type=range]{ width:100%; margin:3px 0 1px; }
  #dev-panel .dev-btns{ display:flex; flex-wrap:wrap; gap:5px; margin:4px 0; }
  #dev-panel button.dev-b{ flex:1; min-width:44px; background:#1c2740; color:#cfe0f5;
    border:1px solid #34507a; border-radius:6px; padding:5px 6px; cursor:pointer; font-size:11px; }
  #dev-panel button.dev-b:hover{ background:#284070; }
  #dev-panel button.dev-b.win{ border-color:#3a7d4a; color:#9cf0b0; }
  #dev-panel button.dev-b.lose{ border-color:#7d3a3a; color:#f0a0a0; }
  #dev-panel input.dev-num{ width:74px; background:#0c121e; color:#fff; border:1px solid #34507a;
    border-radius:5px; padding:4px 6px; }
  #dev-panel .dev-mini{ color:#90a4c0; font-size:10.5px; }`;
  document.head.appendChild(style);

  // The gear is only mounted when the sandbox is explicitly requested (?dev in
  // the URL). Without it the panel still exists and the ` shortcut still opens
  // it — it just isn't advertised, so a first-time player never sees a button
  // labelled "Instant win" sitting on top of the game.
  if(DEV_VISIBLE){
    const fab=document.createElement('button');
    fab.id='dev-fab'; fab.title='Developer mode (`)'; fab.textContent='⚙';
    fab.onclick=()=>toggleDev();
    document.body.appendChild(fab);
  }

  const p=document.createElement('div');
  p.id='dev-panel'; p.className='hidden';
  p.innerHTML=`
    <h3>⚙ DEVELOPER MODE</h3>
    <div class="dev-hint">Sandbox controls · toggle with the <b>\`</b> key</div>

    <div class="dev-sec">
      <div>Budget: <span id="dev-money" class="dev-big">—</span></div>
      <div class="dev-btns">
        <button class="dev-b" data-add="50">+$50M</button>
        <button class="dev-b" data-add="500">+$500M</button>
        <button class="dev-b" data-add="5000">+$5B</button>
      </div>
      <div class="dev-btns">
        <input class="dev-num" id="dev-money-input" type="number" placeholder="$M" />
        <button class="dev-b" id="dev-money-set">Set $M</button>
      </div>
    </div>

    <div class="dev-sec" id="dev-toggle-wrap"></div>

    <div class="dev-sec">
      <label class="dev-row" style="cursor:default">Housing growth <span id="dev-home-val" class="dev-val"></span></label>
      <input type="range" id="dev-home" min="0" max="0.15" step="0.001" />
      <label class="dev-row" style="cursor:default">Data-center growth <span id="dev-dc-val" class="dev-val"></span></label>
      <input type="range" id="dev-dc" min="0" max="0.6" step="0.005" />
      <div class="dev-mini">Higher = homes / data centers appear (and demand grows) faster.</div>
      <div class="dev-btns" style="margin-top:6px">
        <button class="dev-b" id="dev-spawn-home">+ Spawn home</button>
        <button class="dev-b" id="dev-spawn-dc">+ Spawn data center</button>
      </div>
    </div>

    <div class="dev-sec">
      <label class="dev-row" style="cursor:default">Morale <span id="dev-morale-val" class="dev-val"></span></label>
      <input type="range" id="dev-morale" min="0" max="100" step="1" />
      <label class="dev-row" style="cursor:default">Time of day <span id="dev-tod-val" class="dev-val"></span></label>
      <input type="range" id="dev-tod" min="0" max="100" step="1" />
    </div>

    <div class="dev-sec">
      <div class="dev-mini">Sim speed</div>
      <div class="dev-btns">
        <button class="dev-b" data-spd="0">‖</button>
        <button class="dev-b" data-spd="1">1×</button>
        <button class="dev-b" data-spd="2">2×</button>
        <button class="dev-b" data-spd="4">4×</button>
        <button class="dev-b" data-spd="10">10×</button>
        <button class="dev-b" data-spd="30">30×</button>
      </div>
    </div>

    <div class="dev-sec">
      <div class="dev-btns">
        <button class="dev-b win" id="dev-win">🎉 Instant win</button>
        <button class="dev-b lose" id="dev-lose">💀 Instant lose</button>
      </div>
    </div>`;
  document.body.appendChild(p);

  // toggle checkboxes
  const tw=p.querySelector('#dev-toggle-wrap');
  for(const [key,label] of DEV_TOGGLES){
    const row=document.createElement('label'); row.className='dev-row';
    row.innerHTML=`<input type="checkbox" data-dev="${key}" /> ${label}`;
    tw.appendChild(row);
  }
  // also a nuclear-unlock toggle (maps to S.nuclearUnlocked, not S.dev)
  const nrow=document.createElement('label'); nrow.className='dev-row';
  nrow.innerHTML=`<input type="checkbox" id="dev-nuke" /> Unlock nuclear`;
  tw.appendChild(nrow);

  wireDevPanel(p);
  devBuilt=true;
}

function wireDevPanel(p){
  const need=fn=>{ if(!S){ return false; } fn(); return true; };
  p.querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>need(()=>{ S.budget += (+b.dataset.add)*1e6; }));
  p.querySelector('#dev-money-set').onclick=()=>need(()=>{
    const v=parseFloat(document.getElementById('dev-money-input').value);
    if(!isNaN(v)) S.budget=v*1e6;
  });
  p.querySelectorAll('[data-dev]').forEach(cb=>cb.onchange=()=>need(()=>{
    S.dev[cb.dataset.dev]=cb.checked; refreshBuildMenu();
  }));
  p.querySelector('#dev-nuke').onchange=e=>need(()=>{ S.nuclearUnlocked=e.target.checked; refreshBuildMenu(); });

  const home=p.querySelector('#dev-home');
  home.oninput=()=>need(()=>{
    S.homeRate=+home.value; S.dev.homeFreeze=true;
    const cb=p.querySelector('[data-dev="homeFreeze"]'); if(cb) cb.checked=true;
    document.getElementById('dev-home-val').textContent=(+home.value).toFixed(3);
  });
  const dc=p.querySelector('#dev-dc');
  dc.oninput=()=>need(()=>{
    S.dcRate=+dc.value; S.dev.dcFreeze=true;
    const cb=p.querySelector('[data-dev="dcFreeze"]'); if(cb) cb.checked=true;
    document.getElementById('dev-dc-val').textContent=(+dc.value).toFixed(3);
  });
  const mor=p.querySelector('#dev-morale');
  mor.oninput=()=>need(()=>{ S.morale=+mor.value; document.getElementById('dev-morale-val').textContent=Math.round(mor.value)+'%'; });
  const tod=p.querySelector('#dev-tod');
  tod.oninput=()=>need(()=>{
    // the slider is time of DAY, and the clock is offset from the year by
    // DAY_PHASE, so the offset has to come back out when writing it
    const frac=(+tod.value)/100;
    S.time=(S.year-1)*YEAR_SECONDS + (((frac - DAY_PHASE) % 1 + 1) % 1)*YEAR_SECONDS;
    document.getElementById('dev-tod-val').textContent=Math.round(frac*100)+'%';
  });

  p.querySelectorAll('[data-spd]').forEach(b=>b.onclick=()=>need(()=>setSpeed(+b.dataset.spd)));
  p.querySelector('#dev-spawn-home').onclick=()=>need(devSpawnHome);
  p.querySelector('#dev-spawn-dc').onclick=()=>need(devSpawnDC);
  p.querySelector('#dev-win').onclick=()=>need(()=>{ S.won=true; gameOver(true, S.city.win, true); });
  p.querySelector('#dev-lose').onclick=()=>need(()=>gameOver(false,'Developer ended the game.', true));
}

// reflect current state into the controls (called on open / new game)
function devSync(){
  if(!devBuilt || !S) return;
  document.getElementById('dev-home').value=S.homeRate;
  document.getElementById('dev-home-val').textContent=S.homeRate.toFixed(3);
  document.getElementById('dev-dc').value=S.dcRate;
  document.getElementById('dev-dc-val').textContent=S.dcRate.toFixed(3);
  document.getElementById('dev-morale').value=S.morale;
  document.getElementById('dev-morale-val').textContent=Math.round(S.morale)+'%';
  const frac=yearPhase(S);
  document.getElementById('dev-tod').value=Math.round(frac*100);
  document.getElementById('dev-tod-val').textContent=Math.round(frac*100)+'%';
  document.getElementById('dev-nuke').checked=!!S.nuclearUnlocked;
  document.querySelectorAll('[data-dev]').forEach(cb=>cb.checked=!!S.dev[cb.dataset.dev]);
}

// live readouts that the sim keeps changing (don't fight slider drags)
function devTick(){
  if(!devOpen || !S) return;
  document.getElementById('dev-money').textContent=fmtMoney(S.budget);
  if(document.activeElement!==document.getElementById('dev-tod')){
    const frac=yearPhase(S);
    document.getElementById('dev-tod').value=Math.round(frac*100);
    document.getElementById('dev-tod-val').textContent=Math.round(frac*100)+'%';
  }
  if(!S.dev.freezeMorale && document.activeElement!==document.getElementById('dev-morale')){
    document.getElementById('dev-morale').value=S.morale;
    document.getElementById('dev-morale-val').textContent=Math.round(S.morale)+'%';
  }
}

function toggleDev(force){
  buildDevPanel();
  devOpen = force!=null ? force : !devOpen;
  document.getElementById('dev-panel').classList.toggle('hidden', !devOpen);
  if(devOpen) devSync();
}

function devSpawnHome(){
  const spot=findZonedSpot(S,{size:1,tiles:['suburban','urban-medium','urban-dense','grass']},'house');
  if(!spot){ log('No open tile to spawn a home.','warn'); return; }
  placeBuildingObj(S,spot.col,spot.row,houseKindFor(S,spot.col,spot.row),null); S.homeSprites++;
}
function devSpawnDC(){
  const spot=findZonedSpot(S,{size:3,tiles:['industrial','grass','suburban']},'dc');
  if(!spot){ log('No 3×3 open area to spawn a data center.','warn'); return; }
  placeBuildingObj(S,spot.col,spot.row,'datacenter',null); S.dcSprites++;
  log('Developer spawned a data center.','warn');
}

/* ----------------------------- MAIN LOOP ------------------------------- */
let lastT=0;
function loop(ts){
  const dt=Math.min(0.05,(ts-lastT)/1000)||0; lastT=ts;
  if(S && !document.getElementById('game-screen').classList.contains('hidden')){
    if(panFromKeys) panFromKeys(dt);
    update(dt);
    render(dt);
    renderMini();
    updateHUD();
    devTick();
  }
  requestAnimationFrame(loop);
}

/* ----------------------------- BOOT ------------------------------------ */
window.addEventListener('DOMContentLoaded',()=>{
  canvas=document.getElementById('map');
  mini=document.getElementById('minimap'); mctx=mini.getContext('2d');
  R3D.init(canvas, document.getElementById('map-tint'));
  buildCityCards();
  setupInput();
  buildDevPanel();
  window.addEventListener('resize',()=>{ if(S) resize(); });
  document.getElementById('end-btn').onclick=()=>{
    document.getElementById('game-screen').classList.add('hidden');
    document.getElementById('end-overlay').classList.add('hidden');
    document.getElementById('select-screen').classList.remove('hidden');
    S=null;
    buildCityCards();          // drop the resume card for the finished campaign
  };
  requestAnimationFrame(loop);
  // debug/screenshot hooks: ?city=reno&t=4 jumps straight into a game
  /* Debug hooks, and therefore untrusted input -- these end up in shared links.
     A negative or absurd ?t used to be written straight into S.time, which
     fired DEADLINE MISSED before the first frame; a bad ?px collapsed the
     upscale to 1 instead of leaving it at the default 2. */
  const q=new URLSearchParams(location.search);
  const numArg=(name, lo, hi, dflt)=>{
    const v = parseFloat(q.get(name));
    return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt;
  };
  if(q.has('px')) R3D.setPixelScale(numArg('px', 1, 6, 2));
  if(q.get('city') && CITIES[q.get('city')]){
    startGame(q.get('city'));
    if(q.has('t')) S.time = numArg('t', 0, (S.city.year_target||20)*YEAR_SECONDS, 0);
    if(q.has('pause')){ S.paused=true; syncSpeedButtons(0); }
    if(q.get('zoom')){
      const wrap=document.getElementById('map-wrap');
      R3D.zoomAt(wrap.clientWidth/2, wrap.clientHeight/2, numArg('zoom', 0.2, 5, 1));
    }
  }
  if(q.has('dev')) toggleDev(true);
});
