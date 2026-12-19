// src/core/brief.ts
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, normalize } from "node:path";
var PROTECTED_RE = /(?:^|[/\\])\.dsh(?:[/\\](?:sprue|kitbox|plinth|wright)(?:[/\\]|$)|$)/i;
var MUTATING_FS_TOOLS = /* @__PURE__ */ new Set(["write", "edit", "apply_patch"]);
var MUTATING_STUDIO_TOOLS = /* @__PURE__ */ new Set([
  "sprue_patch_part",
  "sprue_generate",
  "sprue_import",
  "sprue_remove",
  "plinth_compose",
  "kitbox_save",
  "kitbox_stash_current",
  "kitbox_fork",
  "kitbox_load",
  "kitbox_remove"
]);
var MUTATING_SCENE_ACTIONS = /* @__PURE__ */ new Set(["new", "clear", "save_as"]);
var tmpSeq = 0;
async function atomicWrite(path, content) {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  try {
    await writeFile(tmp, content, "utf8");
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => void 0);
    throw err;
  }
}
function isProtectedStorePath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return false;
  const norm = normalize(rawPath.trim());
  return PROTECTED_RE.test(norm);
}
function checkStoreShield(toolName, args) {
  if (!MUTATING_FS_TOOLS.has(toolName)) return null;
  const candidate = args?.file_path ?? args?.path ?? args?.target;
  if (isProtectedStorePath(candidate)) {
    return `dsh-wright store shield: direct ${toolName} on protected Wunderkammer store (${String(candidate)}) is forbidden \u2014 use sprue_*, kitbox_*, plinth_*, or wright_* tools instead`;
  }
  return null;
}
function checkPostureLock(brief, toolName, args) {
  if (!brief || brief.lockedBy !== "human") return null;
  if (brief.mode !== "plan" && brief.mode !== "review") return null;
  const isMutatingScene = toolName === "sprue_scene" && typeof args?.action === "string" && MUTATING_SCENE_ACTIONS.has(args.action);
  if (MUTATING_STUDIO_TOOLS.has(toolName) || isMutatingScene) {
    return `dsh-wright posture lock: Studio is pinned to "${brief.mode}" by human \u2014 mutating tool "${toolName}" is blocked until unlocked or switched to "build"`;
  }
  return null;
}
function createDefaultBrief() {
  return {
    rev: 0,
    mode: "build",
    lockedBy: "auto",
    goal: "",
    scale: "z-up mm",
    craftMode: "",
    hierarchy: [],
    zones: [],
    palette: [],
    constraints: [],
    pinnedAssets: [],
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
function renderCompass(brief, activeScene) {
  const parts = [
    `[WUNDERKAMMER \xB7 ${brief.mode.toUpperCase()}${brief.lockedBy === "human" ? " (PINNED)" : ""}]`,
    activeScene ? `Scene: ${activeScene}` : null,
    brief.craftMode ? `Craft: ${brief.craftMode}` : null,
    brief.goal ? `Goal: ${brief.goal}` : null,
    brief.scale ? `Scale: ${brief.scale}` : null,
    brief.hierarchy && brief.hierarchy.length > 0 ? `Tree: ${brief.hierarchy.slice(0, 6).join("; ")}` : null,
    brief.zones.length > 0 ? `Zones: ${brief.zones.join(", ")}` : null,
    brief.palette.length > 0 ? `Palette: ${brief.palette.join(", ")}` : null,
    brief.pinnedAssets.length > 0 ? `Kitbox: ${brief.pinnedAssets.slice(0, 12).join(", ")}` : null,
    brief.constraints.length > 0 ? `Rules: ${brief.constraints.join("; ")}` : null
  ].filter(Boolean);
  const text = parts.join(" | ");
  return text.length > 560 ? `${text.slice(0, 557)}...` : text;
}
var WrightStore = class {
  rootDir;
  writeChain = Promise.resolve();
  cached = null;
  constructor(rootDir) {
    this.rootDir = rootDir;
  }
  /** Last known SceneBrief in memory (sync accessor for systemPrompt.context). */
  getCached() {
    return this.cached;
  }
  withLock(fn) {
    const prev = this.writeChain;
    let release;
    this.writeChain = new Promise((resolve) => {
      release = resolve;
    });
    return prev.then(fn).finally(release);
  }
  statePath() {
    return join(this.rootDir, "state.json");
  }
  async read() {
    try {
      const raw = await readFile(this.statePath(), "utf8");
      const parsed = JSON.parse(raw);
      const brief = { ...createDefaultBrief(), ...parsed };
      this.cached = brief;
      return brief;
    } catch {
      const brief = createDefaultBrief();
      this.cached = brief;
      return brief;
    }
  }
  async update(patch, actor = "auto") {
    return this.withLock(async () => {
      const cur = await this.read();
      if (patch.mode && patch.mode !== cur.mode && cur.lockedBy === "human" && actor === "auto") {
        throw new Error(`dsh-wright: mode is pinned to "${cur.mode}" by human \u2014 cannot shift to "${patch.mode}" automatically`);
      }
      const next = {
        ...cur,
        ...patch,
        rev: cur.rev + 1,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      await mkdir(this.rootDir, { recursive: true });
      await atomicWrite(this.statePath(), JSON.stringify(next, null, 2));
      this.cached = next;
      return next;
    });
  }
};
export {
  WrightStore,
  checkPostureLock,
  checkStoreShield,
  createDefaultBrief,
  isProtectedStorePath,
  renderCompass
};
//# sourceMappingURL=core.mjs.map
