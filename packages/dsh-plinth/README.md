# dsh-plinth

Diorama display base (*Dioramasockel*) for **[Wunderkammer](https://github.com/janpauldahlke/wunderkammer)** — deterministic seeded scatter layouts and collision-free multi-asset scene composition from `dsh-kitbox` straight onto `dsh-sprue`.

## Tools

- `plinth_scatter` — Deterministic seeded 3D placements in z-up mm (`grid`, `ring`, `vogel-spiral`, `poisson`, `line`) with center exclusion, scale range, and yaw controls.
- `plinth_compose` — Loads named assets from `dsh-kitbox`, namespaces every top-level `def` (`kb_<slug>__<def>`) to eliminate collisions, wraps optional ground slab & sun light, and builds directly via `dsh-sprue`.

## License

AGPL-3.0-or-later — see [LICENSE](./LICENSE).
