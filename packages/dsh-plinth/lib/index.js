// src/core/scatter.ts
var GOLDEN_ANGLE_RAD = 137.50776405003785 * Math.PI / 180;
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function round1(n) {
  const v = Math.round(n * 10) / 10;
  return v === 0 ? 0 : v;
}
function generateScatter(req) {
  const count = Math.max(1, Math.min(500, Math.trunc(req.count)));
  const cx = req.centerX ?? 0;
  const cy = req.centerY ?? 0;
  const z = req.z ?? 0;
  const radius = Math.max(100, req.radiusMm ?? 1e4);
  const excludeR = Math.max(0, req.excludeCenterRadiusMm ?? 0);
  const rng = mulberry32(req.seed ?? 42);
  const [sMin, sMax] = req.scaleRange ?? [1, 1];
  const makeItem = (x, y, defaultYaw = 0) => {
    const yaw = req.randomYaw ? round1(rng() * 360) : round1(defaultYaw);
    const sc = sMin === sMax ? sMin : Math.round((sMin + rng() * (sMax - sMin)) * 1e3) / 1e3;
    return { x: round1(x), y: round1(y), z: round1(z), rz: yaw, scale: sc };
  };
  const out = [];
  if (req.pattern === "line") {
    const step = count > 1 ? radius * 2 / (count - 1) : 0;
    for (let i = 0; i < count; i++) {
      out.push(makeItem(cx - radius + i * step, cy, 0));
    }
    return out;
  }
  if (req.pattern === "ring") {
    for (let i = 0; i < count; i++) {
      const ang = 2 * Math.PI * i / count;
      const x = cx + Math.cos(ang) * radius;
      const y = cy + Math.sin(ang) * radius;
      const yawDeg = (ang * 180 / Math.PI + 180) % 360;
      out.push(makeItem(x, y, yawDeg));
    }
    return out;
  }
  if (req.pattern === "grid") {
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const spanX = radius * 2;
    const spanY = req.depthMm ?? spanX;
    const dx = cols > 1 ? spanX / (cols - 1) : 0;
    const dy = rows > 1 ? spanY / (rows - 1) : 0;
    for (let i = 0; i < count; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      const x = cx - spanX / 2 + c * dx;
      const y = cy - spanY / 2 + r * dy;
      if (excludeR > 0 && Math.hypot(x - cx, y - cy) < excludeR) continue;
      out.push(makeItem(x, y, 0));
    }
    return out;
  }
  if (req.pattern === "vogel-spiral") {
    const c = radius / Math.sqrt(count);
    for (let n = 1; n <= count * 2 && out.length < count; n++) {
      const r = c * Math.sqrt(n);
      if (r < excludeR || r > radius) continue;
      const theta = n * GOLDEN_ANGLE_RAD;
      out.push(makeItem(cx + Math.cos(theta) * r, cy + Math.sin(theta) * r, theta * 180 / Math.PI));
    }
    return out;
  }
  const minSpacing = Math.max(100, req.minSpacingMm ?? Math.round(radius / Math.sqrt(count) * 0.85));
  const minSq = minSpacing * minSpacing;
  const maxAttempts = count * 40;
  for (let attempt = 0; attempt < maxAttempts && out.length < count; attempt++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * radius;
    if (r < excludeR) continue;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    let ok = true;
    for (const prev of out) {
      const dx = x - prev.x;
      const dy = y - prev.y;
      if (dx * dx + dy * dy < minSq) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(makeItem(x, y, 0));
  }
  return out;
}

// src/core/compose.ts
var DEF_RE = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/gm;
var PREFERRED_ROOTS = /* @__PURE__ */ new Set(["scene", "main", "root"]);
var TOP_CONST_RE = /^([A-Za-z_]\w*)\s*=(?!=)/gm;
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
var SKIP_CONST_NAMES = /* @__PURE__ */ new Set(["s3d", "np", "math", "random", "sand3d", "numpy"]);
var IMPORT_LINE_RE = /^(?:import\s+\S.*|from\s+\S+\s+import\s+.*)$/gm;
var SAFE_EXTRA_IMPORT_RE = /^(?:from\s+(?:sand3d|numpy|math|random)(?:\.\w+)*\s+import\s+\S.*|import\s+(?:sand3d|numpy|math|random)(?:\.\w+)*(?:\s+as\s+[A-Za-z_]\w*)?)$/;
var STANDARD_IMPORTS = /* @__PURE__ */ new Set([
  "import sand3d as s3d",
  "import numpy as np",
  "import math",
  "import random"
]);
function sanitizePrefix(slug) {
  if (/^[A-Za-z0-9_]+$/.test(slug)) {
    return `kb_${slug}`;
  }
  let escaped = "";
  for (const ch of slug) {
    if (ch === "_") escaped += "_u";
    else if (ch === "-") escaped += "_d";
    else if (/[A-Za-z0-9]/.test(ch)) escaped += ch;
    else escaped += `_x${ch.codePointAt(0).toString(16)}_`;
  }
  return `kbx_${escaped}`;
}
function normalizeAssetFacets(source) {
  return source.replace(/\bs3d\.facets\(\s*smooth\s*=\s*(?:True|False)\s*\)/g, "pass").replace(/(\bs3d\.facets\([^)]*?),\s*smooth\s*=\s*(?:True|False)\b/g, "$1").replace(/(\bs3d\.facets\()\s*smooth\s*=\s*(?:True|False)\s*,\s*/g, "$1");
}
function namespaceAssetSource(slug, source) {
  const prefix = sanitizePrefix(slug);
  const imports = [];
  const strippedRaw = source.replace(IMPORT_LINE_RE, (line) => {
    const trimmed = line.trim();
    if (!STANDARD_IMPORTS.has(trimmed) && SAFE_EXTRA_IMPORT_RE.test(trimmed) && !imports.includes(trimmed)) {
      imports.push(trimmed);
    }
    return "";
  });
  const stripped = normalizeAssetFacets(strippedRaw).trim();
  const defs = [];
  const zeroArgDefs = [];
  DEF_RE.lastIndex = 0;
  let m;
  while ((m = DEF_RE.exec(stripped)) !== null) {
    const dname = m[1];
    if (!defs.includes(dname)) defs.push(dname);
    if (isCallableZeroArg(m[2] ?? "") && !zeroArgDefs.includes(dname)) zeroArgDefs.push(dname);
  }
  if (defs.length === 0) {
    throw new Error(`plinth: asset "${slug}" defines no top-level functions`);
  }
  const resolvedRoot = zeroArgDefs.find((d) => PREFERRED_ROOTS.has(d)) ?? zeroArgDefs[0] ?? defs[0];
  const renameMap = new Map(defs.map((d) => [d, `${prefix}__${d}`]));
  TOP_CONST_RE.lastIndex = 0;
  while ((m = TOP_CONST_RE.exec(stripped)) !== null) {
    const cname = m[1];
    if (!SKIP_CONST_NAMES.has(cname) && !renameMap.has(cname)) {
      renameMap.set(cname, `${prefix}__${cname}`);
    }
  }
  let out = "";
  let i = 0;
  let parenDepth = 0;
  const n = stripped.length;
  while (i < n) {
    const ch = stripped[i];
    if (ch === "#") {
      const nl = stripped.indexOf("\n", i);
      const end = nl === -1 ? n : nl + 1;
      out += stripped.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const isTriple = stripped[i + 1] === ch && stripped[i + 2] === ch;
      const delim = isTriple ? ch.repeat(3) : ch;
      let j = i + delim.length;
      while (j < n) {
        if (!isTriple && stripped[j] === "\\") {
          j += 2;
          continue;
        }
        if (stripped.startsWith(delim, j)) {
          j += delim.length;
          break;
        }
        j++;
      }
      out += stripped.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      parenDepth++;
      out += ch;
      i++;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      parenDepth = Math.max(0, parenDepth - 1);
      out += ch;
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const prev = i > 0 ? stripped[i - 1] : "";
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(stripped[j])) j++;
      const word = stripped.slice(i, j);
      let k = j;
      while (k < n && (stripped[k] === " " || stripped[k] === "	")) k++;
      const isKwargKey = parenDepth > 0 && stripped[k] === "=" && stripped[k + 1] !== "=";
      const mapped = prev !== "." && !isKwargKey ? renameMap.get(word) : void 0;
      out += mapped ?? word;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return {
    prefix,
    entryFn: `${prefix}__${resolvedRoot}`,
    defs,
    zeroArgDefs,
    imports,
    body: out.trim()
  };
}
function composeSceneProgram(input) {
  if (input.placements.length === 0 && !input.ground) {
    throw new Error("plinth: composeSceneProgram requires at least one placement or a ground spec");
  }
  const assetMap = /* @__PURE__ */ new Map();
  const seenPrefixes = /* @__PURE__ */ new Map();
  const extraImports = [];
  for (const a of input.assets) {
    const ns = namespaceAssetSource(a.slug, a.source);
    const prevSlug = seenPrefixes.get(ns.prefix);
    if (prevSlug !== void 0 && prevSlug !== a.slug) {
      throw new Error(
        `plinth: identifier prefix collision "${ns.prefix}" between distinct slugs "${prevSlug}" and "${a.slug}"`
      );
    }
    seenPrefixes.set(ns.prefix, a.slug);
    for (const imp of ns.imports) {
      if (!extraImports.includes(imp)) extraImports.push(imp);
    }
    const useExplicit = a.entryDef && ns.zeroArgDefs.includes(a.entryDef);
    const entryFn = useExplicit ? `${ns.prefix}__${a.entryDef}` : ns.entryFn;
    assetMap.set(a.slug, { entryFn, body: ns.body });
  }
  const lines = [
    "import sand3d as s3d",
    "import numpy as np",
    "import math",
    "import random",
    ...extraImports,
    "",
    "def scene():",
    "    items = []"
  ];
  if (input.ground) {
    const w = Math.max(100, Math.round(input.ground.widthMm));
    const d = Math.max(100, Math.round(input.ground.depthMm));
    const t = Math.max(10, Math.round(input.ground.thicknessMm ?? 200));
    const color = input.ground.color ?? "#d8dde2";
    const mat = input.ground.material ?? "concrete";
    lines.push(`    ground = s3d.at(s3d.box("plinth_ground", ${w}, ${d}, ${t}), z=${-t})`);
    lines.push(`    s3d.material(ground, ${JSON.stringify(mat)}, color=${JSON.stringify(color)})`);
    lines.push("    items.append(ground)");
  }
  if (input.sun) {
    const sx = Math.round(input.sun.x ?? -45e3);
    const sy = Math.round(input.sun.y ?? -45e3);
    const sz = Math.round(input.sun.z ?? 6e4);
    const lm = Math.round(input.sun.lm ?? 25e4);
    const color = input.sun.color ?? "#fff1dc";
    const shadow = input.sun.shadow === true ? "True" : "False";
    lines.push(
      `    sun = s3d.at(s3d.light("plinth_sun", lm=${lm}, color=${JSON.stringify(color)}, shadow=${shadow}), x=${sx}, y=${sy}, z=${sz})`
    );
    lines.push("    items.append(sun)");
  }
  for (let i = 0; i < input.placements.length; i++) {
    const p = input.placements[i];
    const entry = assetMap.get(p.asset);
    if (!entry) {
      throw new Error(`plinth: placement[${i}] references unknown asset "${p.asset}"`);
    }
    const args = [`x=${p.x}`, `y=${p.y}`, `z=${p.z ?? 0}`];
    if (p.rz !== void 0 && p.rz !== 0) args.push(`rz=${p.rz}`);
    if (p.scale !== void 0 && p.scale !== 1) args.push(`scale=${p.scale}`);
    const groupName = JSON.stringify(`${p.asset}_${i}`);
    lines.push(`    items.append(s3d.group(${groupName}, s3d.at(${entry.entryFn}(), ${args.join(", ")})))`);
  }
  lines.push('    return s3d.group("wunderkammer_scene", *items)');
  lines.push("");
  for (const [, entry] of assetMap) {
    lines.push(entry.body);
    lines.push("");
  }
  return {
    source: lines.join("\n").trimEnd() + "\n",
    assetCount: assetMap.size,
    placementCount: input.placements.length
  };
}

// src/host/index.ts
var name = "dsh-plinth";
var inject = [];
function msg(err) {
  return err instanceof Error ? err.message : String(err);
}
function renderJson(_args, value) {
  return [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
}
var PLINTH_PARTS_CAP = 60;
function buildAssetSummary(placements, parts, partHints) {
  const counts = /* @__PURE__ */ new Map();
  for (const p of placements) {
    const slug = String(p.asset ?? "").trim();
    if (!slug) continue;
    const cur = counts.get(slug) ?? { placements: 0, partCount: 0 };
    cur.placements += 1;
    counts.set(slug, cur);
  }
  if (parts && counts.size > 0) {
    const slugs = Array.from(counts.keys());
    for (const part of parts) {
      const pname = typeof part?.name === "string" ? part.name : "";
      if (!pname) continue;
      const defName = typeof partHints?.[pname]?.def === "string" ? partHints[pname].def : "";
      let matched = null;
      if (defName.startsWith("kb_")) {
        for (const s of slugs) {
          if (defName.startsWith(`kb_${s}__`)) {
            matched = s;
            break;
          }
        }
      }
      if (!matched) {
        for (const s of slugs) {
          if (pname === s || pname.startsWith(`${s}_`) || pname.startsWith(`${s}/`)) {
            matched = s;
            break;
          }
        }
      }
      if (matched) counts.get(matched).partCount += 1;
    }
  }
  return Array.from(counts.entries()).map(([slug, v]) => ({ slug, ...v }));
}
function compactBuild(out, placements) {
  const parts = Array.isArray(out.parts) ? out.parts : null;
  const rawHints = out.partHints && typeof out.partHints === "object" && !Array.isArray(out.partHints) ? out.partHints : null;
  const assetSummary = placements && placements.length > 0 ? buildAssetSummary(placements, parts, rawHints) : void 0;
  if (!parts || parts.length <= PLINTH_PARTS_CAP) {
    return {
      ...out,
      ...parts ? { partCount: parts.length } : {},
      ...assetSummary ? { assetSummary } : {}
    };
  }
  const kept = parts.slice(0, PLINTH_PARTS_CAP);
  const keptNames = new Set(kept.map((p) => p?.name).filter((n) => typeof n === "string"));
  const compactHints = rawHints ? Object.fromEntries(Object.entries(rawHints).filter(([k]) => keptNames.has(k))) : void 0;
  return {
    ...out,
    partCount: parts.length,
    partsTruncated: true,
    parts: kept,
    ...assetSummary ? { assetSummary } : {},
    ...compactHints !== void 0 ? { partHints: compactHints } : {}
  };
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.end(body);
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
function apply(ctx) {
  let kitboxPeer = null;
  let spruePeer = null;
  const errors = [];
  const recordErr = (where, err) => {
    errors.push({ at: (/* @__PURE__ */ new Date()).toISOString(), where, message: msg(err) });
    if (errors.length > 50) errors.splice(0, errors.length - 50);
  };
  const serviceApi = { generateScatter, composeSceneProgram };
  if (typeof ctx.provide === "function") {
    try {
      ctx.provide("plinth", serviceApi);
    } catch (err) {
      recordErr("provide:plinth", err);
    }
  }
  withOptionalService(
    ctx,
    "kitbox",
    (v) => Boolean(v && typeof v.get === "function"),
    (_c, svc) => {
      kitboxPeer = svc;
    }
  );
  withOptionalService(
    ctx,
    "sprue",
    (v) => Boolean(v && typeof v.patch === "function"),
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
      name: "plinth_scatter",
      description: "[plinth \xB7 scene] Generate deterministic seeded 3D placements in z-up mm (grid, ring, vogel-spiral, poisson, line) ready to pass into plinth_compose. Eliminates manual coordinate overlap math.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          pattern: { type: "string", enum: ["grid", "ring", "vogel-spiral", "poisson", "line"], description: "Layout algorithm." },
          count: { type: "integer", description: "Number of placements (1..500)." },
          centerX: { type: "number", description: "Center X in mm (default 0)." },
          centerY: { type: "number", description: "Center Y in mm (default 0)." },
          z: { type: "number", description: "Base Z in mm (default 0)." },
          radiusMm: { type: "number", description: "Radius or half-span in mm (default 10000)." },
          depthMm: { type: "number", description: "Grid depth in mm (optional)." },
          minSpacingMm: { type: "number", description: "Minimum spacing in mm for poisson scatter." },
          excludeCenterRadiusMm: { type: "number", description: "Clearance radius around center in mm." },
          seed: { type: "integer", description: "Deterministic seed (default 42)." },
          randomYaw: { type: "boolean", description: "Randomize yaw rz (default false)." },
          scaleMin: { type: "number", description: "Minimum scale factor (default 1)." },
          scaleMax: { type: "number", description: "Maximum scale factor (default 1)." }
        },
        required: ["pattern", "count"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("plinth_scatter", async () => {
        const placements = generateScatter({
          pattern: String(args.pattern),
          count: Number(args.count),
          ...typeof args.centerX === "number" ? { centerX: args.centerX } : {},
          ...typeof args.centerY === "number" ? { centerY: args.centerY } : {},
          ...typeof args.z === "number" ? { z: args.z } : {},
          ...typeof args.radiusMm === "number" ? { radiusMm: args.radiusMm } : {},
          ...typeof args.depthMm === "number" ? { depthMm: args.depthMm } : {},
          ...typeof args.minSpacingMm === "number" ? { minSpacingMm: args.minSpacingMm } : {},
          ...typeof args.excludeCenterRadiusMm === "number" ? { excludeCenterRadiusMm: args.excludeCenterRadiusMm } : {},
          ...typeof args.seed === "number" ? { seed: args.seed } : {},
          ...typeof args.randomYaw === "boolean" ? { randomYaw: args.randomYaw } : {},
          ...typeof args.scaleMin === "number" || typeof args.scaleMax === "number" ? { scaleRange: [Number(args.scaleMin ?? 1), Number(args.scaleMax ?? 1)] } : {}
        });
        return { ok: true, count: placements.length, placements };
      })
    },
    {
      name: "plinth_compose",
      description: "[plinth \xB7 scene] Compose a collision-free multi-asset Sand3D scene from saved dsh-kitbox assets + placements + optional ground slab & sun light, and immediately compile it on dsh-sprue (no manual splicing or python scripts needed).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          placements: {
            type: "array",
            description: "Array of { asset: kitbox slug, x, y, z?, rz?, scale? } in mm.",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                asset: { type: "string" },
                x: { type: "number" },
                y: { type: "number" },
                z: { type: "number" },
                rz: { type: "number" },
                scale: { type: "number" }
              },
              required: ["asset", "x", "y"]
            }
          },
          ground: {
            type: "object",
            additionalProperties: false,
            description: "Optional base plinth slab (top surface at z=0).",
            properties: {
              widthMm: { type: "number" },
              depthMm: { type: "number" },
              thicknessMm: { type: "number" },
              color: { type: "string" },
              material: { type: "string" }
            },
            required: ["widthMm", "depthMm"]
          },
          sun: {
            type: "object",
            additionalProperties: false,
            description: "Optional scene sun light.",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              z: { type: "number" },
              lm: { type: "number" },
              color: { type: "string" },
              shadow: { type: "boolean" }
            }
          },
          note: { type: "string", description: "Revision note for the composed scene." },
          expectedScene: {
            type: "string",
            description: "Optional active-scene guard; refuses to overwrite if the active scene changed."
          }
        },
        required: ["placements"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("plinth_compose", async () => {
        if (!kitboxPeer) return { ok: false, error: "dsh-kitbox peer service unavailable" };
        if (!spruePeer) return { ok: false, error: "dsh-sprue peer service unavailable" };
        const rawPlacements = Array.isArray(args.placements) ? args.placements : [];
        const slugs = [...new Set(rawPlacements.map((p) => p.asset))];
        const assets = [];
        for (const slug of slugs) {
          const loaded = await kitboxPeer.get(slug);
          if (!loaded) return { ok: false, error: `kitbox asset "${slug}" not found \u2014 stash it first` };
          assets.push({ slug: loaded.meta.slug, entryDef: loaded.meta.entryDef, source: loaded.source });
        }
        const composed = composeSceneProgram({
          assets,
          placements: rawPlacements,
          ...args.ground && typeof args.ground === "object" ? { ground: args.ground } : {},
          ...args.sun && typeof args.sun === "object" ? { sun: args.sun } : {}
        });
        const expectedScene = typeof args.expectedScene === "string" && args.expectedScene.trim() ? args.expectedScene.trim() : void 0;
        const buildRes = await spruePeer.patch({
          source: composed.source,
          note: typeof args.note === "string" && args.note.trim() ? args.note.trim() : `plinth: ${composed.assetCount} assets, ${composed.placementCount} placements`,
          ...expectedScene ? { expectedScene } : {}
        });
        return compactBuild(
          {
            ...buildRes,
            composedAssets: composed.assetCount,
            composedPlacements: composed.placementCount,
            programChars: composed.source.length
          },
          rawPlacements
        );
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
        path: "/api/plinth/health",
        handler: async (_req, res) => {
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: "0.1.0",
            kitboxConnected: kitboxPeer !== null,
            sprueConnected: spruePeer !== null,
            observerErrors: errors.length,
            lastObserverError: errors[errors.length - 1] ?? null
          });
        }
      });
      routeCtx.effect(() => disposeHealth, `${name}: route /api/plinth/health`);
    }
  );
}
export {
  apply,
  composeSceneProgram,
  generateScatter,
  inject,
  name
};
//# sourceMappingURL=index.js.map
