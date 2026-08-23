/* =========================================================================
   RENO POWER BUILDER — 3D renderer (Three.js, orthographic isometric)

   Real 3D scene replacing the old 2D-canvas sprite compositor. Buildings are
   procedural low-poly models ported 1:1 from tools/blender_assets.py
   (Blender coords: X/Y ground plane, Z up — mapped here to three.js Y-up via
   (x,y,z)_blender -> (x, z, -y)_three). Terrain is instanced voxel tiles.
   Camera: orthographic, yaw 45°, elevation 30° (the classic 2:1 dimetric
   look the old sprites were rendered at). Depth buffer + real shadows mean
   buildings sit on their tiles by construction.
   ========================================================================= */
'use strict';

const R3D = (() => {

  /* --------------------------- module state --------------------------- */
  let renderer = null, scene = null, camera = null, canvas = null, tintEl = null;
  let sun, sunTarget, moon, hemi;
  let GRIDN = 40;
  let boundState = null;            // game state the world was built for
  let terrainMeshes = [];           // instanced tile meshes (one per surface variant)
  let tileInfo = [];                // per tile: {mesh, idx, baseColor(THREE.Color), nb}

  let propByTile = new Map();       // tileKey -> [{mesh, idx, matrix}] for hide/restore
  let hoverMesh = null;
  let worldGroup = null;            // everything map-related (cleared on rebuild)
  // Road network: the candidate lattice tiles, which of them are currently
  // paved, and a dirty flag so a burst of addBuilding() calls repaves once.
  let roadTiles = null, roadMeshes = null, roadPaved = null, roadsDirty = false;
  let bridgeTiles = null, bridgeMeshes = null, bridgeSpan = null, spanCount = 0;
  let pavedCount = 0;              // recomputed only when the paved set changes
  let recs = [];                    // building records {b, group, winMats, puffs, rotor, nb}
  let recByBuilding = new Map();
  let animTime = 0;                 // accumulated *game* time for animations
  let lastBlackoutKey = NaN;

  const CAM = { tx: 0, tz: 0, zoom: 26 };
  const CAM_DIST = 90;
  // yaw 45°, elevation 30° -> 2:1 dimetric
  const CAM_DIR = new THREE.Vector3(1, Math.SQRT2 * Math.tan(Math.PI / 6), 1).normalize();

  // pixel-art look: render at 1/PIXEL_SCALE resolution, upscale nearest-neighbor
  let PIXEL_SCALE = 2;
  let contextLost = false;

  /* Prevailing wind. Everything airborne drifts along this vector: smoke,
     steam and the ambient wind motes. Magnitude is in TILES travelled over a
     puff's full life, so a plume from a coal stack streams most of the way
     across a 40-tile map rather than petering out a couple of tiles downwind —
     which is the point: you can see whose neighbourhood is downwind of your
     generation. Magnitude is sized to one full crossing of the 40-tile map
     (|WIND| ~ 41 tiles): longer than this and most of the trail sits off the
     board where nobody can see it, which just thins out the part that matters.
     The direction matters too — it blows from the industrial corner back across
     the residential core, so the smoke from your generation drifts over the
     neighbourhoods that live with it rather than straight off the nearest edge. */
  const WIND = { x: -38, z: 15 };
  // published for game.js, whose pollution plumes have to lie along the vector
  // the visible smoke leans down (see POLLUTION there). This file loads first,
  // so game.js always finds it; the headless test harness, which has no
  // renderer at all, falls back to the same numbers.
  window.WIND_VEC = WIND;
  const WIND_DIR = (() => {                       // unit vector, for the motes
    const l = Math.hypot(WIND.x, WIND.z);
    return { x: WIND.x / l, z: WIND.z / l };
  })();

  let battAccMat = null;            // battery teal strips — emissive driven by charge

  /* ---- terrain: hand-pixeled 32x32 voxel blocks from the downloaded
          "isometric tileset". Sprite layout: top diamond y8..24, 8px sides
          below. We map that art onto real 3D boxes: diamond -> top face,
          sprite halves -> the two camera-visible sides. Textures are loaded
          from the inlined data URIs in tiles_data.js (window.TILE_TEX) so
          they work even when the page is opened directly from disk. ----*/
  const TEX_BASE = 'assets/isometric tileset/isometric tileset/separated images/';
  const BLOCK_H = 0.408;     // world height matching the 8px sprite sides
  const WATER_DROP = 0.204;  // water surface sits 4px below ground level
  const TILE_BLOCKS = {
    grass:          { tint:'#ffffff', variants:[['grass_block_clean.png',1]] },
    suburban:       { tint:'#ffffff', variants:[['grass_block_flat_02.png',.5],['grass_block_flat_03.png',.3],['grass_block_short.png',.2]] },
    forest:         { tint:'#ffffff', variants:[['grass_block_lush_01.png',.4],['grass_block_dense_01.png',.3],['grass_block_tuft_01.png',.3]] },
    desert:         { tint:'#ffffff', variants:[['dirt_block_01.png',.35],['dirt_block_02.png',.25],['dirt_block_03.png',.2],['dirt_cracked_01.png',.1],['dirt_cracked_02.png',.1]] },
    mountain:       { tint:'#ffffff', variants:[['stone_slab.png',.55],['cobblestone_block.png',.45]] },
    industrial:     { tint:'#b5b0a5', variants:[['cobblestone_block.png',.55],['stone_slab.png',.45]] },
    'urban-medium': { tint:'#ffffff', variants:[['cobblestone_block.png',1]] },
    'urban-dense':  { tint:'#a9a9b4', variants:[['cobblestone_block.png',1]] },
    water:          { tint:'#ffffff', water:true, variants:[['water_flat_deep.png',.4],['water_flat_specks.png',.2],['water_flat_waves_01.png',.2],['water_flat_dark_01.png',.2]] },
  };
  const _texCache = new Map();
  function groundTex(file) {
    if (_texCache.has(file)) return _texCache.get(file);
    // prefer the inlined data URI (file://-safe); fall back to the disk path
    const src = (window.TILE_TEX && window.TILE_TEX[file]) || (TEX_BASE + file);
    const t = new THREE.TextureLoader().load(src);
    t.encoding = THREE.sRGBEncoding;
    t.magFilter = THREE.NearestFilter;          // crisp pixel-art texels
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    _texCache.set(file, t);
    return t;
  }
  // Land block: box whose UVs cut the 32x32 block sprite apart —
  // top face <- diamond (y8..24), +z face <- left sprite half, +x <- right.
  // (+z is screen-left and +x screen-right under the 45° camera.)
  function makeLandGeo() {
    const g = new THREE.BoxGeometry(1, BLOCK_H, 1);
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    const H = BLOCK_H;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (nor.getY(i) > 0.9 || nor.getY(i) < -0.9) {            // top (and hidden bottom)
        uv.setXY(i, 0.5 + (x - z) / 2, 0.5 - (x + z) / 4);
      } else if (Math.abs(nor.getZ(i)) > 0.9) {                 // ±z -> left sprite half
        uv.setXY(i, (x + 0.5) / 2, -0.25 * x + 0.25 * (y / H) + 0.25);
      } else {                                                  // ±x -> right sprite half
        uv.setXY(i, 0.5 + (0.5 - z) / 2, -0.25 * z + 0.25 * (y / H) + 0.25);
      }
    }
    uv.needsUpdate = true;
    return g;
  }
  // Water block: shorter box; top face <- the flat recessed diamond (y16..32).
  function makeWaterGeo() {
    const g = new THREE.BoxGeometry(1, BLOCK_H - WATER_DROP, 1);
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      if (nor.getY(i) > 0.9) {
        const x = pos.getX(i), z = pos.getZ(i);
        uv.setXY(i, 0.5 + (x - z) / 2, 0.25 - (x + z) / 4);
      }
    }
    uv.needsUpdate = true;
    return g;
  }

  const srgb = hex => new THREE.Color(hex).convertSRGBToLinear();

  /* --------------------------- materials ------------------------------ */
  const _mats = new Map();
  function mat(hex, o = {}) {
    const key = o.unique ? null :
      hex + '|' + (o.rough ?? 0.62) + '|' + (o.metal ?? 0) + '|' + (o.emit || '') +
      '|' + (o.emitStr ?? 1) + '|' + (o.side || '') + '|' + (o.opacity ?? 1);
    if (key && _mats.has(key)) return _mats.get(key);
    const m = new THREE.MeshStandardMaterial({
      color: srgb(hex),
      roughness: o.rough ?? 0.62,
      metalness: o.metal ?? 0,
      side: o.side === 'double' ? THREE.DoubleSide : THREE.FrontSide,
    });
    if (o.emit) { m.emissive = srgb(o.emit); m.emissiveIntensity = (o.emitStr ?? 1) * 0.6; }
    if ((o.opacity ?? 1) < 1) { m.transparent = true; m.opacity = o.opacity; }
    if (key) _mats.set(key, m);
    return m;
  }
  const _dblCache = new Map();
  function doubleOf(m) {                       // open shapes need both faces lit
    if (m.side === THREE.DoubleSide) return m;
    if (!_dblCache.has(m.uuid)) { const d = m.clone(); d.side = THREE.DoubleSide; _dblCache.set(m.uuid, d); }
    return _dblCache.get(m.uuid);
  }

  /* ------------------- blender-space build helpers --------------------
     All builder code below is a direct port of tools/blender_assets.py and
     keeps Blender coordinates: loc=(x,y,z) with z up, dim=(dx,dy,dz).      */
  let G = null;          // current building group
  let CURREC = null;     // current building record (for puffs/windows)

  const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);
  function blenderQuat(rot) {
    // Blender XYZ-euler (extrinsic, X applied first) mapped to three space:
    // blender X-rot -> three X-rot, blender Y-rot -> three -Z, blender Z-rot -> three Y
    const d = Math.PI / 180;
    const qx = new THREE.Quaternion().setFromAxisAngle(AX, (rot[0] || 0) * d);
    const qz = new THREE.Quaternion().setFromAxisAngle(AZ, -(rot[1] || 0) * d);
    const qy = new THREE.Quaternion().setFromAxisAngle(AY, (rot[2] || 0) * d);
    return qy.multiply(qz).multiply(qx);
  }
  function place(geo, m, loc, rot) {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(loc[0], loc[2], -loc[1]);
    if (rot) mesh.quaternion.copy(blenderQuat(rot));
    mesh.castShadow = true; mesh.receiveShadow = true;
    G.add(mesh);
    return mesh;
  }
  function box(loc, dim, m, rot) {
    return place(new THREE.BoxGeometry(dim[0], dim[2], dim[1]), m, loc, rot);
  }
  function cyl(loc, r, depth, m, rot, smooth) {
    return place(new THREE.CylinderGeometry(r, r, depth, smooth ? 24 : 16), m, loc, rot);
  }
  function sphere(loc, r, m) {
    return place(new THREE.IcosahedronGeometry(r, 1), m, loc);
  }
  function uvsphere(loc, r, m, scale) {
    // 20x14 segments (~560 tris) was far more than this needs: the frame is
    // rendered at 1/PIXEL_SCALE and upscaled with nearest-neighbour, so the
    // extra bands are never resolvable. 12x8 (~190 tris) looks identical and
    // pays for the much longer smoke trails below.
    const mesh = place(new THREE.SphereGeometry(r, 12, 8), m, loc);
    if (scale) mesh.scale.set(scale[0], scale[2], scale[1]);
    return mesh;
  }
  function lathe(loc, profile, m) {
    const pts = profile.map(p => new THREE.Vector2(p[0], p[1]));
    return place(new THREE.LatheGeometry(pts, 36), doubleOf(m), loc);
  }
  function prism(loc, dim, m, rot) {
    // triangular roof prism, ridge along blender Y
    const w = dim[0] / 2, d = dim[1] / 2, h = dim[2];
    const vb = [[-w, -d, 0], [w, -d, 0], [w, d, 0], [-w, d, 0], [0, -d, h], [0, d, h]];
    const v = vb.map(p => [p[0], p[2], -p[1]]);
    const faces = [[0, 2, 1], [0, 3, 2], [0, 1, 4], [3, 2, 5], [0, 3, 5], [0, 5, 4], [1, 2, 5], [1, 5, 4]];
    const pos = [];
    for (const f of faces) for (const i of f) pos.push(...v[i]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return place(g, doubleOf(m), loc, rot);
  }
  function tagPuff(mesh, i) {
    mesh.castShadow = false;          // smoke/steam shouldn't cast hard shadows
    if (CURREC) CURREC.puffs.push({ mesh,
      baseX: mesh.position.x, baseY: mesh.position.y, baseZ: mesh.position.z,
      phase: i * 0.27, baseS: mesh.scale.clone() });
    return mesh;
  }

  /* --------------------------- palette (from blender_assets.py) ------- */
  const WHITE = '#eef1f4', STEEL = '#9aa3b0', DKSTEEL = '#6b7480', CONCRETE = '#cdd0d4',
    DKCONC = '#9a9ea4', STACKRED = '#b25b46', STACKWT = '#e7e9ec', GASBODY = '#aeb6c2',
    STEAM = '#f2f4f6', WATERB = '#3f8fc0', DAMCONC = '#bfc3c7';

  /* --------------------------- building models ------------------------ */
  function b_solar() {
    const base = mat('#b9b3a4'), pv = mat('#22305c', { rough: 0.25 }),
      fr = mat('#cfd6e0', { rough: 0.5, metal: 0.4 });
    box([0, 0, 0.04], [1.85, 1.85, 0.08], base);
    for (const ry of [-0.62, -0.21, 0.20, 0.61]) for (const rx of [-0.45, 0.45]) {
      box([rx, ry, 0.20], [0.78, 0.30, 0.025], pv, [28, 0, 0]);
      box([rx, ry, 0.205], [0.80, 0.32, 0.012], fr, [28, 0, 0]);
      box([rx, ry + 0.05, 0.10], [0.74, 0.03, 0.16], fr);
    }
  }
  function b_rooftop() {
    const wall = mat('#e9dfc4'), roof = mat('#737d8b'),
      pv = mat('#2d5fc0', { rough: 0.25, emit: '#2d5fc0', emitStr: 0.18 }),
      frm = mat('#eef1f5', { rough: 0.45, metal: 0.3 }),
      door = mat('#7a5a3a'), win = mat('#a8c8e6', { rough: 0.2 });
    box([0, 0, 0.26], [0.62, 0.5, 0.52], wall);
    prism([0, 0, 0.52], [0.7, 0.56, 0.26], roof);
    box([0, -0.26, 0.18], [0.14, 0.02, 0.24], door);
    box([0.31, 0.08, 0.34], [0.02, 0.14, 0.14], win);
    const th = Math.atan2(0.26, 0.35), sn = Math.sin(th), cs = Math.cos(th), deg = th * 180 / Math.PI;
    const sp = (t, y, lift) => [t * 0.35 + lift * sn, y, 0.78 - t * 0.26 + lift * cs];
    box(sp(0.50, 0, 0.012), [0.40, 0.48, 0.02], frm, [0, deg, 0]);
    for (const t of [0.30, 0.72]) for (const y of [-0.115, 0.115])
      box(sp(t, y, 0.032), [0.155, 0.195, 0.025], pv, [0, deg, 0]);
  }
  function b_wind(rec, seed) {
    const tower = mat(WHITE, { rough: 0.4, metal: 0.1 }), nac = mat('#e7ebf0', { rough: 0.4 }),
      blade = mat('#fbfcfe', { rough: 0.35, emit: '#ffffff', emitStr: 0.3 }), pad = mat(CONCRETE);
    cyl([0, 0, 0.02], 0.18, 0.04, pad);
    cyl([0, 0, 0.9], 0.075, 1.8, tower, null, true);
    cyl([0, 0, 1.78], 0.10, 0.05, tower, null, true);
    /* Yaw the nacelle into the wind. This used to be pinned at -135° so the
       rotor disc always faced the camera, which was fine when nothing on screen
       showed which way the air was moving — but now that there are wind streaks
       and smoke plumes crossing the map, a turbine sitting side-on to both is
       obviously wrong. Real machines yaw to face upwind, so the rotor axis
       (group-local +Z) is aimed along -WIND_DIR. A few degrees of per-turbine
       jitter keeps a farm from looking like it was stamped from one mould;
       real ones are never in perfect agreement about where the wind is. */
    const yaw = new THREE.Group();
    yaw.position.set(0, 1.82, 0);
    const jitter = (((seed >>> 3) % 100) / 100 - 0.5) * 0.14;   // ±4°
    yaw.quaternion.setFromAxisAngle(AY,
      Math.atan2(-WIND_DIR.x, -WIND_DIR.z) + jitter);
    G.add(yaw);
    const oldG = G; G = yaw;
    box([0, -0.12, 0], [0.18, 0.36, 0.18], nac);
    const rotor = new THREE.Group();
    rotor.position.set(0, 0, 0.30);           // bv(0,-0.30,0)
    yaw.add(rotor);
    G = rotor;
    sphere([0, 0, 0], 0.09, nac);
    for (const ang of [0, 120, 240]) {
      const a = ang * Math.PI / 180;
      box([0.44 * Math.sin(a), 0, 0.44 * Math.cos(a)], [0.13, 0.03, 0.86], blade, [0, ang, 0]);
    }
    G = oldG;
    rec.rotor = rotor;
  }
  function b_geothermal() {
    const pad = mat(CONCRETE, { rough: 0.8 }), body = mat('#7f9a6b', { rough: 0.6 }),
      roof = mat('#56684a'), pipe = mat('#c6ccd3', { rough: 0.35, metal: 0.5 }),
      stack = mat('#8d959e', { rough: 0.45, metal: 0.3 }),
      steam = mat(STEAM, { rough: 0.9, emit: '#ffffff', emitStr: 0.2 }), dk = mat(DKSTEEL);
    box([0, 0, 0.03], [1.35, 1.05, 0.06], pad);
    box([0.20, 0.10, 0.25], [0.72, 0.62, 0.42], body);
    prism([0.20, 0.10, 0.46], [0.80, 0.70, 0.18], roof);
    box([0.20, -0.22, 0.16], [0.16, 0.02, 0.24], dk);
    box([0.50, 0.10, 0.30], [0.04, 0.18, 0.14], dk);
    cyl([-0.44, -0.28, 0.11], 0.065, 0.22, dk, null, true);
    cyl([-0.44, -0.28, 0.235], 0.095, 0.045, pipe, null, true);
    cyl([-0.13, -0.28, 0.10], 0.045, 0.62, pipe, [0, 90, 0], true);
    cyl([0.10, -0.28, 0.10], 0.045, 0.30, pipe, [90, 0, 0], true);
    cyl([-0.44, -0.10, 0.10], 0.045, 0.34, pipe, [90, 0, 0], true);
    cyl([-0.40, 0.26, 0.42], 0.095, 0.84, stack, null, true);
    cyl([-0.40, 0.26, 0.85], 0.103, 0.05, dk, null, true);
    tagPuff(uvsphere([-0.40, 0.26, 1.00], 0.165, steam, [1, 1, 0.88]), 0);
    tagPuff(uvsphere([-0.32, 0.31, 1.16], 0.135, steam), 1);
    tagPuff(uvsphere([-0.47, 0.22, 1.14], 0.115, steam), 2);
    tagPuff(uvsphere([-0.38, 0.28, 1.30], 0.105, steam), 3);
  }
  function b_battery() {
    const pad = mat(CONCRETE, { rough: 0.8 }), cab = mat('#dde2e8', { rough: 0.45, metal: 0.15 }),
      door = mat('#aab2bd', { rough: 0.5, metal: 0.2 }),
      acc = mat('#2fc4b2', { emit: '#2fc4b2', emitStr: 1.6 }), dk = mat(DKSTEEL),
      trf = mat('#7d8794', { rough: 0.5, metal: 0.3 });
    battAccMat = acc;             // cached/shared across batteries; driven by SoC each frame
    box([0, 0, 0.035], [1.45, 1.05, 0.07], pad);
    for (const cy of [-0.26, 0.26]) {
      box([-0.10, cy, 0.29], [1.0, 0.40, 0.44], cab);
      box([-0.10, cy, 0.525], [1.02, 0.42, 0.03], dk);
      box([0.405, cy, 0.44], [0.015, 0.34, 0.075], acc);
    }
    for (const px of [-0.435, -0.205, 0.025, 0.255])
      box([px, -0.465, 0.25], [0.185, 0.015, 0.36], door);
    box([-0.10, -0.472, 0.46], [0.94, 0.018, 0.075], acc);
    box([0.585, 0.0, 0.155], [0.24, 0.30, 0.25], trf);
    box([0.585, 0.0, 0.29], [0.26, 0.32, 0.025], dk);
    for (const by of [-0.08, 0.0, 0.08]) cyl([0.585, by, 0.345], 0.018, 0.09, dk, null, true);
  }
  function b_hydro() {
    const dam = mat(DAMCONC),
      water = mat(WATERB, { rough: 0.12, emit: WATERB, emitStr: 0.15 }),
      house = mat('#b7bcc2'), roof = mat('#5e6b78');
    box([0, 0.12, 0.26], [0.92, 0.2, 0.52], dam);
    box([0, -0.05, 0.12], [0.92, 0.18, 0.26], water);
    box([-0.02, -0.18, 0.04], [0.96, 0.12, 0.08], water);
    box([0.3, 0.12, 0.5], [0.28, 0.24, 0.28], house);
    prism([0.3, 0.12, 0.64], [0.32, 0.28, 0.1], roof);
  }
  function b_nuclear() {
    const conc = mat('#dcdad2', { rough: 0.6 }), band = mat(STACKRED),
      dome = mat('#c2cbd6', { rough: 0.35, metal: 0.25 }), hall = mat('#cfc8b2', { rough: 0.6 }),
      roof = mat('#8b929c'), steam = mat('#f5f7fa', { rough: 0.9, emit: '#ffffff', emitStr: 0.25 }),
      acc = mat('#d9a13b');
    const profile = [[0.52, 0.0], [0.49, 0.16], [0.44, 0.38], [0.385, 0.60], [0.34, 0.82],
      [0.315, 0.98], [0.31, 1.06], [0.325, 1.18], [0.35, 1.28], [0.36, 1.32]];
    let i = 0;
    for (const [tx, ty] of [[-0.55, 0.35], [0.35, -0.55]]) {
      lathe([tx, ty, 0], profile, conc);
      cyl([tx, ty, 1.305], 0.366, 0.05, band, null, true);
      cyl([tx, ty, 1.335], 0.352, 0.025, conc, null, true);
      tagPuff(uvsphere([tx, ty, 1.46], 0.26, steam, [1, 1, 0.85]), i++);
      tagPuff(uvsphere([tx + 0.10, ty + 0.08, 1.64], 0.21, steam, [1, 1, 0.9]), i++);
      tagPuff(uvsphere([tx - 0.10, ty - 0.02, 1.60], 0.17, steam), i++);
      tagPuff(uvsphere([tx + 0.02, ty + 0.02, 1.78], 0.15, steam), i++);
    }
    cyl([0.55, 0.55, 0.30], 0.30, 0.60, dome, null, true);
    uvsphere([0.55, 0.55, 0.60], 0.30, dome);
    box([-0.5, -0.5, 0.24], [0.85, 0.5, 0.48], hall);
    box([-0.5, -0.5, 0.50], [0.89, 0.54, 0.05], roof);
    box([-0.28, -0.76, 0.14], [0.16, 0.02, 0.20], acc);
  }
  function b_gas() {
    const pad = mat(CONCRETE, { rough: 0.8 }), body = mat('#b8c0cc', { rough: 0.5, metal: 0.2 }),
      roofm = mat('#76808e'), tank = mat('#e3e6ea', { rough: 0.4, metal: 0.3 }),
      band = mat(STACKRED), pipe = mat('#8e97a3', { rough: 0.4, metal: 0.4 }),
      stkm = mat('#cfd4da', { rough: 0.4, metal: 0.3 }), acc = mat('#3f6fae'), dk = mat(DKSTEEL);
    box([0, 0, 0.03], [1.95, 1.9, 0.06], pad);
    box([-0.42, -0.12, 0.35], [1.0, 1.12, 0.62], body);
    prism([-0.42, -0.12, 0.66], [1.06, 1.18, 0.22], roofm);
    box([-0.42, -0.685, 0.52], [0.94, 0.02, 0.10], acc);
    box([-0.20, -0.685, 0.17], [0.18, 0.02, 0.26], dk);
    box([-0.93, -0.12, 0.42], [0.02, 0.40, 0.22], dk);
    for (let a = 0; a < 4; a++) {
      const ang = Math.PI / 4 + a * Math.PI / 2;
      cyl([0.55 + 0.21 * Math.cos(ang), -0.45 + 0.21 * Math.sin(ang), 0.16], 0.032, 0.32, dk, null, true);
    }
    uvsphere([0.55, -0.45, 0.44], 0.33, tank);
    cyl([0.55, -0.45, 0.44], 0.333, 0.06, band, null, true);
    for (const [tx, ty] of [[0.42, 0.58], [0.80, 0.42]]) {
      cyl([tx, ty, 0.43], 0.185, 0.82, tank, null, true);
      cyl([tx, ty, 0.86], 0.19, 0.04, dk, null, true);
    }
    cyl([0.12, 0.30, 0.16], 0.04, 0.78, pipe, [0, 90, 0], true);
    cyl([0.42, 0.30, 0.16], 0.04, 0.42, pipe, [90, 0, 0], true);
    cyl([-0.10, 0.30, 0.28], 0.04, 0.26, pipe, null, true);
    cyl([0.06, 0.42, 0.85], 0.10, 1.66, stkm, null, true);
    cyl([0.06, 0.42, 1.56], 0.108, 0.14, band, null, true);
    // pale exhaust — gas burns cleaner than coal, so lighter and thinner
    const exh = mat('#cdd2d8', { rough: 0.95 });
    tagPuff(uvsphere([0.06, 0.42, 1.76], 0.13, exh, [1, 1, 0.9]), 0);
    tagPuff(uvsphere([0.11, 0.46, 1.90], 0.105, exh), 1);
    tagPuff(uvsphere([0.01, 0.40, 1.94], 0.085, exh), 2);
    tagPuff(uvsphere([0.07, 0.44, 2.05], 0.075, exh), 3);
  }
  function b_peaker() {
    const pad = mat(CONCRETE), body = mat(GASBODY, { rough: 0.45, metal: 0.3 }),
      turb = mat('#c7ced8', { rough: 0.35, metal: 0.45 }), duct = mat('#a8b0bc', { rough: 0.4, metal: 0.3 }),
      stk = mat(STACKWT, { rough: 0.4, metal: 0.3 }), band = mat(STACKRED), dk = mat(DKSTEEL);
    box([0, 0, 0.035], [1.10, 0.80, 0.07], pad);
    box([-0.33, 0.04, 0.34], [0.34, 0.44, 0.56], body);
    box([-0.33, 0.04, 0.64], [0.38, 0.48, 0.05], dk);
    box([0.07, 0.04, 0.12], [0.58, 0.34, 0.16], dk);
    cyl([0.07, 0.04, 0.33], 0.165, 0.58, turb, [0, 90, 0], true);
    box([0.42, 0.04, 0.30], [0.20, 0.28, 0.34], duct);
    cyl([0.42, 0.04, 0.85], 0.105, 0.85, stk, null, true);
    cyl([0.42, 0.04, 1.18], 0.112, 0.12, band, null, true);
    box([-0.05, -0.30, 0.13], [0.22, 0.10, 0.18], dk);
    // small gas-exhaust wisp (peakers run hot but intermittent)
    const exh = mat('#cdd2d8', { rough: 0.95 });
    tagPuff(uvsphere([0.42, 0.04, 1.33], 0.095, exh, [1, 1, 0.9]), 0);
    tagPuff(uvsphere([0.46, 0.08, 1.45], 0.075, exh), 1);
    tagPuff(uvsphere([0.39, 0.02, 1.53], 0.06, exh), 2);
  }
  function b_coal() {
    const pad = mat(DKCONC, { rough: 0.85 }), dk = mat('#4a4c54', { rough: 0.6 }),
      dk2 = mat('#5d6069', { rough: 0.6 }), roof = mat('#33353c'),
      stk = mat('#70737d', { rough: 0.5, metal: 0.1 }), band = mat('#c1543d'),
      coalm = mat('#26262b', { rough: 0.9 }), conv = mat('#7a7d86', { rough: 0.45, metal: 0.3 }),
      acc = mat('#d98e3a', { emit: '#d98e3a', emitStr: 0.35 }), smoke = mat('#9b9da3', { rough: 0.95 });
    box([0, 0, 0.03], [1.95, 1.9, 0.06], pad);
    box([-0.45, 0.35, 0.56], [0.85, 0.95, 1.0], dk);
    box([-0.45, 0.35, 1.09], [0.89, 0.99, 0.06], roof);
    box([-0.30, -0.48, 0.31], [1.15, 0.58, 0.56], dk2);
    box([-0.30, -0.48, 0.62], [1.19, 0.62, 0.05], roof);
    for (const wx of [-0.64, -0.42, -0.20, 0.02])
      box([wx, -0.775, 0.37], [0.13, 0.015, 0.18], acc);
    cyl([0.55, 0.32, 1.00], 0.135, 2.0, stk, null, true);
    cyl([0.55, 0.32, 1.86], 0.143, 0.12, band, null, true);
    cyl([0.55, 0.32, 1.56], 0.143, 0.10, band, null, true);
    cyl([0.26, 0.58, 0.80], 0.10, 1.6, stk, null, true);
    cyl([0.26, 0.58, 1.49], 0.108, 0.10, band, null, true);
    tagPuff(uvsphere([0.55, 0.32, 2.16], 0.19, smoke, [1, 1, 0.9]), 0);
    tagPuff(uvsphere([0.62, 0.38, 2.34], 0.155, smoke), 1);
    tagPuff(uvsphere([0.49, 0.29, 2.40], 0.13, smoke), 2);
    tagPuff(uvsphere([0.57, 0.35, 2.53], 0.11, smoke), 3);
    lathe([0.55, -0.50, 0.06], [[0.42, 0.0], [0.31, 0.13], [0.17, 0.25], [0.03, 0.33]], coalm);
    box([0.225, -0.145, 0.70], [0.16, 1.10, 0.05], conv, [44, 0, 45]);
    box([-0.10, 0.18, 1.16], [0.30, 0.30, 0.22], dk2);
    box([-0.10, 0.18, 1.30], [0.34, 0.34, 0.04], roof);
    box([0.36, -0.28, 0.27], [0.05, 0.05, 0.54], conv);
    box([0.12, -0.04, 0.45], [0.05, 0.05, 0.90], conv);
  }
  function b_oil() {
    const pad = mat(CONCRETE, { rough: 0.8 }), tank = mat('#b5854c', { rough: 0.55 }),
      rim = mat('#85603a', { rough: 0.55 }), capm = mat('#94703f', { rough: 0.6 }),
      shed = mat('#6d7682', { rough: 0.55 }), roof = mat('#4d5560'),
      stkm = mat(DKSTEEL, { rough: 0.45, metal: 0.3 }), pipe = mat('#9aa3b0', { rough: 0.4, metal: 0.4 }),
      smoke = mat('#8e9096', { rough: 0.95 }), door = mat('#3a4148');
    box([0, 0, 0.03], [1.45, 1.1, 0.06], pad);
    for (const [tx, ty, r, h] of [[0.32, 0.22, 0.265, 0.62], [0.44, -0.28, 0.21, 0.46]]) {
      cyl([tx, ty, h / 2 + 0.06], r, h, tank, null, true);
      cyl([tx, ty, h + 0.05], r * 1.04, 0.05, rim, null, true);
      lathe([tx, ty, h + 0.075], [[r, 0.0], [r * 0.55, 0.05], [0.02, 0.085]], capm);
    }
    box([-0.38, -0.02, 0.27], [0.55, 0.62, 0.42], shed);
    prism([-0.38, -0.02, 0.48], [0.61, 0.68, 0.16], roof);
    box([-0.38, -0.34, 0.17], [0.18, 0.02, 0.26], door);
    cyl([-0.56, 0.20, 0.62], 0.05, 0.58, stkm, null, true);
    tagPuff(uvsphere([-0.56, 0.20, 0.97], 0.075, smoke), 0);
    tagPuff(uvsphere([-0.51, 0.23, 1.07], 0.058, smoke), 1);
  }
  /* Hyperscale data centre: a 3x3 footprint that is deliberately LOW and wide.
     Real ones are single-storey sheds covering tens of acres, not towers — the
     old model was a 2x2 block taller than the apartments around it, which read
     as an office. Two long halls separated by a service corridor, a substation
     yard on one side (these things arrive with their own switchgear), and a
     roof packed with cooling units. */
  function b_datacenter(rec) {
    const pad = mat('#b9bcc0', { rough: 0.85 }), body = mat('#e7eaee', { rough: 0.6 }),
      base = mat('#39424e', { rough: 0.6 }), roof = mat('#b9c0c9', { rough: 0.7 }),
      louv = mat('#9aa3b0', { rough: 0.45, metal: 0.3 }),
      glass = mat('#5b9bd4', { rough: 0.15, emit: '#5b9bd4', emitStr: 0.35, unique: true }),
      acc = mat('#2e6fd0', { emit: '#2e6fd0', emitStr: 0.25, unique: true }),
      unit = mat('#aeb6c2', { rough: 0.5, metal: 0.3 }), fan = mat('#4a525e', { rough: 0.4, metal: 0.3 }),
      trf = mat('#7d8794', { rough: 0.5, metal: 0.35 }), dk = mat(DKSTEEL);
    const H = 0.46;                       // hall height — low, one storey
    const asph = mat('#4a4d53', { rough: 0.95 }), gen = mat('#c8ccd2', { rough: 0.6 }),
      grass = mat('#6d8f52', { rough: 0.95 }), tank = mat('#dfe3e8', { rough: 0.5, metal: 0.2 }),
      car = mat('#8d97a5', { rough: 0.5, metal: 0.3 });
    box([0, 0, 0.03], [2.95, 2.9, 0.06], pad);
    // landscaped berm along the public edge — these sites are always screened
    box([0, 1.36, 0.10], [2.90, 0.20, 0.10], grass);

    // two long halls running along blender +Y, split by a service corridor.
    // Windowless by design: the walls are structure and louvre, nothing else.
    for (const hx of [-0.72, 0.72]) {
      box([hx, 0.14, 0.06 + H / 2], [1.16, 1.90, H], body);
      box([hx, 0.14, 0.10], [1.20, 1.94, 0.14], base);             // plinth
      box([hx, 0.14, 0.06 + H + 0.03], [1.24, 1.98, 0.06], roof);   // parapet
      // continuous louvred intake band rather than a row of separate panels
      box([hx - 0.60, 0.14, 0.06 + H * 0.55], [0.04, 1.70, H * 0.5], louv);
      box([hx + 0.60, 0.14, 0.06 + H * 0.55], [0.04, 1.70, H * 0.5], louv);
      box([hx, -0.82, 0.06 + H - 0.05], [1.10, 0.02, 0.035], acc);  // logo strip
      // rooftop air handlers — the visual signature of a hyperscale shed
      for (let i = -2; i <= 2; i++) {
        box([hx, 0.14 + i * 0.36, 0.06 + H + 0.13], [0.90, 0.26, 0.14], unit);
        for (const fx of [-0.25, 0.25])
          cyl([hx + fx, 0.14 + i * 0.36, 0.06 + H + 0.21], 0.095, 0.04, fan, null, true);
      }
    }
    // service corridor linking the halls
    box([0, 0.14, 0.06 + H * 0.44], [0.34, 1.50, H * 0.72], base);
    box([0, 0.14, 0.06 + H * 0.80], [0.38, 1.54, 0.05], roof);

    // Standby generation. A hyperscale campus carries days of diesel on site —
    // a long rank of containerised sets with exhaust stacks is the single most
    // recognisable thing about one of these places from the air.
    for (let i = -2; i <= 2; i++) {
      const gy = 0.30 + i * 0.42;
      box([-1.30, gy, 0.22], [0.34, 0.32, 0.32], gen);
      box([-1.30, gy, 0.39], [0.36, 0.34, 0.03], dk);
      cyl([-1.42, gy + 0.10, 0.50], 0.028, 0.24, dk, null, true);   // exhaust
    }
    // fuel / cooling water tanks
    cyl([-1.28, -0.72, 0.28], 0.20, 0.44, tank, null, true);
    cyl([-1.28, -0.72, 0.51], 0.205, 0.04, dk, null, true);

    // chiller yard on the far flank: banks of fans at ground level
    for (let i = -2; i <= 2; i++) {
      const cy2 = 0.30 + i * 0.42;
      box([1.32, cy2, 0.20], [0.30, 0.34, 0.28], unit);
      for (const fy of [-0.09, 0.09])
        cyl([1.32, cy2 + fy, 0.35], 0.075, 0.035, fan, null, true);
    }

    // substation: transformers and bus work, at the grid connection
    for (const ty of [-0.30, 0.16]) {
      box([0, ty - 1.16, 0.18], [0.34, 0.30, 0.24], trf);
      for (const by of [-0.10, 0.10]) cyl([by, ty - 1.16, 0.34], 0.02, 0.10, dk, null, true);
    }

    // staff parking and the gatehouse — the only part of the site people use
    box([0.55, -1.18, 0.065], [1.50, 0.56, 0.02], asph);
    for (let i = 0; i < 5; i++) for (const cy2 of [-1.30, -1.08])
      box([0.06 + i * 0.24, cy2, 0.11], [0.15, 0.09, 0.07], car);
    box([1.26, -0.62, 0.17], [0.40, 0.30, 0.28], body);
    box([1.26, -0.62, 0.33], [0.44, 0.34, 0.04], roof);
    box([1.26, -0.77, 0.15], [0.30, 0.02, 0.20], glass);
    // perimeter fence along the approach
    for (let i = -5; i <= 5; i++) cyl([i * 0.26, -1.45, 0.14], 0.012, 0.28, dk, null, true);

    // waste heat hazing off the roof — wide and low, matching the footprint
    const vap = mat('#e8ecf1', { rough: 0.95, emit: '#ffffff', emitStr: 0.12 });
    let i = 0;
    for (const hx of [-0.72, 0.72]) {
      tagPuff(uvsphere([hx, -0.22, 0.06 + H + 0.34], 0.12, vap, [1, 1, 0.8]), i++);
      tagPuff(uvsphere([hx, 0.14, 0.06 + H + 0.30], 0.10, vap, [1, 1, 0.8]), i++);
      tagPuff(uvsphere([hx, 0.52, 0.06 + H + 0.38], 0.09, vap, [1, 1, 0.8]), i++);
    }
    rec.winMats.push(glass, acc);
  }
  const HOME_WALLS = ['#e8d8b8', '#d9c6a8', '#c8d4e2', '#e2cdc4', '#d6e0c8'];
  function pvMats() {
    return { pv: mat('#2d5fc0', { rough: 0.25, emit: '#2d5fc0', emitStr: 0.18 }),
             frm: mat('#eef1f5', { rough: 0.45, metal: 0.3 }) };
  }
  function b_home(rec, seed) {
    const wall = mat(HOME_WALLS[seed % HOME_WALLS.length]),
      roof = mat(seed % 2 ? '#8a5a44' : '#566270'),
      win = mat('#e8d889', { emit: '#ffd978', emitStr: 0.05, unique: true }),
      door = mat('#7a5a3a');
    box([0, 0, 0.17], [0.55, 0.45, 0.34], wall);
    prism([0, 0, 0.34], [0.62, 0.52, 0.20], roof);
    box([0, -0.228, 0.12], [0.12, 0.02, 0.20], door);
    box([0.15, -0.228, 0.215], [0.13, 0.015, 0.10], win);
    box([0.282, 0.05, 0.20], [0.015, 0.16, 0.10], win);
    if (rec.b.rooftop) {       // upgrade: panel array on the sun-side roof slope
      const { pv, frm } = pvMats();
      const th = Math.atan2(0.20, 0.31), sn = Math.sin(th), cs = Math.cos(th), deg = th * 180 / Math.PI;
      const sp = (t, y, lift) => [t * 0.31 + lift * sn, y, 0.54 - t * 0.20 + lift * cs];
      box(sp(0.50, 0, 0.012), [0.34, 0.40, 0.018], frm, [0, deg, 0]);
      for (const t of [0.32, 0.70]) for (const y of [-0.10, 0.10])
        box(sp(t, y, 0.030), [0.13, 0.16, 0.02], pv, [0, deg, 0]);
    }
    rec.winMats.push(win);
  }
  function b_apartment(rec, seed) {
    const body = mat(['#b07a52', '#9a8a78', '#8a93a3'][seed % 3]),
      roofm = mat('#6b6f76'),
      win = mat('#cfdcea', { emit: '#ffd978', emitStr: 0.05, unique: true });
    box([0, 0, 0.5], [0.6, 0.52, 1.0], body);
    box([0, 0, 1.02], [0.64, 0.56, 0.05], roofm);
    for (let f = 0; f < 3; f++) {
      const z = 0.25 + f * 0.28;
      box([0, -0.265, z], [0.5, 0.012, 0.12], win);
      box([0.305, 0, z], [0.012, 0.42, 0.12], win);
    }
    if (rec.b.rooftop) {       // upgrade: tilted panel rows on the flat roof
      const { pv, frm } = pvMats();
      for (const ry of [-0.14, 0.14]) {
        box([0, ry, 1.085], [0.50, 0.20, 0.018], pv, [24, 0, 0]);
        box([0, ry, 1.078], [0.52, 0.22, 0.008], frm, [24, 0, 0]);
      }
    }
    rec.winMats.push(win);
  }

  /* ---- civic / commercial / industrial fabric ----------------------
     The city was only ever houses, flats and data centres, which made a
     grown block monotonous. These fill it out: shops and townhouses on the
     denser inner streets, offices downtown, a school, warehouses out by the
     industry. All follow the same conventions as b_home. */
  function b_office(rec, seed) {
    const TINT = ['#7e8b9c', '#8d8b82', '#6f7d8e', '#97907f'][seed % 4],
      GLASS = ['#b8ccdd', '#c6c9c2', '#a9c0d6', '#cec6b2'][seed % 4],
      pad = mat(CONCRETE, { rough: 0.85 }), plinth = mat('#3c444f', { rough: 0.6 }),
      body = mat(TINT, { rough: 0.55 }), trim = mat('#c8cdd4', { rough: 0.5, metal: 0.2 }),
      plant = mat('#aeb6c2', { rough: 0.5, metal: 0.25 }), dk = mat(DKSTEEL),
      beacon = mat('#e4453a', { emit: '#e4453a', emitStr: 1.6 }),
      win = mat(GLASS, { emit: '#ffd978', emitStr: 0.05, unique: true });
    const SH = [0.92, 1.10, 1.26][seed % 3],   // shaft height -> 2.00 / 2.18 / 2.34 overall
      z0 = 0.28,                               // top of the plinth = base of the shaft
      zs = z0 + SH;

    box([0, 0, 0.03], [1.90, 1.90, 0.06], pad);
    box([0, 0, 0.17], [1.44, 1.30, 0.22], plinth);
    box([0, 0, 0.29], [1.48, 1.34, 0.04], trim);          // projecting sill over the plinth
    box([0, -0.70, 0.255], [0.92, 0.14, 0.035], trim);    // entrance canopy
    box([0, -0.652, 0.15], [0.62, 0.02, 0.16], win);

    box([0, 0, z0 + SH / 2], [1.24, 1.12, SH], body);
    box([-0.34, -0.585, z0 + SH / 2], [0.07, 0.03, SH], trim);   // vertical rib breaking the ribbons
    // ribbon glazing: one wrapping band per floor group, sitting just proud of the shaft
    const nb = 3 + ((seed >> 3) % 3), step = (SH - 0.30) / (nb - 1),
      bandH = Math.min(0.13, step * 0.6);
    for (let i = 0; i < nb; i++)
      box([0, 0, z0 + 0.16 + i * step], [1.28, 1.16, bandH], win);
    box([0, 0, zs + 0.025], [1.30, 1.18, 0.05], trim);

    box([0, 0, zs + 0.20], [0.86, 0.78, 0.30], body);     // setback storey
    box([0, 0, zs + 0.22], [0.90, 0.82, 0.14], win);
    box([0, 0, zs + 0.37], [0.92, 0.84, 0.04], trim);
    box([-0.16, 0.08, zs + 0.475], [0.42, 0.38, 0.17], plant);
    box([-0.16, 0.08, zs + 0.575], [0.46, 0.42, 0.03], dk);
    cyl([0.22, -0.12, zs + 0.57], 0.02, 0.36, dk, null, true);
    sphere([0.22, -0.12, zs + 0.77], 0.03, beacon);
    rec.winMats.push(win);
  }

  function b_warehouse(rec, seed) {
    const pad = mat('#c2c6ca', { rough: 0.85 }), apron = mat('#8b8f95', { rough: 0.9 }),
      body = mat('#dfe3e8', { rough: 0.65 }), plinth = mat('#5c646e', { rough: 0.6 }),
      roof = mat('#8f98a4', { rough: 0.55, metal: 0.25 }),
      steel = mat(STEEL, { rough: 0.45, metal: 0.35 }),
      shut = mat('#b3bac3', { rough: 0.4, metal: 0.35 }),
      acc = mat(['#2e6fd0', '#c8552f', '#3d8f74'][seed % 3], { rough: 0.5 }),
      off = mat('#c9ced5', { rough: 0.6 }),
      win = mat('#cfdcea', { emit: '#ffd978', emitStr: 0.05, unique: true }),
      crate = mat('#a8875c', { rough: 0.8 }), dk = mat(DKCONC, { rough: 0.8 });
    const s = (seed >>> 2) % 2 ? 1 : -1;          // which end of the dock the office takes
    const nd = 3 + (seed >>> 5) % 2;              // 3 or 4 roller shutters

    box([0, 0, 0.03], [1.96, 1.96, 0.06], pad);
    box([0, -0.64, 0.075], [1.86, 0.62, 0.03], apron);              // loading apron
    box([0, 0.34, 0.10], [1.82, 1.22, 0.08], plinth);
    box([0, 0.34, 0.22], [1.76, 1.16, 0.32], body);
    prism([0, 0.34, 0.38], [1.24, 1.84, 0.11], roof, [0, 0, 90]);   // yawed so the ridge runs along x
    box([0, 0.34, 0.485], [1.86, 0.07, 0.035], steel);              // ridge cap
    for (const vx of [-0.52, 0, 0.52]) cyl([vx, 0.34, 0.52], 0.05, 0.07, steel, null, true);

    // roller shutters spread across the -y face, leaving the annexe end clear
    const xa = -0.80 * s, pitch = (0.20 * s - xa) / nd;
    for (let i = 0; i < nd; i++)
      box([xa + pitch * (i + 0.5), -0.245, 0.17], [Math.abs(pitch) * 0.74, 0.02, 0.22], shut);
    box([-0.30 * s, -0.30, 0.105], [1.18, 0.12, 0.09], dk);         // dock lip
    box([-0.30 * s, -0.245, 0.325], [1.14, 0.015, 0.045], acc);     // eaves stripe

    box([0.62 * s, -0.42, 0.19], [0.52, 0.40, 0.26], off);          // office annexe
    box([0.62 * s, -0.42, 0.335], [0.56, 0.44, 0.04], roof);
    box([0.62 * s, -0.623, 0.22], [0.34, 0.015, 0.09], win);
    box([0.885 * s, -0.42, 0.22], [0.015, 0.26, 0.09], win);
    box([-0.60 * s, -0.70, 0.155], [0.24, 0.22, 0.14], crate);
    rec.winMats.push(win);
  }

  /* THE SCHOOL.

     This was a 1.9-wide, 1.7-tall civic hall with a bell turret and a clock
     face -- five times the height of the houses around it, so a neighbourhood
     with one in it read as a village clustered around a cathedral. Schools are
     not shaped like that. They are LOW and LONG: two storeys of classrooms in a
     flat-roofed bar, a taller gym stuck on the back, a canopy over the doors,
     and more asphalt than building. The whole thing now tops out at 0.66, about
     a storey above the detached houses it sits among, and most of its 2x2 plot
     is yard. */
  function b_civic(rec, seed) {
    const wall = mat(['#d9c9a8', '#cdd3cb', '#dcc6ab'][seed % 3]),
      brick = mat(['#a8654a', '#96634c', '#b07a52'][seed % 3], { rough: 0.85 }),
      trim = mat('#efe6d2', { rough: 0.7 }),
      roofm = mat('#6b6f70', { rough: 0.95 }),
      yard = mat('#7d8a80', { rough: 1.0 }),
      paint = mat('#e8e2cc', { rough: 0.9 }),
      door = mat('#3f5a68'),
      win = mat('#cfe0e8', { emit: '#ffd978', emitStr: 0.05, unique: true });

    box([0, 0, 0.012], [1.92, 1.92, 0.024], yard);                  // the playground it mostly is
    // a hoop's worth of court markings, so the yard is not a blank slab
    for (const y of [-0.62, -0.16])
      box([0.52, y, 0.026], [0.62, 0.02, 0.006], paint);
    box([0.21, -0.39, 0.026], [0.02, 0.48, 0.006], paint);

    // classroom bar: two storeys, flat roof, running the width of the plot
    box([-0.06, 0.44, 0.31], [1.66, 0.70, 0.62], wall);
    box([-0.06, 0.44, 0.645], [1.72, 0.76, 0.05], roofm);           // parapet cap
    box([-0.06, 0.10, 0.31], [1.66, 0.02, 0.62], brick);            // brick facing on the front
    for (const z of [0.19, 0.45])                                   // two storeys of windows
      for (const wx of [-0.74, -0.50, -0.26, 0.22, 0.46, 0.70])
        box([wx, 0.088, z], [0.17, 0.02, 0.17], win);

    // gym: shorter span, taller room, tucked behind the classrooms
    box([0.46, -0.30, 0.27], [0.78, 0.78, 0.54], brick);
    box([0.46, -0.30, 0.565], [0.84, 0.84, 0.05], roofm);
    box([0.46, -0.685, 0.34], [0.44, 0.02, 0.26], win);             // clerestory strip

    // entrance: a squat porch with a canopy, where the bell tower used to be
    box([-0.60, -0.02, 0.20], [0.42, 0.26, 0.40], trim);
    box([-0.60, -0.20, 0.415], [0.52, 0.16, 0.035], roofm);         // canopy
    box([-0.60, -0.148, 0.11], [0.24, 0.02, 0.22], door);
    for (const cx of [-0.76, -0.44]) cyl([cx, -0.24, 0.20], 0.022, 0.40, trim, null, true);

    // rooftop plant and a flagpole -- the two things every school roof has
    box([-0.42, 0.52, 0.70], [0.20, 0.18, 0.06], roofm);
    box([0.30, 0.52, 0.70], [0.14, 0.14, 0.06], roofm);
    cyl([-0.86, -0.52, 0.34], 0.018, 0.68, trim, null, true);

    rec.winMats.push(win);
  }

  function b_shop(rec, seed) {
    const ACC = ['#d6493f', '#2e9e70', '#3277c8', '#e0912c', '#8a5fc4'];
    const acol = ACC[seed % ACC.length];
    const wall = mat(['#ece4d5', '#e1e5ea', '#efe1cf'][(seed >>> 3) % 3]),
      kerb = mat('#9a9ea4', { rough: 0.8 }), roofm = mat('#767c85'),
      acc = mat(acol, { rough: 0.55 }), trim = mat('#f2f4f6', { rough: 0.5 }),
      win = mat('#cfe0ee', { emit: '#ffd978', emitStr: 0.05, unique: true }),
      sign = mat(acol, { emit: '#ffd978', emitStr: 0.05, unique: true }),
      door = mat('#5a626c'), duct = mat('#9aa3b0', { rough: 0.45, metal: 0.3 });
    box([0, 0, 0.02], [0.76, 0.64, 0.04], kerb);
    box([0, 0, 0.19], [0.66, 0.54, 0.30], wall);
    box([0, 0, 0.355], [0.70, 0.58, 0.03], roofm);          // flat roof cap
    box([0, -0.277, 0.325], [0.66, 0.016, 0.03], acc);      // fascia stripe
    // shopfront: one wide pane in three bays, plus a glazed entrance door
    box([-0.10, -0.272, 0.175], [0.34, 0.012, 0.21], win);
    for (const mx of [-0.16, -0.04]) box([mx, -0.276, 0.175], [0.012, 0.02, 0.21], trim);
    box([-0.10, -0.274, 0.055], [0.36, 0.014, 0.03], trim);
    box([0.19, -0.273, 0.15], [0.14, 0.012, 0.22], win);
    // awning: 22° slope, so the rear edge buries itself in the wall above the glazing
    box([0, -0.348, 0.266], [0.56, 0.18, 0.022], acc, [22, 0, 0]);
    box([0, -0.432, 0.210], [0.56, 0.014, 0.05], trim);     // valance off the front lip
    box([0, -0.300, 0.375], [0.42, 0.035, 0.09], acc);      // sign board on the parapet
    box([0, -0.320, 0.378], [0.32, 0.012, 0.055], sign);
    box([0.334, -0.06, 0.13], [0.012, 0.14, 0.18], door);   // service door down the side
    box([0.334, 0.14, 0.24], [0.012, 0.20, 0.08], win);
    box([0.16, 0.14, 0.395], [0.18, 0.16, 0.05], duct);     // roof plant
    cyl([-0.18, 0.15, 0.395], 0.03, 0.05, duct, null, true);
    rec.winMats.push(win, sign);
  }

  function b_townhouse(rec, seed) {
    const WALLS = ['#b06a4e', '#c9a878', '#9fa6ae', '#e3d6bd', '#7f9070', '#8e7f95'];
    const wall = mat(WALLS[seed % WALLS.length]),
      roofm = mat((seed >>> 5) % 2 ? '#4e5560' : '#5b4a44'),
      trim = mat('#e7e2d6', { rough: 0.7 }),
      brick = mat('#8a5a4a', { rough: 0.8 }),
      door = mat('#5c3f2e'),
      win = mat('#e8d889', { emit: '#ffd978', emitStr: 0.05, unique: true });
    const mansard = ((seed >>> 3) & 1) === 1;      // silhouette, kept off the colour bits

    box([0, 0, 0.0375], [0.46, 0.66, 0.075], trim);     // plinth course
    box([0, 0, 0.33], [0.42, 0.62, 0.66], wall);        // three narrow storeys
    box([0, 0, 0.675], [0.47, 0.67, 0.04], trim);       // cornice
    if (mansard) {
      // flat-topped mansard: four panels leaning in 20°, deck on top
      box([0, -0.313, 0.755], [0.48, 0.02, 0.128], roofm, [-20, 0, 0]);
      box([0, 0.313, 0.755], [0.48, 0.02, 0.128], roofm, [20, 0, 0]);
      box([0.213, 0, 0.755], [0.02, 0.68, 0.128], roofm, [0, -20, 0]);
      box([-0.213, 0, 0.755], [0.02, 0.68, 0.128], roofm, [0, 20, 0]);
      box([0, 0, 0.8325], [0.40, 0.60, 0.035], roofm);
      box([0, -0.327, 0.760], [0.10, 0.02, 0.075], win, [-20, 0, 0]);   // dormer, proud of the slope
    } else {
      prism([0, 0, 0.695], [0.47, 0.67, 0.155], roofm);  // steep gable to the street
      box([0, -0.339, 0.745], [0.09, 0.02, 0.07], win);  // attic light
    }
    box([0, 0.22, 0.755], [0.10, 0.10, 0.32], brick);
    box([0, 0.22, 0.928], [0.13, 0.13, 0.03], trim);

    // stoop: three slabs, each stepping back to the front wall at y=-0.31
    for (let s = 0; s < 3; s++) {
      const f = -0.44 + s * 0.045;
      box([-0.09, (f - 0.31) / 2, 0.0225 + s * 0.045], [0.20, -0.31 - f, 0.045], trim);
    }
    box([-0.09, -0.313, 0.2175], [0.15, 0.02, 0.165], door);
    box([0.105, -0.313, 0.235], [0.085, 0.015, 0.13], win);
    for (const z of [0.415, 0.585]) for (const x of [-0.105, 0.105])
      box([x, -0.313, z], [0.085, 0.015, 0.13], win);
    box([0.212, -0.04, 0.5], [0.015, 0.10, 0.14], win);
    rec.winMats.push(win);
  }

  // Building kinds that are authored with an entrance and should therefore be
  // turned to face the road serving them. Power plants are omitted: they are
  // sited by resource and read fine from any angle.
  const FRONTS_STREET = new Set(['home', 'apartment', 'townhouse', 'shop', 'office',
    'civic', 'warehouse', 'datacenter']);

  const BUILDERS = {
    solar: b_solar, rooftop: b_rooftop, wind: b_wind, geothermal: b_geothermal,
    battery: b_battery, hydro: b_hydro, nuclear: b_nuclear, gas: b_gas,
    peaker: b_peaker, coal: b_coal, oil: b_oil, datacenter: b_datacenter,
    home: b_home, apartment: b_apartment,
    shop: b_shop, townhouse: b_townhouse, office: b_office,
    civic: b_civic, warehouse: b_warehouse,
  };

  /* --------------------------- init / scene --------------------------- */
  function init(cnv, tintDiv) {
    canvas = cnv; tintEl = tintDiv || null;
    /* WebGL clears the drawing buffer after compositing, so canvas.toDataURL()
       and any OS/automation screenshot capture an empty canvas — the map comes
       out black in every screenshot, which matters when you need stills for a
       write-up or a demo video. ?capture keeps the buffer around so grabs work.
       It is opt-in because retaining the buffer costs a little performance. */
    const wantCapture = new URLSearchParams(location.search).has('capture');
    renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, preserveDrawingBuffer: wantCapture,
    });
    /* A lost GL context -- a driver reset, a laptop switching GPUs, the tab
       being evicted -- otherwise leaves a permanently black canvas with no
       indication that anything happened. Cancelling the default lets the
       browser restore it, and the notice says what to do if it cannot. */
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      contextLost = true;
      if (tintEl) {
        tintEl.textContent = 'Graphics context lost — reload the page to continue.';
        tintEl.classList.add('gl-lost');
      }
    }, false);
    canvas.addEventListener('webglcontextrestored', () => {
      contextLost = false;
      if (tintEl) { tintEl.textContent = ''; tintEl.classList.remove('gl-lost'); }
      if (boundState) buildWorld(boundState, GRIDN);
    }, false);

    renderer.setPixelRatio(1);            // chunky pixels, not device pixels
    canvas.style.imageRendering = 'pixelated';
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.shadowMap.enabled = true;
    /* HARD shadows, not the soft filter. Everything else on screen is made of
       whole pixels -- the frame is rendered at 1/PIXEL_SCALE and upscaled
       nearest-neighbour -- so a percentage-closer filter spends its entire
       budget producing a gradient two screen pixels wide that the upscale then
       turns to mush. An unfiltered map at twice the resolution costs the same
       and gives shadow edges that land on the pixel grid like everything else. */
    renderer.shadowMap.type = THREE.BasicShadowMap;
    /* Linear tone mapping purely so exposure is available. ACES was the
       obvious choice and it is the wrong one here: it desaturates, and this is
       a flat-shaded pixel-art palette whose whole appeal is saturated colour --
       the board came out looking bleached. Linear at exposure 1.0 is
       bit-identical to no tone mapping at all, so daylight is untouched and the
       only thing exposure does is lift the small hours. */
    renderer.toneMapping = THREE.LinearToneMapping;
    renderer.toneMappingExposure = 1.0;

    scene = new THREE.Scene();
    scene.background = new THREE.Color('#0a0e18');
    /* A little distance haze on the far corner only.

       The camera sits CAM_DIST out and the board's half-diagonal is about 28
       tiles, so everything on screen lies between roughly 62 and 118 units
       away. The previous range started at 132 -- past the far corner -- which
       made the fog dead code that cost a uniform and did nothing. Starting just
       inside the midpoint puts the near half in clear air and gives the far
       corner about a third of a fog, which is the whole intent. The colour is
       driven from the sky each frame. */
    scene.fog = new THREE.Fog(0x0a0e18, 96, 165);

    camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);

    /* Sky above, GROUND below. The ground colour was a dead olive that belonged
       to no surface on the board; taking it from the grass means a lit wall
       picks up a green bounce and a wall over the desert picks up sand, which
       is most of what makes a low-poly scene look like it is standing in a
       place rather than floating in a studio. */
    hemi = new THREE.HemisphereLight(0xbcd6ee, srgb('#5f7a46'), 0.9);
    scene.add(hemi);

    sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -34; sc.right = 34; sc.top = 34; sc.bottom = -34; sc.near = 20; sc.far = 190;
    /* Depth bias is measured in normalised depth across near..far, so it is
       worth keeping that range tight: the light sits 80 units out, and over the
       old 1..220 range a bias of -0.0012 worked out to a quarter of a world
       unit -- comparable to the height of a house, which is why it erased the
       shadows of everything small. */
    sun.shadow.bias = -0.00035;
    sun.shadow.normalBias = 0.02;
    sunTarget = new THREE.Object3D();
    scene.add(sunTarget);
    sun.target = sunTarget;
    scene.add(sun);

    moon = new THREE.DirectionalLight(0x8090c0, 0.0);
    moon.position.set(-30, 50, -20);
    scene.add(moon);

    resize();
  }
  const ready = () => !!renderer;

  function resize(w, h) {
    if (!renderer) return;
    const wrap = canvas.parentElement;
    w = w || wrap.clientWidth; h = h || wrap.clientHeight;
    // low-res internal buffer, stretched to full size by CSS (nearest-neighbor)
    renderer.setSize(Math.ceil(w / PIXEL_SCALE), Math.ceil(h / PIXEL_SCALE), false);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    updateCamera();
  }
  function setPixelScale(s) {
    PIXEL_SCALE = Math.max(1, s | 0) || 2;
    resize();
  }

  function updateCamera() {
    const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    const halfW = w / 2 / CAM.zoom, halfH = h / 2 / CAM.zoom;
    camera.left = -halfW; camera.right = halfW; camera.top = halfH; camera.bottom = -halfH;
    camera.position.set(CAM.tx, 0, CAM.tz).addScaledVector(CAM_DIR, CAM_DIST);
    camera.lookAt(CAM.tx, 0, CAM.tz);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  /* --------------------------- world build ---------------------------- */
  const worldX = col => col - GRIDN / 2 + 0.5;
  const worldZ = row => row - GRIDN / 2 + 0.5;

  /* Tear down a world completely.

     This disposed geometry only. Every building's window glass is created with
     unique:true so it can be lit independently, which means it bypasses the
     _mats cache -- hundreds of materials per city, none of them ever released,
     and a fresh set allocated every time the player went back to the menu and
     picked another city. The doubleOf() clones leaked the same way.

     The two caches are cleared with it, because they are the things holding
     references to what was just disposed: leaving them populated would hand a
     disposed material to the next world. Rebuilding forty shared materials per
     city is nothing. Textures are deliberately NOT touched -- _texCache is
     keyed by file and shared across worlds, and decoding those data URIs again
     is the one expensive thing here. */
  function disposeGroup(root) {
    const done = new Set();
    root.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      const m = o.material;
      if (!m) return;
      for (const one of (Array.isArray(m) ? m : [m])) {
        if (one && !done.has(one.uuid)) { done.add(one.uuid); one.dispose(); }
      }
    });
    _mats.clear();
    _dblCache.clear();
  }

  function buildWorld(S, gridN) {
    GRIDN = gridN;
    boundState = S;
    recs = []; recByBuilding = new Map(); tileInfo = []; lastBlackoutKey = NaN;
    /* Both of these are keyed to the world that just went away. shadowFitAt is
       a building COUNT, so a new city that happens to start with the same
       number of buildings would skip the refit and light the wrong part of the
       board; battAccMat points at a material disposeGroup has just released. */
    shadowFitAt = -1; battAccMat = null;
    windMesh = null; windDat = null; windMat = null;   // rebuilt with the world
    if (worldGroup) { scene.remove(worldGroup); disposeGroup(worldGroup); }
    worldGroup = new THREE.Group();
    scene.add(worldGroup);

    // --- terrain: one instanced block mesh per sprite variant ---
    const tiles = S.tiles.flat();
    terrainMeshes = [];
    const landGeo = makeLandGeo(), waterGeo = makeWaterGeo();
    const groups = new Map();          // "type|variantFile" -> tile list
    for (const t of tiles) {
      const surf = TILE_BLOCKS[t.type] || TILE_BLOCKS.grass;
      let r = fract(Math.sin(t.col * 269.5 + t.row * 183.3) * 43758.55), file = surf.variants[0][0];
      for (const [f, w] of surf.variants) { file = f; r -= w; if (r <= 0) break; }
      const key = t.type + '|' + file;
      if (!groups.has(key)) groups.set(key, { surf, file, list: [] });
      groups.get(key).list.push(t);
    }
    const m4 = new THREE.Matrix4(), col3 = new THREE.Color();
    for (const { surf, file, list } of groups.values()) {
      const isWater = !!surf.water;
      const blockMat = new THREE.MeshStandardMaterial({
        color: srgb(surf.tint), map: groundTex(file),
        roughness: isWater ? 0.35 : 0.95, metalness: 0,
      });
      let mesh;
      if (isWater) {
        blockMat.emissive = srgb('#1d4d80'); blockMat.emissiveIntensity = 0.18;
        const sideMat = new THREE.MeshStandardMaterial({ color: srgb('#23445e'), roughness: 0.8 });
        // BoxGeometry material order: +x,-x,+y(top),-y,+z,-z
        mesh = new THREE.InstancedMesh(waterGeo,
          [sideMat, sideMat, blockMat, sideMat, sideMat, sideMat], list.length);
      } else {
        mesh = new THREE.InstancedMesh(landGeo, blockMat, list.length);
      }
      mesh.receiveShadow = true;
      list.forEach((t, i) => {
        const jitter = 0.96 + 0.07 * fract(Math.sin(t.col * 127.1 + t.row * 311.7) * 43758.55);
        col3.setScalar(jitter);
        m4.identity();
        if (isWater) m4.setPosition(worldX(t.col), -WATER_DROP - (BLOCK_H - WATER_DROP) / 2, worldZ(t.row));
        else m4.setPosition(worldX(t.col), -BLOCK_H / 2, worldZ(t.row));
        mesh.setMatrixAt(i, m4);
        mesh.setColorAt(i, col3);
        tileInfo[t.row * GRIDN + t.col] = { mesh, idx: i, baseColor: col3.clone(), nb: t.nb };
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      terrainMeshes.push(mesh);
      worldGroup.add(mesh);
    }

    // --- faint tile grid for placement readability ---
    const gpos = [];
    for (let i = 0; i <= GRIDN; i++) {
      const a = i - GRIDN / 2;
      gpos.push(-GRIDN / 2, 0.013, a, GRIDN / 2, 0.013, a);
      gpos.push(a, 0.013, -GRIDN / 2, a, 0.013, GRIDN / 2);
    }
    const ggeo = new THREE.BufferGeometry();
    ggeo.setAttribute('position', new THREE.Float32BufferAttribute(gpos, 3));
    const grid = new THREE.LineSegments(ggeo,
      new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.08 }));
    worldGroup.add(grid);

    // --- roads on the reserved street lattice ---
    addRoads(tiles, S);

    // --- decorations: trees on forest, rocks on mountain ---
    addDecorations(tiles);

    // --- ambient wind motes ---
    addWind();

    // --- traffic and street lighting on whatever the town has paved ---
    addCars();
    addLamps();
    retargetCars(S);
    placeLamps();

    // --- hover/placement highlight ---
    hoverMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, depthWrite: false }));
    hoverMesh.rotation.x = -Math.PI / 2;
    hoverMesh.position.y = 0.02;
    hoverMesh.renderOrder = 5;
    hoverMesh.visible = false;
    worldGroup.add(hoverMesh);

    // --- existing buildings ---
    for (const b of S.buildings) addBuilding(S, b);

    centerOn(builtBounds(S, 4));
  }
  const fract = x => x - Math.floor(x);

  // Decorations: procedural low-poly trees built from real geometry (no
  // sprite assets). Conifers are cones, broadleaves are squashed icosahedra,
  // both on short trunks, instanced per part and lit/shadowed by the scene
  // like buildings — so day/night needs no special handling here.
  const TREE_RULES = {       // per tile type: spawn chance, trees per tile, conifer share
    forest:   { chance: 0.90, count: [2, 3], conifer: 0.7 },
    grass:    { chance: 0.16, count: [1, 1], conifer: 0.3 },
    suburban: { chance: 0.28, count: [1, 1], conifer: 0.2 },
    mountain: { chance: 0.15, count: [1, 1], conifer: 1.0 },
  };
  function addDecorations(tiles) {
    propByTile = new Map();
    const rnd = seedRand(7);
    const trees = [];                              // {t, x, z, s, rot, conifer}
    for (const t of tiles) {
      if (t.building || t.occupied) continue;
      if (t.street && ROAD_ON.has(t.type)) continue;   // not in the road
      const rule = TREE_RULES[t.type];
      if (!rule || rnd() > rule.chance) continue;
      const n = rule.count[0] + Math.floor(rnd() * (rule.count[1] - rule.count[0] + 1));
      for (let k = 0; k < n; k++) {
        trees.push({
          t, x: worldX(t.col) + (rnd() - 0.5) * 0.55, z: worldZ(t.row) + (rnd() - 0.5) * 0.55,
          s: 0.75 + rnd() * 0.55, rot: rnd() * Math.PI * 2, conifer: rnd() < rule.conifer,
        });
      }
    }
    if (!trees.length) return;

    // geometry: trunk shared by both kinds; canopies anchored at trunk top
    const trunkGeo = new THREE.CylinderGeometry(0.035, 0.055, 0.16, 5);
    trunkGeo.translate(0, 0.08, 0);
    const coneGeo = new THREE.ConeGeometry(0.21, 0.52, 6);
    coneGeo.translate(0, 0.38, 0);
    const blobGeo = new THREE.IcosahedronGeometry(0.21, 0);
    blobGeo.scale(1, 0.85, 1); blobGeo.translate(0, 0.32, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: srgb('#6b4a32'), roughness: 0.9, flatShading: true });
    const leafMat  = new THREE.MeshStandardMaterial({ color: 0xffffff,        roughness: 0.85, flatShading: true });

    const conifers = trees.filter(p => p.conifer), blobs = trees.filter(p => !p.conifer);
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
    const coneMesh  = conifers.length ? new THREE.InstancedMesh(coneGeo, leafMat, conifers.length) : null;
    const blobMesh  = blobs.length    ? new THREE.InstancedMesh(blobGeo, leafMat, blobs.length)    : null;

    const m4 = new THREE.Matrix4(), v3 = new THREE.Vector3(), s3 = new THREE.Vector3();
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), col3 = new THREE.Color();
    const place = (mesh, idx, p) => {
      q.setFromAxisAngle(up, p.rot);
      m4.compose(v3.set(p.x, 0, p.z), q, s3.setScalar(p.s));
      mesh.setMatrixAt(idx, m4);
      const key = p.t.row * GRIDN + p.t.col;
      if (!propByTile.has(key)) propByTile.set(key, []);
      propByTile.get(key).push({ mesh, idx, matrix: m4.clone() });
    };
    trees.forEach((p, i) => place(trunkMesh, i, p));
    conifers.forEach((p, i) => {
      place(coneMesh, i, p);
      coneMesh.setColorAt(i, col3.setHSL(0.36 + (p.s - 1) * 0.04, 0.45, 0.26 + (p.rot / Math.PI) * 0.02));
    });
    blobs.forEach((p, i) => {
      place(blobMesh, i, p);
      blobMesh.setColorAt(i, col3.setHSL(0.27 + (p.s - 1) * 0.06, 0.5, 0.32 + (p.rot / Math.PI) * 0.03));
    });
    for (const mesh of [trunkMesh, coneMesh, blobMesh]) {
      if (!mesh) continue;
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      worldGroup.add(mesh);
    }
  }
  function seedRand(seed) {
    let s = seed >>> 0 || 1;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  /* --------------------------- roads -----------------------------------
     game.js reserves a lattice of tiles that nothing may be built on (see the
     STREET GRID section there). Those reserved tiles are drawn here as an
     actual road surface rather than left as bare ground: a pale sidewalk slab
     over the full tile, a darker carriageway inset from it so the difference
     reads as a kerb, and a dashed centre line on straight runs.

     The carriageway is inset only ACROSS the road, never along it, so the
     asphalt stays continuous down a street while the sidewalk forms unbroken
     strips along the block edges. Junctions are paved corner to corner and get
     no markings, which is what makes them read as junctions.

     Three instanced meshes for the whole network, no per-tile objects. Roads
     are laid on buildable ground only — water, mountain and forest have no
     street grid, so a road never runs up a cliff or into a river.

     A street tile is only PAVED once development reaches it. The lattice covers
     the whole map, but paving all of it drew a full city grid of empty asphalt
     across open desert from turn one, which made the map read as a finished
     metropolis nobody lived in and hid the actual town inside it. Paving
     follows the buildings instead: a candidate tile becomes road when something
     is built within ROAD_REACH tiles of it, so the network grows outward with
     the city and the frontier ends in stubs at the edge of town. The instance
     buffers are allocated for every candidate once and rewritten in place, so
     extending the network costs no allocation. */
  const ROAD_ON = new Set(['grass', 'desert', 'suburban', 'urban-medium', 'urban-dense', 'industrial']);
  /* The sidewalk is a full-tile slab and the carriageway is inset on top of it,
     so the carriageway must be the TALLER of the two or the sidewalk simply
     buries it and every road renders as bare concrete. At this scale the height
     step is far under a pixel anyway — the kerb reads from the colour boundary,
     not from the geometry. */
  const KERB_H = 0.040, ROAD_H = 0.052, LANE = 0.80;

  // How far a road reaches past the last building. 2 keeps one block of frontage
  // around the built-up edge without throwing asphalt across open country.
  const ROAD_REACH = 2;

  /* BRIDGES.

     ROAD_ON has never included water, so every street in the lattice stopped
     dead at the river bank and picked up again on the far side -- two road
     networks with a gap between them, in a game whose whole street grid is
     supposed to read as one town. A water tile is spanned when the run of water
     it belongs to is bounded by PAVED road on both banks along the same axis:
     that way a bridge only appears where a road genuinely wanted to cross, and
     a river running past the edge of an undeveloped block stays a river.

     Deck heights: the water surface sits WATER_DROP below ground, so a deck at
     BRIDGE_H clears it by about a fifth of a tile, which is enough to read as a
     span at this camera angle without becoming a viaduct. */
  const BRIDGE_H = 0.115, BRIDGE_W = 0.88, RAIL_H = 0.105;

  function addRoads(tiles, S) {
    const streets = tiles.filter(t => t.street && ROAD_ON.has(t.type));
    const spans = tiles.filter(t => t.street && t.type === 'water');
    roadTiles = streets; roadPaved = null; roadsDirty = true;
    bridgeTiles = spans;
    addBridges(spans);
    if (!streets.length) { roadMeshes = null; return; }

    const walkMat = new THREE.MeshStandardMaterial({ color: srgb('#a8a49b'), roughness: 0.95 });
    const roadMat = new THREE.MeshStandardMaterial({ color: srgb('#43434a'), roughness: 0.92 });
    const markMat = new THREE.MeshStandardMaterial({ color: srgb('#e6e0cc'), roughness: 0.8 });

    const walk = new THREE.InstancedMesh(new THREE.BoxGeometry(1, KERB_H, 1), walkMat, streets.length);
    const road = new THREE.InstancedMesh(new THREE.BoxGeometry(1, ROAD_H, 1), roadMat, streets.length);
    // up to two dashes per straight tile
    const mark = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.012, 1), markMat, streets.length * 2);
    walk.receiveShadow = true; road.receiveShadow = true;
    walk.castShadow = false; road.castShadow = false; mark.castShadow = false;
    // instance bounds start empty and grow as the town does, so leave culling
    // to the group rather than to a bounding sphere computed from nothing
    walk.frustumCulled = false; road.frustumCulled = false; mark.frustumCulled = false;

    roadMeshes = { walk, road, mark };
    worldGroup.add(walk); worldGroup.add(road); worldGroup.add(mark);
    updateRoads(S);
  }

  function addBridges(spans) {
    bridgeMeshes = null;
    if (!spans.length) return;
    // the deck is the road, so it is the road's asphalt; the railings are the
    // pale concrete that makes a bridge read as a bridge from this far up
    const deckMat = new THREE.MeshStandardMaterial({ color: srgb('#43434a'), roughness: 0.92 });
    const railMat = new THREE.MeshStandardMaterial({ color: srgb('#cfc6ac'), roughness: 0.85 });
    const pierMat = new THREE.MeshStandardMaterial({ color: srgb('#6d6459'), roughness: 0.95 });
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const deck = new THREE.InstancedMesh(unit, deckMat, spans.length);
    const rail = new THREE.InstancedMesh(unit, railMat, spans.length * 2);
    const pier = new THREE.InstancedMesh(unit, pierMat, spans.length * 2);
    for (const m of [deck, rail, pier]) {
      m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
      worldGroup.add(m);
    }
    bridgeMeshes = { deck, rail, pier };
  }

  /* Recompute which candidate street tiles are paved and rewrite the instance
     matrices in place. Cheap enough to run whenever the building set changes:
     one pass stamping footprints into a proximity grid, one pass over the
     candidates. Junction and centre-line detection read the PAVED set rather
     than the lattice, so a frontier stub gets no centre line and the last
     junction before open country reads as a corner instead of a crossroads. */
  function updateRoads(S) {
    if (!roadMeshes || !roadTiles) return;
    const N = GRIDN;
    const near = new Uint8Array(N * N);
    for (const b of S.buildings) {
      const sz = b.size || 1;
      const r0 = Math.max(0, b.row - ROAD_REACH), r1 = Math.min(N - 1, b.row + sz - 1 + ROAD_REACH);
      const c0 = Math.max(0, b.col - ROAD_REACH), c1 = Math.min(N - 1, b.col + sz - 1 + ROAD_REACH);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) near[r * N + c] = 1;
    }
    const served = new Uint8Array(N * N);
    for (const t of roadTiles) if (near[t.row * N + t.col]) served[t.row * N + t.col] = 1;

    /* Bridges, before the roads are drawn: a spanned water tile counts as paved
       for junction and centre-line purposes, so the road either side of a
       crossing reads as continuing rather than as two dead ends facing each
       other across the water.

       The test is not "is this water bounded by road on both sides" on its own.
       A river that happens to run along a grid line -- which the Reno one does,
       almost due east-west -- gives a run of a dozen water street tiles with dry
       land at each end, and that passed, so the first version of this laid a
       bridge down the LENGTH of the river instead of across it. Two things fix
       it: a run only counts as a crossing if it is short (nobody threads a
       street grid down a watercourse, and MAX_SPAN is wider than any river on
       these maps), and where both axes qualify the SHORTER run wins, which is
       the one actually going bank to bank. */
    const MAX_SPAN = 4;
    const spanned = new Uint8Array(N * N);      // 0 none, 1 spans along x, 2 along z
    if (bridgeTiles && bridgeTiles.length) {
      const isSpan = new Uint8Array(N * N);
      for (const t of bridgeTiles) isSpan[t.row * N + t.col] = 1;
      // qualifying run length through each tile on each axis; 0 = does not cross
      const runX = new Uint8Array(N * N), runZ = new Uint8Array(N * N);
      for (let r = 0; r < N; r++) {
        let c = 0;
        while (c < N) {
          if (!isSpan[r * N + c]) { c++; continue; }
          let c1 = c;
          while (c1 + 1 < N && isSpan[r * N + c1 + 1]) c1++;
          const len = c1 - c + 1;
          const bounded = c - 1 >= 0 && served[r * N + c - 1] &&
                          c1 + 1 < N && served[r * N + c1 + 1];
          if (bounded && len <= MAX_SPAN)
            for (let k = c; k <= c1; k++) runX[r * N + k] = len;
          c = c1 + 1;
        }
      }
      for (let c = 0; c < N; c++) {
        let r = 0;
        while (r < N) {
          if (!isSpan[r * N + c]) { r++; continue; }
          let r1 = r;
          while (r1 + 1 < N && isSpan[(r1 + 1) * N + c]) r1++;
          const len = r1 - r + 1;
          const bounded = r - 1 >= 0 && served[(r - 1) * N + c] &&
                          r1 + 1 < N && served[(r1 + 1) * N + c];
          if (bounded && len <= MAX_SPAN)
            for (let k = r; k <= r1; k++) runZ[k * N + c] = len;
          r = r1 + 1;
        }
      }
      // shorter run wins; a crossroads in the middle of a river is not a thing
      spanCount = 0;
      for (let i = 0; i < N * N; i++) {
        const a = runX[i], b = runZ[i];
        if (!a && !b) continue;
        spanned[i] = (a && (!b || a <= b)) ? 1 : 2;
        spanCount++;
      }
      drawBridges(spanned, N);
    }
    bridgeSpan = spanned;

    for (let i = 0; i < spanned.length; i++) if (spanned[i]) served[i] = 1;
    roadPaved = served;
    // counted here, once, instead of scanned out of stats() on every frame
    pavedCount = 0;
    for (let i = 0; i < served.length; i++) if (served[i]) pavedCount++;

    const walk = roadMeshes.walk, road = roadMeshes.road, mark = roadMeshes.mark;
    const paved = (r, c) => r >= 0 && c >= 0 && r < N && c < N && served[r * N + c] === 1;
    const m = new THREE.Matrix4(), v = new THREE.Vector3(),
      q = new THREE.Quaternion(), s3 = new THREE.Vector3();
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    let mi = 0;
    roadTiles.forEach((t, i) => {
      // a bridged water tile is drawn by drawBridges(), not as kerb and asphalt
      if (!paved(t.row, t.col) || spanned[t.row * N + t.col]) {
        walk.setMatrixAt(i, hidden); road.setMatrixAt(i, hidden); return;
      }
      const x = worldX(t.col), z = worldZ(t.row);
      m.compose(v.set(x, KERB_H / 2, z), q.identity(), s3.set(1, 1, 1));
      walk.setMatrixAt(i, m);

      const runsZ = paved(t.row - 1, t.col) || paved(t.row + 1, t.col);
      const runsX = paved(t.row, t.col - 1) || paved(t.row, t.col + 1);
      const junction = runsZ && runsX;
      // inset across the road only, so the carriageway never breaks along it
      const sx = junction ? 1 : (runsZ ? LANE : 1);
      const sz = junction ? 1 : (runsX ? LANE : 1);
      m.compose(v.set(x, ROAD_H / 2, z), q.identity(), s3.set(sx, 1, sz));
      road.setMatrixAt(i, m);

      if (!junction && (runsZ || runsX)) {
        const dl = 0.30, dw = 0.055;
        for (const off of [-0.22, 0.22]) {
          if (runsZ) { v.set(x, ROAD_H + 0.006, z + off); s3.set(dw, 1, dl); }
          else       { v.set(x + off, ROAD_H + 0.006, z); s3.set(dl, 1, dw); }
          m.compose(v, q.identity(), s3);
          mark.setMatrixAt(mi++, m);
        }
      }
    });
    // park the unused dash instances out of sight rather than leaving them at
    // the origin, where they would stack into a bright blob at the map centre
    for (let k = mi; k < mark.count; k++) mark.setMatrixAt(k, hidden);

    walk.instanceMatrix.needsUpdate = true;
    road.instanceMatrix.needsUpdate = true;
    mark.instanceMatrix.needsUpdate = true;
    roadsDirty = false;
    retargetCars(S);
    placeLamps();
  }

  /* Deck, two railings and two piers per spanned tile. Orientation comes from
     the axis the span was found on, applied as a scale swap on one unit box --
     the same trick the carriageway inset uses -- so a bridge of any length is
     just its tiles drawn end to end. */
  function drawBridges(spanned, N) {
    if (!bridgeMeshes || !bridgeTiles) return;
    const { deck, rail, pier } = bridgeMeshes;
    const m = new THREE.Matrix4(), v = new THREE.Vector3(),
      q = new THREE.Quaternion(), s3 = new THREE.Vector3();
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    let ri = 0, pi = 0;
    bridgeTiles.forEach((t, i) => {
      const dir = spanned[t.row * N + t.col];
      if (!dir) { deck.setMatrixAt(i, hidden); return; }
      const x = worldX(t.col), z = worldZ(t.row);
      const alongX = dir === 1;
      const dx = alongX ? 1 : BRIDGE_W, dz = alongX ? BRIDGE_W : 1;
      m.compose(v.set(x, BRIDGE_H, z), q.identity(), s3.set(dx, 0.07, dz));
      deck.setMatrixAt(i, m);

      const off = BRIDGE_W / 2;
      for (const sgn of [-1, 1]) {
        if (alongX) { v.set(x, BRIDGE_H + RAIL_H / 2, z + sgn * off); s3.set(1, RAIL_H, 0.08); }
        else        { v.set(x + sgn * off, BRIDGE_H + RAIL_H / 2, z); s3.set(0.08, RAIL_H, 1); }
        m.compose(v, q.identity(), s3);
        rail.setMatrixAt(ri++, m);
      }
      // piers only on every other tile: a pile under every metre of a short
      // span reads as a wall in the water rather than a bridge
      const even = ((alongX ? t.col : t.row) & 1) === 0;
      for (const sgn of [-1, 1]) {
        if (!even) { pier.setMatrixAt(pi++, hidden); continue; }
        const px = alongX ? x + sgn * 0.28 : x;
        const pz = alongX ? z : z + sgn * 0.28;
        m.compose(v.set(px, BRIDGE_H / 2 - 0.14, pz), q.identity(), s3.set(0.12, 0.42, 0.12));
        pier.setMatrixAt(pi++, m);
      }
    });
    for (let k = ri; k < rail.count; k++) rail.setMatrixAt(k, hidden);
    for (let k = pi; k < pier.count; k++) pier.setMatrixAt(k, hidden);
    deck.instanceMatrix.needsUpdate = true;
    rail.instanceMatrix.needsUpdate = true;
    pier.instanceMatrix.needsUpdate = true;
  }

  /* --------------------------- traffic ---------------------------------
     A street grid with nothing moving on it is scenery. Cars are the cheapest
     possible thing that makes the town look inhabited, and they cost almost
     nothing: one InstancedMesh of boxes, a second of headlight quads, and a
     scalar position along the tile a car is currently crossing.

     They drive on the PAVED set -- the same array the road geometry is built
     from -- so traffic appears exactly where development has reached and drives
     over the bridges without knowing what a bridge is. At a junction a car
     prefers to carry straight on and turns only when it has to, which is enough
     to look like traffic and avoids the drunken-walk look of picking uniformly.
     Reversing is a last resort, so a car in a cul-de-sac backs out rather than
     freezing.

     Speeds and counts are deliberately low: this is a 40x40 board seen from a
     long way up, and a hundred cars at speed reads as an ant farm rather than
     a town. */
  const CAR_MAX = 80, CAR_SPEED = 1.25;      // tiles per second at 1x
  const CAR_COLORS = ['#c8483c', '#3f6fa8', '#e0e2e4', '#4a4f57', '#d8a33a',
                      '#4f8a5b', '#8e6bb0', '#c9c2ae'];
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];   // dcol, drow
  let carMesh = null, carLamp = null, cars = null, carActive = 0, lastFlow = 0;

  /* Where trips start and end. A car with a random walk goes nowhere in
     particular, and it shows: traffic that turns at random reads as debris
     blowing down the street. These are real journeys -- a house to an office, a
     warehouse to a school -- so the roads that carry the town's actual traffic
     are the busy ones, and the lane out to the data centre fills up because
     somebody works there.

     An "access tile" is the paved tile a building fronts onto: the trip is
     really door to door, but the driving happens on the road network, so each
     end of a journey is the kerb outside. */
  let homeStops = [], workStops = [];

  const HOME_KIND = new Set(['home', 'townhouse', 'apartment']);
  // everywhere somebody drives TO: jobs, errands, and the school run
  const WORK_KIND = new Set(['office', 'warehouse', 'datacenter', 'civic', 'shop', 'plant']);

  function accessTile(b) {
    const sz = b.size || 1;
    for (let r = b.row - 1; r <= b.row + sz; r++)
      for (let c = b.col - 1; c <= b.col + sz; c++) {
        const onRing = r < b.row || r >= b.row + sz || c < b.col || c >= b.col + sz;
        if (onRing && pavedAt(r, c)) return r * GRIDN + c;
      }
    return -1;
  }

  function buildStops(S) {
    homeStops.length = 0; workStops.length = 0;
    if (!S) return;
    for (const b of S.buildings) {
      const kind = b.kind === 'plant' ? 'plant' : b.kind;
      const home = HOME_KIND.has(kind), work = WORK_KIND.has(kind);
      if (!home && !work) continue;
      const a = accessTile(b);
      if (a < 0) continue;
      (home ? homeStops : workStops).push(a);
    }
  }

  /* Flood the road network from one tile.

     Deliberately NOT a point-to-point search. The paved set is frequently in
     several disconnected pieces -- each starting plant paves its own island out
     in the desert long before any street links them -- so picking a random
     destination and routing to it fails most of the time, and the roads simply
     stayed empty. Flooding once from the origin and then choosing among the
     stops the flood actually reached costs the same single pass and always
     produces a journey somebody could really make.

     Scratch buffers are allocated once and reused; `seen` is stamped with a
     rising sequence number rather than cleared, so a route costs one pass over
     the reachable network and no allocation at all. A 40x40 board caps that at
     1600 cells, and only a handful of cars re-route in any one frame. */
  let bfsSeen = null, bfsPrev = null, bfsQueue = null, bfsStamp = 0, bfsCount = 0;
  function floodFrom(from) {
    const N = GRIDN, n = N * N;
    if (!bfsSeen || bfsSeen.length !== n) {
      bfsSeen = new Int32Array(n); bfsPrev = new Int32Array(n);
      bfsQueue = new Int32Array(n); bfsStamp = 0;
    }
    const stamp = ++bfsStamp;
    let head = 0, tail = 0;
    bfsQueue[tail++] = from; bfsSeen[from] = stamp; bfsPrev[from] = -1;
    while (head < tail) {
      const cur = bfsQueue[head++];
      const r = (cur / N) | 0, c = cur - r * N;
      for (let d = 0; d < 4; d++) {
        const nr = r + DIRS[d][1], nc = c + DIRS[d][0];
        if (nr < 0 || nc < 0 || nr >= N || nc >= N) continue;
        const k = nr * N + nc;
        if (bfsSeen[k] === stamp || !roadPaved[k]) continue;
        bfsSeen[k] = stamp; bfsPrev[k] = cur; bfsQueue[tail++] = k;
      }
    }
    bfsCount = tail;
    return stamp;
  }
  const reached = (stamp, k) => k >= 0 && bfsSeen[k] === stamp;
  function pathTo(to) {
    const path = [];
    for (let k = to; k !== -1; k = bfsPrev[k]) path.push(k);
    path.reverse();
    return path;
  }

  /* RUSH HOUR. Two peaks an hour or so after sunrise and before sunset, a
     midday plateau of errands, and a near-empty road network in the small
     hours. `homeward` is the share of trips running work-to-home, so the
     morning flows one way and the evening flows back. */
  function trafficPhase(t) {
    const D = dayCurve();
    const am = D.start + D.dawn * 1.1, pm = D.end - D.dusk * 1.3;
    const g = (c) => Math.exp(-Math.pow((t - c) / 0.05, 2));
    const amP = g(am), pmP = g(pm);
    const day = dayAmount(t);
    const level = Math.min(1.25, 0.16 + 0.5 * day + 0.6 * Math.max(amP, pmP));
    const peak = Math.max(amP, pmP);
    const homeward = peak < 0.2 ? 0.5 : (pmP > amP ? 0.9 : 0.1);
    return { level, homeward };
  }

  function addCars() {
    const body = new THREE.BoxGeometry(0.30, 0.13, 0.17);
    const lampGeo = new THREE.BoxGeometry(0.055, 0.045, 0.045);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.15 });
    const lampMat = new THREE.MeshStandardMaterial({
      color: srgb('#fff3c4'), emissive: srgb('#ffe9a8'), emissiveIntensity: 1.6,
    });
    carMesh = new THREE.InstancedMesh(body, bodyMat, CAR_MAX);
    carLamp = new THREE.InstancedMesh(lampGeo, lampMat, CAR_MAX * 2);
    carMesh.castShadow = true; carMesh.receiveShadow = false;
    carLamp.castShadow = false; carLamp.receiveShadow = false;
    carMesh.frustumCulled = false; carLamp.frustumCulled = false;
    const c3 = new THREE.Color();
    for (let i = 0; i < CAR_MAX; i++) {
      c3.set(srgb(CAR_COLORS[i % CAR_COLORS.length]));
      carMesh.setColorAt(i, c3);
    }
    if (carMesh.instanceColor) carMesh.instanceColor.needsUpdate = true;
    cars = [];
    for (let i = 0; i < CAR_MAX; i++) cars.push({ path: null, leg: 0, t: 0, live: false, wait: 0 });
    carActive = 0;
    worldGroup.add(carMesh); worldGroup.add(carLamp);
  }

  function pavedAt(r, c) {
    return !!(roadPaved && r >= 0 && c >= 0 && r < GRIDN && c < GRIDN && roadPaved[r * GRIDN + c]);
  }
  function deckAt(idx) {
    return bridgeSpan && bridgeSpan[idx] ? BRIDGE_H + 0.035 : ROAD_H + 0.065;
  }

  // deterministic-ish pick, so nothing here reaches for Math.random in a frame loop
  let pickSeq = 1;
  function pick(arr) {
    if (!arr.length) return -1;
    pickSeq = (pickSeq * 1103515245 + 12345) & 0x7fffffff;
    return arr[pickSeq % arr.length];
  }

  /* Give a car a journey. Kept to a budget per frame: a route is a BFS over the
     road network, and forty cars all arriving on the same frame would be forty
     of them at once. Cars without a route simply wait, which is what a car
     between journeys does anyway. */
  let routeBudget = 0;
  const _pool = [];
  function newTrip(car, homeward) {
    if (routeBudget <= 0) { car.wait = 0.2; return false; }
    const from = pick(homeward ? workStops : homeStops);
    if (from < 0) { car.wait = 0.5; return false; }
    routeBudget--;
    const stamp = floodFrom(from);

    /* Destinations the flood reached, in preference order: the right kind of
       trip first, then any stop at all, then -- on an island with nothing else
       on it -- the far end of the island, so an isolated cluster still has
       something moving on it rather than sitting dead. */
    _pool.length = 0;
    const want = homeward ? homeStops : workStops;
    for (const k of want) if (k !== from && reached(stamp, k)) _pool.push(k);
    if (!_pool.length) {
      const other = homeward ? workStops : homeStops;
      for (const k of other) if (k !== from && reached(stamp, k)) _pool.push(k);
    }
    let to = pick(_pool);
    if (to < 0 && bfsCount > 3) to = bfsQueue[bfsCount - 1];   // furthest tile flooded
    if (to < 0 || to === from) { car.wait = 0.6; return false; }

    const path = pathTo(to);
    if (path.length < 3) { car.wait = 0.4 + (pickSeq % 100) / 250; return false; }
    car.path = path; car.leg = 0; car.t = 0; car.live = true;
    return true;
  }

  function retargetCars(S) {
    if (!cars || !roadPaved) return;
    buildStops(S || boundState);
    // a car whose road was demolished out from under it goes back in the pool
    for (const car of cars) {
      if (!car.live || !car.path) continue;
      for (const k of car.path) if (!roadPaved[k]) { car.live = false; car.path = null; break; }
    }
  }

  const _cm = new THREE.Matrix4(), _cv = new THREE.Vector3(),
    _cq = new THREE.Quaternion(), _cs = new THREE.Vector3(1, 1, 1);
  const _hidden = new THREE.Matrix4().makeScale(0, 0, 0);

  function updateCars(eff, day, t) {
    if (!carMesh || !cars) return;
    routeBudget = 4;
    const { level, homeward } = trafficPhase(t);
    lastFlow = level;
    // one car per twelve paved tiles at full flow, scaled by the time of day.
    // A hundred cars on a 40x40 board seen from this far up reads as an ant
    // farm rather than a town, so the cap stays low and the peaks are felt as
    // a change rather than as a swarm.
    const pop = homeStops.length && workStops.length
      ? Math.min(CAR_MAX, Math.floor((pavedCount / 12) * level)) : 0;
    carActive = pop;

    const lampsOn = day < 0.45;
    let li = 0;
    for (let i = 0; i < CAR_MAX; i++) {
      const car = cars[i];
      /* Cars over the current allowance are not yanked off the road -- the
         rush-hour curve moves continuously, and culling live cars as it falls
         meant journeys were abandoned halfway and the fleet spent the peak
         thrashing instead of driving. A car above the line simply finishes what
         it is doing and is not given another trip. */
      if (!car.live) {
        if (i < pop) {
          car.wait -= eff;
          if (car.wait <= 0) newTrip(car, (pickSeq & 1023) / 1023 < homeward);
        }
        carMesh.setMatrixAt(i, _hidden);
        carLamp.setMatrixAt(li++, _hidden); carLamp.setMatrixAt(li++, _hidden);
        continue;
      }

      car.t += eff * CAR_SPEED;
      while (car.t >= 1) {
        car.t -= 1; car.leg++;
        if (car.leg >= car.path.length - 1) {   // arrived; park, then set off again
          car.live = false; car.path = null;
          // a short stop at the kerb, not a shift: most of the fleet should be
          // moving at any moment or the roads look emptier than the slot count
          car.wait = 0.25 + ((pickSeq >>> 3) % 100) / 140;
          break;
        }
      }
      if (!car.live) {
        carMesh.setMatrixAt(i, _hidden);
        carLamp.setMatrixAt(li++, _hidden); carLamp.setMatrixAt(li++, _hidden);
        continue;
      }

      const a = car.path[car.leg], b = car.path[car.leg + 1];
      const ar = (a / GRIDN) | 0, ac = a - ar * GRIDN;
      const br = (b / GRIDN) | 0, bc = b - br * GRIDN;
      const dc = bc - ac, dr = br - ar;
      // keep right, the way the centre lines say
      const side = 0.19, ox = -dr * side, oz = dc * side;
      const x = worldX(ac) + dc * car.t + ox;
      const z = worldZ(ar) + dr * car.t + oz;
      const y = deckAt(car.t < 0.5 ? a : b);
      _cq.setFromAxisAngle(AY, dc ? (dc > 0 ? 0 : Math.PI) : (dr > 0 ? -Math.PI / 2 : Math.PI / 2));
      _cm.compose(_cv.set(x, y, z), _cq, _cs);
      carMesh.setMatrixAt(i, _cm);

      if (lampsOn) {
        for (const sgn of [-1, 1]) {
          const lx = x + dc * 0.17 - dr * sgn * 0.05;
          const lz = z + dr * 0.17 + dc * sgn * 0.05;
          _cm.compose(_cv.set(lx, y + 0.01, lz), _cq, _cs);
          carLamp.setMatrixAt(li++, _cm);
        }
      } else { carLamp.setMatrixAt(li++, _hidden); carLamp.setMatrixAt(li++, _hidden); }
    }
    carMesh.instanceMatrix.needsUpdate = true;
    carLamp.instanceMatrix.needsUpdate = true;
  }

  /* STREET LIGHTING.

     Night used to be the town switching off. Window emissives carried it alone,
     which meant the roads -- the thing that gives the place its shape -- simply
     vanished at dusk, and since a year is a day/night cycle you spend a third
     of the game looking at that. Lamps stand on the paved set at a stride, so
     they arrive with development like the roads do, and their heads are the
     only thing that changes: the posts are always there, the glow follows the
     day curve. */
  const LAMP_MAX = 320, LAMP_STRIDE = 3, LAMP_H = 0.42;
  let lampPost = null, lampHead = null, lampHeadMat = null;

  function addLamps() {
    const postGeo = new THREE.BoxGeometry(0.045, LAMP_H, 0.045);
    const headGeo = new THREE.BoxGeometry(0.13, 0.05, 0.13);
    const postMat = new THREE.MeshStandardMaterial({ color: srgb('#4a4f52'), roughness: 0.8 });
    lampHeadMat = new THREE.MeshStandardMaterial({
      color: srgb('#fff0c0'), emissive: srgb('#ffdc8a'), emissiveIntensity: 0.05,
    });
    lampPost = new THREE.InstancedMesh(postGeo, postMat, LAMP_MAX);
    lampHead = new THREE.InstancedMesh(headGeo, lampHeadMat, LAMP_MAX);
    lampPost.castShadow = true; lampPost.receiveShadow = false;
    lampHead.castShadow = false; lampHead.receiveShadow = false;
    lampPost.frustumCulled = false; lampHead.frustumCulled = false;
    worldGroup.add(lampPost); worldGroup.add(lampHead);
  }

  function placeLamps() {
    if (!lampPost || !roadPaved) return;
    const m = new THREE.Matrix4(), v = new THREE.Vector3(),
      q = new THREE.Quaternion(), s3 = new THREE.Vector3(1, 1, 1);
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    let n = 0;
    for (let r = 0; r < GRIDN && n < LAMP_MAX; r++)
      for (let c = 0; c < GRIDN && n < LAMP_MAX; c++) {
        if (!roadPaved[r * GRIDN + c]) continue;
        if ((r % LAMP_STRIDE) || (c % LAMP_STRIDE)) continue;
        if (bridgeSpan && bridgeSpan[r * GRIDN + c]) continue;   // not out over the water
        const x = worldX(c) + 0.36, z = worldZ(r) + 0.36;        // on the kerb, off the carriageway
        m.compose(v.set(x, ROAD_H + LAMP_H / 2, z), q.identity(), s3);
        lampPost.setMatrixAt(n, m);
        m.compose(v.set(x, ROAD_H + LAMP_H, z), q.identity(), s3);
        lampHead.setMatrixAt(n, m);
        n++;
      }
    for (let k = n; k < LAMP_MAX; k++) { lampPost.setMatrixAt(k, hidden); lampHead.setMatrixAt(k, hidden); }
    lampPost.instanceMatrix.needsUpdate = true;
    lampHead.instanceMatrix.needsUpdate = true;
  }

  /* --------------------------- wind ------------------------------------
     Airborne motes streaming along the prevailing wind. Two jobs: they make
     the wind an on-screen fact rather than a number buried in the wind-farm
     card, and they tie the smoke plumes to something — the plumes lean the
     same way the air is visibly moving.

     One InstancedMesh of stretched quads. Each mote rides a scalar 0..1 along
     a travel line a little longer than the map, offset laterally across the
     wind, so the field wraps seamlessly with no per-particle bookkeeping.
     Unlit, so no shadow or lighting cost.

     Both spans are kept close to the board on purpose: spread across twice the
     map in each direction, three quarters of the motes sat outside the camera
     and the wind looked like nothing was happening. */
  const WIND_MOTES = 110;
  let windMesh = null, windDat = null, windMat = null;

  function addWind() {
    const rnd = seedRand(1337);
    const g = new THREE.PlaneGeometry(1, 1);
    windMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.30, fog: false,
      depthWrite: false, side: THREE.DoubleSide,
    });
    windMesh = new THREE.InstancedMesh(g, windMat, WIND_MOTES);
    windMesh.frustumCulled = false;
    windMesh.renderOrder = 3;
    windMesh.castShadow = false; windMesh.receiveShadow = false;
    windDat = [];
    for (let i = 0; i < WIND_MOTES; i++) {
      windDat.push({
        // arrive in ~7 waves rather than uniformly: gusts, not a steady fall
        t: (i % 7) / 7 + rnd() * 0.09,
        lat: (rnd() - 0.5) * GRIDN * 1.06,         // offset across the wind
        // Height is the whole difference between wind and rain. Scattering
        // motes up to 5 units built a vertical field, which is precipitation.
        // Air moving over ground shows itself near the ground, as dust and
        // debris skimming the surface, so the band is kept shallow — high
        // enough to read against the terrain, nowhere near tall enough to
        // look like something falling out of the sky.
        y: 0.40 + rnd() * rnd() * 1.9,
        len: 5.0 + rnd() * 7.0,                    // long streaks, not dashes
        thin: 0.30 + rnd() * 0.26,                 // see the note on rasterisation
        spd: 0.85 + rnd() * 0.5,
        bob: rnd() * Math.PI * 2,
      });
    }
    worldGroup.add(windMesh);
  }

  const _wq = new THREE.Quaternion(), _wv = new THREE.Vector3(),
        _ws = new THREE.Vector3(), _wm = new THREE.Matrix4(),
        _qFlat = new THREE.Quaternion(), _qYaw = new THREE.Quaternion(),
        _axX = new THREE.Vector3(1, 0, 0), _axY = new THREE.Vector3(0, 1, 0);
  function updateWind(S, day) {
    if (!windMesh) return;
    // windier cities push more air past you; calm ones barely stir
    const gust = 0.75 + 0.45 * ((S.city && S.city.windMult) || 1);
    const L = GRIDN * 1.34;
    /* Lay each streak almost flat on the ground and align its long axis with
       the wind. The quad's long axis is local +X; rotating -90 degrees about X
       drops it into the world XZ plane with +X preserved, then a yaw about Y
       swings it onto the wind vector. The small tilt back off flat is only so
       the streak still catches the eye under a 30-degree camera.

       Thickness has a hard floor. The scene renders into a buffer at
       1/PIXEL_SCALE, which works out near 8px per world unit at default zoom,
       so a streak thinner than about 0.25 units is under a pixel wide, gets
       dropped by the rasteriser and the whole system silently disappears —
       measured at 274 lit pixels across the entire canvas before this. */
    _qFlat.setFromAxisAngle(_axX, -Math.PI / 2 + 0.95);
    _qYaw.setFromAxisAngle(_axY, Math.atan2(-WIND_DIR.z, WIND_DIR.x));
    _wq.copy(_qYaw).multiply(_qFlat);
    for (let i = 0; i < WIND_MOTES; i++) {
      const d = windDat[i];
      // noticeably faster than anything falls — horizontal speed is what reads
      // as wind rather than weather
      const t = fract(d.t + animTime * 0.115 * d.spd * gust);
      const along = t * L - L / 2;
      const x = WIND_DIR.x * along - WIND_DIR.z * d.lat;
      const z = WIND_DIR.z * along + WIND_DIR.x * d.lat;
      const y = d.y + Math.sin(animTime * 1.3 * d.spd + d.bob) * 0.07;
      // fade in and out at the ends of the run so nothing pops at the wrap,
      // and again past the board edge so streaks do not hang over open sky
      const fade = Math.min(1, Math.min(t * 6, (1 - t) * 6));
      const over = Math.max(Math.abs(x), Math.abs(z)) - GRIDN / 2;
      const edge = over <= 0 ? 1 : Math.max(0, 1 - over / 3);
      _wv.set(x, y, z);
      _ws.set(d.len * (0.35 + 0.65 * fade) * edge, d.thin * (0.4 + 0.6 * edge), 1);
      _wm.compose(_wv, _wq, _ws);
      windMesh.setMatrixAt(i, _wm);
    }
    windMesh.instanceMatrix.needsUpdate = true;
    // barely there in daylight, a touch brighter against the night sky
    windMat.opacity = 0.34 + 0.16 * (1 - day);
  }

  /* --------------------------- buildings ------------------------------ */
  function addBuilding(S, b) {
    if (S !== boundState || !worldGroup) return;     // world not built (yet) for this state
    if (recByBuilding.has(b)) return;
    roadsDirty = true;                               // the road network follows development
    const key = b.plant || b.kind;
    const builder = BUILDERS[key];
    if (!builder) return;
    const tile = S.tiles[b.row][b.col];
    const rec = { b, group: new THREE.Group(), winMats: [], puffs: [], rotor: null, nb: tile.nb };
    G = rec.group; CURREC = rec;
    const seed = ((b.col * 73856093) ^ (b.row * 19349663)) >>> 0;
    builder(rec, seed);
    G = null; CURREC = null;
    // Densify smoke/steam into fuller plumes: clone each emitter at staggered
    // phases so the drifting trail reads as continuous. The trail now runs most
    // of the way across the map, so it needs more links in the chain to avoid
    // looking like a dotted line — affordable because the puff sphere dropped
    // from ~560 to ~190 triangles.
    const COPIES = 10, basePuffs = rec.puffs.slice();
    for (const p of basePuffs) for (let k = 1; k < COPIES; k++) {
      const m = p.mesh.clone();        // shares geometry + material (cheap)
      rec.group.add(m);
      rec.puffs.push({ mesh: m, baseX: p.baseX, baseY: p.baseY, baseZ: p.baseZ,
        phase: p.phase + k / COPIES, baseS: p.baseS.clone() });
    }
    const n = b.size || 1;
    rec.group.position.set(
      worldX(b.col) + (n - 1) / 2,
      tile.type === 'water' ? -WATER_DROP : 0,
      worldZ(b.row) + (n - 1) / 2);
    // hide decoration billboards under the new footprint
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    rec.hiddenProps = [];
    for (let dr = 0; dr < n; dr++) for (let dc = 0; dc < n; dc++) {
      const list = propByTile.get((b.row + dr) * GRIDN + (b.col + dc));
      if (!list) continue;
      for (const p of list) {
        p.mesh.setMatrixAt(p.idx, zero);
        p.mesh.instanceMatrix.needsUpdate = true;
        rec.hiddenProps.push(p);
      }
    }
    /* Face the street. Buildings used to take a random quarter turn, which is
       why a finished block looked like scattered furniture rather than an
       address — real ones front onto the road they are served by. Every model
       is authored with its entrance on blender -y, which maps to three +z, so
       a building at rest faces the next row down; the yaw below turns that
       front toward whichever neighbouring tile is carriageway. Buildings with
       no road adjacent (deep infill) keep the default and read as backland. */
    if (FRONTS_STREET.has(key)) {
      const n = b.size || 1;
      const isRoad = (r, c) => { const t2 = S.tiles[r] && S.tiles[r][c]; return !!(t2 && t2.street); };
      let faceZ = 0, faceX = 0;
      for (let k = 0; k < n; k++) {
        if (isRoad(b.row + n, b.col + k)) faceZ = 1;
        else if (isRoad(b.row - 1, b.col + k)) faceZ = -1;
        if (isRoad(b.row + k, b.col + n)) faceX = 1;
        else if (isRoad(b.row + k, b.col - 1)) faceX = -1;
      }
      // corner plots front onto one of the two streets, picked by the tile hash
      if (faceZ && faceX) { if (seed & 1) faceZ = 0; else faceX = 0; }
      if (faceX) rec.group.rotation.y = faceX > 0 ? Math.PI / 2 : -Math.PI / 2;
      else if (faceZ < 0) rec.group.rotation.y = Math.PI;
      else rec.group.rotation.y = 0;
    }
    // cached once: the per-frame puff drift needs the group's yaw to rotate a
    // world-space wind vector into this building's frame, and calling trig for
    // every puff on every building on every frame would be absurd for four
    // possible angles
    rec.cosY = Math.cos(rec.group.rotation.y);
    rec.sinY = Math.sin(rec.group.rotation.y);
    const s = Math.max(0.001, b.scale ?? 1);
    rec.group.scale.set(s, s, s);
    worldGroup.add(rec.group);
    recs.push(rec);
    recByBuilding.set(b, rec);
  }

  function removeBuilding(b) {
    const rec = recByBuilding.get(b);
    if (!rec) return;
    worldGroup.remove(rec.group);
    disposeGroup(rec.group);
    for (const p of rec.hiddenProps || []) {     // restore hidden decorations
      p.mesh.setMatrixAt(p.idx, p.matrix);
      p.mesh.instanceMatrix.needsUpdate = true;
    }
    recByBuilding.delete(b);
    recs = recs.filter(r => r !== rec);
    roadsDirty = true;
  }

  /* --------------------------- camera controls ------------------------ */
  const _ray = new THREE.Raycaster();
  const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const _v3 = new THREE.Vector3();
  function groundPoint(mx, my, out) {
    const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    _v3.set((mx / w) * 2 - 1, -(my / h) * 2 + 1, 0);
    _ray.setFromCamera(_v3, camera);
    return _ray.ray.intersectPlane(_groundPlane, out || new THREE.Vector3());
  }
  function pickTile(mx, my) {
    const p = groundPoint(mx, my);
    if (!p) return null;
    const col = Math.floor(p.x + GRIDN / 2), row = Math.floor(p.z + GRIDN / 2);
    if (col < 0 || row < 0 || col >= GRIDN || row >= GRIDN) return null;
    return { col, row };
  }
  /* The four corners of the canvas, unprojected onto the ground, in tile
     coordinates. Under a 45-degree yaw the visible region is a diamond in tile
     space, not an axis-aligned box, so the minimap has to draw the real quad —
     and reusing the same unprojection the mouse uses means it cannot drift out
     of agreement with what clicking actually hits. Corners can fall off the
     ground plane entirely when zoomed out, so they are not clamped here. */
  function viewQuad() {
    const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    const out = [];
    for (const [x, y] of [[0, 0], [w, 0], [w, h], [0, h]]) {
      const g = groundPoint(x, y);
      if (!g) return null;
      out.push({ col: g.x + GRIDN / 2, row: g.z + GRIDN / 2 });
    }
    return out;
  }

  // centre the camera on a tile — the minimap's click target
  function lookAtTile(col, row) {
    CAM.tx = worldX(col); CAM.tz = worldZ(row);
    updateCamera();
  }

  const _p0 = new THREE.Vector3(), _p1 = new THREE.Vector3();
  function pan(x0, y0, x1, y1) {
    if (!groundPoint(x0, y0, _p0) || !groundPoint(x1, y1, _p1)) return;
    CAM.tx -= _p1.x - _p0.x;
    CAM.tz -= _p1.z - _p0.z;
    updateCamera();
  }
  function zoomAt(mx, my, f) {
    groundPoint(mx, my, _p0);
    CAM.zoom = Math.min(150, Math.max(9, CAM.zoom * f));
    updateCamera();
    if (groundPoint(mx, my, _p1)) { CAM.tx += _p0.x - _p1.x; CAM.tz += _p0.z - _p1.z; }
    updateCamera();
  }
  /* Frame the TOWN, not the board. The 40x40 grid is mostly open country at the
     start — fitting all of it put a village in the middle of a mostly empty
     screen and made the opening read as "nothing here yet". Framing the
     built-up area instead fills the view with the thing you are looking after,
     and zooming out to the whole map is one scroll away.

     Screen extent of a world-space box under the fixed 45 yaw / 30 elevation
     orthographic camera: the two ground axes both project onto screen X at
     cos(45), so width scales with (dx + dz); on screen Y they are foreshortened
     by sin(30) on top of that, and BUILD_HEAD leaves room for a tower at the
     back edge, which is the tallest thing that can stick up out of the box. */
  const BUILD_HEAD = 9;
  function centerOn(bounds) {
    const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
    // Called with no argument (the C key) means "put me back where I started",
    // which is the town — not the empty board the town sits on.
    if (!bounds) bounds = builtBounds(boundState, 4);
    let c0 = 0, c1 = GRIDN - 1, r0 = 0, r1 = GRIDN - 1;
    if (bounds) { c0 = bounds.c0; c1 = bounds.c1; r0 = bounds.r0; r1 = bounds.r1; }
    CAM.tx = (worldX(c0) + worldX(c1)) / 2;
    CAM.tz = (worldZ(r0) + worldZ(r1)) / 2;
    const dx = c1 - c0 + 1, dz = r1 - r0 + 1;
    const span = dx + dz;
    const sw = 0.72 * span, sh = 0.36 * span + BUILD_HEAD;
    // the upper clamp stops a three-building sandbox from opening nose-first
    CAM.zoom = Math.max(12, Math.min(46, w / sw, h / sh));
    updateCamera();
  }

  /* The bounding box of everything built, padded so the edge of town is not
     flush against the edge of the screen. Falls back to the whole board when
     there is nothing on it yet. */
  function builtBounds(S, pad) {
    if (!S || !S.buildings.length) return null;
    let c0 = Infinity, c1 = -Infinity, r0 = Infinity, r1 = -Infinity;
    for (const b of S.buildings) {
      const sz = b.size || 1;
      if (b.col < c0) c0 = b.col;
      if (b.row < r0) r0 = b.row;
      if (b.col + sz - 1 > c1) c1 = b.col + sz - 1;
      if (b.row + sz - 1 > r1) r1 = b.row + sz - 1;
    }
    return {
      c0: Math.max(0, c0 - pad), c1: Math.min(GRIDN - 1, c1 + pad),
      r0: Math.max(0, r0 - pad), r1: Math.min(GRIDN - 1, r1 + pad),
    };
  }

  /* --------------------------- hover highlight ------------------------ */
  /* SMOG ON THE GROUND.

     game.js keeps a smog field over the tile grid (see POLLUTION there); this
     is what makes it visible. Every land tile already carries a per-instance
     colour -- a small brightness jitter so the ground is not flat -- so the
     tint costs nothing extra: multiply that colour toward a dry yellow, then
     toward dead brown, and grass under a plume goes from green to straw to
     bare dirt. It reverses on its own as the field decays, which is what makes
     demolishing the coal plant feel like it did something.

     Called at the year boundary rather than per frame; sixteen hundred tiles is
     cheap once a year and pointless sixty times a second. Only tiles that are
     currently tinted or need to be are touched, so a clean map costs one pass
     of comparisons and no buffer upload at all. */
  const SMOG_DRY = new THREE.Color(1.00, 0.88, 0.54);
  const SMOG_DEAD = new THREE.Color(0.62, 0.50, 0.37);
  const _sc = new THREE.Color(), _st = new THREE.Color();
  function setSmog(S) {
    if (!S || !S.smog || !tileInfo.length) return;
    const touched = new Set();
    for (let r = 0; r < GRIDN; r++) for (let c = 0; c < GRIDN; c++) {
      const i = r * GRIDN + c, info = tileInfo[i];
      if (!info) continue;
      const t = S.tiles[r][c];
      if (t.type === 'water') continue;          // a river does not dry out
      const v = S.smog[i] || 0;
      const lit = v > 0.02;
      if (!lit && !info.smogged) continue;
      _sc.copy(info.baseColor);
      if (lit) {
        _st.setRGB(1, 1, 1)
          // steep at the bottom end: the first hint of a plume should be
          // visible in the year it arrives, not three years later
          .lerp(SMOG_DRY, Math.min(1, v * 3))
          .lerp(SMOG_DEAD, Math.max(0, (v - 0.45) * 1.8));
        _sc.multiply(_st);
      }
      info.mesh.setColorAt(info.idx, _sc);
      info.smogged = lit;
      touched.add(info.mesh);
    }
    for (const m of touched) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  /* Counts of the things that are generated rather than placed, for checking
     from the console or a test. Everything here is instanced and reachable
     only from inside this module, so without it "did that bridge get built or
     am I looking at a coincidence" is answered by squinting at a screenshot. */
  function stats() {
    let cars = 0;
    if (carsList()) for (const c of carsList()) if (c.live) cars++;
    return { pavedTiles: pavedCount, bridgeTiles: spanCount,
             carsMoving: cars, carsAllowed: carActive, flow: +lastFlow.toFixed(2),
             homeStops: homeStops.length, workStops: workStops.length,
             lamps: lampPost ? LAMP_MAX : 0 };
  }
  const carsList = () => cars;

  function setHover(col, row, size, state) {
    if (!hoverMesh) return;
    if (col == null) { hoverMesh.visible = false; return; }
    hoverMesh.visible = true;
    hoverMesh.scale.set(size, size, 1);
    hoverMesh.position.set(worldX(col) + (size - 1) / 2, 0.02, worldZ(row) + (size - 1) / 2);
    const m = hoverMesh.material;
    if (state === 'ok') { m.color.set(0x44ff66); m.opacity = 0.38; }
    else if (state === 'bad') { m.color.set(0xff4444); m.opacity = 0.38; }
    else { m.color.set(0xffffff); m.opacity = 0.22; }
  }

  /* --------------------------- day/night ------------------------------
     The curve itself lives in game.js (see THE DAY CURVE there) and is read
     off window.DAY, because the sky and the solar output have to be the same
     function. They used to be two copies of it in two files, which is a bug
     waiting for someone to tune one of them. Read lazily, so load order
     between the two scripts does not matter. */
  const DAY_FALLBACK = { start: 0.04, end: 0.72, dawn: 0.10, dusk: 0.10 };
  function dayCurve() { return window.DAY || DAY_FALLBACK; }
  function dayAmount(t) {
    const D = dayCurve();
    if (D.amount) return D.amount(t);
    if (t <= D.start || t >= D.end) return 0;
    if (t < D.start + D.dawn) return (t - D.start) / D.dawn;
    if (t > D.end - D.dusk) return (D.end - t) / D.dusk;
    return 1;
  }
  /* Dawn and dusk came out as sludge. The sky was night-blue lerped toward day
     by the light level and THEN toward warm -- so at sunrise, when the light
     level is near zero, the warm tint was being mixed into near-black and the
     result was mud rather than a sunrise. The warm colour is lifted and the
     mix now runs the other way at low light: the horizon colour leads and the
     night is what fades out of it. */
  const SKY_NIGHT = new THREE.Color('#0b1026'), SKY_DAY = new THREE.Color('#a8cdef'),
    SKY_WARM = new THREE.Color('#f0a463');
  const SUN_WARM = new THREE.Color('#ffd9a0'), SUN_WHITE = new THREE.Color('#fff7e8');
  const _sky = new THREE.Color();
  /* Fit the shadow frustum to what is actually built.

     It was pinned to the whole 40x40 board, so a 2048 map spread across 68
     world units gave 30 texels per tile no matter how small the town was --
     and a town is usually a fraction of the board. Fitting it to the built
     bounds is free and typically doubles the effective resolution; it is
     rechecked only when the building set changes, since re-deriving it every
     frame would cost more than it saves. */
  let shadowFitAt = -1;
  function fitShadow(S) {
    if (!sun || !S) return;
    if (shadowFitAt === S.buildings.length) return;
    shadowFitAt = S.buildings.length;
    const b = builtBounds(S, 5);
    if (!b) return;
    const cx = (worldX(b.c0) + worldX(b.c1)) / 2, cz = (worldZ(b.r0) + worldZ(b.r1)) / 2;
    // the sun sweeps east to west, so the frustum has to cover the diagonal of
    // the built area plus the length of the longest shadow it can cast
    const half = Math.max(10, Math.max(b.c1 - b.c0, b.r1 - b.r0) * 0.78 + 8);
    const sc = sun.shadow.camera;
    sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half;
    sc.updateProjectionMatrix();
    sunTarget.position.set(cx, 0, cz);
    sunTarget.updateMatrixWorld();
  }

  function updateLights(t) {
    const D = dayCurve(), day = dayAmount(t);
    // golden hour sits on each ramp, so it follows the curve rather than two
    // hard-coded times that silently detach the moment the day gets longer
    const warm = Math.exp(-Math.pow((t - (D.start + D.dawn * 0.6)) / 0.045, 2))
               + Math.exp(-Math.pow((t - (D.end - D.dusk * 0.6)) / 0.045, 2));
    const w = Math.min(1, warm);
    // the golden band is a floor on brightness, not a tint over darkness
    _sky.copy(SKY_NIGHT).lerp(SKY_DAY, Math.max(day, w * 0.55)).lerp(SKY_WARM, w * 0.72);
    scene.background.copy(_sky);

    const p = Math.min(1, Math.max(0, (t - D.start) / (D.end - D.start)));
    const el = (16 + 48 * Math.sin(Math.PI * p)) * Math.PI / 180;
    const ang = (110 + 140 * p) * Math.PI / 180;        // east -> west sweep
    // positioned RELATIVE to the shadow target, which fitShadow() parks over
    // the built-up area -- an absolute position would swing the light
    // direction every time the town's centre moved
    const st = sunTarget.position;
    sun.position.set(st.x + 80 * Math.cos(ang) * Math.cos(el),
                     80 * Math.sin(el),
                     st.z + 80 * Math.sin(ang) * Math.cos(el));
    sun.intensity = 2.3 * day;
    sun.color.copy(SUN_WARM).lerp(SUN_WHITE, Math.min(1, Math.sin(Math.PI * p) * 1.4));
    /* Left on permanently. Toggling castShadow tears down and rebuilds the
       light's shadow state, which recompiles every material's shader -- a
       visible hitch, twice a day, every year. Rendering the map through the
       night costs a fraction of a millisecond and the shadows are invisible
       anyway once the sun's intensity reaches zero. */

    moon.intensity = 0.32 * (1 - day);
    hemi.intensity = 0.18 + 0.75 * day;
    // exposure follows the light: lift the small hours so a night city is
    // legible, and pull noon back so the tone curve has somewhere to go
    renderer.toneMappingExposure = 1.16 - 0.16 * day;
    if (scene.fog) scene.fog.color.copy(_sky);
    /* There used to be a hand-rolled day/night tint here for billboard props.
       The props became real lit geometry a long time ago and the array feeding
       it has been empty ever since -- an every-frame loop over nothing, and a
       comment describing a system that no longer exists. */
    return day;
  }

  /* --------------------------- per-frame ------------------------------ */
  function render(S, t, dt) {
    if (!renderer || !boundState || contextLost) return;
    const eff = S.paused || S.over ? 0 : dt * S.speed;
    animTime += eff;

    fitShadow(S);
    const day = updateLights(t);
    const isNight = day < 0.3;

    // building animations
    for (const rec of recs) {
      const b = rec.b;
      if (b.scale < 1) { const s = Math.max(0.001, b.scale); rec.group.scale.set(s, s, s); }
      else if (rec.group.scale.x !== 1) rec.group.scale.set(1, 1, 1);
      if (rec.rotor) rec.rotor.rotation.z = -animTime * 2.1;
      const gx = rec.group.position.x, gz = rec.group.position.z;
      /* The puff positions below are LOCAL to rec.group, and every building
         that fronts a street is yawed to face its road -- including the data
         centre, which is the only one of those that emits anything. So its
         cooling steam was drifting along the building's own axes: a data centre
         facing north blew its plume north whatever the wind was doing. Power
         plants were never yawed, which is why only the data centres looked
         wrong and why this survived so long.

         The drift is computed in world space and rotated INTO the group's frame
         before it is applied, so every plume on the board leans the same way. */
      const cy = rec.cosY, sy = rec.sinY;
      for (const p of rec.puffs) {
        const ph = fract(animTime * 0.055 + p.phase);   // slower: a long life downwind
        /* Drift is close to LINEAR in age now (a slight ease at birth only).
           The old ph*ph curve meant a puff spent most of its life still near the
           stack and only shot away at the end; linear travel makes the plume a
           continuous ribbon streaming across the map. Rise tapers off with
           sqrt(ph) so the smoke flattens out and lies over the landscape
           instead of climbing out of frame. */
        const travel = ph * (0.22 + 0.78 * ph);          // ~linear, soft start
        /* Turbulence. Without it every copy rides the same straight line at an
           even spacing and the plume reads as beads on a string. Each puff is
           pushed sideways (perpendicular to the wind) and vertically by a
           sinusoid keyed to its own phase, with the amplitude growing downwind
           the way a real plume widens and wanders as it disperses. */
        const wob  = Math.sin(ph * 8.5 + p.phase * 24.7) * 1.15 * ph;
        const lift = Math.sin(ph * 6.1 + p.phase * 11.3) * 0.42 * ph;
        // world-space offset from the stack...
        const dxw = WIND.x * travel - WIND_DIR.z * wob;
        const dzw = WIND.z * travel + WIND_DIR.x * wob;
        // ...rotated into the group's frame to be applied
        p.mesh.position.set(
          p.baseX + dxw * cy - dzw * sy,
          p.baseY + 3.2 * Math.sqrt(ph) + lift,
          p.baseZ + dxw * sy + dzw * cy);
        // born small at the stack, billow outward, and thin out only at the very
        // end of the run so the trail stays readable right across the map
        const env = Math.min(1, Math.min(ph * 10, (1 - ph) * 7));
        /* Fade out past the edge of the board. The trail is sized to cross the
           whole map, so a plume from a plant near the downwind side would
           otherwise leave a line of white blobs hanging over empty sky. Puffs
           share cached materials, so opacity is not per-mesh — shrink instead. */
        // world position for the edge fade: the base is in the rotated frame
        // too, so it has to be turned back out before adding the world drift
        const wx = gx + (p.baseX * cy + p.baseZ * sy) + dxw;
        const wz = gz + (-p.baseX * sy + p.baseZ * cy) + dzw;
        const over = Math.max(Math.abs(wx), Math.abs(wz)) - GRIDN / 2;
        const edge = over <= 0 ? 1 : Math.max(0, 1 - over / 9);
        const sc = env * edge * (0.5 + 2.1 * ph) * (0.75 + 0.5 * fract(p.phase * 7.3));
        p.mesh.scale.set(p.baseS.x * sc, p.baseS.y * sc, p.baseS.z * sc);
      }
      // window glow
      if (rec.winMats.length) {
        const dark = S.blackout && S.blackoutSet.has(rec.nb);
        const glow = isNight && !dark ? 1.4 : 0.05;
        for (const wm of rec.winMats) if (wm.emissiveIntensity !== glow) wm.emissiveIntensity = glow;
      }
    }
    // battery teal strips brighten with state-of-charge (dim when near empty)
    if (battAccMat) battAccMat.emissiveIntensity = 0.15 + 1.35 * (S.batterySoC || 0);

    updateWind(S, day);
    updateCars(eff, day, t);
    if (lampHeadMat) {
      const glow = 1.5 * (1 - Math.min(1, day * 1.6));
      if (lampHeadMat.emissiveIntensity !== glow) lampHeadMat.emissiveIntensity = glow;
    }

    // blackout tile dimming (only rewrite colors when the set changes)
    /* A rolling integer hash rather than spreading the Set into an array and
       joining it into a string. This ran every frame and allocated both, and it
       allocated the most during a blackout -- exactly when the frame is already
       doing the most work. */
    let bk = S.blackout ? 1 : 0;
    for (const nb of S.blackoutSet) bk = (bk * 31 + nb) | 0;
    if (bk !== lastBlackoutKey) {
      lastBlackoutKey = bk;
      const c = new THREE.Color();
      for (const ti of tileInfo) {
        if (!ti) continue;
        const dim = S.blackout && S.blackoutSet.has(ti.nb) ? 0.45 : 1;
        c.copy(ti.baseColor).multiplyScalar(dim);
        ti.mesh.setColorAt(ti.idx, c);
      }
      for (const tm of terrainMeshes) if (tm.instanceColor) tm.instanceColor.needsUpdate = true;
    }

    // smog / clean-air tint overlay
    if (tintEl) {
      const smog = Math.max(0, (0.70 - S.renewPct) / 0.70);
      const layers = [];
      if (smog > 0.01) layers.push(`rgba(80,50,20,${(smog * 0.30).toFixed(3)})`);
      if (S.renewPct > 0.85) layers.push('rgba(40,120,200,0.08)');
      tintEl.style.background = layers.length
        ? layers.map(c => `linear-gradient(${c},${c})`).join(',') : 'none';
    }

    // One repave per frame at most: placing or demolishing sets the flag, a
    // year of organic growth can set it dozens of times before we get here.
    if (roadsDirty && boundState) updateRoads(boundState);

    renderer.render(scene, camera);
  }

  /* --------------------------- public API ----------------------------- */
  function refreshBuilding(S, b) {   // re-build a building's model (e.g. rooftop upgrade)
    removeBuilding(b);
    addBuilding(S, b);
  }

  return {
    init, ready, resize, buildWorld, addBuilding, removeBuilding, refreshBuilding,
    pickTile, pan, zoomAt, centerOn, setHover, render, setPixelScale,
    viewQuad, lookAtTile, setSmog, stats,
  };
})();
