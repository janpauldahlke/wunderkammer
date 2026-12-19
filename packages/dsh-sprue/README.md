<h1 align="center">dsh-sprue</h1>

<p align="center">
  <strong>Parametric 3D co-editing for <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> (<code>dsh</code>) — draft a solid with a vision-language model, refine it in a live Three.js stage, export real meshes</strong>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-2563eb" alt="AGPL-3.0-or-later License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-334155" alt="Node >=20" />
  <img src="https://img.shields.io/badge/model-Dust%204B%20(CC%20BY--NC%204.0)-8b5cf6" alt="Dust 4B model" />
  <img src="https://img.shields.io/badge/sidecar-bpy%205.2%20LTS-f97316" alt="Blender sidecar" />
</p>

---

## Why `dsh-sprue` Exists

Text-to-3D tools give you a blob. Engineering work needs **a program**: named parts, exact millimetres, holes you can re-drill, a bounding box you can quote in a drawing. `dsh-sprue` treats a 3D model as *source code* — a [Sand3D](https://github.com/repowhitepaper/sand3d) Python program built on Blender's `bpy` — and wraps the whole loop in one dsh leaf plugin:

1. **Draft** — describe the part (optionally with a reference image) and a small vision-language model synthesizes a Sand3D program.
2. **Build** — an opaque Python sidecar executes the program and emits a real GLB mesh (mm, z-up).
3. **Co-edit** — click any face in the live viewer to inject an exact `@part:… @face:…` reference into the composer, then ask for the next change. Undo is one click.
4. **Export** — glb / stl / obj / 4-view png, written to disk, never into anyone's vault.

The model is **pluggable**: any OpenAI-compatible `/v1/chat/completions` endpoint works. The bundled reference model is [Dust 4B](https://huggingface.co/evaleto/dust-research-v1-4b) (CC BY-NC 4.0), run locally with `llama-server` — nothing is hardcoded, nothing phones home.

---

## Architecture

```mermaid
flowchart LR
    subgraph Client["Web Client Face (lib/client.js · Three.js inlined · zero CSS sidecars)"]
        PANE["SpruePane (sidebar.right.pane.tab)<br/>mm-unified 3D stage · hover & Selection Pill<br/>inline Edit Part · normalized wheel dolly<br/>buildStamp hot-reload · wireframe · undo · upload · export"]
    end

    subgraph Host["Cordis Host Face (lib/index.js)"]
        TOOLS["12 agent tools (3 catalogs)<br/>draft: generate · build · inspect · read_part · patch_part<br/>store: save · load · import · export · remove<br/>pilot: preview · pilot"]
        ROUTES["10 HTTP routes (Cache-Control: no-store)<br/>/api/sprue/{health,state,generate,build,glb,asset,undo,upload,export,model}"]
    end

    subgraph Core["Hermetic Pure Core (lib/core.mjs · 157 unit tests)"]
        HEADER["Dust header builder<br/>(exact key order · bbox law)"]
        GUARD["AST pre-guard<br/>(sand3d + numpy only · rejects before spawn)"]
        GLB["GLB JSON-chunk parser<br/>(TRS · z-up mm · KHR_lights_punctual · -0 guard)"]
        STAGE["Stage framing & grid<br/>(pure mm metrics · scene-aware clamps)"]
        STORE["Program store<br/>(monotonic revs · real undo/redo · atomic writes · write mutex)"]
        DRAFT["Draft client<br/>(OpenAI-compat · retry · parallel Best-of-N · contextPart splice)"]
        PILOT["Pilot client<br/>(4-view verdict · parts+lights manifest · maxShots)"]
        REF["Reference law<br/>glTF(x,y,z) ↔ sand3d(x,−z,y) · coplanar faces"]
    end

    subgraph Sidecar["Opaque Python Sidecar (sidecar/)"]
        RUNNER["runner.py<br/>bpy + sand3d + seeded numpy · line/def tracebacks · exit 0/2/3/4/5"]
        VIEWS["render-views.py (4 canonical PNGs)<br/>export-mesh.py (factory reset · m→mm · STL/OBJ)"]
    end

    PANE <--> ROUTES
    TOOLS & ROUTES --> Core
    Core --> Sidecar
    DRAFT <--> |"draftProvider (configurable)"| MODEL[("Dust 4B via llama-server<br/>or any OpenAI-compatible endpoint")]
    PILOT <--> |"pilotProvider (vision LLM)"| VLM[("Vision Pilot VLM<br/>e.g. Qwen4 / Gemma-4")]
    Sidecar --> |"GLB / PNG / STL / OBJ"| STORE
```

The sidecar is deliberately opaque: `python runner.py <program.py> -o <out.glb>` in, mesh out. No Python ever runs inside the plugin's Node faces, and the plugin never imports `bpy` itself.

---

## Features (`v0.1.1`)

### 1. The Sprue Pane (`sidebar.right.pane.tab`)
- **Live 3D stage** — dark studio backdrop, mm grid at the model's floor, orbit/pan/zoom, wireframe toggle, live **W × D × H** readout of the bounding box. Renders on demand (the idle loop sleeps) and **preserves your camera** across rebuilds — auto-framing only on first load or a glb↔stl switch; **Reset View** snaps back.
- **Hover & Selection Pill** — hovering lights up the part and its crease-clamped coplanar face overlay (~50° dihedral); clicking selects locally into a compact Selection Pill (`@part:base @face:+Z(z=20mm)`) with explicit **`→ Chat`** (zero chat composer spam) and inline **`Edit Part`** (`contextPart` re-drafting right inside the Sprue Pane).
- **Generations, not versions** — every build bumps a revision; the pane polls state and hot-reloads the new GLB. **Undo** steps back one revision.
- **Upload** — drop in a `.glb`/`.stl` to display and iterate on (stored client-side and server-side under the store dir).
- **Export** — one dropdown for glb / stl / obj / png (canonical 4-view sheet), downloaded with the model's filename.
- **Delete** — remove the active model from the store (confirm-guarded): program, revisions, and build go together; the stage clears for the next draft.
- **Layouts** — 70/30, 50/50, Full, with a parts table (click a row to highlight that part in the stage).

### 2. Agent Tools (12, organized in 3 catalogs below `sprue_*`)
| Catalog | Tool | What it does |
|---|---|---|
| `[sprue · draft]` | `sprue_generate` | Draft a Sand3D program from a prompt (+ optional images, `shots: 1–4` parallel Best-of-N), or pass `contextPart` (+ `editInstruction`) to re-draft one sub-assembly and splice it back in |
| `[sprue · draft]` | `sprue_build` | Run the sidecar on the current program → GLB |
| `[sprue · draft]` | `sprue_inspect` | Revision, GLB parts + world bboxes (mm, z-up), defined defs, `partHints` mapping each GLB node to its `program.py` line range, and self-contained workflow hint |
| `[sprue · draft]` | `sprue_read_part` | Naming-Law resolver: pass any GLB node name (`@part:…`) or `def` name → enclosing `def` source, exact verb snippet, and 1-based line range |
| `[sprue · draft]` | `sprue_patch_part` | Surgical edit of one part's enclosing `def` (by `def` name or GLB node name) or full program, then auto-rebuild |
| `[sprue · store]` | `sprue_save` / `sprue_load` | Persist / restore the current program revision in the store |
| `[sprue · store]` | `sprue_import` | Import an external `.glb`/`.stl` mesh file into the store |
| `[sprue · store]` | `sprue_export` | `.glb` / `.stl` / `.obj` / 4-view `.png` export to `<cwd>/sprue-exports/` (explicit user requests only — never for previewing) |
| `[sprue · store]` | `sprue_remove` | Delete a model from the store (program, revisions, build) — irreversible |
| `[sprue · pilot]` | `sprue_preview` | Render ephemeral 4-view stills into the internal store (`stills/`, overwritten in place — never writes to `sprue-exports/`) for visual pilot checks |
| `[sprue · pilot]` | `sprue_pilot` | Ask the configured `pilotProvider` vision LLM to judge fresh 4-view stills + parts/lights manifest and return a bounded `{verdict: forward \| reset \| reshot_part, contextPart, …}` |

Scene-content recipes — canonical copy-ready defs (particles as geometry, ghostly opacity, site-scale sun, terraced hills): see [§Scene Recipes](#scene-recipes).

All tools are fail-open at registration (a missing `tools` service never takes the routes down) and fail-loud at execution (every error is recorded by the observer and surfaced).

### 3. HTTP API (10 routes)
| Method & Path | Purpose |
|---|---|
| `GET /api/sprue/health` | Fail-open probe: `ok`, version, store dir |
| `GET /api/sprue/state` | Current revision, program, parts, bbox, build kind |
| `POST /api/sprue/generate` | Draft a program from `{prompt, image?, shots?}` |
| `POST /api/sprue/build` | Build current program → GLB |
| `GET /api/sprue/glb` | Serve the current GLB (`Cache-Control: no-store`) |
| `GET /api/sprue/asset` | Serve the active GLB or uploaded STL (`Cache-Control: no-store`, survives refresh) |
| `POST /api/sprue/undo` | Step one revision back |
| `POST /api/sprue/upload?name=…` | Store an uploaded `.glb`/`.stl` (octet-stream; 413 pre-check on `Content-Length`) |
| `GET /api/sprue/export?format=&name=` | Export glb/stl/obj/png, served as download |
| `DELETE /api/sprue/model?modelId=` | Remove a model from the store (defaults to active); 200 ok / 422 fail-open |

---

## The Two Laws

**Axis law.** Sand3D is z-up millimetres; glTF is y-up metres. Every conversion goes through one pinned function — `glTF(x, y, z) ↔ sand3d(x, −z, y)` — covered by fixtures, and −0 is normalized away.

**Naming law.** GLB node names come *only* from the verb `name` argument (`s3d.box(name="base", …)`). `def` names do not survive the round-trip. If a part should be clickable and patchable, name it at the verb.

---

## Scene Recipes

Copy-ready `def` blocks proven on the road-village model (revs 24–30). A program may import only `sand3d` and `numpy`, so a recipe enters a model by **pasting its def verbatim into `program.py`**; knobs live in the call-site tuple at the assembly site, so one def serves many placements. Never retype a recipe from memory — pull the approved copy with `sprue_load` / `sprue_read_part`.

### Particles as geometry (wind, snow, comic puffs)

Sand3D has no particle verb and glTF has no particle spec. The established trick (winter scene rev 113; wind revs 27–30) is **dot geometry**: a chain of small named boxes along a streamline, one shared material.

```python
def wind_gust(name, x, y, z, toward_deg, length, dots, wave, spiral, rise=0, size=1500, opacity=0.45):
    # comic wind: a chain of ghostly dots marching along a wavy or spiralling streamline
    a = np.radians(toward_deg)
    dx, dy = float(np.cos(a)), float(np.sin(a))
    px, py = -dy, dx
    solids = []
    for i in range(dots):
        t = i / (dots - 1.0)
        ox = dx * t * length + px * np.sin(t * 2 * np.pi) * wave
        oy = dy * t * length + py * np.sin(t * 2 * np.pi) * wave
        oz = np.sin(t * np.pi) * 1200.0 + t * rise
        if spiral:
            ang = t * spiral * 2 * np.pi
            rr = (1.0 - t) * 2400.0
            ox += px * np.cos(ang) * rr
            oy += py * np.cos(ang) * rr
            oz += np.sin(ang) * rr * 0.7
        s = size * (1.0 - 0.55 * t)
        b = s3d.box("dot_%02d" % i, w=s, d=s, h=s)
        s3d.material(b, kind="snow", color="#eef4f6", opacity=opacity)
        solids.append(s3d.at(b, x=float(ox), y=float(oy), z=float(oz)))
    return s3d.at(s3d.group(name, *solids), x=x, y=y, z=z)
```

Call-site tuple `(x, y, z, toward_deg, length, dots, wave, spiral, rise)`, all mm/degrees: start point, blow direction, stream length, dot count, lateral sine amplitude, spiral turns, updraft rise.

- **Site-scale size law.** Dot size is read against scene size: 0.42 m dots on a 200 m scene are ~1 px in a 512 px still. Comic puffs want 1.5–2 m at village scale.
- **Ghostly law.** `opacity` (0–1) on `s3d.material` rides through glTF as alphaMode BLEND: real translucency in the pane, pale solids in canonical stills. Media presets `smoke` / `fog` exist when you want volume-scatter looks instead.
- **Sun law.** Site-scale light is `s3d.light(name, "sun", …)` only — point lights die at 1/d² across 200 m. `kind="sun"` is what orients it; see the `sun_light` def in the village program (rev 24+).
- **Terraced-hill law.** Hills as stacked 24-gon contour prisms, footprint shrinking per slice (`r = r0 * (1 - 0.72 * i/slices)`) — the `hill` def, village revs 25–26.

### Canonicalization rules

1. Paste the def verbatim; tune only the call-site tuple. One def, many placements.
2. Name every piece at the verb (`dot_%02d`, `slice_%02d`) — Naming law: only verb names survive to the GLB, so parts stay clickable and patchable.
3. One material tag per recipe, on the dot or its group — nearest tagged ancestor wins, and `opacity` rides on it.
4. Judge geometry in `sprue_preview` stills; judge light and transparency in the pane. Stills use a fixed Blender sun rig and no shadowMap, so they are blind to both.
5. Checkpoint approved looks with `sprue_save`; the rev file in the store is the copy source, never memory.

---

## Install & Quickstart

```sh
dsh plugin --profile web add dsh-sprue   # or: pnpm add link:/path/to/dsh-sprue in the profile
```

### 1. Run the reference model (optional but recommended)

```sh
# one-time: download + SHA-verify dust-research-v1-4b.IQ4_NL.gguf (~3.07 GB)
#            and dust-research-v1-4b.mmproj-q8_0.gguf (~367 MB)
llama-server -m dust-research-v1-4b.IQ4_NL.gguf \
  --mmproj dust-research-v1-4b.mmproj-q8_0.gguf \
  -ngl 99 --host 127.0.0.1 --port 8080 -c 32768 --no-webui
```

### 2. Set up the sidecar (one-time)

```sh
npm run setup:sidecar   # uv-first (fallback python3 -m venv) into $DSH_HOME/sprue/runtime/
# or manually into sidecar/venv/:
# cd sidecar && python3 -m venv venv && venv/bin/pip install -r requirements.txt
```

### 3. Configure (cordis patch / profile config)

```yaml
dsh-sprue:
  draftProvider:
    baseUrl: http://127.0.0.1:8080/v1   # any OpenAI-compatible endpoint
    model: dust-research-v1-4b          # optional; server default applies
    # apiKey: …                          # only if your endpoint requires it
```

Restart `dsh web`. **The Sprue** appears in the right-sidebar guide.

### Config reference
| Key | Env fallback | Default |
|---|---|---|
| `draftProvider.baseUrl` | `SPRUE_DRAFT_BASE_URL` | `http://127.0.0.1:8080/v1` |
| `draftProvider.model` | — | server default |
| `draftProvider.apiKey` | — | — |
| `draftProvider.systemMessage` | — | `You are a Sandflow 3D model.` |
| `pilotProvider.baseUrl` | `SPRUE_PILOT_BASE_URL` | — (unconfigured until set) |
| `pilotProvider.model` | `SPRUE_PILOT_MODEL` | server default |
| `pilotProvider.apiKey` | `SPRUE_PILOT_API_KEY` | — |
| `pilotProvider.maxTokens` | `SPRUE_PILOT_MAX_TOKENS` | `4096` |
| `pilotProvider.maxShots` | — | `3` (per revision, 1–20) |
| `storeDir` | `SPRUE_STORE_DIR` | `$DSH_HOME/sprue` |
| `exportDir` | `SPRUE_EXPORT_DIR` | `<cwd>/sprue-exports` |
| `pythonBin` | `SPRUE_SIDECAR_PYTHON` | `$DSH_HOME/sprue/runtime/bin/python` (if present) else `sidecar/venv/bin/python` |
| `sidecarTimeoutMs` | `SPRUE_SIDECAR_TIMEOUT_MS` | `30000` |
| `maxTokens` | — | `1200` |
| `temperature` | `SPRUE_DRAFT_TEMPERATURE` | `0.6` |
| `draftShots` | `SPRUE_DRAFT_SHOTS` | `1` (1–4 parallel Best-of-N) |
| `maxUploadBytes` | — | `67108864` (64 MiB) |

Unknown keys fail loud at config resolution — the plugin stays inactive instead of guessing.

---

## Development

```sh
npm install
npm run build              # esbuild dual-face: lib/index.js + lib/client.js + lib/core.mjs + tsc
npm test                   # 157 mocked tests (node --test, ~250 ms) + build
npm run test:live          # real sidecar: build + 4-view render + mesh export + traceback (~5 s)
npm run verify:conformance # sprueTools=12, httpRoutes=10
node scripts/smoke.mjs     # air-gapped :3090 boot, temp DSH_HOME, auth token from boot log
node scripts/sweep-store.mjs --idle-days 7 # store GC: sweep model dirs idle > 7 days (no flags = report-only)
```

The smoke test is the integration gate: it scaffolds a throwaway profile, boots `dsh web` on :3090 with a temporary `DSH_HOME`, walks the token redirect, and asserts the host face answers `/api/sprue/health` and the client face serves its combo bundle. It kills only its own child PID and removes its temp home; the real `~/.dsh` is only read from, never written.

---

## Scope & Credits

**v0.1 is deliberately focused**: no numeric sliders, no joint solver, no keyframe animation, no Rust kernel. One model, one program, one mm-unified stage, bounded visual pilot, exact millimetres.

**Next direction (`v0.2` playground):** deterministic procedural scene distribution (`sprue_scatter` — Vogel golden-angle spirals, splines, Poisson disks, and 3D helical streamlines) fed by isolated single-object Dust drafts and a reusable local asset shelf — keeping geometry math in pure code and the LLM focused on form and taste.

- **Code**: AGPL-3.0-or-later (`AGPLv3+`) — see [LICENSE](./LICENSE).
- **Model**: Dust 4B is **CC BY-NC 4.0** — research/non-commercial. The plugin ships no weights; you download and run your own.
- **Sidecar**: Blender (`bpy`, GPLv3) and Sand3D run as an opaque subprocess; the plugin links neither.