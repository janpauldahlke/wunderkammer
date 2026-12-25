#!/bin/sh
# Wunderkammer — Zero-Symlink Monorepo 3D Studio Launcher (`pnpm start` / `local-wunderkammer`).
#
# Modeled directly on the-ivory-tower/scripts/start-studio.sh:
# 1. Builds all workspace packages (`packages/*`) unless `--no-build`.
# 2. Computes a deterministic SHA-256 over all 5 Studio organs + local dsh-cache-pilot.
#    - If changed (or `--sync` / `--sync-packages`), packs fresh `.tgz` tarballs via `pnpm pack`
#      and installs them into `$DSH_WUNDERKAMMER_HOME/profiles/web` with ZERO symlinks.
#    - Otherwise skips reinstall and boots `:3089` immediately.
# 3. Seeds `~/.dsh-wunderkammer/{.env,.credentials.yaml,cordis.patch.yml,profiles/web/cordis.patch.yml}`
#    only when absent (never clobbers live operator config).
#
# Usage:
#   local-wunderkammer                     # build if needed, sync if changed, boot :3089
#   local-wunderkammer --no-open           # boot :3089 without opening browser tab
#   ./scripts/start-studio.sh --sync-packages  # rebuild + repack + install tarballs, then exit
#   ./scripts/start-studio.sh --dump-config    # print composed Cordis config for :3089
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
MONOREPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
SOURCE_DSH_HOME="${HOME}/.dsh"
STUDIO_HOME="${DSH_WUNDERKAMMER_HOME:-${HOME}/.dsh-wunderkammer}"
PROJECTS_ROOT="${WUNDERKAMMER_PROJECTS_ROOT:-${HOME}/Wunderkammer/Projects}"
TARBALL_DIR="${STUDIO_HOME}/tarballs"
SYNC_STAMP_FILE="${TARBALL_DIR}/.monorepo-sync.sha256"
PORT="${WUNDERKAMMER_PORT:-3089}"

STUDIO_RUNTIME_BRICKS="$(MONOREPO_ROOT="$MONOREPO_ROOT" node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  import { join } from "node:path";
  const { STUDIO_ORGANS } = await import(pathToFileURL(join(process.env.MONOREPO_ROOT, "lib/index.js")).href);
  process.stdout.write(STUDIO_ORGANS.map((o) => o.name).join("\n"));
')"
STUDIO_EXTERNAL_NAMES="$(MONOREPO_ROOT="$MONOREPO_ROOT" node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  import { join } from "node:path";
  const { STUDIO_EXTERNAL_PLUGINS } = await import(pathToFileURL(join(process.env.MONOREPO_ROOT, "lib/index.js")).href);
  process.stdout.write((STUDIO_EXTERNAL_PLUGINS || []).map((p) => p.name).join("\n"));
')"
STUDIO_EXTERNAL_PATHS="$(MONOREPO_ROOT="$MONOREPO_ROOT" node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  import { join } from "node:path";
  const { STUDIO_EXTERNAL_PLUGINS } = await import(pathToFileURL(join(process.env.MONOREPO_ROOT, "lib/index.js")).href);
  process.stdout.write((STUDIO_EXTERNAL_PLUGINS || []).map((p) => p.localPath || p.spec).join("\n"));
')"
STUDIO_BRICK_COUNT="$(printf '%s\n' "$STUDIO_RUNTIME_BRICKS" | wc -l | tr -d ' ')"

FORCE_SYNC=0
SYNC_ONLY=0
SKIP_BUILD=0
DUMP_CONFIG=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --sync|--fresh)
      FORCE_SYNC=1
      shift
      ;;
    --sync-packages)
      FORCE_SYNC=1
      SYNC_ONLY=1
      shift
      ;;
    --no-build)
      SKIP_BUILD=1
      shift
      ;;
    --dump-config)
      DUMP_CONFIG=1
      shift
      break
      ;;
    --)
      shift
      break
      ;;
    *)
      break
      ;;
  esac
done

mkdir -p "$STUDIO_HOME/profiles/web" "$PROJECTS_ROOT" "$TARBALL_DIR"
chmod 700 "$STUDIO_HOME"

# 1. Seed credentials & env once as real files (cp -p, NEVER ln -s)
if [ -f "$SOURCE_DSH_HOME/.credentials.yaml" ] && [ ! -f "$STUDIO_HOME/.credentials.yaml" ]; then
  cp -p "$SOURCE_DSH_HOME/.credentials.yaml" "$STUDIO_HOME/.credentials.yaml"
  chmod 600 "$STUDIO_HOME/.credentials.yaml"
fi
if [ -f "$SOURCE_DSH_HOME/.env" ] && [ ! -f "$STUDIO_HOME/.env" ]; then
  cp -p "$SOURCE_DSH_HOME/.env" "$STUDIO_HOME/.env"
  chmod 600 "$STUDIO_HOME/.env"
fi

# 2. Seed home & web-profile cordis.patch.yml ONLY when absent
if [ ! -f "$STUDIO_HOME/cordis.patch.yml" ] && [ -f "$MONOREPO_ROOT/operator/profiles/dsh-wunderkammer-home.cordis.patch.yml" ]; then
  cp -p "$MONOREPO_ROOT/operator/profiles/dsh-wunderkammer-home.cordis.patch.yml" "$STUDIO_HOME/cordis.patch.yml"
  chmod 600 "$STUDIO_HOME/cordis.patch.yml"
fi
if [ ! -f "$STUDIO_HOME/profiles/web/cordis.patch.yml" ] && [ -f "$MONOREPO_ROOT/operator/profiles/dsh-wunderkammer-web.cordis.patch.yml" ]; then
  cp -p "$MONOREPO_ROOT/operator/profiles/dsh-wunderkammer-web.cordis.patch.yml" "$STUDIO_HOME/profiles/web/cordis.patch.yml"
  chmod 600 "$STUDIO_HOME/profiles/web/cordis.patch.yml"
fi

# 3. Build workspace packages from monorepo source
if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "[wunderkammer] building monorepo packages..."
  pnpm --dir "$MONOREPO_ROOT" run build:packages
fi

# 4. Compute deterministic SHA-256 across all Studio organs + external plugins
compute_fingerprint() {
  MONOREPO_ROOT="$MONOREPO_ROOT" STUDIO_RUNTIME_BRICKS="$STUDIO_RUNTIME_BRICKS" STUDIO_EXTERNAL_PATHS="$STUDIO_EXTERNAL_PATHS" node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const path = require("node:path");
    const root = process.env.MONOREPO_ROOT;
    const bricks = (process.env.STUDIO_RUNTIME_BRICKS || "").split(/\s+/).filter(Boolean).sort();
    const extPaths = (process.env.STUDIO_EXTERNAL_PATHS || "").split(/\s+/).filter(Boolean).sort();
    const SKIP_DIRS = new Set(["venv", ".venv", "__pycache__"]);
    const h = crypto.createHash("sha256");
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name)) continue;
          walk(full);
        } else if (ent.isFile() && !ent.name.endsWith(".map") && !ent.name.endsWith(".pyc")) {
          h.update(full);
          h.update(fs.readFileSync(full));
        }
      }
    };
    for (const b of bricks) {
      const pdir = path.join(root, "packages", b);
      for (const rel of ["package.json", "cordis.patch.yml", "icon.svg"]) {
        const fp = path.join(pdir, rel);
        if (fs.existsSync(fp)) { h.update(fp); h.update(fs.readFileSync(fp)); }
      }
      walk(path.join(pdir, "lib"));
      walk(path.join(pdir, "sidecar"));
    }
    for (const ep of extPaths) {
      if (fs.existsSync(ep)) {
        for (const rel of ["package.json", "cordis.patch.yml"]) {
          const fp = path.join(ep, rel);
          if (fs.existsSync(fp)) { h.update(fp); h.update(fs.readFileSync(fp)); }
        }
        walk(path.join(ep, "lib"));
        walk(path.join(ep, "sidecar"));
      } else {
        h.update("ext:" + ep);
      }
    }
    process.stdout.write(h.digest("hex"));
  '
}

all_bricks_installed() {
  [ -f "$STUDIO_HOME/profiles/web/package.json" ] || return 1
  for pkg in $STUDIO_RUNTIME_BRICKS $STUDIO_EXTERNAL_NAMES; do
    [ -f "$STUDIO_HOME/profiles/web/node_modules/$pkg/lib/index.js" ] || return 1
  done
  return 0
}

sync_tarball_packages() {
  target_sha="$1"
  stage_dir="$(mktemp -d "${TARBALL_DIR}/.pack-stage-XXXXXX")"
  trap 'rm -rf "${stage_dir:-}"' EXIT HUP INT TERM

  # Pack all tarballs into a staging directory first so a failed pack never
  # destroys existing working tarballs or node_modules.
  staged_items=""
  for pkg in $STUDIO_RUNTIME_BRICKS; do
    pkg_dir="$MONOREPO_ROOT/packages/$pkg"
    if [ ! -f "$pkg_dir/lib/index.js" ]; then
      echo "[wunderkammer] ERROR: missing built $pkg_dir/lib/index.js" >&2
      rm -rf "$stage_dir"
      exit 1
    fi
    echo "[wunderkammer] packing packages/$pkg -> $stage_dir"
    tgz_path=$(cd "$pkg_dir" && pnpm pack --pack-destination "$stage_dir" | tail -n 1)
    tgz_base="$(basename "$tgz_path")"
    staged_items="${staged_items}${TARBALL_DIR}/${tgz_base}
"
  done

  for ep in $STUDIO_EXTERNAL_PATHS; do
    if [ -d "$ep" ] && [ -f "$ep/package.json" ]; then
      echo "[wunderkammer] packing external $ep -> $stage_dir"
      tgz_path=$(cd "$ep" && pnpm pack --pack-destination "$stage_dir" | tail -n 1)
      tgz_base="$(basename "$tgz_path")"
      staged_items="${staged_items}${TARBALL_DIR}/${tgz_base}
"
    else
      staged_items="${staged_items}${ep}
"
    fi
  done

  # All packs succeeded: now atomically swap staged tarballs into TARBALL_DIR
  # and clear stale node_modules entries before reinstalling.
  rm -f "${TARBALL_DIR:?}"/*.tgz
  for f in "$stage_dir"/*.tgz; do
    if [ -f "$f" ]; then
      mv "$f" "${TARBALL_DIR:?}/"
    fi
  done
  rmdir "$stage_dir"
  trap - EXIT HUP INT TERM

  for pkg in $STUDIO_RUNTIME_BRICKS; do
    rm -rf "${STUDIO_HOME:?}/profiles/web/node_modules/${pkg:?}"
  done

  set --
  OLD_IFS="$IFS"
  IFS='
'
  for item in $staged_items; do
    if [ -n "$item" ]; then
      set -- "$@" "$item"
    fi
  done
  IFS="$OLD_IFS"

  echo "[wunderkammer] installing $# fresh Studio bundles into $STUDIO_HOME/profiles/web (zero symlinks)..."
  env -u DSH_WEB_URL -u DSH_SHELL -u DSH_SESSION_ID -u DSH_PROFILE -u DSH_PROFILE_DIR \
    DSH_HOME="$STUDIO_HOME" dsh plugin --profile web add "$@"

  bad_links=$(find "$STUDIO_HOME" -maxdepth 3 -type l 2>/dev/null || true)
  if [ -n "$bad_links" ]; then
    echo "[wunderkammer] ERROR: unexpected symlinks in $STUDIO_HOME:" >&2
    echo "$bad_links" >&2
    exit 1
  fi

  printf "%s\n" "$target_sha" > "$SYNC_STAMP_FILE"
  echo "[wunderkammer] synced ${STUDIO_BRICK_COUNT}/${STUDIO_BRICK_COUNT} organs + externals cleanly ($(printf '%.12s' "$target_sha"))."
}

CURRENT_SHA="$(compute_fingerprint)"
STAMP_SHA=""
if [ -f "$SYNC_STAMP_FILE" ]; then
  STAMP_SHA="$(cat "$SYNC_STAMP_FILE" 2>/dev/null || true)"
fi

if [ "$FORCE_SYNC" -eq 1 ] || [ "$CURRENT_SHA" != "$STAMP_SHA" ] || ! all_bricks_installed; then
  sync_tarball_packages "$CURRENT_SHA"
else
  echo "[wunderkammer] ${STUDIO_BRICK_COUNT}/${STUDIO_BRICK_COUNT} organs up-to-date ($(printf '%.12s' "$CURRENT_SHA")); skipping reinstall."
fi

if [ "$SYNC_ONLY" -eq 1 ]; then
  exit 0
fi

unset LLAMA_API_KEY LLAMA_API_KEY_FILE

if [ "$DUMP_CONFIG" -eq 1 ]; then
  exec env -u DSH_WEB_URL -u DSH_SHELL -u DSH_SESSION_ID -u DSH_PROFILE -u DSH_PROFILE_DIR \
    WUNDERKAMMER_PROJECTS_ROOT="$PROJECTS_ROOT" \
    DSH_HOME="$STUDIO_HOME" dsh --profile web --dump-config "$@"
fi

exec env -u DSH_WEB_URL -u DSH_SHELL -u DSH_SESSION_ID -u DSH_PROFILE -u DSH_PROFILE_DIR \
  WUNDERKAMMER_PROJECTS_ROOT="$PROJECTS_ROOT" \
  DSH_HOME="$STUDIO_HOME" dsh web --port "$PORT" "$@"
