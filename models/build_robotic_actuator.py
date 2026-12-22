"""
Parametric 16-Part Quasi-Direct-Drive (QDD) Robotic Joint Actuator
Authored in Blender bpy/bmesh (mm -> m scale) for Holo Workbench & CAD inspection.
Exports 16 distinct named mechanical parts with realistic PBR materials and crisp edges.
"""

import math
import bpy
import bmesh
from mathutils import Matrix, Vector

MM = 0.001

# Clean default scene so exported GLB contains ONLY the 16 robotic actuator parts
for obj in list(bpy.data.objects):
    bpy.data.objects.remove(obj, do_unlink=True)
for mesh in list(bpy.data.meshes):
    bpy.data.meshes.remove(mesh, do_unlink=True)
for mat in list(bpy.data.materials):
    bpy.data.materials.remove(mat, do_unlink=True)


def hex_to_linear_rgba(hex_str: str):
    h = hex_str.lstrip("#")
    srgb = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    lin = [
        c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
        for c in srgb
    ]
    return (lin[0], lin[1], lin[2], 1.0)


def make_pbr_material(
    name: str, hex_color: str, metallic: float = 0.82, roughness: float = 0.25
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(hex_color)
        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Roughness"].default_value = roughness
    return mat


def finalize_part(name: str, bm: bmesh.types.BMesh, mat, smooth: bool = True):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    if smooth and len(mesh.polygons) > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)

    if smooth:
        mod = obj.modifiers.new(name="EdgeSplit", type="EDGE_SPLIT")
        mod.use_edge_angle = True
        mod.split_angle = math.radians(32.0)
        # Apply modifier cleanly so GLB preserves crisp machined edges everywhere
        depsgraph = bpy.context.evaluated_depsgraph_get()
        eval_obj = obj.evaluated_get(depsgraph)
        baked_mesh = bpy.data.meshes.new_from_object(eval_obj)
        old_mesh = obj.data
        obj.modifiers.clear()
        obj.data = baked_mesh
        obj.data.name = name
        bpy.data.meshes.remove(old_mesh, do_unlink=True)

    return obj


def add_extruded_ring(
    bm: bmesh.types.BMesh,
    r_outer: float,
    r_inner: float,
    z0: float,
    z1: float,
    segs: int = 48,
    chamfer: float = 0.0,
    cx: float = 0.0,
    cy: float = 0.0,
):
    """Builds a true hollow annular cylinder with optional machined rim chamfers."""
    ro = r_outer * MM
    ri = r_inner * MM
    c = chamfer * MM
    z_a = z0 * MM
    z_b = z1 * MM
    ox = cx * MM
    oy = cy * MM

    if c > 0 and (z_b - z_a) > 2.5 * c and (ro - ri) > 2.5 * c:
        profile = [
            (ri + c, z_a),
            (ro - c, z_a),
            (ro, z_a + c),
            (ro, z_b - c),
            (ro - c, z_b),
            (ri + c, z_b),
            (ri, z_b - c),
            (ri, z_a + c),
        ]
    else:
        profile = [
            (ri, z_a),
            (ro, z_a),
            (ro, z_b),
            (ri, z_b),
        ]

    n_p = len(profile)
    rings = []
    for i in range(segs):
        ang = (2.0 * math.pi * i) / segs
        ca, sa = math.cos(ang), math.sin(ang)
        ring_verts = [
            bm.verts.new((ox + r * ca, oy + r * sa, z)) for (r, z) in profile
        ]
        rings.append(ring_verts)

    for i in range(segs):
        r0 = rings[i]
        r1 = rings[(i + 1) % segs]
        for j in range(n_p):
            jn = (j + 1) % n_p
            bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))


def add_box(
    bm: bmesh.types.BMesh,
    sx: float,
    sy: float,
    sz: float,
    pos=(0.0, 0.0, 0.0),
    rot_z: float = 0.0,
):
    m = (
        Matrix.Translation((pos[0] * MM, pos[1] * MM, pos[2] * MM))
        @ Matrix.Rotation(rot_z, 4, "Z")
        @ Matrix.Diagonal((sx * MM, sy * MM, sz * MM, 1.0))
    )
    bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def add_cylinder(
    bm: bmesh.types.BMesh,
    radius: float,
    depth: float,
    pos=(0.0, 0.0, 0.0),
    segs: int = 24,
    rot_x: float = 0.0,
    rot_y: float = 0.0,
    rot_z: float = 0.0,
):
    m = (
        Matrix.Translation((pos[0] * MM, pos[1] * MM, pos[2] * MM))
        @ Matrix.Rotation(rot_z, 4, "Z")
        @ Matrix.Rotation(rot_y, 4, "Y")
        @ Matrix.Rotation(rot_x, 4, "X")
    )
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segs,
        radius1=radius * MM,
        radius2=radius * MM,
        depth=depth * MM,
        matrix=m,
    )


def add_spur_gear(
    bm: bmesh.types.BMesh,
    teeth: int,
    pitch_r: float,
    bore_r: float,
    z0: float,
    z1: float,
    tooth_h: float,
    cx: float = 0.0,
    cy: float = 0.0,
    internal: bool = False,
    outer_ring_r: float = 0.0,
):
    """Creates a clean machined external or internal spur gear with real tooth profile."""
    ox, oy = cx * MM, cy * MM
    za, zb = z0 * MM, z1 * MM
    step = (2.0 * math.pi) / teeth

    tooth_pts = []
    if not internal:
        r_root = (pitch_r - tooth_h * 0.55) * MM
        r_tip = (pitch_r + tooth_h * 0.45) * MM
        for i in range(teeth):
            a0 = i * step
            for frac, rad in (
                (0.0, r_root),
                (0.20, r_root),
                (0.34, r_tip),
                (0.60, r_tip),
                (0.74, r_root),
            ):
                ang = a0 + frac * step
                tooth_pts.append((ox + rad * math.cos(ang), oy + rad * math.sin(ang)))
        inner_r = bore_r * MM
        n = len(tooth_pts)
        # Build matched inner ring + outer toothed ring
        outer_bot, outer_top, inner_bot, inner_top = [], [], [], []
        for idx, (x, y) in enumerate(tooth_pts):
            ang = math.atan2(y - oy, x - ox)
            outer_bot.append(bm.verts.new((x, y, za)))
            outer_top.append(bm.verts.new((x, y, zb)))
            inner_bot.append(bm.verts.new((ox + inner_r * math.cos(ang), oy + inner_r * math.sin(ang), za)))
            inner_top.append(bm.verts.new((ox + inner_r * math.cos(ang), oy + inner_r * math.sin(ang), zb)))

        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((outer_bot[i], outer_bot[j], outer_top[j], outer_top[i]))
            bm.faces.new((inner_bot[j], inner_bot[i], inner_top[i], inner_top[j]))
            bm.faces.new((inner_top[i], outer_top[i], outer_top[j], inner_top[j]))
            bm.faces.new((outer_bot[i], inner_bot[i], inner_bot[j], outer_bot[j]))
    else:
        r_valley = (pitch_r + tooth_h * 0.55) * MM
        r_tip = (pitch_r - tooth_h * 0.45) * MM
        r_out = outer_ring_r * MM
        for i in range(teeth):
            a0 = i * step
            for frac, rad in (
                (0.0, r_valley),
                (0.20, r_valley),
                (0.34, r_tip),
                (0.60, r_tip),
                (0.74, r_valley),
            ):
                ang = a0 + frac * step
                tooth_pts.append((ox + rad * math.cos(ang), oy + rad * math.sin(ang)))
        n = len(tooth_pts)
        inner_bot, inner_top, outer_bot, outer_top = [], [], [], []
        for (x, y) in tooth_pts:
            ang = math.atan2(y - oy, x - ox)
            inner_bot.append(bm.verts.new((x, y, za)))
            inner_top.append(bm.verts.new((x, y, zb)))
            outer_bot.append(bm.verts.new((ox + r_out * math.cos(ang), oy + r_out * math.sin(ang), za)))
            outer_top.append(bm.verts.new((ox + r_out * math.cos(ang), oy + r_out * math.sin(ang), zb)))

        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((outer_bot[i], outer_bot[j], outer_top[j], outer_top[i]))
            bm.faces.new((inner_bot[j], inner_bot[i], inner_top[i], inner_top[j]))
            bm.faces.new((inner_top[i], outer_top[i], outer_top[j], inner_top[j]))
            bm.faces.new((outer_bot[i], inner_bot[i], inner_bot[j], outer_bot[j]))


# ==================== 1. OUTER STATOR HOUSING ====================
bm = bmesh.new()
add_extruded_ring(bm, r_outer=48.0, r_inner=42.0, z0=-20.0, z1=24.0, segs=64, chamfer=1.2)
# 6 radial heatsink cooling ribs around outer barrel
for i in range(6):
    z_rib = -14.0 + i * 6.0
    add_extruded_ring(bm, r_outer=49.8, r_inner=47.5, z0=z_rib, z1=z_rib + 2.2, segs=64, chamfer=0.4)
# 4 machined mounting flange lugs with bolt bosses
for i in range(4):
    ang = i * (math.pi / 2.0) + math.pi / 4.0
    lx = math.cos(ang) * 51.0
    ly = math.sin(ang) * 51.0
    add_extruded_ring(bm, r_outer=7.0, r_inner=3.0, z0=-18.0, z1=-8.0, segs=24, chamfer=0.5, cx=lx, cy=ly)
    add_box(bm, 11.0, 10.0, 9.5, pos=(math.cos(ang) * 47.0, math.sin(ang) * 47.0, -13.0), rot_z=ang)
finalize_part("01_Outer_Stator_Housing", bm, make_pbr_material("Mat_Housing", "#64748B", 0.80, 0.26))

# ==================== 2. STATOR IRON CORE (18-SLOT) ====================
bm = bmesh.new()
add_extruded_ring(bm, r_outer=41.6, r_inner=36.0, z0=-14.0, z1=4.0, segs=54, chamfer=0.4)
for i in range(18):
    ang = (2.0 * math.pi * i) / 18
    # Radial stator lamination tooth + shoe
    add_box(bm, 7.2, 3.6, 17.6, pos=(math.cos(ang) * 33.2, math.sin(ang) * 33.2, -5.0), rot_z=ang)
    add_box(bm, 2.2, 6.2, 17.6, pos=(math.cos(ang) * 29.8, math.sin(ang) * 29.8, -5.0), rot_z=ang)
finalize_part("02_Stator_Iron_Core", bm, make_pbr_material("Mat_StatorCore", "#64748B", 0.88, 0.34))

# ==================== 3. COPPER STATOR WINDINGS ====================
bm = bmesh.new()
# Front and rear copper end-turn rings + 18 individual wound coil bundles
add_extruded_ring(bm, r_outer=36.8, r_inner=30.8, z0=4.0, z1=6.5, segs=48, chamfer=0.6)
add_extruded_ring(bm, r_outer=36.8, r_inner=30.8, z0=-16.5, z1=-14.0, segs=48, chamfer=0.6)
for i in range(18):
    ang = (2.0 * math.pi * i) / 18
    add_box(bm, 5.6, 5.8, 20.5, pos=(math.cos(ang) * 33.4, math.sin(ang) * 33.4, -5.0), rot_z=ang)
finalize_part("03_Copper_Stator_Windings", bm, make_pbr_material("Mat_Copper", "#D97706", 0.92, 0.22))

# ==================== 4. NEODYMIUM ROTOR BELL ====================
bm = bmesh.new()
# Rotor magnetic ring + 16 arc-magnet segments + spoked rear web
add_extruded_ring(bm, r_outer=26.6, r_inner=23.2, z0=-15.0, z1=3.5, segs=48, chamfer=0.5)
for i in range(16):
    ang = (2.0 * math.pi * i) / 16
    add_box(bm, 2.1, 7.6, 17.0, pos=(math.cos(ang) * 27.6, math.sin(ang) * 27.6, -5.8), rot_z=ang)
# Rear hub web & 6 spokes connecting bell to shaft
add_extruded_ring(bm, r_outer=24.0, r_inner=13.5, z0=-18.0, z1=-14.5, segs=48, chamfer=0.4)
add_extruded_ring(bm, r_outer=14.0, r_inner=9.2, z0=-19.0, z1=-12.5, segs=36, chamfer=0.4)
for i in range(6):
    ang = (2.0 * math.pi * i) / 6
    add_box(bm, 11.0, 4.2, 3.6, pos=(math.cos(ang) * 18.5, math.sin(ang) * 18.5, -16.2), rot_z=ang)
finalize_part("04_Neodymium_Rotor_Bell", bm, make_pbr_material("Mat_Rotor", "#94A3B8", 0.90, 0.20))

# ==================== 5. MAIN HOLLOW DRIVE SHAFT ====================
bm = bmesh.new()
# Central hollow shaft (ID 8mm cable bore) with stepped shoulders
add_extruded_ring(bm, r_outer=9.0, r_inner=4.0, z0=-24.0, z1=28.0, segs=36, chamfer=0.6)
add_extruded_ring(bm, r_outer=11.0, r_inner=8.6, z0=-19.0, z1=7.5, segs=36, chamfer=0.5)
finalize_part("05_Main_Drive_Shaft", bm, make_pbr_material("Mat_Shaft", "#E2E8F0", 0.95, 0.14))

# ==================== 6. INTERNAL RING GEAR (36 TEETH) ====================
bm = bmesh.new()
add_spur_gear(
    bm,
    teeth=36,
    pitch_r=33.0,
    bore_r=0.0,
    z0=8.5,
    z1=19.5,
    tooth_h=2.4,
    internal=True,
    outer_ring_r=41.6,
)
finalize_part("06_Internal_Ring_Gear", bm, make_pbr_material("Mat_RingGear", "#334155", 0.85, 0.30), smooth=False)

# ==================== 7. SUN DRIVE GEAR (12 TEETH) ====================
bm = bmesh.new()
add_spur_gear(bm, teeth=12, pitch_r=11.0, bore_r=5.2, z0=8.5, z1=19.5, tooth_h=2.4, internal=False)
finalize_part("07_Sun_Drive_Gear", bm, make_pbr_material("Mat_SunGear", "#F59E0B", 0.90, 0.18), smooth=False)

# ==================== 8, 9, 10. THREE PLANET GEARS (12 TEETH EACH) ====================
planet_specs = [
    ("08_Planet_Gear_A", 0.0, "#38BDF8"),
    ("09_Planet_Gear_B", 2.0 * math.pi / 3.0, "#34D399"),
    ("10_Planet_Gear_C", 4.0 * math.pi / 3.0, "#A855F7"),
]
for pname, pang, phex in planet_specs:
    bm = bmesh.new()
    px = math.cos(pang) * 22.0
    py = math.sin(pang) * 22.0
    add_spur_gear(
        bm,
        teeth=12,
        pitch_r=11.0,
        bore_r=4.6,
        z0=8.5,
        z1=19.5,
        tooth_h=2.4,
        cx=px,
        cy=py,
        internal=False,
    )
    finalize_part(pname, bm, make_pbr_material(f"Mat_{pname}", phex, 0.84, 0.22), smooth=False)

# ==================== 11. PLANET CARRIER SPIDER ====================
bm = bmesh.new()
add_extruded_ring(bm, r_outer=27.5, r_inner=17.5, z0=20.0, z1=24.0, segs=48, chamfer=0.5)
for i in range(3):
    ang = i * (2.0 * math.pi / 3.0)
    px = math.cos(ang) * 22.0
    py = math.sin(ang) * 22.0
    # Hardened planet dowel pin + carrier arm boss
    add_cylinder(bm, radius=4.3, depth=14.5, pos=(px, py, 16.5), segs=24)
    add_box(bm, 14.0, 9.0, 4.0, pos=(math.cos(ang) * 14.5, math.sin(ang) * 14.5, 22.0), rot_z=ang)
finalize_part("11_Planet_Carrier_Spider", bm, make_pbr_material("Mat_Carrier", "#CBD5E1", 0.88, 0.20))

# ==================== 12. CROSSED ROLLER BEARING ====================
bm = bmesh.new()
# Outer race, inner race, crimson separator cage, and 18 bearing balls
add_extruded_ring(bm, r_outer=41.4, r_inner=36.8, z0=24.2, z1=29.8, segs=56, chamfer=0.5)
add_extruded_ring(bm, r_outer=30.2, r_inner=25.6, z0=24.2, z1=29.8, segs=56, chamfer=0.5)
for i in range(18):
    ang = (2.0 * math.pi * i) / 18
    bx = math.cos(ang) * 33.5 * MM
    by = math.sin(ang) * 33.5 * MM
    bz = 27.0 * MM
    bmesh.ops.create_uvsphere(
        bm,
        u_segments=14,
        v_segments=10,
        radius=2.9 * MM,
        matrix=Matrix.Translation((bx, by, bz)),
    )
finalize_part("12_Crossed_Roller_Bearing", bm, make_pbr_material("Mat_Bearing", "#EF4444", 0.86, 0.18))

# ==================== 13. OUTPUT FLANGE HUB ====================
bm = bmesh.new()
add_extruded_ring(bm, r_outer=39.0, r_inner=13.0, z0=30.2, z1=35.8, segs=56, chamfer=0.9)
# Pilot alignment boss ring
add_extruded_ring(bm, r_outer=20.0, r_inner=13.0, z0=35.4, z1=38.0, segs=48, chamfer=0.5)
# 8 raised bolt-circle bosses
for i in range(8):
    ang = (2.0 * math.pi * i) / 8
    bx = math.cos(ang) * 30.5
    by = math.sin(ang) * 30.5
    add_extruded_ring(bm, r_outer=4.4, r_inner=2.1, z0=34.5, z1=36.8, segs=20, chamfer=0.3, cx=bx, cy=by)
finalize_part("13_Output_Flange_Hub", bm, make_pbr_material("Mat_OutputHub", "#60A5FA", 0.82, 0.22))

# ==================== 14. FASTENER BOLT RING (8x M4 SOCKET CAP SCREWS) ====================
bm = bmesh.new()
for i in range(8):
    ang = (2.0 * math.pi * i) / 8
    bx = math.cos(ang) * 30.5
    by = math.sin(ang) * 30.5
    # Socket cap head (hex-recessed ring look) + threaded shank
    add_extruded_ring(bm, r_outer=3.3, r_inner=1.5, z0=37.0, z1=40.8, segs=18, chamfer=0.35, cx=bx, cy=by)
    add_cylinder(bm, radius=1.9, depth=5.0, pos=(bx, by, 35.0), segs=16)
finalize_part("14_Fastener_Bolt_Ring", bm, make_pbr_material("Mat_Bolts", "#F1F5F9", 0.94, 0.15))

# ==================== 15. REAR FOC ENCODER PCB ====================
bm = bmesh.new()
add_extruded_ring(bm, r_outer=38.5, r_inner=10.5, z0=-26.5, z1=-24.5, segs=48, chamfer=0.25)
# Central magnetic encoder IC + 6 power MOSFETs + 6 radial capacitors
add_box(bm, 9.0, 9.0, 2.2, pos=(0.0, 17.5, -27.4), rot_z=0.0)
for i in range(6):
    ang = (2.0 * math.pi * i) / 6 + math.pi / 6.0
    add_box(bm, 6.2, 5.2, 2.0, pos=(math.cos(ang) * 26.5, math.sin(ang) * 26.5, -27.4), rot_z=ang)
    add_cylinder(bm, radius=2.6, depth=4.0, pos=(math.cos(ang + 0.28) * 32.0, math.sin(ang + 0.28) * 32.0, -28.2), segs=16)
finalize_part("15_Rear_Encoder_PCB", bm, make_pbr_material("Mat_PCB", "#10B981", 0.25, 0.42))

# ==================== 16. REAR COVER CAP & CAN/POWER PORT ====================
bm = bmesh.new()
# Rear protective endbell cover + rim skirt
add_extruded_ring(bm, r_outer=47.2, r_inner=10.0, z0=-36.5, z1=-31.5, segs=64, chamfer=1.0)
add_extruded_ring(bm, r_outer=47.2, r_inner=42.2, z0=-32.5, z1=-21.0, segs=64, chamfer=0.6)
# Machined rear cooling fins
for i in range(5):
    y_off = -24.0 + i * 12.0
    if abs(y_off) > 10.5:
        add_box(bm, 52.0, 2.4, 2.6, pos=(0.0, y_off, -37.2))
# Side-mounted dual CAN / XT30 power connector block
add_box(bm, 15.0, 18.0, 12.0, pos=(49.0, 0.0, -28.5))
add_extruded_ring(bm, r_outer=3.5, r_inner=2.2, z0=-31.0, z1=-26.0, segs=16, cx=56.5, cy=-4.2)
add_extruded_ring(bm, r_outer=3.5, r_inner=2.2, z0=-31.0, z1=-26.0, segs=16, cx=56.5, cy=4.2)
finalize_part("16_Rear_Cap_And_CAN_Port", bm, make_pbr_material("Mat_RearCap", "#475569", 0.72, 0.30))

print(f"[build_robotic_actuator] Built {len(bpy.data.objects)} distinct actuator parts cleanly.")
