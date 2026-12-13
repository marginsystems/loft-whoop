#!/usr/bin/env python3
"""
Procedural Blender 4.4 Creature Sculptor for BUZZ OUT (Fly vs. Lizard in Sunlit Loft).
Builds two richly articulated, low-poly PBR GLB models:
  1. public/models/fly.glb    — Iridescent glossy housefly with compound crimson eyes & translucent wings
  2. public/models/lizard.glb — Giant emerald-jade house gecko/chameleon predator (~1.35m) with
                                independent swiveling turret eyes, inflating orange throat pouch,
                                articulated jaw, 4 clawed gecko-pad limbs, and 3-segment tail!

Coordinate convention: Models face +Z in Three.js (which is -Y in Blender with export_yup=True).
Run:
  /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python blender/build_creatures.py
"""
import math
from pathlib import Path
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "models"


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def hex_rgba(hex_str: str, alpha: float = 1.0):
    h = hex_str.lstrip("#")
    r = int(h[0:2], 16) / 255.0
    g = int(h[2:4], 16) / 255.0
    b = int(h[4:6], 16) / 255.0
    # sRGB to linear
    def lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (lin(r), lin(g), lin(b), alpha)


def make_mat(name: str, hex_col: str, roughness=0.5, metallic=0.0, coat=0.0, alpha=1.0, emission_hex=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = hex_rgba(hex_col, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    if alpha < 0.999:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
    if emission_hex and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = hex_rgba(emission_hex, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def bm_to_obj(bm, mat, name="Part"):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def xform(center, rot=None, scale=(1.0, 1.0, 1.0)):
    m = Matrix.Translation(Vector(center))
    if rot:
        m = m @ Euler(rot, "XYZ").to_matrix().to_4x4()
    m = m @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    return m


def ellipsoid(center, radii, mat, rot=None, seg=18, rings=12):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    bm.transform(xform(center, rot, radii))
    return bm_to_obj(bm, mat)


def sphere(center, r, mat, seg=16, rings=10):
    return ellipsoid(center, (r, r, r), mat, seg=seg, rings=rings)


def aim_z(vec: Vector):
    v = vec.normalized()
    z = Vector((0.0, 0.0, 1.0))
    dot = max(-1.0, min(1.0, z.dot(v)))
    if dot > 0.9999:
        return Matrix.Identity(4)
    if dot < -0.9999:
        return Matrix.Rotation(math.pi, 4, "X")
    axis = z.cross(v).normalized()
    angle = math.acos(dot)
    return Matrix.Rotation(angle, 4, axis)


def limb(start, end, r1, r2, mat, seg=10, round_ends=True):
    s = Vector(start)
    e = Vector(end)
    d = e - s
    if d.length < 1e-5:
        return sphere(start, r1, mat, seg=seg)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r1, radius2=r2, depth=d.length)
    bm.transform(Matrix.Translation((s + e) * 0.5) @ aim_z(d))
    if round_ends:
        for pt, rad in ((s, r1), (e, r2)):
            cap = bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=6, radius=rad)
            bmesh.ops.transform(bm, matrix=Matrix.Translation(pt) @ aim_z(d), verts=cap["verts"])
    return bm_to_obj(bm, mat)


def cone_spike(base, direction, r, length, mat, seg=7):
    d = Vector(direction).normalized()
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r, radius2=r * 0.12, depth=length)
    bm.transform(Matrix.Translation(Vector(base) + d * (length * 0.5)) @ aim_z(d))
    return bm_to_obj(bm, mat)


def voxel_fuse(parts, mat, voxel=0.012, decimate=0.45, smooth_iters=4):
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    rem = obj.modifiers.new("Remesh", "REMESH")
    rem.mode = "VOXEL"
    rem.voxel_size = voxel
    bpy.ops.object.modifier_apply(modifier=rem.name)
    sm = obj.modifiers.new("Smooth", "SMOOTH")
    sm.factor = 0.55
    sm.iterations = smooth_iters
    bpy.ops.object.modifier_apply(modifier=sm.name)
    dec = obj.modifiers.new("Decimate", "DECIMATE")
    dec.ratio = decimate
    bpy.ops.object.modifier_apply(modifier=dec.name)
    for p in obj.data.polygons:
        p.use_smooth = True
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return obj


def join_part(name, parts, pivot, parent=None, parent_world_pivot=(0, 0, 0)):
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    # Shift mesh vertices so local origin is at pivot
    offset = Matrix.Translation(-Vector(pivot))
    obj.data.transform(offset)
    if parent is not None:
        obj.parent = parent
        obj.location = Vector(pivot) - Vector(parent_world_pivot)
    else:
        obj.location = Vector(pivot)
    return obj


def export_glb(filepath: Path):
    filepath.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=str(filepath),
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_texcoords=False,
        export_normals=True,
        export_materials="EXPORT",
        export_yup=True,
    )
    print(f"[Creatures] Exported {filepath.name} ({filepath.stat().st_size // 1024} KB)")


def build_fly():
    """
    Iridescent Glossy Housefly (~0.10m styled game-readable hero scale!).
    Faces -Y in Blender (+Z in Three.js).
    """
    clear_scene()
    thorax_mat = make_mat("Fly_Thorax", "182B2E", roughness=0.22, metallic=0.68, coat=0.9)
    abdomen_mat = make_mat("Fly_Abdomen", "1E4A42", roughness=0.18, metallic=0.78, coat=1.0)
    stripe_mat = make_mat("Fly_Stripe", "D89A2B", roughness=0.35, metallic=0.35)
    eye_mat = make_mat("Fly_Eyes", "B81D24", roughness=0.12, metallic=0.20, coat=1.0, emission_hex="6B0D12", emission_strength=0.35)
    leg_mat = make_mat("Fly_Legs", "151618", roughness=0.45, metallic=0.2)
    wing_mat = make_mat("Fly_Wing", "DFF4FF", roughness=0.06, metallic=0.15, coat=1.0, alpha=0.42)
    vein_mat = make_mat("Fly_Vein", "4E6B78", roughness=0.32, metallic=0.3)

    root = bpy.data.objects.new("FlyRoot", None)
    bpy.context.scene.collection.objects.link(root)

    # 1. BODY (Thorax + Glossy Iridescent Striped Abdomen + Head + Compound Crimson Eyes + Legs)
    body_parts = [
        # Muscular rounded thorax
        ellipsoid((0.0, 0.0, 0.004), (0.017, 0.021, 0.016), thorax_mat, seg=18, rings=12),
        # Glossy emerald-teal tapering abdomen pointing backward (+Y in Blender = -Z in Three)
        ellipsoid((0.0, 0.032, -0.002), (0.019, 0.026, 0.016), abdomen_mat, rot=(math.radians(-12), 0, 0), seg=18, rings=12),
        # Subtle warm amber abdominal bands so silhouette pops against dark shadows & wood!
        ellipsoid((0.0, 0.025, 0.001), (0.0185, 0.005, 0.0155), stripe_mat, seg=16, rings=8),
        ellipsoid((0.0, 0.038, -0.003), (0.0165, 0.0045, 0.0135), stripe_mat, seg=16, rings=8),
        # Head facing forward (-Y in Blender = +Z in Three)
        ellipsoid((0.0, -0.022, 0.002), (0.013, 0.011, 0.012), thorax_mat, seg=14, rings=10),
        # Giant glossy ruby-red compound eyes!
        ellipsoid((-0.011, -0.024, 0.004), (0.0095, 0.0105, 0.0115), eye_mat, rot=(0, 0, 0.25), seg=16, rings=12),
        ellipsoid((0.011, -0.024, 0.004), (0.0095, 0.0105, 0.0115), eye_mat, rot=(0, 0, -0.25), seg=16, rings=12),
        # Cute little proboscis & forward antennae
        limb((0.0, -0.028, -0.005), (0.0, -0.034, -0.014), 0.0032, 0.0022, leg_mat, seg=8),
        limb((-0.004, -0.031, 0.007), (-0.010, -0.041, 0.012), 0.0014, 0.0008, leg_mat, seg=6),
        limb((0.004, -0.031, 0.007), (0.010, -0.041, 0.012), 0.0014, 0.0008, leg_mat, seg=6),
    ]

    # 6 delicate tucked flying legs
    for side in (-1.0, 1.0):
        for y_off, knee_y, foot_y, spread in [
            (-0.008, -0.018, -0.024, 0.018),
            (0.003, 0.006, 0.010, 0.024),
            (0.014, 0.028, 0.042, 0.022),
        ]:
            hip = (side * 0.011, y_off, -0.008)
            knee = (side * spread, knee_y, -0.020)
            foot = (side * (spread * 0.88), foot_y, -0.032)
            body_parts.append(limb(hip, knee, 0.0018, 0.0014, leg_mat, seg=6))
            body_parts.append(limb(knee, foot, 0.0014, 0.0009, leg_mat, seg=6))

    body_obj = join_part("FlyBody", body_parts, (0.0, 0.0, 0.0), parent=root)

    # 2. ARTICULATED TRANSLUCENT WINGS (WingL, WingR) hinged on upper thorax
    for side, wname in ((-1.0, "WingL"), (1.0, "WingR")):
        hinge = (side * 0.011, 0.001, 0.013)
        wparts = [
            # Thin teardrop iridescent wing blade
            ellipsoid(
                (side * 0.044, 0.018, 0.018),
                (0.036, 0.017, 0.0012),
                wing_mat,
                rot=(0.08, side * -0.10, side * -0.45),
                seg=16,
                rings=6,
            ),
            # Crisp structural leading wing vein
            limb(hinge, (side * 0.072, 0.022, 0.022), 0.0014, 0.0007, vein_mat, seg=6),
            limb((side * 0.030, 0.008, 0.016), (side * 0.062, 0.030, 0.019), 0.0009, 0.0005, vein_mat, seg=5),
        ]
        join_part(wname, wparts, hinge, parent=body_obj, parent_world_pivot=(0.0, 0.0, 0.0))

    export_glb(OUT_DIR / "fly.glb")


def build_gecko_foot(ankle, forward_dir, side_sign, mat_skin, mat_pad):
    """Builds a spread 4-toed sticky gecko foot with bulbous adhesive toe pads."""
    a = Vector(ankle)
    f = Vector(forward_dir).normalized()
    parts = []
    for ang_deg, length in ((-48, 0.055), (-16, 0.072), (18, 0.072), (52, 0.052)):
        rad = math.radians(ang_deg * side_sign)
        d = Vector((f.x * math.cos(rad) - f.y * math.sin(rad), f.x * math.sin(rad) + f.y * math.cos(rad), -0.10)).normalized()
        tip = a + d * length
        parts.append(limb(a, tip, 0.010, 0.007, mat_skin, seg=6))
        parts.append(ellipsoid(tip, (0.014, 0.016, 0.007), mat_pad, seg=8, rings=6))
    return parts


def build_lizard():
    """
    REX — Giant Hungry Sunlit Loft Gecko / Chameleon (~1.35m nose to tail!).
    Faces -Y in Blender (+Z in Three.js). Sits on Z=0 ground plane!
    """
    clear_scene()
    skin = make_mat("Liz_Skin", "2C7A3B", roughness=0.42, metallic=0.05, coat=0.35)
    belly = make_mat("Liz_Belly", "D4C78C", roughness=0.58)
    crest = make_mat("Liz_Crest", "B85C1C", roughness=0.45)
    spot = make_mat("Liz_Spot", "1B4D25", roughness=0.40)
    throat_mat = make_mat("Liz_Throat", "E66A20", roughness=0.38, coat=0.25)
    mouth_in = make_mat("Liz_MouthInside", "8F2438", roughness=0.28, coat=0.7)
    teeth_mat = make_mat("Liz_Teeth", "EFEBD6", roughness=0.25)
    eye_gold = make_mat("Liz_EyeGold", "F2B818", roughness=0.08, coat=1.0, emission_hex="B87A08", emission_strength=0.45)
    pupil_mat = make_mat("Liz_Pupil", "070709", roughness=0.05, coat=1.0)
    pad_mat = make_mat("Liz_Pad", "9AB86E", roughness=0.52)

    root = bpy.data.objects.new("LizardRoot", None)
    bpy.context.scene.collection.objects.link(root)

    # 1. BODY: Muscular reptilian torso hovering cleanly at Z=0.145 with splayed legs reaching Z=0
    body_pivot = (0.0, 0.0, 0.145)
    torso_raw = [
        ellipsoid((0.0, 0.0, 0.155), (0.115, 0.255, 0.082), skin, seg=20, rings=14),
        ellipsoid((0.0, -0.19, 0.165), (0.092, 0.110, 0.072), skin, seg=16, rings=12),  # shoulders
        ellipsoid((0.0, 0.20, 0.150), (0.095, 0.105, 0.068), skin, seg=16, rings=12),   # hips
        ellipsoid((0.0, -0.29, 0.185), (0.062, 0.085, 0.058), skin, seg=14, rings=10),  # neck base
    ]
    torso_sculpt = voxel_fuse(torso_raw, skin, voxel=0.018, decimate=0.48, smooth_iters=4)

    body_parts = [
        torso_sculpt,
        # Warm cream underbelly
        ellipsoid((0.0, 0.0, 0.100), (0.092, 0.225, 0.042), belly, seg=16, rings=10),
    ]
    # Dorsal reptilian crest spikes running down the spine + dark emerald tiger stripes!
    for i in range(9):
        y = -0.24 + i * 0.062
        z = 0.225 - abs(i - 3) * 0.004
        body_parts.append(cone_spike((0.0, y, z), (0.0, 0.25, 1.0), 0.015, 0.042 - abs(i - 3) * 0.003, crest))
        if i % 2 == 0:
            body_parts.append(ellipsoid((-0.078, y, 0.175), (0.032, 0.022, 0.028), spot, seg=10, rings=8))
            body_parts.append(ellipsoid((0.078, y, 0.175), (0.032, 0.022, 0.028), spot, seg=10, rings=8))

    body_obj = join_part("Body", body_parts, body_pivot, parent=root)

    # 2. HEAD: Angular predatory gecko/chameleon skull + upper snout + brow ridges + dark wet mouth cavity
    head_pivot = (0.0, -0.32, 0.195)
    skull_raw = [
        ellipsoid((0.0, -0.40, 0.225), (0.095, 0.105, 0.068), skin, seg=18, rings=12),   # cranium
        ellipsoid((0.0, -0.52, 0.205), (0.068, 0.115, 0.044), skin, seg=16, rings=10),   # snout
        ellipsoid((-0.068, -0.42, 0.268), (0.034, 0.048, 0.026), skin, seg=12, rings=8), # left brow crest
        ellipsoid((0.068, -0.42, 0.268), (0.034, 0.048, 0.026), skin, seg=12, rings=8),  # right brow crest
        ellipsoid((0.0, -0.34, 0.268), (0.056, 0.065, 0.046), skin, seg=14, rings=10),   # rear crown casque
    ]
    skull_sculpt = voxel_fuse(skull_raw, skin, voxel=0.014, decimate=0.48, smooth_iters=4)

    head_parts = [
        skull_sculpt,
        # Rear crown crest ridge spikes
        cone_spike((0.0, -0.33, 0.305), (0.0, 0.35, 1.0), 0.016, 0.048, crest),
        cone_spike((0.0, -0.38, 0.292), (0.0, 0.25, 1.0), 0.014, 0.038, crest),
        # Wet red-pink inner palate/gullet visible when jaws snap open!
        ellipsoid((0.0, -0.48, 0.188), (0.052, 0.095, 0.026), mouth_in, seg=12, rings=8),
        # Nostrils
        sphere((-0.028, -0.595, 0.220), 0.008, pupil_mat, seg=8, rings=6),
        sphere((0.028, -0.595, 0.220), 0.008, pupil_mat, seg=8, rings=6),
    ]
    # Small neat upper reptile teeth along snout edge
    for i in range(7):
        ang = -0.85 + i * (1.7 / 6.0)
        tx = math.sin(ang) * 0.055
        ty = -0.50 - math.cos(ang) * 0.095
        head_parts.append(cone_spike((tx, ty, 0.175), (0.0, 0.0, -1.0), 0.005, 0.014, teeth_mat, seg=5))

    head_obj = join_part("Head", head_parts, head_pivot, parent=body_obj, parent_world_pivot=body_pivot)

    # 2B. INDEPENDENTLY SWIVELING GIANT GOLDEN REPTILE TURRET EYES (EyeL, EyeR)
    for side, ename in ((-1.0, "EyeL"), (1.0, "EyeR")):
        epivot = (side * 0.078, -0.435, 0.252)
        eparts = [
            # Scaly chameleon-style outer eyelid turret ring
            ellipsoid((epivot[0] - side * 0.006, epivot[1], epivot[2]), (0.032, 0.034, 0.034), skin, seg=14, rings=10),
            # Bulging golden reptilian iris eyeball
            sphere((epivot[0] + side * 0.006, epivot[1] - 0.004, epivot[2]), 0.029, eye_gold, seg=16, rings=12),
            # Sharp vertical cat/gecko slit pupil facing forward (-Y in Blender -> +Z in Three)
            ellipsoid((epivot[0] + side * 0.009, epivot[1] - 0.030, epivot[2]), (0.0065, 0.006, 0.021), pupil_mat, seg=10, rings=8),
        ]
        join_part(ename, eparts, epivot, parent=head_obj, parent_world_pivot=head_pivot)

    # 2C. ARTICULATED LOWER JAW (Jaw) + INFLATING ORANGE THREAT THROAT POUCH (Throat)
    jaw_pivot = (0.0, -0.375, 0.175)
    jaw_parts = [
        ellipsoid((0.0, -0.49, 0.162), (0.062, 0.112, 0.026), skin, seg=14, rings=10),
        ellipsoid((0.0, -0.49, 0.148), (0.052, 0.095, 0.018), belly, seg=12, rings=8),
        ellipsoid((0.0, -0.48, 0.174), (0.048, 0.092, 0.015), mouth_in, seg=12, rings=8),
    ]
    join_part("Jaw", jaw_parts, jaw_pivot, parent=head_obj, parent_world_pivot=head_pivot)

    # Inflating dewlap / throat pouch (scales up & glows vibrant orange during AIM_LOCK telegraph!)
    throat_pivot = (0.0, -0.39, 0.145)
    throat_parts = [
        ellipsoid((0.0, -0.41, 0.125), (0.056, 0.075, 0.042), throat_mat, seg=14, rings=10),
    ]
    join_part("Throat", throat_parts, throat_pivot, parent=head_obj, parent_world_pivot=head_pivot)

    # 3. FOUR SPRAWLED MUSCULAR GECKO LIMBS WITH STICKY TOE PADS (LegFL, LegFR, LegRL, LegRR)
    leg_specs = [
        ("LegFL", -1.0, (-0.095, -0.18, 0.135), (-0.195, -0.22, 0.110), (-0.205, -0.27, 0.015), (-0.35, -1.0, 0.0)),
        ("LegFR", 1.0,  (0.095, -0.18, 0.135),  (0.195, -0.22, 0.110),  (0.205, -0.27, 0.015),  (0.35, -1.0, 0.0)),
        ("LegRL", -1.0, (-0.095, 0.19, 0.130),  (-0.205, 0.23, 0.105),  (-0.215, 0.17, 0.015),  (-0.55, -0.8, 0.0)),
        ("LegRR", 1.0,  (0.095, 0.19, 0.130),   (0.205, 0.23, 0.105),   (0.215, 0.17, 0.015),   (0.55, -0.8, 0.0)),
    ]
    for lname, side, hip, knee, ankle, fdir in leg_specs:
        lparts = [
            limb(hip, knee, 0.036, 0.026, skin, seg=10),
            limb(knee, ankle, 0.025, 0.018, skin, seg=10),
            *build_gecko_foot(ankle, fdir, side, skin, pad_mat),
        ]
        join_part(lname, lparts, hip, parent=body_obj, parent_world_pivot=body_pivot)

    # 4. 3-SEGMENT ARTICULATED SINUOUS TAIL (Tail1 -> Tail2 -> Tail3)
    t1_pivot = (0.0, 0.25, 0.145)
    t1_parts = [
        limb((0.0, 0.24, 0.145), (0.0, 0.50, 0.125), 0.064, 0.042, skin, seg=12),
        cone_spike((0.0, 0.34, 0.185), (0.0, 0.3, 1.0), 0.012, 0.030, crest),
        cone_spike((0.0, 0.44, 0.172), (0.0, 0.3, 1.0), 0.010, 0.025, crest),
    ]
    t1_obj = join_part("Tail1", t1_parts, t1_pivot, parent=body_obj, parent_world_pivot=body_pivot)

    t2_pivot = (0.0, 0.49, 0.125)
    t2_parts = [
        limb((0.0, 0.48, 0.125), (0.0, 0.72, 0.115), 0.042, 0.024, skin, seg=10),
        ellipsoid((0.0, 0.60, 0.125), (0.032, 0.022, 0.028), spot, seg=8, rings=6),
    ]
    t2_obj = join_part("Tail2", t2_parts, t2_pivot, parent=t1_obj, parent_world_pivot=t1_pivot)

    t3_pivot = (0.0, 0.71, 0.115)
    t3_parts = [
        limb((0.0, 0.70, 0.115), (0.0, 0.94, 0.135), 0.024, 0.008, skin, seg=8),
    ]
    join_part("Tail3", t3_parts, t3_pivot, parent=t2_obj, parent_world_pivot=t2_pivot)

    export_glb(OUT_DIR / "lizard.glb")


if __name__ == "__main__":
    build_fly()
    build_lizard()
