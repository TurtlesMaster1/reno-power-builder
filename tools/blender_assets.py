#!/usr/bin/env python3
"""
Blender headless asset generator for Reno Power Builder.

Builds low-poly, cel-shaded, dark-outlined isometric sprites that match the
existing art (home.png / datacenter.png style): light from upper-left, soft
ground shadow, 2:1 dimetric projection.

Run (headless):
  blender --background --python blender_assets.py -- [key1 key2 ...|all]

Renders raw transparent PNGs to tools/_raw/<key>.png at high res.
A separate PIL post step (postprocess.py) trims + resizes into assets/.
"""
import bpy, bmesh, math, sys, os, json
from mathutils import Vector, Euler, Matrix
from bpy_extras.object_utils import world_to_camera_view

HERE = os.path.dirname(os.path.abspath(__file__))
RAW  = os.path.join(HERE, "_raw")
os.makedirs(RAW, exist_ok=True)

# ----------------------------------------------------------------- args
argv = sys.argv
keys = []
if "--" in argv:
    keys = argv[argv.index("--") + 1:]
if not keys:
    keys = ["all"]

# ----------------------------------------------------------------- color
def s2l(c):
    """sRGB 0-255 (or hex) -> linear float, for Principled base_color."""
    if isinstance(c, str):
        c = c.lstrip("#")
        c = tuple(int(c[i:i+2], 16) for i in (0, 2, 4))
    out = []
    for v in c:
        v = v / 255.0
        out.append(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4)
    return (out[0], out[1], out[2], 1.0)

_mat_cache = {}
def mat(name, hexcol, rough=0.62, metal=0.0, emit=None, emit_str=1.0):
    key = (name, hexcol, rough, metal, emit, emit_str)
    if key in _mat_cache:
        return _mat_cache[key]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = s2l(hexcol)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit is not None:
        bsdf.inputs["Emission Color"].default_value = s2l(emit)
        bsdf.inputs["Emission Strength"].default_value = emit_str
    _mat_cache[key] = m
    return m

# ----------------------------------------------------------------- primitives
CUR = []  # objects of the current asset (for framing + freestyle)

def _finish(obj, material, smooth=False):
    obj.data.materials.append(material)
    # flat shading keeps the low-poly look crisp; smooth for organic shapes
    # (steam puffs, tapered towers) so they don't read as lumpy facets.
    for p in obj.data.polygons:
        p.use_smooth = smooth
    CUR.append(obj)
    return obj

def box(loc, dim, material, rot=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.active_object
    o.scale = (dim[0], dim[1], dim[2])
    if rot:
        o.rotation_euler = Euler([math.radians(a) for a in rot], "XYZ")
    return _finish(o, material)

def cyl(loc, r, depth, material, rot=None, verts=28, smooth=False):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=depth, vertices=verts, location=loc)
    o = bpy.context.active_object
    if rot:
        o.rotation_euler = Euler([math.radians(a) for a in rot], "XYZ")
    return _finish(o, material, smooth)

def cone(loc, r1, r2, depth, material, rot=None, verts=28):
    bpy.ops.mesh.primitive_cone_add(radius1=r1, radius2=r2, depth=depth, vertices=verts, location=loc)
    o = bpy.context.active_object
    if rot:
        o.rotation_euler = Euler([math.radians(a) for a in rot], "XYZ")
    return _finish(o, material)

def sphere(loc, r, material, subd=3):
    bpy.ops.mesh.primitive_ico_sphere_add(radius=r, subdivisions=subd, location=loc)
    o = bpy.context.active_object
    return _finish(o, material)

def uvsphere(loc, r, material, segs=24, rings=16, smooth=True, scale=None):
    """Smooth-shaded sphere for soft organic shapes (steam/smoke puffs, domes)."""
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, segments=segs, ring_count=rings,
                                         location=loc)
    o = bpy.context.active_object
    if scale:
        o.scale = scale
    return _finish(o, material, smooth)

def lathe(loc, profile, material, segs=40, smooth=True):
    """Surface of revolution from a (radius, z) profile — e.g. hyperboloid
    cooling towers. Capped top and bottom."""
    n = len(profile)
    verts, faces = [], []
    for r, z in profile:
        for i in range(segs):
            a = 2 * math.pi * i / segs
            verts.append((r * math.cos(a), r * math.sin(a), z))
    for j in range(n - 1):
        for i in range(segs):
            i2 = (i + 1) % segs
            faces.append((j*segs + i, j*segs + i2, (j+1)*segs + i2, (j+1)*segs + i))
    faces.append(tuple(range(segs - 1, -1, -1)))          # bottom cap
    faces.append(tuple(range((n - 1) * segs, n * segs)))  # top cap
    me = bpy.data.meshes.new("lathe")
    me.from_pydata(verts, [], faces)
    me.validate(); me.update()
    o = bpy.data.objects.new("lathe", me)
    bpy.context.collection.objects.link(o)
    o.location = loc
    return _finish(o, material, smooth)

def prism(loc, dim, material, rot=None):
    """Triangular prism (roof). dim=(width_x, depth_y, height_z). Ridge runs along Y."""
    w, d, h = dim[0]/2, dim[1]/2, dim[2]
    verts = [(-w,-d,0),(w,-d,0),(w,d,0),(-w,d,0),(0,-d,h),(0,d,h)]
    faces = [(0,1,2,3),(0,1,4),(3,2,5),(0,3,5,4),(1,2,5,4)]
    me = bpy.data.meshes.new("prism")
    me.from_pydata(verts, [], faces); me.update()
    o = bpy.data.objects.new("prism", me)
    bpy.context.collection.objects.link(o)
    o.location = loc
    if rot:
        o.rotation_euler = Euler([math.radians(a) for a in rot], "XYZ")
    return _finish(o, material)

# ----------------------------------------------------------------- palette
PVBLUE   = "#22305c"; PVFRAME = "#cfd6e0"
WHITE    = "#eef1f4"; OFFWHITE= "#dfe4ea"
STEEL    = "#9aa3b0"; DKSTEEL = "#6b7480"
CONCRETE = "#cdd0d4"; DKCONC  = "#9a9ea4"
SAND     = "#d8b25e"; SANDLO  = "#b48a3c"
GRASS    = "#6aa84f"; DIRT    = "#7a5a3a"
GREEN    = "#5f8a52"; ROOFGRY = "#8b929c"
HOUSEWL  = "#7ba7d6"; HOUSERF = "#566270"
WATERB   = "#3f8fc0"; DAMCONC = "#bfc3c7"
COALDK   = "#46474d"; COALACC = "#5c5e66"
GASBODY  = "#aeb6c2"; TANK    = "#b9c0c9"
STACKRED = "#b25b46"; STACKWT = "#e7e9ec"
OILBODY  = "#86684a"; OILTANK = "#9a7e58"
BATTERY  = "#b9bec6"; BATTACC = "#3fb6a8"
GEOBODY  = "#8a9a78"; PIPE    = "#b0b6bc"
STEAM    = "#f2f4f6"; SMOKE   = "#8a8c90"
DCBODY   = "#e6e9ee"; DCGLASS = "#5b8fb9"; DCROOF = "#c4cad2"; DCACC = "#3a4658"

# ----------------------------------------------------------------- builders
def b_solar():
    base = mat("solarbase", "#b9b3a4")
    pv   = mat("pv", PVBLUE, rough=0.25)
    fr   = mat("pvframe", PVFRAME, rough=0.5, metal=0.4)
    box((0,0,0.04), (1.85,1.85,0.08), base)
    rows = [-0.62,-0.21,0.20,0.61]
    for ry in rows:
        for rx in (-0.45,0.45):
            # panel: tilted toward upper-left (south-ish)
            cx = rx
            p = box((cx,ry,0.20),(0.78,0.30,0.025), pv, rot=(28,0,0))
            box((cx,ry,0.205),(0.80,0.32,0.012), fr, rot=(28,0,0))
            # little support legs
            box((cx,ry+0.05,0.10),(0.74,0.03,0.16), fr)

def b_rooftop():
    wall = mat("rwall", "#e9dfc4"); roof = mat("rroof", "#737d8b")
    pv   = mat("rpv", "#2d5fc0", rough=0.25, emit="#2d5fc0", emit_str=0.18)
    frm  = mat("rpvframe", "#eef1f5", rough=0.45, metal=0.3)
    door = mat("rdoor", "#7a5a3a"); win = mat("rwin", "#a8c8e6", rough=0.2)
    box((0,0,0.26),(0.62,0.5,0.52), wall)
    prism((0,0,0.52),(0.7,0.56,0.26), roof)
    box((0,-0.26,0.18),(0.14,0.02,0.24), door)
    box((0.31,0.08,0.34),(0.02,0.14,0.14), win)
    # solar array on the camera-facing (+X) roof slope: white mounting frame
    # plus a 2x2 grid of bright blue panels so it clearly reads as PV.
    th = math.atan2(0.26, 0.35)            # roof slope angle
    sn, cs = math.sin(th), math.cos(th)
    deg = math.degrees(th)
    def slope_pt(t, y, lift):
        # t: 0 at ridge -> 1 at eave along the +X slope; lift: along slope normal
        return (t*0.35 + lift*sn, y, 0.78 - t*0.26 + lift*cs)
    box(slope_pt(0.50, 0, 0.012), (0.40, 0.48, 0.02), frm, rot=(0, deg, 0))
    for t in (0.30, 0.72):
        for y in (-0.115, 0.115):
            box(slope_pt(t, y, 0.032), (0.155, 0.195, 0.025), pv, rot=(0, deg, 0))

def b_wind():
    tower = mat("wtower", WHITE, rough=0.4, metal=0.1)
    nac   = mat("wnac", "#e7ebf0", rough=0.4)
    blade = mat("wblade", "#fbfcfe", rough=0.35, emit="#ffffff", emit_str=0.3)
    pad   = mat("wpad", CONCRETE)
    cyl((0,0,0.02), 0.18, 0.04, pad)
    cyl((0,0,0.9), 0.075, 1.8, tower)        # tower
    cyl((0,0,1.78), 0.10, 0.05, tower)       # top flange
    # rotor faces the camera: swing the whole rotor about the tower (Z) so the
    # blade disc normal points toward the viewer instead of edge-on.
    T = Vector((0,0,1.82))                 # tower top
    Rz = Matrix.Rotation(math.radians(-135), 3, 'Z')
    nac_o = box(tuple(T + Rz @ Vector((0,-0.12,0))),(0.18,0.36,0.18), nac)
    nac_o.rotation_euler = Rz.to_euler()
    hub = T + Rz @ Vector((0,-0.30,0))
    sphere(tuple(hub), 0.09, nac)
    for ang in (0,120,240):
        Ry = Matrix.Rotation(math.radians(ang), 3, 'Y')
        M = Rz @ Ry
        pos = T + Rz @ (Vector((0,-0.30,0)) + Ry @ Vector((0,0,0.44)))
        bl = box(tuple(pos),(0.13,0.03,0.86), blade)
        bl.rotation_euler = M.to_euler()

def b_geothermal():
    # low green powerhouse + silver well pipework + prominent steam plume
    pad  = mat("gpad", CONCRETE, rough=0.8)
    body = mat("gbody", "#7f9a6b", rough=0.6)
    roof = mat("groof", "#56684a")
    pipe = mat("gpipe", "#c6ccd3", rough=0.35, metal=0.5)
    stack= mat("gstack", "#8d959e", rough=0.45, metal=0.3)
    steam= mat("gsteam", STEAM, rough=0.9, emit="#ffffff", emit_str=0.2)
    dk   = mat("gdk", DKSTEEL)
    box((0,0,0.03),(1.35,1.05,0.06), pad)
    # powerhouse (right) with gabled roof and door
    box((0.20,0.10,0.25),(0.72,0.62,0.42), body)
    prism((0.20,0.10,0.46),(0.80,0.70,0.18), roof)
    box((0.20,-0.22,0.16),(0.16,0.02,0.24), dk)
    box((0.50,0.10,0.30),(0.04,0.18,0.14), dk)   # vent on +X wall
    # wellhead (front-left): valve block + flange
    cyl((-0.44,-0.28,0.11),0.065,0.22, dk, smooth=True)
    cyl((-0.44,-0.28,0.235),0.095,0.045, pipe, smooth=True)
    # ground pipe run from wellhead into the building
    cyl((-0.13,-0.28,0.10),0.045,0.62, pipe, rot=(0,90,0), smooth=True)
    cyl((0.10,-0.28,0.10),0.045,0.30, pipe, rot=(90,0,0), smooth=True)
    cyl((-0.44,-0.10,0.10),0.045,0.34, pipe, rot=(90,0,0), smooth=True)
    # separator stack (back-left) with fat steam plume
    cyl((-0.40,0.26,0.42),0.095,0.84, stack, smooth=True)
    cyl((-0.40,0.26,0.85),0.103,0.05, dk, smooth=True)
    uvsphere((-0.40,0.26,1.00),0.165, steam, scale=(1,1,0.88))
    uvsphere((-0.32,0.31,1.16),0.135, steam)
    uvsphere((-0.47,0.22,1.14),0.115, steam)
    uvsphere((-0.38,0.28,1.30),0.105, steam)

def b_battery():
    # grid battery farm: two megapack-style container rows on a pad,
    # segmented door panels, glowing teal status strips, small transformer
    pad  = mat("bpad", CONCRETE, rough=0.8)
    cab  = mat("bcab", "#dde2e8", rough=0.45, metal=0.15)
    door = mat("bdoor", "#aab2bd", rough=0.5, metal=0.2)
    acc  = mat("bacc", "#2fc4b2", emit="#2fc4b2", emit_str=1.6)
    dk   = mat("bdk", DKSTEEL)
    trf  = mat("btrf", "#7d8794", rough=0.5, metal=0.3)
    box((0,0,0.035),(1.45,1.05,0.07), pad)
    for cy in (-0.26, 0.26):
        box((-0.10,cy,0.29),(1.0,0.40,0.44), cab)
        box((-0.10,cy,0.525),(1.02,0.42,0.03), dk)          # roof trim
        # teal status strip on the +X end caps (visible right faces)
        box((0.405,cy,0.44),(0.015,0.34,0.075), acc)
    # segmented door panels + long status strip on the front (-Y) row
    for px in (-0.435,-0.205,0.025,0.255):
        box((px,-0.465,0.25),(0.185,0.015,0.36), door)
    box((-0.10,-0.472,0.46),(0.94,0.018,0.075), acc)
    # transformer skid on the right with bushings
    box((0.585,0.0,0.155),(0.24,0.30,0.25), trf)
    box((0.585,0.0,0.29),(0.26,0.32,0.025), dk)
    for by in (-0.08, 0.0, 0.08):
        cyl((0.585,by,0.345),0.018,0.09, dk, smooth=True)

def b_hydro():
    dam = mat("hdam", DAMCONC); water = mat("hwater", WATERB, rough=0.12, emit=WATERB, emit_str=0.15)
    house = mat("hhouse", "#b7bcc2"); roof = mat("hroof", "#5e6b78")
    box((0,0.12,0.26),(0.92,0.2,0.52), dam)          # dam wall
    box((0,-0.05,0.12),(0.92,0.18,0.26), water)      # spill water
    box((-0.02,-0.18,0.04),(0.96,0.12,0.08), water)  # pool
    box((0.3,0.12,0.5),(0.28,0.24,0.28), house)      # turbine house
    prism((0.3,0.12,0.64),(0.32,0.28,0.1), roof)

def b_nuclear():
    conc = mat("nconc", "#dcdad2", rough=0.6)
    band = mat("nband", STACKRED)
    dome = mat("ndome", "#c2cbd6", rough=0.35, metal=0.25)
    hall = mat("nhall", "#cfc8b2", rough=0.6)
    roof = mat("nroof", "#8b929c")
    steam= mat("nsteam", "#f5f7fa", rough=0.9, emit="#ffffff", emit_str=0.25)
    acc  = mat("nacc", "#d9a13b")
    # two hyperboloid cooling towers (lathe profile: wide base, waist, flare)
    profile = [(0.52,0.0),(0.49,0.16),(0.44,0.38),(0.385,0.60),(0.34,0.82),
               (0.315,0.98),(0.31,1.06),(0.325,1.18),(0.35,1.28),(0.36,1.32)]
    for tx,ty in ((-0.55,0.35),(0.35,-0.55)):
        lathe((tx,ty,0), profile, conc)
        cyl((tx,ty,1.305),0.366,0.05, band, smooth=True)  # thin red rim stripe
        cyl((tx,ty,1.335),0.352,0.025, conc, smooth=True) # concrete mouth cap
        # soft steam plume: overlapping smooth puffs
        uvsphere((tx,ty,1.46),0.26, steam, scale=(1,1,0.85))
        uvsphere((tx+0.10,ty+0.08,1.64),0.21, steam, scale=(1,1,0.9))
        uvsphere((tx-0.10,ty-0.02,1.60),0.17, steam)
        uvsphere((tx+0.02,ty+0.02,1.78),0.15, steam)
    # cylindrical containment + smooth dome
    cyl((0.55,0.55,0.30),0.30,0.60, dome, smooth=True)
    uvsphere((0.55,0.55,0.60),0.30, dome)
    # turbine hall (warm) with roof slab and accent door
    box((-0.5,-0.5,0.24),(0.85,0.5,0.48), hall)
    box((-0.5,-0.5,0.50),(0.89,0.54,0.05), roof)
    box((-0.28,-0.76,0.14),(0.16,0.02,0.20), acc)

def b_gas():
    # natural-gas plant: turbine hall + gas sphere on legs + twin vertical
    # tanks + piping + red-banded exhaust stack
    pad  = mat("gaspad", CONCRETE, rough=0.8)
    body = mat("gasbody", "#b8c0cc", rough=0.5, metal=0.2)
    roofm= mat("gasroof", "#76808e")
    tank = mat("gastank", "#e3e6ea", rough=0.4, metal=0.3)
    band = mat("gasband", STACKRED)
    pipe = mat("gaspipe", "#8e97a3", rough=0.4, metal=0.4)
    stkm = mat("gasstk", "#cfd4da", rough=0.4, metal=0.3)
    acc  = mat("gasacc", "#3f6fae")
    dk   = mat("gasdk", DKSTEEL)
    box((0,0,0.03),(1.95,1.9,0.06), pad)
    # turbine hall (left) with gabled roof, blue accent stripe and door
    box((-0.42,-0.12,0.35),(1.0,1.12,0.62), body)
    prism((-0.42,-0.12,0.66),(1.06,1.18,0.22), roofm)
    box((-0.42,-0.685,0.52),(0.94,0.02,0.10), acc)
    box((-0.20,-0.685,0.17),(0.18,0.02,0.26), dk)
    box((-0.93,-0.12,0.42),(0.02,0.40,0.22), dk)   # intake louver on -X wall
    # gas sphere on legs (front-right) with red equator band
    for a in range(4):
        ang = math.radians(45 + a*90)
        cyl((0.55+0.21*math.cos(ang), -0.45+0.21*math.sin(ang), 0.16),
            0.032, 0.32, dk, smooth=True)
    uvsphere((0.55,-0.45,0.44),0.33, tank)
    cyl((0.55,-0.45,0.44),0.333,0.06, band, smooth=True)
    # twin vertical storage tanks (back-right)
    for tx,ty in ((0.42,0.58),(0.80,0.42)):
        cyl((tx,ty,0.43),0.185,0.82, tank, smooth=True)
        cyl((tx,ty,0.86),0.19,0.04, dk, smooth=True)
    # pipe rack from tanks toward the hall
    cyl((0.12,0.30,0.16),0.04,0.78, pipe, rot=(0,90,0), smooth=True)
    cyl((0.42,0.30,0.16),0.04,0.42, pipe, rot=(90,0,0), smooth=True)
    cyl((-0.10,0.30,0.28),0.04,0.26, pipe, smooth=True)
    # exhaust stack with red band, rising behind the hall
    cyl((0.06,0.42,0.85),0.10,1.66, stkm, smooth=True)
    cyl((0.06,0.42,1.56),0.108,0.14, band, smooth=True)

def b_peaker():
    # compact gas peaker: intake filter house -> horizontal turbine package ->
    # exhaust duct -> stack with red band (family resemblance to the gas plant)
    pad  = mat("ppad", CONCRETE)
    body = mat("pbody", GASBODY, rough=0.45, metal=0.3)
    turb = mat("pturb", "#c7ced8", rough=0.35, metal=0.45)
    duct = mat("pduct", "#a8b0bc", rough=0.4, metal=0.3)
    stk  = mat("pstk", STACKWT, rough=0.4, metal=0.3)
    band = mat("pband", STACKRED)
    dk   = mat("pdk", DKSTEEL)
    box((0,0,0.035),(1.10,0.80,0.07), pad)
    # air intake filter house (left) with dark grill cap
    box((-0.33,0.04,0.34),(0.34,0.44,0.56), body)
    box((-0.33,0.04,0.64),(0.38,0.48,0.05), dk)
    # gas turbine: horizontal cylinder on a dark skid
    box((0.07,0.04,0.12),(0.58,0.34,0.16), dk)
    cyl((0.07,0.04,0.33),0.165,0.58, turb, rot=(0,90,0), smooth=True)
    # exhaust transition duct + stack
    box((0.42,0.04,0.30),(0.20,0.28,0.34), duct)
    cyl((0.42,0.04,0.85),0.105,0.85, stk, smooth=True)
    cyl((0.42,0.04,1.18),0.112,0.12, band, smooth=True)
    # small control cabinet up front for detail
    box((-0.05,-0.30,0.13),(0.22,0.10,0.18), dk)

def b_coal():
    # coal plant: tall boiler house + lower turbine hall with warm lit windows,
    # twin red-banded smokestacks with smoke, coal heap + inclined conveyor
    pad  = mat("cpad", DKCONC, rough=0.85)
    dk   = mat("cdk", "#4a4c54", rough=0.6)
    dk2  = mat("cdk2", "#5d6069", rough=0.6)
    roof = mat("croof", "#33353c")
    stk  = mat("cstk", "#70737d", rough=0.5, metal=0.1)
    band = mat("cband", "#c1543d")
    coal = mat("ccoal", "#26262b", rough=0.9)
    conv = mat("cconv", "#7a7d86", rough=0.45, metal=0.3)
    acc  = mat("cacc2", "#d98e3a", emit="#d98e3a", emit_str=0.35)
    smoke= mat("csmoke", "#9b9da3", rough=0.95)
    box((0,0,0.03),(1.95,1.9,0.06), pad)
    # boiler house: tall block, back-left
    box((-0.45,0.35,0.56),(0.85,0.95,1.0), dk)
    box((-0.45,0.35,1.09),(0.89,0.99,0.06), roof)
    # turbine hall: lower, front, with warm window strip
    box((-0.30,-0.48,0.31),(1.15,0.58,0.56), dk2)
    box((-0.30,-0.48,0.62),(1.19,0.62,0.05), roof)
    for wx in (-0.64,-0.42,-0.20,0.02):
        box((wx,-0.775,0.37),(0.13,0.015,0.18), acc)
    # twin smokestacks with red bands
    cyl((0.55,0.32,1.00),0.135,2.0, stk, smooth=True)
    cyl((0.55,0.32,1.86),0.143,0.12, band, smooth=True)
    cyl((0.55,0.32,1.56),0.143,0.10, band, smooth=True)
    cyl((0.26,0.58,0.80),0.10,1.6, stk, smooth=True)
    cyl((0.26,0.58,1.49),0.108,0.10, band, smooth=True)
    # smoke plume off the tall stack
    uvsphere((0.55,0.32,2.16),0.19, smoke, scale=(1,1,0.9))
    uvsphere((0.62,0.38,2.34),0.155, smoke)
    uvsphere((0.49,0.29,2.40),0.13, smoke)
    uvsphere((0.57,0.35,2.53),0.11, smoke)
    # coal heap (front-right, smooth lathe pile)
    lathe((0.55,-0.50,0.06), [(0.42,0.0),(0.31,0.13),(0.17,0.25),(0.03,0.33)], coal)
    # inclined conveyor: heap -> boiler house roofline, plus head house + legs
    box((0.225,-0.145,0.70),(0.16,1.10,0.05), conv, rot=(44,0,45))
    box((-0.10,0.18,1.16),(0.30,0.30,0.22), dk2)   # head house on boiler roof
    box((-0.10,0.18,1.30),(0.34,0.34,0.04), roof)
    box((0.36,-0.28,0.27),(0.05,0.05,0.54), conv)  # support legs
    box((0.12,-0.04,0.45),(0.05,0.05,0.90), conv)

def b_oil():
    # oil/diesel plant: two warm storage tanks with rims + cone roofs,
    # generator shed with stack and dark smoke, connecting pipe run
    pad  = mat("opad", CONCRETE, rough=0.8)
    tank = mat("otank", "#b5854c", rough=0.55)
    rim  = mat("orim", "#85603a", rough=0.55)
    capm = mat("ocap", "#94703f", rough=0.6)
    shed = mat("oshed", "#6d7682", rough=0.55)
    roof = mat("oroof", "#4d5560")
    stkm = mat("ostk", DKSTEEL, rough=0.45, metal=0.3)
    pipe = mat("opipe", "#9aa3b0", rough=0.4, metal=0.4)
    smoke= mat("osmoke", "#8e9096", rough=0.95)
    door = mat("odoor", "#3a4148")
    box((0,0,0.03),(1.45,1.1,0.06), pad)
    # two storage tanks (right), staggered heights
    for (tx,ty,r,h) in ((0.32,0.22,0.265,0.62),(0.44,-0.28,0.21,0.46)):
        cyl((tx,ty,h/2+0.06),r,h, tank, smooth=True)
        cyl((tx,ty,h+0.05),r*1.04,0.05, rim, smooth=True)
        lathe((tx,ty,h+0.075), [(r,0.0),(r*0.55,0.05),(0.02,0.085)], capm)
    # generator shed (left) with gabled roof, door, exhaust stack + smoke
    box((-0.38,-0.02,0.27),(0.55,0.62,0.42), shed)
    prism((-0.38,-0.02,0.48),(0.61,0.68,0.16), roof)
    box((-0.38,-0.34,0.17),(0.18,0.02,0.26), door)
    cyl((-0.56,0.20,0.62),0.05,0.58, stkm, smooth=True)
    uvsphere((-0.56,0.20,0.97),0.075, smoke)
    uvsphere((-0.51,0.23,1.07),0.058, smoke)
    # pipe run from tanks to shed
    cyl((-0.02,0.10,0.13),0.035,0.42, pipe, rot=(0,90,0), smooth=True)
    cyl((-0.02,-0.08,0.13),0.035,0.36, pipe, rot=(90,0,0), smooth=True)

def b_datacenter():
    # hyperscale data hall: windowless white hall on a dark plinth, vertical
    # louver fins, glass entrance lobby, blue logo, rooftop cooling gallery
    pad  = mat("dcpad", CONCRETE, rough=0.8)
    body = mat("dcbody", "#eceef2", rough=0.55)
    base = mat("dcbase", "#3c4654", rough=0.6)
    roof = mat("dcroof", "#c9ced6", rough=0.6)
    louv = mat("dclouv", "#9aa3b0", rough=0.45, metal=0.3)
    glass= mat("dcglass", "#5b9bd4", rough=0.15, emit="#5b9bd4", emit_str=0.35)
    acc  = mat("dcacc", "#2e6fd0", emit="#2e6fd0", emit_str=0.25)
    unit = mat("dcunit", "#aeb6c2", rough=0.5, metal=0.3)
    fan  = mat("dcfan", "#4a525e", rough=0.4, metal=0.3)
    box((0,0,0.03),(1.95,1.9,0.06), pad)
    # main hall: dark plinth band, white body, overhanging roof slab
    box((0.05,0.10,0.44),(1.70,1.50,0.72), body)
    box((0.05,0.10,0.135),(1.72,1.52,0.19), base)
    box((0.05,0.10,0.82),(1.76,1.56,0.06), roof)
    # vertical louver fins across the front (-Y) wall
    for fx in (-0.55,-0.33,-0.11,0.11,0.33,0.55):
        box((0.05+fx,-0.655,0.50),(0.05,0.025,0.50), louv)
    # thin blue band at the roofline (front), square logo on the +X wall
    box((0.05,-0.655,0.765),(1.55,0.02,0.045), acc)
    box((0.905,0.10,0.62),(0.02,0.30,0.16), acc)
    # horizontal cooling-intake slats on the +X wall
    for sz in (0.30,0.40,0.50):
        box((0.905,0.50,sz),(0.02,0.34,0.045), fan)
    # glass entrance lobby (front-left)
    box((-0.52,-0.80,0.21),(0.50,0.32,0.36), body)
    box((-0.52,-0.80,0.41),(0.54,0.36,0.04), roof)
    box((-0.52,-0.945,0.19),(0.40,0.02,0.27), glass)
    # rooftop cooling gallery: long penthouse with a row of big round fans
    box((0.05,0.50,0.93),(1.46,0.42,0.16), unit)
    for fx in (-0.48,-0.12,0.24,0.60):
        cyl((0.05+fx-0.06,0.50,1.015),0.135,0.05, fan, smooth=True)
    # roof pipe run for extra detail
    cyl((0.05,0.10,0.875),0.03,1.30, unit, rot=(0,90,0), smooth=True)

def b_desert_tile():
    """Iso ground block: sandy top + sand-brown sides. Rendered like a tile."""
    top = mat("dtop", SAND, rough=0.85); side = mat("dside", SANDLO, rough=0.85)
    # block: 1x1 footprint, raised. Top face thin slab (sand), thick body (sand-brown)
    box((0,0,-0.28),(1.0,1.0,0.56), side)    # body / sides
    box((0,0,0.02),(1.0,1.0,0.08), top)      # sandy cap
    # a couple of small pebbles for texture
    sphere((0.18,-0.12,0.07),0.05, side)
    sphere((-0.2,0.16,0.06),0.04, side)

BUILDERS = {
    "solar": b_solar, "rooftop": b_rooftop, "wind": b_wind, "geothermal": b_geothermal,
    "battery": b_battery, "hydro": b_hydro, "nuclear": b_nuclear, "gas": b_gas,
    "peaker": b_peaker, "coal": b_coal, "oil": b_oil, "datacenter": b_datacenter,
    "desert": b_desert_tile,
}
# footprint sizes (tiles) — used only to log; framing is automatic
SIZES = {"solar":2,"nuclear":3,"gas":2,"coal":2,"datacenter":2}

# ----------------------------------------------------------------- scene rig
def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for c in (bpy.data.meshes, bpy.data.materials):
        pass
    CUR.clear()

def setup_world():
    w = bpy.data.worlds.get("World") or bpy.data.worlds.new("World")
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (1,1,1,1)
    bg.inputs[1].default_value = 0.55   # soft ambient fill

def setup_render():
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    try:
        sc.cycles.device = "CPU"
    except Exception:
        pass
    sc.cycles.samples = 64
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.render.resolution_x = 600
    sc.render.resolution_y = 600
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    # flat color look
    try:
        sc.view_settings.view_transform = "Standard"
    except Exception:
        pass
    # freestyle toon outline
    sc.render.use_freestyle = True
    vl = sc.view_layers[0]
    vl.use_freestyle = True
    fs = vl.freestyle_settings
    if not fs.linesets:
        fs.linesets.new("ls")
    ls = fs.linesets[0]
    ls.select_silhouette = True
    ls.select_border = True
    ls.select_crease = True
    lstyle = ls.linestyle
    lstyle.color = (0.07,0.07,0.10)
    lstyle.thickness = 4.5

def add_lights():
    # sun from upper-left, HIGH elevation -> tight contact shadow (not a long cast)
    sd = bpy.data.lights.new("Sun", "SUN"); sd.energy = 3.0; sd.angle = math.radians(5)
    so = bpy.data.objects.new("Sun", sd); bpy.context.collection.objects.link(so)
    so.rotation_euler = Euler((math.radians(22), math.radians(6), math.radians(150)), "XYZ")
    # gentle fill from camera side
    fd = bpy.data.lights.new("Fill", "SUN"); fd.energy = 0.9
    fo = bpy.data.objects.new("Fill", fd); bpy.context.collection.objects.link(fo)
    fo.rotation_euler = Euler((math.radians(60), 0, math.radians(-40)), "XYZ")

def add_camera():
    cd = bpy.data.cameras.new("Cam"); cd.type = "ORTHO"
    co = bpy.data.objects.new("Cam", cd); bpy.context.collection.objects.link(co)
    bpy.context.scene.camera = co
    co.rotation_euler = Euler((math.radians(60), 0, math.radians(45)), "XYZ")
    return co

def add_shadow_catcher():
    bpy.ops.mesh.primitive_plane_add(size=12, location=(0,0,0))
    p = bpy.context.active_object
    p.is_shadow_catcher = True
    return p

def frame_camera(cam, objs, n=1):
    # Frame so the FOOTPRINT CENTER (world origin) — not the model's bbox
    # center — lands on the image's horizontal centerline. Asymmetric models
    # (stacks/tanks on one side) otherwise render with their base off-center
    # and the sprite shifts sideways on its tile in game.
    pts = [Vector((0,0,0))]
    for o in objs:
        for c in o.bound_box:
            pts.append(o.matrix_world @ Vector(c))
    # always include the footprint corners so the whole n×n tile diamond is
    # inside the frame (postprocess crops relative to it)
    h = n / 2
    for fx, fy in ((h,h),(h,-h),(-h,-h),(-h,h)):
        pts.append(Vector((fx, fy, 0)))
    R = cam.rotation_euler.to_matrix()
    right = R @ Vector((1,0,0)); up = R @ Vector((0,1,0)); fwd = R @ Vector((0,0,-1))
    rs = [p.dot(right) for p in pts]
    us = [p.dot(up)    for p in pts]
    # vertical: center on the model's camera-space extent so tall parts fit.
    # horizontal: the aim point lies ON the world Z axis — world Z projects to
    # the image vertical axis (right·(0,0,1)=0), so the origin (and every
    # point above it) sits exactly on the horizontal center of the render.
    cu = (max(us) + min(us)) / 2
    aim = Vector((0, 0, cu / up.z))
    cam.location = aim - fwd * 40
    half_r = max(abs(r) for r in rs)            # symmetric about the origin
    half_u = (max(us) - min(us)) / 2
    cam.data.ortho_scale = 2 * max(half_r, half_u) * 1.45 + 0.2

def write_meta(key, cam, n):
    """Sidecar JSON: projected pixel coords of the world origin (footprint
    contact point) and the four footprint corners, so postprocess can crop
    symmetric about the TRUE contact point instead of the alpha bbox."""
    sc = bpy.context.scene
    # ensure camera matrices are current after relocation
    bpy.context.view_layer.update()
    rx, ry = sc.render.resolution_x, sc.render.resolution_y
    def proj(p):
        v = world_to_camera_view(sc, cam, Vector(p))
        return [v.x * rx, (1.0 - v.y) * ry]      # PIL pixel coords (y down)
    h = n / 2
    meta = { "res": [rx, ry], "n": n, "origin": proj((0,0,0)),
             "corners": [proj((h,h,0)), proj((h,-h,0)),
                         proj((-h,-h,0)), proj((-h,h,0))] }
    with open(os.path.join(RAW, key + ".json"), "w") as f:
        json.dump(meta, f)

def render_key(key):
    clear_scene()
    setup_world(); setup_render(); add_lights()
    cam = add_camera()
    # render resolution scales with footprint so the post-downscale factor
    # (and thus final outline weight) stays roughly constant across all assets
    n = 1 if key == "desert" else SIZES.get(key, 1)
    res = n * 360
    bpy.context.scene.render.resolution_x = res
    bpy.context.scene.render.resolution_y = res
    BUILDERS[key]()
    assets = list(CUR)            # the model only
    # No 3D cast shadow: a long directional shadow inflates the trim bbox and
    # shrinks tall sprites. A clean soft contact shadow is composited in post.
    frame_camera(cam, assets, n)
    write_meta(key, cam, n)
    bpy.context.scene.render.filepath = os.path.join(RAW, key + ".png")
    bpy.ops.render.render(write_still=True)
    print("RENDERED", key)

# ----------------------------------------------------------------- main
todo = list(BUILDERS.keys()) if keys == ["all"] else keys
for k in todo:
    if k not in BUILDERS:
        print("skip unknown", k); continue
    render_key(k)
print("ALL DONE", todo)
