#!/usr/bin/env python3
"""Render four above-ground canonical studio views (A/B/C/D) of a .glb/.stl.
Stdlib + bpy only; stdout JSON receipt.

Canonical angles (all above-ground so ground/diorama scenes never waste views below floor):
    A: az  45° el +30°  (front-right 3/4)    B: az 225° el +30°  (back-left 3/4)
    C: az 135° el +15°  (front-left low)     D: az 315° el +60°  (high overview)

Usage:
    python render-views.py <input.glb|input.stl> --out-dir DIR [--size 512]
"""
import argparse
import json
import math
import pathlib
import sys

CANON = [("A", 45.0, 30.0), ("B", 225.0, 30.0), ("C", 135.0, 15.0), ("D", 315.0, 60.0)]


def main(argv):
    ap = argparse.ArgumentParser(description="Render 4 canonical views of a mesh.")
    ap.add_argument("input", type=pathlib.Path)
    ap.add_argument("--out-dir", type=pathlib.Path, required=True)
    ap.add_argument("--size", type=int, default=512)
    ap.add_argument("--lighting", choices=("auto", "studio"), default="auto")
    args = ap.parse_args(argv)

    if not args.input.exists():
        print(json.dumps({"ok": False, "error": f"input not found: {args.input}"}))
        return 5
    suffix = args.input.suffix.lower()
    if suffix not in (".glb", ".gltf", ".stl"):
        print(json.dumps({"ok": False, "error": f"unsupported input type {suffix}"}))
        return 5

    import bpy
    import mathutils

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    if suffix in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(args.input))
    else:
        bpy.ops.wm.stl_import(filepath=str(args.input))

    # world-space bbox over all mesh objects
    mins = [1e18] * 3
    maxs = [-1e18] * 3
    mesh_count = 0
    for ob in bpy.data.objects:
        if ob.type != "MESH":
            continue
        mesh_count += 1
        for corner in ob.bound_box:
            wc = ob.matrix_world @ mathutils.Vector(corner)
            for i in range(3):
                mins[i] = min(mins[i], wc[i])
                maxs[i] = max(maxs[i], wc[i])
    if mesh_count == 0:
        print(json.dumps({"ok": False, "error": "no mesh objects in input"}))
        return 3

    center = mathutils.Vector([(mins[i] + maxs[i]) / 2 for i in range(3)])
    diag = mathutils.Vector([maxs[i] - mins[i] for i in range(3)]).length
    radius = diag * 1.6 + 1e-6

    # Lighting parity (F1a): honor imported GLB punctual lights in `auto` mode
    # instead of unconditionally stacking a fixed Sun(3.0) over them.
    imported_lights = [ob for ob in bpy.data.objects if ob.type == "LIGHT"]
    has_scene_sun = any(ob.data.type == "SUN" for ob in imported_lights)
    has_scene_lights = len(imported_lights) > 0

    if args.lighting == "studio":
        for ob in imported_lights:
            ob.hide_render = True
        has_scene_sun = False
        has_scene_lights = False
    else:
        # Clamp raw physical noon lux (e.g. 100_000) to Blender studio-safe range
        for ob in imported_lights:
            if ob.data.type == "SUN" and ob.data.energy > 6.0:
                ob.data.energy = min(5.0, 3.0 + math.log10(ob.data.energy / 6.0 + 1.0) * 0.6)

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

    scene.render.engine = "BLENDER_EEVEE"  # 5.2 id; BLENDER_EEVEE_NEXT does not exist
    scene.render.resolution_x = args.size
    scene.render.resolution_y = args.size
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False

    args.out_dir.mkdir(parents=True, exist_ok=True)
    views = []
    for label, az_deg, el_deg in CANON:
        az = math.radians(az_deg)
        el = math.radians(el_deg)
        loc = center + mathutils.Vector((
            radius * math.cos(el) * math.cos(az),
            radius * math.cos(el) * math.sin(az),
            radius * math.sin(el),
        ))
        cam_data = bpy.data.cameras.new(f"Cam{label}")
        cam_data.clip_start = max(diag * 0.002, 0.001)
        cam_data.clip_end = max(diag * 20.0, 1000.0)
        cam = bpy.data.objects.new(f"Cam{label}", cam_data)
        scene.collection.objects.link(cam)
        cam.location = loc
        direction = center - loc
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.camera = cam

        out_path = args.out_dir / f"view-{label}.png"
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
        views.append(str(out_path))

    print(json.dumps({
        "ok": True,
        "views": views,
        "size": args.size,
        "center": [round(v, 4) for v in center],
        "diag": round(diag, 4),
        "meshes": mesh_count,
    }))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))