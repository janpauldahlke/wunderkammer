// src/host/index.ts
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join as join3, resolve } from "node:path";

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
    this.writeChain = new Promise((resolve2) => {
      release = resolve2;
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
    this.writeChain = new Promise((resolve2) => {
      release = resolve2;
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

// src/host/index.ts
var name = "dsh-wright";
var inject = [];
function msg(err) {
  return err instanceof Error ? err.message : String(err);
}
function renderJson(_args, value) {
  return [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.end(body);
}
function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve2, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`body exceeds ${limit} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve2({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve2(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}
function extractSessionId(source) {
  const raw = source?.agent?.sessionId ?? source?.agent?.session?.id ?? source?.agent?.session?.header?.id ?? source?.sessionId ?? source?.session?.id ?? source?.session?.header?.id;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}
function buildHorizonTipMessage(text, sessionId, rev) {
  return Object.freeze({
    id: randomUUID(),
    role: "user",
    timestamp: Date.now(),
    content: Object.freeze([Object.freeze({ type: "text", text })]),
    source: Object.freeze({
      kind: "dsh-wright-horizon",
      sessionId,
      rev
    })
  });
}
function withOptionalService(ctx, key, isValid, fn) {
  const read = (c) => {
    try {
      const svc = c?.[key];
      return isValid(svc) ? svc : void 0;
    } catch {
      return void 0;
    }
  };
  if (typeof ctx.inject === "function") {
    ctx.inject([key], (innerCtx) => {
      const svc = read(innerCtx);
      if (svc) fn(innerCtx, svc);
    });
  } else {
    const svc = read(ctx);
    if (svc) fn(ctx, svc);
  }
}
function apply(ctx, rawConfig) {
  const dshHome = process.env.DSH_HOME?.trim() || join3(homedir(), ".dsh-wunderkammer");
  const storeDir = resolve(
    typeof rawConfig?.storeDir === "string" && rawConfig.storeDir.trim() ? rawConfig.storeDir.trim() : process.env.WRIGHT_STORE_DIR?.trim() || join3(dshHome, "wright")
  );
  const store = new WrightStore(storeDir);
  const horizonStore = new HorizonStore(storeDir);
  let spruePeer = null;
  let reelPeer = null;
  let lastActiveSessionId = null;
  const lastDeltaBySession = /* @__PURE__ */ new Map();
  let shieldDenials = 0;
  let postureDenials = 0;
  const errors = [];
  const recordErr = (where, err) => {
    errors.push({ at: (/* @__PURE__ */ new Date()).toISOString(), where, message: msg(err) });
    if (errors.length > 50) errors.splice(0, errors.length - 50);
  };
  const getActiveScene = () => typeof spruePeer?.modelId === "string" && spruePeer.modelId.trim() ? spruePeer.modelId.trim() : null;
  const buildHostReceipt = async () => {
    const tokens = [];
    try {
      if (spruePeer && typeof spruePeer.state === "function") {
        const st = await spruePeer.state();
        const scene = typeof st?.activeScene === "string" ? st.activeScene : getActiveScene();
        const rev = typeof st?.rev === "number" ? st.rev : null;
        const parts = Array.isArray(st?.parts) ? st.parts.length : null;
        if (scene) tokens.push(`scene=${scene}`);
        if (rev !== null) tokens.push(`rev=${rev}`);
        if (parts !== null) tokens.push(`parts=${parts}`);
      } else {
        const scene = getActiveScene();
        if (scene) tokens.push(`scene=${scene}`);
      }
    } catch {
    }
    try {
      if (reelPeer && typeof reelPeer.state === "function") {
        const rst = await reelPeer.state();
        const reelObj = rst?.reel;
        const reelName = typeof reelObj?.name === "string" ? reelObj.name : typeof rst?.activeReel === "string" ? rst.activeReel : null;
        const lintObj = rst?.lint;
        if (reelName) {
          if (Array.isArray(lintObj?.issues)) {
            const errs = lintObj.issues.filter((i) => i?.severity === "error").length;
            tokens.push(`reel=${reelName} lintErr=${errs}`);
          } else {
            tokens.push(`reel=${reelName}`);
          }
        }
      }
    } catch {
    }
    return tokens.length > 0 ? tokens.join(" ") : void 0;
  };
  if (typeof ctx.provide === "function") {
    try {
      ctx.provide("wright", store);
    } catch (err) {
      recordErr("provide:wright", err);
    }
  }
  withOptionalService(
    ctx,
    "sprue",
    (v) => Boolean(v && typeof v === "object"),
    (_c, svc) => {
      spruePeer = svc;
    }
  );
  withOptionalService(
    ctx,
    "reel",
    (v) => Boolean(v && typeof v === "object"),
    (_c, svc) => {
      reelPeer = svc;
    }
  );
  const guard = async (where, run) => {
    try {
      return await run();
    } catch (err) {
      recordErr(where, err);
      return { ok: false, error: msg(err) };
    }
  };
  const toolDefs = [
    {
      name: "wright_brief",
      description: "[wright \xB7 control] Read or update the compaction-proof Wunderkammer SceneBrief (goal, scale, zones, palette, constraints, pinned Kitbox assets). Call with empty args to read; pass fields to update.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          goal: { type: "string", description: "Concise scene/model objective." },
          scale: { type: "string", description: 'Scale convention (e.g. "z-up mm, 60m village radius").' },
          craftMode: { type: "string", description: 'Craft discipline label (e.g. "russian-doll", "kitbox-asset", "plinth-diorama").' },
          hierarchy: {
            type: "array",
            items: { type: "string" },
            description: 'Compact Russian-Doll group hierarchy lines (e.g. "scene -> observatory -> dome, orrery").'
          },
          zones: { type: "array", items: { type: "string" }, description: "Named scene zones." },
          palette: { type: "array", items: { type: "string" }, description: "Color/material palette hints." },
          constraints: { type: "array", items: { type: "string" }, description: "Hard design or geometry constraints." },
          pinnedAssets: { type: "array", items: { type: "string" }, description: "Key Kitbox asset slugs for this scene." }
        }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args, exec) => guard("wright_brief", async () => {
        const sid = extractSessionId(exec);
        if (sid) lastActiveSessionId = sid;
        const patch = {};
        if (typeof args.goal === "string") patch.goal = args.goal.trim();
        if (typeof args.scale === "string") patch.scale = args.scale.trim();
        if (typeof args.craftMode === "string") patch.craftMode = args.craftMode.trim();
        if (Array.isArray(args.hierarchy)) patch.hierarchy = args.hierarchy.map(String);
        if (Array.isArray(args.zones)) patch.zones = args.zones.map(String);
        if (Array.isArray(args.palette)) patch.palette = args.palette.map(String);
        if (Array.isArray(args.constraints)) patch.constraints = args.constraints.map(String);
        if (Array.isArray(args.pinnedAssets)) patch.pinnedAssets = args.pinnedAssets.map(String);
        const brief = Object.keys(patch).length > 0 ? await store.update(patch, "auto") : await store.read();
        return { ok: true, brief, compass: renderCompass(brief, getActiveScene()) };
      })
    },
    {
      name: "wright_posture",
      description: "[wright \xB7 control] Shift Wunderkammer studio posture (plan | build | review) unless locked by human.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          mode: { type: "string", enum: ["plan", "build", "review"], description: "Target posture." }
        },
        required: ["mode"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args, exec) => guard("wright_posture", async () => {
        const sid = extractSessionId(exec);
        if (sid) lastActiveSessionId = sid;
        const brief = await store.update({ mode: String(args.mode) }, "auto");
        return { ok: true, mode: brief.mode, lockedBy: brief.lockedBy, compass: renderCompass(brief, getActiveScene()) };
      })
    },
    {
      name: "wright_horizon",
      description: '[wright \xB7 horizon] Chat-owned long-horizon production board (1 inFlight, <=3 next beats tagged [auto] or [dailies], host-verified Clear-Station receipts, and scene resume). Use op="plan" to set phase/next, op="start" to begin a beat (auto-pops next[0] when summary omitted), op="done" to stamp a receipt (pauses at [dailies] human gate), op="approve" after human eyes-on approval, op="resume" to adopt an unfinished scene horizon into this chat, op="block"/"unblock", op="get", or op="clear".',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          op: {
            type: "string",
            enum: ["get", "plan", "start", "done", "approve", "block", "unblock", "resume", "clear"],
            description: "Horizon state-machine operation."
          },
          phase: { type: "string", description: 'For op="plan": short production phase label (e.g. "blockout", "hero-craft", "choreography").' },
          next: {
            type: "array",
            items: { type: "string" },
            description: 'For op="plan": 0-3 upcoming beats; prefix with "[dailies]" for human eyes-on pause gates or "[auto]" (default).'
          },
          summary: { type: "string", description: 'For op="start" / op="done": concise beat summary (optional on start to pop next[0], optional on done to finish inFlight).' },
          gate: {
            type: "string",
            enum: ["auto", "dailies"],
            description: 'Optional explicit gate tag ("auto" or "dailies") for op="start" / op="done".'
          },
          verify: { type: "string", description: 'For op="done": short deterministic check summary (host also auto-stamps scene/rev/parts/reel receipt).' },
          note: { type: "string", description: 'For op="approve": optional human review note.' },
          reason: { type: "string", description: 'For op="block": concrete blocking reason.' },
          scene: { type: "string", description: 'Optional scene id override for op="resume" (defaults to active Sprue scene).' },
          humanApproved: { type: "boolean", description: 'For op="start": set true only after the human approved a [dailies] gate in chat.' }
        },
        required: ["op"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args, exec) => guard("wright_horizon", async () => {
        const sessionId = extractSessionId(exec) ?? lastActiveSessionId ?? "default";
        lastActiveSessionId = sessionId;
        const activeScene = getActiveScene();
        const op = String(args.op ?? "get");
        const gate = args.gate === "dailies" || args.gate === "auto" ? args.gate : void 0;
        if (op === "get") {
          const horizon = await horizonStore.read(sessionId);
          const sceneResume = isHorizonEmpty(horizon) ? await horizonStore.readSceneResume(activeScene, sessionId) : null;
          return {
            ok: true,
            horizon,
            activeScene,
            sceneResume,
            delta: renderHorizonDelta(horizon, activeScene)
          };
        }
        if (op === "plan") {
          const horizon = await horizonStore.plan(sessionId, {
            phase: typeof args.phase === "string" ? args.phase : void 0,
            next: Array.isArray(args.next) ? args.next.map(String) : void 0,
            sceneId: activeScene
          });
          return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) };
        }
        if (op === "start") {
          const horizon = await horizonStore.start(sessionId, {
            summary: typeof args.summary === "string" ? args.summary : void 0,
            gate,
            sceneId: activeScene,
            humanApproved: args.humanApproved === true
          });
          return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) };
        }
        if (op === "done") {
          const receipt = await buildHostReceipt();
          const { horizon, item, handoffRequired } = await horizonStore.done(sessionId, {
            summary: typeof args.summary === "string" ? args.summary : void 0,
            gate,
            verify: typeof args.verify === "string" ? args.verify : void 0,
            receipt,
            sceneId: activeScene
          });
          return {
            ok: true,
            item,
            handoffRequired,
            ...handoffRequired ? {
              guidance: "Dailies beat complete \u2014 hand the live 60 FPS stage to the human operator and ask for their eyes-on feedback before starting the next beat."
            } : {},
            horizon,
            delta: renderHorizonDelta(horizon, activeScene)
          };
        }
        if (op === "approve") {
          const horizon = await horizonStore.approveDailies(sessionId, {
            note: typeof args.note === "string" ? args.note : void 0,
            sceneId: activeScene
          });
          return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) };
        }
        if (op === "block") {
          const horizon = await horizonStore.block(sessionId, String(args.reason ?? ""), activeScene);
          return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) };
        }
        if (op === "unblock") {
          const horizon = await horizonStore.unblock(sessionId, activeScene);
          return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) };
        }
        if (op === "resume") {
          const targetScene = typeof args.scene === "string" && args.scene.trim() ? args.scene.trim() : activeScene;
          if (!targetScene) {
            return { ok: false, error: "no active scene to resume from" };
          }
          const resumed = await horizonStore.resumeFromScene(sessionId, targetScene);
          if (!resumed) {
            return { ok: false, error: `no unfinished horizon found for scene "${targetScene}"` };
          }
          return {
            ok: true,
            resumedFromSessionId: resumed.resumedFromSessionId,
            horizon: resumed.horizon,
            delta: renderHorizonDelta(resumed.horizon, activeScene)
          };
        }
        if (op === "clear") {
          const horizon = await horizonStore.clear(sessionId, activeScene);
          lastDeltaBySession.delete(sessionId);
          return { ok: true, horizon, delta: "" };
        }
        return { ok: false, error: `unknown wright_horizon op: ${op}` };
      })
    }
  ];
  withOptionalService(
    ctx,
    "tools",
    (v) => Boolean(v && typeof v.register === "function"),
    (toolCtx, tools) => {
      for (const def of toolDefs) {
        const dispose = tools.register(def);
        toolCtx.effect(() => dispose, `${name}: tool ${def.name}`);
      }
      if (typeof tools.guard === "function") {
        const disposeShield = tools.guard(
          (exec) => {
            const rawArgs = exec?.arguments !== void 0 ? exec.arguments : exec?.args;
            const argsObj = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : void 0;
            const toolName = String(exec?.name ?? "");
            const denied = checkStoreShield(toolName, argsObj);
            if (denied) {
              shieldDenials += 1;
              return { reason: denied };
            }
            const locked = checkPostureLock(store.getCached(), toolName, argsObj);
            if (locked) {
              postureDenials += 1;
              return { reason: locked };
            }
            return void 0;
          }
        );
        toolCtx.effect(() => disposeShield, `${name}: store shield & posture lock`);
      }
    }
  );
  void store.read().catch((err) => recordErr("warm:brief", err));
  withOptionalService(
    ctx,
    "systemPrompt",
    (v) => Boolean(v && typeof v.context === "function"),
    (promptCtx, systemPrompt) => {
      const disposeContext = systemPrompt.context({
        name: `${name}:scene-brief`,
        order: 500,
        interpolate: false,
        required: true,
        text: () => {
          const brief = store.getCached();
          if (!brief) return "";
          const activeScene = getActiveScene();
          const hasContent = Boolean(activeScene) || brief.goal.length > 0 || brief.zones.length > 0 || brief.palette.length > 0 || brief.constraints.length > 0 || brief.pinnedAssets.length > 0 || brief.lockedBy === "human";
          return hasContent ? renderCompass(brief, activeScene) : "";
        }
      });
      promptCtx.effect(() => disposeContext, `${name}: systemPrompt scene-brief context`);
    }
  );
  if (typeof ctx.on === "function") {
    const disposePreStep = ctx.on(
      "agent/pre-step",
      async (payload, next) => {
        const decision = await next();
        if (!decision || decision.kind !== "enter") return decision;
        try {
          const sessionId = extractSessionId(payload);
          if (!sessionId) return decision;
          lastActiveSessionId = sessionId;
          const horizon = await horizonStore.read(sessionId);
          const delta = renderHorizonDelta(horizon, getActiveScene());
          if (!delta) return decision;
          const prevDelta = lastDeltaBySession.get(sessionId) ?? "";
          if (prevDelta === delta) return decision;
          lastDeltaBySession.set(sessionId, delta);
          if (lastDeltaBySession.size > 128) {
            const oldest = lastDeltaBySession.keys().next().value;
            if (oldest !== void 0) lastDeltaBySession.delete(oldest);
          }
          const baseMessages = Array.isArray(decision.messages) ? decision.messages : Array.isArray(payload?.messages) ? payload.messages : [];
          return {
            ...decision,
            messages: [...baseMessages, buildHorizonTipMessage(delta, sessionId, horizon.rev)]
          };
        } catch (err) {
          recordErr("agent/pre-step:horizon", err);
          return decision;
        }
      },
      { global: true }
    );
    if (typeof disposePreStep === "function") {
      ctx.effect(() => disposePreStep, `${name}: agent/pre-step horizon delta`);
    }
  }
  withOptionalService(
    ctx,
    "webServer",
    (v) => Boolean(v && typeof v.register === "function"),
    (routeCtx, webServer) => {
      const d1 = webServer.register({
        kind: "exact",
        path: "/api/wright/health",
        handler: async (_req, res) => {
          const brief = await store.read();
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: "0.2.0",
            mode: brief.mode,
            lockedBy: brief.lockedBy,
            briefRev: brief.rev,
            activeSessionId: lastActiveSessionId,
            shieldDenials,
            postureDenials,
            observerErrors: errors.length
          });
        }
      });
      routeCtx.effect(() => d1, `${name}: route /api/wright/health`);
      const d2 = webServer.register({
        kind: "exact",
        path: "/api/wright/state",
        handler: async (req, res) => {
          const brief = await store.read();
          const activeScene = getActiveScene();
          const parsedUrl = new URL(req?.url ?? "/api/wright/state", "http://127.0.0.1");
          const requestedSid = parsedUrl.searchParams.get("sessionId")?.trim() || null;
          const resolvedSid = requestedSid ?? lastActiveSessionId;
          const horizon = resolvedSid ? await horizonStore.read(resolvedSid) : null;
          const sceneResume = !horizon || isHorizonEmpty(horizon) ? await horizonStore.readSceneResume(activeScene, resolvedSid ?? void 0) : null;
          sendJson(res, 200, {
            ok: true,
            brief,
            activeScene,
            activeSessionId: resolvedSid,
            compass: renderCompass(brief, activeScene),
            horizon: horizon && !isHorizonEmpty(horizon) ? horizon : null,
            sceneResume
          });
        }
      });
      routeCtx.effect(() => d2, `${name}: route /api/wright/state`);
      const d3 = webServer.register({
        kind: "exact",
        path: "/api/wright/mode",
        handler: async (req, res) => {
          if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "POST required" });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const mode = typeof body.mode === "string" ? body.mode : "";
            if (mode !== "plan" && mode !== "build" && mode !== "review") {
              sendJson(res, 400, { ok: false, error: "mode must be plan | build | review" });
              return;
            }
            const lockedBy = body.lockedBy === "auto" ? "auto" : "human";
            const brief = await store.update({ mode, lockedBy }, "human");
            const activeScene = getActiveScene();
            sendJson(res, 200, { ok: true, brief, activeScene, compass: renderCompass(brief, activeScene) });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) });
          }
        }
      });
      routeCtx.effect(() => d3, `${name}: route /api/wright/mode`);
      const d4 = webServer.register({
        kind: "exact",
        path: "/api/wright/horizon/approve",
        handler: async (req, res) => {
          if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "POST required" });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const sid = typeof body.sessionId === "string" && body.sessionId.trim() || lastActiveSessionId || "default";
            const note = typeof body.note === "string" ? body.note : void 0;
            const horizon = await horizonStore.approveDailies(sid, { note, sceneId: getActiveScene() });
            sendJson(res, 200, { ok: true, horizon });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) });
          }
        }
      });
      routeCtx.effect(() => d4, `${name}: route /api/wright/horizon/approve`);
      const d5 = webServer.register({
        kind: "exact",
        path: "/api/wright/horizon/resume",
        handler: async (req, res) => {
          if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "POST required" });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const sid = typeof body.sessionId === "string" && body.sessionId.trim() || lastActiveSessionId || "default";
            const scene = typeof body.scene === "string" && body.scene.trim() || getActiveScene();
            if (!scene) {
              sendJson(res, 400, { ok: false, error: "no active scene to resume from" });
              return;
            }
            const resumed = await horizonStore.resumeFromScene(sid, scene);
            if (!resumed) {
              sendJson(res, 404, { ok: false, error: `no unfinished horizon found for scene "${scene}"` });
              return;
            }
            sendJson(res, 200, {
              ok: true,
              resumedFromSessionId: resumed.resumedFromSessionId,
              horizon: resumed.horizon
            });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) });
          }
        }
      });
      routeCtx.effect(() => d5, `${name}: route /api/wright/horizon/resume`);
    }
  );
}
export {
  HorizonStore,
  WrightStore,
  apply,
  checkPostureLock,
  checkStoreShield,
  inject,
  name,
  renderCompass,
  renderHorizonDelta
};
//# sourceMappingURL=index.js.map
