#!/usr/bin/env python3
"""Render animated keyframes of an asset.glb + 2x2 contact sheet for `reel_preview`.
Stdlib + bpy + numpy only (all bundled with Blender Python); stdout JSON receipt.

Usage:
    python render-reel.py <input.glb> --plan <plan.json> --out-dir <DIR>
"""
import argparse
import json
import math
import pathlib
import sys


GENERIC_ROOTS = {"scene", "root", "world", "stage", "wunderkammer_scene"}


def _col_major_mm_to_blender_mat(m16):
    """Convert column-major 4x4 Sand3D z-up mm matrix into Blender mathutils.Matrix (z-up metres)."""
    import mathutils

    # Column-major [c0r0, c0r1, c0r2, c0r3, c1r0, ...] -> row-major 4x4
    rows = [
        [m16[0], m16[4], m16[8], m16[12] / 1000.0],
        [m16[1], m16[5], m16[9], m16[13] / 1000.0],
        [m16[2], m16[6], m16[10], m16[14] / 1000.0],
        [m16[3], m16[7], m16[11], m16[15]],
    ]
    return mathutils.Matrix(rows)


def _hex_to_linear_rgb(hex_str):
    s = hex_str.strip().lstrip("#")
    if len(s) != 6:
        return None
    try:
        r = int(s[0:2], 16) / 255.0
        g = int(s[2:4], 16) / 255.0
        b = int(s[4:6], 16) / 255.0
    except ValueError:
        return None
    return (r ** 2.2, g ** 2.2, b ** 2.2)


def _apply_world_background(scene, bg_spec, has_scene_lights):
    """Build a pure Blender World skydome node tree (never scene geometry)."""
    import bpy

    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    world = scene.world
    world.use_nodes = True
    nt = world.node_tree
    if nt is None:
        return

    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out_node = nodes.new("ShaderNodeOutputWorld")
    bg_node = nodes.new("ShaderNodeBackground")
    links.new(bg_node.outputs["Background"], out_node.inputs["Surface"])

    def _split_camera_and_ibl(camera_bg_node, ibl_strength):
        """Keep the authored dark backdrop on camera rays while supplying soft
        studio hemisphere IBL on diffuse/glossy lighting rays (Three.js RoomEnvironment parity)."""
        try:
            lp = nodes.new("ShaderNodeLightPath")
            ibl_bg = nodes.new("ShaderNodeBackground")
            ibl_bg.inputs["Color"].default_value = (0.58, 0.62, 0.70, 1.0)
            ibl_bg.inputs["Strength"].default_value = ibl_strength
            mix_sh = nodes.new("ShaderNodeMixShader")
            links.new(lp.outputs["Is Camera Ray"], mix_sh.inputs["Fac"])
            links.new(ibl_bg.outputs["Background"], mix_sh.inputs[1])
            links.new(camera_bg_node.outputs["Background"], mix_sh.inputs[2])
            links.new(mix_sh.outputs["Shader"], out_node.inputs["Surface"])
        except Exception:
            pass

    spec = bg_spec if isinstance(bg_spec, dict) else {}
    mode = str(spec.get("mode") or "grid").lower()
    strength = float(spec.get("strength") or 1.0)
    strength = max(0.1, min(4.0, strength))

    def _mix_rgba(blend_type, fac_sock_or_val, col_a, col_b):
        try:
            m = nodes.new("ShaderNodeMix")
            m.data_type = "RGBA"
            m.blend_type = blend_type
            m.clamp_factor = True
            if hasattr(fac_sock_or_val, "node"):
                links.new(fac_sock_or_val, m.inputs["Factor"])
            else:
                m.inputs["Factor"].default_value = float(fac_sock_or_val)
            if hasattr(col_a, "node"):
                links.new(col_a, m.inputs["A"])
            else:
                m.inputs["A"].default_value = col_a
            if hasattr(col_b, "node"):
                links.new(col_b, m.inputs["B"])
            else:
                m.inputs["B"].default_value = col_b
            return m.outputs["Result"]
        except Exception:
            m = nodes.new("ShaderNodeMixRGB")
            m.blend_type = blend_type
            m.use_clamp = True
            if hasattr(fac_sock_or_val, "node"):
                links.new(fac_sock_or_val, m.inputs["Fac"])
            else:
                m.inputs["Fac"].default_value = float(fac_sock_or_val)
            if hasattr(col_a, "node"):
                links.new(col_a, m.inputs["Color1"])
            else:
                m.inputs["Color1"].default_value = col_a
            if hasattr(col_b, "node"):
                links.new(col_b, m.inputs["Color2"])
            else:
                m.inputs["Color2"].default_value = col_b
            return m.outputs["Color"]

    def _add_clouds_and_silhouette(base_color_out, vec_sock, z_sock, is_night=False):
        out_sock = base_color_out
        clouds = float(spec.get("clouds") or 0.0)
        if clouds > 0.01:
            clouds = max(0.0, min(1.0, clouds))
            c_map = nodes.new("ShaderNodeMapping")
            c_map.inputs["Scale"].default_value = (1.8, 1.8, 5.5)
            c_noise = nodes.new("ShaderNodeTexNoise")
            c_noise.inputs["Scale"].default_value = 3.2
            c_noise.inputs["Detail"].default_value = 5.0
            c_noise.inputs["Roughness"].default_value = 0.58
            c_ramp = nodes.new("ShaderNodeValToRGB")
            ce = c_ramp.color_ramp.elements
            ce[0].position = max(0.18, 0.72 - clouds * 0.42)
            ce[0].color = (0.0, 0.0, 0.0, 1.0)
            ce[1].position = min(0.95, ce[0].position + 0.24)
            ce[1].color = (clouds * 0.78, clouds * 0.78, clouds * 0.78, 1.0)
            c_mask = nodes.new("ShaderNodeMapRange")
            c_mask.clamp = True
            c_mask.inputs["From Min"].default_value = 0.06
            c_mask.inputs["From Max"].default_value = 0.34
            c_mask.inputs["To Min"].default_value = 0.0
            c_mask.inputs["To Max"].default_value = 1.0
            c_mul = nodes.new("ShaderNodeMath")
            c_mul.operation = "MULTIPLY"
            links.new(vec_sock, c_map.inputs["Vector"])
            links.new(c_map.outputs["Vector"], c_noise.inputs["Vector"])
            links.new(c_noise.outputs["Fac"], c_ramp.inputs["Fac"])
            links.new(z_sock, c_mask.inputs["Value"])
            links.new(c_ramp.outputs["Color"], c_mul.inputs[0])
            links.new(c_mask.outputs["Result"], c_mul.inputs[1])
            cloud_col = (0.95, 0.88, 0.80, 1.0) if not is_night else (0.14, 0.18, 0.28, 1.0)
            out_sock = _mix_rgba("MIX", c_mul.outputs["Value"], out_sock, cloud_col)

        sil = str(spec.get("horizonSilhouette") or "none").lower()
        if sil in ("mountains", "hills", "observatory"):
            s_map = nodes.new("ShaderNodeMapping")
            s_map.inputs["Scale"].default_value = (1.0, 1.0, 0.05)
            s_noise = nodes.new("ShaderNodeTexNoise")
            s_noise.inputs["Scale"].default_value = 5.0 if sil == "mountains" else (2.4 if sil == "hills" else 7.5)
            s_noise.inputs["Detail"].default_value = 4.0 if sil == "mountains" else 2.0
            s_noise.inputs["Roughness"].default_value = 0.55 if sil == "mountains" else 0.35
            s_amp = nodes.new("ShaderNodeMapRange")
            s_amp.clamp = True
            s_amp.inputs["From Min"].default_value = 0.25
            s_amp.inputs["From Max"].default_value = 0.78
            s_amp.inputs["To Min"].default_value = 0.015
            s_amp.inputs["To Max"].default_value = 0.14 if sil == "mountains" else (0.075 if sil == "hills" else 0.11)
            s_sub = nodes.new("ShaderNodeMath")
            s_sub.operation = "SUBTRACT"
            s_edge = nodes.new("ShaderNodeMapRange")
            s_edge.clamp = True
            s_edge.inputs["From Min"].default_value = -0.004
            s_edge.inputs["From Max"].default_value = 0.004
            s_edge.inputs["To Min"].default_value = 0.0
            s_edge.inputs["To Max"].default_value = 1.0
            s_above = nodes.new("ShaderNodeMapRange")
            s_above.clamp = True
            s_above.inputs["From Min"].default_value = -0.02
            s_above.inputs["From Max"].default_value = 0.0
            s_above.inputs["To Min"].default_value = 0.0
            s_above.inputs["To Max"].default_value = 1.0
            s_fac = nodes.new("ShaderNodeMath")
            s_fac.operation = "MULTIPLY"
            links.new(vec_sock, s_map.inputs["Vector"])
            links.new(s_map.outputs["Vector"], s_noise.inputs["Vector"])
            links.new(s_noise.outputs["Fac"], s_amp.inputs["Value"])
            links.new(s_amp.outputs["Result"], s_sub.inputs[0])
            links.new(z_sock, s_sub.inputs[1])
            links.new(s_sub.outputs["Value"], s_edge.inputs["Value"])
            links.new(z_sock, s_above.inputs["Value"])
            links.new(s_edge.outputs["Result"], s_fac.inputs[0])
            links.new(s_above.outputs["Result"], s_fac.inputs[1])
            sil_col = (0.012, 0.015, 0.025, 1.0) if is_night else (0.04, 0.048, 0.07, 1.0)
            out_sock = _mix_rgba("MIX", s_fac.outputs["Value"], out_sock, sil_col)

        return out_sock

    if mode == "sky":
        sky = nodes.new("ShaderNodeTexSky")
        for st in ("NISHITA", "HOSEK_WILKIE", "PREETHAM"):
            try:
                sky.sky_type = st
                break
            except Exception:
                continue
        el_deg = float(spec.get("sunElevationDeg") if spec.get("sunElevationDeg") is not None else 28.0)
        az_deg = float(spec.get("sunAzimuthDeg") if spec.get("sunAzimuthDeg") is not None else 210.0)
        rot_deg = float(spec.get("rotationDeg") or 0.0)
        turbidity = float(spec.get("turbidity") if spec.get("turbidity") is not None else 3.0)
        if hasattr(sky, "sun_disc"):
            sky.sun_disc = True
        if hasattr(sky, "sun_elevation"):
            sky.sun_elevation = math.radians(max(-5.0, min(90.0, el_deg)))
        if hasattr(sky, "sun_rotation"):
            sky.sun_rotation = math.radians((az_deg + rot_deg) % 360.0)
        if getattr(sky, "sky_type", "") == "NISHITA":
            if hasattr(sky, "air_density"):
                sky.air_density = 1.0
            if hasattr(sky, "dust_density"):
                sky.dust_density = max(0.0, min(5.0, (turbidity - 1.5) * 0.55))
            if hasattr(sky, "ozone_density"):
                sky.ozone_density = 1.0
            # Physical Nishita sky outputs high radiance; scale for EEVEE exposure parity
            bg_node.inputs["Strength"].default_value = strength * (0.28 if has_scene_lights else 0.36)
        else:
            if hasattr(sky, "turbidity"):
                sky.turbidity = max(1.0, min(10.0, turbidity))
            bg_node.inputs["Strength"].default_value = strength * (0.65 if has_scene_lights else 0.85)
        color_out = sky.outputs["Color"]
        if float(spec.get("clouds") or 0.0) > 0.01 or str(spec.get("horizonSilhouette") or "none").lower() != "none":
            tc = nodes.new("ShaderNodeTexCoord")
            sep = nodes.new("ShaderNodeSeparateXYZ")
            links.new(tc.outputs["Generated"], sep.inputs["Vector"])
            color_out = _add_clouds_and_silhouette(color_out, tc.outputs["Generated"], sep.outputs["Z"], is_night=False)
        links.new(color_out, bg_node.inputs["Color"])
        return

    if mode == "gradient":
        top_rgb = _hex_to_linear_rgb(str(spec.get("topColor") or "#1b2b4a")) or (0.02, 0.04, 0.09)
        hor_rgb = _hex_to_linear_rgb(str(spec.get("horizonColor") or "#d49a6a")) or (0.65, 0.33, 0.14)
        bot_rgb = _hex_to_linear_rgb(str(spec.get("bottomColor") or "#1a1c22")) or (0.015, 0.018, 0.024)

        tc = nodes.new("ShaderNodeTexCoord")
        rot_deg = float(spec.get("rotationDeg") or 0.0)
        vec_sock = tc.outputs["Generated"]
        if abs(rot_deg) > 0.01:
            rot_map = nodes.new("ShaderNodeMapping")
            rot_map.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(rot_deg))
            links.new(vec_sock, rot_map.inputs["Vector"])
            vec_sock = rot_map.outputs["Vector"]

        sep = nodes.new("ShaderNodeSeparateXYZ")
        mr = nodes.new("ShaderNodeMapRange")
        mr.clamp = True
        mr.inputs["From Min"].default_value = -0.35
        mr.inputs["From Max"].default_value = 1.0
        mr.inputs["To Min"].default_value = 0.0
        mr.inputs["To Max"].default_value = 1.0

        ramp = nodes.new("ShaderNodeValToRGB")
        elems = ramp.color_ramp.elements
        elems[0].position = 0.0
        elems[0].color = (*bot_rgb, 1.0)
        elems[1].position = 1.0
        elems[1].color = (*top_rgb, 1.0)
        mid = elems.new(0.26)
        mid.color = (*hor_rgb, 1.0)

        links.new(vec_sock, sep.inputs["Vector"])
        links.new(sep.outputs["Z"], mr.inputs["Value"])
        links.new(mr.outputs["Result"], ramp.inputs["Fac"])

        color_out = ramp.outputs["Color"]

        if spec.get("milkyWay"):
            mw_map = nodes.new("ShaderNodeMapping")
            mw_map.inputs["Rotation"].default_value = (math.radians(54.0), math.radians(18.0), math.radians(24.0))
            mw_sep = nodes.new("ShaderNodeSeparateXYZ")
            mw_abs = nodes.new("ShaderNodeMath")
            mw_abs.operation = "ABSOLUTE"
            mw_band = nodes.new("ShaderNodeMapRange")
            mw_band.clamp = True
            mw_band.inputs["From Min"].default_value = 0.0
            mw_band.inputs["From Max"].default_value = 0.34
            mw_band.inputs["To Min"].default_value = 1.0
            mw_band.inputs["To Max"].default_value = 0.0
            mw_noise = nodes.new("ShaderNodeTexNoise")
            mw_noise.inputs["Scale"].default_value = 4.2
            mw_noise.inputs["Detail"].default_value = 6.0
            mw_noise.inputs["Roughness"].default_value = 0.62
            mw_mul1 = nodes.new("ShaderNodeMath")
            mw_mul1.operation = "MULTIPLY"
            mw_up = nodes.new("ShaderNodeMapRange")
            mw_up.clamp = True
            mw_up.inputs["From Min"].default_value = 0.03
            mw_up.inputs["From Max"].default_value = 0.25
            mw_up.inputs["To Min"].default_value = 0.0
            mw_up.inputs["To Max"].default_value = 0.42
            mw_mul2 = nodes.new("ShaderNodeMath")
            mw_mul2.operation = "MULTIPLY"
            links.new(vec_sock, mw_map.inputs["Vector"])
            links.new(mw_map.outputs["Vector"], mw_sep.inputs["Vector"])
            links.new(mw_sep.outputs["Y"], mw_abs.inputs[0])
            links.new(mw_abs.outputs["Value"], mw_band.inputs["Value"])
            links.new(mw_map.outputs["Vector"], mw_noise.inputs["Vector"])
            links.new(mw_band.outputs["Result"], mw_mul1.inputs[0])
            links.new(mw_noise.outputs["Fac"], mw_mul1.inputs[1])
            links.new(sep.outputs["Z"], mw_up.inputs["Value"])
            links.new(mw_mul1.outputs["Value"], mw_mul2.inputs[0])
            links.new(mw_up.outputs["Result"], mw_mul2.inputs[1])
            color_out = _mix_rgba("ADD", mw_mul2.outputs["Value"], color_out, (0.28, 0.34, 0.58, 1.0))

        if spec.get("stars"):
            density = max(0.1, min(3.0, float(spec.get("starDensity") or 1.0)))
            vor = nodes.new("ShaderNodeTexVoronoi")
            vor.feature = "F1"
            vor.inputs["Scale"].default_value = 185.0 * (density ** 0.5)
            star_ramp = nodes.new("ShaderNodeValToRGB")
            se = star_ramp.color_ramp.elements
            se[0].position = 0.0
            se[0].color = (1.0, 0.98, 0.94, 1.0)
            se[1].position = min(0.09, 0.048 * (density ** 0.25))
            se[1].color = (0.0, 0.0, 0.0, 1.0)

            mask = nodes.new("ShaderNodeMapRange")
            mask.clamp = True
            mask.inputs["From Min"].default_value = 0.06
            mask.inputs["From Max"].default_value = 0.26
            mask.inputs["To Min"].default_value = 0.0
            mask.inputs["To Max"].default_value = 0.95

            links.new(vec_sock, vor.inputs["Vector"])
            links.new(vor.outputs["Distance"], star_ramp.inputs["Fac"])
            links.new(sep.outputs["Z"], mask.inputs["Value"])
            color_out = _mix_rgba("ADD", mask.outputs["Result"], color_out, star_ramp.outputs["Color"])

        color_out = _add_clouds_and_silhouette(
            color_out, vec_sock, sep.outputs["Z"], is_night=bool(spec.get("stars") or spec.get("milkyWay"))
        )
        links.new(color_out, bg_node.inputs["Color"])
        bg_node.inputs["Strength"].default_value = strength * (0.65 if has_scene_lights else 0.9)
        is_dark_gradient = bool(spec.get("stars") or spec.get("milkyWay")) or (
            (top_rgb[0] + top_rgb[1] + top_rgb[2]) < 0.18 and (hor_rgb[0] + hor_rgb[1] + hor_rgb[2]) < 0.25
        )
        if is_dark_gradient:
            _split_camera_and_ibl(bg_node, 0.36 if has_scene_lights else 0.62)
        return

    if mode == "hdri":
        hdri_path = spec.get("hdriPath")
        if isinstance(hdri_path, str) and hdri_path.strip() and pathlib.Path(hdri_path.strip()).exists():
            tc = nodes.new("ShaderNodeTexCoord")
            mapping = nodes.new("ShaderNodeMapping")
            rot_deg = float(spec.get("rotationDeg") or 0.0)
            mapping.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(rot_deg))
            env = nodes.new("ShaderNodeTexEnvironment")
            env.image = bpy.data.images.load(hdri_path.strip())
            links.new(tc.outputs["Generated"], mapping.inputs["Vector"])
            links.new(mapping.outputs["Vector"], env.inputs["Vector"])
            links.new(env.outputs["Color"], bg_node.inputs["Color"])
            bg_node.inputs["Strength"].default_value = strength * (0.7 if has_scene_lights else 1.0)
            return

    if mode == "solid":
        rgb = _hex_to_linear_rgb(str(spec.get("topColor") or "#14171c")) or (0.007, 0.009, 0.013)
        bg_node.inputs["Color"].default_value = (*rgb, 1.0)
        bg_node.inputs["Strength"].default_value = strength * (0.6 if has_scene_lights else 0.85)
        if (rgb[0] + rgb[1] + rgb[2]) < 0.35:
            _split_camera_and_ibl(bg_node, 0.42 if has_scene_lights else 0.72)
        return

    # Default 'grid' / workshop studio fill parity with render-views.py
    if has_scene_lights:
        bg_node.inputs["Color"].default_value = (0.72, 0.76, 0.82, 1.0)
        bg_node.inputs["Strength"].default_value = 0.45
    else:
        bg_node.inputs["Color"].default_value = (0.88, 0.90, 0.93, 1.0)
        bg_node.inputs["Strength"].default_value = 0.75


def _build_ancestor_paths(ob):
    """Return candidate lookup keys from most-specific path down to top-level ancestor."""
    chain = []
    cur = ob
    while cur is not None:
        name = cur.name.strip()
        if name:
            chain.append(name)
        cur = cur.parent
    chain.reverse()
    # Unwrap generic root wrapper (mirrors cast.ts)
    if len(chain) >= 2 and chain[0].lower() in GENERIC_ROOTS:
        chain = chain[1:]
    keys = []
    # Full path, then ancestor paths from deepest to shallowest
    for end in range(len(chain), 0, -1):
        sub = "/".join(chain[:end])
        if sub not in keys:
            keys.append(sub)
        leaf = chain[end - 1]
        if leaf not in keys:
            keys.append(leaf)
    return keys


def _compose_contact_sheet(frame_paths, out_path, tile_w, tile_h=None, safe_frame=None):
    """Stitch rendered PNGs into a grid contact sheet using bpy.data.images + numpy."""
    import bpy
    import numpy as np

    n = len(frame_paths)
    if n == 0:
        return None
    if tile_h is None:
        tile_h = tile_w
    cols = 1 if n == 1 else (2 if n <= 4 else 3)
    rows = int(math.ceil(n / cols))
    gap = 6
    out_w = cols * tile_w + (cols - 1) * gap
    out_h = rows * tile_h + (rows - 1) * gap

    canvas = np.zeros((out_h, out_w, 4), dtype=np.float32)
    canvas[:, :, 0] = 0.08
    canvas[:, :, 1] = 0.09
    canvas[:, :, 2] = 0.11
    canvas[:, :, 3] = 1.0

    draw_9_16 = str(safe_frame or "").lower() in ("9:16", "9x16", "dual", "shorts")
    gold = np.array([0.83, 0.63, 0.30, 1.0], dtype=np.float32)
    tick_col = np.array([0.83, 0.63, 0.30, 0.65], dtype=np.float32)

    for idx, fp in enumerate(frame_paths):
        img = bpy.data.images.load(str(fp))
        try:
            w, h = img.size[0], img.size[1]
            arr = np.array(img.pixels[:], dtype=np.float32).reshape((h, w, 4))
            h_copy = min(h, tile_h)
            w_copy = min(w, tile_w)
            tile = arr[:h_copy, :w_copy, :].copy()
            if draw_9_16 and w_copy >= 32 and h_copy >= 32:
                crop_w = min(w_copy, int(round(h_copy * (9.0 / 16.0))))
                left = max(0, (w_copy - crop_w) // 2)
                right = min(w_copy - 1, left + crop_w - 1)
                # Subtle outer wing dimming so the 9:16 Short center column pops immediately
                if left > 0:
                    tile[:, :left, :3] *= 0.72
                if right + 1 < w_copy:
                    tile[:, right + 1 :, :3] *= 0.72
                # Dashed 2px vertical crop borders (bottom-to-top rows in Blender pixels)
                for y in range(h_copy):
                    if (y // 8) % 2 == 0:
                        tile[y, max(0, left - 1) : min(w_copy, left + 1), :] = gold
                        tile[y, max(0, right) : min(w_copy, right + 2), :] = gold
                # Top 10% & bottom 20% Shorts UI safe-zone ticks inside 9:16 column
                top_y = max(0, min(h_copy - 1, int(round(h_copy * 0.90))))
                bot_y = max(0, min(h_copy - 1, int(round(h_copy * 0.20))))
                for y_tick in (top_y, bot_y):
                    for x in range(left + 4, right - 3):
                        if ((x - left) // 6) % 2 == 0:
                            tile[y_tick, x, :3] = tile[y_tick, x, :3] * 0.35 + tick_col[:3] * 0.65
            r = idx // cols
            c = idx % cols
            # Blender image origin is bottom-left: row 0 sits at the top of the sheet
            y0 = (rows - 1 - r) * (tile_h + gap)
            x0 = c * (tile_w + gap)
            canvas[y0 : y0 + h_copy, x0 : x0 + w_copy, :] = tile
        finally:
            bpy.data.images.remove(img)

    sheet = bpy.data.images.new("ReelContactSheet", width=out_w, height=out_h, alpha=False)
    try:
        sheet.pixels.foreach_set(canvas.ravel())
        sheet.filepath_raw = str(out_path)
        sheet.file_format = "PNG"
        sheet.save()
    finally:
        bpy.data.images.remove(sheet)
    return str(out_path)


def _get_or_create_emission_mat(cache, color_hex, opacity=1.0, strength=2.4):
    """Return a cached unlit Emission material for crisp wireframe / bbox-cage / glow EEVEE rendering."""
    import bpy

    op = max(0.05, min(1.0, float(opacity if opacity is not None else 1.0)))
    st = max(0.05, min(50.0, float(strength if strength is not None else 2.4)))
    key = (str(color_hex or "#58e6d9").lower(), round(op, 2), round(st, 2))
    if key in cache:
        return cache[key]
    rgb = _hex_to_linear_rgb(key[0]) or (0.10, 0.80, 0.72)
    mat = bpy.data.materials.new(name=f"__wk_mat_{len(cache)}")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()
    out_node = nodes.new("ShaderNodeOutputMaterial")
    em = nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (rgb[0], rgb[1], rgb[2], 1.0)
    em.inputs["Strength"].default_value = st
    if op < 0.99:
        tr = nodes.new("ShaderNodeBsdfTransparent")
        mix = nodes.new("ShaderNodeMixShader")
        mix.inputs["Fac"].default_value = op
        links.new(tr.outputs["BSDF"], mix.inputs[1])
        links.new(em.outputs["Emission"], mix.inputs[2])
        links.new(mix.outputs["Shader"], out_node.inputs["Surface"])
        if hasattr(mat, "blend_method"):
            try:
                mat.blend_method = "BLEND"
            except Exception:
                pass
    else:
        links.new(em.outputs["Emission"], out_node.inputs["Surface"])
    cache[key] = mat
    return mat


def _build_bbox_cage_mesh(name, bbox_mm, thickness_mm=None):
    """Build a 12-strut uniform-thickness wireframe box mesh around bbox_mm (in Blender z-up metres)."""
    import bpy
    import mathutils

    bmin = bbox_mm.get("min") or [0, 0, 0]
    bmax = bbox_mm.get("max") or [0, 0, 0]
    x0, y0, z0 = float(bmin[0]) / 1000.0, float(bmin[1]) / 1000.0, float(bmin[2]) / 1000.0
    x1, y1, z1 = float(bmax[0]) / 1000.0, float(bmax[1]) / 1000.0, float(bmax[2]) / 1000.0
    diag = math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2)
    if thickness_mm is not None and float(thickness_mm) > 0:
        r = max(0.0005, min(0.04, float(thickness_mm) / 2000.0))
    else:
        r = max(0.002, min(0.015, diag * 0.005))

    corners = [
        mathutils.Vector((x0, y0, z0)),
        mathutils.Vector((x1, y0, z0)),
        mathutils.Vector((x1, y1, z0)),
        mathutils.Vector((x0, y1, z0)),
        mathutils.Vector((x0, y0, z1)),
        mathutils.Vector((x1, y0, z1)),
        mathutils.Vector((x1, y1, z1)),
        mathutils.Vector((x0, y1, z1)),
    ]
    edges = [
        (0, 1), (1, 2), (2, 3), (3, 0),
        (4, 5), (5, 6), (6, 7), (7, 4),
        (0, 4), (1, 5), (2, 6), (3, 7),
    ]
    verts = []
    faces = []
    for a_idx, b_idx in edges:
        p0 = corners[a_idx]
        p1 = corners[b_idx]
        dv = p1 - p0
        if dv.length < 1e-6:
            continue
        ax = dv.normalized()
        up = mathutils.Vector((0.0, 0.0, 1.0)) if abs(ax.z) < 0.9 else mathutils.Vector((1.0, 0.0, 0.0))
        u = ax.cross(up).normalized() * r
        v = ax.cross(u).normalized() * r
        base = len(verts)
        ring0 = [p0 - u - v, p0 + u - v, p0 + u + v, p0 - u + v]
        ring1 = [p1 - u - v, p1 + u - v, p1 + u + v, p1 - u + v]
        for pt in ring0 + ring1:
            verts.append((pt.x, pt.y, pt.z))
        faces.extend([
            (base + 0, base + 1, base + 5, base + 4),
            (base + 1, base + 2, base + 6, base + 5),
            (base + 2, base + 3, base + 7, base + 6),
            (base + 3, base + 0, base + 4, base + 7),
            (base + 0, base + 3, base + 2, base + 1),
            (base + 4, base + 5, base + 6, base + 7),
        ])

    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    return mesh


def main(argv):
    ap = argparse.ArgumentParser(description="Render animated reel frames + contact sheet.")
    ap.add_argument("input", type=pathlib.Path)
    ap.add_argument("--plan", type=pathlib.Path, required=True)
    ap.add_argument("--out-dir", type=pathlib.Path, required=True)
    args = ap.parse_args(argv)

    if not args.input.exists():
        print(json.dumps({"ok": False, "stage": "render", "error": f"input not found: {args.input}"}))
        return 5
    if not args.plan.exists():
        print(json.dumps({"ok": False, "stage": "render", "error": f"plan not found: {args.plan}"}))
        return 5

    plan = json.loads(args.plan.read_text(encoding="utf-8"))
    frames_file_rel = plan.get("framesFile")
    frames_path = (args.plan.parent / str(frames_file_rel)) if isinstance(frames_file_rel, str) and frames_file_rel.strip() else None
    inline_frames = plan.get("frames") or []

    if frames_path is not None:
        if not frames_path.exists():
            print(json.dumps({"ok": False, "stage": "render", "error": f"framesFile not found: {frames_path}"}))
            return 5
        total_frames = int(plan.get("frameCount") or 0)
        if total_frames <= 0:
            with frames_path.open("r", encoding="utf-8") as _fh:
                total_frames = sum(1 for _ln in _fh if _ln.strip())
    else:
        total_frames = len(inline_frames)

    if total_frames <= 0:
        print(json.dumps({"ok": False, "stage": "render", "error": "render plan has no frames"}))
        return 5

    def _iter_frames():
        if frames_path is not None:
            with frames_path.open("r", encoding="utf-8") as fh:
                for line in fh:
                    s = line.strip()
                    if s:
                        yield json.loads(s)
        else:
            for item in inline_frames:
                yield item

    tile_size = int(plan.get("size") or 512)

    import bpy
    import mathutils

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    bpy.ops.import_scene.gltf(filepath=str(args.input))
    bpy.context.view_layer.update()

    # Snapshot rest world matrices & hierarchical paths before detaching parents
    # so applying pre-propagated FK delta world matrices is 100% exact per frame.
    rest_world = {}
    lookup_keys = {}
    base_lights = {}
    base_materials = {}
    mesh_diag = {}
    mesh_objs = []
    light_objs = []

    for ob in list(bpy.data.objects):
        if ob.type in ("MESH", "LIGHT"):
            rest_world[ob.name] = ob.matrix_world.copy()
            lookup_keys[ob.name] = _build_ancestor_paths(ob)
            if ob.type == "MESH":
                mesh_objs.append(ob)
                base_materials[ob.name] = list(ob.data.materials)
                dims = ob.dimensions
                mesh_diag[ob.name] = max(0.05, math.sqrt(dims.x ** 2 + dims.y ** 2 + dims.z ** 2))
            elif ob.type == "LIGHT":
                light_objs.append(ob)
                base_lights[ob.name] = (ob.data.energy, tuple(ob.data.color))

    if not mesh_objs:
        print(json.dumps({"ok": False, "stage": "render", "error": "no mesh objects in input"}))
        return 3

    for ob in mesh_objs + light_objs:
        w = rest_world[ob.name]
        ob.parent = None
        ob.matrix_world = w

    # Lighting parity with render-views.py + Wave 9 dark-interior punctual light calibration
    has_scene_sun = any(ob.data.type == "SUN" for ob in light_objs)
    has_scene_lights = len(light_objs) > 0
    punctual_lights = []
    for ob in light_objs:
        if ob.data.type == "SUN" and ob.data.energy > 6.0:
            ob.data.energy = min(5.0, 3.0 + math.log10(ob.data.energy / 6.0 + 1.0) * 0.6)
            base_lights[ob.name] = (ob.data.energy, tuple(ob.data.color))
        elif ob.data.type in ("POINT", "SPOT", "AREA"):
            if ob.data.type in ("POINT", "SPOT") and ob.data.energy > 0.0 and ob.data.energy < 25.0:
                # Tiny glTF lumen imports (e.g. 10 lm -> ~0.8 W) are invisible in Blender EEVEE; lift to readable studio wattage
                ob.data.energy = max(25.0, ob.data.energy * 18.0)
                base_lights[ob.name] = (ob.data.energy, tuple(ob.data.color))
            punctual_lights.append(ob)

    # Hardware-agnostic EEVEE shadow budget guard:
    # Blender EEVEE's virtual shadow pool has 2048 tiles; 10+ shadow-casting point lights
    # (6 cubemap faces each) overflow the pool every TAA sample, dropping shadows and
    # thrashing any GPU/CPU 2.5-5x slower. Keep shadows on SUN + top 6 brightest key lights;
    # minor decorative/fill/taillight punctual lights keep full illumination without shadow maps.
    MAX_SHADOW_PUNCTUAL_LIGHTS = 6
    punctual_shadow_count = 0
    if len(punctual_lights) > MAX_SHADOW_PUNCTUAL_LIGHTS:
        ranked_lights = sorted(punctual_lights, key=lambda o: float(getattr(o.data, "energy", 0.0)), reverse=True)
        for rank_idx, ob in enumerate(ranked_lights):
            if hasattr(ob.data, "use_shadow"):
                keep_shadow = rank_idx < MAX_SHADOW_PUNCTUAL_LIGHTS and bool(ob.data.use_shadow)
                ob.data.use_shadow = keep_shadow
                if keep_shadow:
                    punctual_shadow_count += 1
    else:
        for ob in punctual_lights:
            if bool(getattr(ob.data, "use_shadow", True)):
                punctual_shadow_count += 1

    bg_spec = plan.get("background") if isinstance(plan.get("background"), dict) else None
    _apply_world_background(scene, bg_spec, has_scene_lights)

    bg_preset = str(bg_spec.get("preset") or "").lower() if bg_spec else ""
    bg_mode = str(bg_spec.get("mode") or "").lower() if bg_spec else ""
    is_dark_backdrop = bg_preset in ("night_stars", "twilight", "void_dark") or (
        bg_mode == "solid" and str(bg_spec.get("topColor") or "").lower() in ("#000000", "#050608", "#0a0c10", "#111318")
    )

    if not has_scene_sun:
        sun_data = bpy.data.lights.new("StudioSun", type="SUN")
        # Suppress StudioSun on dark interiors when scene provides punctual lights so light_cue snaps read cleanly!
        if has_scene_lights and is_dark_backdrop:
            sun_data.energy = 0.12
        elif has_scene_lights:
            sun_data.energy = 0.55
        else:
            sun_data.energy = 2.5
        sun = bpy.data.objects.new("StudioSun", sun_data)
        scene.collection.objects.link(sun)
        if bg_spec and str(bg_spec.get("mode") or "").lower() == "sky":
            el_deg = float(bg_spec.get("sunElevationDeg") if bg_spec.get("sunElevationDeg") is not None else 28.0)
            az_deg = float(bg_spec.get("sunAzimuthDeg") if bg_spec.get("sunAzimuthDeg") is not None else 210.0)
            rot_deg = float(bg_spec.get("rotationDeg") or 0.0)
            # Align StudioSun shadows with the Blender Nishita skydome sun direction
            sun.rotation_euler = (math.radians(90.0 - max(2.0, min(88.0, el_deg))), 0.0, math.radians((az_deg + rot_deg) % 360.0))
        else:
            sun.rotation_euler = (math.radians(50.0), 0.0, math.radians(30.0))

    res_x = int(plan.get("width") or tile_size)
    res_y = int(plan.get("height") or tile_size)
    zero_pad = bool(plan.get("zeroPad"))
    skip_sheet = bool(plan.get("skipContactSheet"))
    quality = str(plan.get("quality") or ("standard" if skip_sheet else "standard")).lower()
    samples = int(plan.get("samples") or (8 if quality == "draft" else (48 if quality == "cinema" else (16 if skip_sheet else 24))))

    for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
        try:
            scene.render.engine = eng
            break
        except Exception:
            continue

    eevee = getattr(scene, "eevee", None)
    if eevee is not None:
        if hasattr(eevee, "taa_render_samples"):
            eevee.taa_render_samples = max(4, min(128, samples))
        if hasattr(eevee, "shadow_resolution_scale"):
            try:
                if punctual_shadow_count >= 4 or quality == "draft":
                    eevee.shadow_resolution_scale = 0.5
                elif quality == "standard":
                    eevee.shadow_resolution_scale = 0.75
            except Exception:
                pass
        if quality != "cinema":
            # Disable expensive EEVEE Next screen-space raytracing / AO passes that crawl on CPU
            for attr in ("use_raytracing", "use_gtao", "use_ssr", "use_volumetric_shadows", "use_bloom"):
                if hasattr(eevee, attr):
                    try:
                        setattr(eevee, attr, False)
                    except Exception:
                        pass

    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.image_settings.file_format = "PNG"
    if skip_sheet and hasattr(scene.render.image_settings, "compression"):
        # Uncompressed temp PNGs write ~3x faster and are deleted right after FFmpeg muxes them
        scene.render.image_settings.compression = 0
    scene.render.film_transparent = False

    cam_data = bpy.data.cameras.new("ReelPreviewCam")
    cam_data.sensor_fit = "VERTICAL"
    cam_data.sensor_height = 24.0
    cam = bpy.data.objects.new("ReelPreviewCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam

    args.out_dir.mkdir(parents=True, exist_ok=True)
    rendered_paths = []
    renderer_name = None
    em_mat_cache = {}
    active_cage_objs = []
    safe_frame = plan.get("safeFrame")
    prev_moved = set()
    prev_hidden = set()
    prev_mat_override = set()

    for fspec in _iter_frames():
        idx = int(fspec.get("index", len(rendered_paths)))
        transforms = fspec.get("transforms") or {}
        hidden = set(fspec.get("hidden") or [])
        materials_ov = fspec.get("materials") or {}
        bbox_cages = fspec.get("bboxCages") or []
        lights_ov = fspec.get("lights") or {}

        # Tear down previous frame's temporary bbox-cage meshes cleanly
        for old_ob in active_cage_objs:
            old_mesh = old_ob.data
            try:
                scene.collection.objects.unlink(old_ob)
            except Exception:
                pass
            bpy.data.objects.remove(old_ob, do_unlink=True)
            if old_mesh is not None and old_mesh.users == 0:
                bpy.data.meshes.remove(old_mesh, do_unlink=True)
        active_cage_objs.clear()

        next_moved = set()
        next_hidden = set()
        next_mat_override = set()

        # Apply exact FK world delta matrix, visibility & per-actor wireframe/bbox material overrides.
        # Only touch Blender object properties when active or changed from the previous frame so
        # static scene meshes do not dirty the depsgraph on every frame.
        for ob in mesh_objs + light_objs:
            name = ob.name
            matched_m = None
            matched_mat = None
            is_hidden = False
            if transforms or hidden or materials_ov:
                for k in lookup_keys[name]:
                    if hidden and k in hidden:
                        is_hidden = True
                    if matched_m is None and transforms and k in transforms:
                        matched_m = transforms[k]
                    if matched_mat is None and materials_ov and k in materials_ov:
                        matched_mat = materials_ov[k]

            mat_mode = str(matched_mat.get("mode") or "") if isinstance(matched_mat, dict) else ""
            hide_for_bbox = (ob.type == "MESH" and mat_mode == "bbox")
            eff_hidden = is_hidden or hide_for_bbox
            if eff_hidden:
                next_hidden.add(name)
            if eff_hidden != (name in prev_hidden):
                ob.hide_render = eff_hidden
                ob.hide_viewport = eff_hidden

            if ob.type == "MESH":
                has_active_mat = (not is_hidden) and mat_mode in ("wireframe", "wireframe_bbox", "emissive")
                if has_active_mat:
                    next_mat_override.add(name)
                    wf_mod = ob.modifiers.get("__wk_wireframe")
                    if mat_mode in ("wireframe", "wireframe_bbox"):
                        if wf_mod is None:
                            wf_mod = ob.modifiers.new(name="__wk_wireframe", type="WIREFRAME")
                            wf_mod.use_replace = True
                            wf_mod.use_even_offset = False
                        th_mm = matched_mat.get("thicknessMm")
                        if th_mm is not None and float(th_mm) > 0:
                            wf_mod.thickness = max(0.0008, min(0.05, float(th_mm) / 1000.0))
                        else:
                            wf_mod.thickness = max(0.002, min(0.014, mesh_diag.get(name, 0.5) * 0.006))
                        wf_mod.show_render = True
                        wf_mod.show_viewport = True
                        em = _get_or_create_emission_mat(
                            em_mat_cache, matched_mat.get("color") or "#58e6d9", matched_mat.get("opacity", 1.0)
                        )
                        ob.data.materials.clear()
                        ob.data.materials.append(em)
                    else:
                        if wf_mod is not None:
                            wf_mod.show_render = False
                            wf_mod.show_viewport = False
                        em = _get_or_create_emission_mat(
                            em_mat_cache,
                            matched_mat.get("color") or "#ffaa33",
                            1.0,
                            strength=float(matched_mat.get("intensity") if matched_mat.get("intensity") is not None else 3.5),
                        )
                        ob.data.materials.clear()
                        ob.data.materials.append(em)
                elif name in prev_mat_override:
                    wf_mod = ob.modifiers.get("__wk_wireframe")
                    if wf_mod is not None:
                        wf_mod.show_render = False
                        wf_mod.show_viewport = False
                    orig = base_materials.get(name)
                    if orig is not None and list(ob.data.materials) != orig:
                        ob.data.materials.clear()
                        for m in orig:
                            ob.data.materials.append(m)

            if matched_m is not None:
                next_moved.add(name)
                delta = _col_major_mm_to_blender_mat(matched_m)
                ob.matrix_world = delta @ rest_world[name]
            elif name in prev_moved:
                ob.matrix_world = rest_world[name]

        prev_moved = next_moved
        prev_hidden = next_hidden
        prev_mat_override = next_mat_override

        # Build crisp 12-strut bbox-cage meshes for actors targeted with style="bbox" or "wireframe_bbox"
        for c_idx, cage in enumerate(bbox_cages):
            if not isinstance(cage, dict) or not isinstance(cage.get("bboxMm"), dict):
                continue
            cage_mesh = _build_bbox_cage_mesh(
                f"__wk_cage_{idx}_{c_idx}",
                cage["bboxMm"],
                cage.get("thicknessMm"),
            )
            em = _get_or_create_emission_mat(
                em_mat_cache, cage.get("color") or "#58e6d9", cage.get("opacity", 1.0)
            )
            cage_mesh.materials.append(em)
            cage_ob = bpy.data.objects.new(f"__wk_cage_{idx}_{c_idx}", cage_mesh)
            scene.collection.objects.link(cage_ob)
            active_cage_objs.append(cage_ob)

        for ob in light_objs:
            base_e, base_c = base_lights[ob.name]
            ov = lights_ov.get(ob.name)
            if ov:
                ob.data.energy = max(0.0, base_e * float(ov.get("intensityScale", 1.0)))
                ch = ov.get("colorHex")
                if isinstance(ch, str):
                    rgb = _hex_to_linear_rgb(ch)
                    if rgb is not None:
                        ob.data.color = rgb
                else:
                    ob.data.color = base_c
            else:
                ob.data.energy = base_e
                ob.data.color = base_c

        cam_spec = fspec.get("camera") or {}
        eye_mm = cam_spec.get("eyeMm") or [2000.0, 2000.0, 1500.0]
        tgt_mm = cam_spec.get("targetMm") or [0.0, 0.0, 500.0]
        lens_mm = float(cam_spec.get("lensMm") or 35.0)

        eye = mathutils.Vector((eye_mm[0] / 1000.0, eye_mm[1] / 1000.0, eye_mm[2] / 1000.0))
        tgt = mathutils.Vector((tgt_mm[0] / 1000.0, tgt_mm[1] / 1000.0, tgt_mm[2] / 1000.0))
        dist = max((tgt - eye).length, 0.05)

        cam_data.lens = max(12.0, min(200.0, lens_mm))
        cam_data.clip_start = max(dist * 0.002, 0.001)
        cam_data.clip_end = max(dist * 30.0, 1000.0)
        dof_spec = cam_spec.get("dof")
        if isinstance(dof_spec, dict):
            cam_data.dof.use_dof = True
            cam_data.dof.focus_distance = max(0.01, float(dof_spec.get("focusDistanceMm") or (dist * 1000.0)) / 1000.0)
            cam_data.dof.aperture_fstop = max(0.7, min(32.0, float(dof_spec.get("fStop") or 4.0)))
        else:
            cam_data.dof.use_dof = False
        cam.location = eye
        direction = tgt - eye
        if direction.length < 1e-6:
            direction = mathutils.Vector((0.0, -1.0, 0.0))
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

        bpy.context.view_layer.update()

        fname = f"frame-{idx:05d}.png" if zero_pad else f"frame-{idx}.png"
        out_path = args.out_dir / fname
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        if renderer_name is None:
            try:
                import gpu as _gpu
                renderer_name = _gpu.platform.renderer_get() or None
            except Exception:
                renderer_name = None
        rendered_paths.append(str(out_path))
        if total_frames > 4:
            prog = {"progress": True, "done": len(rendered_paths), "total": total_frames}
            if renderer_name:
                prog["renderer"] = renderer_name
            sys.stderr.write(json.dumps(prog) + "\n")
            sys.stderr.flush()

    sheet_path = None
    if not skip_sheet:
        if len(rendered_paths) >= 2 or (len(rendered_paths) == 1 and safe_frame == "9:16"):
            sheet_path = _compose_contact_sheet(
                rendered_paths, args.out_dir / "contact-sheet.png", res_x, res_y, safe_frame=safe_frame
            )
        elif len(rendered_paths) == 1:
            sheet_path = rendered_paths[0]

    receipt = {
        "ok": True,
        "frames": rendered_paths if len(rendered_paths) <= 32 else [],
        "frameCount": len(rendered_paths),
        "contactSheet": sheet_path,
        "size": tile_size,
        "width": res_x,
        "height": res_y,
        "meshes": len(mesh_objs),
        "renderer": renderer_name,
    }
    print(json.dumps(receipt), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
