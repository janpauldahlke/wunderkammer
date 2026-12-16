#!/usr/bin/env python3
"""Render 3 small synthetic test images (cube / sphere / cylinder) on a white
background with bpy itself, for a later vision smoke test against a local model.

512x512 (w*h = 512*512, sides multiples of 32). Images are written to
test-images/ and are NOT viewed here.

Usage: python render_test_images.py
"""
import pathlib

import bpy
from mathutils import Vector

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "test-images"
OUT.mkdir(exist_ok=True)

SIZE = 512  # 512x512, multiple of 32


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def white_world(scene):
    world = bpy.data.worlds.new("World")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (1.0, 1.0, 1.0, 1.0)  # white
    bg.inputs[1].default_value = 1.0
    scene.world = world


def add_sun(scene):
    light_data = bpy.data.lights.new("Sun", type="SUN")
    light_data.energy = 3.0
    light = bpy.data.objects.new("Sun", light_data)
    scene.collection.objects.link(light)
    light.location = (2, -2, 4)
    light.rotation_euler = (Vector((0, 0, 0)) - Vector(light.location)).to_track_quat("-Z", "Y").to_euler()


def add_camera(scene):
    cam_data = bpy.data.cameras.new("Cam")
    cam = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam)
    cam.location = (1.6, -1.6, 1.1)
    cam.rotation_euler = (Vector((0, 0, 0.3)) - Vector(cam.location)).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam


def pick_engine(scene):
    for engine in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE", "BLENDER_WORKBENCH", "CYCLES"):
        try:
            scene.render.engine = engine
            return engine
        except TypeError:
            continue
    return scene.render.engine


def render(name, add_object):
    reset()
    scene = bpy.context.scene
    white_world(scene)
    add_sun(scene)
    add_camera(scene)
    add_object()
    engine = pick_engine(scene)
    if engine == "CYCLES":
        scene.cycles.samples = 32
        scene.cycles.device = "CPU"
    scene.render.resolution_x = SIZE
    scene.render.resolution_y = SIZE
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False  # white background stays
    path = OUT / f"{name}.png"
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    print(f"{name}: engine={engine} path={path} bytes={path.stat().st_size}")


def cube():
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0, 0, 0.5))


def sphere():
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=(0, 0, 0.5))


def cylinder():
    bpy.ops.mesh.primitive_cylinder_add(radius=0.4, depth=1.0, location=(0, 0, 0.5))


if __name__ == "__main__":
    render("cube", cube)
    render("sphere", sphere)
    render("cylinder", cylinder)