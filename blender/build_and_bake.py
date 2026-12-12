#!/usr/bin/env python3
"""
LOFT WHOOP — Master Blender 4.4 Cycles Metal GPU Loft Builder & HDR Lightmap Baker.

Builds a sunlit 10.0m x 6.8m x 3.6m multi-zone European designer loft from CC0 Poly Haven
assets + architectural timber mezzanine & ceiling beams, bakes 3x 2048x2048 Cycles Metal
multi-bounce HDR lightmaps + 360-degree indoor reflection probe (env_loft.hdr), exports
size-optimized loft.glb (<22 MB) with UV0 PBR + UV1 disjoint lightmap UVs, and writes
public/loft_manifest.json with exact OBB colliders, 12 race gates, and freestyle gaps.
"""
import argparse
import json
import math
import os
import shutil
import subprocess
import sys
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Euler, Matrix, Vector

ROOT = Path(__file__).resolve().parent.parent
RAW = Path("/Users/maratarguinbaev/.gemini/antigravity/scratch/gecko-room/assets_raw")
PUBLIC = ROOT / "public"
PREVIEW_DIR = ROOT / "blender" / "previews"
TMP_TEX_DIR = Path("/tmp/loft_whoop_resized_tex")

# Loft interior dimensions in Blender Z-up meters (10.0m x 6.8m x 3.6m)
LOFT_W = 10.0  # X: -5.00 .. +5.00
LOFT_D = 6.8   # Y: -3.40 (South French Windows) .. +3.40 (North Gallery Wall)
LOFT_H = 3.60  # Z:  0.00 .. +3.60
WALL_T = 0.30

# Golden afternoon sun shining diagonally from South-East (+X, -Y, +Z) deep across the loft
SUN_ELEV_DEG = 23.0
SUN_AZIM_DEG = 22.0
SUN_COLOR = (1.0, 0.85, 0.63)
SUN_STRENGTH = 8.4
LIGHTMAP_SCALE = 8.0


def b2t_vec(v):
    """Convert Blender Z-up (x, y, z) to Three.js Y-up (x, z, -y)."""
    return [round(float(v[0]), 4), round(float(v[2]), 4), round(float(-v[1]), 4)]


def b2t_size(s):
    """Convert Blender (sx, sy, sz) extents to Three.js (sx, sz, sy)."""
    return [round(float(s[0]), 4), round(float(s[2]), 4), round(float(s[1]), 4)]


def compute_sun_to_vec():
    el = math.radians(SUN_ELEV_DEG)
    az = math.radians(SUN_AZIM_DEG)
    sx = math.cos(el) * math.sin(az)
    sy = -math.cos(el) * math.cos(az)
    sz = math.sin(el)
    return Vector((sx, sy, sz)).normalized()


def setup_cycles_metal(samples=128, denoise=True):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'METAL'
    prefs.get_devices()
    has_metal = False
    for d in prefs.devices:
        use = (d.type == 'METAL')
        d.use = use
        if use:
            has_metal = True
    scene.cycles.device = 'GPU' if has_metal else 'CPU'
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.018
    scene.cycles.use_denoising = denoise
    scene.cycles.denoiser = 'OPENIMAGEDENOISE'
    scene.cycles.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.cycles.glossy_bounces = 4
    scene.cycles.transmission_bounces = 4
    scene.cycles.transparent_max_bounces = 8
    scene.cycles.sample_clamp_indirect = 8.0
    scene.view_settings.view_transform = 'AgX'
    try:
        scene.view_settings.look = 'AgX - Punchy'
    except Exception:
        scene.view_settings.look = 'None'
    scene.view_settings.exposure = 0.0
    print(f"[Cycles] device={scene.cycles.device} samples={samples} denoise={denoise}")


def make_adjusted_image(src_path: Path, out_path: Path, mode: str, param: float):
    if out_path.exists():
        return out_path
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img = bpy.data.images.load(str(src_path), check_existing=False)
    w, h = img.size
    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    arr = arr.reshape((h, w, 4))
    if mode == 'desat_warm':
        rgb = arr[:, :, :3]
        lum = 0.2126 * rgb[:, :, 0:1] + 0.7152 * rgb[:, :, 1:2] + 0.0722 * rgb[:, :, 2:3]
        muted = lum * (1.0 - param) + rgb * param
        muted[:, :, 0] *= 0.88
        muted[:, :, 1] *= 0.78
        muted[:, :, 2] *= 0.68
        arr[:, :, :3] = np.clip(muted, 0.0, 1.0)
    elif mode == 'scale_rough':
        arr[:, :, 1] = np.clip(arr[:, :, 1] * param, 0.06, 1.0)

    out_img = bpy.data.images.new("TmpAdj", width=w, height=h, alpha=False, float_buffer=False)
    out_img.colorspace_settings.name = 'Non-Color' if mode == 'scale_rough' else 'sRGB'
    out_img.pixels.foreach_set(arr.ravel())
    out_img.filepath_raw = str(out_path)
    out_img.file_format = 'JPEG'
    out_img.save()
    bpy.data.images.remove(out_img)
    bpy.data.images.remove(img)
    return out_path


def make_pbr_material(name, tex_dir, uv_scale=(1.0, 1.0), rough_mult=1.0, normal_str=1.0, tint=(1.0, 1.0, 1.0), desat_sat=None):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new('ShaderNodeOutputMaterial')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])

    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (uv_scale[0], uv_scale[1], 1.0)
    nt.links.new(tc.outputs['UV'], mp.inputs['Vector'])

    def find_tex(prefix):
        for ext in ('jpg', 'png', 'webp'):
            p = tex_dir / f"{prefix}.{ext}"
            if p.exists():
                return p
        return None

    diff_p = find_tex('Diffuse')
    if diff_p:
        if desat_sat is not None:
            diff_p = make_adjusted_image(diff_p, TMP_TEX_DIR / f"{tex_dir.name}_Diffuse_desat_{int(desat_sat*100)}.jpg", 'desat_warm', desat_sat)
        tex = nt.nodes.new('ShaderNodeTexImage')
        img = bpy.data.images.load(str(diff_p), check_existing=True)
        img.colorspace_settings.name = 'sRGB'
        tex.image = img
        nt.links.new(mp.outputs['Vector'], tex.inputs['Vector'])
        if tint != (1.0, 1.0, 1.0):
            mix = nt.nodes.new('ShaderNodeMix')
            mix.data_type = 'RGBA'
            mix.blend_type = 'MULTIPLY'
            mix.inputs['Factor'].default_value = 1.0
            mix.inputs['B'].default_value = (tint[0], tint[1], tint[2], 1.0)
            nt.links.new(tex.outputs['Color'], mix.inputs['A'])
            nt.links.new(mix.outputs['Result'], bsdf.inputs['Base Color'])
        else:
            nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])

    arm_p = find_tex('arm')
    if arm_p:
        if abs(rough_mult - 1.0) > 1e-3:
            arm_p = make_adjusted_image(arm_p, TMP_TEX_DIR / f"{tex_dir.name}_arm_r{int(rough_mult*100)}.jpg", 'scale_rough', rough_mult)
        tex = nt.nodes.new('ShaderNodeTexImage')
        img = bpy.data.images.load(str(arm_p), check_existing=True)
        img.colorspace_settings.name = 'Non-Color'
        tex.image = img
        nt.links.new(mp.outputs['Vector'], tex.inputs['Vector'])
        sep = nt.nodes.new('ShaderNodeSeparateColor')
        nt.links.new(tex.outputs['Color'], sep.inputs['Color'])
        nt.links.new(sep.outputs['Green'], bsdf.inputs['Roughness'])
        nt.links.new(sep.outputs['Blue'], bsdf.inputs['Metallic'])

    nor_p = find_tex('nor_gl')
    if nor_p:
        tex = nt.nodes.new('ShaderNodeTexImage')
        img = bpy.data.images.load(str(nor_p), check_existing=True)
        img.colorspace_settings.name = 'Non-Color'
        tex.image = img
        nt.links.new(mp.outputs['Vector'], tex.inputs['Vector'])
        nmap = nt.nodes.new('ShaderNodeNormalMap')
        nmap.inputs['Strength'].default_value = normal_str
        nt.links.new(tex.outputs['Color'], nmap.inputs['Color'])
        nt.links.new(nmap.outputs['Normal'], bsdf.inputs['Normal'])

    return mat


def make_box(name, size, loc, mat, bevel_width=0.005, uv_density=1.0, collection=None):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    (collection or bpy.context.scene.collection).objects.link(obj)

    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel_width > 0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel_width,
            segments=2,
            affect='EDGES',
            clamp_overlap=True,
        )

    uv_layer = bm.loops.layers.uv.new("UVMap")
    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * uv_density, co.y * uv_density
            elif ax >= ay:
                u, v = co.y * uv_density, co.z * uv_density
            else:
                u, v = co.x * uv_density, co.z * uv_density
            loop[uv_layer].uv = (u, v)

    bm.to_mesh(mesh)
    bm.free()
    obj.location = Vector(loc)
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.use_smooth = False
    return obj


def build_curtain(name, x_center, y_pos, z_bottom, z_top, width, mat, col):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)

    nx, nz = 20, 14
    bm = bmesh.new()
    verts = []
    for iz in range(nz + 1):
        tz = iz / nz
        z = z_bottom + (z_top - z_bottom) * tz
        row = []
        for ix in range(nx + 1):
            tx = ix / nx
            gather = 0.88 + 0.12 * (1.0 - tz)
            x = x_center + (tx - 0.5) * width * gather
            pleat = math.sin(tx * math.pi * 7.0) * (0.044 + 0.015 * (1.0 - tz))
            billow = math.sin(tz * math.pi) * 0.025
            y = y_pos + pleat + billow
            row.append(bm.verts.new((x, y, z)))
        verts.append(row)

    uv_layer = bm.loops.layers.uv.new("UVMap")
    for iz in range(nz):
        for ix in range(nx):
            f = bm.faces.new((
                verts[iz][ix],
                verts[iz][ix + 1],
                verts[iz + 1][ix + 1],
                verts[iz + 1][ix],
            ))
            f.smooth = True
            uvs = [
                (ix / nx * 1.5, iz / nz * 3.0),
                ((ix + 1) / nx * 1.5, iz / nz * 3.0),
                ((ix + 1) / nx * 1.5, (iz + 1) / nz * 3.0),
                (ix / nx * 1.5, (iz + 1) / nz * 3.0),
            ]
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv

    bmesh.ops.solidify(bm, geom=list(bm.faces), thickness=0.005)
    bm.to_mesh(mesh)
    bm.free()
    obj.data.materials.append(mat)
    return obj


def add_collider_box(colliders, cid, kind, center_bl, size_bl, rot_z_deg=0.0):
    """Add an OBB collider from Blender Z-up center/size/rotZ into Three.js Y-up coords."""
    # Note: Blender rotZ +theta rotates X toward +Y; in Three.js (x, z, -y), that maps to rotY = +theta!
    colliders.append({
        "id": cid,
        "kind": kind,
        "center": b2t_vec(center_bl),
        "halfExtents": [round(float(size_bl[0]) * 0.5, 4), round(float(size_bl[2]) * 0.5, 4), round(float(size_bl[1]) * 0.5, 4)],
        "rotY": round(math.radians(rot_z_deg), 5),
    })


def build_architecture(col_arch, col_glass, manifest, colliders):
    hw = LOFT_W * 0.5  # 5.0
    hd = LOFT_D * 0.5  # 3.4

    mat_floor = make_pbr_material(
        "Arch_Parquet",
        RAW / "textures" / "herringbone_parquet",
        uv_scale=(0.68, 0.68),
        rough_mult=0.70,
        normal_str=0.82,
        tint=(0.94, 0.88, 0.80),
    )
    mat_wall = make_pbr_material(
        "Arch_PlasterWall",
        RAW / "textures" / "beige_wall_001",
        uv_scale=(0.48, 0.48),
        rough_mult=1.0,
        normal_str=0.60,
        tint=(0.96, 0.93, 0.87),
    )
    mat_ceiling = make_pbr_material(
        "Arch_Ceiling",
        RAW / "textures" / "white_plaster_02",
        uv_scale=(0.45, 0.45),
        rough_mult=1.0,
        normal_str=0.30,
        tint=(0.97, 0.95, 0.92),
    )
    mat_oak_beam = make_pbr_material(
        "Arch_OakTimber",
        RAW / "textures" / "fine_grained_wood",
        uv_scale=(0.65, 0.65),
        rough_mult=0.74,
        normal_str=0.65,
        tint=(0.56, 0.41, 0.28),
    )
    mat_trim = make_pbr_material(
        "Arch_TrimWood",
        RAW / "textures" / "fine_grained_wood",
        uv_scale=(0.8, 0.8),
        rough_mult=0.66,
        normal_str=0.55,
        tint=(0.40, 0.28, 0.19),
    )
    mat_painted_trim = make_pbr_material(
        "Arch_PaintedTrim",
        RAW / "textures" / "white_plaster_02",
        uv_scale=(0.8, 0.8),
        rough_mult=0.55,
        normal_str=0.18,
        tint=(0.92, 0.89, 0.83),
    )
    mat_rug = make_pbr_material(
        "Arch_Rug",
        RAW / "textures" / "quatrefoil_jacquard_fabric",
        uv_scale=(1.9, 1.9),
        rough_mult=1.0,
        normal_str=0.95,
        tint=(1.0, 1.0, 1.0),
        desat_sat=0.38,
    )
    mat_curtain = make_pbr_material(
        "Arch_LinenCurtain",
        RAW / "textures" / "white_plaster_02",
        uv_scale=(2.0, 2.0),
        rough_mult=0.95,
        normal_str=0.22,
        tint=(0.94, 0.90, 0.82),
    )
    c_bsdf = next(n for n in mat_curtain.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    c_bsdf.inputs['Subsurface Weight'].default_value = 0.35
    c_bsdf.inputs['Subsurface Scale'].default_value = 0.03

    mat_brass = bpy.data.materials.new("Arch_Brass")
    mat_brass.use_nodes = True
    b_bsdf = mat_brass.node_tree.nodes['Principled BSDF']
    b_bsdf.inputs['Base Color'].default_value = (0.80, 0.62, 0.30, 1.0)
    b_bsdf.inputs['Metallic'].default_value = 0.94
    b_bsdf.inputs['Roughness'].default_value = 0.24

    mat_pad = bpy.data.materials.new("Arch_LaunchPad")
    mat_pad.use_nodes = True
    p_bsdf = mat_pad.node_tree.nodes['Principled BSDF']
    p_bsdf.inputs['Base Color'].default_value = (0.12, 0.13, 0.15, 1.0)
    p_bsdf.inputs['Roughness'].default_value = 0.72

    mat_glass = bpy.data.materials.new("WindowGlass")
    mat_glass.use_nodes = True
    g_bsdf = mat_glass.node_tree.nodes['Principled BSDF']
    g_bsdf.inputs['Base Color'].default_value = (0.94, 0.98, 1.0, 1.0)
    g_bsdf.inputs['Roughness'].default_value = 0.03
    g_bsdf.inputs['IOR'].default_value = 1.5
    g_bsdf.inputs['Alpha'].default_value = 0.14

    arch_objs = []
    surface_kinds = {}

    def add_arch(obj, kind, collide_size=None, collide_loc=None):
        arch_objs.append(obj)
        surface_kinds[obj.name] = kind
        if collide_size is not None and collide_loc is not None:
            add_collider_box(colliders, obj.name, kind, collide_loc, collide_size)
        return obj

    # 1. Waxed Herringbone Parquet Floor & Loft Plaster Ceiling
    add_arch(make_box("Arch_Floor", (LOFT_W + WALL_T * 2, LOFT_D + WALL_T * 2, 0.14), (0, 0, -0.07), mat_floor, 0.0, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_Ceiling", (LOFT_W + WALL_T * 2, LOFT_D + WALL_T * 2, 0.14), (0, 0, LOFT_H + 0.07), mat_ceiling, 0.0, 1.0, col_arch), "plaster")

    # 2. North, West, East Solid Perimeter Walls
    add_arch(make_box("Arch_WallNorth", (LOFT_W + WALL_T * 2, WALL_T, LOFT_H + 0.2), (0, hd + WALL_T * 0.5, LOFT_H * 0.5), mat_wall, 0.004, 1.0, col_arch), "plaster")
    add_arch(make_box("Arch_WallWest", (WALL_T, LOFT_D + WALL_T * 2, LOFT_H + 0.2), (-hw - WALL_T * 0.5, 0, LOFT_H * 0.5), mat_wall, 0.004, 1.0, col_arch), "plaster")
    add_arch(make_box("Arch_WallEast", (WALL_T, LOFT_D + WALL_T * 2, LOFT_H + 0.2), (hw + WALL_T * 0.5, 0, LOFT_H * 0.5), mat_wall, 0.004, 1.0, col_arch), "plaster")

    # 3. Grand South Window Wall with THREE Tall French Atelier Windows (Z = 0.48 .. 3.16!)
    win_z0, win_z1 = 0.48, 3.16
    win_h = win_z1 - win_z0
    win_spans = [(-4.25, -1.95), (-1.15, 1.15), (1.95, 4.25)]
    sy = -hd - WALL_T * 0.5

    add_arch(make_box("Arch_SouthBelow", (LOFT_W + WALL_T * 2, WALL_T, win_z0), (0, sy, win_z0 * 0.5), mat_wall, 0.004, 1.0, col_arch), "plaster")
    top_h = LOFT_H - win_z1
    add_arch(make_box("Arch_SouthAbove", (LOFT_W + WALL_T * 2, WALL_T, top_h), (0, sy, win_z1 + top_h * 0.5), mat_wall, 0.004, 1.0, col_arch), "plaster")

    pillars = [
        ("Arch_SouthPier0", -hw - WALL_T, -4.25),
        ("Arch_SouthPier1", -1.95, -1.15),
        ("Arch_SouthPier2", 1.15, 1.95),
        ("Arch_SouthPier3", 4.25, hw + WALL_T),
    ]
    for pname, x0, x1 in pillars:
        add_arch(make_box(pname, (x1 - x0, WALL_T, win_h), ((x0 + x1) * 0.5, sy, win_z0 + win_h * 0.5), mat_wall, 0.004, 1.0, col_arch), "plaster")

    win_frame_infos = []
    for wi, (x0, x1) in enumerate(win_spans):
        cx = (x0 + x1) * 0.5
        ww = x1 - x0
        cz = (win_z0 + win_z1) * 0.5
        # Deep beveled walnut windowsill
        add_arch(make_box(f"Arch_WinSill_{wi}", (ww + 0.16, WALL_T + 0.10, 0.048), (cx, -hd - WALL_T * 0.5 + 0.04, win_z0 + 0.024), mat_trim, 0.006, 1.0, col_arch), "wood")
        ft = 0.06
        fy = -hd - WALL_T * 0.45
        add_arch(make_box(f"Arch_WinFrameTop_{wi}", (ww, 0.09, ft), (cx, fy, win_z1 - ft * 0.5), mat_trim, 0.004, 1.0, col_arch), "wood")
        add_arch(make_box(f"Arch_WinFrameL_{wi}", (ft, 0.09, win_h), (x0 + ft * 0.5, fy, cz), mat_trim, 0.004, 1.0, col_arch), "wood")
        add_arch(make_box(f"Arch_WinFrameR_{wi}", (ft, 0.09, win_h), (x1 - ft * 0.5, fy, cz), mat_trim, 0.004, 1.0, col_arch), "wood")
        # Classic 3-bay vertical mullions + 2 horizontal muntins (dramatic golden sunbeam pane grids!)
        for v_i, vx in enumerate((x0 + ww * 0.333, x0 + ww * 0.667)):
            add_arch(make_box(f"Arch_WinMullionV_{wi}_{v_i}", (0.044, 0.065, win_h - 0.06), (vx, fy, cz), mat_trim, 0.003, 1.0, col_arch), "wood")
        for h_i, fz in enumerate((0.34, 0.68)):
            mz = win_z0 + win_h * fz
            add_arch(make_box(f"Arch_WinMullionH_{wi}_{h_i}", (ww - 0.06, 0.05, 0.036), (cx, fy, mz), mat_trim, 0.003, 1.0, col_arch), "wood")
        g_obj = make_box(f"WindowGlass_{wi}", (ww - 0.08, 0.008, win_h - 0.08), (cx, fy - 0.025, cz), mat_glass, 0.0, 1.0, col_glass)
        g_obj.visible_shadow = False
        surface_kinds[g_obj.name] = "glass"
        win_frame_infos.append({
            "center": b2t_vec((cx, -hd, cz)),
            "width": round(ww, 3),
            "height": round(win_h, 3),
        })

    # 4. Exterior European Balcony Terrace & Warm Plaster Parapet outside Windows
    add_arch(make_box("Arch_BalconyFloor", (LOFT_W + 3.0, 1.6, 0.14), (0, -hd - WALL_T - 0.8, 0.04), mat_wall, 0.01, 0.45, col_arch), "plaster")
    add_arch(make_box("Arch_BalconyParapet", (LOFT_W + 3.0, 0.20, 0.94), (0, -hd - WALL_T - 1.50, 0.50), mat_wall, 0.012, 0.45, col_arch), "plaster")

    # 5. Exposed Solid Oak Ceiling Cross-Beams (4 architectural beams spanning full depth!)
    beam_xs = [-3.40, -1.35, +0.90, +2.90]
    for bi, bx in enumerate(beam_xs):
        b_size = (0.20, LOFT_D - 0.02, 0.26)
        b_loc = (bx, 0.0, LOFT_H - 0.13)
        add_arch(make_box(f"Arch_CeilingBeam_{bi}", b_size, b_loc, mat_oak_beam, 0.010, 0.8, col_arch), "wood", b_size, b_loc)

    # 6. ZONE C — Raised Timber Mezzanine Gallery Bridge & Grand Sunlit Archway (East X = +3.35 .. +5.00)
    mez_x0, mez_x1 = 3.35, hw
    mez_w = mez_x1 - mez_x0
    mez_cx = (mez_x0 + mez_x1) * 0.5
    mez_deck_z = 1.92
    mez_thick = 0.16
    # Main upper mezzanine gallery deck (solid oak + parquet top!)
    deck_size = (mez_w, LOFT_D - 0.02, mez_thick)
    deck_loc = (mez_cx, 0.0, mez_deck_z - mez_thick * 0.5)
    add_arch(make_box("Arch_MezzDeck", deck_size, deck_loc, mat_oak_beam, 0.010, 0.7, col_arch), "wood", deck_size, deck_loc)
    # Parquet floor inlay on top of mezzanine deck
    add_arch(make_box("Arch_MezzFloorTop", (mez_w - 0.06, LOFT_D - 0.08, 0.02), (mez_cx + 0.02, 0.0, mez_deck_z + 0.01), mat_floor, 0.002, 0.85, col_arch), "wood")
    # Heavy exposed front fascia girder beam along X = +3.35
    fascia_size = (0.20, LOFT_D - 0.02, 0.24)
    fascia_loc = (mez_x0 + 0.10, 0.0, mez_deck_z - 0.12)
    add_arch(make_box("Arch_MezzFascia", fascia_size, fascia_loc, mat_trim, 0.010, 0.8, col_arch), "wood", fascia_size, fascia_loc)
    # Two stout oak support columns framing the huge 3.1m wide sunlit Archway underneath!
    for ci, cy in enumerate((-1.75, +1.75)):
        col_size = (0.22, 0.22, mez_deck_z - 0.22)
        col_loc = (mez_x0 + 0.11, cy, (mez_deck_z - 0.22) * 0.5)
        add_arch(make_box(f"Arch_MezzCol_{ci}", col_size, col_loc, mat_oak_beam, 0.010, 0.8, col_arch), "wood", col_size, col_loc)
        # Sculpted angled timber knee-braces giving authentic European gallery arch silhouette
        brace_z = mez_deck_z - 0.34
        brace_y = cy + (0.24 if cy < 0 else -0.24)
        add_arch(make_box(f"Arch_MezzCorbel_{ci}", (0.16, 0.34, 0.14), (mez_x0 + 0.11, brace_y, brace_z), mat_trim, 0.008, 0.8, col_arch), "wood", (0.16, 0.34, 0.14), (mez_x0 + 0.11, brace_y, brace_z))

    # Minimalist Brass & Oak Mezzanine Guardrails on North and South wings — leaving wide 2.0m center FPV entry gap!
    rail_z = mez_deck_z + 0.64
    for ri, (y0, y1) in enumerate(((-hd + 0.06, -1.15), (+1.15, hd - 0.06))):
        rcy = (y0 + y1) * 0.5
        rlen = y1 - y0
        add_arch(make_box(f"Arch_MezzRailTop_{ri}", (0.055, rlen, 0.045), (mez_x0 + 0.06, rcy, rail_z), mat_trim, 0.006, 1.0, col_arch), "wood", (0.06, rlen, 0.06), (mez_x0 + 0.06, rcy, rail_z))
        add_arch(make_box(f"Arch_MezzRailMid_{ri}", (0.022, rlen, 0.022), (mez_x0 + 0.06, rcy, mez_deck_z + 0.34), mat_brass, 0.004, 1.0, col_arch), "metal")
        # End brass stanchion posts
        for pi, py in enumerate((y0 + 0.06, y1 - 0.06)):
            p_size = (0.036, 0.036, 0.64)
            p_loc = (mez_x0 + 0.06, py, mez_deck_z + 0.32)
            add_arch(make_box(f"Arch_MezzPost_{ri}_{pi}", p_size, p_loc, mat_brass, 0.004, 1.0, col_arch), "metal", p_size, p_loc)

    # 7. ZONE B HERO — Open-Back Architect's Oak Display Shelf Archway at X = -0.30, Y = +0.55!
    # Crystal-clear central FPV fly-through portal: Y = -0.05..+1.15 (1.20m wide!), Z = 0.86..1.72 (0.86m tall!)
    arch_x = -0.30
    arch_cy = 0.55
    arch_t = 0.44  # depth along X
    # Lower credenza base (Z = 0.0 .. 0.84, full width 2.20m along Y = -0.55..+1.65)
    add_arch(make_box("Arch_ShelfBase", (arch_t, 2.20, 0.84), (arch_x, arch_cy, 0.42), mat_oak_beam, 0.008, 0.9, col_arch), "wood", (arch_t, 2.20, 0.84), (arch_x, arch_cy, 0.42))
    # Top cornice header (Z = 1.74 .. 1.92)
    add_arch(make_box("Arch_ShelfTop", (arch_t + 0.04, 2.26, 0.14), (arch_x, arch_cy, 1.81), mat_oak_beam, 0.008, 0.9, col_arch), "wood", (arch_t + 0.04, 2.26, 0.14), (arch_x, arch_cy, 1.81))
    # Left & Right tall book-tower piers flanking the 1.24m wide central fly-through arch!
    for si, sy_p in enumerate((arch_cy - 0.86, arch_cy + 0.86)):
        p_size = (arch_t, 0.48, 0.92)
        p_loc = (arch_x, sy_p, 1.30)
        # Outer & inner thin stiles + middle shelf inside side cubbies
        add_arch(make_box(f"Arch_ShelfPierOut_{si}", (arch_t, 0.045, 0.92), (arch_x, sy_p + (-0.22 if si == 0 else 0.22), 1.30), mat_oak_beam, 0.004, 0.9, col_arch), "wood")
        add_arch(make_box(f"Arch_ShelfPierIn_{si}", (arch_t, 0.045, 0.92), (arch_x, sy_p + (0.22 if si == 0 else -0.22), 1.30), mat_oak_beam, 0.004, 0.9, col_arch), "wood")
        add_arch(make_box(f"Arch_ShelfMidPlank_{si}", (arch_t - 0.02, 0.42, 0.036), (arch_x, sy_p, 1.28), mat_oak_beam, 0.004, 0.9, col_arch), "wood")
        # Solid collider ONLY on the side pier towers, leaving central Y=[-0.07..+1.17], Z=[0.84..1.74] 100% OPEN!
        add_collider_box(colliders, f"Arch_ShelfPierCol_{si}", "wood", p_loc, p_size)

    # 8. Sculpted Baseboards & Crown Molding wrapping the perimeter
    bb_h, bb_t = 0.14, 0.026
    cm_h, cm_t = 0.09, 0.07
    add_arch(make_box("Arch_BaseboardS", (LOFT_W, bb_t, bb_h), (0, -hd + bb_t * 0.5, bb_h * 0.5), mat_painted_trim, 0.004, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_BaseboardN", (LOFT_W, bb_t, bb_h), (0, hd - bb_t * 0.5, bb_h * 0.5), mat_painted_trim, 0.004, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_BaseboardW", (bb_t, LOFT_D, bb_h), (-hw + bb_t * 0.5, 0, bb_h * 0.5), mat_painted_trim, 0.004, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_BaseboardE", (bb_t, LOFT_D, bb_h), (hw - bb_t * 0.5, 0, bb_h * 0.5), mat_painted_trim, 0.004, 1.0, col_arch), "wood")

    add_arch(make_box("Arch_CrownN", (LOFT_W, cm_t, cm_h), (0, hd - cm_t * 0.5, LOFT_H - cm_h * 0.5), mat_painted_trim, 0.010, 1.0, col_arch), "plaster")
    add_arch(make_box("Arch_CrownS", (LOFT_W, cm_t, cm_h), (0, -hd + cm_t * 0.5, LOFT_H - cm_h * 0.5), mat_painted_trim, 0.010, 1.0, col_arch), "plaster")
    add_arch(make_box("Arch_CrownW", (cm_t, LOFT_D, cm_h), (-hw + cm_t * 0.5, 0, LOFT_H - cm_h * 0.5), mat_painted_trim, 0.010, 1.0, col_arch), "plaster")
    add_arch(make_box("Arch_CrownE", (cm_t, LOFT_D, cm_h), (hw - cm_t * 0.5, 0, LOFT_H - cm_h * 0.5), mat_painted_trim, 0.010, 1.0, col_arch), "plaster")

    # 9. Brass Curtain Rods & Flowing Warm Linen Curtains flanking the outer windows
    add_arch(make_box("Arch_CurtainRod", (9.40, 0.026, 0.026), (0, -hd + 0.12, 3.30), mat_brass, 0.006, 1.0, col_arch), "metal")
    add_arch(build_curtain("Arch_CurtainL", -4.56, -hd + 0.12, 0.02, 3.28, 0.78, mat_curtain, col_arch), "fabric")
    add_arch(build_curtain("Arch_CurtainR", +4.56, -hd + 0.12, 0.02, 3.28, 0.78, mat_curtain, col_arch), "fabric")

    # 10. Paneled European Loft Entrance Door on North-West Wall (X = -4.25, Y = +3.40)
    dx = -4.25
    dw, dh = 0.92, 2.26
    add_arch(make_box("Arch_DoorSlab", (dw, 0.048, dh), (dx, hd - 0.024, dh * 0.5), mat_trim, 0.005, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_DoorFrameL", (0.07, 0.08, dh + 0.07), (dx - dw * 0.5 - 0.03, hd - 0.03, (dh + 0.07) * 0.5), mat_painted_trim, 0.006, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_DoorFrameR", (0.07, 0.08, dh + 0.07), (dx + dw * 0.5 + 0.03, hd - 0.03, (dh + 0.07) * 0.5), mat_painted_trim, 0.006, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_DoorFrameT", (dw + 0.18, 0.08, 0.075), (dx, hd - 0.03, dh + 0.038), mat_painted_trim, 0.006, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_DoorPanelU", (0.60, 0.02, 0.84), (dx, hd - 0.052, 1.62), mat_trim, 0.008, 1.0, col_arch), "wood")
    add_arch(make_box("Arch_DoorPanelL", (0.60, 0.02, 0.76), (dx, hd - 0.052, 0.65), mat_trim, 0.008, 1.0, col_arch), "wood")

    # 11. Large Vintage Woven Persian Area Rug in Living Salon + Sleek Launch Pad
    add_arch(make_box("Arch_AreaRug", (3.60, 2.75, 0.014), (-2.55, 0.72, 0.007), mat_rug, 0.005, 1.0, col_arch), "fabric")
    # Tiny-Whoop Launch Pad Mat at (-3.55, -2.25)
    add_arch(make_box("Arch_LaunchPad", (0.48, 0.48, 0.012), (-3.55, -2.25, 0.006), mat_pad, 0.004, 1.0, col_arch), "plastic")

    manifest["windowFrames"] = win_frame_infos
    manifest["windowCenter"] = b2t_vec((0.0, -hd, 1.82))
    return arch_objs, surface_kinds


# Template cache so duplicate props share 100% of materials & images (HUGE GLB size win!)
_TEMPLATE_CACHE = {}


def get_polyhaven_template(asset_id, keep_subnames=None, decimate_ratio=1.0, ground_mode='bottom'):
    key = (asset_id, tuple(keep_subnames) if keep_subnames else None, round(decimate_ratio, 3), ground_mode)
    if key in _TEMPLATE_CACHE:
        return _TEMPLATE_CACHE[key]

    model_dir = RAW / "models" / asset_id
    gltfs = list(model_dir.glob("*.gltf"))
    if not gltfs:
        raise FileNotFoundError(f"No glTF found for {asset_id} in {model_dir}")

    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(gltfs[0]))
    added = [o for o in bpy.context.scene.objects if o not in before]

    meshes = [o for o in added if o.type == 'MESH']
    if keep_subnames is not None:
        kept = []
        for o in meshes:
            if any(k in o.name for k in keep_subnames):
                kept.append(o)
            else:
                bpy.data.objects.remove(o, do_unlink=True)
        meshes = kept

    for o in meshes:
        wm = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = wm

    for o in list(added):
        if o in bpy.data.objects.values() and o.type != 'MESH':
            bpy.data.objects.remove(o, do_unlink=True)

    if not meshes:
        raise RuntimeError(f"No meshes kept for {asset_id}")

    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    if decimate_ratio < 0.99:
        mod = obj.modifiers.new(name="Decimate", type='DECIMATE')
        mod.ratio = decimate_ratio
        bpy.ops.object.modifier_apply(modifier=mod.name)

    verts = [v.co for v in obj.data.vertices]
    min_x = min(v.x for v in verts); max_x = max(v.x for v in verts)
    min_y = min(v.y for v in verts); max_y = max(v.y for v in verts)
    min_z = min(v.z for v in verts); max_z = max(v.z for v in verts)

    cx = (min_x + max_x) * 0.5
    cy = (min_y + max_y) * 0.5
    if ground_mode == 'bottom':
        cz = min_z
    elif ground_mode == 'top':
        cz = max_z
    else:
        cz = (min_z + max_z) * 0.5

    shift = Vector((-cx, -cy, -cz))
    for v in obj.data.vertices:
        v.co = v.co + shift
    obj.data.update()

    # Unlink template object from scene; we clone its mesh for instances
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    obj.name = f"Tpl_{asset_id}"
    _TEMPLATE_CACHE[key] = obj
    return obj


def place_polyhaven_model(
    asset_id,
    instance_name,
    location,
    rot_z_deg=0.0,
    scale=1.0,
    keep_subnames=None,
    decimate_ratio=1.0,
    ground_mode='bottom',
    col=None,
):
    tpl = get_polyhaven_template(asset_id, keep_subnames, decimate_ratio, ground_mode)
    obj = tpl.copy()
    obj.data = tpl.data.copy()
    obj.name = instance_name
    (col or bpy.context.scene.collection).objects.link(obj)

    obj.rotation_mode = 'XYZ'
    obj.location = Vector(location)
    obj.rotation_euler = Euler((0.0, 0.0, math.radians(rot_z_deg)), 'XYZ')
    obj.scale = Vector((scale, scale, scale))
    bpy.context.view_layer.update()

    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    wverts = [v.co for v in obj.data.vertices]
    bounds = {
        "min": Vector((min(v.x for v in wverts), min(v.y for v in wverts), min(v.z for v in wverts))),
        "max": Vector((max(v.x for v in wverts), max(v.y for v in wverts), max(v.z for v in wverts))),
    }
    return obj, bounds


def add_bounds_collider(colliders, cid, kind, b, shrink=0.02):
    mn, mx = b["min"], b["max"]
    c = (mn + mx) * 0.5
    s = Vector((max(0.04, mx.x - mn.x - shrink * 2), max(0.04, mx.y - mn.y - shrink * 2), max(0.04, mx.z - mn.z - shrink * 2)))
    add_collider_box(colliders, cid, kind, c, s, 0.0)


def populate_loft(col_furn, col_props, surface_kinds, manifest, colliders):
    furn_objs = []
    prop_objs = []

    def add_furn(asset_id, name, loc, rot_z=0.0, scale=1.0, keep=None, dec=1.0, gmode='bottom', kind='wood'):
        obj, b = place_polyhaven_model(asset_id, name, loc, rot_z, scale, keep, dec, gmode, col_furn)
        furn_objs.append(obj)
        surface_kinds[obj.name] = kind
        return obj, b

    def add_prop(asset_id, name, loc, rot_z=0.0, scale=1.0, keep=None, dec=1.0, gmode='bottom', kind='ceramic'):
        obj, b = place_polyhaven_model(asset_id, name, loc, rot_z, scale, keep, dec, gmode, col_props)
        prop_objs.append(obj)
        surface_kinds[obj.name] = kind
        return obj, b

    # =========================================================================
    # ZONE A — SUNLIT LIVING SALON (West: X = -5.0 .. -0.8)
    # =========================================================================
    # Plush leather sofa facing south windows
    _, sofa_b = add_furn("sofa_02", "Furn_Sofa", (-2.55, 2.45, 0.0), rot_z=0.0, scale=1.18, dec=0.38, kind="fabric")
    add_bounds_collider(colliders, "Col_Sofa", "fabric", sofa_b, shrink=0.03)
    add_prop("throw_pillows_01", "Prop_PillowL", (-3.15, 2.38, 0.42), rot_z=18.0, scale=0.82, keep=["pillow01"], dec=0.40, kind="fabric")
    add_prop("throw_pillows_01", "Prop_PillowR", (-1.92, 2.40, 0.42), rot_z=-24.0, scale=0.82, keep=["pillow02"], dec=0.40, kind="fabric")

    # Round Marble Coffee Table (FLY-UNDER GAP Z = 0.14..0.50m!)
    _, ct_b = add_furn("coffee_table_round_01", "Furn_CoffeeTable", (-2.55, 0.55, 0.014), rot_z=15.0, scale=1.18, dec=0.45, kind="wood")
    ct_top_z = ct_b["max"].z
    # Decomposed colliders: lower shelf disc + upper marble slab + 4 perimeter leg posts (middle 0.14..0.48m 100% OPEN!)
    ct_cx, ct_cy = -2.55, 0.55
    add_collider_box(colliders, "Col_CoffeeLow", "wood", (ct_cx, ct_cy, 0.09), (0.98, 0.98, 0.07))
    add_collider_box(colliders, "Col_CoffeeTop", "ceramic", (ct_cx, ct_cy, ct_top_z - 0.045), (1.42, 1.42, 0.09))
    for li, (lx, ly) in enumerate(((-0.56, -0.56), (0.56, -0.56), (-0.56, 0.56), (0.56, 0.56))):
        add_collider_box(colliders, f"Col_CoffeeLeg_{li}", "wood", (ct_cx + lx, ct_cy + ly, 0.30), (0.07, 0.07, 0.48))

    # Props on coffee table
    _, tv_b = add_prop("ceramic_vase_01", "Prop_CoffeeVase", (-2.80, 0.70, ct_top_z), rot_z=0.0, scale=0.82, dec=0.45, kind="ceramic")
    add_bounds_collider(colliders, "Col_CoffeeVase", "ceramic", tv_b, shrink=0.01)
    add_prop("brass_candleholders", "Prop_CoffeeCandle", (-2.28, 0.42, ct_top_z), rot_z=20.0, scale=0.68, keep=["brass_candleholder_01"], dec=0.30, kind="metal")
    add_prop("book_encyclopedia_set_01", "Prop_CoffeeBooks", (-2.42, 0.78, ct_top_z), rot_z=68.0, scale=0.68, dec=0.22, kind="fabric")

    # Mid-Century Lounge Chair angled warmly in salon
    _, lc_b = add_furn("mid_century_lounge_chair", "Furn_LoungeChair", (-4.28, 0.70, 0.0), rot_z=-52.0, scale=0.84, dec=0.35, kind="fabric")
    add_bounds_collider(colliders, "Col_LoungeChair", "fabric", lc_b, shrink=0.06)

    # Classic Console Sideboard along West wall + Gilded Mirror above!
    _, con_b = add_furn("ClassicConsole_01", "Furn_ConsoleW", (-4.60, -1.30, 0.0), rot_z=90.0, scale=0.96, dec=0.55, kind="wood")
    add_bounds_collider(colliders, "Col_ConsoleW", "wood", con_b, shrink=0.02)
    add_prop("ceramic_vase_01", "Prop_ConsoleVaseW", (-4.60, -1.68, con_b["max"].z), rot_z=40.0, scale=0.88, dec=0.45, kind="ceramic")
    add_prop("brass_candleholders", "Prop_ConsoleCandleW", (-4.60, -0.92, con_b["max"].z), rot_z=90.0, scale=0.78, keep=["brass_candleholder_02"], dec=0.30, kind="metal")

    mirror_obj, _ = add_prop("ornate_mirror_01", "Prop_OrnateMirrorW", (-4.96, -1.30, 1.88), rot_z=90.0, scale=1.22, dec=0.45, gmode='center', kind="glass")
    for mat in mirror_obj.data.materials:
        if mat and ("glass" in mat.name.lower() or "mirror" in mat.name.lower()):
            bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if bsdf:
                bsdf.inputs['Metallic'].default_value = 0.96
                bsdf.inputs['Roughness'].default_value = 0.02

    # Hero Overhead Crystal Chandelier (PRIME POWER-LOOP LANDMARK!)
    _, chan_b = add_furn("Chandelier_03", "Furn_Chandelier", (-2.35, -0.15, LOFT_H - 0.01), rot_z=0.0, scale=1.08, dec=0.18, gmode='top', kind="metal")
    print(f"  Chandelier Z range: {chan_b['min'].z:.3f} .. {chan_b['max'].z:.3f}")
    # Decomposed chandelier collider: thin vertical stem + main crystal ring (leaves ceiling clearance above arms for power loops!)
    add_collider_box(colliders, "Col_ChandelierStem", "metal", (-2.35, -0.15, 3.22), (0.14, 0.14, 0.72))
    add_collider_box(colliders, "Col_ChandelierRing", "metal", (-2.35, -0.15, 2.66), (0.82, 0.82, 0.36))

    # Gallery Paintings on North & West walls
    add_prop("fancy_picture_frame_01", "Prop_FrameNorthSalon", (-2.55, 3.375, 1.98), rot_z=0.0, scale=1.42, dec=0.50, gmode='center', kind="wood")
    add_prop("hanging_picture_frame_02", "Prop_FrameWest", (-4.975, 0.85, 2.02), rot_z=90.0, scale=1.25, dec=0.50, gmode='center', kind="wood")
    add_prop("fancy_picture_frame_01", "Prop_FrameNorthDining", (1.65, 3.375, 2.05), rot_z=0.0, scale=1.32, dec=0.50, gmode='center', kind="wood")

    # =========================================================================
    # ZONE B — DISPLAY SHELF ARCH, GRAND DINING TABLE & ARCHITECT'S STUDY
    # =========================================================================
    # Stock the Open Oak Display Shelf Archway side cubbies & top cornice (central bay stays 100% open!)
    add_prop("marble_bust_01", "Prop_ArchBust", (-0.30, 0.55, 1.88), rot_z=-90.0, scale=0.86, dec=0.40, kind="ceramic")
    add_prop("book_encyclopedia_set_01", "Prop_ArchBooksL", (-0.30, -0.31, 0.84), rot_z=90.0, scale=0.62, dec=0.22, kind="fabric")
    add_prop("book_encyclopedia_set_01", "Prop_ArchBooksR", (-0.30, 1.41, 1.30), rot_z=90.0, scale=0.62, dec=0.22, kind="fabric")
    add_prop("ceramic_vase_01", "Prop_ArchVaseL", (-0.30, -0.31, 1.30), rot_z=20.0, scale=0.72, dec=0.45, kind="ceramic")
    add_prop("Camera_01", "Prop_ArchCameraR", (-0.30, 1.41, 0.84), rot_z=-75.0, scale=0.92, dec=0.35, kind="metal")

    # Grand Sunlit European Dining Table (SCALE 1.42 -> 2.55m x 0.94m x 0.78m — HUGE 0.65m TALL FLY-UNDER TUNNEL!)
    dt_cx, dt_cy = 1.55, -1.15
    _, dt_b = add_furn("WoodenTable_01", "Furn_DiningTable", (dt_cx, dt_cy, 0.0), rot_z=0.0, scale=1.42, dec=0.65, kind="wood")
    dt_top_z = dt_b["max"].z
    print(f"  Grand Dining Table bounds: X=[{dt_b['min'].x:.2f}..{dt_b['max'].x:.2f}] Y=[{dt_b['min'].y:.2f}..{dt_b['max'].y:.2f}] topZ={dt_top_z:.3f}")
    # Decomposed dining table colliders: tabletop slab + 4 slim corner legs -> 2.25m x 0.72m x 0.65m OPEN TUNNEL!
    add_collider_box(colliders, "Col_DiningTop", "wood", (dt_cx, dt_cy, dt_top_z - 0.06), (dt_b["max"].x - dt_b["min"].x, dt_b["max"].y - dt_b["min"].y, 0.12))
    leg_dx = (dt_b["max"].x - dt_b["min"].x) * 0.5 - 0.08
    leg_dy = (dt_b["max"].y - dt_b["min"].y) * 0.5 - 0.08
    for li, (sx, sy) in enumerate(((-1, -1), (1, -1), (-1, 1), (1, 1))):
        add_collider_box(colliders, f"Col_DiningLeg_{li}", "wood", (dt_cx + sx * leg_dx, dt_cy + sy * leg_dy, (dt_top_z - 0.12) * 0.5), (0.09, 0.09, dt_top_z - 0.12))

    # 4 High-Back Dining Chairs pulled slightly out to create thrilling leg/back slalom corridors!
    chair_specs = [
        ("Furn_DiningChair_0", (dt_cx - 0.65, dt_cy + 0.82, 0.0), 174.0),
        ("Furn_DiningChair_1", (dt_cx + 0.65, dt_cy + 0.82, 0.0), -172.0),
        ("Furn_DiningChair_2", (dt_cx - 0.65, dt_cy - 0.82, 0.0), 8.0),
        ("Furn_DiningChair_3", (dt_cx + 0.65, dt_cy - 0.82, 0.0), -10.0),
    ]
    for cname, cloc, crot in chair_specs:
        _, cb = add_furn("dining_chair_02", cname, cloc, rot_z=crot, scale=1.04, dec=0.30, kind="wood")
        # Chair seat + back colliders (accurate tight footprint)
        add_collider_box(colliders, f"Col_{cname}_Seat", "wood", (cloc[0], cloc[1], 0.45), (0.44, 0.46, 0.10), crot)
        back_off_y = 0.21 if abs(crot) > 90 else -0.21
        add_collider_box(colliders, f"Col_{cname}_Back", "wood", (cloc[0], cloc[1] + back_off_y, 0.72), (0.44, 0.08, 0.56), crot)

    # Sunlit Dining Table Storytelling Props (porcelain tea set, croissant, apple, ceramic vase!)
    add_prop("tea_set_01", "Prop_DiningTeapot", (dt_cx - 0.25, dt_cy + 0.04, dt_top_z), rot_z=28.0, scale=1.08, keep=["teapot_01"], dec=0.45, kind="ceramic")
    add_prop("tea_set_01", "Prop_DiningSaucer", (dt_cx - 0.54, dt_cy - 0.10, dt_top_z), rot_z=0.0, scale=1.08, keep=["saucer_circular_04"], dec=0.45, kind="ceramic")
    add_prop("tea_set_01", "Prop_DiningCup", (dt_cx - 0.54, dt_cy - 0.10, dt_top_z + 0.012), rot_z=40.0, scale=1.08, keep=["cup_small_01"], dec=0.45, kind="ceramic")
    add_prop("tea_set_01", "Prop_DiningPlate", (dt_cx + 0.48, dt_cy - 0.08, dt_top_z), rot_z=0.0, scale=1.05, keep=["plate_large_circular_03"], dec=0.45, kind="ceramic")
    add_prop("croissant", "Prop_DiningCroissant", (dt_cx + 0.48, dt_cy - 0.08, dt_top_z + 0.015), rot_z=22.0, scale=1.0, dec=0.18, kind="fabric")
    add_prop("food_apple_01", "Prop_DiningApple", (dt_cx + 0.18, dt_cy + 0.16, dt_top_z), rot_z=15.0, scale=1.08, dec=0.25, kind="ceramic")
    _, dv_b = add_prop("ceramic_vase_01", "Prop_DiningVase", (dt_cx + 0.04, dt_cy - 0.02, dt_top_z), rot_z=12.0, scale=0.92, dec=0.45, kind="ceramic")
    add_bounds_collider(colliders, "Col_DiningVase", "ceramic", dv_b, shrink=0.01)

    # Architect's Sunlit Study Writing Desk along North Wall (X = +1.55, Y = +2.85)
    desk_cx, desk_cy = 1.55, 2.85
    _, desk_b = add_furn("wooden_table_02", "Furn_StudyDesk", (desk_cx, desk_cy, 0.0), rot_z=180.0, scale=1.08, dec=0.65, kind="wood")
    desk_top_z = desk_b["max"].z
    # Decomposed desk collider (open under-desk gap!)
    add_collider_box(colliders, "Col_DeskTop", "wood", (desk_cx, desk_cy, desk_top_z - 0.06), (1.22, 0.76, 0.12))
    add_collider_box(colliders, "Col_DeskLegL", "wood", (desk_cx - 0.56, desk_cy, (desk_top_z - 0.12) * 0.5), (0.08, 0.70, desk_top_z - 0.12))
    add_collider_box(colliders, "Col_DeskLegR", "wood", (desk_cx + 0.56, desk_cy, (desk_top_z - 0.12) * 0.5), (0.08, 0.70, desk_top_z - 0.12))

    # Glowing Articulated Desk Lamp + Camera + Alarm Clock + Books on Study Desk
    lamp_obj, lamp_b = add_prop("desk_lamp_arm_01", "Prop_DeskLamp", (desk_cx + 0.44, desk_cy + 0.18, desk_top_z - 0.02), rot_z=152.0, scale=0.86, dec=0.35, kind="metal")
    shade_verts = [v.co for v in lamp_obj.data.vertices if v.co.z > lamp_b["max"].z - 0.14]
    if shade_verts:
        sx = sum(v.x for v in shade_verts) / len(shade_verts)
        sy = sum(v.y for v in shade_verts) / len(shade_verts)
        sz = sum(v.z for v in shade_verts) / len(shade_verts)
        bulb_pos = Vector((sx, sy, sz - 0.028))
    else:
        bulb_pos = Vector((desk_cx + 0.34, desk_cy + 0.06, desk_top_z + 0.64))

    add_prop("Camera_01", "Prop_DeskCamera", (desk_cx - 0.18, desk_cy - 0.12, desk_top_z), rot_z=-28.0, scale=1.0, dec=0.35, kind="metal")
    clk_obj, clk_b = add_prop("alarm_clock_01", "Prop_DeskClock", (desk_cx + 0.14, desk_cy + 0.14, desk_top_z), rot_z=-20.0, scale=1.05, dec=0.35, kind="metal")
    add_prop("book_encyclopedia_set_01", "Prop_DeskBooks", (desk_cx - 0.44, desk_cy + 0.16, desk_top_z), rot_z=186.0, scale=0.86, dec=0.22, kind="fabric")
    _, dchair_b = add_furn("dining_chair_02", "Furn_StudyChair", (desk_cx - 0.08, desk_cy - 0.72, 0.0), rot_z=155.0, scale=1.02, dec=0.45, kind="wood")
    add_bounds_collider(colliders, "Col_StudyChair", "wood", dchair_b, shrink=0.05)

    # Display Bookshelf against North wall left of study desk
    _, sh_b = add_furn("wooden_display_shelves_01", "Furn_NorthBookshelf", (0.05, 3.12, 0.0), rot_z=90.0, scale=1.12, dec=0.55, kind="wood")
    add_bounds_collider(colliders, "Col_NorthBookshelf", "wood", sh_b, shrink=0.02)
    add_prop("book_encyclopedia_set_01", "Prop_NorthShelfBooks", (0.28, 3.10, 0.90), rot_z=0.0, scale=0.56, dec=0.22, kind="fabric")
    add_prop("ceramic_vase_01", "Prop_NorthShelfVase", (-0.25, 3.10, 1.34), rot_z=0.0, scale=0.68, dec=0.45, kind="ceramic")

    # Vintage leather suitcase near North-Center
    _, suit_b = add_furn("vintage_suitcase", "Furn_SuitcaseFloor", (-1.10, 2.75, 0.0), rot_z=34.0, scale=0.95, keep=["vintage_suitcase_01"], dec=0.22, kind="fabric")
    add_bounds_collider(colliders, "Col_SuitcaseFloor", "fabric", suit_b, shrink=0.02)

    # =========================================================================
    # ZONE C — UNDER MEZZANINE ARCH & UPPER MEZZANINE DECK (East: X = +3.35..+5.0)
    # =========================================================================
    # Under-mezzanine East wall reading sideboard + gilded painting
    _, con_e = add_furn("ClassicConsole_01", "Furn_ConsoleE", (4.62, 0.20, 0.0), rot_z=-90.0, scale=0.94, dec=0.55, kind="wood")
    add_bounds_collider(colliders, "Col_ConsoleE", "wood", con_e, shrink=0.02)
    add_prop("brass_candleholders", "Prop_ConsoleCandleE", (4.62, -0.18, con_e["max"].z), rot_z=-90.0, scale=0.78, keep=["brass_candleholder_01"], dec=0.30, kind="metal")
    add_prop("fancy_picture_frame_01", "Prop_FrameEastLower", (4.975, 0.20, 1.40), rot_z=-90.0, scale=0.96, dec=0.50, gmode='center', kind="wood")

    # Upper Mezzanine Gallery Deck Furnishings (Z = 1.94m!)
    mez_z = 1.94
    _, mlc_b = add_furn("mid_century_lounge_chair", "Furn_MezzChair", (4.25, 2.25, mez_z), rot_z=-138.0, scale=0.80, dec=0.35, kind="fabric")
    add_bounds_collider(colliders, "Col_MezzChair", "fabric", mlc_b, shrink=0.06)
    _, ms_b = add_furn("vintage_suitcase", "Furn_MezzSuitcase", (4.48, 0.95, mez_z), rot_z=102.0, scale=0.86, keep=["vintage_suitcase_01"], dec=0.22, kind="fabric")
    add_bounds_collider(colliders, "Col_MezzSuitcase", "fabric", ms_b, shrink=0.02)
    add_prop("hanging_picture_frame_02", "Prop_FrameEastUpper", (4.975, -0.45, 2.75), rot_z=-90.0, scale=1.20, dec=0.50, gmode='center', kind="wood")

    # =========================================================================
    # LUSH SUNLIT POTTED PLANTS CATCHING GOLDEN RIM-LIGHT
    # =========================================================================
    _, p1_b = add_prop("potted_plant_01", "Prop_PlantNW", (-4.42, 2.78, 0.0), rot_z=25.0, scale=1.08, dec=0.08, kind="plant")
    add_bounds_collider(colliders, "Col_PlantNW", "plant", p1_b, shrink=0.08)
    _, p2_b = add_prop("potted_plant_02", "Prop_PlantSW", (-4.45, -2.75, 0.0), rot_z=-40.0, scale=1.0, dec=0.16, kind="plant")
    add_bounds_collider(colliders, "Col_PlantSW", "plant", p2_b, shrink=0.06)
    _, p3_b = add_prop("potted_plant_01", "Prop_PlantSE", (4.42, -2.75, 0.0), rot_z=145.0, scale=1.05, dec=0.08, kind="plant")
    add_bounds_collider(colliders, "Col_PlantSE", "plant", p3_b, shrink=0.08)
    _, p4_b = add_prop("potted_plant_02", "Prop_PlantMezz", (4.40, -2.65, mez_z), rot_z=55.0, scale=0.88, dec=0.16, kind="plant")
    add_bounds_collider(colliders, "Col_PlantMezz", "plant", p4_b, shrink=0.06)
    # Sunlit windowsill succulents
    add_prop("potted_plant_04", "Prop_SillPlant0", (-3.10, -3.32, 0.53), rot_z=30.0, scale=1.1, dec=0.16, kind="plant")
    add_prop("potted_plant_04", "Prop_SillPlant1", (0.00, -3.32, 0.53), rot_z=115.0, scale=1.05, dec=0.16, kind="plant")

    manifest["deskLamp"] = {
        "position": b2t_vec(bulb_pos),
        "color": [1.0, 0.72, 0.38],
        "intensity": 2.4,
    }
    manifest["chandelierLight"] = {
        "position": b2t_vec((-2.35, -0.15, 2.55)),
        "color": [1.0, 0.80, 0.50],
        "intensity": 1.6,
    }

    return furn_objs, prop_objs, bulb_pos


def build_course_and_validate(manifest, colliders):
    """Define 12 flowing LED Tiny-Whoop race gates, start pad, freestyle micro-gaps & camera presets."""
    # Start pad at South-West Salon facing Gate 1 (+X/+Y)
    manifest["startPad"] = {
        "position": b2t_vec((-3.55, -2.25, 0.12)),
        "yawRad": round(math.atan2(1.0, 0.85), 4),  # Three.js yaw: 0 faces -Z (+Y in Blender), -PI/2 faces +X
    }
    # Compute exact Three.js yaw from Blender start (-3.55, -2.25) toward Gate 1 (-2.55, -1.35)
    start_t = Vector(b2t_vec((-3.55, -2.25, 0.12)))
    g1_t = Vector(b2t_vec((-2.55, -1.35, 1.05)))
    d0 = g1_t - start_t
    # In Three.js camera looks down -Z, yaw rotates around +Y: forward = (-sin(yaw), 0, -cos(yaw))
    start_yaw = math.atan2(-d0.x, -d0.z)
    manifest["startPad"]["yawRad"] = round(start_yaw, 4)

    # 12 Hand-Engineered Flowing FPV Gates (Blender Z-up pos, forward normal, shape, size)
    raw_gates_bl = [
        ("G01", "Salon Launch",         (-2.55, -1.35, 1.08), ( 0.15,  0.98, 0.0), "ring", 0.52, 0.52),
        ("G02", "Lounge Curve",         (-2.45,  1.45, 1.25), ( 0.75,  0.66, 0.0), "ring", 0.52, 0.52),
        ("G03", "Shelf Arch Thread",    (-0.30,  0.55, 1.28), ( 1.00,  0.00, 0.0), "arch", 0.56, 0.40),
        ("G04", "Study Climb",          ( 1.55,  1.35, 1.92), ( 0.92, -0.38, 0.0), "ring", 0.52, 0.52),
        ("G05", "Mezzanine Leap",       ( 3.45,  0.15, 2.52), ( 0.78, -0.62, 0.0), "arch", 0.62, 0.48),
        ("G06", "Balcony Hairpin",      ( 4.18, -1.55, 2.68), (-0.75, -0.66, 0.0), "ring", 0.52, 0.52),
        ("G07", "Archway Dive",         ( 3.45, -0.35, 0.88), (-0.92, -0.38, 0.0), "arch", 0.68, 0.56),
        ("G08", "Dining Underpass",     ( 1.55, -1.15, 0.30), (-1.00,  0.00, 0.0), "arch", 0.50, 0.28),
        ("G09", "Sunbeam Sprint",       (-0.55, -2.05, 1.05), (-0.94,  0.34, 0.0), "ring", 0.54, 0.54),
        ("G10", "Chandelier Orbit",     (-2.25, -0.95, 2.55), (-0.85,  0.52, 0.0), "ring", 0.52, 0.52),
        ("G11", "Mirror Gallery Dive",  (-3.65,  0.95, 1.75), (-0.12, -0.99, 0.0), "ring", 0.52, 0.52),
        ("G12", "Finish Chute",         (-3.55, -1.45, 0.62), ( 0.42,  0.91, 0.0), "arch", 0.60, 0.50),
    ]

    gates = []
    for idx, (gid, label, pos_bl, norm_bl, shape, rx, ry) in enumerate(raw_gates_bl):
        nv = Vector(norm_bl).normalized()
        pos_t = b2t_vec(pos_bl)
        norm_t = b2t_vec(nv)
        # Validate gate CENTER is clear of every collider!
        for c in colliders:
            dx = pos_t[0] - c["center"][0]
            dy = pos_t[1] - c["center"][1]
            dz = pos_t[2] - c["center"][2]
            cy = math.cos(-c["rotY"]); sy = math.sin(-c["rotY"])
            lx = dx * cy - dz * sy
            lz = dx * sy + dz * cy
            hx, hy, hz = c["halfExtents"]
            if abs(lx) < hx + 0.08 and abs(dy) < hy + 0.08 and abs(lz) < hz + 0.08:
                print(f"  [WARN] Gate {gid} ({label}) center close to collider {c['id']}! d=({lx:.2f},{dy:.2f},{lz:.2f}) h=({hx:.2f},{hy:.2f},{hz:.2f})")
        gates.append({
            "index": idx,
            "id": gid,
            "label": label,
            "position": pos_t,
            "normal": norm_t,
            "shape": shape,
            "halfWidth": round(rx, 3),
            "halfHeight": round(ry, 3),
        })
    manifest["gates"] = gates

    # Registered Freestyle Micro-Gaps for automatic stunt detection!
    raw_gaps_bl = [
        ("gap_coffee",     "COFFEE TABLE SKIM",  (-2.55,  0.55, 0.31), (0.0, 1.0, 0.0), 0.52, 0.22, 350),
        ("gap_dining",     "DINING UNDERPASS",   ( 1.55, -1.15, 0.32), (1.0, 0.0, 0.0), 0.58, 0.30, 320),
        ("gap_shelf_arch", "SHELF ARCH THREAD",  (-0.30,  0.55, 1.28), (1.0, 0.0, 0.0), 0.58, 0.42, 400),
        ("gap_mezz_arch",  "MEZZANINE ARCHWAY",  ( 3.45,  0.00, 0.90), (1.0, 0.0, 0.0), 1.45, 0.85, 240),
        ("gap_desk",       "STUDY DESK DIVE",    ( 1.55,  2.85, 0.36), (0.0, 1.0, 0.0), 0.50, 0.34, 380),
        ("gap_chandelier", "CHANDELIER ORBIT",   (-2.25, -0.95, 2.55), (1.0, 0.0, 0.0), 0.60, 0.48, 420),
        ("gap_chairs_n",   "CHAIR SLALOM",       ( 1.55, -0.32, 0.42), (0.0, 1.0, 0.0), 0.46, 0.42, 300),
    ]
    manifest["freestyleGaps"] = [
        {
            "id": gid,
            "label": label,
            "position": b2t_vec(pos),
            "normal": b2t_vec(Vector(norm).normalized()),
            "halfWidth": hw,
            "halfHeight": hh,
            "points": pts,
        }
        for gid, label, pos, norm, hw, hh, pts in raw_gaps_bl
    ]

    # QA & Title Showcase Camera Presets (Three.js Y-up)
    manifest["cameraPresets"] = [
        {
            "name": "title_hero",
            "pos": b2t_vec((-4.15, -2.55, 1.85)),
            "target": b2t_vec((0.95, 0.15, 1.15)),
            "fov": 78,
        },
        {
            "name": "gate_approach",
            "pos": b2t_vec((-2.55, -2.40, 1.12)),
            "target": b2t_vec((-2.45, 1.20, 1.18)),
            "fov": 108,
        },
        {
            "name": "low_dining_gap",
            "pos": b2t_vec((3.10, -1.15, 0.34)),
            "target": b2t_vec((-0.60, -1.15, 0.36)),
            "fov": 106,
        },
        {
            "name": "chandelier_mezz_high",
            "pos": b2t_vec((4.15, 1.95, 2.85)),
            "target": b2t_vec((-2.15, -0.15, 1.45)),
            "fov": 88,
        },
        {
            "name": "shelf_arch_dvr",
            "pos": b2t_vec((-1.85, 0.55, 1.28)),
            "target": b2t_vec((2.20, 0.55, 1.28)),
            "fov": 108,
        },
    ]


def setup_lighting(bulb_pos, manifest):
    scene = bpy.context.scene

    world = bpy.data.worlds.new("LoftSunlitWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new('ShaderNodeOutputWorld')
    bg = nt.nodes.new('ShaderNodeBackground')
    bg.inputs['Strength'].default_value = 1.50
    nt.links.new(bg.outputs['Background'], out.inputs['Surface'])

    hdr_path = RAW / "hdr" / "spruit_sunrise_2k.hdr"
    if hdr_path.exists():
        tc = nt.nodes.new('ShaderNodeTexCoord')
        mp = nt.nodes.new('ShaderNodeMapping')
        mp.inputs['Rotation'].default_value = (0.0, 0.0, math.radians(-115.0))
        env = nt.nodes.new('ShaderNodeTexEnvironment')
        env.image = bpy.data.images.load(str(hdr_path), check_existing=True)
        nt.links.new(tc.outputs['Generated'], mp.inputs['Vector'])
        nt.links.new(mp.outputs['Vector'], env.inputs['Vector'])
        nt.links.new(env.outputs['Color'], bg.inputs['Color'])

    # 1. Hero Golden Afternoon SUN pouring through all 3 tall French windows
    sun_to = compute_sun_to_vec()
    sun_data = bpy.data.lights.new("Sun_Golden", type='SUN')
    sun_data.energy = SUN_STRENGTH
    sun_data.color = SUN_COLOR
    sun_data.angle = math.radians(1.1)
    sun_obj = bpy.data.objects.new("Sun_Golden", sun_data)
    scene.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = sun_to.to_track_quat('Z', 'Y').to_euler()

    # 2. Three luminous cool-blue Sky Portal Area Lights just outside the 3 South windows
    win_lights = []
    for wi, wx in enumerate((-3.10, 0.00, 3.10)):
        ld = bpy.data.lights.new(f"WindowSky_{wi}", type='AREA')
        ld.shape = 'RECTANGLE'
        ld.size = 2.20
        ld.size_y = 2.55
        ld.energy = 260.0
        ld.color = (0.80, 0.90, 1.0)
        lo = bpy.data.objects.new(f"WindowSky_{wi}", ld)
        scene.collection.objects.link(lo)
        lo.location = Vector((wx, -LOFT_D * 0.5 - 0.36, 1.82))
        lo.rotation_euler = Euler((math.radians(82.0), 0.0, 0.0), 'XYZ')
        win_lights.append(lo)

    # 3. Warm 2700K Tungsten Study Desk Lamp + tiny emissive bulb
    lamp_d = bpy.data.lights.new("DeskLamp_Warm", type='POINT')
    lamp_d.energy = 58.0
    lamp_d.color = (1.0, 0.70, 0.36)
    lamp_d.shadow_soft_size = 0.04
    lamp_o = bpy.data.objects.new("DeskLamp_Warm", lamp_d)
    scene.collection.objects.link(lamp_o)
    lamp_o.location = bulb_pos

    bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=6, radius=0.022, location=bulb_pos)
    bulb = bpy.context.active_object
    bulb.name = "Prop_DeskLampBulb"
    bmat = bpy.data.materials.new("DeskLampBulb_Emissive")
    bmat.use_nodes = True
    bsdf = bmat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (1.0, 0.90, 0.72, 1.0)
    bsdf.inputs['Emission Color'].default_value = (1.0, 0.76, 0.42, 1.0)
    bsdf.inputs['Emission Strength'].default_value = 18.0
    bulb.data.materials.append(bmat)

    # 4. Warm Crystal Chandelier Glow + Subtle Under-Mezzanine Reading Sconce Fill
    chan_d = bpy.data.lights.new("Chandelier_Warm", type='POINT')
    chan_d.energy = 85.0
    chan_d.color = (1.0, 0.80, 0.50)
    chan_d.shadow_soft_size = 0.28
    chan_o = bpy.data.objects.new("Chandelier_Warm", chan_d)
    scene.collection.objects.link(chan_o)
    chan_o.location = Vector((-2.35, -0.15, 2.58))

    sconce_d = bpy.data.lights.new("MezzNook_Warm", type='POINT')
    sconce_d.energy = 48.0
    sconce_d.color = (1.0, 0.78, 0.48)
    sconce_d.shadow_soft_size = 0.22
    sconce_o = bpy.data.objects.new("MezzNook_Warm", sconce_d)
    scene.collection.objects.link(sconce_o)
    sconce_o.location = Vector((4.35, 0.65, 1.45))

    manifest["sun"] = {
        "direction": b2t_vec(sun_to),
        "color": list(SUN_COLOR),
        "intensity": 4.4,
    }
    return sun_obj, win_lights, lamp_o, bg


def render_indoor_probe(out_hdr_path):
    """Render 360-degree equirectangular Cycles HDR probe from center of loft for Three.js PMREM."""
    scene = bpy.context.scene
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 512
    scene.render.image_settings.file_format = 'HDR'
    scene.cycles.samples = 64

    cam_d = bpy.data.cameras.new("ProbeCam")
    cam_d.type = 'PANO'
    cam_d.panorama_type = 'EQUIRECTANGULAR'
    cam_o = bpy.data.objects.new("ProbeCam", cam_d)
    scene.collection.objects.link(cam_o)
    cam_o.location = Vector((0.15, -0.35, 1.55))
    cam_o.rotation_euler = Euler((math.radians(90.0), 0.0, 0.0), 'XYZ')
    scene.camera = cam_o

    out_hdr_path.parent.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(out_hdr_path)
    bpy.ops.render.render(write_still=True)
    print(f"  Rendered 360 indoor HDR probe: {out_hdr_path} ({out_hdr_path.stat().st_size // 1024} KB)")

    bpy.data.objects.remove(cam_o, do_unlink=True)


def render_preview(manifest):
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    scene.render.resolution_x = 960
    scene.render.resolution_y = 540
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.cycles.samples = 48

    cam_d = bpy.data.cameras.new("PreviewCam")
    cam_o = bpy.data.objects.new("PreviewCam", cam_d)
    scene.collection.objects.link(cam_o)
    scene.camera = cam_o
    cam_d.clip_start = 0.02
    cam_d.clip_end = 50.0

    for preset in manifest["cameraPresets"][:2]:
        px, py, pz = preset["pos"]
        tx, ty, tz = preset["target"]
        b_pos = Vector((px, -pz, py))
        b_tgt = Vector((tx, -tz, ty))
        cam_o.location = b_pos
        direction = (b_tgt - b_pos).normalized()
        cam_o.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
        cam_d.lens_unit = 'FOV'
        cam_d.angle = math.radians(preset.get("fov", 75))
        out_p = PREVIEW_DIR / f"{preset['name']}.png"
        scene.render.filepath = str(out_p)
        bpy.ops.render.render(write_still=True)
        print(f"  Rendered Cycles preview: {out_p}")

    bpy.data.objects.remove(cam_o, do_unlink=True)


def ensure_lightmap_uvs(objs, uv_name="UVMap_LM", margin=0.004):
    for o in objs:
        if len(o.data.uv_layers) == 0:
            o.data.uv_layers.new(name="UVMap")
        if uv_name in o.data.uv_layers:
            lm_uv = o.data.uv_layers[uv_name]
        else:
            lm_uv = o.data.uv_layers.new(name=uv_name)
        o.data.uv_layers.active = lm_uv

    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(66.0),
        margin_method='SCALED',
        island_margin=0.002,
        area_weight=1.0,
        correct_aspect=True,
        scale_to_bounds=False,
    )
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(
        udim_source='CLOSEST_UDIM',
        rotate=True,
        rotate_method='ANY',
        scale=True,
        merge_overlap=False,
        margin_method='SCALED',
        margin=margin,
    )
    bpy.ops.object.mode_set(mode='OBJECT')

    for o in objs:
        o.data.uv_layers[0].active_render = True
        o.data.uv_layers.active = o.data.uv_layers[uv_name]


def bake_atlas_pass(objs, img_name, size, bake_direct, bake_indirect, samples, uv_name="UVMap_LM"):
    scene = bpy.context.scene
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.render.bake.use_pass_direct = bake_direct
    scene.render.bake.use_pass_indirect = bake_indirect
    scene.render.bake.use_pass_color = False
    scene.render.bake.margin = 12
    scene.render.bake.margin_type = 'EXTEND'
    scene.render.bake.use_clear = True

    dups = []
    orig_hide = []
    for o in objs:
        orig_hide.append((o, o.hide_render))
        dup = o.copy()
        dup.data = o.data.copy()
        bpy.context.scene.collection.objects.link(dup)
        dups.append(dup)
        o.hide_render = True

    bpy.ops.object.select_all(action='DESELECT')
    for d in dups:
        d.select_set(True)
    bpy.context.view_layer.objects.active = dups[0]
    if len(dups) > 1:
        bpy.ops.object.join()
    bake_obj = bpy.context.view_layer.objects.active
    bake_obj.name = f"TmpBake_{img_name}"
    bake_obj.data.uv_layers[0].active_render = True
    bake_obj.data.uv_layers.active = bake_obj.data.uv_layers[uv_name]

    img = bpy.data.images.new(img_name, width=size, height=size, alpha=False, float_buffer=True)
    img.colorspace_settings.name = 'Linear Rec.709'

    temp_nodes = []
    seen_mats = set()
    for slot in bake_obj.material_slots:
        mat = slot.material
        if not mat or not mat.use_nodes or mat in seen_mats:
            continue
        seen_mats.add(mat)
        nt = mat.node_tree
        node = nt.nodes.new('ShaderNodeTexImage')
        node.image = img
        for n in nt.nodes:
            n.select = False
        node.select = True
        nt.nodes.active = node
        temp_nodes.append((nt, node))

    bpy.ops.object.select_all(action='DESELECT')
    bake_obj.select_set(True)
    bpy.context.view_layer.objects.active = bake_obj

    bpy.ops.object.bake(type='DIFFUSE')

    arr = np.empty(size * size * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    arr = arr.reshape((size, size, 4))[:, :, :3].copy()

    for nt, node in temp_nodes:
        nt.nodes.remove(node)
    bpy.data.images.remove(img)
    mesh_data = bake_obj.data
    bpy.data.objects.remove(bake_obj, do_unlink=True)
    bpy.data.meshes.remove(mesh_data, do_unlink=True)
    for o, h in orig_hide:
        o.hide_render = h

    return arr


def save_lightmap_webp(linear_rgb, out_webp_path):
    h, w, _ = linear_rgb.shape
    scaled = np.clip(linear_rgb / LIGHTMAP_SCALE, 0.0, 1.0)
    p50 = float(np.percentile(linear_rgb, 50))
    p95 = float(np.percentile(linear_rgb, 95))
    p99 = float(np.percentile(linear_rgb, 99))
    print(f"    [{out_webp_path.name}] linear irradiance p50={p50:.3f} p95={p95:.3f} p99={p99:.3f}")

    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = scaled

    tmp_img = bpy.data.images.new("TmpLMExport", width=w, height=h, alpha=False, float_buffer=False)
    tmp_img.colorspace_settings.name = 'sRGB'
    tmp_img.pixels.foreach_set(rgba.ravel())

    tmp_png = out_webp_path.with_suffix(".png")
    out_webp_path.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    old_vt = scene.view_settings.view_transform
    old_look = scene.view_settings.look
    old_exp = scene.view_settings.exposure
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    scene.view_settings.exposure = 0.0
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.color_depth = '8'
    tmp_img.save_render(str(tmp_png), scene=scene)
    scene.view_settings.view_transform = old_vt
    scene.view_settings.look = old_look
    scene.view_settings.exposure = old_exp
    bpy.data.images.remove(tmp_img)

    subprocess.run(["/opt/homebrew/bin/cwebp", "-quiet", "-q", "92", "-m", "5", str(tmp_png), "-o", str(out_webp_path)], check=True)
    tmp_png.unlink(missing_ok=True)
    print(f"    Saved {out_webp_path.name} ({out_webp_path.stat().st_size // 1024} KB)")


def bake_all_lightmaps(groups, sun_obj, world_bg, manifest, atlas_size=2048):
    mesh_atlas_map = {}
    lightmap_urls = {}

    for group_name, objs in groups.items():
        g_size = 1024 if group_name == "foliage" else atlas_size
        print(f"\n[Bake] Preparing disjoint UV1 atlas '{group_name}' ({len(objs)} meshes, {g_size}x{g_size})...")
        ensure_lightmap_uvs(objs, uv_name="UVMap_LM", margin=0.004 if group_name != "foliage" else 0.002)
        for o in objs:
            mesh_atlas_map[o.name] = group_name

        # Pass 1: Indirect GI of EVERYTHING (Sun + Sky + Desk Lamp + Chandelier + Sconce)
        sun_obj.hide_render = False
        world_bg.inputs['Strength'].default_value = 1.50
        print(f"  -> Pass 1/2: Cycles multi-bounce INDIRECT GI ({group_name})...")
        indirect_arr = bake_atlas_pass(objs, f"LM_{group_name}_ind", g_size, bake_direct=False, bake_indirect=True, samples=128)

        # Pass 2: Direct Window Sky Portals + Interior Warm Lamps (Sun OFF so live crisp Three.js sun casts dynamic shadows!)
        sun_obj.hide_render = True
        world_bg.inputs['Strength'].default_value = 0.48
        print(f"  -> Pass 2/2: Cycles DIRECT sky portals + warm lamps ({group_name})...")
        direct_arr = bake_atlas_pass(objs, f"LM_{group_name}_dir", g_size, bake_direct=True, bake_indirect=False, samples=96)

        sun_obj.hide_render = False
        world_bg.inputs['Strength'].default_value = 1.50

        combined = np.maximum(0.0, indirect_arr + direct_arr)
        out_path = PUBLIC / "textures" / f"lm_{group_name}.webp"
        save_lightmap_webp(combined, out_path)
        # RELATIVE path (required for OWA base: './'!)
        lightmap_urls[group_name] = f"./textures/lm_{group_name}.webp"

    manifest["lightmapScale"] = LIGHTMAP_SCALE
    manifest["lightmaps"] = lightmap_urls
    manifest["meshAtlasMap"] = mesh_atlas_map


def downscale_images_for_web_glb():
    """
    Downscale PBR textures AFTER Cycles baking so exported loft.glb stays razor-sharp yet < 22 MB!
    Architecture surfaces stay crisp 1024px; furniture/prop maps scale cleanly to 512px.
    """
    arch_keywords = ("herringbone", "beige_wall", "white_plaster", "fine_grained_wood", "quatrefoil")
    resized_count = 0
    for img in bpy.data.images:
        if img.source != 'FILE' or img.size[0] == 0:
            continue
        src = (img.filepath or img.name).lower()
        if src.endswith(".hdr") or src.endswith(".exr"):
            continue
        max_dim = 1024 if any(k in src for k in arch_keywords) else 512
        w, h = img.size[0], img.size[1]
        if max(w, h) > max_dim:
            scale = max_dim / max(w, h)
            nw = max(64, int(round(w * scale)))
            nh = max(64, int(round(h * scale)))
            img.scale(nw, nh)
            img.pack()
            resized_count += 1
    print(f"[Optimize] Downscaled {resized_count} textures in-memory for compact web GLB export")


def export_loft_glb(out_glb_path):
    out_glb_path.parent.mkdir(parents=True, exist_ok=True)
    # Remove any unlinked template objects so only placed loft meshes are exported
    for o in list(bpy.data.objects):
        if o.name.startswith("Tpl_") or len(o.users_collection) == 0:
            bpy.data.objects.remove(o, do_unlink=True)

    downscale_images_for_web_glb()

    bpy.ops.object.select_all(action='DESELECT')
    total_tris = 0
    for o in bpy.context.scene.objects:
        if o.type == 'MESH':
            if len(o.data.uv_layers) >= 1:
                o.data.uv_layers[0].active_render = True
            o.select_set(True)
            total_tris += sum(max(1, len(p.vertices) - 2) for p in o.data.polygons)

    print(f"[Export] Total loft triangles: {total_tris:,}")
    bpy.ops.export_scene.gltf(
        filepath=str(out_glb_path),
        export_format='GLB',
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials='EXPORT',
        export_image_format='JPEG',
        export_image_quality=78,
        export_cameras=False,
        export_lights=False,
        export_yup=True,
    )
    mb = out_glb_path.stat().st_size / (1024 * 1024)
    print(f"[Export] Wrote {out_glb_path} ({mb:.2f} MB)")


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--with-previews", action="store_true")
    parser.add_argument("--atlas-size", type=int, default=2048)
    args = parser.parse_args(argv)

    if TMP_TEX_DIR.exists():
        shutil.rmtree(TMP_TEX_DIR, ignore_errors=True)
    TMP_TEX_DIR.mkdir(parents=True, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    setup_cycles_metal(samples=96, denoise=True)

    col_arch = bpy.data.collections.new("Architecture")
    col_furn = bpy.data.collections.new("Furniture")
    col_props = bpy.data.collections.new("Props")
    col_glass = bpy.data.collections.new("Glass")
    for c in (col_arch, col_furn, col_props, col_glass):
        bpy.context.scene.collection.children.link(c)

    colliders = []
    manifest = {
        "roomBounds": {
            "min": b2t_vec((-LOFT_W * 0.5, LOFT_D * 0.5, 0.0)),
            "max": b2t_vec((LOFT_W * 0.5, -LOFT_D * 0.5, LOFT_H)),
        }
    }

    print("[1/5] Building sunlit 10.0m x 6.8m x 3.6m multi-zone European designer loft...")
    arch_objs, surface_kinds = build_architecture(col_arch, col_glass, manifest, colliders)

    print("[2/5] Placing CC0 Poly Haven designer furniture & decomposed fly-through colliders...")
    furn_objs, prop_objs, bulb_pos = populate_loft(col_furn, col_props, surface_kinds, manifest, colliders)
    manifest["meshMaterialKind"] = surface_kinds
    manifest["colliders"] = colliders

    print("[3/5] Configuring 12-gate flowing circuit, freestyle micro-gaps & golden lighting...")
    build_course_and_validate(manifest, colliders)
    sun_obj, win_lights, lamp_o, world_bg = setup_lighting(bulb_pos, manifest)

    # Separate dense foliage/chandelier into compact 1024px atlas so arch, furniture & hero props get razor-sharp 2048px UV1 density!
    fine_names = {
        "Furn_Chandelier",
        "Prop_PlantNW",
        "Prop_PlantSW",
        "Prop_PlantSE",
        "Prop_PlantMezz",
        "Prop_SillPlant0",
        "Prop_SillPlant1",
    }
    hero_furn = [o for o in furn_objs if o.name not in fine_names]
    hero_props = [o for o in prop_objs if o.name not in fine_names]
    fine_objs = [o for o in (furn_objs + prop_objs) if o.name in fine_names]
    groups = {
        "arch": arch_objs,
        "furniture": hero_furn,
        "props": hero_props,
        "foliage": fine_objs,
    }

    if args.with_previews:
        print("[4/5] Rendering Cycles beauty previews...")
        render_preview(manifest)

    print("[5/5] Baking 360 indoor HDR probe (env_loft.hdr), 3x 2K Cycles lightmaps & exporting loft.glb...")
    render_indoor_probe(PUBLIC / "hdr" / "env_loft.hdr")

    bake_all_lightmaps(
        groups,
        sun_obj,
        world_bg,
        manifest,
        atlas_size=args.atlas_size,
    )

    export_loft_glb(PUBLIC / "models" / "loft.glb")
    manifest_path = PUBLIC / "loft_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2))
    print(f"[Manifest] Wrote {manifest_path} ({len(colliders)} colliders, {len(manifest['gates'])} gates, {len(manifest['freestyleGaps'])} gaps)")


if __name__ == "__main__":
    main()
