#!/usr/bin/env python3
"""dsh-sprue sidecar — mesh format converter (headless bpy).

Usage:
    python export-mesh.py <input.glb|input.stl> --format stl|obj --out <path>

Converts the current build asset to another mesh format. Same receipt/exit
law as runner.py: one JSON receipt on stdout ({ok, out, bytes, format} or
{ok: false, stage, error}); exit 0 ok / 3 import failure / 4 export failure /
5 usage. Stderr is benign Blender noise — never judge by stderr.
"""
from __future__ import annotations

import argparse
import json
import sys
import traceback
from pathlib import Path

EXIT_CODES = {"parse": 3, "exec": 3, "import": 3, "build": 3, "export": 4, "usage": 5}


def _fail(stage: str, error: str) -> int:
    print(json.dumps({"ok": False, "stage": stage, "error": error}))
    return EXIT_CODES.get(stage, 3)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", help="path to a .glb or .stl file")
    ap.add_argument("--format", required=True, choices=["stl", "obj"], help="target mesh format")
    ap.add_argument("--out", required=True, help="output file path")
    args = ap.parse_args()

    inp = Path(args.input)
    out = Path(args.out)
    if not inp.exists():
        return _fail("import", f"input not found: {inp}")
    out.parent.mkdir(parents=True, exist_ok=True)

    try:
        import bpy  # type: ignore[import-not-found]
    except Exception as exc:  # pragma: no cover - environment failure
        return _fail("exec", f"bpy import failed: {exc}")

    # H1 (review 2026-12-16): importing bpy starts with Blender's DEFAULT scene
    # (Cube + Camera + Light) — without an empty-scene reset the default Cube
    # rides along in every export as an extra mesh object.
    bpy.ops.wm.read_factory_settings(use_empty=True)

    try:
        suffix = inp.suffix.lower()
        if suffix == ".glb":
            bpy.ops.import_scene.gltf(filepath=str(inp))
        elif suffix == ".stl":
            try:
                bpy.ops.wm.stl_import(filepath=str(inp))
            except AttributeError:  # Blender < 4.2
                bpy.ops.import_mesh.stl(filepath=str(inp))
        else:
            return _fail("import", f"unsupported input format: {suffix or '(none)'}")
    except Exception:
        return _fail("import", traceback.format_exc(limit=3))

    meshes = [ob for ob in bpy.data.objects if ob.type == "MESH"]
    if not meshes:
        return _fail("import", "no mesh objects in input")

    # H1 (review 2026-12-16): units. sand3d writes .glb in METRES, but STL/OBJ
    # consumers read MILLIMETRES — a 60 mm part exported at scale 1.0 comes out
    # as 0.06 units (0.06 mm in every slicer). Scale imported GLB meshes ×1000
    # so exports are true mm. STL inputs are already raw mm (project convention)
    # → scale 1. Object transforms are baked by both exporters, so this works
    # regardless of per-version global_scale parameter availability.
    scale = 1000.0 if suffix == ".glb" else 1.0
    if scale != 1.0:
        for ob in meshes:
            ob.scale = (ob.scale[0] * scale, ob.scale[1] * scale, ob.scale[2] * scale)

    try:
        bpy.ops.object.select_all(action="SELECT")
        if args.format == "stl":
            try:
                bpy.ops.wm.stl_export(
                    filepath=str(out), export_selected_objects=True, apply_modifiers=True
                )
            except AttributeError:  # Blender < 4.2
                bpy.ops.export_mesh.stl(filepath=str(out), use_selection=True)
        else:
            try:
                bpy.ops.wm.obj_export(
                    filepath=str(out), export_selected_objects=True, apply_modifiers=True
                )
            except AttributeError:  # Blender < 4.2
                bpy.ops.export_mesh.obj(filepath=str(out), use_selection=True)
    except Exception:
        return _fail("export", traceback.format_exc(limit=3))

    if not out.exists() or out.stat().st_size == 0:
        return _fail("export", f"output missing/empty after export: {out}")

    print(
        json.dumps(
            {
                "ok": True,
                "out": str(out),
                "bytes": out.stat().st_size,
                "format": args.format,
                "meshes": len(meshes),
                "scale": scale,
                "unit": "mm",
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())