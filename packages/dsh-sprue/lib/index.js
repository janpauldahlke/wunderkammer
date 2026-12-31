// src/host/index.ts
import { readFile as readFile5 } from "node:fs/promises";
import { basename as basename2 } from "node:path";

// src/shared/types.ts
var PLUGIN_NAME = "dsh-sprue";
var PLUGIN_VERSION = "0.1.1";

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

// src/host/config.ts
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
var DEFAULT_VISION_PROVIDERS = ["llama-local", "akqui-litellm"];
var DEFAULT_MAX_VISUAL_PER_TURN = 4;
var KNOWN_KEYS = /* @__PURE__ */ new Set([
  "draftProvider",
  "draft_provider",
  "provider",
  "pilotProvider",
  "pilot_provider",
  "pilot",
  "compilerProvider",
  "compiler_provider",
  "compiler",
  "storeDir",
  "exportDir",
  "pythonBin",
  "runnerPath",
  "exportMeshPath",
  "sidecarTimeoutMs",
  "maxTokens",
  "temperature",
  "draftShots",
  "maxUploadBytes",
  "studioMode",
  "visionProviders",
  "visionModels",
  "maxVisualPerTurn",
  "renderDevice"
]);
var PROVIDER_KEYS = /* @__PURE__ */ new Set(["baseUrl", "model", "apiKey", "systemMessage"]);
var PILOT_KEYS = /* @__PURE__ */ new Set(["baseUrl", "model", "apiKey", "maxTokens", "maxShots"]);
var COMPILER_KEYS = /* @__PURE__ */ new Set(["baseUrl", "apiKey"]);
function pluginRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}
function str(v) {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : void 0;
}
function num(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim().length > 0) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return void 0;
}
function intInRange(v, min, max, label) {
  const n = Math.trunc(v);
  if (n < min || n > max) throw new Error(`sprue config: ${label} must be an integer in [${min}, ${max}], got ${v}`);
  return n;
}
function resolveSprueConfig(raw, env = process.env) {
  const src = raw ?? {};
  for (const key of Object.keys(src)) {
    if (!KNOWN_KEYS.has(key)) throw new Error(`sprue config: unknown key "${key}"`);
  }
  const rawProvider = src.draftProvider ?? src.draft_provider ?? src.provider ?? {};
  if (rawProvider === null || typeof rawProvider !== "object") {
    throw new Error("sprue config: draftProvider must be an object");
  }
  for (const key of Object.keys(rawProvider)) {
    if (!PROVIDER_KEYS.has(key)) throw new Error(`sprue config: unknown draftProvider key "${key}"`);
  }
  const rawPilot = src.pilotProvider ?? src.pilot_provider ?? src.pilot ?? {};
  if (rawPilot === null || typeof rawPilot !== "object") {
    throw new Error("sprue config: pilotProvider must be an object");
  }
  for (const key of Object.keys(rawPilot)) {
    if (!PILOT_KEYS.has(key)) throw new Error(`sprue config: unknown pilotProvider key "${key}"`);
  }
  let pilot = null;
  const pilotBaseUrl = str(rawPilot.baseUrl) ?? str(env.SPRUE_PILOT_BASE_URL);
  if (pilotBaseUrl !== void 0) {
    if (!/^https?:\/\//i.test(pilotBaseUrl)) {
      throw new Error(`sprue config: pilotProvider.baseUrl must be an http(s) URL, got "${pilotBaseUrl}"`);
    }
    const pilotModel = str(rawPilot.model) ?? str(env.SPRUE_PILOT_MODEL);
    const pilotApiKey = str(rawPilot.apiKey) ?? str(env.SPRUE_PILOT_API_KEY);
    pilot = {
      baseUrl: pilotBaseUrl,
      ...pilotModel !== void 0 ? { model: pilotModel } : {},
      ...pilotApiKey !== void 0 ? { apiKey: pilotApiKey } : {},
      maxTokens: intInRange(
        num(rawPilot.maxTokens) ?? num(env.SPRUE_PILOT_MAX_TOKENS) ?? 4096,
        256,
        16384,
        "pilotProvider.maxTokens"
      ),
      maxShots: intInRange(
        num(rawPilot.maxShots) ?? num(env.SPRUE_PILOT_MAX_SHOTS) ?? 3,
        1,
        20,
        "pilotProvider.maxShots"
      )
    };
  }
  const rawCompiler = src.compilerProvider ?? src.compiler_provider ?? src.compiler ?? {};
  if (rawCompiler === null || typeof rawCompiler !== "object") {
    throw new Error("sprue config: compilerProvider must be an object");
  }
  for (const key of Object.keys(rawCompiler)) {
    if (!COMPILER_KEYS.has(key)) throw new Error(`sprue config: unknown compilerProvider key "${key}"`);
  }
  let compiler = null;
  const compilerBaseUrl = str(rawCompiler.baseUrl) ?? str(env.SPRUE_COMPILER_URL);
  if (compilerBaseUrl !== void 0) {
    if (!/^https?:\/\//i.test(compilerBaseUrl)) {
      throw new Error(`sprue config: compilerProvider.baseUrl must be an http(s) URL, got "${compilerBaseUrl}"`);
    }
    const compilerApiKey = str(rawCompiler.apiKey) ?? str(env.SPRUE_COMPILER_API_KEY);
    compiler = {
      baseUrl: compilerBaseUrl,
      ...compilerApiKey !== void 0 ? { apiKey: compilerApiKey } : {}
    };
  }
  let provider = null;
  const baseUrl = str(rawProvider.baseUrl) ?? str(env.SPRUE_DRAFT_BASE_URL);
  if (baseUrl !== void 0) {
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new Error(`sprue config: draftProvider.baseUrl must be an http(s) URL, got "${baseUrl}"`);
    }
    const model = str(rawProvider.model) ?? str(env.SPRUE_DRAFT_MODEL);
    const apiKey = str(rawProvider.apiKey) ?? str(env.SPRUE_DRAFT_API_KEY);
    const systemMessage = str(rawProvider.systemMessage);
    provider = {
      baseUrl,
      ...model !== void 0 ? { model } : {},
      ...apiKey !== void 0 ? { apiKey } : {},
      ...systemMessage !== void 0 ? { systemMessage } : {}
    };
  }
  const dshHome = str(env.DSH_HOME) ?? join(homedir(), ".dsh");
  const storeDirRaw = str(src.storeDir) ?? str(env.SPRUE_STORE_DIR) ?? join(dshHome, "sprue");
  const storeDir = resolve(storeDirRaw);
  if (!isAbsolute(storeDir)) throw new Error("sprue config: storeDir must resolve to an absolute path");
  const exportDir = resolve(str(src.exportDir) ?? str(env.SPRUE_EXPORT_DIR) ?? join(process.cwd(), "sprue-exports"));
  const root = pluginRoot();
  return {
    provider,
    pilot,
    compiler,
    storeDir,
    exportDir,
    pythonBin: (() => {
      const explicit = str(src.pythonBin) ?? str(env.SPRUE_SIDECAR_PYTHON);
      if (explicit) return explicit;
      const managed = join(dshHome, "sprue", "runtime", "bin", "python");
      if (existsSync(managed)) return managed;
      return join(root, "sidecar", "venv", "bin", "python");
    })(),
    runnerPath: str(src.runnerPath) ?? join(root, "sidecar", "runner.py"),
    exportMeshPath: str(src.exportMeshPath) ?? join(root, "sidecar", "export-mesh.py"),
    sidecarTimeoutMs: intInRange(num(src.sidecarTimeoutMs) ?? num(env.SPRUE_SIDECAR_TIMEOUT_MS) ?? 3e4, 1e3, 6e5, "sidecarTimeoutMs"),
    maxTokens: intInRange(num(src.maxTokens) ?? 1200, 1, 8192, "maxTokens"),
    temperature: (() => {
      const t = num(src.temperature) ?? num(env.SPRUE_DRAFT_TEMPERATURE) ?? 0.6;
      if (t < 0 || t > 2) throw new Error(`sprue config: temperature must be in [0, 2], got ${t}`);
      return t;
    })(),
    draftShots: intInRange(num(src.draftShots) ?? num(env.SPRUE_DRAFT_SHOTS) ?? 1, 1, 4, "draftShots"),
    maxUploadBytes: intInRange(num(src.maxUploadBytes) ?? 64 * 1024 * 1024, 1, 512 * 1024 * 1024, "maxUploadBytes"),
    studioMode: src.studioMode === true || env.SPRUE_STUDIO_MODE === "1",
    visionProviders: (() => {
      if (src.visionProviders === void 0) return [...DEFAULT_VISION_PROVIDERS];
      if (!Array.isArray(src.visionProviders)) {
        throw new Error("sprue config: visionProviders must be an array of provider ids");
      }
      return src.visionProviders.map((x) => {
        if (typeof x !== "string" || x.trim().length === 0) {
          throw new Error("sprue config: visionProviders entries must be non-empty strings");
        }
        return x.trim();
      });
    })(),
    visionModels: (() => {
      if (src.visionModels === void 0) return [];
      if (!Array.isArray(src.visionModels)) {
        throw new Error("sprue config: visionModels must be an array of model ids");
      }
      return src.visionModels.map((x) => {
        if (typeof x !== "string" || x.trim().length === 0) {
          throw new Error("sprue config: visionModels entries must be non-empty strings");
        }
        return x.trim();
      });
    })(),
    maxVisualPerTurn: intInRange(
      num(src.maxVisualPerTurn) ?? DEFAULT_MAX_VISUAL_PER_TURN,
      1,
      10,
      "maxVisualPerTurn"
    ),
    renderDevice: (() => {
      const rawDev = str(src.renderDevice) ?? str(env.SPRUE_RENDER_DEVICE) ?? "cpu";
      if (rawDev !== "cpu" && rawDev !== "gpu" && rawDev !== "auto") {
        throw new Error(`sprue config: renderDevice must be "cpu", "gpu", or "auto", got "${rawDev}"`);
      }
      return rawDev;
    })()
  };
}

// src/host/service.ts
import { existsSync as existsSync3, mkdirSync, writeFileSync } from "node:fs";
import { copyFile, link as link2, mkdir as mkdir3, mkdtemp as mkdtemp2, readFile as readFile4, readdir as readdir2, rename as rename2, rm as rm3, stat as stat2, writeFile as writeFile4 } from "node:fs/promises";
import { tmpdir as tmpdir2 } from "node:os";
import { join as join5 } from "node:path";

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
  const name2 = best === 0 ? "X" : best === 1 ? "Y" : "Z";
  const sign = dom < 0 ? "-" : "+";
  const absDom = Math.min(1, Math.abs(dom));
  const tiltDeg = Math.round(Math.acos(absDom) * 180 / Math.PI * 10) / 10;
  return tiltDeg <= 0.2 ? `${sign}${name2}` : `${tiltDeg}\xB0 from ${sign}${name2}`;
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
import { join as join2 } from "node:path";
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
  const exitCode = new Promise((resolve2) => {
    child.on("exit", (code) => resolve2(code));
    child.on("error", () => resolve2(-1));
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
  return new Promise((resolve2, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`timeout after ${ms} ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve2(value);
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
  const dir = workDir ?? await mkdtemp(join2(tmpdir(), "sprue-"));
  try {
    const programPath = join2(dir, "program.py");
    const outGlbPath = join2(dir, "asset.glb");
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
  const renderPath = cfg.renderPath ?? join2(cfg.runnerPath, "..", "render-views.py");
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
import { existsSync as existsSync2 } from "node:fs";
import { mkdir, readFile as readFile2, writeFile as writeFile2 } from "node:fs/promises";
import { basename, extname, join as join3 } from "node:path";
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
      const available = existsSync2(cfg.pythonBin);
      const runner = existsSync2(cfg.runnerPath);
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
          const dest = join3(outDir, safeName);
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
import { join as join4 } from "node:path";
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
    this.dir = join4(rootDir, id);
  }
  revPath(rev) {
    return join4(this.dir, "revs", `rev-${String(rev).padStart(3, "0")}.py`);
  }
  async readMeta() {
    const metaPath = join4(this.dir, "meta.json");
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
    await atomicWriteFile(join4(this.dir, "meta.json"), JSON.stringify(meta, null, 2));
  }
  async init() {
    await mkdir2(join4(this.dir, "revs"), { recursive: true });
    await mkdir2(join4(this.dir, "build"), { recursive: true });
    await mkdir2(join4(this.dir, "stills"), { recursive: true });
    const metaPath = join4(this.dir, "meta.json");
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
    await atomicWriteFile(join4(this.dir, "program.py"), source);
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
      source = await readFile3(join4(this.dir, "program.py"), "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
    const meta = await this.readMeta();
    return { source, rev: meta.rev };
  }
  async listRevs() {
    try {
      const entries = await readdir(join4(this.dir, "revs"));
      return entries.map((name2) => name2.match(/^rev-(\d+)\.py$/)).filter((m) => m !== null).map((m) => Number.parseInt(m[1], 10)).sort((a, b) => a - b);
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
  async writeBuildFile(name2, data) {
    await mkdir2(join4(this.dir, "build"), { recursive: true });
    const path = join4(this.dir, "build", name2);
    await atomicWriteFile(path, data);
    return path;
  }
  /**
   * Hardlink a build asset from another scene store (zero extra disk bytes on
   * `save_as` snapshots); falls back to copy if cross-device. Returns true when
   * the asset existed and was linked/copied.
   */
  async linkBuildFileFrom(sourceStore, name2) {
    const src = join4(sourceStore.dir, "build", name2);
    try {
      await stat(src);
    } catch {
      return false;
    }
    await mkdir2(join4(this.dir, "build"), { recursive: true });
    const dst = join4(this.dir, "build", name2);
    const tmp = `${dst}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
    try {
      await link(src, tmp);
      await rename(tmp, dst);
      return true;
    } catch {
      await rm2(tmp, { force: true }).catch(() => void 0);
      const data = await sourceStore.readBuildFile(name2);
      if (!data) return false;
      await this.writeBuildFile(name2, data);
      return true;
    }
  }
  async readBuild() {
    return this.readBuildFile("asset.glb");
  }
  async readBuildFile(name2) {
    try {
      return await readFile3(join4(this.dir, "build", name2));
    } catch {
      return null;
    }
  }
  /** stat of a build asset — (mtimeMs, size) keys the state() parse cache. null if absent. */
  async statBuildFile(name2) {
    try {
      const s = await stat(join4(this.dir, "build", name2));
      return { mtimeMs: s.mtimeMs, size: s.size };
    } catch {
      return null;
    }
  }
  async removeBuildFile(name2) {
    await rm2(join4(this.dir, "build", name2), { force: true }).catch(() => void 0);
  }
  get buildDir() {
    return join4(this.dir, "build");
  }
  get stillsDir() {
    return join4(this.dir, "stills");
  }
  async writeStill(name2, png) {
    const safe = name2.replace(/[^A-Za-z0-9._-]/g, "_");
    await mkdir2(join4(this.dir, "stills"), { recursive: true });
    const path = join4(this.dir, "stills", `${safe}.png`);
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
  async hasBuildFile(name2) {
    try {
      const s = await stat(join4(this.dir, "build", name2));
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
      const str2 = readStringLiteral(source, i, sliceEnd);
      i = str2 ? str2.end : i + 1;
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
    for (const name2 of glbPartNames) {
      if (!name2) continue;
      let hit = defIndex.get(name2) ?? verbIndex.get(name2);
      if (!hit && BLENDER_DUP_RE.test(name2)) {
        const base = name2.replace(BLENDER_DUP_RE, "");
        hit = defIndex.get(base) ?? verbIndex.get(base);
      }
      if (hit) hints[name2] = hit;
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
  const dupDefs = Array.from(counts.entries()).filter(([, n]) => n > 1).map(([name2, n]) => `${name2} (x${n})`);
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

// src/host/service.ts
var ObserverTracker = class {
  entries = [];
  record(where, err) {
    this.entries.push({
      at: (/* @__PURE__ */ new Date()).toISOString(),
      where,
      message: err instanceof Error ? err.message : String(err)
    });
    if (this.entries.length > 50) this.entries = this.entries.slice(-50);
  }
  list() {
    return [...this.entries];
  }
  last() {
    return this.entries.length > 0 ? this.entries[this.entries.length - 1] : null;
  }
};
var GLB_MAGIC2 = 1179937895;
var TOOL_PARTS_CAP = 60;
function compactBuildForTool(out) {
  const parts = Array.isArray(out.parts) ? out.parts : null;
  const preservedCount = typeof out.partCount === "number" ? out.partCount : parts?.length;
  if (!parts || parts.length <= TOOL_PARTS_CAP) {
    return parts ? { ...out, partCount: preservedCount } : out;
  }
  const kept = parts.slice(0, TOOL_PARTS_CAP);
  const keptNames = new Set(kept.map((p) => p.name));
  const rawHints = out.partHints && typeof out.partHints === "object" && !Array.isArray(out.partHints) ? out.partHints : null;
  const compactHints = rawHints ? Object.fromEntries(Object.entries(rawHints).filter(([k]) => keptNames.has(k))) : void 0;
  return {
    ...out,
    partCount: preservedCount,
    partsTruncated: true,
    parts: kept,
    ...compactHints !== void 0 ? { partHints: compactHints } : {}
  };
}
async function probeOpenAiEndpoint(baseUrl, fetchImpl) {
  const origin = baseUrl.replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
  const v1 = baseUrl.replace(/\/+$/, "");
  const timeout = () => AbortSignal.timeout(3e3);
  let healthStatus = null;
  const models = [];
  try {
    const h = await fetchImpl(`${origin}/health`, { signal: timeout() });
    healthStatus = h.status;
  } catch (err) {
    return { reachable: false, healthStatus: null, models: [], error: msg(err) };
  }
  try {
    const m = await fetchImpl(`${v1}/models`, { signal: timeout() });
    if (m.ok) {
      const data = await m.json();
      for (const item of data.data ?? []) {
        if (typeof item?.id === "string" && item.id) models.push(item.id);
      }
    }
  } catch {
  }
  return { reachable: healthStatus !== null && healthStatus >= 200 && healthStatus < 500, healthStatus, models };
}
var SAND3D_MATERIAL_PRESETS = "oak, walnut, pine, birch, steel, brushed_steel, chrome, aluminium, brass, copper, painted_metal, plastic, glossy_plastic, rubber, glass, ceramic, fabric, velvet, leather, marble, concrete, bark, leaf, moss, grass, rock, soil, sand, water, snow, foam, smoke, fog, light";
var SPRUE_WORKFLOW_HINT = `Use studio tools only (never read workspace source or .dsh/sprue files). Primary loop: sprue_patch_part (omit part for full program, or pass part for surgical def edits \u2014 compact output by default; failed patches do not bump rev) \u2192 verify numeric world bboxes (z-up mm) & sprue_inspect(part=...) \u2192 sprue_preview (fast 2x2 native-vision contact sheet, 1 shot per rev) \u2192 kitbox_stash_current(part=...) / kitbox_fork \u2192 plinth_compose. Scene safety: sprue_scene(action="scratch") for safe probes; sprue_scene(save_as) snapshots and stays on the active scene by default; pass expectedScene on patches to guard against concurrent switches. Imports allowed: sand3d, numpy, math, random. Material presets: ${SAND3D_MATERIAL_PRESETS}.`;
function msg(err) {
  return err instanceof Error ? err.message : String(err);
}
var serviceTmpSeq = 0;
async function atomicWriteUtf8(path, content) {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++serviceTmpSeq}.tmp`;
  try {
    await writeFile4(tmp, content, "utf8");
    await rename2(tmp, path);
  } catch (err) {
    await rm3(tmp, { force: true }).catch(() => void 0);
    throw err;
  }
}
async function writeBuildOrigin(store, origin) {
  await store.writeBuildFile("origin.json", Buffer.from(JSON.stringify(origin, null, 2), "utf8"));
}
function rewriteSkydomePaths(value, fromPrefix, toPrefix) {
  if (typeof value === "string") {
    if (value === fromPrefix || value.startsWith(`${fromPrefix}/`) || value.startsWith(`${fromPrefix}\\`)) {
      return toPrefix + value.slice(fromPrefix.length);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewriteSkydomePaths(item, fromPrefix, toPrefix));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = rewriteSkydomePaths(v, fromPrefix, toPrefix);
    }
    return out;
  }
  return value;
}
var SprueService = class {
  cfg;
  modelId;
  deps;
  activeLoadPromise = null;
  store = null;
  /** Content-addressed build cache: sha256(source) → compiled result (in-memory LRU). */
  buildCache = new BuildCache();
  /** Hot cache for state(): the parsed asset.glb summary, keyed (mtimeMs:size). */
  glbSummaryCache = null;
  /** Hot cache for state(): partHints + partsDefined, keyed by (programKey:glbKey). */
  partHintsCache = null;
  /** Live Browser WebGL 2x2 contact-sheet snapshot relay for sprue_preview (<250ms, 0 disk bytes). */
  browserHeartbeatAt = 0;
  browserHeartbeatScene = null;
  snapshotSeq = 0;
  pendingSnapshot = null;
  /** Mechanical 1-shot-per-(scene,rev,stamp) cap for sprue_preview. */
  lastPreviewedKey = null;
  /** Per-service promise-queue write mutex (M4): serializes store mutations. */
  writeChain = Promise.resolve();
  recordBrowserHeartbeat(scene) {
    this.browserHeartbeatAt = Date.now();
    if (scene && scene.trim()) this.browserHeartbeatScene = scene.trim();
  }
  pollPendingSnapshot() {
    this.recordBrowserHeartbeat();
    if (!this.pendingSnapshot) return null;
    return {
      id: this.pendingSnapshot.id,
      scene: this.pendingSnapshot.scene,
      size: this.pendingSnapshot.size
    };
  }
  submitBrowserSnapshot(id, imageDataUrl) {
    if (!this.pendingSnapshot || this.pendingSnapshot.id !== id) return false;
    const pending = this.pendingSnapshot;
    this.pendingSnapshot = null;
    clearTimeout(pending.timer);
    pending.resolve(typeof imageDataUrl === "string" && imageDataUrl.startsWith("data:image/") ? imageDataUrl : null);
    return true;
  }
  requestBrowserSnapshot(scene, size = 448, timeoutMs = 4500) {
    if (this.pendingSnapshot) {
      clearTimeout(this.pendingSnapshot.timer);
      this.pendingSnapshot.resolve(null);
      this.pendingSnapshot = null;
    }
    const id = `sprue-snap-${++this.snapshotSeq}-${Date.now()}`;
    return new Promise((resolveSnap) => {
      const timer = setTimeout(() => {
        if (this.pendingSnapshot?.id === id) {
          this.pendingSnapshot = null;
          resolveSnap(null);
        }
      }, timeoutMs);
      this.pendingSnapshot = { id, scene, size, resolve: resolveSnap, timer };
    });
  }
  withWriteLock(fn) {
    const prev = this.writeChain;
    let release;
    this.writeChain = new Promise((resolve2) => {
      release = resolve2;
    });
    return prev.then(fn).finally(release);
  }
  compiler;
  constructor(cfg, deps = {}) {
    this.cfg = cfg;
    this.deps = deps;
    this.modelId = deps.modelId ?? "current";
    if (deps.modelId) this.activeLoadPromise = Promise.resolve();
    this.compiler = deps.compiler ?? (cfg.compiler ? createHttpCompilerBackend({
      baseUrl: cfg.compiler.baseUrl,
      ...cfg.compiler.apiKey !== void 0 ? { apiKey: cfg.compiler.apiKey } : {},
      timeoutMs: cfg.sidecarTimeoutMs,
      ...deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}
    }) : createLocalPythonBackend({
      pythonBin: cfg.pythonBin,
      runnerPath: cfg.runnerPath,
      exportMeshPath: cfg.exportMeshPath,
      timeoutMs: cfg.sidecarTimeoutMs,
      renderDevice: cfg.renderDevice,
      ...deps.spawnFn ? { spawnFn: deps.spawnFn } : {}
    }));
  }
  activeSceneFile() {
    return join5(this.cfg.storeDir, "active-scene.json");
  }
  async persistActiveScene(sceneId) {
    await mkdir3(this.cfg.storeDir, { recursive: true });
    await atomicWriteUtf8(this.activeSceneFile(), JSON.stringify({ activeScene: sceneId }, null, 2));
  }
  resetActiveCaches() {
    this.store = null;
    this.glbSummaryCache = null;
    this.partHintsCache = null;
    this.pilotShots = { rev: -1, count: 0 };
  }
  async ensure() {
    if (!this.activeLoadPromise) {
      this.activeLoadPromise = (async () => {
        try {
          const raw = await readFile4(this.activeSceneFile(), "utf8");
          const parsed = JSON.parse(raw);
          if (typeof parsed?.activeScene === "string" && parsed.activeScene.trim().length > 0) {
            new ProgramStore(this.cfg.storeDir, parsed.activeScene.trim());
            this.modelId = parsed.activeScene.trim();
          }
        } catch {
        }
      })();
    }
    await this.activeLoadPromise;
    if (!this.store) {
      const store = new ProgramStore(this.cfg.storeDir, this.modelId);
      await store.init();
      this.store = store;
    }
    return this.store;
  }
  // ---------------------------------------------------------------- health
  async health(opts) {
    let storeInfo = {
      dir: join5(this.cfg.storeDir, this.modelId),
      rev: 0,
      hasBuild: false,
      updatedAt: null
    };
    try {
      const store = await this.ensure();
      const meta = await store.meta();
      const hasBuild = await store.hasBuildFile("asset.glb") || await store.hasBuildFile("asset.stl");
      storeInfo = { dir: store.dir, rev: meta.rev, hasBuild, updatedAt: meta.updatedAt };
    } catch (err) {
      this.deps.observer?.record("health.store", err);
    }
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let providerProbe;
    let pilotProbe;
    let localLlmProbe;
    if (opts?.probeProviders) {
      if (this.cfg.provider?.baseUrl) {
        providerProbe = await probeOpenAiEndpoint(this.cfg.provider.baseUrl, fetchImpl);
      }
      if (this.cfg.pilot?.baseUrl) {
        pilotProbe = await probeOpenAiEndpoint(this.cfg.pilot.baseUrl, fetchImpl);
      }
      const localBaseUrl = process.env.SPRUE_LOCAL_LLM_URL?.trim() || "http://127.0.0.1:8080/v1";
      const probe = await probeOpenAiEndpoint(localBaseUrl, fetchImpl);
      localLlmProbe = {
        baseUrl: localBaseUrl,
        reachable: probe.reachable,
        activeModel: probe.models[0] ?? null,
        models: probe.models,
        ...probe.error ? { error: probe.error } : {}
      };
    }
    const compilerHealth = await this.compiler.health({ probe: opts?.probeProviders });
    const storage = await this.storageStats().catch(() => null);
    return {
      ok: true,
      plugin: PLUGIN_NAME,
      version: PLUGIN_VERSION,
      activeScene: this.modelId,
      store: storeInfo,
      ...storage ? { storage } : {},
      compiler: compilerHealth,
      sidecar: {
        pythonBin: this.cfg.pythonBin,
        available: this.compiler.kind === "http" ? compilerHealth.available : existsSync3(this.cfg.pythonBin),
        runner: this.compiler.kind === "http" ? true : existsSync3(this.cfg.runnerPath)
      },
      provider: this.cfg.provider ? {
        baseUrl: this.cfg.provider.baseUrl,
        model: this.cfg.provider.model ?? "(server default)",
        ...providerProbe !== void 0 ? { live: providerProbe } : {}
      } : null,
      pilot: this.cfg.pilot ? {
        baseUrl: this.cfg.pilot.baseUrl,
        model: this.cfg.pilot.model ?? "(server default)",
        ...pilotProbe !== void 0 ? { live: pilotProbe } : {}
      } : null,
      ...localLlmProbe !== void 0 ? { localLlm: localLlmProbe } : {},
      observerErrors: this.deps.observer?.list().length ?? 0,
      lastObserverError: this.deps.observer?.last() ?? null
    };
  }
  // ----------------------------------------------------------------- state
  async state() {
    const store = await this.ensure();
    const meta = await store.meta();
    const hasGlb = await store.hasBuildFile("asset.glb");
    const hasStl = !hasGlb && await store.hasBuildFile("asset.stl");
    let parts = [];
    let lights = [];
    let joints = [];
    let totalBboxMm = null;
    let glbKey = null;
    if (hasGlb) {
      const statInfo = await store.statBuildFile("asset.glb");
      const cacheKey = statInfo ? `${statInfo.mtimeMs}:${statInfo.size}` : null;
      glbKey = cacheKey;
      if (cacheKey !== null && this.glbSummaryCache !== null && this.glbSummaryCache.key === cacheKey) {
        parts = this.glbSummaryCache.parts;
        lights = this.glbSummaryCache.lights;
        joints = this.glbSummaryCache.joints;
        totalBboxMm = this.glbSummaryCache.totalBboxMm;
      } else {
        const glb = await store.readBuildFile("asset.glb");
        if (glb) {
          try {
            const summary = (this.deps.parseGlbSummary ?? parseGlbSummary)(glb);
            parts = summary.parts;
            lights = summary.lights ?? [];
            joints = summary.joints ?? [];
            totalBboxMm = summary.totalBboxMm;
            if (cacheKey !== null) this.glbSummaryCache = { key: cacheKey, parts, lights, joints, totalBboxMm };
          } catch (err) {
            this.deps.observer?.record("state.glb", err);
          }
        }
      }
    } else {
      this.glbSummaryCache = null;
    }
    const program = await store.loadProgram();
    let partsDefined = [];
    let partHints = {};
    if (program) {
      const hintKey = `${programKey(program.source)}:${glbKey ?? "none"}`;
      if (this.partHintsCache && this.partHintsCache.key === hintKey) {
        partsDefined = this.partHintsCache.partsDefined;
        partHints = this.partHintsCache.partHints;
      } else {
        partsDefined = listParts(program.source);
        partHints = buildPartLocationHints(
          program.source,
          parts.length > 0 ? parts.map((p) => p.name) : void 0
        );
        this.partHintsCache = { key: hintKey, partsDefined, partHints };
      }
    } else {
      this.partHintsCache = null;
    }
    const activeAsset = hasGlb ? "asset.glb" : hasStl ? "asset.stl" : null;
    const activeStat = activeAsset ? await store.statBuildFile(activeAsset) : null;
    const buildStamp = activeStat ? `${activeStat.mtimeMs}:${activeStat.size}` : null;
    const compressionAdvisory = evaluateCompressionAdvisory(parts.length, {
      muted: meta.compressMuted,
      buildCounter: meta.compressBuildCounter ?? 1
    });
    return {
      activeScene: this.modelId,
      rev: meta.rev,
      updatedAt: meta.updatedAt,
      hasBuild: hasGlb || hasStl,
      buildKind: hasGlb ? "glb" : hasStl ? "stl" : null,
      buildStamp,
      partCount: parts.length,
      parts,
      lights,
      joints,
      totalBboxMm,
      programChars: program?.source.length ?? 0,
      partsDefined,
      partHints,
      compressionAdvisory,
      compressMuted: Boolean(meta.compressMuted),
      lastCompression: meta.lastCompression ?? null,
      workflow: SPRUE_WORKFLOW_HINT,
      provider: this.cfg.provider ? {
        baseUrl: this.cfg.provider.baseUrl,
        model: this.cfg.provider.model ?? "(server default)"
      } : null
    };
  }
  /** Targeted inspection filter for `sprue_inspect(part=...)` — cuts context noise ~90% and preserves pre-compression def/@part aliases. */
  async inspect(partFilter) {
    const st = await this.state();
    const needle = partFilter?.trim();
    if (!needle) return st;
    const cleanNeedle = needle.replace(/^@part:/i, "").trim();
    const low = cleanNeedle.toLowerCase();
    const allParts = st.parts ?? [];
    const allJoints = st.joints ?? [];
    const allHints = st.partHints ?? {};
    const matchedParts = allParts.filter((p) => {
      const hintDef = allHints[p.name]?.def?.toLowerCase();
      return p.name.toLowerCase() === low || p.name.toLowerCase().includes(low) || hintDef === low || hintDef?.includes(low);
    });
    const matchedJoints = allJoints.filter(
      (j) => j.name.toLowerCase().includes(low) || j.node.toLowerCase().includes(low)
    );
    const matchedHints = Object.fromEntries(
      Object.entries(allHints).filter(
        ([k, v]) => k.toLowerCase().includes(low) || typeof v?.def === "string" && v.def.toLowerCase().includes(low)
      )
    );
    let aliasMatches = [];
    try {
      const store = await this.ensure();
      const raw = await readFile4(join5(store.buildDir, "aliases.json"), "utf8");
      const table = JSON.parse(raw);
      for (const [partName, entry] of Object.entries(table)) {
        const pn = partName.toLowerCase();
        const dn = (entry?.def ?? "").toLowerCase();
        if (pn === low || pn.includes(low) || dn === low || dn.includes(low)) {
          aliasMatches.push({ part: partName, ...entry });
        }
      }
      if (aliasMatches.length > 40) aliasMatches = aliasMatches.slice(0, 40);
    } catch {
    }
    return {
      activeScene: st.activeScene,
      rev: st.rev,
      hasBuild: st.hasBuild,
      buildKind: st.buildKind,
      partFilter: cleanNeedle,
      partCount: st.partCount,
      matchedPartCount: matchedParts.length,
      parts: matchedParts,
      joints: matchedJoints,
      totalBboxMm: st.totalBboxMm,
      partsDefined: st.partsDefined,
      partHints: matchedHints,
      ...aliasMatches.length > 0 ? { preCompressionAliases: aliasMatches } : {}
    };
  }
  // --------------------------------------------------------------- preview
  /**
   * Native-vision visual preview (`sprue_preview`):
   * - Fast path: live browser Three.js WebGL 2x2 contact sheet (<250 ms, 0 disk bytes, WYSIWYG lighting).
   * - Fallback: headless Blender canonical stills (stitched into 2x2 contact sheet or primary still).
   * Mechanically capped to 1 visual shot per unchanged (scene, rev, buildStamp) unless force=true.
   */
  async preview(opts) {
    const store = await this.ensure();
    const meta = await store.meta();
    const hasGlb = await store.hasBuildFile("asset.glb");
    const hasStl = !hasGlb && await store.hasBuildFile("asset.stl");
    if (!hasGlb && !hasStl) {
      return { ok: false, stage: "store", error: "no build yet \u2014 call sprue_patch_part first" };
    }
    const buildKind = hasGlb ? "glb" : "stl";
    const activeStat = await store.statBuildFile(`asset.${buildKind}`);
    const buildStamp = activeStat ? `${activeStat.mtimeMs}:${activeStat.size}` : "none";
    const previewKey = `${this.modelId}:${meta.rev}:${buildStamp}`;
    if (!opts?.force && this.lastPreviewedKey === previewKey) {
      return {
        ok: true,
        activeScene: this.modelId,
        rev: meta.rev,
        buildKind,
        skipped: true,
        visualAttached: false,
        note: `Already visually previewed rev ${meta.rev} \u2014 mutate the scene before previewing again (or pass force: true if explicitly asked).`
      };
    }
    const st = hasGlb ? await this.state() : null;
    const partCount = typeof st?.partCount === "number" ? st.partCount : 0;
    const totalBboxMm = st?.totalBboxMm ?? null;
    const sourcePref = opts?.source ?? "auto";
    const tileSize = Math.max(256, Math.min(512, Math.trunc(opts?.size ?? 448)));
    const browserLive = Date.now() - this.browserHeartbeatAt < 6e3;
    const canTryBrowser = sourcePref !== "blender" && (browserLive || sourcePref === "browser");
    let imageDataUrl = null;
    let sourceUsed = "blender";
    let stills = [];
    let diskBytesAdded = 0;
    if (canTryBrowser) {
      const snapped = await this.requestBrowserSnapshot(this.modelId, tileSize, 4500);
      if (snapped) {
        imageDataUrl = snapped;
        sourceUsed = "browser_webgl";
      } else if (sourcePref === "browser") {
        return {
          ok: false,
          activeScene: this.modelId,
          rev: meta.rev,
          stage: "browser_snapshot",
          error: "no open browser SpruePane responded within 4.5s \u2014 open The Sprue pane or omit source for Blender fallback"
        };
      }
    }
    if (!imageDataUrl) {
      const inputPath = join5(store.buildDir, `asset.${buildKind}`);
      const views = await this.compiler.renderViews(inputPath, store.stillsDir, {
        timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 18e4)
      });
      if (!views.ok) {
        return { ok: false, rev: meta.rev, stage: views.stage ?? "render", error: views.error ?? "preview render failed" };
      }
      stills = views.views ?? [];
      sourceUsed = "blender";
      const primaryStill = stills[0];
      if (primaryStill) {
        try {
          const data = await readFile4(primaryStill);
          const mime = primaryStill.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
          imageDataUrl = `data:${mime};base64,${data.toString("base64")}`;
        } catch {
        }
      }
      for (const fp of stills) {
        await rm3(fp, { force: true }).catch(() => {
        });
      }
      diskBytesAdded = 0;
    }
    this.lastPreviewedKey = previewKey;
    return {
      ok: true,
      activeScene: this.modelId,
      rev: meta.rev,
      buildKind,
      source: sourceUsed,
      partCount,
      totalBboxMm,
      stills,
      diskBytesAdded,
      imageDataUrl,
      ephemeral: true
    };
  }
  // ----------------------------------------------------------------- pilot
  /** Pilot shot bookkeeping: bounded per revision (maxShots); a new rev resets. */
  pilotShots = { rev: -1, count: 0 };
  /**
   * Pilot visual critique ([sprue · pilot]): render fresh canonical stills,
   * ask the configured pilotProvider (VLM) for a structured verdict, and
   * return it with shot bookkeeping. Bounded: at most `maxShots` verdicts
   * per revision — the model must change (generate/patch) to reset the
   * budget. The pilot gates geometry; the operator gates taste.
   */
  async pilot(opts) {
    const pilotCfg = this.cfg.pilot;
    if (!pilotCfg?.baseUrl) {
      return {
        ok: false,
        stage: "config",
        error: "pilotProvider not configured \u2014 set pilotProvider.baseUrl (or SPRUE_PILOT_BASE_URL) to a vision LLM endpoint; the draft provider is a different model"
      };
    }
    const store = await this.ensure();
    const meta = await store.meta();
    const hasGlb = await store.hasBuildFile("asset.glb");
    const hasStl = !hasGlb && await store.hasBuildFile("asset.stl");
    if (!hasGlb && !hasStl) {
      return { ok: false, stage: "store", error: "no build yet \u2014 call sprue_generate first" };
    }
    const maxShots = pilotCfg.maxShots ?? 3;
    if (this.pilotShots.rev === meta.rev && this.pilotShots.count >= maxShots) {
      return {
        ok: false,
        rev: meta.rev,
        stage: "pilot",
        error: `pilot shot budget exhausted for rev ${meta.rev} (${maxShots} shots) \u2014 change the model (sprue_generate or sprue_patch_part) to reset the budget`
      };
    }
    const buildKind = hasGlb ? "glb" : "stl";
    const inputPath = join5(store.buildDir, `asset.${buildKind}`);
    const views = await this.compiler.renderViews(inputPath, store.stillsDir, {
      timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 18e4)
    });
    if (!views.ok) {
      return { ok: false, rev: meta.rev, stage: views.stage ?? "render", error: views.error ?? "pilot render failed" };
    }
    const images = [];
    for (const p of views.views ?? []) {
      const data = await readFile4(p);
      const mime = p.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      images.push(`data:${mime};base64,${data.toString("base64")}`);
    }
    const st = await this.state();
    const stParts = Array.isArray(st.parts) ? st.parts : [];
    const stLights = Array.isArray(st.lights) ? st.lights : [];
    const partsManifest = stParts.slice(0, PILOT_PART_MANIFEST_CAP).map((p) => {
      const b = p.bboxMm;
      const sizeMm = b && b.min && b.max ? [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]] : void 0;
      return { name: p.name, ...sizeMm ? { sizeMm } : {} };
    });
    const lightsManifest = stLights.slice(0, 32).map((l) => ({
      name: l.name,
      type: l.type ?? null,
      powerLm: l.powerLm ?? null
    }));
    let result;
    try {
      result = await requestPilotVerdict(
        {
          baseUrl: pilotCfg.baseUrl,
          ...pilotCfg.model !== void 0 ? { model: pilotCfg.model } : {},
          ...pilotCfg.apiKey !== void 0 ? { apiKey: pilotCfg.apiKey } : {},
          maxTokens: pilotCfg.maxTokens
        },
        {
          images,
          rev: meta.rev,
          partCount: stParts.length,
          parts: partsManifest,
          lights: lightsManifest,
          ...opts?.focus !== void 0 ? { focus: opts.focus } : {}
        },
        this.deps.fetchImpl
      );
    } catch (err) {
      this.deps.observer?.record("sprue_pilot", err);
      return { ok: false, rev: meta.rev, stage: "pilot", error: err instanceof Error ? err.message : String(err) };
    }
    this.pilotShots = this.pilotShots.rev === meta.rev ? { rev: meta.rev, count: this.pilotShots.count + 1 } : { rev: meta.rev, count: 1 };
    const extras = {};
    if (result.verdict.contextPart) {
      const program = await store.loadProgram();
      const resolves = program ? resolvePartContext(program.source, result.verdict.contextPart) !== null : false;
      extras.contextPartValid = resolves;
      if (!resolves) {
        extras.validParts = stParts.map((p) => p.name);
        extras.note = `contextPart "${result.verdict.contextPart}" does not resolve to any part \u2014 re-issue with a name from validParts, or null.`;
      }
    }
    return {
      ok: true,
      rev: meta.rev,
      buildKind,
      shotsUsed: this.pilotShots.count,
      maxShots,
      advisoryOnly: true,
      operatorGateHint: "Advisory visual observation only \u2014 numeric bboxes & the human operator in the live viewport are the primary gate. Present the live stage to the operator instead of looping on VLM calls.",
      ...result.verdict,
      ...extras,
      usage: result.usage
    };
  }
  // -------------------------------------------------------------- generate
  async generate(input) {
    return this.withWriteLock(() => this.generateLocked(input));
  }
  async generateLocked(input) {
    if (!this.cfg.provider?.baseUrl) {
      return {
        ok: false,
        activeScene: this.modelId,
        stage: "config",
        error: "draftProvider is disabled by default \u2014 author Sand3D directly with sprue_patch_part (omit part for a full program), or configure draftProvider.baseUrl / SPRUE_DRAFT_BASE_URL to opt in to an external draft model"
      };
    }
    const store = await this.ensure();
    let currentSource = null;
    let contextDefName = null;
    let draftText = input.prompt;
    if (input.contextPart) {
      const current = await store.loadProgram();
      if (!current) {
        return {
          ok: false,
          stage: "draft",
          error: "contextPart requires an existing program \u2014 call sprue_generate without contextPart first"
        };
      }
      const ctx = resolvePartContext(current.source, input.contextPart);
      if (!ctx) {
        const defined = listParts(current.source);
        return {
          ok: false,
          stage: "draft",
          error: `contextPart "${input.contextPart}" not found in current program; defined defs: ${defined.join(", ") || "(none)"}`
        };
      }
      currentSource = current.source;
      contextDefName = ctx.defName;
      draftText = buildContextEditPrompt({
        prompt: input.prompt,
        editInstruction: input.editInstruction,
        context: ctx
      });
    } else if (input.editInstruction && input.editInstruction.trim().length > 0) {
      draftText = draftText && draftText.trim().length > 0 ? `${draftText.trim()}
Instruction: ${input.editInstruction.trim()}` : input.editInstruction.trim();
    }
    const shots = Math.max(1, Math.min(4, Math.trunc(input.shots ?? this.cfg.draftShots ?? 1)));
    const note = input.contextPart ? `context:${input.contextPart}`.slice(0, 60) : input.prompt ? input.prompt.slice(0, 60) : void 0;
    const headerOpts = {
      ...input.largestDimension !== void 0 ? { largestDimension: input.largestDimension } : {},
      ...input.bbox !== void 0 ? { bbox: input.bbox } : {}
    };
    try {
      buildDustHeader(headerOpts);
    } catch (err) {
      this.deps.observer?.record("generate.draft", err);
      return { ok: false, stage: "draft", error: msg(err) };
    }
    const providerCfg = {
      baseUrl: this.cfg.provider.baseUrl,
      ...this.cfg.provider.model !== void 0 ? { model: this.cfg.provider.model } : {},
      ...this.cfg.provider.apiKey !== void 0 ? { apiKey: this.cfg.provider.apiKey } : {},
      ...this.cfg.provider.systemMessage !== void 0 ? { systemMessage: this.cfg.provider.systemMessage } : {}
    };
    const maxTokens = input.maxTokens ?? this.cfg.maxTokens;
    const spliceIfContext = (rawProgram) => currentSource !== null && contextDefName !== null ? spliceContextDraft(currentSource, contextDefName, rawProgram) : rawProgram;
    if (shots === 1) {
      let program;
      try {
        let draft;
        try {
          draft = await generateDraft(
            providerCfg,
            {
              header: headerOpts,
              text: draftText,
              images: input.images,
              maxTokens,
              temperature: this.cfg.temperature
            },
            this.deps.fetchImpl
          );
        } catch (firstErr) {
          const isEmpty = firstErr instanceof Error && firstErr.message.includes("empty completion");
          if (!isEmpty) throw firstErr;
          const retryTemp = Math.min(2, Math.max(this.cfg.temperature + 0.15, 0.7));
          draft = await generateDraft(
            providerCfg,
            {
              header: headerOpts,
              text: draftText,
              images: input.images,
              maxTokens,
              temperature: retryTemp
            },
            this.deps.fetchImpl
          );
        }
        program = spliceIfContext(draft.program);
      } catch (err) {
        this.deps.observer?.record("generate.draft", err);
        return { ok: false, stage: "draft", error: msg(err) };
      }
      const key = programKey(program);
      const cached = this.buildCache.get(key);
      let glb;
      let parts;
      let totalBboxMm;
      let buildMs;
      if (cached) {
        glb = cached.glb;
        parts = cached.parts;
        totalBboxMm = cached.totalBboxMm;
        buildMs = 0;
      } else {
        const t0 = Date.now();
        const result = await this.compiler.compile(program);
        if (!result.receipt.ok || !result.glb) {
          return {
            ok: false,
            stage: result.receipt.stage,
            error: result.receipt.error,
            ...result.receipt.line !== void 0 ? { line: result.receipt.line } : {},
            ...result.receipt.def !== void 0 ? { def: result.receipt.def } : {},
            buildMs: result.receipt.ms?.total ?? Date.now() - t0
          };
        }
        glb = result.glb;
        parts = result.parts;
        totalBboxMm = result.totalBboxMm;
        buildMs = result.receipt.ms?.total ?? Date.now() - t0;
        this.buildCache.set(key, { glb, parts, totalBboxMm });
      }
      const rev2 = await store.saveProgram(program, note);
      await store.writeBuildFile("asset.glb", glb);
      await writeBuildOrigin(store, {
        origin: "generated",
        programSha256: key,
        builtAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      await store.removeBuildFile("asset.stl");
      await store.removeBuildFile("aliases.json");
      return { ok: true, rev: rev2, parts, totalBboxMm, buildMs };
    }
    const baseTemp = Math.max(this.cfg.temperature, 0.5);
    const draftResults = await Promise.allSettled(
      Array.from({ length: shots }, (_, idx) => {
        const temp = Math.min(2, +(baseTemp + idx * 0.15).toFixed(2));
        return generateDraft(
          providerCfg,
          {
            header: headerOpts,
            text: draftText,
            images: input.images,
            maxTokens,
            temperature: temp
          },
          this.deps.fetchImpl
        );
      })
    );
    const programs = [];
    let lastDraftErr = null;
    for (const r of draftResults) {
      if (r.status === "fulfilled") programs.push(spliceIfContext(r.value.program));
      else lastDraftErr = r.reason;
    }
    if (programs.length === 0) {
      this.deps.observer?.record("generate.draft", lastDraftErr);
      return {
        ok: false,
        stage: "draft",
        error: msg(lastDraftErr ?? "all parallel draft shots failed"),
        shotsAttempted: shots,
        shotsSucceeded: 0
      };
    }
    const compiled = await Promise.all(
      programs.map(async (program) => {
        const t0 = Date.now();
        const result = await this.compiler.compile(program);
        return { program, result, buildMs: result.receipt.ms?.total ?? Date.now() - t0 };
      })
    );
    const winners = compiled.filter((c) => c.result.receipt.ok && c.result.glb).sort((a, b) => b.result.parts.length - a.result.parts.length || a.buildMs - b.buildMs);
    if (winners.length === 0) {
      const first = compiled[0];
      return {
        ok: false,
        stage: first.result.receipt.stage,
        error: first.result.receipt.error,
        buildMs: first.buildMs,
        shotsAttempted: shots,
        shotsSucceeded: 0
      };
    }
    const best = winners[0];
    const bestKey = programKey(best.program);
    const rev = await store.saveProgram(best.program, note);
    this.buildCache.set(bestKey, {
      glb: best.result.glb,
      parts: best.result.parts,
      totalBboxMm: best.result.totalBboxMm
    });
    await store.writeBuildFile("asset.glb", best.result.glb);
    await writeBuildOrigin(store, {
      origin: "generated",
      programSha256: bestKey,
      builtAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    await store.removeBuildFile("asset.stl");
    await store.removeBuildFile("aliases.json");
    return {
      ok: true,
      rev,
      parts: best.result.parts,
      totalBboxMm: best.result.totalBboxMm,
      buildMs: best.buildMs,
      shotsAttempted: shots,
      shotsSucceeded: winners.length
    };
  }
  // ----------------------------------------------------------------- build
  /**
   * Headless Sand3D compile check for `dsh-kitbox` (`kitbox_save(source=...)`).
   * Compiles in an isolated temp dir (or remote HTTP compiler) WITHOUT acquiring
   * the stage write lock or touching `program.py`, `rev`, or `asset.glb`, so
   * parallel subagents can self-verify Sand3D syntax + real `bboxMm` concurrently.
   */
  async compileCheck(source) {
    const key = programKey(source);
    const cached = this.buildCache.get(key);
    let parts;
    let totalBboxMm;
    let buildMs;
    if (cached) {
      parts = cached.parts;
      totalBboxMm = cached.totalBboxMm;
      buildMs = 0;
    } else {
      const t0 = Date.now();
      const result = await this.compiler.compile(source);
      if (!result.receipt.ok) {
        return {
          ok: false,
          stage: result.receipt.stage,
          error: result.receipt.error,
          ...result.receipt.line !== void 0 ? { line: result.receipt.line } : {},
          ...result.receipt.def !== void 0 ? { def: result.receipt.def } : {},
          buildMs: result.receipt.ms?.total ?? Date.now() - t0
        };
      }
      parts = result.parts;
      totalBboxMm = result.totalBboxMm;
      buildMs = result.receipt.ms?.total ?? Date.now() - t0;
      if (result.glb) {
        this.buildCache.set(key, { glb: result.glb, parts, totalBboxMm });
      }
    }
    const warnings = lintRussianDollStructure(source, parts);
    return {
      ok: true,
      partCount: parts.length,
      totalBboxMm,
      buildMs,
      ...warnings.length > 0 ? { warnings } : {}
    };
  }
  async build() {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const current = await store.loadProgram();
      if (!current) {
        return { ok: false, stage: "store", error: "no program yet \u2014 call sprue_generate first" };
      }
      return this.runBuild(store, current.rev);
    });
  }
  async runBuild(store, rev) {
    const current = await store.loadProgram();
    if (!current) return { ok: false, rev, stage: "store", error: "program missing from store \u2014 call sprue_generate first" };
    const key = programKey(current.source);
    const cached = this.buildCache.get(key);
    let glb;
    let parts;
    let totalBboxMm;
    let buildMs;
    if (cached) {
      glb = cached.glb;
      parts = cached.parts;
      totalBboxMm = cached.totalBboxMm;
      buildMs = 0;
    } else {
      const t0 = Date.now();
      const result = await this.compiler.compile(current.source);
      if (!result.receipt.ok) {
        return {
          ok: false,
          rev,
          stage: result.receipt.stage,
          error: result.receipt.error,
          ...result.receipt.line !== void 0 ? { line: result.receipt.line } : {},
          ...result.receipt.def !== void 0 ? { def: result.receipt.def } : {},
          buildMs: result.receipt.ms?.total ?? Date.now() - t0
        };
      }
      glb = result.glb;
      parts = result.parts;
      totalBboxMm = result.totalBboxMm;
      buildMs = result.receipt.ms?.total ?? Date.now() - t0;
      this.buildCache.set(key, { glb, parts, totalBboxMm });
    }
    await store.writeBuildFile("asset.glb", glb);
    await writeBuildOrigin(store, {
      origin: "generated",
      programSha256: key,
      builtAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    await store.removeBuildFile("asset.stl");
    await store.removeBuildFile("aliases.json");
    const warnings = lintRussianDollStructure(current.source, parts);
    const updatedMeta = await store.updateCompressionMeta({
      incrementBuildCounter: true,
      lastCompression: null
    });
    const compressionAdvisory = evaluateCompressionAdvisory(parts.length, {
      muted: updatedMeta.compressMuted,
      buildCounter: updatedMeta.compressBuildCounter
    });
    return {
      ok: true,
      activeScene: this.modelId,
      rev,
      parts,
      totalBboxMm,
      buildMs,
      ...warnings.length > 0 ? { warnings } : {},
      ...compressionAdvisory.shouldRemind ? { compressionAdvisory } : {}
    };
  }
  /** Scan all `reels/*.json` in a scene directory so deterministic compression NEVER merges reel-animated targets. */
  async collectReelProtectedNames(sceneDir) {
    const names = /* @__PURE__ */ new Set();
    const reelsDir = join5(sceneDir, "reels");
    if (!existsSync3(reelsDir)) return names;
    try {
      const files = await readdir2(reelsDir);
      for (const f of files) {
        if (!f.endsWith(".json") || f === "active.json") continue;
        try {
          const raw = JSON.parse(await readFile4(join5(reelsDir, f), "utf8"));
          const add = (v) => {
            if (typeof v === "string" && v.trim() && v !== "__scene__") names.add(v.trim());
          };
          if (Array.isArray(raw?.cues)) {
            for (const c of raw.cues) {
              const verb = typeof c?.verb === "string" ? c.verb : "";
              if (verb === "text_card" || verb === "light_cue") continue;
              if (verb === "pose" && typeof c?.joint === "string" && c.joint.trim()) {
                const t = typeof c?.target === "string" ? c.target.trim() : "";
                add(t ? `${t}/${c.joint.trim()}` : c.joint.trim());
                continue;
              }
              if (verb === "pose_frame") {
                if (c?.groundClamp || c?.footContact) {
                  add(c?.actor);
                  add(c?.target);
                }
                continue;
              }
              add(c?.target);
              add(c?.actor);
              add(c?.from);
              if (typeof c?.to === "string") add(c.to);
              add(c?.around);
              add(c?.aimAt);
              add(c?.parent);
              add(c?.partner);
              add(c?.handLink?.from);
              add(c?.handLink?.to);
              if (Array.isArray(c?.targets)) {
                for (const t of c.targets) add(t);
              }
              if (Array.isArray(c?.variants)) {
                for (const v of c.variants) add(v);
              }
            }
          }
          if (Array.isArray(raw?.shots)) {
            for (const s of raw.shots) {
              add(s?.subject);
              add(s?.endSubject);
            }
          }
        } catch {
        }
      }
    } catch {
    }
    return names;
  }
  /**
   * Deterministic static-mesh GLB compression (`sprue_compress`):
   * - `analyze`: dry-run mesh reduction estimate (zero writes)
   * - `apply`: merges static non-jointed, non-reel-animated leaf meshes per material (<50 ms)
   * - `mute` / `unmute`: toggle per-scene slow-viewport compression reminders so user can finish sculpting slowly
   */
  async compress(input) {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const mismatch = this.checkExpectedScene(input.expectedScene);
      if (mismatch) return mismatch;
      if (input.action === "mute" || input.action === "unmute") {
        const muted = input.action === "mute";
        await store.updateCompressionMeta({ compressMuted: muted });
        return {
          ok: true,
          action: input.action,
          activeScene: this.modelId,
          compressMuted: muted,
          note: muted ? `Compression advisories muted for "${this.modelId}" \u2014 you can work slowly while finishing this scene.` : `Compression advisories re-enabled for "${this.modelId}".`
        };
      }
      const glb = await store.readBuild();
      if (!glb) {
        return { ok: false, activeScene: this.modelId, stage: "store", error: "no compiled asset.glb to compress yet" };
      }
      const protectedNames = await this.collectReelProtectedNames(store.dir);
      if (Array.isArray(input.keepNames)) {
        for (const n of input.keepNames) {
          if (typeof n === "string" && n.trim()) protectedNames.add(n.trim());
        }
      }
      const meta = await store.meta();
      if (input.action === "analyze") {
        const report = analyzeGlbCompression(glb, { protectedNames });
        const advisory = evaluateCompressionAdvisory(report.totalMeshNodes, {
          muted: meta.compressMuted,
          buildCounter: meta.compressBuildCounter ?? 1
        });
        return {
          ok: true,
          action: "analyze",
          activeScene: this.modelId,
          ...report,
          protectedReelNames: [...protectedNames].slice(0, 40),
          compressMuted: Boolean(meta.compressMuted),
          advisory
        };
      }
      let preAliases = null;
      try {
        const preSummary = (this.deps.parseGlbSummary ?? parseGlbSummary)(glb);
        const prog = await store.loadProgram();
        const preHints = prog ? buildPartLocationHints(
          prog.source,
          preSummary.parts.map((p) => p.name)
        ) : {};
        const map = {};
        for (const p of preSummary.parts) {
          if (p.name.startsWith("__static_merged_")) continue;
          const hint = preHints[p.name];
          map[p.name] = {
            ...hint?.defName ? { def: hint.defName } : {},
            ...typeof hint?.lineStart === "number" ? { lineStart: hint.lineStart } : {},
            ...typeof hint?.lineEnd === "number" ? { lineEnd: hint.lineEnd } : {},
            bboxMm: p.bboxMm
          };
        }
        if (Object.keys(map).length > 0) preAliases = map;
      } catch {
        preAliases = null;
      }
      const res = compressGlbStaticMeshes(glb, { protectedNames });
      if (res.changed) {
        await store.writeBuildFile("asset.glb", res.glb);
        if (preAliases) {
          await writeFile4(join5(store.buildDir, "aliases.json"), JSON.stringify(preAliases), "utf8").catch(() => void 0);
        }
        this.glbSummaryCache = null;
        await store.updateCompressionMeta({
          lastCompression: {
            at: (/* @__PURE__ */ new Date()).toISOString(),
            fromMeshes: res.totalMeshNodes,
            toMeshes: res.estimatedMeshNodesAfter,
            mergedBuckets: res.mergedBuckets
          }
        });
      }
      return {
        ok: true,
        action: "apply",
        activeScene: this.modelId,
        changed: res.changed,
        elapsedMs: res.elapsedMs,
        fromMeshes: res.totalMeshNodes,
        toMeshes: res.estimatedMeshNodesAfter,
        protectedMeshNodes: res.protectedMeshNodes,
        mergedBuckets: res.mergedBuckets,
        meshReduction: res.meshReduction,
        reductionPct: res.reductionPct,
        programUntouched: true
      };
    });
  }
  // ----------------------------------------------------------- read / patch
  async readPart(part) {
    const store = await this.ensure();
    const current = await store.loadProgram();
    if (!current) return { ok: false, activeScene: this.modelId, error: "no program yet \u2014 call sprue_patch_part (whole program) or sprue_generate first" };
    const defined = listParts(current.source);
    if (!part) {
      return {
        ok: true,
        activeScene: this.modelId,
        rev: current.rev,
        source: current.source,
        parts: defined,
        partHints: buildPartLocationHints(current.source)
      };
    }
    const ctx = resolvePartContext(current.source, part);
    if (ctx === null) {
      return {
        ok: false,
        activeScene: this.modelId,
        rev: current.rev,
        error: `part "${part}" not found; defined: ${defined.join(", ") || "(none)"}`
      };
    }
    return {
      ok: true,
      activeScene: this.modelId,
      rev: current.rev,
      part: ctx.partName,
      resolvedName: ctx.resolvedName,
      defName: ctx.defName,
      matchedBy: ctx.matchedBy,
      ...ctx.verb ? { verb: ctx.verb } : {},
      source: ctx.defSource,
      snippet: ctx.snippet,
      lineStart: ctx.lineStart,
      lineEnd: ctx.lineEnd,
      defLineStart: ctx.defLineStart,
      defLineEnd: ctx.defLineEnd,
      parts: defined
    };
  }
  checkExpectedScene(expectedScene) {
    const exp = expectedScene?.trim();
    if (exp && exp !== this.modelId) {
      return {
        ok: false,
        activeScene: this.modelId,
        stage: "scene_mismatch",
        error: `active scene is "${this.modelId}" (expected "${exp}") \u2014 re-inspect or call sprue_scene(action="switch", scene="${exp}") before mutating`
      };
    }
    return null;
  }
  async patch(input) {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const mismatch = this.checkExpectedScene(input.expectedScene);
      if (mismatch) return mismatch;
      const current = await store.loadProgram();
      if (!current && input.part) {
        return {
          ok: false,
          activeScene: this.modelId,
          stage: "store",
          error: "no program yet \u2014 call sprue_patch_part with part omitted (whole program) first"
        };
      }
      if (!input.part && !input.replaceWhole && current) {
        const isScratch = /^(?:scratch|probe)(?:$|[_-])/i.test(this.modelId);
        if (!isScratch) {
          const oldDefs = listParts(current.source);
          const newDefs = listParts(input.source);
          if (current.rev >= 2 && oldDefs.length >= 4 && newDefs.length < Math.ceil(oldDefs.length * 0.4)) {
            return {
              ok: false,
              activeScene: this.modelId,
              rev: current.rev,
              stage: "overwrite_guard",
              error: `Refused to overwrite multi-def scene "${this.modelId}" (${oldDefs.length} defs -> ${newDefs.length} defs). Use sprue_scene(action="scratch") for probes, pass part="..." for surgical edits, or pass replaceWhole=true to overwrite intentionally.`
            };
          }
        }
      }
      let next;
      try {
        next = input.part ? patchPartSource(current.source, input.part, input.source, { create: true }) : input.source;
      } catch (err) {
        return { ok: false, activeScene: this.modelId, rev: current?.rev ?? 0, stage: "patch", error: msg(err) };
      }
      const key = programKey(next);
      if (!this.buildCache.get(key)) {
        const t0 = Date.now();
        const pre = await this.compiler.compile(next);
        if (!pre.receipt.ok || !pre.glb) {
          return {
            ok: false,
            activeScene: this.modelId,
            rev: current?.rev ?? 0,
            stage: pre.receipt.stage ?? "build",
            error: pre.receipt.error ?? "build failed (revision unchanged)",
            ...pre.receipt.line !== void 0 ? { line: pre.receipt.line } : {},
            ...pre.receipt.def !== void 0 ? { def: pre.receipt.def } : {},
            buildMs: pre.receipt.ms?.total ?? Date.now() - t0
          };
        }
        this.buildCache.set(key, { glb: pre.glb, parts: pre.parts, totalBboxMm: pre.totalBboxMm });
      }
      const rev = await store.saveProgram(next, input.note ?? (input.part ? `patch:${input.part}` : "patch:full"));
      const out = await this.runBuild(store, rev);
      if (out.ok && input.part && !input.fullParts && Array.isArray(out.parts) && out.parts.length > 8) {
        const low = input.part.trim().toLowerCase();
        const hints = buildPartLocationHints(next, out.parts.map((p) => p.name));
        const ctxResolved = resolvePartContext(next, input.part);
        const targetDef = ctxResolved?.defName?.toLowerCase() ?? low;
        const matched = out.parts.filter((p) => {
          const hDef = hints[p.name]?.def?.toLowerCase();
          return hDef === targetDef || p.name.toLowerCase() === low || p.name.toLowerCase().includes(low);
        });
        if (matched.length > 0 && matched.length < out.parts.length) {
          return {
            ...out,
            partCount: out.parts.length,
            compactMode: true,
            patchedPart: ctxResolved?.defName ?? input.part,
            parts: matched
          };
        }
      }
      return out;
    });
  }
  // ------------------------------------------------------------- undo/save
  async undo() {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const restored = await store.undo();
      if (restored === null) return { ok: false, error: "nothing to undo (at revision 1)" };
      const result = await this.runBuild(store, restored);
      return {
        ok: result.ok,
        activeScene: this.modelId,
        rev: restored,
        ...result.ok ? {} : { stage: result.stage, error: result.error },
        result
      };
    });
  }
  async redo() {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const restored = await store.redo();
      if (restored === null) return { ok: false, error: "nothing to redo" };
      const result = await this.runBuild(store, restored);
      return {
        ok: result.ok,
        activeScene: this.modelId,
        rev: restored,
        ...result.ok ? {} : { stage: result.stage, error: result.error },
        result
      };
    });
  }
  /** List revision history with per-rev defined defs and added/removed def diffs (F8 / 5c). */
  async listRevs() {
    const store = await this.ensure();
    const meta = await store.meta();
    const revs = [];
    let prevDefs = /* @__PURE__ */ new Set();
    for (const h of meta.history) {
      const src = await store.readRev(h.rev);
      const defs = src ? listParts(src) : [];
      const curSet = new Set(defs);
      const addedDefs = defs.filter((d) => !prevDefs.has(d));
      const removedDefs = [...prevDefs].filter((d) => !curSet.has(d));
      revs.push({
        rev: h.rev,
        at: h.at ?? null,
        ...h.note ? { note: h.note } : {},
        defs,
        addedDefs,
        removedDefs
      });
      prevDefs = curSet;
    }
    return {
      ok: true,
      activeScene: this.modelId,
      currentRev: meta.rev,
      count: revs.length,
      revs
    };
  }
  /** Restore a specific revision as a new monotonic rev and rebuild it (5c stepper backend). */
  async restoreRev(targetRev) {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const revNum = Math.trunc(targetRev);
      if (!Number.isFinite(revNum) || revNum < 1) {
        return { ok: false, activeScene: this.modelId, stage: "store", error: `invalid rev "${targetRev}"` };
      }
      const existing = await store.readRev(revNum);
      if (existing === null) {
        return { ok: false, activeScene: this.modelId, stage: "store", error: `revision ${revNum} not found` };
      }
      const nextRev = await store.restoreRev(revNum);
      const result = await this.runBuild(store, nextRev);
      return { ok: result.ok, activeScene: this.modelId, restoredFrom: revNum, rev: nextRev, result };
    });
  }
  async save(note) {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const current = await store.loadProgram();
      if (!current) return { ok: false, error: "no program yet \u2014 call sprue_generate first" };
      const rev = await store.saveProgram(current.source, note ?? "checkpoint");
      return { ok: true, rev };
    });
  }
  async load() {
    const store = await this.ensure();
    const current = await store.loadProgram();
    if (!current) return { ok: false, error: "no program yet \u2014 call sprue_generate first" };
    return { ok: true, source: current.source, rev: current.rev };
  }
  /**
   * Delete a stored model (program, revision history, build, stills) under
   * storeDir. Destructive and irreversible. Removing the ACTIVE model also
   * drops the in-memory build/summary caches, so a regenerated design never
   * serves stale bytes. Ids are validated by ProgramStore (no traversal).
   */
  async remove(modelId) {
    return this.withWriteLock(async () => {
      const id = modelId ?? this.modelId;
      let store;
      try {
        store = new ProgramStore(this.cfg.storeDir, id);
      } catch (err) {
        return { ok: false, stage: "store", error: msg(err) };
      }
      let isDir = false;
      try {
        isDir = (await stat2(store.dir)).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) {
        return { ok: false, stage: "store", error: `no model "${id}" in ${this.cfg.storeDir}` };
      }
      let rev = 0;
      try {
        rev = (await store.meta()).rev;
      } catch {
      }
      await rm3(store.dir, { recursive: true, force: true });
      if (id === this.modelId) {
        this.store = null;
        this.glbSummaryCache = null;
        this.partHintsCache = null;
        this.buildCache.clear();
        this.pilotShots = { rev: -1, count: 0 };
      }
      return { ok: true, modelId: id, dir: store.dir, rev };
    });
  }
  // ------------------------------------------------------ scene lifecycle
  /** List all named scenes under storeDir + which one is active. */
  async listScenes() {
    await this.ensure();
    const scenes = [];
    try {
      const entries = await readdir2(this.cfg.storeDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith(".") || ent.name === "runtime") continue;
        let s;
        try {
          s = new ProgramStore(this.cfg.storeDir, ent.name);
        } catch {
          continue;
        }
        try {
          const meta = await s.meta();
          const hasBuild = await s.hasBuildFile("asset.glb") || await s.hasBuildFile("asset.stl");
          let reelCount = 0;
          const reelsDir = join5(s.dir, "reels");
          if (existsSync3(reelsDir)) {
            try {
              const rEntries = await readdir2(reelsDir, { withFileTypes: true });
              reelCount = rEntries.filter((e) => e.isFile() && e.name.endsWith(".json") && e.name !== "active.json").length;
            } catch {
            }
          }
          scenes.push({ id: ent.name, rev: meta.rev, hasBuild, reelCount, updatedAt: meta.updatedAt ?? null });
        } catch {
          scenes.push({ id: ent.name, rev: 0, hasBuild: false, reelCount: 0, updatedAt: null });
        }
      }
    } catch {
    }
    if (!scenes.some((s) => s.id === this.modelId)) {
      scenes.push({ id: this.modelId, rev: 0, hasBuild: false, reelCount: 0, updatedAt: null });
    }
    scenes.sort((a, b) => a.id.localeCompare(b.id));
    return { ok: true, activeScene: this.modelId, count: scenes.length, scenes };
  }
  /** Switch the active scene to an existing or named scene slot. */
  async switchScene(sceneId) {
    return this.withWriteLock(async () => {
      const id = sceneId.trim();
      let target;
      try {
        target = new ProgramStore(this.cfg.storeDir, id);
      } catch (err) {
        return { ok: false, stage: "store", error: msg(err) };
      }
      await target.init();
      this.modelId = id;
      this.activeLoadPromise = Promise.resolve();
      this.resetActiveCaches();
      this.store = target;
      await this.persistActiveScene(id);
      const meta = await target.meta();
      const hasBuild = await target.hasBuildFile("asset.glb") || await target.hasBuildFile("asset.stl");
      return { ok: true, activeScene: id, rev: meta.rev, hasBuild };
    });
  }
  /** Open or reuse a scratch scene (`scratch` or `scratch_<slug>`) for safe axis/geometry probes without risking live scenes. */
  async scratchScene(slug) {
    const raw = slug?.trim();
    const id = raw ? /^(?:scratch|probe)(?:$|[_-])/i.test(raw) ? raw : `scratch_${raw}` : "scratch";
    return this.switchScene(id);
  }
  /** Create a fresh empty scene and make it active (fails if non-empty scene already exists). */
  async newScene(sceneId) {
    return this.withWriteLock(async () => {
      const id = sceneId.trim();
      let target;
      try {
        target = new ProgramStore(this.cfg.storeDir, id);
      } catch (err) {
        return { ok: false, stage: "store", error: msg(err) };
      }
      const existingProg = await target.loadProgram();
      const existingBuild = await target.hasBuildFile("asset.glb") || await target.hasBuildFile("asset.stl");
      if (existingProg || existingBuild) {
        return {
          ok: false,
          stage: "store",
          error: `scene "${id}" already exists \u2014 use switch to open it or choose a different name`
        };
      }
      await target.init();
      this.modelId = id;
      this.activeLoadPromise = Promise.resolve();
      this.resetActiveCaches();
      this.store = target;
      await this.persistActiveScene(id);
      return { ok: true, activeScene: id, rev: 0, hasBuild: false };
    });
  }
  /**
   * Snapshot the current scene under a target scene name.
   * Rejects an existing destination scene by default unless `overwrite: true`.
   * Stages into a sibling temp dir and atomically renames into place.
   * Defaults to snapshot-and-stay (`switchTo: false`) so subsequent patches
   * never silently overwrite the snapshot.
   */
  async saveSceneAs(sceneId, note, opts) {
    return this.withWriteLock(async () => {
      const curStore = await this.ensure();
      const mismatch = this.checkExpectedScene(opts?.expectedScene);
      if (mismatch) return mismatch;
      const fromScene = this.modelId;
      const id = sceneId.trim();
      let target;
      try {
        target = new ProgramStore(this.cfg.storeDir, id);
      } catch (err) {
        return { ok: false, activeScene: this.modelId, stage: "store", error: msg(err) };
      }
      if (id === fromScene) {
        return {
          ok: false,
          activeScene: this.modelId,
          stage: "store",
          error: `cannot save_as onto the active scene "${id}" itself \u2014 choose a different target name`
        };
      }
      const dstExists = existsSync3(target.dir);
      if (dstExists && opts?.overwrite !== true) {
        return {
          ok: false,
          activeScene: this.modelId,
          stage: "store",
          error: `destination scene "${id}" already exists \u2014 choose a different name or pass overwrite: true to replace it`
        };
      }
      const current = await curStore.loadProgram();
      const srcHasGlb = await curStore.hasBuildFile("asset.glb");
      const srcHasStl = !srcHasGlb && await curStore.hasBuildFile("asset.stl");
      if (!current && !srcHasGlb && !srcHasStl) {
        return { ok: false, activeScene: this.modelId, stage: "store", error: "no active program to save \u2014 craft or load a scene first" };
      }
      const rand = Math.random().toString(36).slice(2, 10);
      const stageDir = join5(this.cfg.storeDir, `.tmp-saveas-${id}-${Date.now()}-${rand}`);
      let hasGlb = false;
      let hasStl = false;
      let reelsCopied = 0;
      let skydomesCopied = 0;
      const rev = current ? 1 : 0;
      try {
        await mkdir3(join5(stageDir, "revs"), { recursive: true });
        await mkdir3(join5(stageDir, "build"), { recursive: true });
        await mkdir3(join5(stageDir, "stills"), { recursive: true });
        const now = (/* @__PURE__ */ new Date()).toISOString();
        const srcMeta = await curStore.meta().catch(() => null);
        if (current) {
          await writeFile4(join5(stageDir, "program.py"), current.source, "utf8");
          await writeFile4(join5(stageDir, "revs", "rev-001.py"), current.source, "utf8");
          const snapMeta = {
            id,
            createdAt: now,
            updatedAt: now,
            rev: 1,
            head: 1,
            undoStack: [],
            redoStack: [],
            history: [{ rev: 1, at: now, note: note ?? `saved from ${fromScene}` }],
            ...srcMeta?.compressMuted !== void 0 ? { compressMuted: srcMeta.compressMuted } : {},
            ...srcMeta?.lastCompression !== void 0 ? { lastCompression: srcMeta.lastCompression } : {}
          };
          await writeFile4(join5(stageDir, "meta.json"), JSON.stringify(snapMeta, null, 2), "utf8");
        } else {
          const snapMeta = {
            id,
            createdAt: now,
            updatedAt: now,
            rev: 0,
            history: []
          };
          await writeFile4(join5(stageDir, "meta.json"), JSON.stringify(snapMeta, null, 2), "utf8");
        }
        const linkOrCopyBuild = async (name2) => {
          const src = join5(curStore.buildDir, name2);
          if (!existsSync3(src)) return false;
          const dst = join5(stageDir, "build", name2);
          try {
            await link2(src, dst);
            return true;
          } catch {
            await copyFile(src, dst);
            return true;
          }
        };
        hasGlb = await linkOrCopyBuild("asset.glb");
        hasStl = !hasGlb ? await linkOrCopyBuild("asset.stl") : false;
        for (const metaBuildFile of ["origin.json", "aliases.json"]) {
          const src = join5(curStore.buildDir, metaBuildFile);
          if (existsSync3(src)) {
            await copyFile(src, join5(stageDir, "build", metaBuildFile));
          }
        }
        const srcReelsDir = join5(curStore.dir, "reels");
        if (existsSync3(srcReelsDir)) {
          const dstReelsDir = join5(stageDir, "reels");
          await mkdir3(dstReelsDir, { recursive: true });
          const srcSkyPrefix = join5(curStore.dir, "reels", "skydomes");
          const dstSkyPrefix = join5(target.dir, "reels", "skydomes");
          if (existsSync3(srcSkyPrefix)) {
            const skyEntries = await readdir2(srcSkyPrefix, { withFileTypes: true });
            const skyFiles = skyEntries.filter((e) => e.isFile());
            if (skyFiles.length > 0) {
              const stageSkyDir = join5(dstReelsDir, "skydomes");
              await mkdir3(stageSkyDir, { recursive: true });
              for (const sf of skyFiles) {
                await copyFile(join5(srcSkyPrefix, sf.name), join5(stageSkyDir, sf.name));
                skydomesCopied++;
              }
            }
          }
          const entries = await readdir2(srcReelsDir, { withFileTypes: true });
          for (const f of entries) {
            if (!f.isFile() || !f.name.endsWith(".json")) continue;
            const raw = await readFile4(join5(srcReelsDir, f.name), "utf8");
            let outText = raw;
            try {
              const parsed = JSON.parse(raw);
              const rewritten = rewriteSkydomePaths(parsed, srcSkyPrefix, dstSkyPrefix);
              outText = JSON.stringify(rewritten, null, 2);
            } catch {
              outText = raw.split(srcSkyPrefix).join(dstSkyPrefix);
            }
            await writeFile4(join5(dstReelsDir, f.name), outText, "utf8");
            if (f.name !== "active.json" && f.name !== "background.json") reelsCopied++;
          }
        }
        if (dstExists) {
          const oldBackup = join5(this.cfg.storeDir, `.tmp-saveas-old-${id}-${Date.now()}-${rand}`);
          await rename2(target.dir, oldBackup);
          try {
            await rename2(stageDir, target.dir);
          } catch (err) {
            await rename2(oldBackup, target.dir).catch(() => void 0);
            throw err;
          }
          await rm3(oldBackup, { recursive: true, force: true }).catch(() => void 0);
        } else {
          await rename2(stageDir, target.dir);
        }
      } catch (err) {
        await rm3(stageDir, { recursive: true, force: true }).catch(() => void 0);
        return { ok: false, activeScene: this.modelId, stage: "store", error: msg(err) };
      }
      const switched = opts?.switchTo === true;
      if (switched) {
        this.modelId = id;
        this.activeLoadPromise = Promise.resolve();
        this.resetActiveCaches();
        this.store = target;
        await this.persistActiveScene(id);
      }
      return {
        ok: true,
        fromScene,
        savedScene: id,
        activeScene: this.modelId,
        switched,
        rev,
        hasBuild: Boolean(hasGlb || hasStl),
        reelsCopied,
        skydomesCopied
      };
    });
  }
  /**
   * Storage telemetry for `<storeDir>`: reports scene count, total bytes,
   * regenerable cache bytes (GLB/STL builds + PNG stills), source bytes
   * (`program.py` + `revs/`), and the 5 largest scenes.
   */
  async storageStats() {
    let entries;
    try {
      entries = await readdir2(this.cfg.storeDir, { withFileTypes: true });
    } catch {
      return { sceneCount: 0, totalBytes: 0, buildBytes: 0, stillsBytes: 0, sourceBytes: 0, topScenes: [] };
    }
    let sceneCount = 0;
    let totalBytes = 0;
    let buildBytes = 0;
    let stillsBytes = 0;
    let sourceBytes = 0;
    const perScene = [];
    const sumDir = async (dir) => {
      let acc = 0;
      try {
        const items = await readdir2(dir, { withFileTypes: true });
        for (const it of items) {
          if (!it.isFile()) continue;
          try {
            acc += (await stat2(join5(dir, it.name))).size;
          } catch {
          }
        }
      } catch {
      }
      return acc;
    };
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
      sceneCount++;
      const dir = join5(this.cfg.storeDir, ent.name);
      const b = await sumDir(join5(dir, "build"));
      const s = await sumDir(join5(dir, "stills"));
      const r = await sumDir(join5(dir, "revs"));
      let rootSz = 0;
      for (const f of ["program.py", "meta.json"]) {
        try {
          rootSz += (await stat2(join5(dir, f))).size;
        } catch {
        }
      }
      const tot = b + s + r + rootSz;
      buildBytes += b;
      stillsBytes += s;
      sourceBytes += r + rootSz;
      totalBytes += tot;
      perScene.push({ id: ent.name, totalBytes: tot, buildBytes: b });
    }
    perScene.sort((a, b) => b.totalBytes - a.totalBytes);
    return {
      sceneCount,
      totalBytes,
      buildBytes,
      stillsBytes,
      sourceBytes,
      topScenes: perScene.slice(0, 5)
    };
  }
  /**
   * Proven-generated `.dsh` leaf cache hygiene (S1): removes regenerable
   * `build/*` and `stills/*` ONLY from INACTIVE scenes older than
   * `olderThanDays` (default 3) where `build/origin.json` proves
   * `origin === 'generated'` AND `program.py` exists. Imported or unverified
   * builds are NEVER deleted and are counted in `skippedImported`.
   */
  async sweepBuildCache(opts) {
    return this.withWriteLock(async () => {
      await this.ensure();
      const olderThanDays = typeof opts?.olderThanDays === "number" && Number.isFinite(opts.olderThanDays) && opts.olderThanDays >= 0 ? opts.olderThanDays : 3;
      const dryRun = opts?.dryRun === true;
      const cutoffMs = Date.now() - olderThanDays * 864e5;
      let entries;
      try {
        entries = await readdir2(this.cfg.storeDir, { withFileTypes: true });
      } catch {
        return {
          ok: true,
          activeScene: this.modelId,
          sweptScenes: 0,
          skippedImported: 0,
          freedBytes: 0,
          dryRun
        };
      }
      let sweptScenes = 0;
      let skippedImported = 0;
      let freedBytes = 0;
      const sweptIds = [];
      const skippedIds = [];
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith(".") || ent.name === this.modelId) continue;
        const dir = join5(this.cfg.storeDir, ent.name);
        let updatedMs = 0;
        try {
          const meta = JSON.parse(await readFile4(join5(dir, "meta.json"), "utf8"));
          const parsed = Date.parse(meta.updatedAt ?? "");
          updatedMs = Number.isFinite(parsed) ? parsed : (await stat2(dir)).mtimeMs;
        } catch {
          try {
            updatedMs = (await stat2(dir)).mtimeMs;
          } catch {
            continue;
          }
        }
        if (olderThanDays > 0 && updatedMs > cutoffMs) continue;
        let isProvenGenerated = false;
        try {
          const progStat = await stat2(join5(dir, "program.py"));
          if (progStat.isFile() && progStat.size > 0) {
            const originRaw = await readFile4(join5(dir, "build", "origin.json"), "utf8");
            const originParsed = JSON.parse(originRaw);
            if (originParsed?.origin === "generated") {
              isProvenGenerated = true;
            }
          }
        } catch {
          isProvenGenerated = false;
        }
        if (!isProvenGenerated) {
          let hasBuildFiles = false;
          try {
            const bFiles = await readdir2(join5(dir, "build"), { withFileTypes: true });
            hasBuildFiles = bFiles.some((f) => f.isFile());
          } catch {
            hasBuildFiles = false;
          }
          if (hasBuildFiles) {
            skippedImported++;
            skippedIds.push(ent.name);
          }
          continue;
        }
        let sceneFreed = 0;
        for (const sub of ["build", "stills"]) {
          const subDir = join5(dir, sub);
          let files;
          try {
            files = await readdir2(subDir, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const f of files) {
            if (!f.isFile()) continue;
            const p = join5(subDir, f.name);
            try {
              const sz = (await stat2(p)).size;
              if (!dryRun) await rm3(p, { force: true });
              sceneFreed += sz;
            } catch {
            }
          }
        }
        if (sceneFreed > 0) {
          sweptScenes++;
          freedBytes += sceneFreed;
          sweptIds.push(ent.name);
        }
      }
      return {
        ok: true,
        activeScene: this.modelId,
        olderThanDays,
        dryRun,
        sweptScenes,
        skippedImported,
        freedBytes,
        freedMb: +(freedBytes / (1024 * 1024)).toFixed(2),
        sweptIds: sweptIds.slice(0, 20),
        skippedIds: skippedIds.slice(0, 20)
      };
    });
  }
  /**
   * Clear the active scene stage by moving the existing scene directory into
   * recoverable `<storeDir>/.trash/<scene>-<timestamp>` (S1) and creating a
   * fresh empty scene directory while keeping the scene active.
   */
  async clearScene(opts) {
    return this.withWriteLock(async () => {
      const store = await this.ensure();
      const mismatch = this.checkExpectedScene(opts?.expectedScene);
      if (mismatch) return mismatch;
      let trashedTo = null;
      if (existsSync3(store.dir)) {
        const trashRoot = join5(this.cfg.storeDir, ".trash");
        await mkdir3(trashRoot, { recursive: true });
        const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
        trashedTo = join5(trashRoot, `${this.modelId}-${stamp}-${++serviceTmpSeq}`);
        await rename2(store.dir, trashedTo);
      }
      this.resetActiveCaches();
      const fresh = new ProgramStore(this.cfg.storeDir, this.modelId);
      await fresh.init();
      this.store = fresh;
      return {
        ok: true,
        activeScene: this.modelId,
        rev: 0,
        hasBuild: false,
        ...trashedTo ? { trashedTo } : {}
      };
    });
  }
  // ------------------------------------------------------ import / export
  async importMesh(input) {
    return this.withWriteLock(() => this.importMeshLocked(input));
  }
  async importMeshLocked(input) {
    const store = await this.ensure();
    const ext = (input.name.match(/\.(glb|stl)$/i)?.[1] ?? "").toLowerCase();
    if (!ext) return { ok: false, stage: "upload", error: "unsupported format \u2014 upload .glb or .stl" };
    if (input.data.byteLength === 0) return { ok: false, stage: "upload", error: "empty upload" };
    if (input.data.byteLength > this.cfg.maxUploadBytes) {
      return { ok: false, stage: "upload", error: `upload exceeds ${this.cfg.maxUploadBytes} bytes` };
    }
    if (ext === "glb") {
      const view = new DataView(input.data.buffer, input.data.byteOffset, Math.min(4, input.data.byteLength));
      if (input.data.byteLength < 12 || view.getUint32(0, true) !== GLB_MAGIC2) {
        return { ok: false, stage: "upload", error: "not a GLB (bad magic)" };
      }
    }
    await store.writeBuildFile(`asset.${ext}`, input.data);
    await writeBuildOrigin(store, {
      origin: "imported",
      importedAt: (/* @__PURE__ */ new Date()).toISOString(),
      filename: input.name
    });
    await store.removeBuildFile(ext === "glb" ? "asset.stl" : "asset.glb");
    let stills = [];
    let renderError;
    try {
      const views = await this.compiler.renderViews(join5(store.buildDir, `asset.${ext}`), store.stillsDir, {
        timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 18e4)
      });
      if (views.ok) stills = views.views ?? [];
      else renderError = views.error ?? `render failed (${views.stage})`;
    } catch (err) {
      this.deps.observer?.record("import.render", err);
      renderError = msg(err);
    }
    let parts = [];
    if (ext === "glb") {
      try {
        parts = parseGlbSummary(input.data).parts;
      } catch {
      }
    }
    return {
      ok: true,
      kind: ext,
      bytes: input.data.byteLength,
      parts,
      stills,
      ...renderError !== void 0 ? { renderError } : {}
    };
  }
  async exportMesh(format, name2 = "model") {
    const store = await this.ensure();
    const safe = name2.replace(/[^A-Za-z0-9._-]/g, "_") || "model";
    mkdirSync(this.cfg.exportDir, { recursive: true });
    if (format === "urdf") {
      return { ok: false, error: "URDF export is not available in v0.1 (Dust contract uses joints=false)" };
    }
    const hasGlb = await store.hasBuildFile("asset.glb");
    const hasStl = await store.hasBuildFile("asset.stl");
    if (!hasGlb && !hasStl) return { ok: false, error: "no build yet \u2014 call sprue_generate first" };
    const inputName = hasGlb ? "asset.glb" : "asset.stl";
    const inputPath = join5(store.buildDir, inputName);
    if (format === "glb") {
      const data = await store.readBuildFile("asset.glb");
      if (!data) return { ok: false, error: "no GLB build yet" };
      const out = join5(this.cfg.exportDir, `${safe}.glb`);
      writeFileSync(out, data);
      return { ok: true, format, path: out, bytes: data.byteLength };
    }
    if (format === "stl" || format === "obj") {
      const out = join5(this.cfg.exportDir, `${safe}.${format}`);
      const receipt = await this.compiler.exportMesh(inputPath, out, format);
      if (!receipt.ok) return { ok: false, stage: receipt.stage, error: receipt.error ?? "export failed" };
      return { ok: true, format, path: out, bytes: receipt.bytes ?? null };
    }
    if (format === "png") {
      const views = await this.compiler.renderViews(inputPath, this.cfg.exportDir, {
        timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 18e4)
      });
      if (!views.ok) return { ok: false, stage: views.stage, error: views.error ?? "render failed" };
      return { ok: true, format, paths: views.views ?? [] };
    }
    return { ok: false, error: `unknown format "${format}" (glb | stl | obj | png)` };
  }
  /**
   * M3 clean HTTP export: compile/render into an ephemeral temp dir and return
   * raw bytes so browser `Export…` clicks never pollute `<cwd>/sprue-exports/`.
   */
  async exportMeshBytes(format, name2 = "model") {
    const store = await this.ensure();
    const safe = name2.replace(/[^A-Za-z0-9._-]/g, "_") || "model";
    if (format === "urdf") {
      return { ok: false, error: "URDF export is not available in v0.1 (Dust contract uses joints=false)" };
    }
    const hasGlb = await store.hasBuildFile("asset.glb");
    const hasStl = await store.hasBuildFile("asset.stl");
    if (!hasGlb && !hasStl) return { ok: false, stage: "store", error: "no build yet \u2014 build a model first" };
    if (format === "glb") {
      const data = await store.readBuildFile("asset.glb");
      if (!data) return { ok: false, stage: "store", error: "no GLB build yet" };
      return { ok: true, format, filename: `${safe}.glb`, contentType: "model/gltf-binary", data };
    }
    const inputName = hasGlb ? "asset.glb" : "asset.stl";
    const inputPath = join5(store.buildDir, inputName);
    const tmpDir = await mkdtemp2(join5(tmpdir2(), "sprue-http-export-"));
    try {
      if (format === "stl" || format === "obj") {
        const out = join5(tmpDir, `${safe}.${format}`);
        const receipt = await this.compiler.exportMesh(inputPath, out, format);
        if (!receipt.ok) return { ok: false, stage: receipt.stage, error: receipt.error ?? "export failed" };
        const data = new Uint8Array(await readFile4(out));
        return {
          ok: true,
          format,
          filename: `${safe}.${format}`,
          contentType: format === "stl" ? "model/stl" : "text/plain; charset=utf-8",
          data
        };
      }
      if (format === "png") {
        const views = await this.compiler.renderViews(inputPath, tmpDir, {
          timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 18e4)
        });
        if (!views.ok || !views.views?.[0]) {
          return { ok: false, stage: views.stage ?? "render", error: views.error ?? "render failed" };
        }
        const data = new Uint8Array(await readFile4(views.views[0]));
        return { ok: true, format, filename: `${safe}-view-A.png`, contentType: "image/png", data };
      }
      return { ok: false, error: `unknown format "${format}" (glb | stl | obj | png)` };
    } finally {
      await rm3(tmpDir, { recursive: true, force: true }).catch(() => void 0);
    }
  }
  /** GLB bytes of the current build (client viewer); null when no glb build. */
  async glbBytes() {
    const store = await this.ensure();
    return store.readBuildFile("asset.glb");
  }
  /** Active build asset bytes (glb or stl) for /api/sprue/asset (M1: STL survives refresh). */
  async assetBytes() {
    const store = await this.ensure();
    const glb = await store.readBuildFile("asset.glb");
    if (glb) return { kind: "glb", data: glb };
    const stl = await store.readBuildFile("asset.stl");
    if (stl) return { kind: "stl", data: stl };
    return null;
  }
};
function createSprueService(cfg, deps = {}) {
  return new SprueService(cfg, deps);
}

// src/host/index.ts
var name = PLUGIN_NAME;
var inject = [];
function renderJson(_args, value) {
  return [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
}
var DEFAULT_VISION_PROVIDERS2 = ["llama-local", "akqui-litellm"];
var DEFAULT_MAX_VISUAL_PER_TURN2 = 2;
function parseDataUrl(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/i.exec(dataUrl.trim());
  if (!m) return null;
  const mediaType = m[1].toLowerCase();
  return { mediaType, bytes: Uint8Array.from(Buffer.from(m[2], "base64")) };
}
function getOptionalCtxService(ctx, key) {
  try {
    if (typeof ctx?.get === "function") return ctx.get(key);
  } catch {
  }
  try {
    return ctx?.[key];
  } catch {
    return void 0;
  }
}
function attachSessionTurnTracker(ctx, sessionTurns) {
  if (typeof ctx?.on !== "function") return;
  try {
    const dispose = ctx.on(
      "session/event",
      (arg1, arg2) => {
        try {
          const hasTwo = arg2 !== void 0 && arg2 !== null && typeof arg2 === "object";
          const meta = hasTwo ? arg1 : null;
          const ev = hasTwo ? arg2 : arg1;
          if (!ev || ev.type !== "user/message") return;
          const sid = meta?.id ?? meta?.sessionId ?? ev.sessionId ?? ev.data?.sessionId ?? "default";
          sessionTurns.set(sid, (sessionTurns.get(sid) ?? 0) + 1);
          if (sessionTurns.size > 128) {
            const first = sessionTurns.keys().next().value;
            if (first) sessionTurns.delete(first);
          }
        } catch {
        }
      },
      { global: true }
    );
    if (typeof dispose === "function" && typeof ctx?.effect === "function") {
      ctx.effect(() => dispose);
    }
  } catch {
  }
}
async function resolveNativeVisionGate(ctx, exec, allowedProviders, turnCounts, maxPerTurn, sessionTurns, allowedModels = []) {
  const attachments = getOptionalCtxService(ctx, "attachments");
  if (!attachments || typeof attachments.saveImage !== "function") {
    return { allowed: false, reason: "attachment service not mounted" };
  }
  const routed = exec?.agent?.session?.requestHeader?.()?.config;
  const provider = routed?.provider ?? exec?.agent?.options?.provider;
  const model = routed?.model ?? exec?.agent?.options?.model;
  const modelAllowed = Boolean(model) && allowedModels.some((entry) => {
    const e = entry.trim().toLowerCase();
    const m = model.trim().toLowerCase();
    const pm = provider ? `${provider.trim().toLowerCase()}/${m}` : m;
    return e === m || e === pm;
  });
  if (provider && !allowedProviders.includes(provider) && !modelAllowed) {
    return {
      allowed: false,
      reason: `native vision disabled for provider "${provider}" (allowed: ${allowedProviders.join(", ")})`
    };
  }
  const llm = getOptionalCtxService(ctx, "llm");
  if (provider && model && llm && typeof llm.resolveModelInfo === "function") {
    try {
      const info = await llm.resolveModelInfo(provider, model, exec?.signal);
      if (!Array.isArray(info?.inputModalities) || !info.inputModalities.includes("image")) {
        return { allowed: false, reason: `model "${model}" does not declare image input` };
      }
    } catch {
      return { allowed: false, reason: `could not verify image capability for "${provider}/${model}"` };
    }
  }
  const sessionId = exec?.agent?.session?.id ?? "default";
  const turnNum = exec?.turnIndex ?? exec?.agent?.session?.turn ?? exec?.turn ?? sessionTurns?.get(sessionId) ?? 0;
  const turnKey = `${sessionId}:t${turnNum}`;
  const used = turnCounts.get(turnKey) ?? 0;
  if (used >= maxPerTurn) {
    return {
      allowed: false,
      reason: `per-turn visual preview cap reached (${maxPerTurn}/${maxPerTurn}) \u2014 mutate or ask the operator before inspecting again`
    };
  }
  return { allowed: true, attachments, turnKey };
}
function renderPreviewOutput(_args, value) {
  if (!value || typeof value !== "object") return renderJson(_args, value);
  const { image, imageDataUrl: _drop, ...rest } = value;
  const blocks = [{ type: "text", text: JSON.stringify(rest) }];
  if (image && typeof image === "object" && typeof image.attachmentId === "string") {
    blocks.push({ type: "image", attachment: image });
  }
  return blocks;
}
function msg2(err) {
  return err instanceof Error ? err.message : String(err);
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.end(body);
}
function readBody(req, limit) {
  return new Promise((resolve2, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error(`body exceeds ${limit} bytes`));
        try {
          req.destroy();
        } catch {
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve2(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
async function readJsonBody(req, limit = 1024 * 1024) {
  const buf = await readBody(req, limit);
  if (buf.length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch {
    const err = new Error("invalid JSON body");
    err.status = 400;
    throw err;
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}
var SPRUE_TOOL_CATALOGS = {
  draft: ["sprue_api", "sprue_generate", "sprue_build", "sprue_inspect", "sprue_read_part", "sprue_patch_part", "sprue_compress"],
  store: ["sprue_scene", "sprue_save", "sprue_load", "sprue_import", "sprue_export", "sprue_remove"],
  pilot: ["sprue_preview", "sprue_pilot", "sprue_health"]
};
var STUDIO_MODE_HIDDEN_TOOLS = /* @__PURE__ */ new Set(["sprue_save", "sprue_load", "sprue_remove"]);
var EMPTY_OBJECT_SCHEMA = { type: "object", additionalProperties: false, properties: {} };
function strOpt(v) {
  return typeof v === "string" && v.trim().length > 0 ? v : void 0;
}
function intOpt(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : void 0;
}
function buildToolDefs(service, observer, ctx, visionProviders = DEFAULT_VISION_PROVIDERS2, maxVisualPerTurn = DEFAULT_MAX_VISUAL_PER_TURN2, visionModels = []) {
  const guard = async (where, run) => {
    try {
      return await run();
    } catch (err) {
      observer.record(where, err);
      return { ok: false, error: msg2(err) };
    }
  };
  const visualTurnCounts = /* @__PURE__ */ new Map();
  const sessionTurns = /* @__PURE__ */ new Map();
  attachSessionTurnTracker(ctx, sessionTurns);
  return [
    // ── Catalog 1: [sprue · draft] — Draft & Edit (single-model program lifecycle) ──
    {
      name: "sprue_api",
      description: "[sprue \xB7 draft] Read-only Sand3D 1.7.0 API quick-reference (exact signatures, diameter conventions, material presets, light lux/lm rules, face names, displace/waves meta-patterns, and common gotchas). Call before guessing any Sand3D verb or kwarg.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          topic: {
            type: "string",
            enum: [...SPRUE_API_TOPICS],
            description: 'Reference topic to return (default "all"). Use a specific topic for compact output: primitives, placement, materials, lights, joints, terrain, water, gotchas.'
          }
        }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_api", async () => getSprueApiRef(strOpt(args.topic)))
    },
    {
      name: "sprue_generate",
      description: "[sprue \xB7 draft] Draft or context-redraft a parametric 3D model via the pluggable draft_provider \u2192 sand3d program.py \u2192 sidecar build. Use sprue_* tools only (never read workspace source or .dsh/sprue files). Pass contextPart (+ optional editInstruction) to re-draft one named sub-assembly while keeping the rest of program.py intact. Returns revision, named parts, and world bbox in mm (z-up).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          prompt: { type: "string", description: "Text description of the model or change to draft." },
          images: {
            type: "array",
            items: { type: "string" },
            description: "Optional reference images as data: URLs (vision input, max 4)."
          },
          largestDimension: {
            type: "integer",
            description: "Optional size constraint in mm (mutually exclusive with bbox)."
          },
          bbox: {
            type: "object",
            description: "Optional bounding box in mm (mutually exclusive with largestDimension).",
            additionalProperties: false,
            properties: {
              min: { type: "array", items: { type: "integer" } },
              max: { type: "array", items: { type: "integer" } }
            }
          },
          maxTokens: { type: "integer", description: "Draft completion cap (default from config)." },
          contextPart: {
            type: "string",
            description: "Optional GLB node name (from @part:...) or def name to send as current-source context for targeted sub-assembly re-drafting."
          },
          editInstruction: {
            type: "string",
            description: "Optional targeted edit instruction applied alongside contextPart (e.g. from @face:/@patch chips)."
          },
          shots: {
            type: "integer",
            description: "Optional parallel Best-of-N draft shots (1 = default single slot; 2\u20134 = parallel race when server runs -np N)."
          }
        },
        required: ["prompt"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard(
        "sprue_generate",
        async () => compactBuildForTool(
          await service.generate({
            prompt: strOpt(args.prompt),
            ...Array.isArray(args.images) ? { images: args.images.map(String) } : {},
            ...intOpt(args.largestDimension) !== void 0 ? { largestDimension: intOpt(args.largestDimension) } : {},
            ...args.bbox !== null && typeof args.bbox === "object" ? { bbox: args.bbox } : {},
            ...intOpt(args.maxTokens) !== void 0 ? { maxTokens: intOpt(args.maxTokens) } : {},
            ...strOpt(args.contextPart) !== void 0 ? { contextPart: strOpt(args.contextPart) } : {},
            ...strOpt(args.editInstruction) !== void 0 ? { editInstruction: strOpt(args.editInstruction) } : {},
            ...intOpt(args.shots) !== void 0 ? { shots: intOpt(args.shots) } : {}
          })
        )
      )
    },
    {
      name: "sprue_build",
      description: "[sprue \xB7 draft] Rebuild the current sand3d program via the sidecar (after edits or to refresh the mesh). Returns revision, named parts, and world bbox in mm (z-up).",
      parameters: EMPTY_OBJECT_SCHEMA,
      output: { schema: { type: "object" }, render: renderJson },
      execute: () => guard(
        "sprue_build",
        async () => compactBuildForTool(await service.build())
      )
    },
    {
      name: "sprue_inspect",
      description: "[sprue \xB7 draft] Inspect the active design in one call (no filesystem reads needed): revision, build kind, named GLB parts with world bboxes (mm, z-up), resolved Sand3D z-up joints, total bbox, defined defs, and partHints. Pass optional `part` to filter to one part/def cleanly (~90% smaller output).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          part: {
            type: "string",
            description: "Optional part or def name filter (returns matching parts, joints, and partHints only)."
          }
        }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_inspect", async () => compactBuildForTool(await service.inspect(strOpt(args.part))))
    },
    {
      name: "sprue_read_part",
      description: "[sprue \xB7 draft] Read full program.py or resolve one part by GLB node name (from @part:...) or def name via the Naming Law: returns the enclosing def source, exact verb snippet, and 1-based line range ready for sprue_patch_part.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          part: {
            type: "string",
            description: "Part name (GLB node name from @part:... or top-level def name); omit for the whole program."
          }
        }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_read_part", () => service.readPart(strOpt(args.part)))
    },
    {
      name: "sprue_patch_part",
      description: "[sprue \xB7 draft] Primary Sand3D authoring & surgical edit tool: replace/seed the whole program (omit `part`) or patch one part\u2019s enclosing `def` block (addressed by def name or GLB node name from @part:...), then auto-rebuild and return world bboxes in mm (z-up). Failed patches do NOT bump rev. Surgical single-part patches return compact affected-part bboxes by default (pass fullParts=true for all parts). Multi-def non-scratch scenes guard against accidental full-program overwrites (pass replaceWhole=true to force). Allowed imports: sand3d, numpy, math, random.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          part: {
            type: "string",
            description: "Def name or GLB node name to replace (resolves to its enclosing def); omit to replace the whole program."
          },
          source: { type: "string", description: "Replacement source (a full `def <name>():` block, or whole program)." },
          note: { type: "string", description: "Optional revision note." },
          expectedScene: {
            type: "string",
            description: "Optional active-scene guard; refuses the patch if the active scene differs."
          },
          replaceWhole: {
            type: "boolean",
            description: "Required to intentionally replace a multi-def non-scratch scene with a much smaller full program."
          },
          fullParts: {
            type: "boolean",
            description: "For surgical single-part edits, return the full scene parts list instead of compact changed-part bboxes."
          }
        },
        required: ["source"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard(
        "sprue_patch_part",
        async () => compactBuildForTool(
          await service.patch({
            part: strOpt(args.part),
            source: String(args.source ?? ""),
            note: strOpt(args.note),
            expectedScene: strOpt(args.expectedScene),
            replaceWhole: args.replaceWhole === true,
            fullParts: args.fullParts === true
          })
        )
      )
    },
    // ── Catalog 2: [sprue · store] — Store & IO (scene lifecycle, persistence & disk exchange) ──
    {
      name: "sprue_scene",
      description: "[sprue \xB7 store] Manage named workbench scenes: list all scenes/snapshots with rev & reelCount (list), create a fresh empty scene (new), open/reuse a safe scratch scene for probes (scratch), switch to another scene (switch), snapshot the current scene under a new name (save_as \u2014 snapshots and STAYS on the active scene by default; set switchTo=true to switch), clear the active stage (clear), or sweep regenerable build/stills caches from inactive scenes (sweep_cache).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["list", "new", "scratch", "switch", "save_as", "clear", "sweep_cache"],
            description: "Scene operation to perform."
          },
          scene: {
            type: "string",
            description: "Scene slug (required for new, switch, save_as; optional suffix for scratch)."
          },
          note: {
            type: "string",
            description: "Optional note when saving a scene snapshot (save_as)."
          },
          switchTo: {
            type: "boolean",
            description: "For save_as: whether to switch active scene to the saved snapshot (default false \u2014 snapshot and stay)."
          },
          expectedScene: {
            type: "string",
            description: "Optional active-scene guard for clear/save_as; refuses if active scene changed."
          },
          olderThanDays: {
            type: "number",
            description: "For sweep_cache: prune inactive scene build/stills older than N days (default 3; 0 = all inactive scenes)."
          },
          dryRun: {
            type: "boolean",
            description: "For sweep_cache: preview bytes to be freed without deleting."
          }
        },
        required: ["action"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_scene", async () => {
        const action = String(args.action ?? "");
        const scene = strOpt(args.scene);
        const expectedScene = strOpt(args.expectedScene);
        if (action === "list") return service.listScenes();
        if (action === "scratch") return service.scratchScene(scene);
        if (action === "clear") return service.clearScene({ expectedScene });
        if (action === "sweep_cache") {
          return service.sweepBuildCache({
            olderThanDays: typeof args.olderThanDays === "number" ? args.olderThanDays : void 0,
            dryRun: args.dryRun === true
          });
        }
        if (!scene) return { ok: false, stage: "store", error: `scene slug is required for action "${action}"` };
        if (action === "new") return service.newScene(scene);
        if (action === "switch") return service.switchScene(scene);
        if (action === "save_as") {
          return service.saveSceneAs(scene, strOpt(args.note), {
            switchTo: args.switchTo === true,
            expectedScene
          });
        }
        return { ok: false, stage: "store", error: `unknown scene action "${action}"` };
      })
    },
    {
      name: "sprue_compress",
      description: '[sprue \xB7 draft] Deterministic static-mesh GLB compression (<50 ms) that merges un-animated static background meshes by material while keeping every s3d_joint/anchor rig, light, and reel-animated actor untouched (program.py & revs/ stay 100% intact). Never run silently \u2014 offer when compressionAdvisory fires, or call action="mute" when the user wants to finish sculpting slowly without reminders.',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["analyze", "apply", "mute", "unmute"],
            description: "analyze = dry-run draw-call estimate; apply = merge static meshes in asset.glb; mute/unmute = silence or restore compression reminders on this scene."
          },
          keepNames: {
            type: "array",
            items: { type: "string" },
            description: "Optional extra node names to keep unmerged alongside auto-protected joints, lights, and reel actors."
          },
          expectedScene: {
            type: "string",
            description: "Optional active-scene guard; refuses if active scene changed."
          }
        },
        required: ["action"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_compress", () => {
        const action = String(args.action ?? "analyze");
        if (action !== "analyze" && action !== "apply" && action !== "mute" && action !== "unmute") {
          return Promise.resolve({ ok: false, stage: "compress", error: `unknown action "${action}"` });
        }
        const keepNames = Array.isArray(args.keepNames) ? args.keepNames.filter((x) => typeof x === "string") : void 0;
        return service.compress({ action, keepNames, expectedScene: strOpt(args.expectedScene) });
      })
    },
    {
      name: "sprue_save",
      description: "[sprue \xB7 store] Checkpoint the current program as a new revision in the store (no rebuild).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { note: { type: "string", description: "Optional revision note." } }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_save", () => service.save(strOpt(args.note)))
    },
    {
      name: "sprue_load",
      description: "[sprue \xB7 store] Load the current program.py source and revision number from the store.",
      parameters: EMPTY_OBJECT_SCHEMA,
      output: { schema: { type: "object" }, render: renderJson },
      execute: () => guard("sprue_load", () => service.load())
    },
    {
      name: "sprue_import",
      description: "[sprue \xB7 store] Import an existing .glb/.stl mesh file from disk as the active build (replaces the generated model; canonical 4-view stills are rendered for reference).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string", description: "Absolute path to a .glb or .stl file." }
        },
        required: ["path"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_import", async () => {
        const path = strOpt(args.path);
        if (!path) return { ok: false, stage: "upload", error: "path is required" };
        const data = await readFile5(path);
        return service.importMesh({ name: basename2(path), data: new Uint8Array(data) });
      })
    },
    {
      name: "sprue_export",
      description: "[sprue \xB7 store] Export the current build to <cwd>/sprue-exports/ as .glb, .stl, .obj, or four canonical .png views. ONLY call when the user explicitly asks to export/download files to disk \u2014 NEVER call just to preview or check your own render (use sprue_preview instead). URDF is not available in v0.1.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          format: { type: "string", enum: ["glb", "stl", "obj", "png"], description: "Export format." },
          name: { type: "string", description: 'Output file base name (default "model").' }
        },
        required: ["format"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard(
        "sprue_export",
        () => service.exportMesh(String(args.format ?? ""), strOpt(args.name) ?? "model")
      )
    },
    {
      name: "sprue_remove",
      description: "[sprue \xB7 store] Delete a stored model (program, revision history, build, and stills) from the sprue store. Destructive and irreversible \u2014 export first if you may want it back.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          modelId: {
            type: "string",
            description: 'Model id to delete \u2014 the store subdirectory name (e.g. "current"). Must be explicit.'
          }
        },
        required: ["modelId"]
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard("sprue_remove", () => service.remove(strOpt(args.modelId)))
    },
    // ── Catalog 3: [sprue · pilot] — Pilot control loop (ephemeral visual checks & fast-shot decisions) ──
    {
      name: "sprue_preview",
      description: "[sprue \xB7 pilot] Render a 2x2 4-angle contact sheet (3/4 Front, 3/4 Back, Side, Top) via the live browser Three.js stage (<250 ms, 0 disk bytes, WYSIWYG lighting) or headless Blender fallback. On vision-capable local models, attaches the 2x2 sheet natively so you can visually inspect silhouette, proportions, and lighting directly (capped to 1 visual shot per unchanged revision).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          source: {
            type: "string",
            enum: ["auto", "browser", "blender"],
            description: 'Snapshot source: "auto" (live browser WebGL if open, else Blender), "browser", or "blender".'
          },
          size: {
            type: "integer",
            description: "Per-tile resolution in px (256..512, default 448)."
          },
          force: {
            type: "boolean",
            description: "Bypass 1-shot-per-revision cap on an unchanged revision."
          }
        }
      },
      output: { schema: { type: "object" }, render: renderPreviewOutput },
      execute: (args, exec) => guard("sprue_preview", async () => {
        const gate = await resolveNativeVisionGate(
          ctx,
          exec,
          visionProviders,
          visualTurnCounts,
          maxVisualPerTurn,
          sessionTurns,
          visionModels
        );
        if (!gate.allowed || !gate.attachments) {
          return {
            ok: true,
            skipped: true,
            visualAttached: false,
            visionBlockedReason: gate.reason ?? "native vision unavailable"
          };
        }
        const report = await service.preview({
          source: args.source === "browser" || args.source === "blender" || args.source === "auto" ? args.source : void 0,
          size: intOpt(args.size),
          force: args.force === true
        });
        const { imageDataUrl, ...clean } = report;
        if (!report.ok || report.skipped || typeof imageDataUrl !== "string" || !imageDataUrl) {
          return { ...clean, visualAttached: false };
        }
        const parsed = parseDataUrl(imageDataUrl);
        if (!parsed) {
          return { ...clean, visualAttached: false, visionBlockedReason: "invalid snapshot image encoding" };
        }
        try {
          const ref = await gate.attachments.saveImage({
            data: parsed.bytes,
            mediaType: parsed.mediaType,
            name: `${String(report.activeScene ?? "scene")}-r${String(report.rev ?? 0)}-preview.${parsed.mediaType === "image/png" ? "png" : "jpg"}`
          });
          if (gate.turnKey) {
            visualTurnCounts.set(gate.turnKey, (visualTurnCounts.get(gate.turnKey) ?? 0) + 1);
          }
          return {
            ...clean,
            visualAttached: true,
            image: {
              attachmentId: ref.attachmentId,
              mediaType: ref.mediaType,
              bytes: ref.bytes,
              width: ref.width,
              height: ref.height,
              ...ref.name !== void 0 ? { name: ref.name } : {},
              ...ref.originalDimensions !== void 0 ? { originalDimensions: { ...ref.originalDimensions } } : {}
            }
          };
        } catch (err) {
          return {
            ...clean,
            visualAttached: false,
            visionBlockedReason: `attachment save failed: ${msg2(err)}`
          };
        }
      })
    },
    {
      name: "sprue_pilot",
      description: "[sprue \xB7 pilot] Ask the configured pilotProvider (vision LLM, distinct from the draft provider) to judge the current build from fresh canonical stills. The parts+lights manifest is sent with the request so contextPart is chosen from real names. Returns a structured verdict {verdict: forward|reset|reshot_part, contextPart, brightness, colors, anomalies, notes} plus shot bookkeeping; a hallucinated contextPart comes back with contextPartValid: false and the legal set in validParts. Bounded: maxShots verdicts per revision (default 3) \u2014 change the model (generate/patch) to reset. The pilot gates geometry; the operator gates taste.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          focus: {
            type: "string",
            description: 'Optional focus hint for the pilot (e.g. "check sun position and shadow side").'
          }
        }
      },
      output: { schema: { type: "object" }, render: renderJson },
      execute: (args) => guard(
        "sprue_pilot",
        () => service.pilot({
          ...strOpt(args.focus) !== void 0 ? { focus: strOpt(args.focus) } : {}
        })
      )
    },
    {
      name: "sprue_health",
      description: "[sprue \xB7 pilot] Probe sprue store status, sidecar availability, observer errors, and live HTTP reachability/models of draftProvider and pilotProvider. Use this instead of bash/curl whenever diagnosing provider or build issues.",
      parameters: EMPTY_OBJECT_SCHEMA,
      output: { schema: { type: "object" }, render: renderJson },
      execute: () => guard("sprue_health", () => service.health({ probeProviders: true }))
    }
  ];
}
function registerSprueTools(ctx, tools, service, observer, visionProviders = DEFAULT_VISION_PROVIDERS2, maxVisualPerTurn = DEFAULT_MAX_VISUAL_PER_TURN2, visionModels = []) {
  const studioMode = service.cfg.studioMode === true;
  const draftEnabled = service.cfg.provider !== null;
  const pilotEnabled = service.cfg.pilot !== null;
  for (const def of buildToolDefs(service, observer, ctx, visionProviders, maxVisualPerTurn, visionModels)) {
    if (studioMode && STUDIO_MODE_HIDDEN_TOOLS.has(def.name)) continue;
    if (studioMode && !draftEnabled && def.name === "sprue_generate") continue;
    if (studioMode && !pilotEnabled && def.name === "sprue_pilot") continue;
    try {
      const dispose = tools.register(def);
      ctx.effect(() => dispose, `${PLUGIN_NAME}: tool ${def.name}`);
    } catch (err) {
      observer.record(`tool:${def.name}`, err);
      ctx.logger?.(PLUGIN_NAME)?.warn?.("tool registration failed: %s", msg2(err));
    }
  }
}
function buildRouteDefs(service, cfg, observer) {
  const requireMethod = (req, method) => {
    if (req.method !== method) {
      const err = new Error(`${method} required`);
      err.status = 405;
      throw err;
    }
  };
  return [
    {
      path: "/api/sprue/health",
      run: async (_req, res) => {
        sendJson(res, 200, await service.health());
      }
    },
    {
      path: "/api/sprue/state",
      run: async (req, res) => {
        requireMethod(req, "GET");
        service.recordBrowserHeartbeat();
        const st = await service.state();
        const etag = `"${st.activeScene ?? "current"}:${st.rev ?? 0}:${st.buildKind ?? "none"}:${st.buildStamp ?? ""}:${st.programChars ?? 0}"`;
        res.setHeader("etag", etag);
        const inm = req.headers?.["if-none-match"];
        if (typeof inm === "string" && inm.trim() === etag) {
          res.statusCode = 304;
          res.setHeader("cache-control", "no-store");
          res.end();
          return;
        }
        sendJson(res, 200, st);
      }
    },
    {
      path: "/api/sprue/snapshot/pending",
      run: async (req, res) => {
        requireMethod(req, "GET");
        const pending = service.pollPendingSnapshot();
        sendJson(res, 200, { ok: true, pending });
      }
    },
    {
      path: "/api/sprue/snapshot/submit",
      run: async (req, res) => {
        requireMethod(req, "POST");
        const body = await readJsonBody(req, 8 * 1024 * 1024);
        const id = typeof body.id === "string" ? body.id : "";
        const image = typeof body.image === "string" ? body.image : null;
        if (!id) {
          sendJson(res, 400, { ok: false, error: "missing snapshot id" });
          return;
        }
        const accepted = service.submitBrowserSnapshot(id, image);
        sendJson(res, 200, { ok: true, accepted });
      }
    },
    {
      path: "/api/sprue/glb",
      run: async (req, res) => {
        requireMethod(req, "GET");
        const data = await service.glbBytes();
        if (!data) {
          sendJson(res, 404, { ok: false, error: "no build yet" });
          return;
        }
        res.statusCode = 200;
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-type", "model/gltf-binary");
        res.setHeader("content-length", data.byteLength);
        res.end(Buffer.from(data));
      }
    },
    {
      path: "/api/sprue/asset",
      run: async (req, res) => {
        requireMethod(req, "GET");
        const asset = await service.assetBytes();
        if (!asset) {
          sendJson(res, 404, { ok: false, error: "no build yet" });
          return;
        }
        res.statusCode = 200;
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-type", asset.kind === "stl" ? "model/stl" : "model/gltf-binary");
        res.setHeader("x-sprue-build-kind", asset.kind);
        res.setHeader("content-length", asset.data.byteLength);
        res.end(Buffer.from(asset.data));
      }
    },
    {
      path: "/api/sprue/generate",
      run: async (req, res) => {
        requireMethod(req, "POST");
        const body = await readJsonBody(req);
        sendJson(res, 200, await service.generate(body));
      }
    },
    {
      path: "/api/sprue/build",
      run: async (req, res) => {
        requireMethod(req, "POST");
        sendJson(res, 200, await service.build());
      }
    },
    {
      path: "/api/sprue/undo",
      run: async (req, res) => {
        requireMethod(req, "POST");
        sendJson(res, 200, await service.undo());
      }
    },
    {
      path: "/api/sprue/upload",
      run: async (req, res) => {
        requireMethod(req, "POST");
        const rawLen = req.headers?.["content-length"];
        const declaredLen = typeof rawLen === "string" ? Number(rawLen) : Number.NaN;
        if (Number.isFinite(declaredLen) && declaredLen > cfg.maxUploadBytes) {
          sendJson(res, 413, { ok: false, stage: "upload", error: `upload exceeds ${cfg.maxUploadBytes} bytes` });
          return;
        }
        const url = new URL(req.url ?? "/", "http://localhost");
        const name2 = strOpt(url.searchParams.get("name")) ?? "upload.glb";
        const data = await readBody(req, cfg.maxUploadBytes);
        sendJson(res, 200, await service.importMesh({ name: name2, data: new Uint8Array(data) }));
      }
    },
    {
      path: "/api/sprue/export",
      run: async (req, res) => {
        requireMethod(req, "GET");
        const url = new URL(req.url ?? "/", "http://localhost");
        const format = strOpt(url.searchParams.get("format")) ?? "glb";
        const name2 = strOpt(url.searchParams.get("name")) ?? "model";
        const out = await service.exportMeshBytes(format, name2);
        if (!out.ok) {
          sendJson(res, 422, out);
          return;
        }
        res.statusCode = 200;
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-type", out.contentType);
        res.setHeader("content-disposition", `attachment; filename="${out.filename}"`);
        res.setHeader("content-length", out.data.byteLength);
        res.end(Buffer.from(out.data));
      }
    },
    {
      path: "/api/sprue/revs",
      run: async (req, res) => {
        requireMethod(req, "GET");
        sendJson(res, 200, await service.listRevs());
      }
    },
    {
      path: "/api/sprue/restore",
      run: async (req, res) => {
        requireMethod(req, "POST");
        const body = await readJsonBody(req);
        const rev = intOpt(body.rev);
        if (rev === void 0) {
          sendJson(res, 400, { ok: false, stage: "store", error: "integer rev is required" });
          return;
        }
        const out = await service.restoreRev(rev);
        sendJson(res, out.ok ? 200 : 422, out);
      }
    },
    {
      path: "/api/sprue/scenes",
      run: async (req, res) => {
        requireMethod(req, "GET");
        sendJson(res, 200, await service.listScenes());
      }
    },
    {
      path: "/api/sprue/scene",
      run: async (req, res) => {
        requireMethod(req, "POST");
        const body = await readJsonBody(req);
        const action = strOpt(body.action);
        const scene = strOpt(body.scene);
        const note = strOpt(body.note);
        const expectedScene = strOpt(body.expectedScene);
        const switchTo = body.switchTo === true;
        let out;
        if (action === "clear") {
          out = await service.clearScene({ expectedScene });
        } else if (action === "sweep_cache") {
          out = await service.sweepBuildCache({
            olderThanDays: typeof body.olderThanDays === "number" ? body.olderThanDays : void 0,
            dryRun: body.dryRun === true
          });
        } else if (!scene) {
          out = { ok: false, stage: "store", error: "scene slug is required" };
        } else if (action === "new") {
          out = await service.newScene(scene);
        } else if (action === "switch") {
          out = await service.switchScene(scene);
        } else if (action === "save_as") {
          out = await service.saveSceneAs(scene, note, { switchTo, expectedScene });
        } else {
          out = { ok: false, stage: "store", error: `unknown scene action "${action ?? ""}"` };
        }
        sendJson(res, out.ok ? 200 : 422, out);
      }
    },
    {
      path: "/api/sprue/compress",
      run: async (req, res) => {
        requireMethod(req, "POST");
        const body = await readJsonBody(req);
        const rawAction = strOpt(body.action) ?? "analyze";
        const action = rawAction === "apply" || rawAction === "mute" || rawAction === "unmute" ? rawAction : "analyze";
        const keepNames = Array.isArray(body.keepNames) ? body.keepNames.filter((x) => typeof x === "string") : void 0;
        const out = await service.compress({ action, keepNames, expectedScene: strOpt(body.expectedScene) });
        sendJson(res, out.ok ? 200 : 422, out);
      }
    },
    {
      path: "/api/sprue/model",
      run: async (req, res) => {
        requireMethod(req, "DELETE");
        const url = new URL(req.url ?? "/", "http://localhost");
        const modelId = strOpt(url.searchParams.get("modelId"));
        const out = await service.remove(modelId);
        sendJson(res, out.ok ? 200 : 422, out);
      }
    }
  ];
}
function registerSprueRoutes(ctx, webServer, service, cfg, observer) {
  for (const def of buildRouteDefs(service, cfg, observer)) {
    const dispose = webServer.register({
      kind: "exact",
      path: def.path,
      handler: async (req, res) => {
        try {
          await def.run(req, res);
        } catch (err) {
          observer.record(`route:${def.path}`, err);
          const status = typeof err.status === "number" ? err.status : 500;
          if (!res.headersSent) {
            sendJson(res, status, { ok: false, error: msg2(err) });
          } else {
            try {
              res.end();
            } catch {
            }
          }
        }
      }
    });
    ctx.effect(() => dispose, `${PLUGIN_NAME}: route ${def.path}`);
  }
}
function withOptionalService(ctx, key, isValid, fn) {
  const read = (c) => {
    try {
      const svc = c[key];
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
  let cfg;
  try {
    cfg = resolveSprueConfig(rawConfig);
  } catch (err) {
    ctx.logger?.(PLUGIN_NAME)?.error?.("config resolution failed \u2014 plugin inactive: %s", msg2(err));
    return;
  }
  const observer = new ObserverTracker();
  const service = new SprueService(cfg, { observer });
  if (typeof ctx.provide === "function") {
    try {
      ;
      ctx.provide("sprue", service);
    } catch (err) {
      observer.record("provide:sprue", err);
    }
  }
  const visionProviders = cfg.visionProviders;
  const visionModels = cfg.visionModels;
  const maxVisualPerTurn = cfg.maxVisualPerTurn;
  withOptionalService(
    ctx,
    "tools",
    (v) => Boolean(v && typeof v.register === "function"),
    (toolCtx, tools) => {
      try {
        registerSprueTools(toolCtx, tools, service, observer, visionProviders, maxVisualPerTurn, visionModels);
      } catch (err) {
        observer.record("tools", err);
        toolCtx.logger?.(PLUGIN_NAME)?.warn?.("tool registration failed: %s", msg2(err));
      }
    }
  );
  withOptionalService(
    ctx,
    "webServer",
    (v) => Boolean(v && typeof v.register === "function"),
    (routeCtx, webServer) => {
      try {
        registerSprueRoutes(routeCtx, webServer, service, cfg, observer);
      } catch (err) {
        observer.record("routes", err);
        routeCtx.logger?.(PLUGIN_NAME)?.error?.("route registration failed: %s", msg2(err));
      }
    }
  );
}
export {
  ObserverTracker,
  SPRUE_TOOL_CATALOGS,
  SprueService,
  TOOL_PARTS_CAP,
  apply,
  compactBuildForTool,
  createSprueService,
  inject,
  name,
  resolveSprueConfig
};
//# sourceMappingURL=index.js.map
