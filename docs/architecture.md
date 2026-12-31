# Wunderkammer Architecture

Wunderkammer is a zero-fork parametric 3D model-kit and diorama studio built on **DeepSeek Harness** (`dsh`), modeled directly on [The Ivory Tower](https://github.com/janpauldahlke/the-ivory-tower).

## Design Principles

1. **Zero Upstream Fork:** Runs on stock `dsh web --port 3089` under an isolated home (`~/.dsh-wunderkammer`) with zero symlinks (`pnpm pack` SHA-256 tarball sync via `scripts/start-studio.sh`).
2. **Physical Craft Metaphors (One Noun, One Boundary):**
   - **`dsh-sprue`** (*Spritzgussrahmen*) — Parametric Sand3D CAD craft, deterministic Blender/`bpy` compilation (compile-before-save so failed patches never bump `rev`), `@part:`/`@face:` surgical patching (compact diff-focused output + multi-def overwrite guard), `sprue_inspect(part=...)`, `sprue_scene(list|new|scratch|switch|save_as|clear|sweep_cache)`, path-exact/verb-aware `sprue_compress`, native-vision `sprue_preview`, `sprue_health` (including live `:8080` local LLM probe), and live Three.js viewport with `localStorage`-persisted editor preferences.
   - **`dsh-kitbox`** (*Teilekiste*) — Reusable named *Musterstück* asset vault (`kitbox_stash_current` with optional `part` def-level extraction, `kitbox_save` with headless `compileCheck`, `kitbox_fork`, `kitbox_load`, `kitbox_list`, `kitbox_get`). Draft one clean object at a time on `dsh-sprue` or extract a hero def without manual copy-paste.
   - **`dsh-plinth`** (*Dioramasockel*) — Deterministic seeded scatter layouts (`grid`, `ring`, `vogel-spiral`, `poisson`, `line`) and collision-free multi-asset scene composition (`plinth_compose` auto-namespaces every asset's top-level `def` as `kb_<slug>__<def>` and builds directly on `dsh-sprue`).
   - **`dsh-reel`** (*Filmrolle*) — Zero-CAD-rebuild live diorama choreography & cinematography (`reel_api`, `reel_cast`, `reel_direct`, `reel_camera`, `reel_check`, `reel_clone`, `reel_preview`, `reel_export`). Converts glTF y-up `s3d_joint.axis` back to Sand3D z-up world vectors (`[gx, -gz, gy]`) with true arbitrary-axis Rodrigues / `Quaternion.setFromAxisAngle` kinematics for inclined joints, surfaces a scannable `jointTree` + active reel cues summary in `reel_cast`, ignores `__static_merged_*` buckets and mechanical non-humanoid rigs in `reel_check`, detects double-rotation tilt frames, renders native-vision 2×2 WebGL contact sheets (`<300 ms`, `0` disk bytes), and streams Director Cut MP4 export plans as `plan.json` + `frames.jsonl` with dirty-only Blender EEVEE object sync.
   - **`dsh-wright`** (*Baumeister*) — Cache-safe Studio conductor: `Plan · Build · Review` postures, compaction-proof `SceneBrief` (`<= 560` chars), chat-owned `wright_horizon` (`[auto]` / `[dailies]` pause gates + Clear-Station receipts), and hard `.dsh/{sprue,kitbox,plinth,wright}` store shield via `ctx.tools.guard`.
   - **`dsh-wunderkammer-shell`** (*Basteltisch*) — Disables coder/shell chrome and built-in coder presets, registering the generic, machine-agnostic `preset-wunderkammer` with **no `tool-bash`** (`tool-fs` fully disabled; native vision flows strictly through `sprue_preview` / `reel_preview`), Workshop/Brass/Slate theme tokens, and `~/Wunderkammer/Projects/{slug}/` workspaces.
3. **Peer Subagent & Local Model Topology:**
   - The monorepo shell (`packages/dsh-wunderkammer-shell/cordis.patch.yml`) stays completely generic and decoupled from local server ports/models.
   - Local operator deployments (`~/.dsh-wunderkammer/profiles/web/cordis.patch.yml`) wire a zero-`if/else` multi-slot default peer (`akqui-litellm / qwen3.6:27b`) and expose local `:8080` specialists (e.g. Muse Glimmer 1.5 512k, Inkling 2 Mini 256k, Qwen3.6 Rocket) via `subagent-model-selection-settings.allowedModels`.
4. **Hard Performance & Safety Guarantees:**
   - Single-pass $O(L)$ `buildPartLocationHints()` + hot cache + `ETag` / `304 Not Modified` + client `inFlight` poll guard.
   - Pre-compile before save in both `sprue_generate` and `sprue_patch_part` (failed patches never bump `rev` or pollute `revs/`).
   - Compact tool-response capping (`TOOL_PARTS_CAP = 60`), surgical single-part output filtering, and `sprue_inspect(part=...)`.
   - External MIT `dsh-cache-pilot` & `dsh-echo` mounted headless.

## Visual Review Routing (`sprue_preview` & `reel_preview` — Native Vision)

- **Native DSH Image Attachments (No `read_image`, No `:8082` VLM):** Both **`sprue_preview`** (4 canonical static views: `3/4 Front`, `3/4 Back`, `Side`, `Top`) and **`reel_preview`** (up to 4 animated timestamps) composite a **single 2×2 JPEG contact sheet** (`896×896`) directly from the live browser Three.js WebGL stage (`<300 ms`, `0` bytes written to disk, WYSIWYG lighting) with automatic headless Blender fallback (temp PNGs are unlinked immediately after reading bytes so previews never pile up on disk).
- **Hard Provider Gate (OpenRouter-Proof):** Both tools inspect the active agent route (`provider` + `llm.resolveModelInfo()`) and emit native `{ type: 'image', attachment }` blocks **only** for configured local/zero-cost providers (`visionProviders: ['llama-local', 'akqui-litellm']`) whose model declares `image` input — external paid routes like `openrouter` are blocked in code.
- **Mechanical Anti-Loop Caps:** Each tool enforces a **1-shot cap per unchanged `(scene, rev)` / `(scene, reel, updatedAt)`** plus a per-turn visual cap (`maxVisualPerTurn: 2`), preventing over-eager image loops mechanically without prompt nudging. (`sprue_pilot` is automatically hidden in `studioMode` when no external `pilotProvider` is configured.)
