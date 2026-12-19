// src/core/store.ts
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
var SLUG_RE = /^[a-z][a-z0-9_-]{0,63}$/;
var DEF_SIG_RE = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/gm;
var PREFERRED_ROOTS = /* @__PURE__ */ new Set(["scene", "main", "root"]);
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
function normalizeSlug(raw) {
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+/, "");
  if (!SLUG_RE.test(s)) {
    throw new Error(`kitbox: invalid asset slug ${JSON.stringify(raw)} (must start with a-z, allowed a-z0-9_-, max 64 chars)`);
  }
  return s;
}
function isCallableZeroArg(rawParams) {
  const cleaned = rawParams.replace(/#[^\n]*/g, "").trim();
  if (!cleaned) return true;
  for (const part of cleaned.split(",")) {
    const p = part.trim();
    if (!p || p === "/" || p === "*" || p.startsWith("*")) continue;
    if (!p.includes("=")) return false;
  }
  return true;
}
function extractTopLevelDefs(source) {
  const defs = [];
  DEF_SIG_RE.lastIndex = 0;
  let m;
  while ((m = DEF_SIG_RE.exec(source)) !== null) {
    defs.push(m[1]);
  }
  return defs;
}
function resolveEntryDef(source) {
  const all = [];
  DEF_SIG_RE.lastIndex = 0;
  let m;
  while ((m = DEF_SIG_RE.exec(source)) !== null) {
    all.push({ name: m[1], zeroArg: isCallableZeroArg(m[2] ?? "") });
  }
  if (all.length === 0) return null;
  const preferred = all.find((d) => d.zeroArg && PREFERRED_ROOTS.has(d.name));
  if (preferred) return preferred.name;
  const zeroArg = all.find((d) => d.zeroArg);
  if (zeroArg) return zeroArg.name;
  return all[0].name;
}
var KitboxStore = class {
  rootDir;
  writeChain = Promise.resolve();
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
  indexPath() {
    return join(this.rootDir, "index.json");
  }
  assetPath(slug) {
    return join(this.rootDir, "assets", `${slug}.py`);
  }
  async readIndex() {
    try {
      const raw = await readFile(this.indexPath(), "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === 1 && parsed.assets && typeof parsed.assets === "object") {
        return parsed;
      }
    } catch {
    }
    return { version: 1, assets: {} };
  }
  async writeIndex(idx) {
    await mkdir(join(this.rootDir, "assets"), { recursive: true });
    await atomicWrite(this.indexPath(), JSON.stringify(idx, null, 2));
  }
  async save(input) {
    return this.withLock(async () => {
      const slug = normalizeSlug(input.slug);
      const source = input.source.trimEnd() + "\n";
      const defs = extractTopLevelDefs(source);
      if (defs.length === 0) {
        throw new Error(`kitbox: asset "${slug}" contains no top-level def blocks`);
      }
      await mkdir(join(this.rootDir, "assets"), { recursive: true });
      await atomicWrite(this.assetPath(slug), source);
      const idx = await this.readIndex();
      const meta = {
        slug,
        entryDef: resolveEntryDef(source) ?? defs[0],
        defs,
        tags: (input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
        ...input.notes ? { notes: input.notes.trim() } : {},
        ...input.bboxMm !== void 0 ? { bboxMm: input.bboxMm } : {},
        chars: source.length,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      idx.assets[slug] = meta;
      await this.writeIndex(idx);
      return meta;
    });
  }
  async list(tag) {
    const idx = await this.readIndex();
    const cleanTag = tag?.trim().toLowerCase();
    return Object.values(idx.assets).filter((a) => !cleanTag ? true : a.tags.includes(cleanTag)).sort((a, b) => a.slug.localeCompare(b.slug));
  }
  async get(slugRaw) {
    const slug = normalizeSlug(slugRaw);
    const idx = await this.readIndex();
    const meta = idx.assets[slug];
    if (!meta) return null;
    try {
      const source = await readFile(this.assetPath(slug), "utf8");
      return { meta, source };
    } catch {
      return null;
    }
  }
  async fork(input) {
    return this.withLock(async () => {
      const fromSlug = normalizeSlug(input.fromSlug);
      const toSlug = normalizeSlug(input.toSlug);
      const idx = await this.readIndex();
      const baseMeta = idx.assets[fromSlug];
      if (!baseMeta) {
        throw new Error(`kitbox: source asset "${fromSlug}" not found`);
      }
      let source = await readFile(this.assetPath(fromSlug), "utf8");
      let replacementsApplied = 0;
      for (const rep of input.replacements ?? []) {
        if (!rep.find) continue;
        if (!source.includes(rep.find)) {
          throw new Error(`kitbox: fork replacement target ${JSON.stringify(rep.find)} not found in "${fromSlug}"`);
        }
        source = source.replaceAll(rep.find, rep.replace);
        replacementsApplied += 1;
      }
      source = source.trimEnd() + "\n";
      const defs = extractTopLevelDefs(source);
      if (defs.length === 0) {
        throw new Error(`kitbox: forked asset "${toSlug}" contains no top-level def blocks`);
      }
      await mkdir(join(this.rootDir, "assets"), { recursive: true });
      await atomicWrite(this.assetPath(toSlug), source);
      const nextTags = input.tags !== void 0 ? input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean) : [...baseMeta.tags];
      const nextNotes = input.notes !== void 0 ? input.notes.trim() : baseMeta.notes;
      const nextBbox = input.bboxMm !== void 0 ? input.bboxMm : baseMeta.bboxMm;
      const meta = {
        slug: toSlug,
        entryDef: resolveEntryDef(source) ?? defs[0],
        defs,
        tags: nextTags,
        ...nextNotes ? { notes: nextNotes } : {},
        ...nextBbox !== void 0 ? { bboxMm: nextBbox } : {},
        chars: source.length,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      idx.assets[toSlug] = meta;
      await this.writeIndex(idx);
      return { meta, source, replacementsApplied };
    });
  }
  async remove(slugRaw) {
    return this.withLock(async () => {
      const slug = normalizeSlug(slugRaw);
      const idx = await this.readIndex();
      if (!(slug in idx.assets)) return false;
      delete idx.assets[slug];
      await rm(this.assetPath(slug), { force: true });
      await this.writeIndex(idx);
      return true;
    });
  }
};
export {
  KitboxStore,
  extractTopLevelDefs,
  normalizeSlug,
  resolveEntryDef
};
//# sourceMappingURL=core.mjs.map
