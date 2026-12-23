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

// src/core/horizon.ts
import { createHash } from "node:crypto";
import { mkdir as mkdir2, readFile as readFile2, rename as rename2, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";
import { join as join2 } from "node:path";
var MAX_HORIZON_NEXT = 3;
var MAX_HORIZON_DONE = 12;
var MAX_SUMMARY_CHARS = 160;
var MAX_DELTA_CHARS = 280;
var tmpSeq2 = 0;
async function atomicWrite2(path, content) {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq2}.tmp`;
  try {
    await writeFile2(tmp, content, "utf8");
    await rename2(tmp, path);
  } catch (err) {
    await rm2(tmp, { force: true }).catch(() => void 0);
    throw err;
  }
}
function sanitizeKey(raw, fallback = "default") {
  const cleaned = String(raw ?? "").trim().replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 96);
  return cleaned || fallback;
}
function makeBeatId(summary, salt = "") {
  return `b-${createHash("sha256").update(`${summary}|${salt}`).digest("hex").slice(0, 8)}`;
}
function parseBeatInput(raw, explicitGate) {
  const trimmed = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!trimmed) {
    throw new Error("dsh-wright horizon: beat summary must be non-empty");
  }
  let gate = explicitGate === "dailies" || explicitGate === "auto" ? explicitGate : "auto";
  let summary = trimmed;
  const m = /^\[(dailies|auto)\]\s*(.+)$/i.exec(trimmed);
  if (m) {
    if (!explicitGate) {
      gate = m[1].toLowerCase() === "dailies" ? "dailies" : "auto";
    }
    summary = m[2].trim();
  }
  if (!summary) {
    throw new Error("dsh-wright horizon: beat summary must be non-empty after gate tag");
  }
  if (summary.length > MAX_SUMMARY_CHARS) {
    summary = `${summary.slice(0, MAX_SUMMARY_CHARS - 1)}\u2026`;
  }
  return {
    id: makeBeatId(summary, gate),
    summary,
    gate
  };
}
function createEmptyHorizon(sessionId, linkedScene = null) {
  return {
    sessionId,
    rev: 0,
    phase: "",
    linkedScene,
    inFlight: null,
    next: [],
    done: [],
    awaitingHuman: null,
    blocked: null,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
function isHorizonEmpty(h) {
  return !h.phase && !h.inFlight && h.next.length === 0 && h.done.length === 0 && !h.awaitingHuman && !h.blocked;
}
function hasPendingWork(h) {
  return Boolean(h.inFlight || h.next.length > 0 || h.awaitingHuman);
}
function renderHorizonDelta(h, activeScene) {
  if (isHorizonEmpty(h)) return "";
  const parts = ["[WRIGHT \xB7 HORIZON]"];
  if (h.phase) parts.push(`Phase: ${h.phase}`);
  if (h.linkedScene && activeScene && h.linkedScene !== activeScene) {
    parts.push(`Scene: ${h.linkedScene} (stage=${activeScene})`);
  } else if (h.linkedScene) {
    parts.push(`Scene: ${h.linkedScene}`);
  }
  if (h.awaitingHuman) {
    parts.push(`DAILIES GATE: awaiting human review on "${h.awaitingHuman.summary}"`);
  } else if (h.inFlight) {
    parts.push(`InFlight[${h.inFlight.gate}]: ${h.inFlight.summary}`);
  }
  if (h.next.length > 0) {
    const nextStr = h.next.map((b, i) => `${i + 1}.[${b.gate}] ${b.summary}`).join(" ");
    parts.push(`Next: ${nextStr}`);
  }
  if (h.blocked) {
    parts.push(`BLOCKED: ${h.blocked.reason}`);
  }
  const line = parts.join(" | ");
  return line.length > MAX_DELTA_CHARS ? `${line.slice(0, MAX_DELTA_CHARS - 1)}\u2026` : line;
}
var HorizonStore = class {
  rootDir;
  writeChain = Promise.resolve();
  cache = /* @__PURE__ */ new Map();
  constructor(rootDir) {
    this.rootDir = rootDir;
  }
  withLock(fn) {
    const prev = this.writeChain;
    let release;
    this.writeChain = new Promise((resolve) => {
      release = resolve;
    });
    return prev.then(fn).finally(release);
  }
  horizonDir() {
    return join2(this.rootDir, "horizons");
  }
  sceneDir() {
    return join2(this.rootDir, "scenes");
  }
  horizonPath(sessionId) {
    return join2(this.horizonDir(), `${sanitizeKey(sessionId, "default")}.json`);
  }
  scenePath(sceneId) {
    return join2(this.sceneDir(), `${sanitizeKey(sceneId, "current")}.json`);
  }
  getCached(sessionId) {
    return this.cache.get(sanitizeKey(sessionId, "default")) ?? null;
  }
  async read(sessionId) {
    const key = sanitizeKey(sessionId, "default");
    try {
      const raw = await readFile2(this.horizonPath(key), "utf8");
      const parsed = JSON.parse(raw);
      const h = {
        ...createEmptyHorizon(sessionId),
        ...parsed,
        sessionId: parsed.sessionId || sessionId,
        next: Array.isArray(parsed.next) ? parsed.next.slice(0, MAX_HORIZON_NEXT) : [],
        done: Array.isArray(parsed.done) ? parsed.done.slice(0, MAX_HORIZON_DONE) : []
      };
      this.cache.set(key, h);
      return h;
    } catch {
      const empty = createEmptyHorizon(sessionId);
      this.cache.set(key, empty);
      return empty;
    }
  }
  async readSceneResume(sceneId, currentSessionId) {
    if (!sceneId || !sceneId.trim()) return null;
    try {
      const raw = await readFile2(this.scenePath(sceneId), "utf8");
      const ptr = JSON.parse(raw);
      if (!ptr || typeof ptr.lastSessionId !== "string") return null;
      if (ptr.pendingCount <= 0 && !ptr.awaitingHuman) return null;
      if (currentSessionId && sanitizeKey(ptr.lastSessionId) === sanitizeKey(currentSessionId)) {
        return null;
      }
      const source = await this.read(ptr.lastSessionId);
      if (source.linkedScene !== sceneId || !hasPendingWork(source)) {
        return null;
      }
      return ptr;
    } catch {
      return null;
    }
  }
  async clearScenePointerIfOwned(sceneId, ownerKey, maxRev) {
    try {
      const raw = await readFile2(this.scenePath(sceneId), "utf8");
      const existing = JSON.parse(raw);
      const sameOwner = sanitizeKey(existing?.lastSessionId) === ownerKey;
      const revOk = maxRev === void 0 || typeof existing?.sourceRev !== "number" || existing.sourceRev <= maxRev;
      if (sameOwner && revOk) {
        await rm2(this.scenePath(sceneId), { force: true });
      }
    } catch {
    }
  }
  async persist(h, prevLinkedScene) {
    const key = sanitizeKey(h.sessionId, "default");
    await mkdir2(this.horizonDir(), { recursive: true });
    await atomicWrite2(this.horizonPath(key), JSON.stringify(h, null, 2));
    this.cache.set(key, h);
    if (prevLinkedScene && prevLinkedScene !== h.linkedScene) {
      await this.clearScenePointerIfOwned(prevLinkedScene, key, h.rev);
    }
    if (h.linkedScene) {
      await mkdir2(this.sceneDir(), { recursive: true });
      const pendingCount = (h.inFlight ? 1 : 0) + h.next.length;
      if (pendingCount > 0 || h.awaitingHuman) {
        const ptr = {
          sceneId: h.linkedScene,
          lastSessionId: h.sessionId,
          sourceRev: h.rev,
          phase: h.phase,
          inFlightSummary: h.inFlight?.summary ?? null,
          nextCount: h.next.length,
          pendingCount,
          awaitingHuman: Boolean(h.awaitingHuman),
          updatedAt: h.updatedAt
        };
        await atomicWrite2(this.scenePath(h.linkedScene), JSON.stringify(ptr, null, 2));
      } else {
        await this.clearScenePointerIfOwned(h.linkedScene, key, h.rev);
      }
    }
    return h;
  }
  async plan(sessionId, opts) {
    return this.withLock(async () => {
      const cur = await this.read(sessionId);
      let nextBeats = cur.next;
      if (opts.next !== void 0) {
        if (!Array.isArray(opts.next)) {
          throw new Error("dsh-wright horizon: next must be an array of 0-3 beat strings");
        }
        if (opts.next.length > MAX_HORIZON_NEXT) {
          throw new Error(
            `dsh-wright horizon: next is capped at ${MAX_HORIZON_NEXT} beats (got ${opts.next.length}) \u2014 keep plans tight and rotating`
          );
        }
        nextBeats = opts.next.map((raw) => parseBeatInput(raw));
      }
      const phase = typeof opts.phase === "string" ? opts.phase.trim().slice(0, 48) : cur.phase;
      const updated = {
        ...cur,
        rev: cur.rev + 1,
        phase,
        linkedScene: opts.sceneId !== void 0 ? opts.sceneId : cur.linkedScene,
        next: nextBeats,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      return this.persist(updated, cur.linkedScene);
    });
  }
  async start(sessionId, opts) {
    return this.withLock(async () => {
      const cur = await this.read(sessionId);
      if (cur.awaitingHuman && !opts.humanApproved) {
        throw new Error(
          `dsh-wright horizon: dailies gate is active on "${cur.awaitingHuman.summary}" \u2014 present the live 60 FPS stage to the human for eyes-on feedback first, or pass humanApproved=true after they approve`
        );
      }
      let beat;
      let remainingNext = [...cur.next];
      const rawSummary = typeof opts.summary === "string" ? opts.summary.trim() : "";
      if (rawSummary) {
        beat = parseBeatInput(rawSummary, opts.gate);
        if (remainingNext.length > 0) {
          const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
          const targetNorm = norm(beat.summary);
          const targetWords = new Set(targetNorm.split(" ").filter((w) => w.length >= 3));
          const exactIdx = remainingNext.findIndex((b) => norm(b.summary) === targetNorm);
          if (exactIdx >= 0) {
            remainingNext.splice(exactIdx, 1);
          } else {
            const headNorm = norm(remainingNext[0].summary);
            const headWords = headNorm.split(" ").filter((w) => w.length >= 3);
            const overlap = headWords.length > 0 ? headWords.filter((w) => targetWords.has(w)).length / headWords.length : 0;
            if (headNorm.length >= 8 && (targetNorm.startsWith(headNorm) || headNorm.startsWith(targetNorm)) || overlap >= 0.65) {
              remainingNext = remainingNext.slice(1);
            }
          }
        }
      } else if (remainingNext.length > 0) {
        beat = remainingNext.shift();
        if (opts.gate) beat = { ...beat, gate: opts.gate };
      } else {
        throw new Error('dsh-wright horizon: provide a non-empty summary or queue beats via op="plan" first');
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const updated = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: opts.sceneId !== void 0 ? opts.sceneId : cur.linkedScene,
        inFlight: { ...beat, since: now },
        next: remainingNext,
        awaitingHuman: null,
        blocked: null,
        updatedAt: now
      };
      return this.persist(updated, cur.linkedScene);
    });
  }
  async done(sessionId, opts) {
    return this.withLock(async () => {
      const cur = await this.read(sessionId);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      let beat;
      if (typeof opts.summary === "string" && opts.summary.trim()) {
        beat = parseBeatInput(opts.summary, opts.gate ?? cur.inFlight?.gate);
      } else if (cur.inFlight) {
        beat = {
          id: cur.inFlight.id,
          summary: cur.inFlight.summary,
          gate: opts.gate ?? cur.inFlight.gate
        };
      } else {
        throw new Error('dsh-wright horizon: no in-flight beat to complete (pass summary or call op="start" first)');
      }
      const item = {
        id: beat.id,
        summary: beat.summary,
        gate: beat.gate,
        ...typeof opts.verify === "string" && opts.verify.trim() ? { verify: opts.verify.trim().slice(0, 200) } : {},
        ...typeof opts.receipt === "string" && opts.receipt.trim() ? { receipt: opts.receipt.trim().slice(0, 200) } : {},
        at: now
      };
      const handoffRequired = beat.gate === "dailies";
      const updated = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: opts.sceneId !== void 0 ? opts.sceneId : cur.linkedScene,
        inFlight: null,
        done: [item, ...cur.done].slice(0, MAX_HORIZON_DONE),
        awaitingHuman: handoffRequired ? {
          beatId: item.id,
          summary: item.summary,
          ...item.receipt ? { receipt: item.receipt } : {},
          since: now
        } : cur.awaitingHuman,
        updatedAt: now
      };
      const saved = await this.persist(updated, cur.linkedScene);
      return { horizon: saved, item, handoffRequired };
    });
  }
  async approveDailies(sessionId, opts = {}) {
    return this.withLock(async () => {
      const cur = await this.read(sessionId);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const done = [...cur.done];
      const trimmedNote = typeof opts.note === "string" ? opts.note.trim().slice(0, 200) : "";
      if (trimmedNote && done.length > 0) {
        done[0] = { ...done[0], note: trimmedNote };
      }
      const updated = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: opts.sceneId !== void 0 ? opts.sceneId : cur.linkedScene,
        done,
        awaitingHuman: null,
        updatedAt: now
      };
      return this.persist(updated, cur.linkedScene);
    });
  }
  async block(sessionId, reason, sceneId) {
    const clean = String(reason ?? "").trim().slice(0, 200);
    if (!clean) throw new Error("dsh-wright horizon: block reason must be non-empty");
    return this.withLock(async () => {
      const cur = await this.read(sessionId);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const updated = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: sceneId !== void 0 ? sceneId : cur.linkedScene,
        blocked: { reason: clean, since: now },
        updatedAt: now
      };
      return this.persist(updated, cur.linkedScene);
    });
  }
  async unblock(sessionId, sceneId) {
    return this.withLock(async () => {
      const cur = await this.read(sessionId);
      const updated = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: sceneId !== void 0 ? sceneId : cur.linkedScene,
        blocked: null,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      return this.persist(updated, cur.linkedScene);
    });
  }
  /**
   * Adopt unfinished beats from the scene's last active chat into `targetSessionId`.
   * Verifies `source.linkedScene === sceneId` and refuses to overwrite a non-empty
   * target horizon unless `opts.force === true`.
   */
  async resumeFromScene(targetSessionId, sceneId, opts) {
    return this.withLock(async () => {
      if (!sceneId || !sceneId.trim()) return null;
      let ptr = null;
      try {
        const raw = await readFile2(this.scenePath(sceneId), "utf8");
        ptr = JSON.parse(raw);
      } catch {
        return null;
      }
      if (!ptr || typeof ptr.lastSessionId !== "string") return null;
      if (ptr.pendingCount <= 0 && !ptr.awaitingHuman) return null;
      if (sanitizeKey(ptr.lastSessionId) === sanitizeKey(targetSessionId)) return null;
      const source = await this.read(ptr.lastSessionId);
      if (source.linkedScene !== sceneId) {
        throw new Error(
          `dsh-wright horizon: scene "${sceneId}" pointer references session "${ptr.lastSessionId}", which is now linked to "${source.linkedScene ?? "(none)"}" \u2014 refusing mismatched resume`
        );
      }
      if (!hasPendingWork(source)) return null;
      const cur = await this.read(targetSessionId);
      if (!isHorizonEmpty(cur) && opts?.force !== true) {
        throw new Error(
          `dsh-wright horizon: target session "${targetSessionId}" already has an active horizon \u2014 clear it or pass force: true to overwrite`
        );
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const adopted = {
        sessionId: targetSessionId,
        rev: cur.rev + 1,
        phase: source.phase || cur.phase,
        linkedScene: sceneId,
        inFlight: source.inFlight,
        next: source.next.slice(0, MAX_HORIZON_NEXT),
        done: source.done.slice(0, 5),
        awaitingHuman: source.awaitingHuman,
        blocked: source.blocked,
        updatedAt: now
      };
      const saved = await this.persist(adopted, cur.linkedScene);
      return { horizon: saved, resumedFromSessionId: ptr.lastSessionId };
    });
  }
  async clear(sessionId, sceneId) {
    return this.withLock(async () => {
      const cur = await this.read(sessionId);
      const empty = {
        ...createEmptyHorizon(sessionId, sceneId !== void 0 ? sceneId : cur.linkedScene),
        rev: cur.rev + 1,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      return this.persist(empty, cur.linkedScene);
    });
  }
};
export {
  HorizonStore,
  MAX_HORIZON_DONE,
  MAX_HORIZON_NEXT,
  WrightStore,
  checkPostureLock,
  checkStoreShield,
  createDefaultBrief,
  createEmptyHorizon,
  hasPendingWork,
  isHorizonEmpty,
  isProtectedStorePath,
  parseBeatInput,
  renderCompass,
  renderHorizonDelta,
  sanitizeKey
};
//# sourceMappingURL=core.mjs.map
