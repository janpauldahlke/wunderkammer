// src/host/index.ts
import { readFile as readFile3 } from "node:fs/promises";
import { dirname, join as join3, resolve as resolve2 } from "node:path";
import { fileURLToPath } from "node:url";

// src/shared/types.ts
var PLUGIN_NAME = "dsh-reel";
var PLUGIN_VERSION = "0.1.0";
var DEFAULT_REEL_NAME = "idle";
var DEFAULT_DURATION_S = 12;
function nz(v) {
  return v === 0 ? 0 : v;
}
function round1(v) {
  return nz(Math.round(v * 10) / 10);
}

// src/core/cast.ts
var MAX_CAST_ACTORS = 40;
function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
function mul(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}
function fromTRS(t, q, s) {
  const tx = t?.[0] ?? 0;
  const ty = t?.[1] ?? 0;
  const tz = t?.[2] ?? 0;
  const sx = s?.[0] ?? 1;
  const sy = s?.[1] ?? 1;
  const sz = s?.[2] ?? 1;
  const [qx = 0, qy = 0, qz = 0, qw = 1] = q ?? [];
  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;
  const xx = qx * x2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    tx,
    ty,
    tz,
    1
  ];
}
function nodeMatrix(node) {
  if (node.matrix && node.matrix.length === 16) return node.matrix.slice();
  return fromTRS(node.translation, node.rotation, node.scale);
}
function transformPoint(m, p) {
  const [x, y, z] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14]
  ];
}
function unionBbox(a, b) {
  return {
    min: [
      Math.min(a.min[0], b.min[0]),
      Math.min(a.min[1], b.min[1]),
      Math.min(a.min[2], b.min[2])
    ],
    max: [
      Math.max(a.max[0], b.max[0]),
      Math.max(a.max[1], b.max[1]),
      Math.max(a.max[2], b.max[2])
    ]
  };
}
function gltfPointToSand3dMm(p) {
  return [round1(p[0] * 1e3), round1(-p[2] * 1e3), round1(p[1] * 1e3)];
}
function gltfBoxToSand3dMm(box) {
  return {
    min: [round1(box.min[0] * 1e3), round1(-box.max[2] * 1e3), round1(box.min[1] * 1e3)],
    max: [round1(box.max[0] * 1e3), round1(-box.min[2] * 1e3), round1(box.max[1] * 1e3)]
  };
}
function bboxCenter(b) {
  return [
    round1((b.min[0] + b.max[0]) / 2),
    round1((b.min[1] + b.max[1]) / 2),
    round1((b.min[2] + b.max[2]) / 2)
  ];
}
function bboxSize(b) {
  return [
    round1(b.max[0] - b.min[0]),
    round1(b.max[1] - b.min[1]),
    round1(b.max[2] - b.min[2])
  ];
}
function pointInsideBox(p, b) {
  const eps = 1e-3;
  return p[0] > b.min[0] + eps && p[0] < b.max[0] - eps && p[1] > b.min[1] + eps && p[1] < b.max[1] - eps && p[2] > b.min[2] + eps && p[2] < b.max[2] - eps;
}
function meshWorldBboxGltf(json, meshIndex, world) {
  const mesh = json.meshes?.[meshIndex];
  if (!mesh?.primitives?.length) return null;
  let acc = null;
  for (const prim of mesh.primitives) {
    const posIdx = prim.attributes?.POSITION;
    if (posIdx === void 0) continue;
    const accessor = json.accessors?.[posIdx];
    if (!accessor?.min || !accessor?.max || accessor.min.length < 3 || accessor.max.length < 3) continue;
    const xs = [accessor.min[0], accessor.max[0]];
    const ys = [accessor.min[1], accessor.max[1]];
    const zs = [accessor.min[2], accessor.max[2]];
    for (const x of xs) {
      for (const y of ys) {
        for (const z of zs) {
          const tp = transformPoint(world, [x, y, z]);
          const ptBox = { min: tp, max: tp };
          acc = acc ? unionBbox(acc, ptBox) : ptBox;
        }
      }
    }
  }
  return acc;
}
function parseGltfJsonFromGlb(input) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length < 12) throw new Error("glb: buffer shorter than 12-byte header");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 1179937895) throw new Error("glb: bad magic (not glTF)");
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`glb: unsupported version ${version}`);
  const totalLength = dv.getUint32(8, true);
  if (totalLength > buf.length) throw new Error("glb: declared length exceeds buffer");
  let offset = 12;
  while (offset + 8 <= totalLength) {
    const chunkLength = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + chunkLength > buf.length) throw new Error("glb: chunk exceeds buffer");
    if (chunkType === 1313821514) {
      const raw = new TextDecoder().decode(buf.subarray(dataStart, dataStart + chunkLength));
      return JSON.parse(raw);
    }
    offset = dataStart + chunkLength;
  }
  throw new Error("glb: missing JSON chunk");
}
function rgbToHex(rgb) {
  if (!rgb || rgb.length < 3) return null;
  const ch = (v) => Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, v), 1 / 2.2) * 255))).toString(16).padStart(2, "0");
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}
function parseGlbHierarchy(input) {
  const json = parseGltfJsonFromGlb(input);
  const nodes = json.nodes ?? [];
  const sceneIdx = json.scene ?? 0;
  let rootIndices = json.scenes?.[sceneIdx]?.nodes ?? [];
  while (rootIndices.length === 1) {
    const only = nodes[rootIndices[0]];
    if (!only || only.mesh !== void 0 || !only.children?.length) break;
    const lname = (only.name ?? "").toLowerCase();
    const isGeneric = !lname || lname === "scene" || lname === "root" || lname === "world" || lname === "stage";
    if (!isGeneric && only.children.length <= 1) break;
    if (isGeneric || only.children.length >= 2) {
      break;
    }
  }
  const lightDefs = json.extensions?.KHR_lights_punctual?.lights ?? json.lights ?? [];
  const lights = [];
  const joints = [];
  const meshPartsForOcclusion = [];
  let totalMeshCount = 0;
  const buildSubtree = (nodeIdx, parentWorld) => {
    const node = nodes[nodeIdx];
    if (!node) return null;
    const world = mul(parentWorld, nodeMatrix(node));
    const nodeName = node.name && node.name.trim() || `node_${nodeIdx}`;
    const originMm = gltfPointToSand3dMm(transformPoint(world, [0, 0, 0]));
    const lightIdx = node.extensions?.KHR_lights_punctual?.light;
    if (typeof lightIdx === "number") {
      const def = lightDefs[lightIdx];
      if (def) {
        const meta = def.extras?.s3d_light;
        const intensityCd = typeof def.intensity === "number" ? round1(def.intensity) : null;
        const powerLm = typeof meta?.power === "number" ? round1(meta.power) : intensityCd !== null ? round1(intensityCd * 4 * Math.PI) : null;
        lights.push({
          name: def.name?.trim() || nodeName,
          type: def.type ?? meta?.kind ?? null,
          powerLm,
          intensityCd,
          colorHex: meta?.color ?? rgbToHex(def.color),
          positionMm: originMm,
          occludedBy: null
        });
      }
    }
    const nodeJointNames = [];
    const rawJoints = node.extras?.s3d_joint;
    const jointArr = Array.isArray(rawJoints) ? rawJoints : rawJoints ? [rawJoints] : [];
    for (const j of jointArr) {
      const jName = j.name && j.name.trim() || `${nodeName}_joint`;
      const rangeRaw = j.range ?? j.limits;
      const range = Array.isArray(rangeRaw) && rangeRaw.length >= 2 ? [nz(Number(rangeRaw[0])), nz(Number(rangeRaw[1]))] : null;
      const axis = Array.isArray(j.axis) && j.axis.length >= 3 ? [nz(Number(j.axis[0])), nz(Number(j.axis[1])), nz(Number(j.axis[2]))] : typeof j.axis === "string" ? j.axis : null;
      nodeJointNames.push(jName);
      joints.push({
        name: jName,
        node: nodeName,
        kind: j.kind ?? j.type ?? null,
        axis,
        range,
        follows: typeof j.follows === "string" ? j.follows : null,
        ratio: typeof j.ratio === "number" ? nz(j.ratio) : null,
        positionMm: originMm
      });
    }
    let bboxMm = null;
    let meshCount = 0;
    if (typeof node.mesh === "number") {
      const gltfBox = meshWorldBboxGltf(json, node.mesh, world);
      if (gltfBox) {
        const s3dBox = gltfBoxToSand3dMm(gltfBox);
        bboxMm = s3dBox;
        meshCount = 1;
        totalMeshCount += 1;
        meshPartsForOcclusion.push({ name: nodeName, bboxMm: s3dBox });
      }
    }
    const builtChildren = [];
    for (const childIdx of node.children ?? []) {
      const built = buildSubtree(childIdx, world);
      if (built) {
        builtChildren.push(built);
        meshCount += built.meshCount;
        if (built.bboxMm) bboxMm = bboxMm ? unionBbox(bboxMm, built.bboxMm) : built.bboxMm;
        for (const jn of built.joints) {
          if (!nodeJointNames.includes(jn)) nodeJointNames.push(jn);
        }
      }
    }
    return {
      nodeIdx,
      nodeName,
      world,
      originMm,
      meshCount,
      bboxMm,
      joints: nodeJointNames,
      children: builtChildren
    };
  };
  let builtRoots = [];
  for (const idx of rootIndices) {
    const b = buildSubtree(idx, identity());
    if (b) builtRoots.push(b);
  }
  while (builtRoots.length === 1) {
    const only = builtRoots[0];
    const meshChildren = only.children.filter((c) => c.bboxMm !== null);
    const lname = only.nodeName.toLowerCase();
    const isGeneric = lname === "scene" || lname === "root" || lname === "world" || lname === "stage" || lname.startsWith("node_");
    if (only.children.length >= 2 && meshChildren.length >= 2 && (isGeneric || !only.nodeName)) {
      builtRoots = meshChildren;
    } else {
      break;
    }
  }
  for (const light of lights) {
    if (light.type === "directional") continue;
    for (const part of meshPartsForOcclusion) {
      if (pointInsideBox(light.positionMm, part.bboxMm)) {
        light.occludedBy = part.name;
        break;
      }
    }
  }
  const byName = /* @__PURE__ */ new Map();
  const leafCounts = /* @__PURE__ */ new Map();
  const countLeaves = (bn) => {
    if (bn.bboxMm) leafCounts.set(bn.nodeName, (leafCounts.get(bn.nodeName) ?? 0) + 1);
    for (const c of bn.children) countLeaves(c);
  };
  for (const r of builtRoots) countLeaves(r);
  const finalize = (bn, parentPath, depth) => {
    if (!bn.bboxMm) return null;
    const path = parentPath ? `${parentPath}/${bn.nodeName}` : bn.nodeName;
    const childActors = [];
    for (const c of bn.children) {
      const fin = finalize(c, path, depth + 1);
      if (fin) childActors.push(fin);
    }
    const actor = {
      path,
      nodeName: bn.nodeName,
      parentPath,
      depth,
      meshCount: bn.meshCount,
      children: childActors,
      bboxMm: bn.bboxMm,
      centerMm: bboxCenter(bn.bboxMm),
      sizeMm: bboxSize(bn.bboxMm),
      originMm: bn.originMm,
      joints: bn.joints
    };
    byName.set(path, actor);
    if (!byName.has(bn.nodeName)) {
      byName.set(bn.nodeName, actor);
    }
    return actor;
  };
  const topActors = [];
  let totalBboxMm = null;
  for (const r of builtRoots) {
    const fin = finalize(r, null, 0);
    if (fin) {
      topActors.push(fin);
      totalBboxMm = totalBboxMm ? unionBbox(totalBboxMm, fin.bboxMm) : fin.bboxMm;
    }
  }
  return {
    totalBboxMm,
    totalMeshCount,
    topActors,
    byName,
    lights,
    joints
  };
}
function toCastActor(node) {
  return {
    name: node.path,
    nodeName: node.nodeName,
    meshCount: node.meshCount,
    childCount: node.children.length,
    bboxMm: node.bboxMm,
    centerMm: node.centerMm,
    sizeMm: node.sizeMm,
    originMm: node.originMm,
    joints: node.joints
  };
}
function buildCastSheet(scene, hierarchy, expand) {
  let list;
  let expanded;
  if (expand && expand.trim()) {
    const needle = expand.trim();
    const target = hierarchy.byName.get(needle);
    if (!target) {
      throw new Error(`reel_cast: actor ${JSON.stringify(needle)} not found in scene ${JSON.stringify(scene)}`);
    }
    expanded = target.path;
    list = target.children.length > 0 ? target.children : [target];
  } else {
    list = hierarchy.topActors;
  }
  const volume = (a) => Math.max(1, a.sizeMm[0]) * Math.max(1, a.sizeMm[1]) * Math.max(1, a.sizeMm[2]);
  const capped = list.length <= MAX_CAST_ACTORS ? list : [...list].sort((a, b) => volume(b) - volume(a)).slice(0, MAX_CAST_ACTORS);
  return {
    scene,
    totalBboxMm: hierarchy.totalBboxMm,
    totalMeshCount: hierarchy.totalMeshCount,
    ...expanded ? { expanded } : {},
    actors: capped.map(toCastActor),
    lights: hierarchy.lights,
    joints: hierarchy.joints
  };
}

// src/core/store.ts
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
var REEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
var tmpSeq = 0;
async function atomicWriteFile(path, data) {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  try {
    await writeFile(tmp, data, "utf8");
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => void 0);
    throw err;
  }
}
function assertValidReelName(name2) {
  const trimmed = name2.trim();
  if (!REEL_NAME_RE.test(trimmed)) {
    throw new Error(
      `dsh-reel: invalid reel name ${JSON.stringify(name2)} (allowed: [A-Za-z0-9._-], 1\u201364 chars, alphanumeric start)`
    );
  }
  return trimmed;
}
function createEmptyReel(name2 = DEFAULT_REEL_NAME) {
  return {
    version: 1,
    name: assertValidReelName(name2),
    durationS: DEFAULT_DURATION_S,
    loop: true,
    cues: [],
    shots: [],
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
var ReelStore = class {
  reelsDir(sceneDir) {
    return join(sceneDir, "reels");
  }
  reelPath(sceneDir, name2) {
    return join(this.reelsDir(sceneDir), `${assertValidReelName(name2)}.json`);
  }
  activeFile(sceneDir) {
    return join(this.reelsDir(sceneDir), "active.json");
  }
  async getActive(sceneDir) {
    try {
      const raw = await readFile(this.activeFile(sceneDir), "utf8");
      const parsed = JSON.parse(raw);
      if (typeof parsed.active === "string" && REEL_NAME_RE.test(parsed.active)) {
        return parsed.active;
      }
    } catch {
    }
    return DEFAULT_REEL_NAME;
  }
  async setActive(sceneDir, name2) {
    const valid = assertValidReelName(name2);
    await mkdir(this.reelsDir(sceneDir), { recursive: true });
    await atomicWriteFile(this.activeFile(sceneDir), JSON.stringify({ active: valid }, null, 2));
    return valid;
  }
  async list(sceneDir) {
    const dir = this.reelsDir(sceneDir);
    let files;
    try {
      files = await readdir(dir);
    } catch {
      return [];
    }
    const summaries = [];
    for (const file of files) {
      if (!file.endsWith(".json") || file === "active.json") continue;
      const name2 = file.slice(0, -5);
      if (!REEL_NAME_RE.test(name2)) continue;
      try {
        const raw = await readFile(join(dir, file), "utf8");
        const parsed = JSON.parse(raw);
        summaries.push({
          name: name2,
          durationS: typeof parsed.durationS === "number" && parsed.durationS > 0 ? parsed.durationS : DEFAULT_DURATION_S,
          loop: typeof parsed.loop === "boolean" ? parsed.loop : true,
          cueCount: Array.isArray(parsed.cues) ? parsed.cues.length : 0,
          shotCount: Array.isArray(parsed.shots) ? parsed.shots.length : 0,
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : ""
        });
      } catch {
      }
    }
    summaries.sort((a, b) => a.name.localeCompare(b.name));
    return summaries;
  }
  async load(sceneDir, name2) {
    const reelName = assertValidReelName(name2 ?? await this.getActive(sceneDir));
    try {
      const raw = await readFile(this.reelPath(sceneDir, reelName), "utf8");
      const parsed = JSON.parse(raw);
      return {
        version: 1,
        name: reelName,
        durationS: typeof parsed.durationS === "number" && parsed.durationS > 0 ? parsed.durationS : DEFAULT_DURATION_S,
        loop: typeof parsed.loop === "boolean" ? parsed.loop : true,
        cues: Array.isArray(parsed.cues) ? parsed.cues : [],
        shots: Array.isArray(parsed.shots) ? parsed.shots : [],
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : (/* @__PURE__ */ new Date()).toISOString()
      };
    } catch {
      return createEmptyReel(reelName);
    }
  }
  async save(sceneDir, spec) {
    const validName = assertValidReelName(spec.name);
    const dir = this.reelsDir(sceneDir);
    await mkdir(dir, { recursive: true });
    const normalized = {
      version: 1,
      name: validName,
      durationS: Number.isFinite(spec.durationS) && spec.durationS > 0 ? spec.durationS : DEFAULT_DURATION_S,
      loop: typeof spec.loop === "boolean" ? spec.loop : true,
      cues: Array.isArray(spec.cues) ? spec.cues : [],
      shots: Array.isArray(spec.shots) ? spec.shots : [],
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await atomicWriteFile(this.reelPath(sceneDir, validName), JSON.stringify(normalized, null, 2));
    return normalized;
  }
  async patchDirect(sceneDir, input) {
    const reelName = assertValidReelName(input.reel ?? await this.getActive(sceneDir));
    const current = await this.load(sceneDir, reelName);
    if (typeof input.durationS === "number" && Number.isFinite(input.durationS) && input.durationS > 0) {
      current.durationS = input.durationS;
    }
    if (typeof input.loop === "boolean") {
      current.loop = input.loop;
    }
    const mode = input.mode ?? "merge";
    if (mode === "replace") {
      current.cues = Array.isArray(input.cues) ? [...input.cues] : [];
    } else {
      const removeSet = new Set(input.removeIds ?? []);
      const next = current.cues.filter((c) => !removeSet.has(c.id));
      const byId = new Map(next.map((c, idx) => [c.id, idx]));
      for (const cue of input.cues ?? []) {
        const existingIdx = byId.get(cue.id);
        if (existingIdx !== void 0) {
          next[existingIdx] = cue;
        } else {
          byId.set(cue.id, next.length);
          next.push(cue);
        }
      }
      current.cues = next;
    }
    const saved = await this.save(sceneDir, current);
    await this.setActive(sceneDir, saved.name);
    return saved;
  }
  async patchCamera(sceneDir, input) {
    const reelName = assertValidReelName(input.reel ?? await this.getActive(sceneDir));
    const current = await this.load(sceneDir, reelName);
    if (typeof input.durationS === "number" && Number.isFinite(input.durationS) && input.durationS > 0) {
      current.durationS = input.durationS;
    }
    const mode = input.mode ?? "merge";
    if (mode === "replace") {
      current.shots = Array.isArray(input.shots) ? [...input.shots] : [];
    } else {
      const removeSet = new Set(input.removeIds ?? []);
      const next = current.shots.filter((s) => !removeSet.has(s.id));
      const byId = new Map(next.map((s, idx) => [s.id, idx]));
      for (const shot of input.shots ?? []) {
        const existingIdx = byId.get(shot.id);
        if (existingIdx !== void 0) {
          next[existingIdx] = shot;
        } else {
          byId.set(shot.id, next.length);
          next.push(shot);
        }
      }
      current.shots = next;
    }
    current.shots.sort((a, b) => (a.t?.[0] ?? 0) - (b.t?.[0] ?? 0));
    const saved = await this.save(sceneDir, current);
    await this.setActive(sceneDir, saved.name);
    return saved;
  }
  async delete(sceneDir, name2) {
    const valid = assertValidReelName(name2);
    let deleted = false;
    try {
      await rm(this.reelPath(sceneDir, valid));
      deleted = true;
    } catch {
      deleted = false;
    }
    const active = await this.getActive(sceneDir);
    let nextActive = active;
    if (active === valid) {
      const remaining = await this.list(sceneDir);
      nextActive = remaining[0]?.name ?? DEFAULT_REEL_NAME;
      await this.setActive(sceneDir, nextActive);
    }
    return { deleted, activeReel: nextActive };
  }
};

// src/core/kinematics.ts
function applyEase(u, ease = "in_out") {
  const x = Math.max(0, Math.min(1, u));
  switch (ease) {
    case "linear":
      return x;
    case "in":
      return x * x * (3 - 2 * x) * x + (1 - x) * x * x;
    case "out":
      return 1 - (1 - x) * (1 - x);
    case "in_out":
    default:
      return x * x * (3 - 2 * x);
  }
}
function add3(a, b) {
  return [nz(a[0] + b[0]), nz(a[1] + b[1]), nz(a[2] + b[2])];
}
function sub3(a, b) {
  return [nz(a[0] - b[0]), nz(a[1] - b[1]), nz(a[2] - b[2])];
}
function len3(v) {
  return Math.hypot(v[0], v[1], v[2]);
}
function parseHex(hex) {
  const m = hex.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255];
}
function lerpHex(a, b, u) {
  const ca = parseHex(a);
  const cb = parseHex(b);
  if (!ca || !cb) return u < 0.5 ? a : b;
  const t = Math.max(0, Math.min(1, u));
  const ch = (i) => Math.max(0, Math.min(255, Math.round(ca[i] + (cb[i] - ca[i]) * t))).toString(16).padStart(2, "0");
  return `#${ch(0)}${ch(1)}${ch(2)}`;
}
function resolvePivot(actor, pivot) {
  if (Array.isArray(pivot) && pivot.length === 3) {
    return [nz(pivot[0]), nz(pivot[1]), nz(pivot[2])];
  }
  if (pivot === "origin") return [...actor.originMm];
  if (pivot === "bottom") {
    return [actor.centerMm[0], actor.centerMm[1], actor.bboxMm.min[2]];
  }
  return [...actor.centerMm];
}
function rotatePointEulerDeg(p, pivot, rotDeg) {
  if (rotDeg[0] === 0 && rotDeg[1] === 0 && rotDeg[2] === 0) return p;
  let x = p[0] - pivot[0];
  let y = p[1] - pivot[1];
  let z = p[2] - pivot[2];
  const rad = Math.PI / 180;
  if (rotDeg[0] !== 0) {
    const a = rotDeg[0] * rad;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const ny = y * c - z * s;
    const nzz = y * s + z * c;
    y = ny;
    z = nzz;
  }
  if (rotDeg[1] !== 0) {
    const a = rotDeg[1] * rad;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const nx = x * c + z * s;
    const nzz = -x * s + z * c;
    x = nx;
    z = nzz;
  }
  if (rotDeg[2] !== 0) {
    const a = rotDeg[2] * rad;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx;
    y = ny;
  }
  return [nz(x + pivot[0]), nz(y + pivot[1]), nz(z + pivot[2])];
}
function transformBbox(bbox, pivot, rotDeg, offset) {
  if (rotDeg[0] === 0 && rotDeg[1] === 0 && rotDeg[2] === 0) {
    return {
      min: add3(bbox.min, offset),
      max: add3(bbox.max, offset)
    };
  }
  const xs = [bbox.min[0], bbox.max[0]];
  const ys = [bbox.min[1], bbox.max[1]];
  const zs = [bbox.min[2], bbox.max[2]];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const rp = add3(rotatePointEulerDeg([x, y, z], pivot, rotDeg), offset);
        if (rp[0] < minX) minX = rp[0];
        if (rp[1] < minY) minY = rp[1];
        if (rp[2] < minZ) minZ = rp[2];
        if (rp[0] > maxX) maxX = rp[0];
        if (rp[1] > maxY) maxY = rp[1];
        if (rp[2] > maxZ) maxZ = rp[2];
      }
    }
  }
  return {
    min: [nz(minX), nz(minY), nz(minZ)],
    max: [nz(maxX), nz(maxY), nz(maxZ)]
  };
}
function cueWindow(cue, durationS) {
  const start = cue.t?.[0] ?? 0;
  const end = cue.t?.[1] ?? durationS;
  return [start, Math.max(start + 1e-6, end)];
}
function evaluateReelAt(spec, hierarchy, tS) {
  const durationS = Math.max(0.1, spec.durationS);
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0;
  const actors = /* @__PURE__ */ new Map();
  const lights = /* @__PURE__ */ new Map();
  const ensureActor = (name2) => {
    const node = hierarchy.byName.get(name2);
    if (!node) return null;
    let pose = actors.get(node.path);
    if (!pose) {
      pose = {
        name: node.path,
        offsetMm: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        pivotMm: [...node.centerMm],
        worldBboxMm: { min: [...node.bboxMm.min], max: [...node.bboxMm.max] },
        worldCenterMm: [...node.centerMm],
        moved: false,
        groundClamped: false,
        attachedTo: null
      };
      actors.set(node.path, pose);
    }
    return { node, pose };
  };
  for (const top of hierarchy.topActors) {
    ensureActor(top.path);
  }
  for (const l of hierarchy.lights) {
    lights.set(l.name, { name: l.name, intensityScale: 1, colorHex: l.colorHex });
  }
  const activeCues = spec.cues.filter((c) => !c.muted);
  const spinDegByCueTarget = /* @__PURE__ */ new Map();
  for (const cue of activeCues) {
    const [t0, t1] = cueWindow(cue, durationS);
    const span = t1 - t0;
    if (cue.verb === "light_cue") {
      if (tS < t0 || tS > t1) continue;
      const u = Math.max(0, Math.min(1, (tS - t0) / span));
      const eu = applyEase(u, cue.ease ?? "linear");
      const entry = lights.get(cue.target) ?? { name: cue.target, intensityScale: 1, colorHex: null };
      let scale = entry.intensityScale;
      if (typeof cue.intensity === "number") {
        scale = cue.intensity;
      } else if (Array.isArray(cue.intensity) && cue.intensity.length >= 2) {
        scale = cue.intensity[0] + (cue.intensity[1] - cue.intensity[0]) * eu;
      }
      if (cue.flicker && cue.flicker.periodS > 0) {
        scale *= 1 + cue.flicker.amp * Math.sin(2 * Math.PI * (tS - t0) / cue.flicker.periodS);
      }
      entry.intensityScale = nz(Math.max(0, scale));
      if (typeof cue.color === "string") {
        entry.colorHex = cue.color;
      } else if (Array.isArray(cue.color) && cue.color.length >= 2) {
        entry.colorHex = lerpHex(cue.color[0], cue.color[1], eu);
      }
      lights.set(cue.target, entry);
      continue;
    }
    if (cue.verb === "look_at" || cue.verb === "attach") continue;
    const resolved = ensureActor(cue.target);
    if (!resolved) continue;
    const { node, pose } = resolved;
    if (cue.verb === "spin") {
      if (tS < t0) continue;
      const elapsed = Math.min(tS, t1) - t0;
      let angleDeg = 0;
      if (cue.follows && spinDegByCueTarget.has(cue.follows)) {
        angleDeg = spinDegByCueTarget.get(cue.follows) * (cue.gearRatio ?? 1);
      } else if (typeof cue.rpm === "number") {
        angleDeg = cue.rpm * 6 * elapsed;
      } else if (typeof cue.deg === "number") {
        const u = Math.max(0, Math.min(1, elapsed / span));
        angleDeg = cue.deg * applyEase(u, cue.ease ?? "linear");
      }
      const axis = cue.axis ?? "Z";
      const idx = axis === "X" ? 0 : axis === "Y" ? 1 : 2;
      pose.pivotMm = resolvePivot(node, cue.pivot ?? "center");
      pose.rotationDeg[idx] = nz(pose.rotationDeg[idx] + angleDeg);
      pose.moved = true;
      spinDegByCueTarget.set(cue.target, angleDeg);
      spinDegByCueTarget.set(cue.id, angleDeg);
      continue;
    }
    if (cue.verb === "bob") {
      if (tS < t0 || tS > t1) continue;
      const period = Math.max(0.1, cue.periodS ?? 3);
      const phase = cue.phase ?? 0;
      const theta = 2 * Math.PI * (tS - t0) / period + phase;
      const amp = cue.ampMm ?? 40;
      const axis = cue.axis ?? "Z";
      const idx = axis === "X" ? 0 : axis === "Y" ? 1 : 2;
      pose.offsetMm[idx] = nz(pose.offsetMm[idx] + amp * Math.sin(theta));
      if (typeof cue.pitchDeg === "number") {
        pose.rotationDeg[0] = nz(pose.rotationDeg[0] + cue.pitchDeg * Math.cos(theta));
      }
      if (typeof cue.rollDeg === "number") {
        pose.rotationDeg[1] = nz(pose.rotationDeg[1] + cue.rollDeg * Math.sin(theta));
      }
      pose.moved = true;
      continue;
    }
    if (cue.verb === "orbit") {
      if (tS < t0) continue;
      const u = Math.max(0, Math.min(1, (Math.min(tS, t1) - t0) / span));
      const eu = applyEase(u, cue.ease ?? "linear");
      let center = [0, 0, node.centerMm[2]];
      if (Array.isArray(cue.around) && cue.around.length === 3) {
        center = [cue.around[0], cue.around[1], cue.around[2]];
      } else if (typeof cue.around === "string") {
        const ref = hierarchy.byName.get(cue.around);
        if (ref) center = [ref.centerMm[0], ref.centerMm[1], node.centerMm[2]];
      }
      const dx0 = node.centerMm[0] - center[0];
      const dy0 = node.centerMm[1] - center[1];
      const initR = Math.hypot(dx0, dy0);
      const radius = cue.radiusMm ?? (initR > 1 ? initR : 1e3);
      const baseAngle = typeof cue.phaseDeg === "number" ? cue.phaseDeg * Math.PI / 180 : initR > 1 ? Math.atan2(dy0, dx0) : 0;
      const turns = cue.turns ?? 1;
      const theta = baseAngle + eu * turns * 2 * Math.PI;
      const targetX = center[0] + radius * Math.cos(theta);
      const targetY = center[1] + radius * Math.sin(theta);
      const targetZ = node.centerMm[2] + (cue.heightOffsetMm ?? 0);
      pose.offsetMm = add3(pose.offsetMm, [
        targetX - node.centerMm[0],
        targetY - node.centerMm[1],
        targetZ - node.centerMm[2]
      ]);
      if (cue.faceMotion !== false) {
        const tangentYawDeg = (theta + (turns >= 0 ? Math.PI / 2 : -Math.PI / 2)) * 180 / Math.PI;
        pose.rotationDeg[2] = nz(tangentYawDeg);
      }
      if (typeof cue.bankDeg === "number") {
        pose.rotationDeg[1] = nz(pose.rotationDeg[1] + (turns >= 0 ? cue.bankDeg : -cue.bankDeg));
      }
      pose.moved = true;
      continue;
    }
    if (cue.verb === "move") {
      if (tS < t0) continue;
      const u = Math.max(0, Math.min(1, (Math.min(tS, t1) - t0) / span));
      const eu = applyEase(u, cue.ease ?? "in_out");
      let delta = [0, 0, 0];
      if (Array.isArray(cue.by) && cue.by.length === 3) {
        delta = [cue.by[0], cue.by[1], cue.by[2]];
      } else if (Array.isArray(cue.to) && cue.to.length === 3) {
        delta = sub3([cue.to[0], cue.to[1], cue.to[2]], node.centerMm);
      } else if (typeof cue.toward === "string") {
        const ref = hierarchy.byName.get(cue.toward);
        if (ref) {
          const raw = sub3(ref.centerMm, node.centerMm);
          const dist = len3(raw);
          const stop = cue.stopDistanceMm ?? 0;
          const travel = Math.max(0, dist - stop);
          if (dist > 1e-3) {
            delta = [raw[0] / dist * travel, raw[1] / dist * travel, raw[2] / dist * travel];
          }
        }
      }
      const arcZ = typeof cue.arcMm === "number" ? 4 * cue.arcMm * u * (1 - u) : 0;
      pose.offsetMm = add3(pose.offsetMm, [delta[0] * eu, delta[1] * eu, delta[2] * eu + arcZ]);
      if (cue.faceMotion && (Math.abs(delta[0]) > 1e-3 || Math.abs(delta[1]) > 1e-3)) {
        pose.rotationDeg[2] = nz(Math.atan2(delta[1], delta[0]) * 180 / Math.PI);
      }
      if (cue.groundClamp) {
        pose.groundClamped = true;
      }
      pose.moved = true;
      continue;
    }
    if (cue.verb === "pose") {
      if (tS < t0) continue;
      const elapsed = Math.min(tS, t1) - t0;
      const jointMeta = hierarchy.joints.find((j) => j.name === cue.joint || j.node === node.nodeName) ?? null;
      const fromDeg = cue.from ?? 0;
      const toDeg = cue.toDeg ?? (typeof cue.to === "number" ? cue.to : 0);
      let u;
      if (cue.pingPong) {
        const period = Math.max(0.2, cue.periodS ?? span);
        u = 0.5 - 0.5 * Math.cos(2 * Math.PI * elapsed / period);
      } else {
        u = applyEase(Math.max(0, Math.min(1, elapsed / span)), cue.ease ?? "in_out");
      }
      let angle = fromDeg + (toDeg - fromDeg) * u;
      if (jointMeta?.range) {
        angle = Math.max(jointMeta.range[0], Math.min(jointMeta.range[1], angle));
      }
      const axis = typeof jointMeta?.axis === "string" && (jointMeta.axis === "X" || jointMeta.axis === "Y" || jointMeta.axis === "Z") ? jointMeta.axis : cue.axis ?? "Z";
      const idx = axis === "X" ? 0 : axis === "Y" ? 1 : 2;
      if (jointMeta) pose.pivotMm = [...jointMeta.positionMm];
      pose.rotationDeg[idx] = nz(pose.rotationDeg[idx] + angle);
      pose.moved = true;
      continue;
    }
  }
  for (const cue of activeCues) {
    if (cue.verb !== "attach" || !cue.parent) continue;
    const [t0, t1] = cueWindow(cue, durationS);
    if (tS < t0 || tS > t1) continue;
    const childRes = ensureActor(cue.target);
    const parentRes = ensureActor(cue.parent);
    if (!childRes || !parentRes) continue;
    childRes.pose.offsetMm = add3(childRes.pose.offsetMm, parentRes.pose.offsetMm);
    childRes.pose.attachedTo = parentRes.node.path;
    childRes.pose.moved = childRes.pose.moved || parentRes.pose.moved;
  }
  for (const [path, pose] of actors) {
    const node = hierarchy.byName.get(path);
    let wb = transformBbox(node.bboxMm, pose.pivotMm, pose.rotationDeg, pose.offsetMm);
    if (pose.groundClamped && wb.min[2] < groundZ) {
      const lift = groundZ - wb.min[2];
      pose.offsetMm[2] = nz(pose.offsetMm[2] + lift);
      wb = {
        min: [wb.min[0], wb.min[1], nz(wb.min[2] + lift)],
        max: [wb.max[0], wb.max[1], nz(wb.max[2] + lift)]
      };
    }
    pose.worldBboxMm = wb;
    pose.worldCenterMm = [
      nz((wb.min[0] + wb.max[0]) / 2),
      nz((wb.min[1] + wb.max[1]) / 2),
      nz((wb.min[2] + wb.max[2]) / 2)
    ];
  }
  for (const cue of activeCues) {
    if (cue.verb !== "look_at" || cue.aimAt === void 0) continue;
    const [t0, t1] = cueWindow(cue, durationS);
    if (tS < t0 || tS > t1) continue;
    const res = ensureActor(cue.target);
    if (!res) continue;
    let aimPoint = null;
    if (Array.isArray(cue.aimAt) && cue.aimAt.length === 3) {
      aimPoint = [cue.aimAt[0], cue.aimAt[1], cue.aimAt[2]];
    } else if (typeof cue.aimAt === "string") {
      const targetNode = hierarchy.byName.get(cue.aimAt);
      if (targetNode) {
        const targetPose = actors.get(targetNode.path);
        aimPoint = targetPose ? targetPose.worldCenterMm : targetNode.centerMm;
      }
    }
    if (!aimPoint) continue;
    const dir = sub3(aimPoint, res.pose.worldCenterMm);
    const horiz = Math.hypot(dir[0], dir[1]);
    if (horiz > 1e-3 || Math.abs(dir[2]) > 1e-3) {
      res.pose.rotationDeg[2] = nz(Math.atan2(dir[1], dir[0]) * 180 / Math.PI);
      res.pose.rotationDeg[0] = nz(Math.atan2(dir[2], Math.max(1e-3, horiz)) * 180 / Math.PI);
      res.pose.moved = true;
    }
  }
  return { tS, actors, lights };
}

// src/core/camera.ts
var FRAMING_FACTOR = {
  extreme_wide: 3.3,
  wide: 2.35,
  medium: 1.65,
  closeup: 1.08,
  detail: 0.68
};
var ANGLE_ELEVATION_DEG = {
  eye_level: 9,
  low_hero: -5,
  high_34: 32,
  top_down: 74,
  over_shoulder: 14
};
function lensMmToFovDeg(lensMm = 35) {
  const f = Math.max(12, Math.min(200, lensMm));
  return 2 * Math.atan(24 / (2 * f)) * 180 / Math.PI;
}
function bboxRadius(b) {
  const dx = b.max[0] - b.min[0];
  const dy = b.max[1] - b.min[1];
  const dz = b.max[2] - b.min[2];
  return Math.max(10, 0.5 * Math.hypot(dx, dy, dz));
}
function bboxCenter2(b) {
  return [
    nz((b.min[0] + b.max[0]) / 2),
    nz((b.min[1] + b.max[1]) / 2),
    nz((b.min[2] + b.max[2]) / 2)
  ];
}
function resolveSubject(subject, hierarchy, frame) {
  if (Array.isArray(subject) && subject.length === 3) {
    const fallbackR = hierarchy.totalBboxMm ? bboxRadius(hierarchy.totalBboxMm) * 0.25 : 500;
    return { center: [nz(subject[0]), nz(subject[1]), nz(subject[2])], radius: fallbackR, actorPath: null };
  }
  if (typeof subject === "string" && subject !== "__scene__") {
    const node = hierarchy.byName.get(subject);
    if (node) {
      const pose = frame.actors.get(node.path);
      const box = pose ? pose.worldBboxMm : node.bboxMm;
      return { center: bboxCenter2(box), radius: bboxRadius(box), actorPath: node.path };
    }
  }
  if (hierarchy.totalBboxMm) {
    return {
      center: bboxCenter2(hierarchy.totalBboxMm),
      radius: bboxRadius(hierarchy.totalBboxMm),
      actorPath: null
    };
  }
  return { center: [0, 0, 0], radius: 500, actorPath: null };
}
function lerp3(a, b, u) {
  return [
    nz(a[0] + (b[0] - a[0]) * u),
    nz(a[1] + (b[1] - a[1]) * u),
    nz(a[2] + (b[2] - a[2]) * u)
  ];
}
function sphericalEye(target, dist, azimuthDeg, elevationDeg) {
  const az = azimuthDeg * Math.PI / 180;
  const el = elevationDeg * Math.PI / 180;
  const horiz = dist * Math.cos(el);
  return [
    nz(target[0] + horiz * Math.cos(az)),
    nz(target[1] + horiz * Math.sin(az)),
    nz(target[2] + dist * Math.sin(el))
  ];
}
function pointInsideExpandedBox(p, b, margin) {
  return p[0] >= b.min[0] - margin && p[0] <= b.max[0] + margin && p[1] >= b.min[1] - margin && p[1] <= b.max[1] + margin && p[2] >= b.min[2] - margin && p[2] <= b.max[2] + margin;
}
function applyAutoClearance(eye, target, frame, groundZ, subjectPath) {
  let out = [...eye];
  let nudged = false;
  const minClearZ = groundZ + 25;
  if (out[2] < minClearZ) {
    out[2] = nz(minClearZ);
    nudged = true;
  }
  for (const [path, pose] of frame.actors) {
    if (path === subjectPath) continue;
    const b = pose.worldBboxMm;
    const margin = Math.min(200, Math.max(20, bboxRadius(b) * 0.08));
    if (pointInsideExpandedBox(out, b, margin)) {
      const dx = out[0] - target[0];
      const dy = out[1] - target[1];
      const dz = out[2] - target[2];
      const d = Math.max(1, Math.hypot(dx, dy, dz));
      const push = bboxRadius(b) + margin;
      out = [
        nz(out[0] + dx / d * push),
        nz(out[1] + dy / d * push),
        nz(Math.max(minClearZ, out[2] + Math.max(0, dz / d) * push + margin))
      ];
      nudged = true;
    }
  }
  return { eye: out, nudged };
}
function findActiveShot(spec, tS) {
  const unmuted = spec.shots.filter((s) => !s.muted);
  if (unmuted.length === 0) return null;
  for (const shot of unmuted) {
    const t0 = shot.t?.[0] ?? 0;
    const t1 = shot.t?.[1] ?? spec.durationS;
    if (tS >= t0 && tS <= t1) return shot;
  }
  let fallback = unmuted[0];
  for (const shot of unmuted) {
    if ((shot.t?.[0] ?? 0) <= tS) fallback = shot;
  }
  return fallback;
}
function evaluateCameraAt(spec, hierarchy, frame, tS) {
  const shot = findActiveShot(spec, tS);
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0;
  if (!shot) {
    const sceneSub = resolveSubject("__scene__", hierarchy, frame);
    const lensMm2 = 35;
    const fovDeg2 = lensMmToFovDeg(lensMm2);
    const dist = sceneSub.radius * 2.2 / Math.sin(fovDeg2 * Math.PI / 360);
    const eye2 = sphericalEye(sceneSub.center, dist, 40, 26);
    return {
      shotId: null,
      eyeMm: eye2,
      targetMm: sceneSub.center,
      fovDeg: fovDeg2,
      lensMm: lensMm2,
      subjectRadiusMm: sceneSub.radius,
      nudged: false
    };
  }
  const t0 = shot.t?.[0] ?? 0;
  const t1 = Math.max(t0 + 1e-4, shot.t?.[1] ?? spec.durationS);
  const rawU = Math.max(0, Math.min(1, (tS - t0) / (t1 - t0)));
  const u = applyEase(rawU, shot.ease ?? "in_out");
  const startSub = resolveSubject(shot.subject, hierarchy, frame);
  const endSub = shot.endSubject !== void 0 ? resolveSubject(shot.endSubject, hierarchy, frame) : startSub;
  const target = lerp3(startSub.center, endSub.center, u);
  const radius = startSub.radius + (endSub.radius - startSub.radius) * u;
  const lensMm = shot.lensMm ?? 35;
  const fovDeg = lensMmToFovDeg(lensMm);
  const halfFovRad = fovDeg * Math.PI / 360;
  const framingFactor = FRAMING_FACTOR[shot.framing ?? "medium"] ?? 1.65;
  const baseDist = radius * framingFactor / Math.max(0.1, Math.sin(halfFovRad));
  const baseAz = shot.azimuthDeg ?? 35;
  const baseEl = shot.elevationDeg ?? ANGLE_ELEVATION_DEG[shot.angle ?? "eye_level"] ?? 12;
  let eye;
  switch (shot.move) {
    case "static":
    case "track": {
      eye = sphericalEye(target, baseDist, baseAz, baseEl);
      break;
    }
    case "establishing": {
      const span = shot.azimuthSpanDeg ?? [baseAz - 15, baseAz + 15];
      const az = span[0] + (span[1] - span[0]) * u;
      eye = sphericalEye(target, baseDist * (1.15 - 0.1 * u), az, baseEl + 8);
      break;
    }
    case "orbit": {
      const span = shot.azimuthSpanDeg ?? [baseAz - 45, baseAz + 45];
      const az = span[0] + (span[1] - span[0]) * u;
      eye = sphericalEye(target, baseDist, az, baseEl);
      break;
    }
    case "dolly_in": {
      const d = baseDist * (1.35 - 0.55 * u);
      eye = sphericalEye(target, d, baseAz, baseEl);
      break;
    }
    case "dolly_out": {
      const d = baseDist * (0.85 + 0.65 * u);
      eye = sphericalEye(target, d, baseAz, baseEl);
      break;
    }
    case "crane_up": {
      const el = baseEl - 8 + 32 * u;
      const az = baseAz + 14 * u;
      eye = sphericalEye(target, baseDist * (0.95 + 0.2 * u), az, el);
      break;
    }
    case "crane_down": {
      const el = baseEl + 28 - 28 * u;
      const az = baseAz - 10 * u;
      eye = sphericalEye(target, baseDist * (1.15 - 0.2 * u), az, el);
      break;
    }
    case "flythrough": {
      const pts = shot.waypoints && shot.waypoints.length >= 2 ? shot.waypoints : null;
      if (pts) {
        const scaled = u * (pts.length - 1);
        const idx = Math.min(pts.length - 2, Math.floor(scaled));
        const frac = scaled - idx;
        eye = lerp3(pts[idx], pts[idx + 1], frac);
      } else {
        eye = sphericalEye(target, baseDist * (1.2 - 0.4 * u), baseAz + 30 * u, baseEl);
      }
      break;
    }
    default:
      eye = sphericalEye(target, baseDist, baseAz, baseEl);
  }
  const cleared = applyAutoClearance(eye, target, frame, groundZ, startSub.actorPath);
  return {
    shotId: shot.id,
    eyeMm: cleared.eye,
    targetMm: target,
    fovDeg,
    lensMm,
    subjectRadiusMm: radius,
    nudged: cleared.nudged
  };
}

// src/core/linter.ts
function aabbOverlap(a, b, eps = 1) {
  return a.max[0] > b.min[0] + eps && a.min[0] < b.max[0] - eps && a.max[1] > b.min[1] + eps && a.min[1] < b.max[1] - eps && a.max[2] > b.min[2] + eps && a.min[2] < b.max[2] - eps;
}
function segmentIntersectsBox(p0, p1, box) {
  let tMin = 0.02;
  let tMax = 0.95;
  for (let i = 0; i < 3; i++) {
    const dir = p1[i] - p0[i];
    const minB = box.min[i];
    const maxB = box.max[i];
    if (Math.abs(dir) < 1e-6) {
      if (p0[i] < minB || p0[i] > maxB) return false;
    } else {
      let t1 = (minB - p0[i]) / dir;
      let t2 = (maxB - p0[i]) / dir;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return false;
    }
  }
  return tMax >= tMin;
}
function closestName(needle, candidates) {
  if (candidates.length === 0) return null;
  const low = needle.toLowerCase();
  const sub = candidates.find((c) => c.toLowerCase().includes(low) || low.includes(c.toLowerCase()));
  return sub ?? candidates[0];
}
function lintReel(scene, spec, hierarchy, sampleHz = 10) {
  const tStart = performance.now();
  const hz = Math.max(2, Math.min(20, Math.round(sampleHz)));
  const durationS = Math.max(0.1, spec.durationS);
  const samples = Math.min(600, Math.max(2, Math.ceil(durationS * hz) + 1));
  const findings = [];
  const actorNames = [...hierarchy.byName.keys()];
  const lightNames = hierarchy.lights.map((l) => l.name);
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0;
  for (const cue of spec.cues) {
    if (cue.muted) continue;
    if (cue.verb === "light_cue") {
      if (!lightNames.includes(cue.target)) {
        const hint = closestName(cue.target, lightNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: cue.t?.[0] ?? 0,
          message: `light_cue "${cue.id}" targets unknown light "${cue.target}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast() to list lights` : "call reel_cast() \u2014 scene has no punctual lights"
        });
      }
    } else if (!hierarchy.byName.has(cue.target)) {
      const hint = closestName(cue.target, actorNames);
      findings.push({
        severity: "error",
        kind: "missing_target",
        id: cue.id,
        tS: cue.t?.[0] ?? 0,
        message: `cue "${cue.id}" targets unknown actor "${cue.target}"`,
        fix: hint ? `replace target with "${hint}" or call reel_cast()` : "call reel_cast() to see valid actor names"
      });
    }
    if (cue.t && (cue.t[1] <= cue.t[0] || cue.t[0] < 0 || cue.t[1] > durationS + 1e-3)) {
      findings.push({
        severity: "warn",
        kind: "timing",
        id: cue.id,
        tS: cue.t[0],
        message: `cue "${cue.id}" window [${cue.t[0]}, ${cue.t[1]}] is outside [0, ${durationS}]`,
        fix: `set t within [0, ${durationS}] with end > start`
      });
    }
  }
  for (const shot of spec.shots) {
    if (shot.muted) continue;
    if (typeof shot.subject === "string" && shot.subject !== "__scene__" && !hierarchy.byName.has(shot.subject)) {
      const hint = closestName(shot.subject, actorNames);
      findings.push({
        severity: "error",
        kind: "missing_target",
        id: shot.id,
        tS: shot.t?.[0] ?? 0,
        message: `shot "${shot.id}" targets unknown subject "${shot.subject}"`,
        fix: hint ? `replace subject with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()'
      });
    }
    if (shot.t && (shot.t[1] <= shot.t[0] || shot.t[0] < 0 || shot.t[1] > durationS + 1e-3)) {
      findings.push({
        severity: "warn",
        kind: "timing",
        id: shot.id,
        tS: shot.t[0],
        message: `shot "${shot.id}" window [${shot.t[0]}, ${shot.t[1]}] is outside [0, ${durationS}]`,
        fix: `set t within [0, ${durationS}] with end > start`
      });
    }
  }
  const restOverlaps = /* @__PURE__ */ new Set();
  const pairKey = (a, b) => a < b ? `${a}|${b}` : `${b}|${a}`;
  const topList = hierarchy.topActors;
  for (let i = 0; i < topList.length; i++) {
    for (let j = i + 1; j < topList.length; j++) {
      if (aabbOverlap(topList[i].bboxMm, topList[j].bboxMm)) {
        restOverlaps.add(pairKey(topList[i].path, topList[j].path));
      }
    }
  }
  const reportedGround = /* @__PURE__ */ new Set();
  const reportedCollision = /* @__PURE__ */ new Set();
  const reportedOcclusion = /* @__PURE__ */ new Set();
  const reportedFraming = /* @__PURE__ */ new Set();
  const hasShots = spec.shots.some((s) => !s.muted);
  for (let s = 0; s < samples; s++) {
    const tS = samples === 1 ? 0 : durationS * s / (samples - 1);
    const frame = evaluateReelAt(spec, hierarchy, tS);
    const poses = [...frame.actors.values()];
    for (let i = 0; i < poses.length; i++) {
      const a = poses[i];
      if (!a.moved) continue;
      if (!a.groundClamped && a.worldBboxMm.min[2] < groundZ - 2 && !reportedGround.has(a.name)) {
        reportedGround.add(a.name);
        findings.push({
          severity: "warn",
          kind: "ground_clamp",
          id: a.name,
          tS: round1(tS),
          message: `"${a.name}" dips ${round1(groundZ - a.worldBboxMm.min[2])} mm below floor at t=${round1(tS)}s`,
          fix: `add "groundClamp": true on "${a.name}"'s move cue or raise its Z offset`
        });
      }
      for (let j = 0; j < poses.length; j++) {
        if (i === j) continue;
        const b = poses[j];
        if (a.name.startsWith(`${b.name}/`) || b.name.startsWith(`${a.name}/`)) continue;
        if (a.attachedTo === b.name || b.attachedTo === a.name) continue;
        const key = pairKey(a.name, b.name);
        if (restOverlaps.has(key) || reportedCollision.has(key)) continue;
        if (aabbOverlap(a.worldBboxMm, b.worldBboxMm)) {
          reportedCollision.add(key);
          findings.push({
            severity: "warn",
            kind: "collision",
            id: a.name,
            tS: round1(tS),
            message: `"${a.name}" collides with "${b.name}" at t=${round1(tS)}s`,
            fix: `increase clearance, add arcMm lift, or shorten travel on "${a.name}"`
          });
        }
      }
    }
    if (hasShots) {
      const cam = evaluateCameraAt(spec, hierarchy, frame, tS);
      const shotId = cam.shotId ?? "camera";
      const shot = spec.shots.find((sh) => sh.id === shotId);
      const subjectPath = shot && typeof shot.subject === "string" && shot.subject !== "__scene__" ? hierarchy.byName.get(shot.subject)?.path ?? null : null;
      if (!reportedOcclusion.has(shotId)) {
        for (const p of poses) {
          if (subjectPath && (p.name === subjectPath || p.name.startsWith(`${subjectPath}/`) || subjectPath.startsWith(`${p.name}/`))) {
            continue;
          }
          if (segmentIntersectsBox(cam.eyeMm, cam.targetMm, p.worldBboxMm)) {
            reportedOcclusion.add(shotId);
            findings.push({
              severity: "warn",
              kind: "camera_occlusion",
              id: shotId,
              tS: round1(tS),
              message: `shot "${shotId}" occluded by "${p.name}" at t=${round1(tS)}s`,
              fix: `patch "${shotId}" with azimuthDeg +35 or elevationDeg +15`
            });
            break;
          }
        }
      }
      if (!reportedFraming.has(shotId) && subjectPath) {
        const dist = Math.max(
          1,
          Math.hypot(
            cam.eyeMm[0] - cam.targetMm[0],
            cam.eyeMm[1] - cam.targetMm[1],
            cam.eyeMm[2] - cam.targetMm[2]
          )
        );
        const visibleHeight = 2 * dist * Math.tan(cam.fovDeg * Math.PI / 360);
        const coverage = 2 * cam.subjectRadiusMm / Math.max(1, visibleHeight);
        if (coverage < 0.14) {
          reportedFraming.add(shotId);
          findings.push({
            severity: "warn",
            kind: "framing",
            id: shotId,
            tS: round1(tS),
            message: `shot "${shotId}" frames subject very small (${Math.round(coverage * 100)}% height) at t=${round1(tS)}s`,
            fix: `tighten framing to "medium" or "closeup" or increase lensMm`
          });
        } else if (coverage > 0.96) {
          reportedFraming.add(shotId);
          findings.push({
            severity: "warn",
            kind: "framing",
            id: shotId,
            tS: round1(tS),
            message: `shot "${shotId}" crops subject tightly (${Math.round(coverage * 100)}% height) at t=${round1(tS)}s`,
            fix: `widen framing to "wide" or decrease lensMm`
          });
        }
      }
    }
  }
  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warnCount = findings.filter((f) => f.severity === "warn").length;
  const elapsedMs = round1(performance.now() - tStart);
  return {
    ok: errorCount === 0,
    scene,
    reel: spec.name,
    durationS,
    sampleHz: hz,
    samples,
    elapsedMs,
    errorCount,
    warnCount,
    findings
  };
}

// src/host/service.ts
import { readFile as readFile2, stat } from "node:fs/promises";
import { join as join2, resolve } from "node:path";
var SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
var ReelService = class {
  storeDir;
  reels = new ReelStore();
  spruePeer = null;
  hierarchyCache = null;
  constructor(cfg) {
    this.storeDir = resolve(cfg.storeDir);
  }
  attachSpruePeer(peer) {
    this.spruePeer = peer;
  }
  effectiveStoreDir() {
    const peerDir = this.spruePeer?.cfg?.storeDir;
    return typeof peerDir === "string" && peerDir.trim() ? resolve(peerDir) : this.storeDir;
  }
  async resolveSceneName(explicit) {
    if (explicit && SCENE_ID_RE.test(explicit.trim())) {
      return explicit.trim();
    }
    if (typeof this.spruePeer?.modelId === "string" && SCENE_ID_RE.test(this.spruePeer.modelId)) {
      return this.spruePeer.modelId;
    }
    try {
      const raw = await readFile2(join2(this.effectiveStoreDir(), "active-scene.json"), "utf8");
      const parsed = JSON.parse(raw);
      if (typeof parsed.active === "string" && SCENE_ID_RE.test(parsed.active)) {
        return parsed.active;
      }
    } catch {
    }
    return "current";
  }
  sceneDir(scene) {
    if (!SCENE_ID_RE.test(scene)) {
      throw new Error(`dsh-reel: invalid scene name ${JSON.stringify(scene)}`);
    }
    return join2(this.effectiveStoreDir(), scene);
  }
  glbPath(scene) {
    return join2(this.sceneDir(scene), "build", "asset.glb");
  }
  async readGlb(explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const p = this.glbPath(scene);
    try {
      const st = await stat(p);
      const bytes = await readFile2(p);
      return { scene, bytes, stamp: `${st.mtimeMs}:${st.size}` };
    } catch {
      return null;
    }
  }
  async loadHierarchy(explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const p = this.glbPath(scene);
    let st;
    try {
      st = await stat(p);
    } catch {
      return null;
    }
    const stamp = `${st.mtimeMs}:${st.size}`;
    const cacheKey = `${scene}:${stamp}`;
    if (this.hierarchyCache && this.hierarchyCache.key === cacheKey) {
      return { scene, hierarchy: this.hierarchyCache.hierarchy, stamp };
    }
    const bytes = await readFile2(p);
    const hierarchy = parseGlbHierarchy(bytes);
    this.hierarchyCache = { key: cacheKey, hierarchy };
    return { scene, hierarchy, stamp };
  }
  async cast(explicitScene, expand) {
    const loaded = await this.loadHierarchy(explicitScene);
    if (!loaded) {
      const scene = await this.resolveSceneName(explicitScene);
      return {
        scene,
        totalBboxMm: null,
        totalMeshCount: 0,
        actors: [],
        lights: [],
        joints: []
      };
    }
    return buildCastSheet(loaded.scene, loaded.hierarchy, expand);
  }
  async direct(input) {
    const scene = await this.resolveSceneName(input.scene);
    const spec = await this.reels.patchDirect(this.sceneDir(scene), input);
    return {
      ok: true,
      scene,
      reel: spec.name,
      durationS: spec.durationS,
      loop: spec.loop,
      cueCount: spec.cues.length,
      shotCount: spec.shots.length,
      spec
    };
  }
  async camera(input) {
    const scene = await this.resolveSceneName(input.scene);
    const spec = await this.reels.patchCamera(this.sceneDir(scene), input);
    return {
      ok: true,
      scene,
      reel: spec.name,
      durationS: spec.durationS,
      cueCount: spec.cues.length,
      shotCount: spec.shots.length,
      spec
    };
  }
  async check(explicitScene, explicitReel, sampleHz = 10) {
    const loaded = await this.loadHierarchy(explicitScene);
    const scene = loaded?.scene ?? await this.resolveSceneName(explicitScene);
    const spec = await this.reels.load(this.sceneDir(scene), explicitReel);
    if (!loaded) {
      return {
        ok: false,
        scene,
        reel: spec.name,
        durationS: spec.durationS,
        sampleHz,
        samples: 0,
        elapsedMs: 0,
        errorCount: 1,
        warnCount: 0,
        findings: [
          {
            severity: "error",
            kind: "missing_target",
            id: scene,
            tS: 0,
            message: `scene "${scene}" has no compiled asset.glb yet`,
            fix: "build a scene with sprue_patch_part or plinth_compose first"
          }
        ]
      };
    }
    return lintReel(scene, spec, loaded.hierarchy, sampleHz);
  }
  async listReels(explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const dir = this.sceneDir(scene);
    const [activeReel, reels] = await Promise.all([this.reels.getActive(dir), this.reels.list(dir)]);
    return { scene, activeReel, reels };
  }
  async setActiveReel(reel, explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const activeReel = await this.reels.setActive(this.sceneDir(scene), reel);
    return { scene, activeReel };
  }
  async saveReel(spec, explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const dir = this.sceneDir(scene);
    const saved = await this.reels.save(dir, spec);
    await this.reels.setActive(dir, saved.name);
    return { scene, spec: saved };
  }
  async deleteReel(reel, explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const res = await this.reels.delete(this.sceneDir(scene), reel);
    return { scene, ...res };
  }
  async state(explicitScene, explicitReel) {
    const loaded = await this.loadHierarchy(explicitScene);
    const scene = loaded?.scene ?? await this.resolveSceneName(explicitScene);
    const dir = this.sceneDir(scene);
    const activeReel = explicitReel?.trim() || await this.reels.getActive(dir);
    const [reels, reel] = await Promise.all([this.reels.list(dir), this.reels.load(dir, activeReel)]);
    const cast = loaded ? buildCastSheet(scene, loaded.hierarchy) : null;
    return {
      ok: true,
      scene,
      hasGlb: loaded !== null,
      buildStamp: loaded?.stamp ?? null,
      activeReel: reel.name,
      reels,
      reel,
      cast
    };
  }
};

// src/host/index.ts
var name = PLUGIN_NAME;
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
function readJsonBody(req, limit = 512 * 1024) {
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
function queryParams(req) {
  const raw = typeof req?.url === "string" ? req.url : "";
  const idx = raw.indexOf("?");
  return new URLSearchParams(idx >= 0 ? raw.slice(idx + 1) : "");
}
function strOpt(v) {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : void 0;
}
function numOpt(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : void 0;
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
var STANDALONE_PLAYER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Wunderkammer \u2014 The Reel</title>
  <style>
    * { box-sizing: border-box; }
    html, body, #app { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #14171c; color: #e8e2d5; font-family: system-ui, -apple-system, sans-serif; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script src="/api/reel/player.js"></script>
</body>
</html>
`;
function buildToolDefs(service) {
  const wrap = async (run) => {
    try {
      return await run();
    } catch (err) {
      return { ok: false, error: msg(err) };
    }
  };
  return [
    {
      name: "reel_cast",
      description: "Return the compact Director's Cast Sheet (<600 tokens) for the active (or named) scene's immutable asset.glb: top-level actors, world bboxes (z-up mm), pivots, s3d_joint ranges, and lights. Pass `expand` to inspect sub-dolls inside one hero actor.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          expand: {
            type: "string",
            description: 'Optional actor name/path to expand into its direct sub-dolls (e.g. "orr_celestial_orrery_2").'
          }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(async () => {
        const sheet = await service.cast(strOpt(args.scene), strOpt(args.expand));
        return { ok: true, ...sheet };
      })
    },
    {
      name: "reel_direct",
      description: 'Choreograph actors and lights on a named reel (default "idle"; e.g. "idle" for ambient snowglobe loops, "trailer" for directed cuts) without rebuilding CAD. Zero trig/quaternions \u2014 use verbs: spin, bob, orbit, move, pose (s3d_joint), look_at, light_cue, attach. Cues patch by stable `id` (mode="merge" default, or "replace").',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: 'Named reel (defaults to active reel, e.g. "idle" or "trailer").' },
          durationS: { type: "number", description: "Reel duration in seconds (default 12)." },
          loop: { type: "boolean", description: "Loop playback continuously (default true)." },
          mode: { type: "string", enum: ["merge", "replace"], description: "Merge cues by id (default) or replace all cues." },
          removeIds: {
            type: "array",
            items: { type: "string" },
            description: 'Optional cue ids to remove when mode="merge".'
          },
          cues: {
            type: "array",
            description: "Array of choreography cues (each needs id, target, verb).",
            items: { type: "object", additionalProperties: true }
          }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(
        () => service.direct({
          scene: strOpt(args.scene),
          reel: strOpt(args.reel),
          durationS: numOpt(args.durationS),
          loop: typeof args.loop === "boolean" ? args.loop : void 0,
          mode: args.mode === "replace" ? "replace" : "merge",
          removeIds: Array.isArray(args.removeIds) ? args.removeIds : void 0,
          cues: Array.isArray(args.cues) ? args.cues : void 0
        })
      )
    },
    {
      name: "reel_camera",
      description: 'Author subject-relative camera shots for Director Cut mode on a named reel. Specify subject (actor name or "__scene__"), move (static|establishing|orbit|dolly_in|dolly_out|crane_up|crane_down|track|flythrough), framing (extreme_wide|wide|medium|closeup|detail), angle (eye_level|low_hero|high_34|top_down|over_shoulder), and lensMm. Harness computes exact collision-cleared rails.',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: 'Named reel (defaults to active reel, e.g. "trailer").' },
          durationS: { type: "number", description: "Optional reel duration override in seconds." },
          mode: { type: "string", enum: ["merge", "replace"], description: "Merge shots by id (default) or replace all shots." },
          removeIds: {
            type: "array",
            items: { type: "string" },
            description: 'Optional shot ids to remove when mode="merge".'
          },
          shots: {
            type: "array",
            description: "Array of camera shots (each needs id, t: [startS, endS], move, subject).",
            items: { type: "object", additionalProperties: true }
          }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(
        () => service.camera({
          scene: strOpt(args.scene),
          reel: strOpt(args.reel),
          durationS: numOpt(args.durationS),
          mode: args.mode === "replace" ? "replace" : "merge",
          removeIds: Array.isArray(args.removeIds) ? args.removeIds : void 0,
          shots: Array.isArray(args.shots) ? args.shots : void 0
        })
      )
    },
    {
      name: "reel_check",
      description: "Deterministic ~10 ms kinematic linter (10 Hz) verifying missing targets, groundClamp drops, actor-vs-static/actor AABB collisions, camera sightline occlusions, and framing coverage \u2014 returns 1-line actionable fixes before any render.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: "Optional reel name (defaults to active reel)." },
          sampleHz: { type: "number", description: "Sampling rate in Hz (default 10, range 2..20)." }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(() => service.check(strOpt(args.scene), strOpt(args.reel), numOpt(args.sampleHz) ?? 10))
    }
  ];
}
function apply(ctx, rawConfig) {
  const storeDir = resolve2(
    typeof rawConfig?.storeDir === "string" && rawConfig.storeDir.trim() ? rawConfig.storeDir.trim() : process.env.SPRUE_STORE_DIR?.trim() || join3(process.cwd(), ".dsh", "sprue")
  );
  const service = new ReelService({ storeDir });
  if (typeof ctx.provide === "function") {
    try {
      ctx.provide("reel", service);
    } catch {
    }
  }
  withOptionalService(
    ctx,
    "sprue",
    (v) => Boolean(v && typeof v === "object"),
    (innerCtx, sprueSvc) => {
      service.attachSpruePeer(sprueSvc);
      if (typeof innerCtx.effect === "function") {
        innerCtx.effect(() => () => service.attachSpruePeer(null));
      }
    }
  );
  withOptionalService(
    ctx,
    "tools",
    (v) => Boolean(v && typeof v.register === "function"),
    (innerCtx, tools) => {
      const defs = buildToolDefs(service);
      const disposers = defs.map((def) => tools.register(def));
      if (typeof innerCtx.effect === "function") {
        innerCtx.effect(() => () => {
          for (const d of disposers) {
            try {
              d();
            } catch {
            }
          }
        });
      }
    }
  );
  const pkgRoot = resolve2(dirname(fileURLToPath(import.meta.url)), "..");
  const playerJsPath = join3(pkgRoot, "lib", "player.js");
  withOptionalService(
    ctx,
    "webServer",
    (v) => Boolean(v && typeof v.register === "function"),
    (innerCtx, webServer) => {
      const routes = [
        {
          path: "/api/reel/health",
          handler: async (_req, res) => {
            sendJson(res, 200, { ok: true, plugin: PLUGIN_NAME, version: PLUGIN_VERSION });
          }
        },
        {
          path: "/api/reel/state",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const payload = await service.state(q.get("scene") ?? void 0, q.get("reel") ?? void 0);
              sendJson(res, 200, payload);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/list",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const payload = await service.listReels(q.get("scene") ?? void 0);
              sendJson(res, 200, { ok: true, ...payload });
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/active",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const reel = strOpt(body.reel);
              if (!reel) return sendJson(res, 400, { ok: false, error: "missing reel name" });
              const out = await service.setActiveReel(reel, strOpt(body.scene));
              sendJson(res, 200, { ok: true, ...out });
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/save",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const spec = body.spec;
              if (!spec || typeof spec !== "object") {
                return sendJson(res, 400, { ok: false, error: "missing spec" });
              }
              const out = await service.saveReel(spec, strOpt(body.scene));
              sendJson(res, 200, { ok: true, ...out });
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/direct",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const out = await service.direct({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                durationS: numOpt(body.durationS),
                loop: typeof body.loop === "boolean" ? body.loop : void 0,
                mode: body.mode === "replace" ? "replace" : "merge",
                removeIds: Array.isArray(body.removeIds) ? body.removeIds : void 0,
                cues: Array.isArray(body.cues) ? body.cues : void 0
              });
              sendJson(res, 200, out);
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/camera",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const out = await service.camera({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                durationS: numOpt(body.durationS),
                mode: body.mode === "replace" ? "replace" : "merge",
                removeIds: Array.isArray(body.removeIds) ? body.removeIds : void 0,
                shots: Array.isArray(body.shots) ? body.shots : void 0
              });
              sendJson(res, 200, out);
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/delete",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const reel = strOpt(body.reel);
              if (!reel) return sendJson(res, 400, { ok: false, error: "missing reel name" });
              const out = await service.deleteReel(reel, strOpt(body.scene));
              sendJson(res, 200, { ok: true, ...out });
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/check",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const hzRaw = q.get("sampleHz");
              const hz = hzRaw ? Number(hzRaw) : 10;
              const report = await service.check(
                q.get("scene") ?? void 0,
                q.get("reel") ?? void 0,
                Number.isFinite(hz) ? hz : 10
              );
              sendJson(res, 200, report);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/glb",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const glb = await service.readGlb(q.get("scene") ?? void 0);
              if (!glb) return sendJson(res, 404, { ok: false, error: "no compiled asset.glb for scene" });
              res.statusCode = 200;
              res.setHeader("cache-control", "no-store");
              res.setHeader("content-type", "model/gltf-binary");
              res.setHeader("content-length", glb.bytes.byteLength);
              res.end(glb.bytes);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/player",
          handler: async (_req, res) => {
            res.statusCode = 200;
            res.setHeader("cache-control", "no-store");
            res.setHeader("content-type", "text/html; charset=utf-8");
            res.setHeader("content-length", Buffer.byteLength(STANDALONE_PLAYER_HTML));
            res.end(STANDALONE_PLAYER_HTML);
          }
        },
        {
          path: "/api/reel/player.js",
          handler: async (_req, res) => {
            try {
              const js = await readFile3(playerJsPath);
              res.statusCode = 200;
              res.setHeader("cache-control", "no-store");
              res.setHeader("content-type", "application/javascript; charset=utf-8");
              res.setHeader("content-length", js.byteLength);
              res.end(js);
            } catch (err) {
              sendJson(res, 404, { ok: false, error: `player bundle missing: ${msg(err)}` });
            }
          }
        }
      ];
      const disposers = routes.map((r) => webServer.register({ kind: "exact", path: r.path, handler: r.handler }));
      if (typeof innerCtx.effect === "function") {
        innerCtx.effect(() => () => {
          for (const d of disposers) {
            try {
              d();
            } catch {
            }
          }
        });
      }
    }
  );
}
export {
  ReelService,
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
