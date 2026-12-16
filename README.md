# Wunderkammer

<p>
  <strong>A Human + Agent Parametric 3D Model-Kit &amp; Diorama Studio built on <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> (<code>dsh</code>)</strong>
</p>

Wunderkammer turns `dsh` into an isolated, zero-fork **3D Studio** (`~/.dsh-wunderkammer`, port **`:3089`**) — keeping your `:3080` coding workbench pure and your `:3088` [Ivory Tower](https://github.com/janpauldahlke/the-ivory-tower) editorial studio untouched.

---

## Architecture Cut (5 Model-Kit Craft Organs)

| Layer | Package | Craft Metaphor | Responsibility |
|---|---|---|---|
| **Shell** | [`dsh-wunderkammer-shell`](./packages/dsh-wunderkammer-shell) | *Basteltisch* (Workbench) | Zero-fork `preset-wunderkammer` (**no `tool-bash`**), Workshop/Brass/Slate palette, `~/Wunderkammer/Projects/{slug}/` shelf |
| **Control** | [`dsh-wright`](./packages/dsh-wright) | *Baumeister* (Master Builder) | `Plan · Build · Review` postures, compaction-proof **SceneBrief** (`<= 560` chars), hard `.dsh/*` store shield (`ctx.tools.guard`) |
| **Craft** | [`dsh-sprue`](./packages/dsh-sprue) | *Spritzgussrahmen* (Sprue Runner) | Single-asset parametric Sand3D drafter (`Dust`), `bpy` sidecar build, surgical `@part:`/`@face:` patching, `sprue_health`, live Three.js stage |
| **Vault** | [`dsh-kitbox`](./packages/dsh-kitbox) | *Teilekiste* (Spare-Parts Box) | Named reusable *Musterstück* Sand3D asset library — draft 1 object at a time on `dsh-sprue`, stash cleanly without clobbering scenes |
| **Scene** | [`dsh-plinth`](./packages/dsh-plinth) | *Dioramasockel* (Display Plinth) | Deterministic scatter (`grid`, `ring`, `vogel-spiral`, `poisson`, `line`) + collision-free multi-asset scene composition (`kb_<slug>__<def>`) |

- **External MIT Companion:** [`dsh-cache-pilot`](https://github.com/janpauldahlke/dsh-cache-pilot) mounted headless (`uiMode: 'headless'`).
- **Docs:** [Architecture](./docs/architecture.md) · [Consolidation Review](./docs/consolidation-review.md)

---

## Quickstart

```sh
# 1. Start the aligned local 3D model stack:
local-sprue                # Mode 1 (Default — Akqui runner + Dust 9B :8081 + Gemma-4-12B pilot :8082)
# OR:
local-sprue --local        # Mode 2 (Offline Local — Qwen4-35B :8080 + Dust 4B :8081)

# 2. Boot Wunderkammer Studio (:3089, ~/.dsh-wunderkammer, zero symlinks):
local-wunderkammer         # (or: pnpm start)
```

## Development

```sh
pnpm install
pnpm run build
pnpm test
pnpm run verify:conformance
```

## License

AGPL-3.0-or-later — see [LICENSE](./LICENSE).
