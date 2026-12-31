// src/core/header.ts
function buildDustHeader(options = {}) {
  const task = options.task ?? "generate";
  const lang = options.lang ?? "sand3d";
  const version = options.version ?? "1.x.x";
  const form = options.form ?? "parts";
  const joints = options.joints ?? false;
  if (options.bbox !== void 0 && options.largestDimension !== void 0) {
    throw new Error("dust header: bbox and largestDimension are mutually exclusive");
  }
  if (options.bbox !== void 0) {
    const { min, max } = options.bbox;
    for (const v of [...min, ...max]) {
      if (!Number.isInteger(v)) throw new Error("dust header: bbox values must be integer mm");
    }
  }
  if (options.largestDimension !== void 0 && !Number.isInteger(options.largestDimension)) {
    throw new Error("dust header: largestDimension must be integer mm");
  }
  const parts = [
    `"task":${JSON.stringify(task)}`,
    `"lang":${JSON.stringify(lang)}`,
    `"version":${JSON.stringify(version)}`,
    `"form":${JSON.stringify(form)}`,
    `"joints":${joints ? "true" : "false"}`
  ];
  if (options.bbox !== void 0) {
    const { min, max } = options.bbox;
    parts.push(`"bbox":{"min":[${min.join(",")}],"max":[${max.join(",")}]}`);
  }
  if (options.largestDimension !== void 0) {
    parts.push(`"largest_dimension":${options.largestDimension}`);
  }
  return `{${parts.join(",")}}`;
}
function stripCodeFences(text) {
  const fenced = text.match(/```(?:python|py)?\s*\n([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  return body.replace(/\s+$/, "") + "\n";
}
function looksLikeSand3d(program) {
  return /import\s+sand3d|from\s+sand3d/.test(program) && /(^|\n)\s*def\s+\w+\s*\(/.test(program);
}
function fitImageDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("fitImageDimensions: width and height must be positive integers");
  }
  const MAX_AREA = 512 * 512;
  const snap32 = (v) => Math.max(32, Math.floor(v / 32) * 32);
  if (width * height <= MAX_AREA && width % 32 === 0 && height % 32 === 0) {
    return { width, height };
  }
  const scale = Math.min(1, Math.sqrt(MAX_AREA / (width * height)));
  return { width: snap32(width * scale), height: snap32(height * scale) };
}

// src/core/ast-guard.ts
var ALLOWED_IMPORTS = /* @__PURE__ */ new Set(["sand3d", "numpy", "math", "random"]);
var ALLOWED_IMPORTS_LABEL = "sand3d, numpy, math, and random";
var BANNED_CALLS = /* @__PURE__ */ new Set(["eval", "exec", "compile", "__import__", "open", "input"]);
var ALLOWED_DUNDER = /* @__PURE__ */ new Set(["__version__"]);
function stripStringsAndComment(raw) {
  const noStrings = raw.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""');
  return noStrings.replace(/#.*$/, "");
}
function guardProgram(source) {
  const violations = [];
  const lines = source.split("\n");
  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    const line = stripStringsAndComment(raw);
    const fromRe = /\bfrom\s+([A-Za-z_][\w.]*)\s+import\b/g;
    const importRe = /\bimport\s+([A-Za-z_][\w.]*)/g;
    let m;
    const lineWithoutFrom = line.replace(fromRe, (_full, mod) => {
      const root = mod.split(".")[0];
      if (!ALLOWED_IMPORTS.has(root)) {
        violations.push({
          line: lineNo,
          rule: "import",
          detail: `import of ${mod} is not allowed; only ${ALLOWED_IMPORTS_LABEL}`
        });
      }
      return " ";
    });
    while ((m = importRe.exec(lineWithoutFrom)) !== null) {
      const root = m[1].split(".")[0];
      if (!ALLOWED_IMPORTS.has(root)) {
        violations.push({
          line: lineNo,
          rule: "import",
          detail: `import of ${m[1]} is not allowed; only ${ALLOWED_IMPORTS_LABEL}`
        });
      }
    }
    const callRe = new RegExp(`(?<![.\\w])(${[...BANNED_CALLS].join("|")})\\s*\\(`, "g");
    while ((m = callRe.exec(line)) !== null) {
      violations.push({
        line: lineNo,
        rule: "call",
        detail: `call to ${m[1]}() is not allowed`
      });
    }
    const dunderStrictRe = /\.\s*(__[A-Za-z]\w*__)/g;
    while ((m = dunderStrictRe.exec(line)) !== null) {
      const attr = m[1];
      if (!ALLOWED_DUNDER.has(attr)) {
        violations.push({
          line: lineNo,
          rule: "dunder",
          detail: `access to ${attr} is not allowed`
        });
      }
    }
  });
  if (violations.length === 0) return { ok: true };
  return { ok: false, violations };
}
function formatViolations(result) {
  return result.violations.map((v) => `line ${v.line}: ${v.detail}`).join("; ");
}

// src/core/glb.ts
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
function nz(v) {
  return v === 0 ? 0 : v;
}
function gltfBoxToSand3dMm(box) {
  return {
    min: [nz(box.min[0] * 1e3), nz(-box.max[2] * 1e3), nz(box.min[1] * 1e3)],
    max: [nz(box.max[0] * 1e3), nz(-box.min[2] * 1e3), nz(box.max[1] * 1e3)]
  };
}
function round4(v) {
  const r = Math.round(v * 1e4) / 1e4;
  return r === 0 ? 0 : r;
}
function gltfLocalAxisToSand3dWorld(world, localAxis) {
  const [lx, ly, lz] = localAxis;
  const wx = world[0] * lx + world[4] * ly + world[8] * lz;
  const wy = world[1] * lx + world[5] * ly + world[9] * lz;
  const wz = world[2] * lx + world[6] * ly + world[10] * lz;
  const len = Math.hypot(wx, wy, wz);
  if (!Number.isFinite(len) || len < 1e-8) return [0, 0, 1];
  return [round4(wx / len), round4(-wz / len), round4(wy / len)];
}
function formatAxisLabel(axis) {
  if (typeof axis === "string") return axis.trim().toUpperCase() || null;
  if (!Array.isArray(axis) || axis.length < 3) return null;
  const [x, y, z] = axis;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  const best = ax >= ay && ax >= az ? 0 : ay >= ax && ay >= az ? 1 : 2;
  const dom = best === 0 ? x : best === 1 ? y : z;
  const name = best === 0 ? "X" : best === 1 ? "Y" : "Z";
  const sign = dom < 0 ? "-" : "+";
  const absDom = Math.min(1, Math.abs(dom));
  const tiltDeg = Math.round(Math.acos(absDom) * 180 / Math.PI * 10) / 10;
  return tiltDeg <= 0.2 ? `${sign}${name}` : `${tiltDeg}\xB0 from ${sign}${name}`;
}
function parseGlbSummary(input) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length < 12) throw new Error("glb: buffer shorter than 12-byte header");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 1179937895) throw new Error("glb: bad magic (not glTF)");
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`glb: unsupported version ${version}`);
  const totalLength = dv.getUint32(8, true);
  if (totalLength > buf.length) throw new Error("glb: declared length exceeds buffer");
  let json = null;
  let offset = 12;
  while (offset + 8 <= totalLength) {
    const chunkLength = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + chunkLength > buf.length) throw new Error("glb: chunk exceeds buffer");
    if (chunkType === 1313821514) {
      json = JSON.parse(new TextDecoder().decode(buf.subarray(dataStart, dataStart + chunkLength)));
    }
    offset = dataStart + chunkLength + (4 - chunkLength % 4) % 4;
  }
  if (!json) throw new Error("glb: no JSON chunk found");
  const accessors = json.accessors ?? [];
  const meshes = json.meshes ?? [];
  const nodes = json.nodes ?? [];
  const lightDefs = json.extensions?.KHR_lights_punctual?.lights ?? json.lights ?? [];
  const lights = [];
  const joints = [];
  const anchors = [];
  const meshLocal = meshes.map((mesh) => {
    let box = null;
    for (const prim of mesh.primitives ?? []) {
      const posIndex = prim.attributes?.POSITION;
      if (posIndex === void 0) continue;
      const acc = accessors[posIndex];
      if (!acc?.min || !acc?.max || acc.min.length < 3 || acc.max.length < 3) continue;
      const primBox = {
        min: [acc.min[0], acc.min[1], acc.min[2]],
        max: [acc.max[0], acc.max[1], acc.max[2]]
      };
      box = box ? unionBbox(box, primBox) : primBox;
    }
    return box;
  });
  const parts = [];
  const sceneIndex = json.scene ?? 0;
  const sceneRoots = json.scenes?.[sceneIndex]?.nodes ?? [];
  const visit = (nodeIndex, parentMatrix) => {
    if (nodeIndex < 0 || nodeIndex >= nodes.length) return;
    const node = nodes[nodeIndex];
    const world = mul(parentMatrix, nodeMatrix(node));
    if (node.mesh !== void 0 && node.mesh < meshes.length) {
      const local = meshLocal[node.mesh];
      if (local) {
        const corners = [];
        for (const cx of [local.min[0], local.max[0]]) {
          for (const cy of [local.min[1], local.max[1]]) {
            for (const cz of [local.min[2], local.max[2]]) {
              corners.push([cx, cy, cz]);
            }
          }
        }
        let worldBox = null;
        for (const corner of corners) {
          const p = transformPoint(world, corner);
          worldBox = worldBox ? {
            min: [
              Math.min(worldBox.min[0], p[0]),
              Math.min(worldBox.min[1], p[1]),
              Math.min(worldBox.min[2], p[2])
            ],
            max: [
              Math.max(worldBox.max[0], p[0]),
              Math.max(worldBox.max[1], p[1]),
              Math.max(worldBox.max[2], p[2])
            ]
          } : { min: p, max: p };
        }
        parts.push({
          // naming law: node names come from the verb's `name` arg — node.name is authoritative
          name: node.name || meshes[node.mesh].name || `mesh_${node.mesh}`,
          bboxMm: gltfBoxToSand3dMm(worldBox)
        });
      }
    }
    const lightIdx = node.extensions?.KHR_lights_punctual?.light;
    if (lightIdx !== void 0 && lightDefs[lightIdx] !== void 0) {
      const def = lightDefs[lightIdx];
      const p = transformPoint(world, [0, 0, 0]);
      const s3d = def.extras?.s3d_light;
      lights.push({
        name: node.name || def.name || `light_${lightIdx}`,
        type: def.type ?? s3d?.kind ?? null,
        powerLm: s3d?.power ?? (def.intensity !== void 0 ? def.intensity * 4 * Math.PI : null),
        intensityCd: def.intensity ?? null,
        colorHex: s3d?.color ?? null,
        shadow: s3d?.shadow ?? null,
        positionMm: [nz(p[0] * 1e3), nz(-p[2] * 1e3), nz(p[1] * 1e3)]
      });
    }
    if (node.extras?.s3d_joint) {
      const rawJoints = Array.isArray(node.extras.s3d_joint) ? node.extras.s3d_joint : [node.extras.s3d_joint];
      const p = transformPoint(world, [0, 0, 0]);
      const posMm = [nz(p[0] * 1e3), nz(-p[2] * 1e3), nz(p[1] * 1e3)];
      const nodeName = node.name || `node_${nodeIndex}`;
      for (const j of rawJoints) {
        if (!j || typeof j !== "object") continue;
        const kind = j.kind ?? j.type ?? null;
        const r = j.range ?? j.limits;
        let range = Array.isArray(r) && r.length >= 2 && Number.isFinite(r[0]) && Number.isFinite(r[1]) ? [nz(r[0]), nz(r[1])] : null;
        if (range === null && typeof j.lower === "number" && typeof j.upper === "number" && Number.isFinite(j.lower) && Number.isFinite(j.upper)) {
          const scale = kind === "prismatic" ? 1e3 : 180 / Math.PI;
          range = [round4(j.lower * scale), round4(j.upper * scale)];
        }
        const axis = typeof j.axis === "string" ? j.axis : Array.isArray(j.axis) && j.axis.length >= 3 ? gltfLocalAxisToSand3dWorld(world, [Number(j.axis[0]), Number(j.axis[1]), Number(j.axis[2])]) : null;
        const axisLabel = formatAxisLabel(axis);
        const role = typeof j.role === "string" && j.role.trim() ? j.role.trim() : null;
        const follows = typeof j.follows === "string" ? j.follows : typeof j.mimic?.joint === "string" ? j.mimic.joint : null;
        const ratio = typeof j.ratio === "number" && Number.isFinite(j.ratio) ? nz(j.ratio) : typeof j.mimic?.multiplier === "number" && Number.isFinite(j.mimic.multiplier) ? nz(j.mimic.multiplier) : null;
        joints.push({
          name: typeof j.name === "string" && j.name ? j.name : nodeName,
          node: nodeName,
          ...role ? { role } : {},
          kind,
          axis,
          ...axisLabel ? { axisLabel } : {},
          range,
          follows,
          ratio,
          positionMm: posMm
        });
      }
    }
    if (node.extras?.s3d_anchor || node.mesh === void 0 && typeof node.extras?.role === "string") {
      const rawAnchors = node.extras.s3d_anchor ? Array.isArray(node.extras.s3d_anchor) ? node.extras.s3d_anchor : [node.extras.s3d_anchor] : [{ name: node.name, role: node.extras.role }];
      const p = transformPoint(world, [0, 0, 0]);
      const posMm = [nz(p[0] * 1e3), nz(-p[2] * 1e3), nz(p[1] * 1e3)];
      const nodeName = node.name || `node_${nodeIndex}`;
      for (const a of rawAnchors) {
        if (!a || typeof a !== "object") continue;
        anchors.push({
          name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : nodeName,
          node: nodeName,
          role: typeof a.role === "string" && a.role.trim() ? a.role.trim() : null,
          positionMm: posMm
        });
      }
    }
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const root of sceneRoots) visit(root, identity());
  let total = null;
  for (const part of parts) total = total ? unionBbox(total, part.bboxMm) : part.bboxMm;
  const EPS = 1;
  for (const light of lights) {
    if (light.type === "directional") continue;
    const [lx, ly, lz] = light.positionMm;
    let occluder = null;
    let bestVol = Infinity;
    for (const part of parts) {
      const { min, max } = part.bboxMm;
      if (lx > min[0] + EPS && lx < max[0] - EPS && ly > min[1] + EPS && ly < max[1] - EPS && lz > min[2] + EPS && lz < max[2] - EPS) {
        const vol = (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
        if (vol < bestVol) {
          bestVol = vol;
          occluder = part.name;
        }
      }
    }
    if (occluder) light.occludedBy = occluder;
  }
  return { parts, lights, joints, ...anchors.length > 0 ? { anchors } : {}, totalBboxMm: total };
}

// src/core/sidecar.ts
import { spawn as nodeSpawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
var BLENDER_CPU_SAFE_ENV = Object.freeze({
  CUDA_VISIBLE_DEVICES: "",
  HIP_VISIBLE_DEVICES: "",
  LIBGL_ALWAYS_SOFTWARE: "1",
  GALLIUM_DRIVER: "llvmpipe",
  __GLX_VENDOR_LIBRARY_NAME: "mesa"
});
function wrapNodeSpawn(command, args, options) {
  const child = nodeSpawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const exitCode = new Promise((resolve) => {
    child.on("exit", (code) => resolve(code));
    child.on("error", () => resolve(-1));
  });
  return {
    exitCode,
    stdout: child.stdout,
    stderr: child.stderr,
    kill: (signal) => child.kill(signal)
  };
}
async function collectLastJsonLine(stream) {
  const RECENT = 64;
  const recent = [];
  let acc = "";
  const push = (line) => {
    if (line.trim().length === 0) return;
    recent.push(line);
    if (recent.length > RECENT) recent.shift();
  };
  for await (const chunk of stream) {
    acc += chunk.toString("utf8");
    const lines = acc.split("\n");
    acc = lines.pop() ?? "";
    for (const line of lines) push(line);
  }
  if (acc.trim().length > 0) push(acc);
  for (let i = recent.length - 1; i >= 0; i--) {
    const line = recent[i].trim();
    if (line.startsWith("{") && line.endsWith("}")) {
      try {
        JSON.parse(line);
        return line;
      } catch {
      }
    }
  }
  return recent.length > 0 ? recent[recent.length - 1].trim() : "";
}
async function collectTail(stream, cap = 4096) {
  let text = "";
  for await (const chunk of stream) {
    text += chunk.toString("utf8");
    if (text.length > cap) text = text.slice(-cap);
  }
  return text;
}
function withTimeout(promise, ms, onTimeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`timeout after ${ms} ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
async function runPythonScript(scriptPath, scriptArgs, cfg) {
  const spawnFn = cfg.spawnFn ?? wrapNodeSpawn;
  const timeoutMs = cfg.timeoutMs ?? 3e4;
  const child = spawnFn(cfg.pythonBin, [scriptPath, ...scriptArgs], {
    env: cfg.env
  });
  let timedOut = false;
  const stderrDrain = collectTail(child.stderr).catch(() => "");
  try {
    const [exitCode, stdoutLine] = await withTimeout(
      Promise.all([child.exitCode, collectLastJsonLine(child.stdout)]),
      timeoutMs,
      () => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }
    );
    if (timedOut) {
      return { ok: false, stage: "timeout", error: `sidecar exceeded ${timeoutMs} ms`, exitCode: null };
    }
    let receipt = null;
    if (stdoutLine) {
      try {
        receipt = JSON.parse(stdoutLine);
      } catch {
        receipt = null;
      }
    }
    if (exitCode === 0 && receipt && receipt.ok === true) {
      return { ...receipt, exitCode };
    }
    if (receipt) {
      return { ...receipt, ok: false, exitCode };
    }
    const tail = (await stderrDrain).trim();
    return {
      ok: false,
      stage: "spawn",
      error: `sidecar exited ${exitCode} without a JSON receipt${tail ? `: ${tail.slice(-200)}` : ""}`,
      exitCode
    };
  } catch (err) {
    if (timedOut) {
      return { ok: false, stage: "timeout", error: `sidecar exceeded ${timeoutMs} ms`, exitCode: null };
    }
    return {
      ok: false,
      stage: "spawn",
      error: err instanceof Error ? err.message : String(err),
      exitCode: null
    };
  }
}
async function runRunner(programPath, outGlbPath, cfg) {
  const args = [programPath, "-o", outGlbPath];
  if (cfg.seed !== void 0) args.push("--seed", String(Math.trunc(cfg.seed)));
  return runPythonScript(cfg.runnerPath, args, cfg);
}
async function compileProgram(source, cfg, workDir) {
  const guard = guardProgram(source);
  if (!guard.ok) {
    return {
      receipt: {
        ok: false,
        stage: "guard",
        error: formatViolations(guard),
        exitCode: 2
      },
      parts: [],
      totalBboxMm: null
    };
  }
  const dir = workDir ?? await mkdtemp(join(tmpdir(), "sprue-"));
  try {
    const programPath = join(dir, "program.py");
    const outGlbPath = join(dir, "asset.glb");
    await writeFile(programPath, source, "utf8");
    const receipt = await runRunner(programPath, outGlbPath, cfg);
    if (!receipt.ok) {
      return { receipt, parts: [], totalBboxMm: null };
    }
    try {
      const glb = await readFile(outGlbPath);
      const summary = parseGlbSummary(glb);
      return {
        receipt,
        parts: summary.parts,
        totalBboxMm: summary.totalBboxMm,
        glb: new Uint8Array(glb)
      };
    } catch (err) {
      return {
        receipt: {
          ...receipt,
          ok: false,
          stage: "glb",
          error: err instanceof Error ? err.message : String(err)
        },
        parts: [],
        totalBboxMm: null
      };
    }
  } finally {
    if (!workDir) await rm(dir, { recursive: true, force: true }).catch(() => void 0);
  }
}
async function renderGlbViews(inputPath, outDir, cfg) {
  const renderPath = cfg.renderPath ?? join(cfg.runnerPath, "..", "render-views.py");
  const renderDevice = cfg.renderDevice ?? "cpu";
  const mergedEnv = renderDevice === "cpu" ? { ...BLENDER_CPU_SAFE_ENV, ...cfg.env } : cfg.env;
  const receipt = await runPythonScript(
    renderPath,
    [inputPath, "--out-dir", outDir, "--size", String(cfg.size ?? 512)],
    { ...cfg, env: mergedEnv, timeoutMs: cfg.timeoutMs ?? 6e4 }
  );
  return receipt;
}

// src/core/compiler.ts
import { existsSync } from "node:fs";
import { mkdir, readFile as readFile2, writeFile as writeFile2 } from "node:fs/promises";
import { basename, extname, join as join2 } from "node:path";
function createLocalPythonBackend(cfg) {
  const toSidecar = (timeoutMs) => ({
    pythonBin: cfg.pythonBin,
    runnerPath: cfg.runnerPath,
    timeoutMs: timeoutMs ?? cfg.timeoutMs,
    renderDevice: cfg.renderDevice ?? "cpu",
    ...cfg.spawnFn ? { spawnFn: cfg.spawnFn } : {}
  });
  return {
    kind: "local-python",
    compile(source, opts) {
      return compileProgram(source, { ...toSidecar(opts?.timeoutMs), ...opts?.seed !== void 0 ? { seed: opts.seed } : {} });
    },
    renderViews(inputPath, outDir, opts) {
      return renderGlbViews(inputPath, outDir, {
        ...toSidecar(opts?.timeoutMs ?? Math.max(cfg.timeoutMs, 18e4)),
        ...opts?.size !== void 0 ? { size: opts.size } : {}
      });
    },
    exportMesh(inputPath, outPath, format, opts) {
      return runPythonScript(cfg.exportMeshPath, [inputPath, "--format", format, "--out", outPath], toSidecar(opts?.timeoutMs));
    },
    async health() {
      const available = existsSync(cfg.pythonBin);
      const runner = existsSync(cfg.runnerPath);
      return {
        kind: "local-python",
        available,
        pythonBin: cfg.pythonBin,
        runner
      };
    }
  };
}
function authHeaders(apiKey) {
  return {
    "content-type": "application/json",
    ...apiKey ? { authorization: `Bearer ${apiKey}` } : {}
  };
}
async function fetchJsonWithTimeout(url, init, timeoutMs, fetchImpl) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ac.signal });
    const text = await res.text();
    let body = null;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed;
      }
    } catch {
      body = null;
    }
    return { status: res.status, ok: res.ok, body, text };
  } finally {
    clearTimeout(timer);
  }
}
function createHttpCompilerBackend(cfg) {
  const baseUrl = cfg.baseUrl.replace(/\/+$/, "");
  const fetchImpl = cfg.fetchImpl ?? fetch;
  return {
    kind: "http",
    async compile(source, opts) {
      const timeoutMs = opts?.timeoutMs ?? cfg.timeoutMs;
      const seed = opts?.seed ?? 0;
      try {
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/compile`,
          {
            method: "POST",
            headers: authHeaders(cfg.apiKey),
            body: JSON.stringify({ source, seed })
          },
          timeoutMs,
          fetchImpl
        );
        const rec = res.body?.receipt ?? res.body ?? {};
        if (!res.ok || res.body?.ok === false || rec.ok === false) {
          return {
            receipt: {
              ok: false,
              stage: typeof rec.stage === "string" ? rec.stage : "compile",
              error: typeof rec.error === "string" ? rec.error : typeof res.body?.error === "string" ? res.body.error : `compiler HTTP ${res.status}: ${res.text.slice(0, 200)}`,
              ...typeof rec.line === "number" ? { line: rec.line } : {},
              ...typeof rec.def === "string" ? { def: rec.def } : {},
              exitCode: res.ok ? 0 : res.status
            },
            parts: [],
            totalBboxMm: null
          };
        }
        const glbB64 = typeof res.body?.glbBase64 === "string" ? res.body.glbBase64 : null;
        if (!glbB64) {
          return {
            receipt: {
              ok: false,
              stage: "glb",
              error: "compiler returned ok without glbBase64 payload",
              exitCode: 0
            },
            parts: [],
            totalBboxMm: null
          };
        }
        const glb = new Uint8Array(Buffer.from(glbB64, "base64"));
        const summary = parseGlbSummary(glb);
        return {
          receipt: {
            ...rec,
            ok: true,
            bytes: glb.byteLength,
            exitCode: 0
          },
          parts: summary.parts,
          totalBboxMm: summary.totalBboxMm,
          glb
        };
      } catch (err) {
        const isAbort = err instanceof Error && err.name === "AbortError";
        return {
          receipt: {
            ok: false,
            stage: isAbort ? "timeout" : "http",
            error: isAbort ? `compiler exceeded ${timeoutMs} ms` : err instanceof Error ? err.message : String(err),
            exitCode: null
          },
          parts: [],
          totalBboxMm: null
        };
      }
    },
    async renderViews(inputPath, outDir, opts) {
      const timeoutMs = opts?.timeoutMs ?? Math.max(cfg.timeoutMs, 18e4);
      try {
        const raw = await readFile2(inputPath);
        const kind = extname(inputPath).toLowerCase() === ".stl" ? "stl" : "glb";
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/render-views`,
          {
            method: "POST",
            headers: authHeaders(cfg.apiKey),
            body: JSON.stringify({
              assetBase64: raw.toString("base64"),
              kind,
              size: opts?.size ?? 512
            })
          },
          timeoutMs,
          fetchImpl
        );
        if (!res.ok || res.body?.ok === false) {
          return {
            ok: false,
            stage: typeof res.body?.stage === "string" ? res.body.stage : "render",
            error: typeof res.body?.error === "string" ? res.body.error : `compiler render HTTP ${res.status}: ${res.text.slice(0, 200)}`,
            exitCode: res.ok ? 0 : res.status
          };
        }
        const rawViews = Array.isArray(res.body?.views) ? res.body.views : [];
        await mkdir(outDir, { recursive: true });
        const written = [];
        for (let i = 0; i < rawViews.length; i++) {
          const item = rawViews[i];
          if (!item || typeof item.pngBase64 !== "string") continue;
          const safeName = basename(typeof item.name === "string" && item.name.trim() ? item.name : `view-${i}.png`);
          const dest = join2(outDir, safeName);
          await writeFile2(dest, Buffer.from(item.pngBase64, "base64"));
          written.push(dest);
        }
        return { ok: true, views: written, exitCode: 0 };
      } catch (err) {
        const isAbort = err instanceof Error && err.name === "AbortError";
        return {
          ok: false,
          stage: isAbort ? "timeout" : "render",
          error: isAbort ? `compiler render exceeded ${timeoutMs} ms` : err instanceof Error ? err.message : String(err),
          exitCode: null
        };
      }
    },
    async exportMesh(inputPath, outPath, format, opts) {
      const timeoutMs = opts?.timeoutMs ?? cfg.timeoutMs;
      try {
        const raw = await readFile2(inputPath);
        const kind = extname(inputPath).toLowerCase() === ".stl" ? "stl" : "glb";
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/export-mesh`,
          {
            method: "POST",
            headers: authHeaders(cfg.apiKey),
            body: JSON.stringify({
              assetBase64: raw.toString("base64"),
              kind,
              format
            })
          },
          timeoutMs,
          fetchImpl
        );
        if (!res.ok || res.body?.ok === false) {
          return {
            ok: false,
            stage: typeof res.body?.stage === "string" ? res.body.stage : "export",
            error: typeof res.body?.error === "string" ? res.body.error : `compiler export HTTP ${res.status}: ${res.text.slice(0, 200)}`,
            exitCode: res.ok ? 0 : res.status
          };
        }
        const meshB64 = typeof res.body?.meshBase64 === "string" ? res.body.meshBase64 : null;
        if (!meshB64) {
          return { ok: false, stage: "export", error: "compiler returned ok without meshBase64 payload", exitCode: 0 };
        }
        const bytes = Buffer.from(meshB64, "base64");
        await writeFile2(outPath, bytes);
        return { ok: true, bytes: bytes.byteLength, exitCode: 0 };
      } catch (err) {
        const isAbort = err instanceof Error && err.name === "AbortError";
        return {
          ok: false,
          stage: isAbort ? "timeout" : "export",
          error: isAbort ? `compiler export exceeded ${timeoutMs} ms` : err instanceof Error ? err.message : String(err),
          exitCode: null
        };
      }
    },
    async health(opts) {
      if (!opts?.probe) {
        return { kind: "http", available: true, baseUrl };
      }
      try {
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/health`,
          { method: "GET", headers: cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {} },
          Math.min(cfg.timeoutMs, 5e3),
          fetchImpl
        );
        if (!res.ok || res.body?.ok === false) {
          return {
            kind: "http",
            available: false,
            baseUrl,
            error: typeof res.body?.error === "string" ? res.body.error : `HTTP ${res.status}`
          };
        }
        const versions = res.body?.versions && typeof res.body.versions === "object" ? res.body.versions : void 0;
        return {
          kind: "http",
          available: true,
          baseUrl,
          ...versions ? { versions } : {}
        };
      } catch (err) {
        return {
          kind: "http",
          available: false,
          baseUrl,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    }
  };
}

// src/core/store.ts
import { link, mkdir as mkdir2, readFile as readFile3, readdir, rename, rm as rm2, stat, writeFile as writeFile3 } from "node:fs/promises";
import { join as join3 } from "node:path";
var tmpSeq = 0;
async function atomicWriteFile(path, data) {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  try {
    if (typeof data === "string") await writeFile3(tmp, data, "utf8");
    else await writeFile3(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    await rm2(tmp, { force: true }).catch(() => void 0);
    throw err;
  }
}
var ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
var ProgramStore = class {
  dir;
  rootDir;
  id;
  constructor(rootDir, id) {
    if (!ID_RE.test(id)) {
      throw new Error(`ProgramStore: invalid id ${JSON.stringify(id)} (allowed: [A-Za-z0-9._-], first char alphanumeric)`);
    }
    this.rootDir = rootDir;
    this.id = id;
    this.dir = join3(rootDir, id);
  }
  revPath(rev) {
    return join3(this.dir, "revs", `rev-${String(rev).padStart(3, "0")}.py`);
  }
  async readMeta() {
    const metaPath = join3(this.dir, "meta.json");
    let raw;
    try {
      raw = await readFile3(metaPath, "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") {
        const existingRevs = await this.listRevs();
        const maxRev = existingRevs.length > 0 ? existingRevs[existingRevs.length - 1] : 0;
        const now = (/* @__PURE__ */ new Date()).toISOString();
        return {
          id: this.id,
          createdAt: now,
          updatedAt: now,
          rev: maxRev,
          history: existingRevs.map((r) => ({ rev: r, at: now, note: "reconstructed" }))
        };
      }
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        `ProgramStore(${this.id}): corrupt meta.json (invalid JSON) \u2014 refusing to overwrite; repair meta.json or reconstruct from revs/`
      );
    }
    if (!parsed || typeof parsed !== "object" || typeof parsed.rev !== "number" || !Number.isInteger(parsed.rev) || parsed.rev < 0 || !Array.isArray(parsed.history)) {
      throw new Error(
        `ProgramStore(${this.id}): corrupt meta.json (invalid schema) \u2014 refusing to overwrite; repair meta.json or reconstruct from revs/`
      );
    }
    return parsed;
  }
  async writeMeta(meta) {
    await atomicWriteFile(join3(this.dir, "meta.json"), JSON.stringify(meta, null, 2));
  }
  async init() {
    await mkdir2(join3(this.dir, "revs"), { recursive: true });
    await mkdir2(join3(this.dir, "build"), { recursive: true });
    await mkdir2(join3(this.dir, "stills"), { recursive: true });
    const metaPath = join3(this.dir, "meta.json");
    try {
      await stat(metaPath);
      await this.readMeta();
    } catch (err) {
      if (err?.code === "ENOENT") {
        const meta = await this.readMeta();
        await this.writeMeta(meta);
      } else {
        throw err;
      }
    }
  }
  /**
   * Logical undo/redo position. Legacy metas (no stacks) migrate to a linear
   * fallback: every rev before the head is undoable, nothing is redoable.
   */
  positions(meta) {
    const head = meta.head ?? meta.rev;
    const undoStack = meta.undoStack ?? Array.from({ length: Math.max(head - 1, 0) }, (_, i) => i + 1);
    return { head, undoStack: [...undoStack], redoStack: [...meta.redoStack ?? []] };
  }
  /**
   * Materialize `source` as the next monotonic rev and move the logical head
   * there. The stacks are supplied by the caller (save/undo/redo) so all three
   * paths share one write shape and `meta.rev` never goes backwards.
   */
  async appendRev(source, note, stacks) {
    await this.init();
    const meta = await this.readMeta();
    const existingRevs = await this.listRevs();
    const maxExisting = existingRevs.length > 0 ? existingRevs[existingRevs.length - 1] : 0;
    const rev = Math.max(meta.rev, maxExisting) + 1;
    await writeFile3(this.revPath(rev), source, { encoding: "utf8", flag: "wx" });
    await atomicWriteFile(join3(this.dir, "program.py"), source);
    const at = (/* @__PURE__ */ new Date()).toISOString();
    meta.rev = rev;
    meta.head = rev;
    meta.undoStack = stacks.undoStack;
    meta.redoStack = stacks.redoStack;
    meta.updatedAt = at;
    meta.history.push({ rev, at, ...note ? { note } : {} });
    await this.writeMeta(meta);
    return rev;
  }
  /**
   * Save program.py as the next revision; returns the new rev number.
   * Any fresh save extends the forward timeline and clears the redo branch.
   */
  async saveProgram(source, note) {
    const meta = await this.readMeta();
    const { head, undoStack } = this.positions(meta);
    if (head >= 1) undoStack.push(head);
    return this.appendRev(source, note, { undoStack, redoStack: [] });
  }
  async loadProgram() {
    let source;
    try {
      source = await readFile3(join3(this.dir, "program.py"), "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
    const meta = await this.readMeta();
    return { source, rev: meta.rev };
  }
  async listRevs() {
    try {
      const entries = await readdir(join3(this.dir, "revs"));
      return entries.map((name) => name.match(/^rev-(\d+)\.py$/)).filter((m) => m !== null).map((m) => Number.parseInt(m[1], 10)).sort((a, b) => a - b);
    } catch {
      return [];
    }
  }
  async readRev(rev) {
    try {
      return await readFile3(this.revPath(rev), "utf8");
    } catch {
      return null;
    }
  }
  /** Restore an old revision's content as a NEW revision (append-only). */
  async restoreRev(rev) {
    const source = await readFile3(this.revPath(rev), "utf8");
    return this.saveProgram(source, `restored rev-${rev}`);
  }
  /**
   * Undo = step the logical head one state back (H7: stack-driven, never
   * `rev - 1` file arithmetic — that ping-ponged between the last two states).
   * The target's content is materialized as a new monotonic rev; the state we
   * left becomes redoable. Returns null when nothing to undo.
   */
  async undo() {
    const meta = await this.readMeta();
    const { head, undoStack, redoStack } = this.positions(meta);
    if (undoStack.length === 0) return null;
    const target = undoStack.pop();
    const source = await readFile3(this.revPath(target), "utf8");
    if (head >= 1) redoStack.push(head);
    return this.appendRev(source, `restored rev-${target}`, { undoStack, redoStack });
  }
  /**
   * Redo = step the logical head one state forward along the redo branch
   * (materialized as a new monotonic rev, mirroring undo). Returns null when
   * nothing to redo — e.g. after a fresh save cleared the branch.
   */
  async redo() {
    const meta = await this.readMeta();
    const { head, undoStack, redoStack } = this.positions(meta);
    if (redoStack.length === 0) return null;
    const target = redoStack.pop();
    const source = await readFile3(this.revPath(target), "utf8");
    if (head >= 1) undoStack.push(head);
    return this.appendRev(source, `redid rev-${target}`, { undoStack, redoStack });
  }
  async writeBuild(glb) {
    return this.writeBuildFile("asset.glb", glb);
  }
  /** Write an arbitrary build asset (asset.glb | asset.stl) under build/ atomically. */
  async writeBuildFile(name, data) {
    await mkdir2(join3(this.dir, "build"), { recursive: true });
    const path = join3(this.dir, "build", name);
    await atomicWriteFile(path, data);
    return path;
  }
  /**
   * Hardlink a build asset from another scene store (zero extra disk bytes on
   * `save_as` snapshots); falls back to copy if cross-device. Returns true when
   * the asset existed and was linked/copied.
   */
  async linkBuildFileFrom(sourceStore, name) {
    const src = join3(sourceStore.dir, "build", name);
    try {
      await stat(src);
    } catch {
      return false;
    }
    await mkdir2(join3(this.dir, "build"), { recursive: true });
    const dst = join3(this.dir, "build", name);
    const tmp = `${dst}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
    try {
      await link(src, tmp);
      await rename(tmp, dst);
      return true;
    } catch {
      await rm2(tmp, { force: true }).catch(() => void 0);
      const data = await sourceStore.readBuildFile(name);
      if (!data) return false;
      await this.writeBuildFile(name, data);
      return true;
    }
  }
  async readBuild() {
    return this.readBuildFile("asset.glb");
  }
  async readBuildFile(name) {
    try {
      return await readFile3(join3(this.dir, "build", name));
    } catch {
      return null;
    }
  }
  /** stat of a build asset — (mtimeMs, size) keys the state() parse cache. null if absent. */
  async statBuildFile(name) {
    try {
      const s = await stat(join3(this.dir, "build", name));
      return { mtimeMs: s.mtimeMs, size: s.size };
    } catch {
      return null;
    }
  }
  async removeBuildFile(name) {
    await rm2(join3(this.dir, "build", name), { force: true }).catch(() => void 0);
  }
  get buildDir() {
    return join3(this.dir, "build");
  }
  get stillsDir() {
    return join3(this.dir, "stills");
  }
  async writeStill(name, png) {
    const safe = name.replace(/[^A-Za-z0-9._-]/g, "_");
    await mkdir2(join3(this.dir, "stills"), { recursive: true });
    const path = join3(this.dir, "stills", `${safe}.png`);
    await writeFile3(path, png);
    return path;
  }
  async meta() {
    return this.readMeta();
  }
  async updateCompressionMeta(patch) {
    const meta = await this.readMeta();
    if (typeof patch.compressMuted === "boolean") meta.compressMuted = patch.compressMuted;
    if (patch.incrementBuildCounter) meta.compressBuildCounter = (meta.compressBuildCounter ?? 0) + 1;
    if (patch.lastCompression !== void 0) meta.lastCompression = patch.lastCompression;
    meta.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    await this.writeMeta(meta);
    return meta;
  }
  async hasBuild() {
    return this.hasBuildFile("asset.glb");
  }
  async hasBuildFile(name) {
    try {
      const s = await stat(join3(this.dir, "build", name));
      return s.size > 0;
    } catch {
      return false;
    }
  }
};

// src/core/draft-client.ts
var DraftError = class extends Error {
  constructor(message, status, body, finishReason, completionTokens) {
    super(message);
    this.status = status;
    this.body = body;
    this.finishReason = finishReason;
    this.completionTokens = completionTokens;
    this.name = "DraftError";
  }
};
var DEFAULT_SYSTEM_MESSAGE = "You are a Sandflow 3D model.";
var DEFAULT_DRAFT_TEMPERATURE = 0.6;
function buildDraftMessages(cfg, req) {
  const header = buildDustHeader(req.header);
  const textBlock = req.text && req.text.trim().length > 0 ? `${header}

${req.text}` : header;
  const content = [{ type: "text", text: textBlock }];
  for (const url of req.images ?? []) {
    content.push({ type: "image_url", image_url: { url } });
  }
  return [
    { role: "system", content: cfg.systemMessage ?? DEFAULT_SYSTEM_MESSAGE },
    { role: "user", content }
  ];
}
async function generateDraft(cfg, req, fetchImpl = fetch) {
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  const temperature = req.temperature ?? DEFAULT_DRAFT_TEMPERATURE;
  const body = {
    messages: buildDraftMessages(cfg, req),
    ...cfg.model ? { model: cfg.model } : {},
    max_tokens: req.maxTokens ?? 1200,
    temperature,
    stream: false
  };
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: req.signal
    });
  } catch (err) {
    throw new DraftError(`draft provider unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new DraftError(`draft provider HTTP ${res.status}`, res.status, text.slice(0, 300));
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DraftError("draft provider returned non-JSON body", res.status, text.slice(0, 300));
  }
  const choice = json.choices?.[0];
  const raw = choice?.message?.content;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    const finishReason = choice?.finish_reason;
    const completionTokens = typeof json.usage?.completion_tokens === "number" ? json.usage.completion_tokens : void 0;
    const diag = [
      finishReason !== void 0 ? `finish_reason=${finishReason}` : null,
      completionTokens !== void 0 ? `completion_tokens=${completionTokens}` : null,
      `temperature=${temperature}`
    ].filter(Boolean).join(", ");
    throw new DraftError(
      `draft provider returned an empty completion (${diag})`,
      res.status,
      void 0,
      finishReason,
      completionTokens
    );
  }
  return {
    program: stripCodeFences(raw),
    raw,
    usage: json.usage,
    finishReason: choice?.finish_reason
  };
}

// src/core/pilot.ts
var PILOT_PART_MANIFEST_CAP = 150;
var PilotError = class extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
    this.name = "PilotError";
  }
};
var PILOT_SYSTEM_MESSAGE = "You are an advisory visual observer for parametric CAD renders. Report concise, grounded observations about geometry, lighting, and anomalies (the human operator in the live 3D viewport is the final gate). Reply with ONE JSON object only.";
var VERDICT_KINDS = /* @__PURE__ */ new Set(["forward", "reset", "reshot_part"]);
function manifestLines(req) {
  const lines = [];
  if (req.parts && req.parts.length > 0) {
    const shown = req.parts.slice(0, PILOT_PART_MANIFEST_CAP);
    const fmt = (p) => p.sizeMm ? `${p.name} (${p.sizeMm.map((v) => Math.round(v)).join("\xD7")} mm)` : p.name;
    lines.push(`Parts: ${shown.map(fmt).join(", ")}.`);
    const rest = req.partCount ?? req.parts.length;
    if (rest > shown.length) {
      lines.push(`\u2026and ${rest - shown.length} more parts NOT listed \u2014 never target them with contextPart.`);
    }
    lines.push("contextPart MUST be exactly one of the listed part names, or null.");
  }
  if (req.lights && req.lights.length > 0) {
    const fmt = (l) => [l.name, l.type ?? null, l.powerLm !== null && l.powerLm !== void 0 ? `${Math.round(l.powerLm)} lm` : null].filter((v) => v !== null && v !== void 0).join(" ");
    lines.push(`Lights: ${req.lights.map(fmt).join(", ")}.`);
  }
  return lines;
}
function buildPilotMessages(req) {
  const ctx = [
    req.rev !== void 0 ? `Revision ${req.rev}.` : void 0,
    req.partCount !== void 0 ? `${req.partCount} named parts.` : void 0,
    req.focus && req.focus.trim().length > 0 ? `Focus: ${req.focus.trim()}` : void 0
  ].filter(Boolean).join(" ");
  const text = [
    ctx || "Judge this build.",
    ...manifestLines(req),
    "Reply with JSON exactly of the form:",
    '{"advisory":"ok|note","verdict":"forward|reset|reshot_part","contextPart":null,"brightness":"ok|blown|dark","colors":"readable|washed|off","anomalies":[],"notes":null}',
    "Use advisory=ok and verdict=forward whenever the geometry is readable; only list concrete, visually verified anomalies (never invent defects)."
  ].join("\n");
  const content = [{ type: "text", text }];
  for (const url of req.images) {
    content.push({ type: "image_url", image_url: { url } });
  }
  return [
    { role: "system", content: PILOT_SYSTEM_MESSAGE },
    { role: "user", content }
  ];
}
function extractVerdictJson(raw) {
  const text = raw.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new PilotError(`pilot returned no JSON object: ${text.slice(0, 160)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    throw new PilotError(
      `pilot returned unparseable JSON: ${err instanceof Error ? err.message : String(err)} \u2014 raw: ${text.slice(0, 160)}`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PilotError(`pilot JSON is not an object: ${text.slice(0, 160)}`);
  }
  const obj = parsed;
  const rawVerdict = obj.verdict;
  const rawAdvisory = obj.advisory;
  let verdict;
  if (typeof rawVerdict === "string" && VERDICT_KINDS.has(rawVerdict)) {
    verdict = rawVerdict;
  } else if (rawAdvisory === "ok") {
    verdict = "forward";
  } else if (rawAdvisory === "note") {
    verdict = "reshot_part";
  } else {
    throw new PilotError(`pilot verdict must be one of forward|reset|reshot_part, got ${JSON.stringify(rawVerdict)}`);
  }
  const strOrNull = (v) => typeof v === "string" && v.trim().length > 0 ? v : null;
  const anomalies = Array.isArray(obj.anomalies) ? obj.anomalies.filter((a) => typeof a === "string") : [];
  const advisory = rawAdvisory === "ok" || rawAdvisory === "note" ? rawAdvisory : verdict === "forward" && anomalies.length === 0 ? "ok" : "note";
  return {
    verdict,
    advisory,
    contextPart: strOrNull(obj.contextPart),
    brightness: strOrNull(obj.brightness),
    colors: strOrNull(obj.colors),
    anomalies,
    notes: strOrNull(obj.notes)
  };
}
async function requestPilotVerdict(cfg, req, fetchImpl = fetch) {
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  const body = {
    messages: buildPilotMessages(req),
    ...cfg.model ? { model: cfg.model } : {},
    max_tokens: cfg.maxTokens ?? 4096,
    temperature: 0,
    stream: false
  };
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: req.signal
    });
  } catch (err) {
    throw new PilotError(`pilot provider unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new PilotError(`pilot provider HTTP ${res.status}`, res.status, text.slice(0, 300));
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new PilotError("pilot provider returned non-JSON body", res.status, text.slice(0, 300));
  }
  const choice = json.choices?.[0];
  const raw = choice?.message?.content;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new PilotError(
      "pilot returned an empty completion \u2014 reasoning model? raise pilotProvider.maxTokens",
      res.status
    );
  }
  return { verdict: extractVerdictJson(raw), raw, usage: json.usage, finishReason: choice?.finish_reason };
}

// src/core/program.ts
var DEF_LINE_RE = /^def\s+([A-Za-z_]\w*)\s*\(/gm;
var BLENDER_DUP_RE = /\.\d{3}$/;
var NON_PART_VERBS = /* @__PURE__ */ new Set([
  "material",
  "color",
  "print",
  "len",
  "str",
  "int",
  "float",
  "range",
  "enumerate",
  "zip",
  "dict",
  "list",
  "tuple",
  "set",
  "getattr",
  "setattr",
  "hasattr"
]);
function buildLineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}
function offsetToLineFast(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = lo + hi >>> 1;
    if (lineStarts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi + 1;
}
function offsetToLine(source, offset) {
  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let i = 0; i < limit; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}
function fullLineSlice(source, start, end, lineStarts) {
  let lineStartOffset = start;
  while (lineStartOffset > 0 && source.charCodeAt(lineStartOffset - 1) !== 10) lineStartOffset--;
  let lineEndOffset = end;
  while (lineEndOffset < source.length && source.charCodeAt(lineEndOffset) !== 10) lineEndOffset++;
  const endOffset = Math.max(lineStartOffset, lineEndOffset - 1);
  return {
    text: source.slice(lineStartOffset, lineEndOffset),
    lineStart: lineStarts ? offsetToLineFast(lineStarts, lineStartOffset) : offsetToLine(source, lineStartOffset),
    lineEnd: lineStarts ? offsetToLineFast(lineStarts, endOffset) : offsetToLine(source, endOffset)
  };
}
function readStringLiteral(source, pos, limit) {
  const quote = source[pos];
  if (quote !== '"' && quote !== "'") return null;
  if (source[pos + 1] === quote && source[pos + 2] === quote) {
    const close = source.indexOf(quote.repeat(3), pos + 3);
    return { value: "", end: close === -1 ? limit : Math.min(close + 3, limit) };
  }
  let value = "";
  let i = pos + 1;
  while (i < limit) {
    const ch = source[i];
    if (ch === "\\" && i + 1 < limit) {
      value += source[i + 1];
      i += 2;
      continue;
    }
    if (ch === quote) return { value, end: i + 1 };
    if (ch === "\n") return null;
    value += ch;
    i++;
  }
  return null;
}
function scanVerbPartCalls(source, sliceStart, sliceEnd, lineStarts) {
  const matches = [];
  let i = sliceStart;
  while (i < sliceEnd) {
    const ch = source[i];
    if (ch === "#") {
      while (i < sliceEnd && source[i] !== "\n") i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const str = readStringLiteral(source, i, sliceEnd);
      i = str ? str.end : i + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const identStart = i;
      while (i < sliceEnd && /[A-Za-z0-9_.]/.test(source[i])) i++;
      const fullIdent = source.slice(identStart, i);
      let j = i;
      while (j < sliceEnd && (source[j] === " " || source[j] === "	")) j++;
      if (j < sliceEnd && source[j] === "(") {
        const verb = fullIdent.includes(".") ? fullIdent.slice(fullIdent.lastIndexOf(".") + 1) : fullIdent;
        const openParen = j;
        let k = openParen + 1;
        let depth = 1;
        let argIndex = 0;
        let argStart = k;
        let foundName = null;
        let closeParen = -1;
        const checkArg = (rawStart, rawEnd, idx) => {
          if (foundName !== null) return;
          let a = rawStart;
          while (a < rawEnd && /\s/.test(source[a])) a++;
          if (a >= rawEnd) return;
          if (idx === 0 && (source[a] === '"' || source[a] === "'")) {
            const lit = readStringLiteral(source, a, rawEnd);
            if (lit && lit.value.length > 0) {
              let tail = lit.end;
              while (tail < rawEnd && /\s/.test(source[tail])) tail++;
              if (tail === rawEnd) foundName = lit.value;
            }
            return;
          }
          if (source.slice(a, rawEnd).startsWith("name")) {
            let p = a + 4;
            while (p < rawEnd && (source[p] === " " || source[p] === "	")) p++;
            if (p < rawEnd && source[p] === "=" && source[p + 1] !== "=") {
              p++;
              while (p < rawEnd && (source[p] === " " || source[p] === "	")) p++;
              if (p < rawEnd && (source[p] === '"' || source[p] === "'")) {
                const lit = readStringLiteral(source, p, rawEnd);
                if (lit && lit.value.length > 0) foundName = lit.value;
              }
            }
          }
        };
        while (k < sliceEnd && depth > 0) {
          const c = source[k];
          if (c === "#") {
            while (k < sliceEnd && source[k] !== "\n") k++;
            continue;
          }
          if (c === '"' || c === "'") {
            const lit = readStringLiteral(source, k, sliceEnd);
            k = lit ? lit.end : k + 1;
            continue;
          }
          if (c === "(" || c === "[" || c === "{") {
            depth++;
            k++;
            continue;
          }
          if (c === ")" || c === "]" || c === "}") {
            depth--;
            if (depth === 0) {
              checkArg(argStart, k, argIndex);
              closeParen = k + 1;
            }
            k++;
            continue;
          }
          if (c === "," && depth === 1) {
            checkArg(argStart, k, argIndex);
            argIndex++;
            argStart = k + 1;
            k++;
            continue;
          }
          k++;
        }
        if (foundName !== null && !NON_PART_VERBS.has(verb) && closeParen > openParen) {
          const slice = fullLineSlice(source, identStart, closeParen, lineStarts);
          matches.push({
            name: foundName,
            verb,
            callStart: identStart,
            callEnd: closeParen,
            lineStart: slice.lineStart,
            lineEnd: slice.lineEnd,
            snippet: slice.text
          });
        }
        i = openParen + 1;
        continue;
      }
      continue;
    }
    i++;
  }
  return matches;
}
function partSpans(source) {
  const heads = [];
  DEF_LINE_RE.lastIndex = 0;
  let m;
  while ((m = DEF_LINE_RE.exec(source)) !== null) {
    heads.push({ name: m[1], start: m.index });
  }
  return heads.map((h, i) => {
    const limit = i + 1 < heads.length ? heads[i + 1].start : source.length;
    const nl = source.indexOf("\n", h.start);
    let end = limit;
    if (nl !== -1 && nl < limit) {
      let pos = nl + 1;
      while (pos < limit) {
        const nextNl = source.indexOf("\n", pos);
        const lineEnd = nextNl === -1 || nextNl > limit ? limit : nextNl;
        const line = source.slice(pos, lineEnd);
        if (line.length > 0 && !/^\s/.test(line) && !line.startsWith("#") && !line.startsWith("@")) {
          end = pos;
          break;
        }
        if (nextNl === -1 || nextNl >= limit) break;
        pos = nextNl + 1;
      }
    }
    while (end > h.start && /\s/.test(source[end - 1])) end--;
    return { name: h.name, start: h.start, end };
  });
}
function listParts(source) {
  return partSpans(source).map((s) => s.name);
}
function resolvePartContext(source, partName) {
  const spans = partSpans(source);
  if (spans.length === 0 || !partName) return null;
  const lookup = (target) => {
    const defSpan = spans.find((s) => s.name === target);
    if (defSpan) {
      const defSource = source.slice(defSpan.start, defSpan.end);
      const defLineStart = offsetToLine(source, defSpan.start);
      const defLineEnd = offsetToLine(source, Math.max(defSpan.start, defSpan.end - 1));
      return {
        partName,
        resolvedName: target,
        defName: defSpan.name,
        matchedBy: "def",
        defSource,
        snippet: defSource,
        defLineStart,
        defLineEnd,
        lineStart: defLineStart,
        lineEnd: defLineEnd
      };
    }
    for (const span of spans) {
      const verbMatches = scanVerbPartCalls(source, span.start, span.end);
      const hit = verbMatches.find((v) => v.name === target);
      if (hit) {
        const defSource = source.slice(span.start, span.end);
        const defLineStart = offsetToLine(source, span.start);
        const defLineEnd = offsetToLine(source, Math.max(span.start, span.end - 1));
        return {
          partName,
          resolvedName: target,
          defName: span.name,
          matchedBy: "verb",
          defSource,
          snippet: hit.snippet,
          defLineStart,
          defLineEnd,
          lineStart: hit.lineStart,
          lineEnd: hit.lineEnd,
          verb: hit.verb
        };
      }
    }
    return null;
  };
  const direct = lookup(partName);
  if (direct) return direct;
  if (BLENDER_DUP_RE.test(partName)) {
    return lookup(partName.replace(BLENDER_DUP_RE, ""));
  }
  return null;
}
function buildPartLocationHints(source, glbPartNames) {
  const hints = {};
  const spans = partSpans(source);
  if (spans.length === 0) return hints;
  const lineStarts = buildLineStarts(source);
  const defIndex = /* @__PURE__ */ new Map();
  const verbIndex = /* @__PURE__ */ new Map();
  for (const span of spans) {
    const defLineStart = offsetToLineFast(lineStarts, span.start);
    const defLineEnd = offsetToLineFast(lineStarts, Math.max(span.start, span.end - 1));
    if (!defIndex.has(span.name)) {
      defIndex.set(span.name, {
        defName: span.name,
        matchedBy: "def",
        lineStart: defLineStart,
        lineEnd: defLineEnd
      });
    }
    for (const hit of scanVerbPartCalls(source, span.start, span.end, lineStarts)) {
      if (!verbIndex.has(hit.name)) {
        verbIndex.set(hit.name, {
          defName: span.name,
          matchedBy: "verb",
          lineStart: hit.lineStart,
          lineEnd: hit.lineEnd,
          verb: hit.verb
        });
      }
    }
  }
  if (glbPartNames && glbPartNames.length > 0) {
    for (const name of glbPartNames) {
      if (!name) continue;
      let hit = defIndex.get(name) ?? verbIndex.get(name);
      if (!hit && BLENDER_DUP_RE.test(name)) {
        const base = name.replace(BLENDER_DUP_RE, "");
        hit = defIndex.get(base) ?? verbIndex.get(base);
      }
      if (hit) hints[name] = hit;
    }
    return hints;
  }
  for (const [k, v] of defIndex) hints[k] = v;
  for (const [k, v] of verbIndex) {
    if (!(k in hints)) hints[k] = v;
  }
  return hints;
}
function extractPartSource(source, part) {
  return resolvePartContext(source, part)?.defSource ?? null;
}
function patchPartSource(source, part, newBlock, opts) {
  const block = `${newBlock.replace(/\s+$/, "")}
`;
  const spans = partSpans(source);
  let idx = spans.findIndex((s) => s.name === part);
  if (idx === -1) {
    const ctx = resolvePartContext(source, part);
    if (ctx) {
      const defIdx = spans.findIndex((s) => s.name === ctx.defName);
      const incomingDefs = listParts(block);
      if (defIdx !== -1 && (incomingDefs.length === 0 || incomingDefs.includes(ctx.defName))) {
        idx = defIdx;
      }
    }
  }
  if (idx === -1) {
    if (!opts?.create) {
      throw new Error(
        `patchPartSource: part "${part}" is not defined (defined: ${spans.map((s) => s.name).join(", ") || "(none)"})`
      );
    }
    if (spans.length === 0) return `${source.replace(/\s+$/, "")}

${block}`;
    const last = spans[spans.length - 1];
    const tail = source.slice(last.end);
    return `${source.slice(0, last.end)}

${block.replace(/\n$/, "")}${tail.length > 0 ? tail : "\n"}`;
  }
  const targetName = spans[idx].name;
  const matching = spans.filter((s) => s.name === targetName);
  const replacement = block.replace(/\n$/, "");
  let out = source;
  for (let i = matching.length - 1; i >= 1; i--) {
    const dup = matching[i];
    let cutStart = dup.start;
    while (cutStart > 0 && out[cutStart - 1] === "\n") cutStart--;
    const tail = out.slice(dup.end);
    out = `${out.slice(0, cutStart)}${tail.length > 0 ? tail : "\n"}`;
  }
  const primary = matching[0];
  return `${out.slice(0, primary.start)}${replacement}${out.slice(primary.end)}`;
}
function buildContextEditPrompt(opts) {
  const { context, prompt, editInstruction } = opts;
  const header = context.matchedBy === "verb" && context.partName !== context.defName ? `Edit part "${context.partName}" (verb ${context.verb ?? "part"} at lines ${context.lineStart}-${context.lineEnd} inside \`def ${context.defName}\`).` : `Edit part "${context.partName}" (\`def ${context.defName}\`, lines ${context.defLineStart}-${context.defLineEnd}).`;
  const lines = [header];
  if (prompt && prompt.trim().length > 0) lines.push(prompt.trim());
  if (editInstruction && editInstruction.trim().length > 0) {
    lines.push(`Instruction: ${editInstruction.trim()}`);
  }
  lines.push(
    "",
    `Current \`def ${context.defName}\` source (return updated \`def ${context.defName}\` or full Sand3D program):`,
    "```python",
    context.defSource,
    "```"
  );
  return lines.join("\n");
}
function spliceContextDraft(currentSource, defName, draftedProgram) {
  const draftedDefs = listParts(draftedProgram);
  if (draftedDefs.length === 0) {
    throw new Error(
      `spliceContextDraft: draft for "${defName}" contains no top-level def blocks \u2014 refusing to overwrite current program`
    );
  }
  if (draftedDefs.length === 1 && draftedDefs[0] === defName) {
    const updatedBlock = extractPartSource(draftedProgram, defName);
    if (updatedBlock !== null) {
      return patchPartSource(currentSource, defName, updatedBlock);
    }
  }
  return draftedProgram;
}
function lintRussianDollStructure(source, parts) {
  const warnings = [];
  const spans = partSpans(source);
  const counts = /* @__PURE__ */ new Map();
  for (const s of spans) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  const dupDefs = Array.from(counts.entries()).filter(([, n]) => n > 1).map(([name, n]) => `${name} (x${n})`);
  if (dupDefs.length > 0) {
    warnings.push(`duplicate top-level def(s): ${dupDefs.join(", ")} \u2014 remove shadowed copies`);
  }
  if (parts && parts.length > 40 && spans.length <= 1) {
    warnings.push(
      `flat monolith: ${parts.length} parts in ${spans.length} def \u2014 split into Russian-Doll sub-assembly defs returning s3d.group(...)`
    );
  }
  if (parts && parts.length > 0) {
    const suffixed = parts.filter((p) => /\.\d{3}$/.test(p.name));
    if (suffixed.length >= 6) {
      warnings.push(
        `${suffixed.length} auto-suffixed duplicate node names (.001/.002/\u2026) \u2014 give distinct part names for clean @part targeting`
      );
    }
  }
  const jointedDefs = /* @__PURE__ */ new Set();
  for (const sp of spans) {
    const body = source.slice(sp.start, sp.end);
    if (/\bs3d\.joint\s*\(/.test(body)) {
      jointedDefs.add(sp.name);
    }
  }
  const atMatches = source.matchAll(/\bs3d\.at\s*\(/g);
  let atJointWarned = false;
  for (const m of atMatches) {
    if (atJointWarned) break;
    const openIdx = (m.index ?? 0) + m[0].length - 1;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openIdx; i < source.length; i++) {
      const ch = source[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    const callBody = closeIdx > openIdx ? source.slice(openIdx, closeIdx + 1) : source.slice(openIdx, openIdx + 400);
    let wrapsJoint = /\bs3d\.joint\s*\(/.test(callBody);
    if (!wrapsJoint && jointedDefs.size > 0) {
      for (const jd of jointedDefs) {
        if (new RegExp(`\\b${jd}\\s*\\(`).test(callBody)) {
          wrapsJoint = true;
          break;
        }
      }
    }
    if (wrapsJoint) {
      atJointWarned = true;
      warnings.push(
        `s3d.at(...) wraps a group/def containing s3d.joint(...) \u2014 Sand3D ignores or misplaces s3d.at() on jointed groups; bake the offset into s3d.joint(pos=...) or place child geometry directly`
      );
    }
  }
  return warnings;
}

// src/core/reference.ts
function toSand3d(v) {
  return [v[0], v[2] === 0 ? 0 : -v[2], v[1]];
}
function faceAxisLabel(normal) {
  const [x, y, z] = normal;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (ax >= ay && ax >= az) return x >= 0 ? "+X" : "-X";
  if (ay >= az) return y >= 0 ? "+Y" : "-Y";
  return z >= 0 ? "+Z" : "-Z";
}
var AXIS_INDEX = {
  "+X": 0,
  "-X": 0,
  "+Y": 1,
  "-Y": 1,
  "+Z": 2,
  "-Z": 2
};
function formatPartReference(click) {
  if (!click.partName) return null;
  const p = toSand3d(click.pointGltf);
  const n = toSand3d(click.normalGltf);
  const label = faceAxisLabel(n);
  const coord = Math.round(p[AXIS_INDEX[label]]);
  return `@part:${click.partName} @face:${label}(${label[1].toLowerCase()}=${coord}mm)`;
}
function collectCoplanarFaceTriangles(positions, indices, seedTri, opts) {
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9);
  if (triCount <= 0 || seedTri < 0 || seedTri >= triCount) return [];
  const maxAngleDeg = opts?.maxAngleDeg ?? 50;
  const maxTriangles = opts?.maxTriangles ?? 2e3;
  const cosLimit = Math.cos(maxAngleDeg * Math.PI / 180);
  const vIdx = (tri, corner) => indices ? Number(indices[tri * 3 + corner]) : tri * 3 + corner;
  const normals = new Float32Array(triCount * 3);
  const vertToTris = /* @__PURE__ */ new Map();
  const q = (v) => Math.round(v * 1e4);
  for (let t = 0; t < triCount; t++) {
    const i0 = vIdx(t, 0) * 3;
    const i1 = vIdx(t, 1) * 3;
    const i2 = vIdx(t, 2) * 3;
    const ax = Number(positions[i0]), ay = Number(positions[i0 + 1]), az = Number(positions[i0 + 2]);
    const bx = Number(positions[i1]), by = Number(positions[i1 + 1]), bz = Number(positions[i1 + 2]);
    const cx = Number(positions[i2]), cy = Number(positions[i2 + 1]), cz = Number(positions[i2 + 2]);
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz3 = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz3);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz3 /= len;
    }
    normals[t * 3] = nx;
    normals[t * 3 + 1] = ny;
    normals[t * 3 + 2] = nz3;
    for (const [vx, vy, vz] of [
      [ax, ay, az],
      [bx, by, bz],
      [cx, cy, cz]
    ]) {
      const key = `${q(vx)},${q(vy)},${q(vz)}`;
      let list = vertToTris.get(key);
      if (!list) {
        list = [];
        vertToTris.set(key, list);
      }
      list.push(t);
    }
  }
  const visited = new Uint8Array(triCount);
  const queue = [seedTri];
  visited[seedTri] = 1;
  const out = [];
  for (let head = 0; head < queue.length && out.length < maxTriangles; head++) {
    const curr = queue[head];
    out.push(curr);
    const cnx = normals[curr * 3];
    const cny = normals[curr * 3 + 1];
    const cnz = normals[curr * 3 + 2];
    for (let corner = 0; corner < 3; corner++) {
      const vi = vIdx(curr, corner) * 3;
      const key = `${q(Number(positions[vi]))},${q(Number(positions[vi + 1]))},${q(Number(positions[vi + 2]))}`;
      const neighbors = vertToTris.get(key);
      if (!neighbors) continue;
      for (const nb of neighbors) {
        if (visited[nb]) continue;
        const dot = cnx * normals[nb * 3] + cny * normals[nb * 3 + 1] + cnz * normals[nb * 3 + 2];
        if (dot >= cosLimit) {
          visited[nb] = 1;
          queue.push(nb);
        }
      }
    }
  }
  return out;
}
function fmtMm(v) {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}
function bboxReadout(totalBboxMm) {
  if (!totalBboxMm) return null;
  const { min, max } = totalBboxMm;
  const w = max[0] - min[0];
  const d = max[1] - min[1];
  const h = max[2] - min[2];
  return `${fmtMm(w)} \xD7 ${fmtMm(d)} \xD7 ${fmtMm(h)} mm`;
}

// src/core/stage.ts
var MM_PER_M = 1e3;
function stageFrameMetrics(size, fovDeg) {
  const maxDim = Math.max(size[0], size[1], size[2], 10);
  const distance = maxDim / (2 * Math.tan(fovDeg * Math.PI / 360)) * 1.7;
  return {
    maxDim,
    distance,
    minDistance: Math.max(maxDim * 0.03, 10),
    maxDistance: distance * 12,
    near: Math.max(distance / 100, 0.1),
    far: distance * 20
  };
}
function stageGridMetrics(size) {
  const maxDim = Math.max(size[0], size[2], 10);
  const target = maxDim * 1.6;
  let cell = 10;
  while (Math.ceil(target / (cell * 5)) * 5 > 100) {
    cell *= 10;
  }
  const block = cell * 5;
  const extent = Math.max(Math.ceil(target / block) * block, cell * 10);
  const divisions = Math.round(extent / cell);
  return { size: extent, divisions, cell };
}
function normalizeGltfDirectionalIntensity(rawLux) {
  if (!Number.isFinite(rawLux) || rawLux <= 0) return 0;
  if (rawLux <= 6) return Math.min(rawLux, 4.5);
  return Math.min(5, 3 + Math.log10(rawLux / 6 + 1) * 0.6);
}
function normalizeGltfPointIntensityForMmStage(rawCandela) {
  if (!Number.isFinite(rawCandela) || rawCandela <= 0) return 0;
  return rawCandela * MM_PER_M * MM_PER_M;
}
function stageShadowFrustum(size) {
  const diag = Math.max(Math.hypot(size[0], size[1], size[2]), 10);
  return {
    halfExtent: Math.max(diag * 0.65, 25),
    near: Math.max(diag * 0.05, 1),
    far: Math.max(diag * 4.5, 200),
    bias: -3e-4,
    normalBias: Math.max(diag * 15e-4, 0.2)
  };
}

// src/core/build-cache.ts
import { createHash } from "node:crypto";
function programKey(source) {
  return createHash("sha256").update(source, "utf8").digest("hex");
}
var BuildCache = class {
  map = /* @__PURE__ */ new Map();
  cap;
  constructor(cap = 50) {
    this.cap = cap;
  }
  get(key) {
    const hit = this.map.get(key);
    if (hit !== void 0) {
      this.map.delete(key);
      this.map.set(key, hit);
    }
    return hit;
  }
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.cap) {
      const oldest = this.map.keys().next().value;
      if (oldest === void 0) break;
      this.map.delete(oldest);
    }
  }
  get size() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
};

// src/core/api-ref.ts
var SPRUE_API_TOPICS = [
  "all",
  "primitives",
  "placement",
  "materials",
  "lights",
  "joints",
  "terrain",
  "water",
  "gotchas"
];
var SECTIONS = {
  primitives: `## Primitives & Solids (z-up mm, all built resting on Z=0, diameters NOT radii)
- box(name, w, d, h) \u2014 centred in X/Y, Z in [0, h]
- cylinder(name, d, h) \u2014 diameter d (NOT radius!), Z in [0, h]
- cone(name, d, h, d2=0) \u2014 bottom diameter d, top diameter d2, Z in [0, h]
- sphere(name, d) \u2014 diameter d, resting on Z=0 (centre at Z=d/2)
- dome(name, d, h) \u2014 spherical cap, base diameter d, height h on Z=0
- torus(name, d, d_wire) \u2014 ring about Z on Z=0; centreline diameter d, wire diameter d_wire
- tube(name, d, d_in, h) \u2014 hollow cylinder, outer diameter d, inner diameter d_in, height h
- wedge(name, w, d, h, top=0) \u2014 tapered box narrowed on top
- extrude(name, profile, h=None, taper=0, twist=0, both=False, h2=None, on=None, until=None)
- revolve(name, profile, angle=360) \u2014 profile in (r, z) turned about Z (list of (r, z) pts ok)
- loft(name, *sections, follow=False, loop=False, tip='round', rings=0)
- station(z, w, d, x=0, y=0, n=2, taper=0) \u2014 loft section (superellipse at height z)
- sweep(name, profile, path, scale=1, twist=0, frenet=False, *, tip='round', rings=0)
- wire(name, path, d, closed=None, fillet=0, *, tip='round', rings=0)
- body(name, plan, top, bottom, n=2) | hull(name, points) | field(name, size, density, *, cell, level=0)
- Profiles: rect(w, d, r=0, chamfer=0), circle(d), ellipse(w, d), polygon(n, d), superellipse(w, d, n=2, taper=0), slot(l, d), poly(pts, fillet=0, chamfer=0), spline(pts, closed=False), arc(center=(0,0), r=1, start=0, end=360)
- Booleans & Edits: cut(ob, *tools), join(ob, *others), intersect(ob, tool), blend(ob, *others, r, step=None), merge(*obs), shell(ob, t, open=None), fillet(ob, r, edges='all'), chamfer(ob, d, edges='all'), hole(ob, d, on=(0,0), depth=None), pocket(ob, profile, depth=None, on=None), split(ob, frame, keep='above'), bend/twist/taper/smooth/soften/copy(ob, name=None)
- Hierarchy: group(name, *children), assembly(name, *children, **anchors), attach(handle, name, *children)`,
  placement: `## Placement, Frames & Distribution (degrees, mm)
- at(ob, x=None, y=None, z=None, rx=None, ry=None, rz=None, on=None, anchor=None, *, scale=None)
  - Sets only given axes (keeps others). anchor: "-Z", "+Y-Z", "bottom", "top-front", etc.
  - Passing a list of frames to on= consumes ob and returns a list of placed copies.
- transform(ob, x=0, y=0, z=0, rx=0, ry=0, rz=0, mirror=None) \u2014 additive parent-like move/mirror ("x", "yz")
- local(ob, x=0, y=0, z=0, rx=0, ry=0, rz=0) \u2014 frame in ob's own local space (great for joint pivots)
- ob.face(which) \u2014 frame of named face ("top", "bottom", "side", "cut") or direction ("+Z", "-X", "+Y")
- ob.edge(which) \u2014 path along named edges ("top", "cut", etc.) for wire/sweep/along
- bbox(ob, which) \u2014 frame on bounding box ("+Z", "+X-Y", "+X-Y+Z")
- scale(ob, s) \u2014 uniform scale about origin (s > 0)
- lay(ob, over, reach=None, *, step=None) \u2014 drape/seat part onto surface over
- snap(targets, points, direction=None) \u2014 project points onto surface frames
- Distributors (return Frames): ring(n, r, start=0, angle=360, on=None), grid(nx, ny=1, px=0, py=0, stagger=False, on=None), along(path, pitch=None, count=None, spin=0, span=(0,1)), scatter(n, size, seed=0, surface=False, on=None), phyllotaxis(n, d, h=0, angle=137.508, on=None), branches(length, d, levels=3, children=3, ...)`,
  materials: `## Materials & Vertex Colors
- material(ob, kind, color=None, roughness=None, metallic=None, opacity=None, emission=None, absorb=None, absorb_distance=None, thickness='auto', ior=None, transmission=None, scatter=None, scatter_distance=None, scatter_anisotropy=None)
- Presets (kind):
  oak, walnut, pine, birch, steel, brushed_steel, chrome, aluminium, brass, copper,
  painted_metal, plastic, glossy_plastic, rubber, glass, ceramic, fabric, velvet,
  leather, marble, concrete, bark, leaf, moss, grass, rock, soil, sand, water,
  snow, foam, smoke, fog, light
- Use opacity= (0..1, NOT alpha=!) and transmission= (0..1, with ior= e.g. 1.333 for water, 1.5 for glass).
- color: sRGB "#rrggbb", (r, g, b) in [0, 1], OR a pure deterministic callable:
  - Signature: color(x, y, z) or color(x, y, z, n) or color(x, y, z, n, u) \u2014 NO *args/**kwargs/kw-only.
  - Array call receives float64 x, y, z, u of shape (k,) and n of shape (3, k); MUST return NumPy float array of shape (k, 3) in [0, 1] (clipped with np.clip).
  - Scalar fallback returns "#rrggbb" or (r, g, b) in [0, 1]. Both forms must agree!`,
  lights: `## Lights (KHR_lights_punctual in GLB)
- light(name, kind='point', lm=None, lux=None, color='#ffffff', angle=None, blend=None, shadow=True, size=None)
- Shines along its own -Z; orient with at(..., rx=..., ry=..., rz=...). Hang inside group/assembly like a part.
- kind='point' \u2014 uses lm= (lumens, default 800; 250 small lamp). Do NOT pass lux=.
- kind='spot'  \u2014 uses lm= (default 800), angle= (cone degrees 1..179, default 45), blend= (0..1, default 0.15).
- kind='sun'   \u2014 uses lux= (studio scenes: 1.5..4.0; outdoor bright: 4..8; sand3d default 100_000 is raw physical noon lux \u2014 NEVER use 100_000 in studio scenes or it clips to white! NEVER pass lm=), angle= (0.53 default, 0 sharp). Only rotation matters.
- kind='ambient' \u2014 uses lux= (default 10_000); exported in USD, omitted in GLB.
- shadow=False makes a fill light.`,
  joints: `## Joints & Posing (Articulated Assemblies)
- joint(name, child, on, kind='revolute', axis='normal', range=None, follows=None, ratio=1)
  - Place child FIRST with at(), then attach joint using a frame read on the parent (parent.face(...), s3d.local(parent, ...), s3d.bbox(parent, ...)).
  - kind: 'revolute' (range=(min_deg, max_deg) containing 0), 'continuous' (no range), 'prismatic' (range in mm containing 0), 'free'.
  - axis: 'normal' (frame's +Z) or direction string ('+X', '-Z', etc.) in parent space.
  - follows: child or joint name, scaled by ratio (no range).
- pose(ob, value, joint=None) \u2014 move joint to value (deg or mm, within range; 0 is rest). Returns ob.`,
  terrain: `## Terrain Meta-Pattern (Ridged Heightfield + Slope/Elevation Color)
- displace(ob, amount, size, noise='perlin', octaves=1, seed=0, direction='normal', fade=None, *, faces=None, coords='local', step=None)
- Named noises: 'perlin', 'cells', 'ridged', 'turbulence'.
- Callable noise: receives float64 arrays (x, y, z) in local mm; MUST return same-shaped finite ndarray in [-1, 1]! (Keep octaves=1, seed=0; compose noise inside callback with s3d.noise(x, y, z, seed=..., kind=...)).
- Use faces='top' and direction='+Z' on a base box so sides/bottom stay clean; pass explicit step= on large terrains (> 500k faces raises).
- Starter snippet (200 m \xD7 200 m ridged hill):
\`\`\`python
def terrain():
    base = s3d.box("terrain", 200_000, 200_000, 4_000)
    def height(x, y, z):
        n1 = 1.0 - np.abs(s3d.noise(x / 60_000, y / 60_000, 0, seed=1))
        n2 = s3d.noise(x / 18_000, y / 18_000, 0, seed=2)
        return np.clip((n1 * 0.75 + n2 * 0.25) * 2.0 - 1.0, -1.0, 1.0)
    s3d.displace(base, amount=14_000, size=12_000, noise=height, direction="+Z", faces="top", step=4_000)
    def tint(x, y, z, n):
        z_norm = np.clip((z - 4_000) / 14_000, 0.0, 1.0)
        slope = 1.0 - np.clip(n[2], 0.0, 1.0)
        r = np.clip(0.24 + 0.35 * slope + 0.35 * np.maximum(0.0, z_norm - 0.7), 0.0, 1.0)
        g = np.clip(0.38 - 0.10 * slope + 0.45 * np.maximum(0.0, z_norm - 0.7), 0.0, 1.0)
        b = np.clip(0.20 + 0.18 * slope + 0.55 * np.maximum(0.0, z_norm - 0.7), 0.0, 1.0)
        return np.stack([r, g, b], axis=-1) if np.ndim(x) else (float(r), float(g), float(b))
    s3d.material(base, "rock", color=tint, roughness=0.88)
    return s3d.group("terrain_group", base)
\`\`\``,
  water: `## Water Meta-Pattern (s3d.waves + Transmission/Absorption)
- waves(wavelength, direction=None, centers=None, sharpness=0, spread=0, decay=None, phase=0, seed=0)
  - Returns a bounded height-field callable \`w(x, y, z)\` (3 positional args!) in local mm (values in [-1, 1]); direction/phase/spread in degrees, sharpness in [0, 1].
- Starter snippet (water sheet with directional swell):
\`\`\`python
def water():
    sheet = s3d.box("water_surface", 120_000, 120_000, 1_500)
    w1 = s3d.waves(wavelength=9_000, direction=25, sharpness=0.35, spread=18, seed=3)
    w2 = s3d.waves(wavelength=3_200, direction=-40, sharpness=0.2, spread=25, seed=7)
    def swell(x, y, z):
        return np.clip(0.7 * w1(x, y, z) + 0.3 * w2(x, y, z), -1.0, 1.0)
    s3d.displace(sheet, amount=350, size=3_000, noise=swell, direction="+Z", faces="top", step=2_500)
    s3d.material(sheet, "water", color="#1b5e7a", roughness=0.08, opacity=0.85, transmission=0.75, ior=1.333, absorb="#0f3d52", absorb_distance=3_000)
    return s3d.group("water_group", sheet)
\`\`\``,
  gotchas: `## High-Frequency Gotchas (Read Before Patching!)
1. Entry function: runner calls top-level \`def scene()\` (or \`def main()\`, else first zero-arg def). Put \`def scene():\` at the top and return a root \`s3d.group(...)\`.
2. Diameters, NOT radii: \`cylinder(name, d, h)\`, \`cone(name, d, h, d2=0)\`, \`sphere(name, d)\`, \`torus(name, d, d_wire)\`, \`circle(d)\` all take DIAMETER.
3. Face names: box/cylinder/cone/extrude have \`"top"\`, \`"bottom"\`, \`"side"\` (or direction \`"+Z"\`, \`"-Z"\`, \`"+X"\`, \`"-X"\`, \`"+Y"\`, \`"-Y"\`); sweep/loft caps use direction \`"+Z"\`/\`"-Z"\` or \`"start"\`/\`"end"\`/\`"side"\`. Read \`ob.face(...)\` BEFORE \`displace()\`.
4. \`cut(ob, *tools)\` CONSUMES its tool solids! If reusing a cutter, pass \`s3d.copy(tool)\` or \`s3d.at(tool, on=[frames])\`.
5. \`material(..., opacity=0.5)\` \u2014 NEVER \`alpha=\`!
6. \`light(..., kind='sun', lux=100_000)\` \u2014 sun/ambient take \`lux=\`, point/spot take \`lm=\`!
7. \`displace\` callable MUST return finite ndarray strictly in \`[-1, 1]\` and keep \`octaves=1, seed=0\`.
8. Vertex \`color=\` callable MUST return shape \`(k, 3)\` in \`[0, 1]\` for array inputs and \`(r, g, b)\` or \`"#rrggbb"\` for scalar probe.
9. Allowed imports ONLY: \`sand3d\`, \`numpy\`, \`math\`, \`random\`. No \`eval\`, \`exec\`, \`open\`, or dunder attrs other than \`__version__\`.`
};
function getSprueApiRef(topic) {
  const key = (topic ?? "all").trim().toLowerCase();
  const valid = SPRUE_API_TOPICS.includes(key) ? key : "all";
  const reference = valid === "all" ? Object.values(SECTIONS).join("\n\n") : SECTIONS[valid];
  return {
    ok: true,
    sand3dVersion: "1.7.0",
    topic: valid,
    availableTopics: SPRUE_API_TOPICS,
    reference
  };
}

// src/core/compress.ts
var COMPRESS_THRESHOLDS = {
  mild: 700,
  moderate: 1200,
  urgent: 1800
};
function evaluateCompressionAdvisory(meshCount, opts) {
  const muted = Boolean(opts?.muted);
  const n = Math.max(0, Math.trunc(meshCount));
  let tier = "none";
  let cadenceBuilds = null;
  if (n >= COMPRESS_THRESHOLDS.urgent) {
    tier = "urgent";
    cadenceBuilds = 1;
  } else if (n >= COMPRESS_THRESHOLDS.moderate) {
    tier = "moderate";
    cadenceBuilds = 2;
  } else if (n >= COMPRESS_THRESHOLDS.mild) {
    tier = "mild";
    cadenceBuilds = 4;
  }
  if (tier === "none") {
    return { tier, meshCount: n, muted, shouldRemind: false, cadenceBuilds: null, message: null };
  }
  const counter = Math.max(1, Math.trunc(opts?.buildCounter ?? 1));
  const cadence = cadenceBuilds ?? 1;
  const shouldRemind = !muted && (cadence === 1 || counter % cadence === 0);
  const message = muted ? null : tier === "urgent" ? `Heavy draw-call load (${n} meshes \u2014 viewport & preview will lag). Offer to run sprue_compress(action="apply") for the user, or sprue_compress(action="mute") if the user prefers to finish sculpting slowly first.` : tier === "moderate" ? `Scene has ${n} meshes \u2014 draw calls may slow the viewport. Ask the user if they want to run sprue_compress(action="apply") now (or mute advisories while finishing).` : `Scene reached ${n} meshes \u2014 if playback slows, offer sprue_compress(action="analyze"|"apply") to the user.`;
  return { tier, meshCount: n, muted, shouldRemind, cadenceBuilds, message };
}
var GLB_MAGIC = 1179937895;
var CHUNK_JSON = 1313821514;
var CHUNK_BIN = 5130562;
var COMP_BYTE = 5120;
var COMP_UBYTE = 5121;
var COMP_SHORT = 5122;
var COMP_USHORT = 5123;
var COMP_UINT = 5125;
var COMP_FLOAT = 5126;
var TYPE_NUM_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16
};
function componentByteSize(ct) {
  switch (ct) {
    case COMP_BYTE:
    case COMP_UBYTE:
      return 1;
    case COMP_SHORT:
    case COMP_USHORT:
      return 2;
    case COMP_UINT:
    case COMP_FLOAT:
      return 4;
    default:
      return 4;
  }
}
function nz2(v) {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}
function identity4() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
function mul4(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    o[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    o[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    o[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    o[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return o;
}
function trs4(t, r, s) {
  const tx = t?.[0] ?? 0, ty = t?.[1] ?? 0, tz = t?.[2] ?? 0;
  const x = r?.[0] ?? 0, y = r?.[1] ?? 0, z = r?.[2] ?? 0, w = r?.[3] ?? 1;
  const sx = s?.[0] ?? 1, sy = s?.[1] ?? 1, sz = s?.[2] ?? 1;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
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
function nodeLocalMat(n) {
  if (Array.isArray(n?.matrix) && n.matrix.length === 16) return n.matrix;
  return trs4(n?.translation, n?.rotation, n?.scale);
}
function det3(m) {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];
  return a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20);
}
function normalMat3(m) {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;
  const d = a00 * c00 + a01 * c01 + a02 * c02;
  if (Math.abs(d) < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const inv = 1 / d;
  return [
    c00 * inv,
    c10 * inv,
    c20 * inv,
    c01 * inv,
    c11 * inv,
    c21 * inv,
    c02 * inv,
    c12 * inv,
    c22 * inv
  ];
}
function parseGlbChunks(bytes) {
  if (bytes.byteLength < 20) throw new Error("GLB too short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error("not a valid GLB file");
  let offset = 12;
  let json = null;
  let bin = new Uint8Array(0);
  while (offset + 8 <= bytes.byteLength) {
    const len = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    offset += 8;
    const slice = bytes.subarray(offset, offset + len);
    if (type === CHUNK_JSON) {
      json = JSON.parse(new TextDecoder().decode(slice));
    } else if (type === CHUNK_BIN) {
      bin = slice;
    }
    offset += len;
  }
  if (!json || typeof json !== "object") throw new Error("GLB missing JSON chunk");
  return { json, bin };
}
function packGlb(json, bin) {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - jsonRaw.byteLength % 4) % 4;
  const jsonLen = jsonRaw.byteLength + jsonPad;
  const binPad = (4 - bin.byteLength % 4) % 4;
  const binLen = bin.byteLength + binPad;
  const totalLen = 12 + 8 + jsonLen + (binLen > 0 ? 8 + binLen : 0);
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  let off = 12;
  view.setUint32(off, jsonLen, true);
  view.setUint32(off + 4, CHUNK_JSON, true);
  off += 8;
  out.set(jsonRaw, off);
  for (let i = 0; i < jsonPad; i++) out[off + jsonRaw.byteLength + i] = 32;
  off += jsonLen;
  if (binLen > 0) {
    view.setUint32(off, binLen, true);
    view.setUint32(off + 4, CHUNK_BIN, true);
    off += 8;
    out.set(bin, off);
  }
  return out;
}
function readAccessorFloats(json, bin, accIdx) {
  const acc = json.accessors?.[accIdx];
  if (!acc || acc.sparse) return null;
  const bv = json.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const numComp = TYPE_NUM_COMPONENTS[acc.type] ?? 0;
  if (numComp === 0) return null;
  const compSize = componentByteSize(acc.componentType);
  const stride = bv.byteStride ?? numComp * compSize;
  const baseOff = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const count = acc.count ?? 0;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float32Array(count * numComp);
  const norm = Boolean(acc.normalized);
  for (let i = 0; i < count; i++) {
    const elemBase = baseOff + i * stride;
    for (let c = 0; c < numComp; c++) {
      const p = elemBase + c * compSize;
      let v = 0;
      switch (acc.componentType) {
        case COMP_FLOAT:
          v = dv.getFloat32(p, true);
          break;
        case COMP_UBYTE:
          v = dv.getUint8(p) / (norm ? 255 : 1);
          break;
        case COMP_BYTE:
          v = Math.max(-1, dv.getInt8(p) / (norm ? 127 : 1));
          break;
        case COMP_USHORT:
          v = dv.getUint16(p, true) / (norm ? 65535 : 1);
          break;
        case COMP_SHORT:
          v = Math.max(-1, dv.getInt16(p, true) / (norm ? 32767 : 1));
          break;
        case COMP_UINT:
          v = dv.getUint32(p, true);
          break;
      }
      out[i * numComp + c] = v;
    }
  }
  return { values: out, numComp, count };
}
function readIndices(json, bin, accIdx) {
  const acc = json.accessors?.[accIdx];
  if (!acc || acc.sparse || acc.type !== "SCALAR") return null;
  const bv = json.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const compSize = componentByteSize(acc.componentType);
  const stride = bv.byteStride ?? compSize;
  const baseOff = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const count = acc.count ?? 0;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const p = baseOff + i * stride;
    switch (acc.componentType) {
      case COMP_UBYTE:
        out[i] = dv.getUint8(p);
        break;
      case COMP_USHORT:
        out[i] = dv.getUint16(p, true);
        break;
      case COMP_UINT:
        out[i] = dv.getUint32(p, true);
        break;
      default:
        return null;
    }
  }
  return out;
}
var GENERIC_ROOT_NAMES = /* @__PURE__ */ new Set(["scene", "root", "world", "stage", "wunderkammer_scene"]);
function collectProtectedAndCandidates(json, protectedNames) {
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const sceneIdx = typeof json.scene === "number" ? json.scene : 0;
  const rootIndices = Array.isArray(json.scenes?.[sceneIdx]?.nodes) ? json.scenes[sceneIdx].nodes : nodes.map((_, i) => i);
  const protectedNameSet = /* @__PURE__ */ new Set();
  const protectedPathSet = /* @__PURE__ */ new Set();
  if (protectedNames) {
    for (const raw of protectedNames) {
      const s = raw.trim().replace(/^\/+|\/+$/g, "");
      if (!s) continue;
      if (s.includes("/")) {
        protectedPathSet.add(s);
      } else {
        protectedNameSet.add(s);
      }
    }
  }
  const protectedPaths = [...protectedPathSet];
  const parentOf = /* @__PURE__ */ new Map();
  const worldMats = /* @__PURE__ */ new Map();
  const directlyProtected = /* @__PURE__ */ new Set();
  const matchesProtectedPath = (fullPath, strippedPath) => {
    if (protectedPathSet.size === 0) return false;
    if (protectedPathSet.has(fullPath) || protectedPathSet.has(strippedPath)) return true;
    for (const p of protectedPaths) {
      if (fullPath.endsWith(`/${p}`) || strippedPath.endsWith(`/${p}`)) return true;
    }
    return false;
  };
  const walk = (idx, parentMat, parentIdx, pathSegs) => {
    const n = nodes[idx];
    if (!n) return;
    if (parentIdx !== null) parentOf.set(idx, parentIdx);
    const wm = mul4(parentMat, nodeLocalMat(n));
    worldMats.set(idx, wm);
    const nm = typeof n.name === "string" ? n.name.trim() : "";
    const nextSegs = nm ? [...pathSegs, nm] : pathSegs;
    const fullPath = nextSegs.join("/");
    const strippedPath = nextSegs.length >= 2 && GENERIC_ROOT_NAMES.has(nextSegs[0].toLowerCase()) ? nextSegs.slice(1).join("/") : fullPath;
    const hasJoint = Boolean(n.extras?.s3d_joint);
    const hasAnchor = Boolean(n.extras?.s3d_anchor);
    const hasLight = Boolean(n.extensions?.KHR_lights_punctual);
    const hasSkinOrCam = n.skin !== void 0 || n.camera !== void 0;
    const nameMatched = nm && protectedNameSet.has(nm) || matchesProtectedPath(fullPath, strippedPath);
    if (hasJoint || hasAnchor || hasLight || hasSkinOrCam || nameMatched) {
      directlyProtected.add(idx);
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walk(ch, wm, idx, nextSegs);
    }
  };
  for (const r of rootIndices) walk(r, identity4(), null, []);
  const protectedSet = /* @__PURE__ */ new Set();
  const markSubtree = (idx) => {
    if (protectedSet.has(idx)) return;
    protectedSet.add(idx);
    const n = nodes[idx];
    if (Array.isArray(n?.children)) {
      for (const ch of n.children) markSubtree(ch);
    }
  };
  for (const idx of directlyProtected) {
    markSubtree(idx);
    let cur = parentOf.get(idx);
    while (cur !== void 0) {
      protectedSet.add(cur);
      cur = parentOf.get(cur);
    }
  }
  let totalMeshNodes = 0;
  let protectedMeshNodes = 0;
  const candidates = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (typeof n?.mesh !== "number") continue;
    if (!worldMats.has(i)) continue;
    totalMeshNodes++;
    if (protectedSet.has(i)) {
      protectedMeshNodes++;
      continue;
    }
    if (Array.isArray(n.children) && n.children.length > 0) {
      protectedMeshNodes++;
      continue;
    }
    const mesh = json.meshes?.[n.mesh];
    const prims = Array.isArray(mesh?.primitives) ? mesh.primitives : [];
    if (prims.length === 0) {
      protectedMeshNodes++;
      continue;
    }
    const okPrims = prims.every(
      (p) => (p.mode === void 0 || p.mode === 4) && typeof p.attributes?.POSITION === "number" && !p.targets
    );
    if (!okPrims) {
      protectedMeshNodes++;
      continue;
    }
    candidates.push({ nodeIdx: i, worldMat: worldMats.get(i), meshIdx: n.mesh });
  }
  return { totalMeshNodes, protectedMeshNodes, candidates, protectedSet, parentOf };
}
function bucketKey(prim) {
  const mat = typeof prim.material === "number" ? prim.material : -1;
  const attrs = prim.attributes ?? {};
  const hasN = typeof attrs.NORMAL === "number" ? 1 : 0;
  const hasUV = typeof attrs.TEXCOORD_0 === "number" ? 1 : 0;
  const hasCol = typeof attrs.COLOR_0 === "number" ? 1 : 0;
  return `m${mat}_n${hasN}_uv${hasUV}_c${hasCol}`;
}
function analyzeGlbCompression(bytes, opts) {
  const { json } = parseGlbChunks(bytes);
  const { totalMeshNodes, protectedMeshNodes, candidates } = collectProtectedAndCandidates(json, opts?.protectedNames);
  const bucketCounts = /* @__PURE__ */ new Map();
  const nodeBucket = /* @__PURE__ */ new Map();
  for (const c of candidates) {
    const prims = json.meshes?.[c.meshIdx]?.primitives ?? [];
    const keys = /* @__PURE__ */ new Set();
    for (const p of prims) {
      const k = bucketKey(p);
      keys.add(k);
      bucketCounts.set(k, (bucketCounts.get(k) ?? 0) + 1);
    }
    nodeBucket.set(c.nodeIdx, keys);
  }
  const activeBuckets = /* @__PURE__ */ new Set();
  for (const [k, cnt] of bucketCounts) {
    if (cnt >= 2) activeBuckets.add(k);
  }
  let compressibleMeshNodes = 0;
  for (const c of candidates) {
    const keys = nodeBucket.get(c.nodeIdx);
    if (keys && [...keys].every((k) => activeBuckets.has(k))) {
      compressibleMeshNodes++;
    }
  }
  const mergedBuckets = activeBuckets.size;
  const estimatedMeshNodesAfter = totalMeshNodes - compressibleMeshNodes + (compressibleMeshNodes > 0 ? mergedBuckets : 0);
  const meshReduction = Math.max(0, totalMeshNodes - estimatedMeshNodesAfter);
  const reductionPct = totalMeshNodes > 0 ? Math.round(meshReduction / totalMeshNodes * 100) : 0;
  return {
    totalMeshNodes,
    protectedMeshNodes,
    compressibleMeshNodes,
    mergedBuckets,
    estimatedMeshNodesAfter,
    meshReduction,
    reductionPct
  };
}
function compressGlbStaticMeshes(bytes, opts) {
  const t0 = performance.now();
  const { json: srcJson, bin: srcBin } = parseGlbChunks(bytes);
  const json = structuredClone(srcJson);
  const { totalMeshNodes, protectedMeshNodes, candidates } = collectProtectedAndCandidates(json, opts?.protectedNames);
  const buckets = /* @__PURE__ */ new Map();
  for (const c of candidates) {
    const prims = json.meshes?.[c.meshIdx]?.primitives ?? [];
    for (const p of prims) {
      const k = bucketKey(p);
      let b = buckets.get(k);
      if (!b) {
        const attrs = p.attributes ?? {};
        b = {
          material: typeof p.material === "number" ? p.material : -1,
          hasN: typeof attrs.NORMAL === "number",
          hasUV: typeof attrs.TEXCOORD_0 === "number",
          hasCol: typeof attrs.COLOR_0 === "number",
          items: []
        };
        buckets.set(k, b);
      }
      b.items.push({ nodeIdx: c.nodeIdx, worldMat: c.worldMat, prim: p });
    }
  }
  const eligibleBuckets = /* @__PURE__ */ new Set();
  for (const [k, b] of buckets) {
    if (b.items.length >= 2) eligibleBuckets.add(k);
  }
  const mergedNodeSet = /* @__PURE__ */ new Set();
  for (const c of candidates) {
    const prims = json.meshes?.[c.meshIdx]?.primitives ?? [];
    if (prims.every((p) => eligibleBuckets.has(bucketKey(p)))) {
      mergedNodeSet.add(c.nodeIdx);
    }
  }
  if (mergedNodeSet.size === 0) {
    return {
      totalMeshNodes,
      protectedMeshNodes,
      compressibleMeshNodes: 0,
      mergedBuckets: 0,
      estimatedMeshNodesAfter: totalMeshNodes,
      meshReduction: 0,
      reductionPct: 0,
      glb: bytes,
      changed: false,
      elapsedMs: Math.round((performance.now() - t0) * 10) / 10
    };
  }
  const extraChunks = [];
  let binCursor = srcBin.byteLength;
  const padTo4 = () => {
    const rem = binCursor % 4;
    if (rem !== 0) {
      const pad = 4 - rem;
      extraChunks.push(new Uint8Array(pad));
      binCursor += pad;
    }
  };
  const appendBytes = (arr) => {
    padTo4();
    const byteOffset = binCursor;
    extraChunks.push(arr);
    binCursor += arr.byteLength;
    return { byteOffset, byteLength: arr.byteLength };
  };
  if (!Array.isArray(json.bufferViews)) json.bufferViews = [];
  if (!Array.isArray(json.accessors)) json.accessors = [];
  if (!Array.isArray(json.meshes)) json.meshes = [];
  if (!Array.isArray(json.nodes)) json.nodes = [];
  const sceneIdx = typeof json.scene === "number" ? json.scene : 0;
  if (!Array.isArray(json.scenes)) json.scenes = [{ nodes: [] }];
  if (!Array.isArray(json.scenes[sceneIdx].nodes)) json.scenes[sceneIdx].nodes = [];
  const newRootNodeIndices = [];
  let mergedBuckets = 0;
  for (const [, bucket] of buckets) {
    const activeItems = bucket.items.filter((it) => mergedNodeSet.has(it.nodeIdx));
    if (activeItems.length < 2) continue;
    const posChunks = [];
    const normChunks = [];
    const uvChunks = [];
    const colChunks = [];
    let colComp = 0;
    const idxChunks = [];
    let totalVerts = 0;
    let totalIndices = 0;
    let abortedBucket = false;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const item of activeItems) {
      const posData = readAccessorFloats(json, srcBin, item.prim.attributes.POSITION);
      if (!posData || posData.numComp !== 3) {
        abortedBucket = true;
        break;
      }
      const nVerts = posData.count;
      const m = item.worldMat;
      const posOut = new Float32Array(nVerts * 3);
      for (let v = 0; v < nVerts; v++) {
        const x = posData.values[v * 3];
        const y = posData.values[v * 3 + 1];
        const z = posData.values[v * 3 + 2];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
        const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        posOut[v * 3] = wx;
        posOut[v * 3 + 1] = wy;
        posOut[v * 3 + 2] = wz;
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wz < minZ) minZ = wz;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
        if (wz > maxZ) maxZ = wz;
      }
      posChunks.push(posOut);
      if (bucket.hasN) {
        const normData = readAccessorFloats(json, srcBin, item.prim.attributes.NORMAL);
        if (!normData || normData.numComp !== 3 || normData.count !== nVerts) {
          abortedBucket = true;
          break;
        }
        const nm = normalMat3(m);
        const normOut = new Float32Array(nVerts * 3);
        for (let v = 0; v < nVerts; v++) {
          const nx = normData.values[v * 3];
          const ny = normData.values[v * 3 + 1];
          const nz0 = normData.values[v * 3 + 2];
          const wx = nm[0] * nx + nm[3] * ny + nm[6] * nz0;
          const wy = nm[1] * nx + nm[4] * ny + nm[7] * nz0;
          const wz = nm[2] * nx + nm[5] * ny + nm[8] * nz0;
          const len = Math.hypot(wx, wy, wz) || 1;
          normOut[v * 3] = wx / len;
          normOut[v * 3 + 1] = wy / len;
          normOut[v * 3 + 2] = wz / len;
        }
        normChunks.push(normOut);
      }
      if (bucket.hasUV) {
        const uvData = readAccessorFloats(json, srcBin, item.prim.attributes.TEXCOORD_0);
        if (!uvData || uvData.numComp !== 2 || uvData.count !== nVerts) {
          abortedBucket = true;
          break;
        }
        uvChunks.push(uvData.values);
      }
      if (bucket.hasCol) {
        const colData = readAccessorFloats(json, srcBin, item.prim.attributes.COLOR_0);
        if (!colData || colData.numComp !== 3 && colData.numComp !== 4 || colData.count !== nVerts) {
          abortedBucket = true;
          break;
        }
        if (colComp === 0) colComp = colData.numComp;
        if (colData.numComp !== colComp) {
          abortedBucket = true;
          break;
        }
        colChunks.push(colData.values);
      }
      const flipped = det3(m) < 0;
      let rawIdx;
      if (typeof item.prim.indices === "number") {
        const parsedIdx = readIndices(json, srcBin, item.prim.indices);
        if (!parsedIdx) {
          abortedBucket = true;
          break;
        }
        rawIdx = parsedIdx;
      } else {
        rawIdx = new Uint32Array(nVerts);
        for (let k = 0; k < nVerts; k++) rawIdx[k] = k;
      }
      const shifted = new Uint32Array(rawIdx.length);
      if (flipped) {
        for (let k = 0; k + 2 < rawIdx.length; k += 3) {
          shifted[k] = rawIdx[k] + totalVerts;
          shifted[k + 1] = rawIdx[k + 2] + totalVerts;
          shifted[k + 2] = rawIdx[k + 1] + totalVerts;
        }
      } else {
        for (let k = 0; k < rawIdx.length; k++) shifted[k] = rawIdx[k] + totalVerts;
      }
      idxChunks.push(shifted);
      totalVerts += nVerts;
      totalIndices += shifted.length;
    }
    if (abortedBucket || totalVerts === 0 || totalIndices === 0) {
      for (const it of activeItems) mergedNodeSet.delete(it.nodeIdx);
      continue;
    }
    const concatF32 = (chunks, totalLen) => {
      const res = new Float32Array(totalLen);
      let o = 0;
      for (const ch of chunks) {
        res.set(ch, o);
        o += ch.length;
      }
      return res;
    };
    const mergedPos = concatF32(posChunks, totalVerts * 3);
    const posSlice = appendBytes(new Uint8Array(mergedPos.buffer, mergedPos.byteOffset, mergedPos.byteLength));
    const posBv = json.bufferViews.push({ buffer: 0, byteOffset: posSlice.byteOffset, byteLength: posSlice.byteLength, target: 34962 }) - 1;
    const posAcc = json.accessors.push({
      bufferView: posBv,
      componentType: COMP_FLOAT,
      count: totalVerts,
      type: "VEC3",
      min: [nz2(minX), nz2(minY), nz2(minZ)],
      max: [nz2(maxX), nz2(maxY), nz2(maxZ)]
    }) - 1;
    const attributes = { POSITION: posAcc };
    if (bucket.hasN) {
      const mergedNorm = concatF32(normChunks, totalVerts * 3);
      const normSlice = appendBytes(new Uint8Array(mergedNorm.buffer, mergedNorm.byteOffset, mergedNorm.byteLength));
      const normBv = json.bufferViews.push({ buffer: 0, byteOffset: normSlice.byteOffset, byteLength: normSlice.byteLength, target: 34962 }) - 1;
      attributes.NORMAL = json.accessors.push({
        bufferView: normBv,
        componentType: COMP_FLOAT,
        count: totalVerts,
        type: "VEC3"
      }) - 1;
    }
    if (bucket.hasUV) {
      const mergedUv = concatF32(uvChunks, totalVerts * 2);
      const uvSlice = appendBytes(new Uint8Array(mergedUv.buffer, mergedUv.byteOffset, mergedUv.byteLength));
      const uvBv = json.bufferViews.push({ buffer: 0, byteOffset: uvSlice.byteOffset, byteLength: uvSlice.byteLength, target: 34962 }) - 1;
      attributes.TEXCOORD_0 = json.accessors.push({
        bufferView: uvBv,
        componentType: COMP_FLOAT,
        count: totalVerts,
        type: "VEC2"
      }) - 1;
    }
    if (bucket.hasCol && (colComp === 3 || colComp === 4)) {
      const mergedCol = concatF32(colChunks, totalVerts * colComp);
      const colSlice = appendBytes(new Uint8Array(mergedCol.buffer, mergedCol.byteOffset, mergedCol.byteLength));
      const colBv = json.bufferViews.push({ buffer: 0, byteOffset: colSlice.byteOffset, byteLength: colSlice.byteLength, target: 34962 }) - 1;
      attributes.COLOR_0 = json.accessors.push({
        bufferView: colBv,
        componentType: COMP_FLOAT,
        count: totalVerts,
        type: colComp === 4 ? "VEC4" : "VEC3"
      }) - 1;
    }
    const mergedIdx = new Uint32Array(totalIndices);
    let io = 0;
    for (const ch of idxChunks) {
      mergedIdx.set(ch, io);
      io += ch.length;
    }
    const idxSlice = appendBytes(new Uint8Array(mergedIdx.buffer, mergedIdx.byteOffset, mergedIdx.byteLength));
    const idxBv = json.bufferViews.push({ buffer: 0, byteOffset: idxSlice.byteOffset, byteLength: idxSlice.byteLength, target: 34963 }) - 1;
    const idxAcc = json.accessors.push({
      bufferView: idxBv,
      componentType: COMP_UINT,
      count: totalIndices,
      type: "SCALAR"
    }) - 1;
    const matLabel = bucket.material >= 0 ? `mat_${bucket.material}` : "default";
    const meshName = `__static_merged_${matLabel}_${mergedBuckets}`;
    const primObj = {
      attributes,
      indices: idxAcc,
      mode: 4
    };
    if (bucket.material >= 0) primObj.material = bucket.material;
    const meshIdx = json.meshes.push({ name: meshName, primitives: [primObj] }) - 1;
    const nodeIdx = json.nodes.push({ name: meshName, mesh: meshIdx }) - 1;
    newRootNodeIndices.push(nodeIdx);
    mergedBuckets++;
  }
  if (mergedBuckets === 0) {
    return {
      totalMeshNodes,
      protectedMeshNodes,
      compressibleMeshNodes: 0,
      mergedBuckets: 0,
      estimatedMeshNodesAfter: totalMeshNodes,
      meshReduction: 0,
      reductionPct: 0,
      glb: bytes,
      changed: false,
      elapsedMs: Math.round((performance.now() - t0) * 10) / 10
    };
  }
  for (const n of json.nodes) {
    if (Array.isArray(n?.children)) {
      n.children = n.children.filter((ch) => !mergedNodeSet.has(ch));
      if (n.children.length === 0) delete n.children;
    }
  }
  json.scenes[sceneIdx].nodes = json.scenes[sceneIdx].nodes.filter((r) => !mergedNodeSet.has(r));
  json.scenes[sceneIdx].nodes.push(...newRootNodeIndices);
  const finalBin = new Uint8Array(binCursor);
  finalBin.set(srcBin, 0);
  let writeOff = srcBin.byteLength;
  for (const ch of extraChunks) {
    finalBin.set(ch, writeOff);
    writeOff += ch.byteLength;
  }
  if (!Array.isArray(json.buffers) || json.buffers.length === 0) {
    json.buffers = [{ byteLength: finalBin.byteLength }];
  } else {
    json.buffers[0].byteLength = finalBin.byteLength;
  }
  const outGlb = packGlb(json, finalBin);
  const afterCount = totalMeshNodes - mergedNodeSet.size + mergedBuckets;
  const meshReduction = Math.max(0, totalMeshNodes - afterCount);
  const reductionPct = totalMeshNodes > 0 ? Math.round(meshReduction / totalMeshNodes * 100) : 0;
  return {
    totalMeshNodes,
    protectedMeshNodes,
    compressibleMeshNodes: mergedNodeSet.size,
    mergedBuckets,
    estimatedMeshNodesAfter: afterCount,
    meshReduction,
    reductionPct,
    glb: outGlb,
    changed: true,
    elapsedMs: Math.round((performance.now() - t0) * 10) / 10
  };
}
export {
  BLENDER_CPU_SAFE_ENV,
  BuildCache,
  COMPRESS_THRESHOLDS,
  DEFAULT_DRAFT_TEMPERATURE,
  DEFAULT_SYSTEM_MESSAGE,
  DraftError,
  MM_PER_M,
  PILOT_PART_MANIFEST_CAP,
  PILOT_SYSTEM_MESSAGE,
  PilotError,
  ProgramStore,
  SPRUE_API_TOPICS,
  analyzeGlbCompression,
  bboxReadout,
  buildContextEditPrompt,
  buildDraftMessages,
  buildDustHeader,
  buildPartLocationHints,
  buildPilotMessages,
  collectCoplanarFaceTriangles,
  compileProgram,
  compressGlbStaticMeshes,
  createHttpCompilerBackend,
  createLocalPythonBackend,
  evaluateCompressionAdvisory,
  extractPartSource,
  extractVerdictJson,
  faceAxisLabel,
  fitImageDimensions,
  formatPartReference,
  formatViolations,
  generateDraft,
  getSprueApiRef,
  guardProgram,
  lintRussianDollStructure,
  listParts,
  looksLikeSand3d,
  normalizeGltfDirectionalIntensity,
  normalizeGltfPointIntensityForMmStage,
  parseGlbSummary,
  partSpans,
  patchPartSource,
  programKey,
  renderGlbViews,
  requestPilotVerdict,
  resolvePartContext,
  runPythonScript,
  runRunner,
  spliceContextDraft,
  stageFrameMetrics,
  stageGridMetrics,
  stageShadowFrustum,
  stripCodeFences,
  toSand3d
};
//# sourceMappingURL=core.mjs.map
