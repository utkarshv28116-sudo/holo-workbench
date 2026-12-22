"""
holo_cad_lib.py — High-level parametric CAD helper library for headless Blender 5.2.
Used by Holo's local Voice-to-3D engine so small local models (e.g. qwen2.5-coder:3b)
can reliably generate rich, multi-part, properly scaled mechanical/product assemblies.
All dimensions and positions are in MILLIMETERS; exported automatically in meters (GLB).
"""

import math
import os
import bpy
import bmesh
from mathutils import Euler, Matrix

MM = 0.001


def reset_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for mesh in list(bpy.data.meshes):
        bpy.data.meshes.remove(mesh, do_unlink=True)
    for mat in list(bpy.data.materials):
        bpy.data.materials.remove(mat, do_unlink=True)


def _hex_to_rgba(hex_str):
    h = str(hex_str).lstrip("#")
    if len(h) != 6:
        h = "94A3B8"
    srgb = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    lin = [
        c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
        for c in srgb
    ]
    return (lin[0], lin[1], lin[2], 1.0)


def _make_mat(name, color="#94A3B8", metallic=0.8, roughness=0.28):
    mat = bpy.data.materials.new(name=f"Mat_{name}")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = _hex_to_rgba(color)
        bsdf.inputs["Metallic"].default_value = float(max(0.0, min(1.0, metallic)))
        bsdf.inputs["Roughness"].default_value = float(max(0.04, min(1.0, roughness)))
    return mat


def _world_matrix(pos=(0, 0, 0), rot=(0, 0, 0)):
    rx, ry, rz = [math.radians(a) for a in rot]
    return (
        Matrix.Translation((pos[0] * MM, pos[1] * MM, pos[2] * MM))
        @ Euler((rx, ry, rz), "XYZ").to_matrix().to_4x4()
    )


def _unique_name(name):
    base = str(name).strip().replace(" ", "_") or "Part"
    existing = {o.name for o in bpy.data.objects}
    if base not in existing:
        return base
    i = 2
    while f"{base}_{i}" in existing:
        i += 1
    return f"{base}_{i}"


def _finalize_bm(name, bm, color="#94A3B8", metallic=0.8, roughness=0.26, smooth=True, mat_matrix=None):
    if mat_matrix is not None:
        bmesh.ops.transform(bm, matrix=mat_matrix, verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    obj_name = _unique_name(name)
    mesh = bpy.data.meshes.new(obj_name)
    bm.to_mesh(mesh)
    bm.free()
    if smooth and len(mesh.polygons) > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()
    obj = bpy.data.objects.new(obj_name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(_make_mat(obj_name, color, metallic, roughness))
    if smooth:
        mod = obj.modifiers.new(name="EdgeSplit", type="EDGE_SPLIT")
        mod.use_edge_angle = True
        mod.split_angle = math.radians(32.0)
        deps = bpy.context.evaluated_depsgraph_get()
        baked = bpy.data.meshes.new_from_object(obj.evaluated_get(deps))
        old = obj.data
        obj.modifiers.clear()
        obj.data = baked
        obj.data.name = obj_name
        bpy.data.meshes.remove(old, do_unlink=True)
    return obj


def add_box(name, size=(20, 20, 20), pos=(0, 0, 0), rot=(0, 0, 0), color="#64748B", metallic=0.78, roughness=0.28, bevel=0.6):
    bm = bmesh.new()
    sx, sy, sz = [max(0.5, float(v)) for v in size]
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Diagonal((sx * MM, sy * MM, sz * MM, 1.0)))
    bv = min(float(bevel), min(sx, sy, sz) * 0.22)
    if bv > 0.05:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bv * MM,
            segments=2,
            affect="EDGES",
            clamp_overlap=True,
        )
    return _finalize_bm(name, bm, color, metallic, roughness, smooth=True, mat_matrix=_world_matrix(pos, rot))


def add_cylinder(name, radius=10, height=20, pos=(0, 0, 0), rot=(0, 0, 0), color="#94A3B8", metallic=0.85, roughness=0.24, segs=40):
    bm = bmesh.new()
    r = max(0.3, float(radius)) * MM
    h = max(0.5, float(height)) * MM
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=int(segs), radius1=r, radius2=r, depth=h)
    return _finalize_bm(name, bm, color, metallic, roughness, smooth=True, mat_matrix=_world_matrix(pos, rot))


def add_cone(name, r_bottom=12, r_top=4, height=20, pos=(0, 0, 0), rot=(0, 0, 0), color="#94A3B8", metallic=0.82, roughness=0.25, segs=36):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=int(segs),
        radius1=max(0.0, float(r_bottom)) * MM,
        radius2=max(0.0, float(r_top)) * MM,
        depth=max(0.5, float(height)) * MM,
    )
    return _finalize_bm(name, bm, color, metallic, roughness, smooth=True, mat_matrix=_world_matrix(pos, rot))


def add_sphere(name, radius=10, pos=(0, 0, 0), color="#38BDF8", metallic=0.55, roughness=0.2, segs=28):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=int(segs), v_segments=max(12, int(segs // 2)), radius=max(0.3, float(radius)) * MM)
    return _finalize_bm(name, bm, color, metallic, roughness, smooth=True, mat_matrix=_world_matrix(pos, (0, 0, 0)))


def add_tube(name, r_outer=20, r_inner=14, height=20, pos=(0, 0, 0), rot=(0, 0, 0), color="#64748B", metallic=0.82, roughness=0.26, chamfer=0.5, segs=48):
    bm = bmesh.new()
    ro = max(1.0, float(r_outer)) * MM
    ri = max(0.2, min(ro * 0.92, float(r_inner) * MM))
    zh = max(0.5, float(height)) * MM * 0.5
    c = min(float(chamfer) * MM, zh * 0.35, (ro - ri) * 0.35)
    if c > 0.0001:
        profile = [
            (ri + c, -zh),
            (ro - c, -zh),
            (ro, -zh + c),
            (ro, zh - c),
            (ro - c, zh),
            (ri + c, zh),
            (ri, zh - c),
            (ri, -zh + c),
        ]
    else:
        profile = [(ri, -zh), (ro, -zh), (ro, zh), (ri, zh)]

    rings = []
    n_s = max(12, int(segs))
    n_p = len(profile)
    for i in range(n_s):
        ang = (2.0 * math.pi * i) / n_s
        ca, sa = math.cos(ang), math.sin(ang)
        rings.append([bm.verts.new((r * ca, r * sa, z)) for (r, z) in profile])
    for i in range(n_s):
        r0 = rings[i]
        r1 = rings[(i + 1) % n_s]
        for j in range(n_p):
            jn = (j + 1) % n_p
            bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))
    return _finalize_bm(name, bm, color, metallic, roughness, smooth=True, mat_matrix=_world_matrix(pos, rot))


def add_torus(name, major_r=20, minor_r=4, pos=(0, 0, 0), rot=(0, 0, 0), color="#D97706", metallic=0.88, roughness=0.22, maj_segs=48, min_segs=18):
    bm = bmesh.new()
    maj = max(1.0, float(major_r)) * MM
    min_r = max(0.3, min(maj * 0.8, float(minor_r) * MM))
    rings = []
    for i in range(maj_segs):
        a = (2.0 * math.pi * i) / maj_segs
        ca, sa = math.cos(a), math.sin(a)
        ring = []
        for j in range(min_segs):
            b = (2.0 * math.pi * j) / min_segs
            r = maj + min_r * math.cos(b)
            ring.append(bm.verts.new((r * ca, r * sa, min_r * math.sin(b))))
        rings.append(ring)
    for i in range(maj_segs):
        r0 = rings[i]
        r1 = rings[(i + 1) % maj_segs]
        for j in range(min_segs):
            jn = (j + 1) % min_segs
            bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))
    return _finalize_bm(name, bm, color, metallic, roughness, smooth=True, mat_matrix=_world_matrix(pos, rot))


def add_gear(name, teeth=16, pitch_r=18, bore_r=5, thickness=8, pos=(0, 0, 0), rot=(0, 0, 0), color="#F59E0B", metallic=0.88, roughness=0.2, internal=False, outer_ring_r=0.0):
    bm = bmesh.new()
    t_cnt = max(6, int(teeth))
    pr = max(3.0, float(pitch_r))
    tooth_h = (2.0 * math.pi * pr / t_cnt) * 0.48
    zh = max(0.5, float(thickness)) * MM * 0.5
    step = (2.0 * math.pi) / t_cnt
    pts = []

    if not internal:
        r_root = (pr - tooth_h * 0.55) * MM
        r_tip = (pr + tooth_h * 0.45) * MM
        r_in = max(0.5, min(pr * 0.72, float(bore_r))) * MM
        for i in range(t_cnt):
            a0 = i * step
            for frac, rad in ((0.0, r_root), (0.2, r_root), (0.34, r_tip), (0.6, r_tip), (0.74, r_root)):
                ang = a0 + frac * step
                pts.append((rad * math.cos(ang), rad * math.sin(ang), ang))
        outer_b = [bm.verts.new((x, y, -zh)) for x, y, _ in pts]
        outer_t = [bm.verts.new((x, y, zh)) for x, y, _ in pts]
        inner_b = [bm.verts.new((r_in * math.cos(a), r_in * math.sin(a), -zh)) for _, _, a in pts]
        inner_t = [bm.verts.new((r_in * math.cos(a), r_in * math.sin(a), zh)) for _, _, a in pts]
    else:
        r_val = (pr + tooth_h * 0.55) * MM
        r_tip = (pr - tooth_h * 0.45) * MM
        r_out = max(pr + tooth_h * 1.6, float(outer_ring_r) if outer_ring_r > 0 else pr + tooth_h * 2.6) * MM
        for i in range(t_cnt):
            a0 = i * step
            for frac, rad in ((0.0, r_val), (0.2, r_val), (0.34, r_tip), (0.6, r_tip), (0.74, r_val)):
                ang = a0 + frac * step
                pts.append((rad * math.cos(ang), rad * math.sin(ang), ang))
        inner_b = [bm.verts.new((x, y, -zh)) for x, y, _ in pts]
        inner_t = [bm.verts.new((x, y, zh)) for x, y, _ in pts]
        outer_b = [bm.verts.new((r_out * math.cos(a), r_out * math.sin(a), -zh)) for _, _, a in pts]
        outer_t = [bm.verts.new((r_out * math.cos(a), r_out * math.sin(a), zh)) for _, _, a in pts]

    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((outer_b[i], outer_b[j], outer_t[j], outer_t[i]))
        bm.faces.new((inner_b[j], inner_b[i], inner_t[i], inner_t[j]))
        bm.faces.new((inner_t[i], outer_t[i], outer_t[j], inner_t[j]))
        bm.faces.new((outer_b[i], inner_b[i], inner_b[j], outer_b[j]))
    return _finalize_bm(name, bm, color, metallic, roughness, smooth=False, mat_matrix=_world_matrix(pos, rot))


def add_bolt_ring(name, count=8, bolt_circle_r=26, bolt_r=2.2, length=6.0, z=0.0, color="#F1F5F9"):
    bm = bmesh.new()
    cnt = max(3, int(count))
    for i in range(cnt):
        ang = (2.0 * math.pi * i) / cnt
        m = Matrix.Translation((math.cos(ang) * bolt_circle_r * MM, math.sin(ang) * bolt_circle_r * MM, z * MM))
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=12,
            radius1=bolt_r * MM,
            radius2=bolt_r * MM,
            depth=length * MM,
            matrix=m,
        )
    return _finalize_bm(name, bm, color, 0.94, 0.16, smooth=True)


def add_fin_array(name, count=12, inner_r=14, outer_r=26, thickness=2.2, height=18.0, z=0.0, color="#475569"):
    bm = bmesh.new()
    cnt = max(3, int(count))
    mid_r = (inner_r + outer_r) * 0.5
    rad_len = max(1.0, outer_r - inner_r)
    for i in range(cnt):
        ang = (2.0 * math.pi * i) / cnt
        m = (
            Matrix.Translation((math.cos(ang) * mid_r * MM, math.sin(ang) * mid_r * MM, z * MM))
            @ Matrix.Rotation(ang, 4, "Z")
            @ Matrix.Diagonal((rad_len * MM, thickness * MM, height * MM, 1.0))
        )
        bmesh.ops.create_cube(bm, size=1.0, matrix=m)
    return _finalize_bm(name, bm, color, 0.85, 0.28, smooth=False)


def boolean_cut(target_name, cutter_name):
    target = bpy.data.objects.get(target_name)
    cutter = bpy.data.objects.get(cutter_name)
    if not target or not cutter:
        return
    mod = target.modifiers.new(name="BoolCut", type="BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.object = cutter
    mod.solver = "EXACT"
    bpy.context.view_layer.objects.active = target
    target.select_set(True)
    try:
        bpy.ops.object.modifier_apply(modifier=mod.name)
    except Exception:
        target.modifiers.remove(mod)
    target.select_set(False)
    bpy.data.objects.remove(cutter, do_unlink=True)


def export_glb(out_path):
    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    if not mesh_objs:
        raise RuntimeError("No 3D mesh objects were created by the generated script.")
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for o in mesh_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(out_path),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
    )
    print(f"[holo_cad_lib] EXPORTED_COUNT={len(mesh_objs)} PATH={out_path}")
