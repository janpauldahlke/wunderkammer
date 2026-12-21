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


GENERIC_ROOTS = {"scene", "root", "world", "stage"}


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

    spec = bg_spec if isinstance(bg_spec, dict) else {}
    mode = str(spec.get("mode") or "grid").lower()
    strength = float(spec.get("strength") or 1.0)
    strength = max(0.1, min(4.0, strength))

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
        links.new(sky.outputs["Color"], bg_node.inputs["Color"])
        return

    if mode == "gradient":
        top_rgb = _hex_to_linear_rgb(str(spec.get("topColor") or "#1b2b4a")) or (0.02, 0.04, 0.09)
        hor_rgb = _hex_to_linear_rgb(str(spec.get("horizonColor") or "#d49a6a")) or (0.65, 0.33, 0.14)
        bot_rgb = _hex_to_linear_rgb(str(spec.get("bottomColor") or "#1a1c22")) or (0.015, 0.018, 0.024)

        tc = nodes.new("ShaderNodeTexCoord")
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

        links.new(tc.outputs["Generated"], sep.inputs["Vector"])
        links.new(sep.outputs["Z"], mr.inputs["Value"])
        links.new(mr.outputs["Result"], ramp.inputs["Fac"])

        color_out = ramp.outputs["Color"]

        if spec.get("stars"):
            vor = nodes.new("ShaderNodeTexVoronoi")
            vor.feature = "F1"
            vor.inputs["Scale"].default_value = 210.0
            star_ramp = nodes.new("ShaderNodeValToRGB")
            se = star_ramp.color_ramp.elements
            se[0].position = 0.0
            se[0].color = (1.0, 0.98, 0.94, 1.0)
            se[1].position = 0.052
            se[1].color = (0.0, 0.0, 0.0, 1.0)

            mask = nodes.new("ShaderNodeMapRange")
            mask.clamp = True
            mask.inputs["From Min"].default_value = 0.08
            mask.inputs["From Max"].default_value = 0.28
            mask.inputs["To Min"].default_value = 0.0
            mask.inputs["To Max"].default_value = 0.9

            links.new(tc.outputs["Generated"], vor.inputs["Vector"])
            links.new(vor.outputs["Distance"], star_ramp.inputs["Fac"])
            links.new(sep.outputs["Z"], mask.inputs["Value"])

            try:
                mix = nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                mix.blend_type = "ADD"
                links.new(mask.outputs["Result"], mix.inputs["Factor"])
                links.new(color_out, mix.inputs["A"])
                links.new(star_ramp.outputs["Color"], mix.inputs["B"])
                color_out = mix.outputs["Result"]
            except Exception:
                mix = nodes.new("ShaderNodeMixRGB")
                mix.blend_type = "ADD"
                links.new(mask.outputs["Result"], mix.inputs["Fac"])
                links.new(color_out, mix.inputs["Color1"])
                links.new(star_ramp.outputs["Color"], mix.inputs["Color2"])
                color_out = mix.outputs["Color"]

        links.new(color_out, bg_node.inputs["Color"])
        bg_node.inputs["Strength"].default_value = strength * (0.65 if has_scene_lights else 0.9)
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


def _compose_contact_sheet(frame_paths, out_path, tile_size):
    """Stitch rendered PNGs into a grid contact sheet using bpy.data.images + numpy."""
    import bpy
    import numpy as np

    n = len(frame_paths)
    if n == 0:
        return None
    cols = 1 if n == 1 else (2 if n <= 4 else 3)
    rows = int(math.ceil(n / cols))
    gap = 6
    out_w = cols * tile_size + (cols - 1) * gap
    out_h = rows * tile_size + (rows - 1) * gap

    canvas = np.zeros((out_h, out_w, 4), dtype=np.float32)
    canvas[:, :, 0] = 0.08
    canvas[:, :, 1] = 0.09
    canvas[:, :, 2] = 0.11
    canvas[:, :, 3] = 1.0

    for idx, fp in enumerate(frame_paths):
        img = bpy.data.images.load(str(fp))
        try:
            w, h = img.size[0], img.size[1]
            arr = np.array(img.pixels[:], dtype=np.float32).reshape((h, w, 4))
            r = idx // cols
            c = idx % cols
            # Blender image origin is bottom-left: row 0 sits at the top of the sheet
            y0 = (rows - 1 - r) * (tile_size + gap)
            x0 = c * (tile_size + gap)
            h_copy = min(h, tile_size)
            w_copy = min(w, tile_size)
            canvas[y0 : y0 + h_copy, x0 : x0 + w_copy, :] = arr[:h_copy, :w_copy, :]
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
    frames_spec = plan.get("frames") or []
    if not frames_spec:
        print(json.dumps({"ok": False, "stage": "render", "error": "render plan has no frames"}))
        return 5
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
    mesh_objs = []
    light_objs = []

    for ob in list(bpy.data.objects):
        if ob.type in ("MESH", "LIGHT"):
            rest_world[ob.name] = ob.matrix_world.copy()
            lookup_keys[ob.name] = _build_ancestor_paths(ob)
            if ob.type == "MESH":
                mesh_objs.append(ob)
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

    # Lighting parity with render-views.py
    has_scene_sun = any(ob.data.type == "SUN" for ob in light_objs)
    has_scene_lights = len(light_objs) > 0
    for ob in light_objs:
        if ob.data.type == "SUN" and ob.data.energy > 6.0:
            ob.data.energy = min(5.0, 3.0 + math.log10(ob.data.energy / 6.0 + 1.0) * 0.6)
            base_lights[ob.name] = (ob.data.energy, tuple(ob.data.color))

    bg_spec = plan.get("background") if isinstance(plan.get("background"), dict) else None
    _apply_world_background(scene, bg_spec, has_scene_lights)

    if not has_scene_sun:
        sun_data = bpy.data.lights.new("StudioSun", type="SUN")
        sun_data.energy = 1.2 if has_scene_lights else 2.5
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

    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False

    cam_data = bpy.data.cameras.new("ReelPreviewCam")
    cam_data.sensor_fit = "VERTICAL"
    cam_data.sensor_height = 24.0
    cam = bpy.data.objects.new("ReelPreviewCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam

    args.out_dir.mkdir(parents=True, exist_ok=True)
    rendered_paths = []

    for fspec in frames_spec:
        idx = int(fspec.get("index", len(rendered_paths)))
        transforms = fspec.get("transforms") or {}
        hidden = set(fspec.get("hidden") or [])
        lights_ov = fspec.get("lights") or {}

        # Apply exact FK world delta matrix & swap visibility to every mesh & light
        for ob in mesh_objs + light_objs:
            rw = rest_world[ob.name]
            matched_m = None
            is_hidden = False
            for k in lookup_keys[ob.name]:
                if k in hidden:
                    is_hidden = True
                if matched_m is None and k in transforms:
                    matched_m = transforms[k]
            ob.hide_render = is_hidden
            ob.hide_viewport = is_hidden
            if matched_m is not None:
                delta = _col_major_mm_to_blender_mat(matched_m)
                ob.matrix_world = delta @ rw
            else:
                ob.matrix_world = rw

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
        rendered_paths.append(str(out_path))
        if len(frames_spec) > 4:
            sys.stderr.write(json.dumps({"progress": True, "done": len(rendered_paths), "total": len(frames_spec)}) + "\n")
            sys.stderr.flush()

    sheet_path = None
    if not skip_sheet:
        if len(rendered_paths) >= 2:
            sheet_path = _compose_contact_sheet(
                rendered_paths, args.out_dir / "contact-sheet.png", tile_size
            )
        elif len(rendered_paths) == 1:
            sheet_path = rendered_paths[0]

    print(
        json.dumps(
            {
                "ok": True,
                "frames": rendered_paths,
                "contactSheet": sheet_path,
                "size": tile_size,
                "width": res_x,
                "height": res_y,
                "meshes": len(mesh_objs),
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
