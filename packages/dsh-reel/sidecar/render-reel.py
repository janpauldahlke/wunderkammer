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

    if scene.world is None:
        scene.world = bpy.data.worlds.new("World")
    world = scene.world
    bg = world.node_tree.nodes.get("Background") if world.node_tree is not None else None
    if bg is not None:
        if has_scene_lights:
            bg.inputs[0].default_value = (0.72, 0.76, 0.82, 1.0)
            bg.inputs[1].default_value = 0.45
        else:
            bg.inputs[0].default_value = (0.88, 0.90, 0.93, 1.0)
            bg.inputs[1].default_value = 0.75

    if not has_scene_sun:
        sun_data = bpy.data.lights.new("StudioSun", type="SUN")
        sun_data.energy = 1.2 if has_scene_lights else 2.5
        sun = bpy.data.objects.new("StudioSun", sun_data)
        scene.collection.objects.link(sun)
        sun.rotation_euler = (math.radians(50.0), 0.0, math.radians(30.0))

    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = tile_size
    scene.render.resolution_y = tile_size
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

        out_path = args.out_dir / f"frame-{idx}.png"
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        rendered_paths.append(str(out_path))

    sheet_path = None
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
                "meshes": len(mesh_objs),
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
