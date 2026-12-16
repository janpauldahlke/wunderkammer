# `dsh-sprue` — Independent Architecture Review & Consolidation Plan

**Date:** 2026-12-16  
**Baseline reviewed:** `main` (`3393a62`) + uncommitted local WIP (5 slices: `-0` fix & lights, `no-store`, `numpy` whitelist/seed, Slice B zoom, Slice 2 `sprue_pilot`)  
**Test health at review:** `138/138` unit tests passing, conformance gate OK (`sprueTools=12, httpRoutes=9`)

---

## 1. Executive Verdict

The MVP works remarkably well because the core architectural boundaries were chosen cleanly from day one:

- **Source-code-first 3D:** `program.py` is truth; `.glb` is a deterministic build artifact; `revs/rev-NNN.py` gives append-only undo.
- **3-face separation:** hermetic pure core (`src/core/`), thin Cordis host (`src/host/`), self-contained browser client (`src/client/`, `three` inlined, zero CSS sidecars), and an opaque Python subprocess sidecar (`sidecar/`).
- **The Two Laws:** Axis Law (`glTF(x,y,z) ↔ sand3d(x,-z,y)`) and Naming Law (GLB node names resolve back to verb `name=` args and their enclosing `def`) are pinned in core with unit tests.
- **Product instincts:** Rejecting persistent surface rasters, decoupling stage clicks from chat via the Selection Pill, and separating `draftProvider` from `pilotProvider` are all durable decisions worth protecting.

What follows is a prioritized triage of real bugs, structural debt, and repo hygiene items to fix as we consolidate.

---

## 2. Sorted Bug & Error Triage (HIGH / MEDIUM / LOW)

### HIGH — Immediate Bugs & Broken Contracts (Operator-Approved Scope)

> **Operator triage (2026-12-16):** Fix **H1, H2, H5, H6, H7** now. **H3** (1 km clip_end) skipped/deferred (stress test only). **H4** (sidecar tarball packaging + boxed `uv` runtime) deferred to **Medium backlog**.

| # | Area | Finding & Verified Root Cause | Recommended Fix |
|---|---|---|---|
| **H1** | `sidecar/export-mesh.py:41-80` | **STL & OBJ exports include Blender's default 2 m Cube and are 1000× too small.** `export-mesh.py` never calls `bpy.ops.wm.read_factory_settings(use_empty=True)` (verified: importing `bpy` starts with `Cube`, `Camera`, `Light`, and line 65 selects all objects). Worse, `sand3d.export()` writes `.glb` in **metres**, so exporting `.stl` at default `global_scale=1.0` outputs a 60 mm part as `0.06` STL units (0.06 mm in every slicer). | Call `bpy.ops.wm.read_factory_settings(use_empty=True)` before import; pass `global_scale=1000.0` when converting metric `.glb` → `.stl`/`.obj` (or export directly via `sand3d` when `program.py` exists). Add a live test checking exported STL/OBJ mesh count and mm bbox. |
| **H2** | `src/client/viewer.ts:284-324` | **Camera framing, zoom clamp, and floor grid assume millimetres, but GLB is in metres.** `frameCamera()` floors `maxDim` at `10` (L303) and sets `minDistance = Math.max(maxDim * 0.03, 10)` (L313). On a 0.9 m chair or 0.06 m bracket, the camera frames as if the object were **10 metres tall** (~20.5 m away) and **blocks zooming closer than 10 metres**. `buildGrid()` (L288–291) renders a 50 m grid with 10 m cells instead of 10 mm cells. | Make stage units consistent (e.g., scale imported STL by `0.001` so the entire Three.js stage is metric, or make `frameCamera`/`buildGrid` unit-aware with `0.01` m floors for GLB). Update `[sprue:ctrl]` debug logs to report true units. |
| **H5** | `src/client/SpruePane.tsx:187-196`, `src/host/service.ts:649-650` | **`sprue_import` does not refresh the live viewer.** `SpruePane` reloads the GLB only when `${next.rev}:${next.buildKind}` changes, but `importMesh()` writes `asset.glb` without bumping `rev`. Replacing a GLB with an imported GLB leaves the stale model on screen until hard reload. | Include a `buildStamp` (`${mtimeMs}:${size}` of the active asset) in `/api/sprue/state` and key `SpruePane`'s reload check on `${next.rev}:${next.buildKind}:${next.buildStamp}`. |
| **H6** | `src/core/pilot.ts:66-89`, `src/host/service.ts:347-360` | **`sprue_pilot` asks the VLM for `contextPart` without ever sending part names or bboxes — and doesn't validate returned `contextPart`.** `buildPilotMessages()` sends only `rev` and `partCount`. Any VLM (especially smaller 7B–12B) has to guess or hallucinate `contextPart`. | Catch both sides in `sprue_pilot`: (1) pass compact `parts` (`name` + mm size) & `lights` manifest into `PilotRequest`; (2) validate returned `contextPart` against `resolvePartContext()` and surface `contextPartValid` + `validParts` when a VLM hallucinates a name. |
| **H7** | `src/core/store.ts:104-114` | **2-click Undo ping-pong bug.** `undo()` calls `restoreRev(meta.rev - 1)`, which saves the restored source as `meta.rev + 1`. Clicking Undo a second time restores `meta.rev - 1` (the state you just undid!), ping-ponging forever between the last 2 states. | Fix undo/redo pointer semantics (real `undo`/`redo` stack + monotonic `meta.rev += 1`). Keep retention cadence (window size vs. every-Nth checkpoint vs. explicit landmarks) configurable so real studio use teaches the right interval. |

*(Deferred from HIGH per operator triage: **H4** sidecar packaging/boxed runtime → **MEDIUM backlog**; **H3** 1 km `render-views.py` `clip_end` → **LOW / stress-test**.)*

---

### MEDIUM — Visible UX Bugs, Concurrency & Scalability Debt

| # | Area | Finding & Verified Root Cause | Recommended Fix |
|---|---|---|---|
| **M1** | `src/host/index.ts:421-435`, `src/client/SpruePane.tsx:190-195,351` | **Imported `.stl` disappears on page refresh.** No `/api/sprue/stl` (or unified `/api/sprue/asset`) route exists; `SpruePane` only displays STL from the in-memory `File` buffer at upload time. | Add `GET /api/sprue/asset` (or `/api/sprue/stl`) serving `asset.glb` / `asset.stl` with proper MIME type and load it in `SpruePane` when `buildKind === 'stl'`. |
| **M2** | `src/client/viewer.ts:535-572` | **Viewer emissive clobbering & broken `highlightByName` for grouped GLB nodes.** `applyEmissive()` sets `emissive` to `0x000000` on clear (destroying authored emissives like the sun sphere) and mutates shared GLTF materials in place. `highlightByName()` checks `m.name === name \|\| obj.name === name` (`m === obj`) instead of walking `node.parent` like `handlePick()` does. | Clone or snapshot per-mesh original emissive values on load; share a `resolvePartName(node)` helper between `handlePick` and `highlightByName`. |
| **M3** | `src/host/index.ts:469-492`, `src/host/service.ts:685-724` | **Browser `Export…` pollutes `<cwd>/sprue-exports/` and PNG download returns only `view-A.png`.** Also `exportMesh()` uses synchronous `mkdirSync`/`writeFileSync` inside an async handler. | Switch `exportMesh()` to `fs/promises`; for HTTP download routes, export into a temp dir and clean up (leaving `exportDir` strictly for explicit `sprue_export` disk writes); consider a 2×2 contact sheet or zip for PNG downloads. |
| **M4** | `src/core/store.ts:66-78`, `src/host/service.ts:471-508` | **No write serialization between agent tools and UI actions.** Concurrent `saveProgram()` / `runBuild()` calls can race on `meta.json` read-modify-write or pair rev `N+1` metadata with rev `N`'s GLB. | Add a per-model promise-queue write mutex in `SprueService` and atomic temp-file + `rename` for `meta.json` and `asset.glb`. |
| **M5** | `src/host/service.ts:193-252`, `src/client/SpruePane.tsx:180-196,648-677` | **2 s polling & DOM rendering degrade on large scenes (1,000–3,000+ parts).** Server re-serializes ~400 KB of `parts` + `partHints` every 2 s; client runs `JSON.stringify(prev) === JSON.stringify(next)` every 2 s and mounts thousands of unvirtualized `<tr>` rows. | Add `ETag` (`rev:buildStamp`) + `304 Not Modified` on `/api/sprue/state`; add search/cap/pagination in the parts table; keep `sprue_inspect` compact or sliceable when part counts exceed a threshold. |
| **M6** | `src/core/build-cache.ts:23-69`, `src/host/service.ts:476-504` | **`BuildCache` omits `lights` and has no byte budget.** Capped at 50 entries regardless of size — 50 terrain GLBs (~9 MB each) consume ~450 MB RAM. Cache hits also don't pre-warm `glbSummaryCache` or return `lights`. | Add `lights` to `CachedBuild`, add a `maxBytes` cap (e.g. 64–128 MiB), and pre-warm `glbSummaryCache` after `writeBuildFile`. |
| **M7** | `sidecar/runner.py:127-142` | **Python runtime errors omit `program.py` line numbers.** `f"{type(e).__name__}: {e}"` forced multi-build bisection on numpy/sand3d errors during dogfooding. | Extract the deepest `program.py` frame from `traceback.extract_tb(e.__traceback__)` and return `{ line, def, error }` in the receipt. |
| **M8** | `src/core/reference.ts:89-178`, `src/client/viewer.ts:453-490` | **Hover face overlay rebuilds full triangle adjacency from scratch on every hovered triangle** and raycasts all meshes on every `pointermove` rAF (laggy on 3,000-part forests or dense STLs). | Cache vertex-to-triangle adjacency & normals in a `WeakMap<THREE.BufferGeometry, Adjacency>` and skip coplanar BFS above a mesh/triangle cap. |

---

### LOW — Polish, Hygiene & Edge-Case Hardening

| # | Area | Finding | Recommended Fix |
|---|---|---|---|
| **L1** | `src/host/service.ts:591` | `load()` error says `"store is empty — nothing to remove"` (copy-paste from `remove()`). | Fix message to `"no program yet — call sprue_generate first"`. |
| **L2** | `src/host/service.ts:625-629` | `remove()` on active model doesn't reset `this.pilotShots`. | Reset `this.pilotShots = { rev: -1, count: 0 }` when deleting active model. |
| **L3** | `src/core/ast-guard.ts:35-67` | Naive `#.*$` strips `#` inside hex color literals (`"#3d6fd8"`), and `if (!hadFrom)` skips a second `import` on the same line (Python AST guard still catches it, but TS mirror diverges). | Strip string literals before comment/import scanning, and always run both `fromRe` and `importRe` on non-overlapping spans; document guard honestly as an LLM hygiene gate (not an untrusted sandbox, especially with `numpy` allowed). |
| **L4** | `src/core/program.ts:276-288` | `partSpans()` runs each `def` until the next column-0 `def` or EOF, swallowing trailing module-level code (`S = 1.0`, `if __name__ == "__main__":`) into the last `def`. | End spans at the next column-0 non-blank, non-comment, non-decorator line. |
| **L5** | `src/host/index.ts:459-467`, `src/client/SpruePane.tsx:347-360` | `/api/sprue/upload` doesn't pre-check `Content-Length`, and `SpruePane` renders the uploaded file into Three.js before the server accepts it. | Reject oversized `Content-Length` up front; upload first (or roll back stage on server error). |
| **L6** | Repo hygiene (hardcoded paths, M0 scratch files, `lib/` maps, README drift) | Hardcoded `/home/hagbard/...` in `scripts/smoke.mjs`, `scripts/draft-once.mjs`, `scripts/examples/*`, `sidecar/RECEIPT.md`. Tracked M0 scratch files (`sidecar/render.log`, `probe-naming.glb`, `bench-results.json`, `glb-inspection.json`). `lib/*.map` adds 3.5 MB of churn per edit. `README.md` still lists 10/11 tools and omits `sprue_pilot`, `pilotProvider`, `lights`, `numpy`. | Clean `sidecar/` to runtime scripts + `requirements.txt` + `tests/*.py`; replace hardcoded paths with env/`homedir()`; decide `lib/` + `.map` tracking policy; sync `README.md`. |

---

## 3. Model-Stack Rubberduck Notes: Dust 9B + Smaller Vision Pilot

### Hardware Baseline (from `operator/dust-sand3d-research.md`)
- **GPU 0:** RTX 4080 SUPER — 16 GB VRAM
- **GPU 1:** RTX A4000 — 16 GB VRAM
- **Total:** 32 GB VRAM

### 1. Dust 9B vs Dust 4B (`draftProvider`)
- **Benchmarks:**
  - Dust 4B: 3DCodeBench `0.467` · **CADBench `0.694`** · Sand3D-Bench `0.663` (~3.5–4 GB VRAM)
  - Dust 9B: 3DCodeBench `0.475` · **CADBench `0.712`** (+1.8 pts) · Sand3D-Bench `0.666` (~8–9 GB VRAM at `IQ4_NL` + `mmproj` + KV)
- **What 9B is likely to improve:** Better multi-part decomposition and feature completeness on multi-object / CAD prompts (the exact failure mode seen in the rev-57 cutlery fork missing tines & `def`/verb name drift).
- **What 9B will NOT magically change:** Same Sand3D training scope (hard-surface objects, organic assets, CAD parts — not creatures/humans, and procedural km-scale scenes will still lean on the host coding agent + `numpy`).
- **Verdict:** Worth testing directly on your real failure prompts (cutlery set, bottle, chair, L-bracket) since swapping `draftProvider` is a 1-line config change.

### 2. Smaller Dedicated Vision Pilot (`pilotProvider`)
- **Why moving off Qwen4-35B-A3B (`--reasoning on`) makes strong sense:**
  - The pilot never writes CAD code — it only inspects 2–4 `512×512` stills + a part/bbox manifest and outputs 6 JSON fields.
  - Reasoning 35B takes **25–53 s/verdict** and consumes **~26.5 GB VRAM** across both GPUs.
  - A dedicated **7B–12B non-reasoning VLM** (e.g., **Qwen2.5-VL-7B** / **Qwen3-VL-8B** at ~5.5–6.5 GB, or **Gemma-3-12B-it Q4** at ~8 GB) drops verdicts to **~2–5 s** — fast enough to use routinely on structural patches.
  - **Fix H6 first (`pilot.ts` sending part names + bboxes):** Giving a 7B–8B VLM the exact part list eliminates `contextPart` hallucinations and lets it punch well above its weight.
  - **Floor warning:** Don't go below ~7B for the pilot — spatial/3D anomaly spotting degrades sharply at 2B–4B. Always run the 2-step `agent/vision-relay.md` probe (prompt-token delta + grounded color/anomaly check on real stills) before trusting a candidate.

### 3. The 32 GB VRAM Layout Constraint to Decide Together
- **Layout A (Cloud/API or ≤14B local main coding agent):**
  - GPU 1 (A4000 16 GB): **Dust 9B** (~8.5 GB) + **7B–8B VLM Pilot** (~6 GB) = ~14.5 GB resident together.
  - GPU 0 (4080 SUPER 16 GB): 100% free for a fast local coder (or headroom for Gemma-3-12B).
- **Layout B (Local Qwen4-35B-A3B stays resident as main coding agent):**
  - 35B uses ~26 GB across both cards → **cannot** keep 35B + Dust 9B (~8.5 GB) + separate VLM (~6 GB) all resident simultaneously.
  - Options if keeping local 35B: (1) drop main local coder to a ~24B/27B quant (~17–19 GB) so Dust 9B + 7B VLM fit, or (2) use an on-demand swapper (`llama-swap`) since Dust drafting is bursty (1 call every few minutes), or (3) keep 35B as pilot with reasoning **off** for fast verdicts.

---

## 4. IVT Alignment, Storage Model & Boxed Sidecar Runtime

### IVT (`the-ivory-tower`) Compatibility Summary
- **Already aligned:** Dual-face `dsh-build-tools` build, zero `@deepseek-ai/*` runtime imports, zero CSS sidecars, `ctx.effect` disposers, Cordis 5 strict `ctx.inject`, closed wire JSON schemas, observer error tracking on `/health`, tracked `lib/`, `< 500 ms` hermetic tests. Best fit: **External MIT Companion** (same pattern as `dsh-cache-pilot`).
- **5 gaps to close for clean IVT mounting:**
  1. **Per-workspace (`cwd`) scoping:** Default store to `<cwd>/.dsh/sprue/` and exports to `<cwd>/sprue-exports/` when `exec?.agent?.session?.header?.cwd` (or client `?cwd=`) is present; fallback to `$DSH_HOME/sprue/` only when no `cwd` exists.
  2. **Service provision + optional inward hooks:** Call `ctx.provide('sprue', svc)`; optionally attach via `ctx.inject(...)` to `ivoryShell.registerLeaf`, `regisseur.registerHousekeeper`, and (later) `regisseur.registerTailProvider` / `galley.stageMedia`.
  3. **Ship runtime sidecar scripts (H4):** Include the 3 `.py` scripts + `sidecar/requirements.txt` in `package.json#files` (keep `sidecar/venv/` forbidden).
  4. **Light/Dark Paper theme chrome:** Replace hardcoded dark-mode fallback text colors in `SpruePane.tsx` with DSH CSS variables.
  5. **Optional EN/DE locale (`ctx.locale.getSnapshot().active`)** if promoted to a full IVT Studio organ.

### Recommended Storage & Persistence Model (`dsh-galley` + `dsh-plates` Pattern)
1. **Named Models (`index.json` + `activeModelId`):** Real `sprue_save(saveAs)` / `sprue_load(modelId)` / `sprue_list()` + UI switcher so distinct scenes (`alpine-site`, `winter-scene`, `chair`) never collide.
2. **Bounded Undo/Redo Ring (`UNDO_DEPTH = 50`):** `undo.json` + `redo.json` with monotonic `meta.rev += 1` (fixes **H7** and caps micro-rev disk growth).
3. **Pinned Landmarks (`checkpoints/`):** Explicit `sprue_save(note)` milestones persist forever outside the 50-step ring. Only 1 active `build/asset.glb` is stored on disk per model.
4. **Atomic writes + `runHousekeeping()`:** `tmp + fsync + rename` + write mutex (**M4**) + housekeeping callable by both `sweep-store.mjs` and `ctx.regisseur`.

### Boxed Sidecar Runtime (Eliminating Manual `venv` Setup)
- **Recommended (90% of UX, 5% of maintenance):** Ship only the 3 tiny `.py` scripts (`~14 KB`) in the npm package, and add a managed bootstrap (`$DSH_HOME/sprue/runtime/`) using standalone **`uv`** (`uv venv --python 3.13` + `uv pip install -r sidecar/requirements.txt`). Triggered via a 1-click **"Install 3D Engine"** button in `SpruePane` (or CLI helper) when `sidecar.available === false`. Works identically in standalone `dsh` and IVT Electron Desktop, keeps the plugin MIT-clean (GPL `bpy` is fetched at user runtime), and avoids shipping 400 MB per-OS binaries.
- **Later (only for non-technical desktop distribution):** Prebuilt per-OS `python-build-standalone` + `bpy`/`sand3d` release tarballs downloaded on demand into `$DSH_HOME/sprue/runtime/`.
- **Do not do yet:** Rewriting `sand3d` onto a Rust/WASM kernel — Dust 4B/9B are trained specifically on `sand3d` + `bpy`.

---

## 5. Lead findings (pre-review-lane survey, 2026-12-16, qwen/lead)

Surveyed before any code changes; recorded here for the external reviewer's pass.

### Branch & checkpoint state
- Branch `review/consolidation` carried **uncommitted lane-1 WIP** (22 files, +1542/−74) — secured as checkpoint **`d8e4c84`** before the review lane began. Tree clean at survey time.
- Gates at checkpoint: **138/138 unit tests**, **conformance OK** (`sprueTools=12, httpRoutes=9`).

### WIP contents (what `d8e4c84` actually ships)
- **Slice B zoom:** normalized wheel dolly (deltaMode-proof, ±4-notch clamp), scene-aware `minDistance`/`maxDistance`, orbit tuning (damping 0.18, `rotateSpeed` 1.15), `?ctrl=debug` instrumentation.
- **Slice 2 pilot loop:** `src/core/pilot.ts` + `pilotProvider` config (`SPRUE_PILOT_*` env fallbacks), bounded per-rev `maxShots`, `test/pilot.test.mjs` + service round-trip/budget tests.
- **`-0` bbox one-liner** in `gltfBoxToSand3dMm` (`nz()` gate on all six components) + regression tests.
- **numpy whitelist + seeded legacy RNG** in `sidecar/runner.py` (`np.random.seed(0)` before exec) and TS mirror fix for `from X import Y`.
- **Bonus (unplanned, closes backlog F4 on the core side):** full `GlbLight` manifest in `src/core/glb.ts` — lights now parse with name/type/powerLm/intensityCd/colorHex/shadow/positionMm and surface in `sprue_inspect`.

### Triage coverage audit — operator-approved HIGH scope (H1, H2, H5, H6, H7)
Diffed WIP against this doc: **all five approved HIGH fixes were still open at survey time.**

| # | Item | Status at `d8e4c84` |
|---|------|---------------------|
| H1 | export-mesh default cube + 1000× scale | ❌ `sidecar/export-mesh.py` untouched — no `read_factory_settings`, no `global_scale` |
| H2 | viewer mm/metre unit mismatch | ❌ open — `frameCamera` still floors `maxDim` at `10`, `minDistance = max(maxDim*0.03, 10)`. Slice B zoom shipped **on top of** the bug, not as a fix; the new clamps inherit the wrong units |
| H5 | `sprue_import` stale viewer | ❌ no `buildStamp` anywhere in the diff |
| H6 | pilot contextPart manifest/validation | ❌ `buildPilotMessages()` still sends only `rev` + `partCount`; no `contextPart` validation |
| H7 | 2-click undo ping-pong | ❌ `src/core/store.ts` untouched |

### Planned work order (per operator GO, 2026-12-16)
1. **H7** undo/redo pointer fix (pure core, isolated) → 2. **H1** export-mesh factory-reset + `global_scale` + test → 3. **H5** `buildStamp` in state + pane reload key → 4. **H6** pilot parts/lights manifest + `contextPart` validation → 5. **H2** unit-aware framing/grid (coordinate with Slice B clamps so they don't fight). Gate after each: `npm test` + `verify:conformance`, one commit per fix.

### Notes for the reviewer
- `sidecar/runner.py` already calls `bpy.ops.wm.read_factory_settings(use_empty=True)` — the H1 cube bug is specific to `export-mesh.py`, which never resets the scene.
- H2 fix must land together with a re-check of Slice B's scene-aware dolly clamps (they were tuned against metre-valued `maxDim` on real scenes; unit change alters every clamp).
- Backlog F2 (silent light failures / occlusion report) is adjacent to the new `GlbLight` manifest — candidate for a follow-up slice, out of the approved HIGH scope.


### Fix lane — COMPLETE (2026-12-16, qwen/lead)
All five operator-approved HIGH items fixed on `review/consolidation`, one commit each, in the planned work order. Gates after every commit: `npm test` + `verify:conformance` (`sprueTools=12, httpRoutes=9`); final pass also ran `npm run test:live` (3/3) and `tsc --noEmit`.

| # | Commit | What landed |
|---|--------|-------------|
| H7 | `1438e90` | Real `undoStack`/`redoStack` in `StoreMeta` + legacy migration; monotonic `meta.rev`; undo/redo materialize as new revs — no more 2-click ping-pong. +2 tests. |
| H1 | `13237b6` | `export-mesh.py`: `read_factory_settings(use_empty=True)` (no default Cube), GLB→STL/OBJ ×1000 metre→mm scale, receipt carries `{scale, unit}`. Live test asserts 2 meshes + true mm bboxes (STL Z-up, OBJ Y-up). |
| H5 | `1053f5c` | `state()` reports `buildStamp` (`mtimeMs:size` of the active asset); `SpruePane` reload key includes it — `sprue_import` swaps now refresh the live viewer without a rev bump. +1 test. |
| H6 | `0280faa` | Pilot VLM receives a parts manifest (name + mm size, capped at 150 with a "never target the tail" note for huge scenes) + lights manifest; returned `contextPart` validated via `resolvePartContext()` — hallucinations come back `contextPartValid: false` + `validParts` + note. +3 tests. |
| H2 | `579c93e` | Stage units unified to mm: new pure `core/stage.ts` (`MM_PER_M`, `stageFrameMetrics`, `stageGridMetrics`); `loadGlb()` normalises the metric GLB ×1000 on load; framing/grid/Slice-B clamps now bind against true mm (10 floor = 10 mm, not 10 m); dead `scaleGltfPointToMm` removed (would double-scale). +5 tests, reference test updated. |

Deferred per operator triage, unchanged: **H3** (1 km `clip_end`) → LOW/stress-test; **H4** (sidecar packaging + boxed `uv` runtime) → Medium backlog.

### v0.1 HIGH hardening lane — COMPLETE (`feat/v0.1-high`, 2026-12-16)
Follow-up hardening branch staying on `0.1.1` (157/157 unit, 4/4 live, conformance `sprueTools=12, httpRoutes=10`):

| Item | Commit | What landed |
|---|---|---|
| Draft reliability | `2faff69` | Default `temperature: 0.6`, empty-completion diagnostics (`finish_reason`/`completion_tokens`), 1-shot retry with temperature bump, `draftShots` default `1` + `shots: 2..4` parallel Best-of-N. |
| M4, M7, L1, L2 | `2d458c5` | Per-service write mutex (`withWriteLock`) + atomic temp+rename store writes; `runner.py` deepest `program.py` `{line, def}` traceback attribution; `load()` error text + `remove()` `pilotShots` reset. |
| M1, M2, L5 | `8de8fc3` | Viewer preserves per-material authored emissives + shared `resolvePartName()` for grouped GLB highlights; `GET /api/sprue/asset` serves GLB/STL across refresh; upload `Content-Length` 413 pre-check. |
| H4, L3, L4 | `e629d48` | Boxed sidecar runtime scripts + `sidecar/requirements.txt` + `scripts/setup-sidecar.mjs` (`uv`-first into `$DSH_HOME/sprue/runtime/`); `ast-guard` string/import fix; `partSpans()` trailing module-code guard. |
