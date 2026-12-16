# sand3d sidecar — M0 receipt

Date: 2026-12-16 · Status: **pipeline verified end-to-end**

## Environment

| item | value |
|---|---|
| venv | `/home/hagbard/dev/dsh-sprue/sidecar/venv` (created with `uv venv --python 3.13`) |
| Python | CPython 3.13.13 (uv-managed, `~/.local/share/uv`) — system 3.12.3 has no pip and no bpy wheel; 3.13 works |
| bpy | 5.2.6 LTS (PyPI wheel, headless OK) |
| sand3d | 1.7.0 (source fingerprint `95c4850c75e76153`) |
| install cmd | `uv pip install --python venv/bin/python sand3d` (pulled bpy, numpy, attrs, cattrs, …) |

## Runner

`sidecar/runner.py` — stdlib + sand3d/bpy only.

**Exact invocation:**

```
/home/hagbard/dev/dsh-sprue/sidecar/venv/bin/python /home/hagbard/dev/dsh-sprue/sidecar/runner.py <program.py> -o <out.glb>
```

Execution path (as specified): `ast.parse` → AST guard → `bpy.ops.wm.read_factory_settings(use_empty=True)` → `exec(program, {})` → auto-call **first `FunctionDef` in source order** (must return the root object) → `s3d.export(root, out.glb)`.

- Guard: only `import sand3d` allowed (no `os`/`subprocess`/…); bans `eval/exec/compile/open/__import__/input` calls and `__dunder__` attribute access except `__version__`. Verified: `import os` program → exit 2, JSON error.
- Exit codes: 0 ok · 2 guard · 3 parse/build · 4 export · 5 usage.
- Prints one JSON receipt on stdout (versions, fingerprint, per-phase ms, GLB bytes). Blender INFO/Draco noise goes to stderr.

## Test programs & GLB outputs

| program | what | GLB | bytes | scene root | nodes | meshes |
|---|---|---|---|---|---|---|
| `tests/simple.py` | baseplate 60×40×4 + peg ⌀8×12 | `tests/simple.glb` | 4 920 | `simple` | baseplate, peg, simple | baseplate, peg |
| `tests/medium.py` | L-bracket, fused wall, 2 vertical ⌀6.5 holes + 1 horizontal ⌀8 hole through wall | `tests/medium.glb` | 10 920 | `bracket` | base, bracket | base (wall fused in) |
| `tests/multi.py` | 3 named `def` parts (plate/boss/pin) in one group | `tests/multi.glb` | 8 532 | `multi` | plate, boss, pin, multi | plate, boss, pin |

Verified deterministically with `node check_glb.mjs <files>` (12-byte header → JSON chunk → BIN chunk; full dump in `glb-inspection.json`). Generator: `Khronos glTF Blender I/O v5.2.42`.

### KEY QUESTION: do `def <part>():` names survive as GLB node names?

**No.** Node names come exclusively from the `name` argument of the solid verbs
(`s3d.box("plate", …)` → node `"plate"`). Evidence: `probe-naming.py` defines
`def zebra(): return s3d.box("ZebraBox", …)` → GLB node is **`ZebraBox`**, not
`zebra` (`probe-naming.glb`, inspected above). Nothing in sand3d hooks function
names (grep for `co_name`/`f_code` naming hooks: none). The runner's "first
FunctionDef" contract is about *which function gets called*, not naming — the
assembler `def main()` must call the part defs itself and name objects via verbs.

## Rebuild latency (bench.py, 5 runs each, full process spawn → GLB written)

| program | runs (ms) | **median (ms)** |
|---|---|---|
| simple.py | 420.7, 408.3, 430.6, 405.5, 407.3 | **408.3** |
| medium.py | 496.4, 472.9, 483.4, 476.7, 475.0 | **476.7** |
| multi.py | 409.9, 416.1, 408.0, 421.2, 404.1 | **409.9** |

Raw data: `bench-results.json`. Nearly all latency is fixed cost (Python+bpy
import ≈ 330 ms, factory reset, export); geometry adds ~0–70 ms. A persistent
worker process would cut per-build cost to <100 ms if the plugin ever needs it.

## Test images (for later vision smoke test)

Rendered with bpy itself (EEVEE engine, headless, white world background, sun
light, one camera). **Not viewed.** Sizes verified from PNG IHDR: all 512×512
(= 512·512 px, sides multiples of 32).

- `test-images/cube.png` (174 829 B)
- `test-images/sphere.png` (166 040 B)
- `test-images/cylinder.png` (167 360 B)

## API quirks for plugin devs

1. **Import name:** `import sand3d as s3d`; flat verbs `s3d.<verb>`. Units are
   **millimetres**; `s3d.export` scales to metres in the GLB automatically.
2. **Export:** `s3d.export(root, path)` — format by extension (`.glb`, also
   URDF/USDA/IFC/OBJ/STL). `colors="vertex"` optional for GLB. No `--factory-startup`
   flag needed; `bpy.ops.wm.read_factory_settings(use_empty=True)` in-process is enough.
3. **Naming:** object names come only from the verb's `name` arg (first positional
   for solids). `join(ob, *others)` fuses and **keeps ob's name, discards the
   others** (medium.glb: wall disappears into node "base"); `group(name, *children)`
   keeps every child named — use groups when part identity must survive.
4. **Solids start at Z=0** (centred in X/Y); `s3d.at(ob, x=, y=, z=, rx=…)` places.
   `s3d.hole(ob, d, on=…)` takes points `(x, y)` (axis down −Z) or `s3d.Frame(origin, normal)`
   for arbitrary axes; `cbore=`/`csk=` supported.
5. **The program's first FunctionDef must return the root** — runner exports its
   return value; `None` → build error (exit 3). Programs with multiple part defs
   need an assembler `def main()` defined first (source order).
6. **bpy 5.2 headless stderr noise:** `ERROR Draco/MeshOptimizer … library could not
   be found` + glTF INFO lines are benign (GLB compression extensions unavailable;
   output is uncompressed GLB). Don't treat stderr as failure — use the JSON receipt
   on stdout and the exit code.
7. **bpy 5.2 engine name:** `BLENDER_EEVEE_NEXT` does not exist; the engine id is
   `BLENDER_EEVEE` (falls back to WORKBENCH/CYCLES otherwise — see render_test_images.py).
8. System Python 3.12.3 is a dead end (no pip module, no bpy cp312 wheel in the
   sand3d dep set); use the uv-managed 3.13 venv as-is.