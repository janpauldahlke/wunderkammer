# Wunderkammer Architecture

Wunderkammer is a zero-fork parametric 3D model-kit and diorama studio built on **DeepSeek Harness** (`dsh`), modeled directly on [The Ivory Tower](https://github.com/janpauldahlke/the-ivory-tower).

## Design Principles

1. **Zero Upstream Fork:** Runs on stock `dsh web --port 3089` under an isolated home (`~/.dsh-wunderkammer`) with zero symlinks (`pnpm pack` SHA-256 tarball sync via `scripts/start-studio.sh`).
2. **Physical Craft Metaphors (One Noun, One Boundary):**
   - **`dsh-sprue`** (*Spritzgussrahmen*) — Single-object parametric CAD drafting via pluggable `draftProvider` (Dust 4B/9B on `:8081`), deterministic Blender/`bpy` compilation, `@part:`/`@face:` surgical patching, `sprue_health`, and live Three.js viewport.
   - **`dsh-kitbox`** (*Teilekiste*) — Reusable named *Musterstück* asset vault (`kitbox_stash_current`, `kitbox_save`, `kitbox_list`, `kitbox_get`, `kitbox_remove`). Draft one clean object at a time on `dsh-sprue`, stash it cleanly without clobbering the active scene.
   - **`dsh-plinth`** (*Dioramasockel*) — Deterministic seeded scatter layouts (`grid`, `ring`, `vogel-spiral`, `poisson`, `line`) and collision-free multi-asset scene composition (`plinth_compose` auto-namespaces every asset's top-level `def` as `kb_<slug>__<def>` and builds directly on `dsh-sprue`).
   - **`dsh-reel`** (*Filmrolle*) — Zero-CAD-rebuild live diorama choreography & cinematography (`reel_api`, `reel_cast`, `reel_direct`, `reel_camera`, `reel_check`, `reel_clone`, `reel_preview`). Supports absolute Catmull-Rom `waypoints`, `pose` keyframe arrays & rhythmic `wave` oscillation, whole-body `pose_frame` presets, coupled partner frames (`couple_orbit` + `handLink`), active `footContact` floor pinning, stop-motion master tick (`stepFps`, `bpm`, deterministic `jitterMm`/`jitterDeg`, and replacement-animation `swap` verb), full top-down FK propagation in 10 ms linting, Three.js `AnimationMixer` playback (`The Reel` tab + `/api/reel/player` with live Smooth/12/8/6 fps toggle), and headless Blender animated contact-sheet preview.
   - **`dsh-wright`** (*Baumeister*) — Cache-safe Studio conductor: `Plan · Build · Review` postures, compaction-proof `SceneBrief` (`<= 560` chars), and hard `.dsh/{sprue,kitbox,plinth,wright}` store shield via `ctx.tools.guard`.
   - **`dsh-wunderkammer-shell`** (*Basteltisch*) — Disables coder/shell chrome and built-in coder presets, registering the sole `preset-wunderkammer` with **no `tool-bash`** (`readImage`-only FS), Workshop/Brass/Slate theme tokens, and `~/Wunderkammer/Projects/{slug}/` workspaces.
3. **Aligned 2-Mode Local Model Stack (`local-sprue`):**
   - **Mode 1 (Default — Akqui/Cloud Runner Primary):** Runner + compaction on `akqui-litellm:qwen3.6:27b` (or OpenRouter); GPU 1 runs Dust 9B (`:8081`, 32k, `-np 1`, `--metrics`); GPU 0 runs Gemma-4-12B VLM Pilot (`:8082`, 16k, `-np 1`, `--metrics`). Zero GPU contention.
   - **Mode 2 (`local-sprue --local` — Full-Local Offline):** Qwen4-35B-A3B on `:8080` (`128k`, `-np 1`, `--metrics`, Engram CPU mmap, MTP-self, reasoning budget 4096) + Dust 4B on `:8081` (`32k`, `-np 1`, `CUDA1` or `DUST_CPU=1`).
4. **Hard Performance & Safety Guarantees:**
   - Single-pass $O(L)$ `buildPartLocationHints()` + hot cache + `ETag` / `304 Not Modified` + client `inFlight` poll guard (prevents event-loop stalls on 1,000+ part scenes).
   - Compile-before-save in `sprue_generate` and strict 0-def rejection in `spliceContextDraft()` (failed drafts never clobber `program.py`).
   - Compact tool-response capping (`TOOL_PARTS_CAP = 60`) to prevent context bloat and compaction thrash.
   - External MIT `dsh-cache-pilot` mounted headless (`uiMode: 'headless'`) with `CR-CP-02` local context math and `$0` internal Akqui pricing.

## Visual Review Routing (`sprue_preview` vs `sprue_pilot` vs `reel_preview`)

- **`sprue_preview`** runs **only the local Blender/sidecar renderer** (`renderGlbViews`) to write canonical stills of the static `t=0` build into `~/.dsh-wunderkammer/sprue/<scene>/stills/` and returns their paths + bounding boxes. Zero LLM calls occur; the main agent only ingests pixels if it explicitly calls `read_image` on those stills (which adds image tokens to the main conversation).
- **`sprue_pilot`** renders the same canonical stills locally, base64-encodes them, and sends them in a **separate, stateless VLM API request** to `pilotProvider` (`SPRUE_PILOT_BASE_URL` / `pilotProvider.baseUrl`, e.g. Gemma-4-12B on `:8082`, default `maxTokens: 4096`) — **never** to `draftProvider` (Dust on `:8081`, which is strictly for Sand3D code generation). The main agent receives only the compact JSON verdict (`verdict`, `issues`, `contextPart`, `suggestedFix`), keeping the main session's KV-cache prefix clean and avoiding image-token bloat.
- **`reel_preview`** applies the exact evaluated FK world matrices and active `reel_camera` poses at chosen timestamps (`times=[...]`, default 4 frames) in headless Blender (`packages/dsh-reel/sidecar/render-reel.py`), stitches a 2×2 `contact-sheet.png`, and sends the animated frames in the same stateless VLM request to `pilotProvider` so the VLM critiques actual motion poses, hand contact, grounded feet, silhouette, and framing without bloating main-session context.
