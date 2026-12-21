// src/host/index.ts
import { homedir } from "node:os";
import { join as join2, resolve } from "node:path";

// src/core/store.ts
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// src/core/patterns.ts
var BUILTIN_AT = "2026-12-19T00:00:00.000Z";
function makePattern(slug, entryDef, defs, tags, notes, source) {
  const clean = source.trimEnd() + "\n";
  return {
    meta: {
      slug,
      entryDef,
      defs,
      tags: ["pattern", ...tags],
      notes,
      chars: clean.length,
      updatedAt: BUILTIN_AT
    },
    source: clean
  };
}
var BUILTIN_PATTERNS = [
  makePattern(
    "pattern_terrain_ridged",
    "scene",
    ["scene", "terrain_patch"],
    ["terrain", "landscape", "starter"],
    "Multi-octave ridged Perlin terrain with slope/elevation vertex colors and flat center apron.",
    `import sand3d as s3d
import numpy as np

def scene():
    return s3d.group("ridged_terrain_scene", terrain_patch())

def terrain_patch():
    base = s3d.box("terrain_slab", 20_000, 20_000, 1_200)
    def height(x, y, z):
        r = np.hypot(x, y)
        apron = np.clip((r - 3_500.0) / 3_000.0, 0.0, 1.0)
        n1 = 1.0 - np.abs(s3d.noise(x / 7_500.0, y / 7_500.0, 0.0, seed=11))
        n2 = 1.0 - np.abs(s3d.noise(x / 2_800.0, y / 2_800.0, 0.0, seed=29))
        warp = 0.12 * np.sin(x / 4_000.0 + 0.7 * np.cos(y / 3_500.0))
        h = (n1 * 0.75 + n2 * 0.25 + warp) * apron
        return np.clip(h * 2.0 - 1.0, -1.0, 1.0)
    s3d.displace(base, amount=2_600, size=2_000, noise=height, direction="+Z", faces="top", step=750)
    def tint(x, y, z, n):
        zn = np.clip((z - 1_200.0) / 2_600.0, 0.0, 1.0)
        slope = 1.0 - np.clip(n[2], 0.0, 1.0)
        r = np.clip(0.24 + 0.34 * slope + 0.32 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        g = np.clip(0.36 - 0.12 * slope + 0.36 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        b = np.clip(0.20 + 0.16 * slope + 0.42 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        return np.stack([r, g, b], axis=-1) if np.ndim(x) else (float(r), float(g), float(b))
    s3d.material(base, "rock", color=tint, roughness=0.88)
    return s3d.group("terrain_group", base)
`
  ),
  makePattern(
    "pattern_water_surface",
    "scene",
    ["scene", "water_sheet"],
    ["water", "sea", "starter"],
    "Directional s3d.waves (3-arg x,y,z) water surface with IOR/transmission and coastal depth tint.",
    `import sand3d as s3d
import numpy as np

def scene():
    return s3d.group("water_scene", water_sheet())

def water_sheet():
    sheet = s3d.box("water_surface", 16_000, 16_000, 600)
    w1 = s3d.waves(wavelength=3_600, direction=25, sharpness=0.35, spread=18, seed=3)
    w2 = s3d.waves(wavelength=1_400, direction=-40, sharpness=0.20, spread=25, seed=7)
    def swell(x, y, z):
        return np.clip(0.7 * w1(x, y, z) + 0.3 * w2(x, y, z), -1.0, 1.0)
    s3d.displace(sheet, amount=140, size=1_200, noise=swell, direction="+Z", faces="top", step=500)
    s3d.material(
        sheet,
        "water",
        color="#1b5e7a",
        roughness=0.08,
        opacity=0.86,
        transmission=0.72,
        ior=1.333,
        absorb="#0f3d52",
        absorb_distance=2_000,
    )
    return s3d.group("water_group", sheet)
`
  ),
  makePattern(
    "pattern_russian_doll_building",
    "scene",
    ["scene", "plinth_base", "wall_shell", "gable_roof"],
    ["architecture", "building", "russian-doll", "starter"],
    "Russian-Doll architectural building: single scale constant S, symmetric mullions, local-origin sub-dolls.",
    `import sand3d as s3d

S = 1.0

def scene():
    base = plinth_base()
    walls = s3d.at(wall_shell(), z=int(300 * S))
    roof = s3d.at(gable_roof(), z=int(3_100 * S))
    return s3d.group("russian_doll_building", base, walls, roof)

def plinth_base():
    step = s3d.box("stone_plinth", int(4_800 * S), int(3_600 * S), int(300 * S))
    s3d.material(step, "concrete", color="#8c8a84")
    return s3d.group("plinth_group", step)

def wall_shell():
    body = s3d.box("main_walls", int(4_400 * S), int(3_200 * S), int(2_800 * S))
    s3d.material(body, "ceramic", color="#dfd6c5", roughness=0.85)
    trim = []
    for sx in (-1_300, 0, 1_300):
        win = s3d.at(s3d.box(f"window_frame_{sx}", int(620 * S), int(120 * S), int(980 * S)), x=int(sx * S), y=int(-1_600 * S), z=int(1_100 * S))
        s3d.material(win, "walnut", color="#4e3524")
        trim.append(win)
    return s3d.group("wall_group", body, *trim)

def gable_roof():
    roof = s3d.wedge("gable_cap", int(4_900 * S), int(3_700 * S), int(1_400 * S), top=int(240 * S))
    s3d.material(roof, "copper", color="#4a6e63", roughness=0.55)
    return s3d.group("roof_group", roof)
`
  ),
  makePattern(
    "pattern_fk_figure_rig",
    "scene",
    ["scene", "build_arm"],
    ["character", "rig", "joints", "starter"],
    "Place-first-then-joint FK rig using s3d.local() frames and fresh mirrored limbs (never copy() jointed parts).",
    `import sand3d as s3d

def scene():
    torso = s3d.cylinder("torso", 260, 440)
    s3d.material(torso, "oak", color="#b88d5c")
    head = s3d.at(s3d.sphere("head", 190), z=460)
    s3d.material(head, "oak", color="#c69d6d")
    left_arm = build_arm("L", -1, torso)
    right_arm = build_arm("R", 1, torso)
    return s3d.group("fk_figure_rig", torso, head, left_arm, right_arm)

def build_arm(side, sign, torso):
    sx = sign * 165
    upper = s3d.at(s3d.cylinder(f"upper_arm_{side}", 72, 240), x=sx, z=190)
    s3d.material(upper, "walnut", color="#6f4e37")
    fore = s3d.at(s3d.cylinder(f"forearm_{side}", 60, 220), x=sx, z=-30)
    s3d.material(fore, "oak", color="#b88d5c")
    arm_grp = s3d.group(f"arm_{side}", upper, fore)
    s3d.joint(f"shoulder_{side}", arm_grp, on=s3d.local(torso, x=sx, z=410), kind="revolute", axis="+X", range=(-120, 120))
    s3d.joint(f"elbow_{side}", fore, on=s3d.local(upper, z=10), kind="revolute", axis="+X", range=(-135, 10))
    return arm_grp
`
  )
];
var BUILTIN_PATTERN_MAP = new Map(
  BUILTIN_PATTERNS.map((p) => [p.meta.slug, p])
);

// src/core/store.ts
var SLUG_RE = /^[a-z][a-z0-9_-]{0,63}$/;
var DEF_SIG_RE = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/gm;
var PREFERRED_ROOTS = /* @__PURE__ */ new Set(["scene", "main", "root"]);
var ALLOWED_IMPORTS = /* @__PURE__ */ new Set(["sand3d", "numpy", "math", "random"]);
var BANNED_CALL_RE = /\b(eval|exec|open|__import__|compile|globals|locals)\s*\(/;
function validateKitboxSource(slug, source) {
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const impM = /^(?:import\s+([A-Za-z_][\w.]*)|from\s+([A-Za-z_][\w.]*)\s+import\b)/.exec(trimmed);
    if (impM) {
      const mod = (impM[1] ?? impM[2] ?? "").split(".")[0];
      if (!ALLOWED_IMPORTS.has(mod)) {
        throw new Error(
          `kitbox: asset "${slug}" line ${i + 1} imports forbidden module "${mod}" (only sand3d, numpy, math, and random are allowed)`
        );
      }
    }
    const callM = BANNED_CALL_RE.exec(trimmed);
    if (callM && !trimmed.includes(`.${callM[1]}`)) {
      throw new Error(
        `kitbox: asset "${slug}" line ${i + 1} uses forbidden call "${callM[1]}(...)"`
      );
    }
  }
}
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
function extractPartStandaloneSource(fullSource, partName) {
  const lines = fullSource.split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const defM = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/.exec(line);
    if (defM) {
      const start = i;
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur.trim() === "" || /^\s/.test(cur)) {
          i++;
        } else {
          break;
        }
      }
      blocks.push({ kind: "def", name: defM[1], text: lines.slice(start, i).join("\n").trimEnd() });
    } else {
      const start = i;
      i++;
      while (i < lines.length && !/^def\s+[A-Za-z_]\w*\s*\(/.test(lines[i])) {
        i++;
      }
      const chunk = lines.slice(start, i).join("\n").trimEnd();
      if (chunk.trim()) blocks.push({ kind: "preamble", text: chunk });
    }
  }
  const defMap = /* @__PURE__ */ new Map();
  const defOrder = [];
  for (const b of blocks) {
    if (b.kind === "def" && b.name) {
      defMap.set(b.name, b.text);
      defOrder.push(b.name);
    }
  }
  const needle = partName.trim();
  const exact = defOrder.find((d) => d === needle) ?? defOrder.find((d) => d.toLowerCase() === needle.toLowerCase()) ?? defOrder.find((d) => d.replace(/^_+/, "").toLowerCase() === needle.replace(/^_+/, "").toLowerCase());
  if (!exact) {
    throw new Error(`kitbox: def "${partName}" not found in active program (defined: ${defOrder.join(", ") || "(none)"})`);
  }
  const needed = /* @__PURE__ */ new Set([exact]);
  const queue = [exact];
  while (queue.length > 0) {
    const cur = queue.shift();
    const body = defMap.get(cur) ?? "";
    for (const candidate of defOrder) {
      if (needed.has(candidate)) continue;
      const re = new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
      if (re.test(body)) {
        needed.add(candidate);
        queue.push(candidate);
      }
    }
  }
  const preamble = blocks.filter((b) => b.kind === "preamble").map((b) => b.text).join("\n\n");
  const includedDefs = defOrder.filter((d) => needed.has(d));
  const defsCode = includedDefs.map((d) => defMap.get(d)).join("\n\n");
  const wrapper = needed.has("scene") ? "" : `
def scene():
    return ${exact}()
`;
  const parts = [preamble, wrapper.trim(), defsCode].filter(Boolean);
  return {
    source: parts.join("\n\n") + "\n",
    defName: exact,
    includedDefs
  };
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
    this.writeChain = new Promise((resolve2) => {
      release = resolve2;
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
      validateKitboxSource(slug, source);
      const defs = extractTopLevelDefs(source);
      if (defs.length === 0) {
        throw new Error(
          `kitbox: asset "${slug}" contains no top-level def blocks \u2014 wrap your Sand3D geometry in a zero-arg function like: import sand3d as s3d / def ${slug}(): return s3d.group("${slug}", ...)`
        );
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
  async list(tag, opts) {
    const idx = await this.readIndex();
    const cleanTag = tag?.trim().toLowerCase();
    const merged = /* @__PURE__ */ new Map();
    const wantPatterns = cleanTag === "pattern" || opts?.includePatterns === true;
    if (wantPatterns) {
      for (const p of BUILTIN_PATTERNS) merged.set(p.meta.slug, p.meta);
    }
    for (const a of Object.values(idx.assets)) merged.set(a.slug, a);
    return Array.from(merged.values()).filter((a) => !cleanTag ? true : a.tags.includes(cleanTag)).sort((a, b) => a.slug.localeCompare(b.slug));
  }
  async get(slugRaw) {
    const slug = normalizeSlug(slugRaw);
    const idx = await this.readIndex();
    const meta = idx.assets[slug];
    if (meta) {
      try {
        const source = await readFile(this.assetPath(slug), "utf8");
        return { meta, source };
      } catch {
        return null;
      }
    }
    const builtin = BUILTIN_PATTERN_MAP.get(slug);
    return builtin ? { meta: builtin.meta, source: builtin.source } : null;
  }
  async fork(input) {
    return this.withLock(async () => {
      const fromSlug = normalizeSlug(input.fromSlug);
      const toSlug = normalizeSlug(input.toSlug);
      const idx = await this.readIndex();
      const baseMeta = idx.assets[fromSlug] ?? BUILTIN_PATTERN_MAP.get(fromSlug)?.meta;
      if (!baseMeta) {
        throw new Error(`kitbox: source asset "${fromSlug}" not found`);
      }
      let source = idx.assets[fromSlug] ? await readFile(this.assetPath(fromSlug), "utf8") : BUILTIN_PATTERN_MAP.get(fromSlug).source;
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

// src/host/index.ts
var name = "dsh-kitbox";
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
  return new Promise((resolveBody, reject) => {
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
      if (chunks.length === 0) return resolveBody({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolveBody(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}
var KITBOX_PARTS_CAP = 60;
function compactBuild(out) {
  const parts = Array.isArray(out.parts) ? out.parts : null;
  if (!parts || parts.length <= KITBOX_PARTS_CAP) {
    return parts ? { ...out, partCount: parts.length } : out;
  }
  return { ...out, partCount: parts.length, partsTruncated: true, parts: parts.slice(0, KITBOX_PARTS_CAP) };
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
  const dshHome = process.env.DSH_HOME?.trim() || join2(homedir(), ".dsh-wunderkammer");
  const storeDir = resolve(
    typeof rawConfig?.storeDir === "string" && rawConfig.storeDir.trim() ? rawConfig.storeDir.trim() : process.env.KITBOX_STORE_DIR?.trim() || join2(dshHome, "kitbox")
  );
  const store = new KitboxStore(storeDir);
  let spruePeer = null;
  const errors = [];
  const recordErr = (where, err) => {
    errors.push({ at: (/* @__PURE__ */ new Date()).toISOString(), where, message: msg(err) });
    if (errors.length > 50) errors.splice(0, errors.length - 50);
  };
  if (typeof ctx.provide === "function") {
    try {
      ctx.provide("kitbox", store);
    } catch (err) {
      recordErr("provide:kitbox", err);
    }
  }
  withOptionalService(
    ctx,
    "sprue",
    (v) => Boolean(v && typeof v.load === "function"),
    (_c, svc) => {
      spruePeer = svc;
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
      name: "kitbox_save",
      description: "[kitbox \xB7 vault] Save a named reusable Sand3D Musterst\xFCck asset into the Kitbox vault for later composition on dsh-plinth. Pass explicit `source` Python, or omit `source` to stash the current active dsh-sprue draft directly.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: 'Unique asset slug (lowercase a-z0-9_-, e.g. "lamppost", "pine_tree").' },
          source: { type: "string", description: "Optional complete Sand3D Python source; omit to stash the active dsh-sprue program." },
          tags: { type: "array", items: { type: "string" }, description: 'Optional theme/zone tags (e.g. ["winter", "street"]).' },
          notes: { type: "string", description: "Optional brief note about scale or anchor convention." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_save", async () => {
        const explicitSource = typeof args.source === "string" && args.source.trim().length > 0 ? args.source : null;
        if (explicitSource) {
          const slug = normalizeSlug(String(args.slug ?? ""));
          validateKitboxSource(slug, explicitSource);
          if (!resolveEntryDef(explicitSource)) {
            throw new Error(
              `kitbox: asset "${slug}" has no top-level def \u2014 wrap the Sand3D geometry in a zero-arg \`def ${slug}():\` (or \`def scene():\`) returning \`s3d.group(...)\``
            );
          }
          let compiled = false;
          let bboxMm = null;
          let partCount;
          let buildMs;
          let warnings;
          if (spruePeer && typeof spruePeer.compileCheck === "function") {
            const check = await spruePeer.compileCheck(explicitSource);
            if (!check?.ok) {
              return {
                ok: false,
                compiled: false,
                stage: check?.stage ?? "compile",
                error: check?.error ?? "Sand3D compile check failed \u2014 fix the script and retry kitbox_save",
                ...check?.line !== void 0 ? { line: check.line } : {},
                ...check?.def !== void 0 ? { def: check.def } : {},
                ...check?.buildMs !== void 0 ? { buildMs: check.buildMs } : {}
              };
            }
            compiled = true;
            bboxMm = check.totalBboxMm ?? null;
            partCount = check.partCount;
            buildMs = check.buildMs;
            warnings = check.warnings;
          }
          return {
            ok: true,
            compiled,
            ...partCount !== void 0 ? { partCount } : {},
            ...buildMs !== void 0 ? { buildMs } : {},
            ...warnings && warnings.length > 0 ? { warnings } : {},
            asset: await store.save({
              slug,
              source: explicitSource,
              ...compiled ? { bboxMm } : {},
              ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
              ...typeof args.notes === "string" ? { notes: args.notes } : {}
            })
          };
        }
        if (!spruePeer) {
          return { ok: false, error: "dsh-sprue peer service unavailable \u2014 pass explicit source to kitbox_save" };
        }
        const loaded = await spruePeer.load();
        if (!loaded?.ok || typeof loaded.source !== "string") {
          const stCheck = await spruePeer.state().catch(() => null);
          if (stCheck?.hasBuild) {
            return {
              ok: false,
              error: "Active sprue scene is a frozen imported mesh (no parametric program.py) \u2014 Kitbox only stores parametric Sand3D scripts. Re-draft it as a Sand3D def first, or pass explicit source to kitbox_save."
            };
          }
          return { ok: false, error: loaded?.error ?? "no active sprue program to stash" };
        }
        const st = await spruePeer.state().catch(() => ({ totalBboxMm: null }));
        const asset = await store.save({
          slug: String(args.slug ?? ""),
          source: loaded.source,
          bboxMm: st?.totalBboxMm ?? null,
          ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
          ...typeof args.notes === "string" ? { notes: args.notes } : {}
        });
        return { ok: true, fromRev: loaded.rev ?? null, asset };
      })
    },
    {
      name: "kitbox_stash_current",
      description: "[kitbox \xB7 vault] Stash the current active dsh-sprue scene (or a single named `def` via `part`) straight into the Kitbox vault by slug \u2014 extracts imports/constants/helper defs, compile-checks standalone, and captures measured bboxMm with zero manual copy-paste.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: 'Asset slug to save under (e.g. "gift_sled", "cafe_chair", "hero_moth").' },
          part: {
            type: "string",
            description: "Optional top-level def name to extract standalone from a multi-part scene (includes transitive helpers & constants)."
          },
          tags: { type: "array", items: { type: "string" }, description: "Optional theme/zone tags." },
          notes: { type: "string", description: "Optional note." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_stash_current", async () => {
        if (!spruePeer) {
          return { ok: false, error: "dsh-sprue peer service unavailable \u2014 pass source to kitbox_save instead" };
        }
        const loaded = await spruePeer.load();
        if (!loaded?.ok || typeof loaded.source !== "string") {
          const stCheck = await spruePeer.state().catch(() => null);
          if (stCheck?.hasBuild) {
            return {
              ok: false,
              error: "Active sprue scene is a frozen imported mesh (no parametric program.py) \u2014 Kitbox only stores parametric Sand3D scripts. Re-draft it as a Sand3D def first, or pass explicit source to kitbox_save."
            };
          }
          return { ok: false, error: loaded?.error ?? "no active sprue program to stash" };
        }
        const partName = typeof args.part === "string" && args.part.trim() ? args.part.trim() : null;
        let sourceToSave = loaded.source;
        let bboxMm = null;
        let extractedDefs;
        if (partName) {
          const extracted = extractPartStandaloneSource(loaded.source, partName);
          sourceToSave = extracted.source;
          extractedDefs = extracted.includedDefs;
          if (typeof spruePeer.compileCheck === "function") {
            const check = await spruePeer.compileCheck(sourceToSave);
            if (!check.ok) {
              return {
                ok: false,
                stage: check.stage ?? "build",
                error: `extracted def "${extracted.defName}" failed standalone compileCheck: ${check.error ?? "build error"}`,
                ...check.line !== void 0 ? { line: check.line } : {},
                ...check.def !== void 0 ? { def: check.def } : {}
              };
            }
            bboxMm = check.totalBboxMm ?? null;
          }
        } else {
          const st = await spruePeer.state().catch(() => ({ totalBboxMm: null }));
          bboxMm = st?.totalBboxMm ?? null;
        }
        const asset = await store.save({
          slug: String(args.slug ?? ""),
          source: sourceToSave,
          bboxMm,
          ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
          ...typeof args.notes === "string" ? { notes: args.notes } : {}
        });
        return {
          ok: true,
          fromRev: loaded.rev ?? null,
          ...extractedDefs ? { extractedPart: partName, includedDefs: extractedDefs } : {},
          asset
        };
      })
    },
    {
      name: "kitbox_list",
      description: '[kitbox \xB7 vault] List all saved reusable Musterst\xFCck assets in the Kitbox (optionally filtered by tag). Pass tag="pattern" to list curated built-in starter meta-patterns (pattern_terrain_ridged, pattern_water_surface, pattern_russian_doll_building, pattern_fk_figure_rig).',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          tag: { type: "string", description: "Optional tag filter." }
        }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_list", async () => {
        const assets = await store.list(typeof args.tag === "string" ? args.tag : void 0);
        return { ok: true, count: assets.length, assets };
      })
    },
    {
      name: "kitbox_get",
      description: "[kitbox \xB7 vault] Read one Kitbox asset metadata and Sand3D source by slug.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: "Asset slug to retrieve." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_get", async () => {
        const found = await store.get(String(args.slug ?? ""));
        if (!found) return { ok: false, error: `kitbox asset "${String(args.slug ?? "")}" not found` };
        return { ok: true, ...found };
      })
    },
    {
      name: "kitbox_load",
      description: "[kitbox \xB7 vault] Load a saved Kitbox Musterst\xFCck asset back onto the active dsh-sprue workbench and build it so you can inspect, patch, or re-draft it.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: "Asset slug to load onto dsh-sprue." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_load", async () => {
        if (!spruePeer || typeof spruePeer.patch !== "function") {
          return { ok: false, error: "dsh-sprue peer service unavailable \u2014 use kitbox_get instead" };
        }
        const slug = String(args.slug ?? "");
        const found = await store.get(slug);
        if (!found) return { ok: false, error: `kitbox asset "${slug}" not found` };
        const buildRes = await spruePeer.patch({
          source: found.source,
          note: `kitbox: loaded ${found.meta.slug}`
        });
        return compactBuild({ ...buildRes, loadedSlug: found.meta.slug });
      })
    },
    {
      name: "kitbox_fork",
      description: "[kitbox \xB7 vault] Fork an existing Kitbox Musterst\xFCck asset under a new slug with optional literal parameter/color/pose replacements (eliminates rewriting large programs from memory for variants, poses, or cast members). Optionally load & compile on dsh-sprue.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          fromSlug: { type: "string", description: "Existing source asset slug to clone." },
          toSlug: { type: "string", description: 'New variant asset slug (e.g. "cat_sit", "person_02").' },
          replacements: {
            type: "array",
            description: "Optional literal string replacements applied in order to the cloned Sand3D source.",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                find: { type: "string" },
                replace: { type: "string" }
              },
              required: ["find", "replace"]
            }
          },
          tags: { type: "array", items: { type: "string" }, description: "Optional replacement tags (inherits source tags if omitted)." },
          notes: { type: "string", description: "Optional note for the forked variant." },
          loadOnStage: {
            type: "boolean",
            description: "When true, immediately load and compile the forked variant on dsh-sprue (default false)."
          }
        },
        required: ["fromSlug", "toSlug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_fork", async () => {
        const replacements = Array.isArray(args.replacements) ? args.replacements.filter((r) => Boolean(r && typeof r.find === "string" && typeof r.replace === "string")).map((r) => ({ find: r.find, replace: r.replace })) : void 0;
        const forked = await store.fork({
          fromSlug: String(args.fromSlug ?? ""),
          toSlug: String(args.toSlug ?? ""),
          ...replacements ? { replacements } : {},
          ...Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {},
          ...typeof args.notes === "string" ? { notes: args.notes } : {}
        });
        if (args.loadOnStage === true) {
          if (!spruePeer || typeof spruePeer.patch !== "function") {
            return { ok: true, asset: forked.meta, replacementsApplied: forked.replacementsApplied, stageLoaded: false };
          }
          const buildRes = await spruePeer.patch({
            source: forked.source,
            note: `kitbox: forked ${String(args.fromSlug ?? "")} -> ${forked.meta.slug}`
          });
          if (buildRes?.ok && buildRes.totalBboxMm !== void 0) {
            await store.save({
              slug: forked.meta.slug,
              source: forked.source,
              tags: forked.meta.tags,
              notes: forked.meta.notes,
              bboxMm: buildRes.totalBboxMm
            });
          }
          return compactBuild({
            ...buildRes,
            forkedFrom: String(args.fromSlug ?? ""),
            asset: forked.meta,
            replacementsApplied: forked.replacementsApplied,
            stageLoaded: true
          });
        }
        return {
          ok: true,
          forkedFrom: String(args.fromSlug ?? ""),
          asset: forked.meta,
          replacementsApplied: forked.replacementsApplied,
          stageLoaded: false
        };
      })
    },
    {
      name: "kitbox_remove",
      description: "[kitbox \xB7 vault] Remove an asset from the Kitbox vault by slug.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          slug: { type: "string", description: "Asset slug to delete." }
        },
        required: ["slug"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("kitbox_remove", async () => {
        const removed = await store.remove(String(args.slug ?? ""));
        return { ok: removed, slug: String(args.slug ?? "") };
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
    }
  );
  withOptionalService(
    ctx,
    "webServer",
    (v) => Boolean(v && typeof v.register === "function"),
    (routeCtx, webServer) => {
      const disposeHealth = webServer.register({
        kind: "exact",
        path: "/api/kitbox/health",
        handler: async (_req, res) => {
          const assets = await store.list();
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: "0.1.0",
            storeDir,
            assetCount: assets.length,
            sprueConnected: spruePeer !== null,
            observerErrors: errors.length,
            lastObserverError: errors[errors.length - 1] ?? null
          });
        }
      });
      routeCtx.effect(() => disposeHealth, `${name}: route /api/kitbox/health`);
      const disposeList = webServer.register({
        kind: "exact",
        path: "/api/kitbox/assets",
        handler: async (_req, res) => {
          sendJson(res, 200, { ok: true, assets: await store.list() });
        }
      });
      routeCtx.effect(() => disposeList, `${name}: route /api/kitbox/assets`);
      const disposeLoad = webServer.register({
        kind: "exact",
        path: "/api/kitbox/load",
        handler: async (req, res) => {
          if (req.method !== "POST") {
            sendJson(res, 405, { ok: false, error: "POST required" });
            return;
          }
          try {
            const body = await readJsonBody(req);
            const slug = typeof body.slug === "string" ? body.slug.trim() : "";
            if (!slug) {
              sendJson(res, 400, { ok: false, error: "slug is required" });
              return;
            }
            if (!spruePeer || typeof spruePeer.patch !== "function") {
              sendJson(res, 503, { ok: false, error: "dsh-sprue peer service unavailable" });
              return;
            }
            const found = await store.get(slug);
            if (!found) {
              sendJson(res, 404, { ok: false, error: `kitbox asset "${slug}" not found` });
              return;
            }
            const buildRes = await spruePeer.patch({
              source: found.source,
              note: `kitbox: loaded ${found.meta.slug}`
            });
            sendJson(res, buildRes?.ok === false ? 422 : 200, compactBuild({ ...buildRes, loadedSlug: found.meta.slug }));
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) });
          }
        }
      });
      routeCtx.effect(() => disposeLoad, `${name}: route /api/kitbox/load`);
    }
  );
}
export {
  KitboxStore,
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
