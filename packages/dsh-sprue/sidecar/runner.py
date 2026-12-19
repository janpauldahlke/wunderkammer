#!/usr/bin/env python3
"""sand3d sidecar runner — compiles one Sand3D Python program into a GLB.

Usage:
    python runner.py <program.py> [-o out.glb]

Verified reference execution path:
    1. ast.parse(program)                      — syntax gate
    2. AST guard                               — imports restricted to sand3d,
                                                 no eval/exec/open/__import__,
                                                 no dangerous dunder access
    3. bpy.ops.wm.read_factory_settings(use_empty=True)
    4. exec(program, {})
    5. auto-call the first FunctionDef found in the program (source order)
    6. sand3d.export(root, out.glb)

Stdlib + sand3d/bpy only. Prints one JSON receipt on stdout; diagnostics on
stderr. Exit codes: 0 ok, 2 guard rejected, 3 build error, 4 export error,
5 usage error.
"""
import ast
import json
import pathlib
import sys
import time
import traceback

_T0 = time.perf_counter()

ALLOWED_IMPORTS = {"sand3d", "numpy", "math", "random"}  # pure math/RNG; numpy + random seeded to 0 in main()
BANNED_CALLS = {"eval", "exec", "compile", "__import__", "open", "input"}
ALLOWED_DUNDER_ATTRS = {"__version__"}  # e.g. s3d.__version__ is fine


class GuardRejected(Exception):
    pass


class BuildError(Exception):
    pass


def guard(tree: ast.AST) -> None:
    """Reject anything that is not a plain Sand3D program."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root not in ALLOWED_IMPORTS:
                    raise GuardRejected(f"line {node.lineno}: import of {alias.name!r} is not allowed")
        elif isinstance(node, ast.ImportFrom):
            root = (node.module or "").split(".")[0]
            if root not in ALLOWED_IMPORTS:
                raise GuardRejected(f"line {node.lineno}: from-import of {node.module!r} is not allowed")
        elif isinstance(node, ast.Call):
            f = node.func
            name = f.id if isinstance(f, ast.Name) else None
            if name in BANNED_CALLS:
                raise GuardRejected(f"line {node.lineno}: call to {name}() is not allowed")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("__") and node.attr not in ALLOWED_DUNDER_ATTRS:
                raise GuardRejected(f"line {node.lineno}: access to {node.attr} is not allowed")


def first_function_def(tree: ast.AST):
    """First FunctionDef in source order (module body first, then nested)."""
    def walk(body):
        for node in body:
            if isinstance(node, ast.FunctionDef):
                return node
            for field in ("body", "orelse", "finalbody"):
                children = getattr(node, field, None)
                if isinstance(children, list):
                    found = walk(children)
                    if found is not None:
                        return found
            for handler in getattr(node, "handlers", []):
                found = walk(handler.body)
                if found is not None:
                    return found
        return None

    return walk(tree.body)


def _is_zero_arg_callable(fn: ast.FunctionDef) -> bool:
    """True when fn() can be called with zero arguments (all params have defaults)."""
    a = fn.args
    required_pos = len(a.posonlyargs) + len(a.args) - len(a.defaults)
    required_kw = sum(1 for d in a.kw_defaults if d is None)
    return required_pos <= 0 and required_kw == 0


def resolve_entry_def(tree: ast.AST):
    """Resolve the root entry FunctionDef by priority:
    1. top-level `def scene()`
    2. top-level `def main()`
    3. first zero-arg-callable top-level FunctionDef (all params have defaults)
    4. fallback: first FunctionDef in source order (for explicit error reporting)
    """
    top_defs = [n for n in getattr(tree, "body", []) if isinstance(n, ast.FunctionDef)]
    for preferred in ("scene", "main"):
        for fn in top_defs:
            if fn.name == preferred:
                return fn
    for fn in top_defs:
        if _is_zero_arg_callable(fn):
            return fn
    return first_function_def(tree)


def _program_frame(exc: BaseException, program_path: pathlib.Path) -> dict:
    """Return deepest traceback frame belonging to program.py ({line, def})."""
    target = str(program_path)
    frames = traceback.extract_tb(exc.__traceback__)
    hit = None
    for f in frames:
        if f.filename == target or pathlib.Path(f.filename).name == program_path.name:
            hit = f
    if hit is None:
        return {}
    out: dict = {}
    if hit.lineno is not None:
        out["line"] = hit.lineno
    if hit.name and hit.name != "<module>":
        out["def"] = hit.name
    return out


def main(argv: list[str]) -> int:
    import argparse

    ap = argparse.ArgumentParser(description="Build a Sand3D program into a GLB.")
    ap.add_argument("program", type=pathlib.Path)
    ap.add_argument("-o", "--out", type=pathlib.Path, default=None,
                    help="output GLB path (default: <program stem>.glb next to the program)")
    ap.add_argument("--seed", type=int, default=0,
                    help="explicit RNG seed for deterministic random/numpy execution (default: 0)")
    args = ap.parse_args(argv)

    program_path = args.program
    out_path = args.out or program_path.with_suffix(".glb")

    source = program_path.read_text(encoding="utf-8")

    # 1. syntax gate
    try:
        tree = ast.parse(source, filename=str(program_path))
    except SyntaxError as e:
        payload: dict = {"ok": False, "stage": "parse", "error": str(e)}
        if e.lineno is not None:
            payload["line"] = e.lineno
        print(json.dumps(payload))
        return 3

    # 2. guard
    try:
        guard(tree)
    except GuardRejected as e:
        print(json.dumps({"ok": False, "stage": "guard", "error": str(e)}))
        return 2

    # 3. factory-empty scene
    import bpy
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # 4. exec the program (sand3d/numpy/math/random allowed; RNGs seeded from
    #    explicit --seed arg so rebuilds are deterministic by contract)
    namespace: dict = {}
    import random as _random
    _random.seed(args.seed)
    try:
        import numpy as _np
        _np.random.seed(args.seed)
    except ImportError:  # venv ships numpy; belt-and-braces only
        pass
    try:
        exec(compile(tree, str(program_path), "exec"), namespace)
    except Exception as e:  # noqa: BLE001 - sidecar must report, never crash silently
        loc = _program_frame(e, program_path)
        where = f" (line {loc['line']})" if "line" in loc else ""
        print(json.dumps({"ok": False, "stage": "exec", "error": f"{type(e).__name__}: {e}{where}", **loc}))
        return 3
    t_exec_done = time.perf_counter()

    # 5. auto-call the resolved root entry FunctionDef
    func = resolve_entry_def(tree)
    if func is None:
        print(json.dumps({"ok": False, "stage": "build",
                          "error": "no FunctionDef found in program; define a zero-arg entry function (e.g. def scene():) returning the root object"}))
        return 3
    if not _is_zero_arg_callable(func):
        print(json.dumps({"ok": False, "stage": "build",
                          "error": f"{func.name}() requires arguments; runner expects a zero-arg entry function (e.g. def scene(): or def main():) returning the root object"}))
        return 3
    try:
        root = namespace[func.name]()
    except Exception as e:  # noqa: BLE001
        loc = _program_frame(e, program_path)
        fn_label = loc.get("def", func.name)
        where = f" in {fn_label}() (line {loc['line']})" if "line" in loc else f" in {fn_label}()"
        print(json.dumps({"ok": False, "stage": "build", "error": f"{type(e).__name__}: {e}{where}", **loc}))
        return 3
    if root is None:
        print(json.dumps({"ok": False, "stage": "build",
                          "error": f"{func.name}() returned None; the entry function must return the root object"}))
        return 3
    t_build_done = time.perf_counter()

    # 6. export GLB (sand3d.export scales mm -> m and writes by extension)
    import sand3d as s3d
    try:
        s3d.export(root, str(out_path))
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "stage": "export", "error": f"{type(e).__name__}: {e}"}))
        return 4

    receipt = {
        "ok": True,
        "program": str(program_path),
        "function": func.name,
        "glb": str(out_path),
        "bytes": out_path.stat().st_size,
        "versions": {
            "python": sys.version.split()[0],
            "bpy": bpy.app.version_string,
            "sand3d": s3d.__version__,
            "sand3d_fingerprint": s3d.fingerprint(),
        },
        "ms": {
            "parse_guard_exec": round((t_exec_done - _T0) * 1000, 1),
            "build": round((t_build_done - t_exec_done) * 1000, 1),
            "total": round((time.perf_counter() - _T0) * 1000, 1),
        },
    }
    print(json.dumps(receipt))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))