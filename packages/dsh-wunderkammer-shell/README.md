# dsh-wunderkammer-shell

Zero-fork 3D Studio shell (*Basteltisch*) for **[Wunderkammer](https://github.com/janpauldahlke/wunderkammer)** — modeled on `dsh-ivory-shell`.

## Capabilities

- Disables built-in software-engineering presets (`standard`, `ptc`, `minimal`, `cordis`) and terminal/file-tree chrome.
- Registers sole **`preset-wunderkammer`** with **zero `tool-bash`** and `readImage`-only FS access.
- Scaffolds and syncs `~/Wunderkammer/Projects/{slug}/` into `ctx.workspaceRegistry` (`studio_create_project`).
- Applies the Workshop/Brass/Slate theme tokens and `WUNDERKAMMER` serif wordmark.

## License

AGPL-3.0-or-later — see [LICENSE](./LICENSE).
