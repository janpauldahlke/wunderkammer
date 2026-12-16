# dsh-wright

Cache-safe 3D Studio conductor (*Baumeister*) for **[Wunderkammer](https://github.com/janpauldahlke/wunderkammer)** — modeled on `dsh-regisseur`.

## Capabilities

- **Compaction-proof `SceneBrief`** (`wright_brief`) — persists goal, scale, zones, palette, constraints, and pinned Kitbox assets (`<= 560` char compass).
- **`Plan · Build · Review` postures** (`wright_posture`) — with `auto | human` lock authority.
- **Hard `.dsh/*` Store Shield** (`ctx.tools.guard`) — blocks direct `write`/`edit`/`apply_patch` into `.dsh/{sprue,kitbox,plinth,wright}`.

## License

AGPL-3.0-or-later — see [LICENSE](./LICENSE).
