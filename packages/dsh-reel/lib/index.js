// src/host/index.ts
import { readFile as readFile3 } from "node:fs/promises";
import { dirname as dirname2, join as join3, resolve as resolve2 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/shared/types.ts
var PLUGIN_NAME = "dsh-reel";
var PLUGIN_VERSION = "0.2.0";
var DEFAULT_REEL_NAME = "idle";
var DEFAULT_DURATION_S = 12;
function nz(v) {
  return v === 0 ? 0 : v;
}
function round1(v) {
  return nz(Math.round(v * 10) / 10);
}

// src/core/api-ref.ts
var REEL_API_TOPICS = [
  "all",
  "verbs",
  "keyframes",
  "couple",
  "stopmotion",
  "camera",
  "joints",
  "preview",
  "gotchas"
];
var SECTIONS = {
  verbs: `## Core Verbs in reel_direct (Sand3D z-up mm, degrees, seconds)
Every cue needs { id, target, verb } plus optional t: [startS, endS] (default [0, durationS]), ease ('linear'|'in'|'out'|'in_out', default 'in_out'), muted, note.
Patching: mode="merge" (default) updates cues by stable id; pass removeIds to delete; mode="replace" overwrites all cues.
Clone shortcut: pass cloneFrom: "trailer" on reel_direct (or call reel_clone) to copy choreography without resending cues!

- move (ADDITIVE mode): { by?: [dx,dy,dz], to?: [x,y,z], toward?: actor, stopDistanceMm?, arcMm?, faceMotion?, groundClamp?, footContact?, ease? }
  - Chained by/to cues are ADDITIVE deltas (to computes delta = to - restCenterMm and adds it).
  - For multi-point floor choreography WITHOUT additive math, use move with ABSOLUTE waypoints (see topic "keyframes")!
- spin: { axis?: 'X'|'Y'|'Z' (default 'Z'), rpm?, degPerS?, deg?, pivot?: 'center'|'origin'|'bottom'|[x,y,z], follows?: cueIdOrTarget, gearRatio?, ease? }
  - rpm and degPerS (= rpm * 6) rotate continuously over [t0, t1]; deg rotates a fixed total angle with ease.
- bob: { axis?: 'X'|'Y'|'Z' (default 'Z'), ampMm? (default 40), periodS? (default 3), pitchDeg?, rollDeg?, phase? (rad) }
- orbit: { around?: actor|[x,y,z], radiusMm?, turns? (default 1), bankDeg?, faceMotion? (default true), heightOffsetMm?, phaseDeg?, ease? }
- pose (s3d_joint): { joint?, from?, toDeg?, pingPong?, periodS?, keys?, wave?, ampDeg?, phaseDeg?, offsetDeg?, fadeInS?, fadeOutS?, axis?, ease? }
  - Supports single transitions, keyframe arrays (keys), AND rhythmic oscillation (wave). See topic "keyframes" & "joints".
- pose_frame (whole-body): { target/actor, frames?: [{ t, joints: { shortOrFullJoint: deg }, ease? }], OR single-frame t + joints: { ... }, footContact?, groundClamp? }
- couple_orbit (alias: couple): Shared moving/spinning virtual pivot for 2 coupled partners (waltz, twirl, dip, lift). See topic "couple".
- swap (stop-motion replacement animation): { target, variants: ["v1","v2",...], mode?: "exclusive"|"cumulative", fps?, stepS?, stepBeats?, loop?, swapKeys?: [[tS, variantOrIdx], ...] }. See topic "stopmotion".
- look_at: { aimAt: actor|[x,y,z] } \u2014 continuously aims target toward aimAt's live evaluated world center.
- light_cue: { target: lightName, intensity?: number|[start,end], color?: '#rrggbb'|['#a','#b'], flicker?: { amp, periodS }, ease? }
- attach: { target: childActor, parent: parentActor, t?: [t0, t1] } \u2014 full rigid parent-child lock (inherits parent translation AND rotation around parent pivot).`,
  keyframes: `## Keyframe Tracks, Absolute Waypoints, Rhythmic Waves & Whole-Body pose_frame
Author an entire 45 s dance in ~10 compact cues instead of 240 single-segment cues!

1. move with ABSOLUTE waypoints (NO additive origin+dP math!):
\`\`\`json
{
  "id": "man_floor_path",
  "target": "man",
  "verb": "move",
  "anchor": "bottom",
  "interp": "catmull",
  "groundClamp": true,
  "footContact": true,
  "waypoints": [
    [0,    0, -400, 0,   0],
    [6,  600, -100, 0,  90],
    [12,   0,  400, 0, 180],
    [18,-600, -100, 0, 270],
    [24,   0, -400, 0, 360]
  ]
}
\`\`\`
- Format: [tS, xMm, yMm, zMm] or [tS, xMm, yMm, zMm, rzDeg].
- anchor: 'bottom' (default: [centerX, centerY, minZ] \u2014 so z=0 sits squarely on floor!), 'origin' (node originMm), or 'center' (node centerMm).
- interp: 'catmull' (default for \u22653 points \u2014 smooth curved circles/arcs), 'smoothstep', or 'linear'.
- rzDeg interpolates continuously (0 \u2192 360 \u2192 720 spins cleanly without wrap-around snaps).

2. pose with keys (1 cue per joint for the full reel) & wave (rhythmic 3/4 sway/breathing/footwork):
\`\`\`json
{ "id": "w_waist", "target": "woman_waist_pitch", "verb": "pose", "keys": [[0, 0], [10, 8], [36, 12], [38, 42], [42, 0]], "ease": "in_out" }
{ "id": "w_sway",  "target": "woman_waist_roll",  "verb": "pose", "t": [2, 34], "wave": "sine", "ampDeg": 7, "periodS": 1.8, "phaseDeg": 0, "fadeInS": 0.6, "fadeOutS": 0.6 }
\`\`\`
- wave: 'sine' | 'cosine' | 'triangle'. Optional offsetDeg shifts the wave center; fadeInS/fadeOutS smoothly ramp amplitude at [t0, t1] edges.
- Can combine keys + wave in the same cue (wave adds on top of the keyframed curve).

3. Whole-body pose_frame presets (author dance beats, not 15 joint cues per beat):
\`\`\`json
{
  "id": "woman_choreo",
  "verb": "pose_frame",
  "target": "woman",
  "footContact": true,
  "frames": [
    { "t": 0,    "joints": { "waist_pitch": 0,  "sh_l_pitch": -35, "sh_r_pitch": -35, "knee_l_pitch": 0  } },
    { "t": 16.5, "joints": { "waist_pitch": 6,  "sh_l_pitch": -115,"sh_r_pitch": -95, "knee_l_pitch": 12 } },
    { "t": 38.0, "joints": { "waist_pitch": 38, "sh_l_pitch": -88, "sh_r_pitch": -25, "knee_l_pitch": 28 } }
  ]
}
\`\`\`
- Short joint keys (e.g. "waist_pitch") auto-resolve under target actor ("woman_waist_pitch" or "woman/.../waist_pitch"); full joint names also work.
- You may also author separate scalar-t cues: { id: "dip", verb: "pose_frame", target: "woman", t: 38.0, joints: { ... } } \u2014 cues on the same actor auto-interpolate in time!`,
  couple: `## Coupled Partner Frame (couple_orbit / couple)
Moves and spins two partners rigidly around a shared virtual center so hands stay locked in closed-hold waltz, twirls, lifts, and dips without trig or hand drift.

Fields:
- verb: "couple_orbit" (or alias "couple")
- target: leader actor name, partner: follower actor name (or actors: [leader, follower])
- t: [startS, endS]
- Center trajectory (choose one):
  - waypoints: [[t, x, y, z, rzDeg?], ...] \u2014 couple virtual pivot travels along absolute spline & rotates by rzDeg!
  - around: [x,y,z]|actor, radiusMm, turns, phaseDeg \u2014 couple orbits around floor center while turning!
  - center: [x,y,z] \u2014 fixed virtual center (defaults to midpoint of the two partners at t0).
- Shared spin: spinRpm, spinDeg, or turns (combined with waypoint rzDeg if present), spinAxis (default 'Z'), ease.
- Partner framing:
  - keepOffset: true (default) preserves each partner's separation/orientation at t0 relative to the virtual pivot.
  - separationMm: explicit center-to-center distance in mm (overrides keepOffset; faceEachOther default true, lateralOffsetMm for right-hip ballroom hold).
- Supported lift & dip:
  - liftMm: raises partner smoothly (parabolic over [t0, t1] if ease='in_out', or eased up).
  - dipDeg (or partnerPitchDeg): pitches partner smoothly around the couple's lateral axis during a dip!
- Grounding & verification:
  - footContact: true / groundClamp: true keeps leader/grounded feet planted on z=0.
  - allowContact: true (default) suppresses benign partner-hold collision noise in reel_check.
  - handLink: { from: "man_hand_l", to: "woman_hand_r", maxDriftMm: 120 } \u2014 reel_check measures real world hand distance across the window and flags hand_drift if they separate!`,
  stopmotion: `## Stop-Motion Master Tick (stepFps), Musical Beat Sync (bpm) & Replacement swap
Give any diorama tactile claymation / Laika / model-kit stop-motion feel with 100% atomic tick sync across actors, joints, swaps, lights, and cameras:

1. Master Stop-Motion Tick on reel_direct:
   - stepFps: 12 ("on twos", classic Wallace & Gromit / Fantastic Mr. Fox), 8, 6, or 24; omit or set 0/null for smooth 60 FPS.
   - All actors, joints, cameras, lights, and swap frames quantize to the EXACT same tick (tTick = floor(tS * stepFps) / stepFps) using discrete stepped holds (zero sub-frame slerp drift!).
   - Optional handmade puppet micro-life: jitterMm (e.g. 1.2) and jitterDeg (e.g. 0.4) \u2014 deterministic per (actor, tickIndex) so playback, reel_check, and Blender reel_preview match 1:1.

2. Musical / Clockwork Beat Sync:
   - Set bpm (e.g. 120 \u2192 0.5 s/beat) and beatsPerBar (e.g. 3 for 3/4 waltz, 4 for march) on reel_direct.
   - Any cue can specify beats: [startBeat, endBeat] (or scalar beat for pose_frame) instead of t, and periodBeats (e.g. periodBeats: 3 for 1 full waltz bar) instead of periodS on pose waves, bob, and light flicker!
   - Camera shots in reel_camera also accept beats: [startBeat, endBeat].

3. Replacement-Animation swap verb (Laika / Coraline flipbook & kit-assembly timelapses):
\`\`\`json
// Exclusive replacement faces / swirling cloth / flames (1 visible at a time):
{ "id": "face_swaps", "target": "woman", "verb": "swap", "variants": ["face_calm", "face_smile", "face_gasp"], "swapKeys": [[0, "face_calm"], [12, "face_smile"], [36, "face_gasp"]] }

// Cyclic flipbook synced to stepFps or stepBeats:
{ "id": "skirt_flutter", "target": "woman", "verb": "swap", "variants": ["skirt_a", "skirt_b", "skirt_c"], "fps": 8, "loop": true }

// Cumulative stop-motion kit-assembly timelapse (builds piece-by-piece on the tick!):
{ "id": "build_kit", "target": "lighthouse", "verb": "swap", "mode": "cumulative", "variants": ["base", "tower", "gallery", "lantern", "dome"], "stepBeats": 2 }
\`\`\`
- Hidden variants are excluded from reel_check collisions/grounding and hidden in BOTH Three.js ReelStage and Blender reel_preview!`,
  camera: `## reel_camera \u2014 Subject-Relative Cinematography
Specify shots: [{ id, t: [startS, endS], move, subject, ... }] (mode="merge" default, or "replace").
- subject: actor name, "__scene__" (whole diorama), or world [x, y, z] mm. Optional endSubject pans/tracks from subject \u2192 endSubject.
- move: 'static' | 'establishing' | 'orbit' | 'dolly_in' | 'dolly_out' | 'crane_up' | 'crane_down' | 'track' | 'flythrough' (with waypoints: [[x,y,z], ...]).
- framing: 'extreme_wide' (3.3\xD7) | 'wide' (2.35\xD7) | 'medium' (1.65\xD7) | 'closeup' (1.08\xD7) | 'detail' (0.68\xD7).
- angle: 'eye_level' (+9\xB0) | 'low_hero' (-5\xB0) | 'high_34' (+32\xB0) | 'top_down' (+74\xB0) | 'over_shoulder' (+14\xB0).
- Exact spherical overrides:
  - azimuthDeg: horizontal angle in Sand3D XY plane (0\xB0 = +X, 90\xB0 = +Y, 180\xB0 = -X, -90\xB0 = -Y). Default 35\xB0.
  - azimuthSpanDeg: [startAzDeg, endAzDeg] for 'orbit' and 'establishing'.
  - elevationDeg: vertical angle above XY plane in degrees (overrides angle preset).
  - lensMm: 35mm full-frame focal length (default 35; 24 wide, 50 portrait, 85 tight).
- Auto-clearance nudges the camera out of solid obstacles and above groundZ + 25 mm.`,
  joints: `## Articulated Skeletons, FK Propagation & Foot Contact
- Call reel_cast() first to see top-level actors, lights, and ALL s3d_joint names, axes, ranges, and world positions. Pass expand: "actorName" to inspect sub-dolls.
- pose target can be EITHER the joint's GLB node name/path OR the s3d_joint name directly.
- Axis & sign: dsh-reel reads s3d_joint.axis automatically \u2014 string ('X', '+X', '-X', 'Y', 'Z') OR vector ([1,0,0], [0,-1,0]). Joint range [minDeg, maxDeg] is enforced automatically.
- Full Forward Kinematics (FK): parent move/spin/couple transforms propagate down the entire joint chain (torso \u2192 shoulder \u2192 elbow \u2192 hand, hip \u2192 knee \u2192 foot) in BOTH playback AND reel_check!
- Sibling joints on the same body (same root actor) NEVER trigger self-collision noise in reel_check.
- Grounding:
  - groundClamp: true prevents any part of the articulated character (including pitched/dipped feet) from sinking below floor Z.
  - footContact: true actively pins the character's lowest foot to z=groundZ during knee bends, pli\xE9s, and torso dips so feet neither sink nor float!`,
  preview: `## Visual Motion Inspection (reel_preview) & Cloning (reel_clone)
1. reel_preview({ reel?, times?, camera?, size?, pilot?, focus? }):
   - Renders animated frames at chosen timestamps (default 4 frames, e.g. times: [3.5, 16.5, 25.0, 38.0]) plus a 2\xD72 contact sheet PNG via headless Blender with the exact FK poses and active camera!
   - When pilot !== false and pilotProvider is configured (local VLM on :8082), sends the contact sheet + frames to the VLM and returns a structured critique: { verdict, poses, handContact, silhouette, framing, anomalies, notes }.
   - camera: 'director' (default when shots exist \u2014 uses reel_camera), 'auto' (3/4 studio framing around animated actors), or { azimuthDeg, elevationDeg, subject? }.
2. reel_clone({ from, to, includeCues?, includeShots?, loop?, overwrite? }):
   - Clones choreography (cues, durationS, optionally shots) from one named reel to another in 1 tool call (e.g. from: "trailer", to: "idle", includeShots: false, loop: true).`,
  gotchas: `## High-Frequency Gotchas (Read Once, Save 10 Minutes!)
1. Coordinate space: ALL units are Sand3D z-up millimetres (X right, Y depth, Z up), angles in degrees, times in seconds.
2. Additive vs. Absolute move:
   - Chained move cues with by: or to: ADD their deltas together.
   - Use ONE move cue with waypoints: [[t, x, y, z, rz?], ...] for absolute floor paths \u2014 zero manual delta math!
3. Floor height with waypoints: default anchor is 'bottom', so z=0 places the actor's feet right on the floor (do NOT pass center-of-mass Z unless anchor: 'center').
4. Do NOT duplicate 200 cues between "trailer" and "idle": author once, then call reel_clone({ from: "trailer", to: "idle", includeShots: false, loop: true }).
5. Workflow loop: reel_api() \u2192 reel_cast() \u2192 reel_direct() + reel_camera() \u2192 reel_check() (10 ms physics/FK/foot-contact lint) \u2192 reel_preview(times=[...]) (VLM critique of actual animated poses) \u2192 patch by cue id.`
};
function getReelApiRef(topic) {
  const key = (topic ?? "all").trim().toLowerCase();
  const valid = REEL_API_TOPICS.includes(key) ? key : "all";
  const reference = valid === "all" ? Object.values(SECTIONS).join("\n\n") : SECTIONS[valid];
  return {
    ok: true,
    reelVersion: "0.2.0",
    topic: valid,
    availableTopics: REEL_API_TOPICS,
    reference
  };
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
    const ownJoints = [];
    const rawJoints = node.extras?.s3d_joint;
    const jointArr = Array.isArray(rawJoints) ? rawJoints : rawJoints ? [rawJoints] : [];
    for (const j of jointArr) {
      const jName = j.name && j.name.trim() || `${nodeName}_joint`;
      const rangeRaw = j.range ?? j.limits;
      const range = Array.isArray(rangeRaw) && rangeRaw.length >= 2 ? [nz(Number(rangeRaw[0])), nz(Number(rangeRaw[1]))] : null;
      const axis = Array.isArray(j.axis) && j.axis.length >= 3 ? [nz(Number(j.axis[0])), nz(Number(j.axis[1])), nz(Number(j.axis[2]))] : typeof j.axis === "string" ? j.axis : null;
      nodeJointNames.push(jName);
      const cj = {
        name: jName,
        node: nodeName,
        kind: j.kind ?? j.type ?? null,
        axis,
        range,
        follows: typeof j.follows === "string" ? j.follows : null,
        ratio: typeof j.ratio === "number" ? nz(j.ratio) : null,
        positionMm: originMm
      };
      ownJoints.push(cj);
      joints.push(cj);
    }
    let bboxMm = null;
    let directMeshBboxMm = null;
    let meshCount = 0;
    if (typeof node.mesh === "number") {
      const gltfBox = meshWorldBboxGltf(json, node.mesh, world);
      if (gltfBox) {
        const s3dBox = gltfBoxToSand3dMm(gltfBox);
        bboxMm = s3dBox;
        directMeshBboxMm = s3dBox;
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
      directMeshBboxMm,
      joints: nodeJointNames,
      ownJoints,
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
  const jointByName = /* @__PURE__ */ new Map();
  const nodeByJointName = /* @__PURE__ */ new Map();
  const leafCounts = /* @__PURE__ */ new Map();
  const countLeaves = (bn) => {
    if (bn.bboxMm) leafCounts.set(bn.nodeName, (leafCounts.get(bn.nodeName) ?? 0) + 1);
    for (const c of bn.children) countLeaves(c);
  };
  for (const r of builtRoots) countLeaves(r);
  const finalize = (bn, parentPath, rootPath, depth) => {
    if (!bn.bboxMm) return null;
    const path = parentPath ? `${parentPath}/${bn.nodeName}` : bn.nodeName;
    const topRoot = rootPath ?? path;
    const childActors = [];
    for (const c of bn.children) {
      const fin = finalize(c, path, topRoot, depth + 1);
      if (fin) childActors.push(fin);
    }
    const actor = {
      path,
      rootPath: topRoot,
      nodeName: bn.nodeName,
      parentPath,
      depth,
      meshCount: bn.meshCount,
      children: childActors,
      bboxMm: bn.bboxMm,
      directMeshBboxMm: bn.directMeshBboxMm,
      centerMm: bboxCenter(bn.bboxMm),
      sizeMm: bboxSize(bn.bboxMm),
      originMm: bn.originMm,
      joints: bn.joints
    };
    byName.set(path, actor);
    if (!byName.has(bn.nodeName)) {
      byName.set(bn.nodeName, actor);
    }
    for (const cj of bn.ownJoints) {
      cj.nodePath = path;
      jointByName.set(cj.name, cj);
      nodeByJointName.set(cj.name, actor);
    }
    return actor;
  };
  const topActors = [];
  let totalBboxMm = null;
  for (const r of builtRoots) {
    const fin = finalize(r, null, null, 0);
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
    jointByName,
    nodeByJointName,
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
        ...typeof parsed.stepFps === "number" && parsed.stepFps > 0 ? { stepFps: parsed.stepFps } : {},
        ...typeof parsed.bpm === "number" && parsed.bpm > 0 ? { bpm: parsed.bpm } : {},
        ...typeof parsed.beatsPerBar === "number" && parsed.beatsPerBar > 0 ? { beatsPerBar: parsed.beatsPerBar } : {},
        ...typeof parsed.jitterMm === "number" && parsed.jitterMm > 0 ? { jitterMm: parsed.jitterMm } : {},
        ...typeof parsed.jitterDeg === "number" && parsed.jitterDeg > 0 ? { jitterDeg: parsed.jitterDeg } : {},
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
      ...typeof spec.stepFps === "number" && Number.isFinite(spec.stepFps) && spec.stepFps > 0 ? { stepFps: Math.max(1, Math.min(60, spec.stepFps)) } : {},
      ...typeof spec.bpm === "number" && Number.isFinite(spec.bpm) && spec.bpm > 0 ? { bpm: Math.max(20, Math.min(300, spec.bpm)) } : {},
      ...typeof spec.beatsPerBar === "number" && Number.isFinite(spec.beatsPerBar) && spec.beatsPerBar > 0 ? { beatsPerBar: Math.max(1, Math.min(16, Math.trunc(spec.beatsPerBar))) } : {},
      ...typeof spec.jitterMm === "number" && Number.isFinite(spec.jitterMm) && spec.jitterMm > 0 ? { jitterMm: Math.min(50, spec.jitterMm) } : {},
      ...typeof spec.jitterDeg === "number" && Number.isFinite(spec.jitterDeg) && spec.jitterDeg > 0 ? { jitterDeg: Math.min(15, spec.jitterDeg) } : {},
      cues: Array.isArray(spec.cues) ? spec.cues : [],
      shots: Array.isArray(spec.shots) ? spec.shots : [],
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await atomicWriteFile(this.reelPath(sceneDir, validName), JSON.stringify(normalized, null, 2));
    return normalized;
  }
  async patchDirect(sceneDir, input) {
    const reelName = assertValidReelName(input.reel ?? await this.getActive(sceneDir));
    let current = await this.load(sceneDir, reelName);
    if (input.cloneFrom && input.cloneFrom.trim()) {
      const srcName = assertValidReelName(input.cloneFrom);
      const src = await this.load(sceneDir, srcName);
      current = {
        ...current,
        durationS: src.durationS,
        stepFps: src.stepFps,
        bpm: src.bpm,
        beatsPerBar: src.beatsPerBar,
        jitterMm: src.jitterMm,
        jitterDeg: src.jitterDeg,
        cues: src.cues.map((c) => structuredClone(c))
      };
    }
    if (typeof input.durationS === "number" && Number.isFinite(input.durationS) && input.durationS > 0) {
      current.durationS = input.durationS;
    }
    if (typeof input.loop === "boolean") {
      current.loop = input.loop;
    }
    if (input.stepFps === null || input.stepFps === 0) {
      delete current.stepFps;
    } else if (typeof input.stepFps === "number" && Number.isFinite(input.stepFps) && input.stepFps > 0) {
      current.stepFps = input.stepFps;
    }
    if (input.bpm === null || input.bpm === 0) {
      delete current.bpm;
    } else if (typeof input.bpm === "number" && Number.isFinite(input.bpm) && input.bpm > 0) {
      current.bpm = input.bpm;
    }
    if (input.beatsPerBar === null || input.beatsPerBar === 0) {
      delete current.beatsPerBar;
    } else if (typeof input.beatsPerBar === "number" && Number.isFinite(input.beatsPerBar) && input.beatsPerBar > 0) {
      current.beatsPerBar = input.beatsPerBar;
    }
    if (typeof input.jitterMm === "number" && Number.isFinite(input.jitterMm)) {
      if (input.jitterMm <= 0) delete current.jitterMm;
      else current.jitterMm = input.jitterMm;
    }
    if (typeof input.jitterDeg === "number" && Number.isFinite(input.jitterDeg)) {
      if (input.jitterDeg <= 0) delete current.jitterDeg;
      else current.jitterDeg = input.jitterDeg;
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
  async clone(sceneDir, input) {
    const fromName = assertValidReelName(input.from);
    const toName = assertValidReelName(input.to);
    const existingList = await this.list(sceneDir);
    if (!existingList.some((r) => r.name === fromName)) {
      throw new Error(`dsh-reel: source reel ${JSON.stringify(fromName)} does not exist`);
    }
    if (input.overwrite === false && existingList.some((r) => r.name === toName)) {
      throw new Error(`dsh-reel: target reel ${JSON.stringify(toName)} already exists (pass overwrite: true to replace)`);
    }
    const src = await this.load(sceneDir, fromName);
    const dstExisting = await this.load(sceneDir, toName);
    const includeCues = input.includeCues !== false;
    const includeShots = input.includeShots !== false;
    const next = {
      version: 1,
      name: toName,
      durationS: typeof input.durationS === "number" && Number.isFinite(input.durationS) && input.durationS > 0 ? input.durationS : src.durationS,
      loop: typeof input.loop === "boolean" ? input.loop : src.loop,
      ...src.stepFps ? { stepFps: src.stepFps } : {},
      ...src.bpm ? { bpm: src.bpm } : {},
      ...src.beatsPerBar ? { beatsPerBar: src.beatsPerBar } : {},
      ...src.jitterMm ? { jitterMm: src.jitterMm } : {},
      ...src.jitterDeg ? { jitterDeg: src.jitterDeg } : {},
      cues: includeCues ? src.cues.map((c) => structuredClone(c)) : dstExisting.cues,
      shots: includeShots ? src.shots.map((s) => structuredClone(s)) : dstExisting.shots,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    const saved = await this.save(sceneDir, next);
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
function beatToSeconds(beat, bpm) {
  return nz(beat * 60 / Math.max(1, bpm));
}
function quantizeReelTime(spec, rawTS) {
  const durationS = Math.max(0.1, spec.durationS);
  if (typeof spec.stepFps === "number" && Number.isFinite(spec.stepFps) && spec.stepFps > 0) {
    const stepFps = Math.max(1, Math.min(60, spec.stepFps));
    const clamped = Math.max(0, Math.min(durationS, rawTS));
    const tickIndex = Math.floor(clamped * stepFps + 1e-9);
    const tS = Math.min(durationS, tickIndex / stepFps);
    return { tS: nz(tS), tickIndex, stepFps };
  }
  return { tS: nz(rawTS), tickIndex: null, stepFps: null };
}
function deterministicJitter(seedKey) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedKey.length; i++) {
    h ^= seedKey.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909) >>> 0;
  h ^= h >>> 16;
  return nz(h / 4294967295 * 2 - 1);
}
var FOOT_NAME_RE = /(?:^|[_/-])(foot|feet|shoe|boot|sole|heel|toe)(?:$|[_/-]|[lr0-9])/i;
function isFootNodeName(nodeName) {
  return FOOT_NAME_RE.test(nodeName);
}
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
function matIdentity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
function matMul(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = nz(sum);
    }
  }
  return out;
}
function matTranslate(tx, ty, tz) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, nz(tx), nz(ty), nz(tz), 1];
}
function matRotateEulerDeg(rotDeg) {
  const rx = rotDeg[0];
  const ry = rotDeg[1];
  const rz = rotDeg[2];
  if (rx === 0 && ry === 0 && rz === 0) return matIdentity();
  const rad = Math.PI / 180;
  let m = matIdentity();
  if (rz !== 0) {
    const a = rz * rad;
    const c = Math.cos(a);
    const s = Math.sin(a);
    m = matMul(m, [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  if (ry !== 0) {
    const a = ry * rad;
    const c = Math.cos(a);
    const s = Math.sin(a);
    m = matMul(m, [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  }
  if (rx !== 0) {
    const a = rx * rad;
    const c = Math.cos(a);
    const s = Math.sin(a);
    m = matMul(m, [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  }
  return m;
}
function makeLocalTransformMatrix(pivot, rotDeg, offset) {
  const hasRot = rotDeg[0] !== 0 || rotDeg[1] !== 0 || rotDeg[2] !== 0;
  const hasOff = offset[0] !== 0 || offset[1] !== 0 || offset[2] !== 0;
  if (!hasRot && !hasOff) return matIdentity();
  if (!hasRot) return matTranslate(offset[0], offset[1], offset[2]);
  const r = matRotateEulerDeg(rotDeg);
  const tp = matTranslate(offset[0] + pivot[0], offset[1] + pivot[1], offset[2] + pivot[2]);
  const tm = matTranslate(-pivot[0], -pivot[1], -pivot[2]);
  return matMul(matMul(tp, r), tm);
}
function matTransformPoint(m, p) {
  const [x, y, z] = p;
  return [
    nz(m[0] * x + m[4] * y + m[8] * z + m[12]),
    nz(m[1] * x + m[5] * y + m[9] * z + m[13]),
    nz(m[2] * x + m[6] * y + m[10] * z + m[14])
  ];
}
function matTransformBbox(bbox, m) {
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
        const rp = matTransformPoint(m, [x, y, z]);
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
function unionBbox2(a, b) {
  return {
    min: [nz(Math.min(a.min[0], b.min[0])), nz(Math.min(a.min[1], b.min[1])), nz(Math.min(a.min[2], b.min[2]))],
    max: [nz(Math.max(a.max[0], b.max[0])), nz(Math.max(a.max[1], b.max[1])), nz(Math.max(a.max[2], b.max[2]))]
  };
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
function resolveAnchor(actor, anchor = "bottom") {
  if (anchor === "origin") return [...actor.originMm];
  if (anchor === "center") return [...actor.centerMm];
  const ox = actor.originMm[0];
  const oy = actor.originMm[1];
  const originInXY = ox >= actor.bboxMm.min[0] && ox <= actor.bboxMm.max[0] && oy >= actor.bboxMm.min[1] && oy <= actor.bboxMm.max[1];
  if (originInXY) {
    return [ox, oy, actor.bboxMm.min[2]];
  }
  return [actor.centerMm[0], actor.centerMm[1], actor.bboxMm.min[2]];
}
function resolveCueWindow(cue, spec) {
  const durationS = Math.max(0.1, spec.durationS);
  if (typeof cue.t === "number") {
    return [cue.t, cue.t + 1e-6];
  }
  if (Array.isArray(cue.t)) {
    const start = cue.t[0] ?? 0;
    const end = cue.t[1] ?? durationS;
    return [start, Math.max(start + 1e-6, end)];
  }
  if (cue.beats !== void 0 && typeof spec.bpm === "number" && spec.bpm > 0) {
    if (typeof cue.beats === "number") {
      const s = beatToSeconds(cue.beats, spec.bpm);
      return [s, s + 1e-6];
    }
    if (Array.isArray(cue.beats)) {
      const start = beatToSeconds(cue.beats[0] ?? 0, spec.bpm);
      const end = beatToSeconds(cue.beats[1] ?? 0, spec.bpm);
      return [start, Math.max(start + 1e-6, end)];
    }
  }
  return [0, durationS];
}
function resolvePeriodS(cue, spec, fallbackS) {
  if (typeof cue.periodS === "number" && Number.isFinite(cue.periodS) && cue.periodS > 0) {
    return cue.periodS;
  }
  if (typeof cue.periodBeats === "number" && Number.isFinite(cue.periodBeats) && cue.periodBeats > 0 && typeof spec.bpm === "number" && spec.bpm > 0) {
    return beatToSeconds(cue.periodBeats, spec.bpm);
  }
  return fallbackS;
}
function resolveSwapVariant(hierarchy, parentActor, variantName) {
  if (parentActor) {
    const scoped = hierarchy.byName.get(`${parentActor.path}/${variantName}`);
    if (scoped) return scoped;
    const prefixed = `${parentActor.nodeName}_${variantName}`;
    const walkFind = (n) => {
      if (n.nodeName === variantName || n.nodeName === prefixed) return n;
      for (const c of n.children) {
        const hit = walkFind(c);
        if (hit) return hit;
      }
      return null;
    };
    const found = walkFind(parentActor);
    if (found) return found;
  }
  return hierarchy.byName.get(variantName) ?? null;
}
function catmull1D(p0, p1, p2, p3, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}
function evalWaypoints(waypoints, tS, interp) {
  const sorted = [...waypoints].sort((a, b) => a[0] - b[0]);
  const n = sorted.length;
  if (n === 0) return { pos: [0, 0, 0], rzDeg: null, tangentXY: null };
  if (n === 1 || tS <= sorted[0][0]) {
    const wp = sorted[0];
    const next = sorted[Math.min(1, n - 1)];
    const dx2 = next[1] - wp[1];
    const dy2 = next[2] - wp[2];
    return {
      pos: [nz(wp[1]), nz(wp[2]), nz(wp[3])],
      rzDeg: wp.length >= 5 && typeof wp[4] === "number" ? nz(wp[4]) : null,
      tangentXY: Math.hypot(dx2, dy2) > 1e-3 ? [dx2, dy2] : null
    };
  }
  if (tS >= sorted[n - 1][0]) {
    const wp = sorted[n - 1];
    const prev = sorted[Math.max(0, n - 2)];
    const dx2 = wp[1] - prev[1];
    const dy2 = wp[2] - prev[2];
    return {
      pos: [nz(wp[1]), nz(wp[2]), nz(wp[3])],
      rzDeg: wp.length >= 5 && typeof wp[4] === "number" ? nz(wp[4]) : null,
      tangentXY: Math.hypot(dx2, dy2) > 1e-3 ? [dx2, dy2] : null
    };
  }
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    if (tS >= sorted[i][0] && tS <= sorted[i + 1][0]) {
      idx = i;
      break;
    }
  }
  const p1 = sorted[idx];
  const p2 = sorted[idx + 1];
  const span = Math.max(1e-6, p2[0] - p1[0]);
  const u = Math.max(0, Math.min(1, (tS - p1[0]) / span));
  const mode = interp ?? (n >= 3 ? "catmull" : "smoothstep");
  const hasRz = p1.length >= 5 && typeof p1[4] === "number" || p2.length >= 5 && typeof p2[4] === "number";
  const rzAt = (wp) => wp.length >= 5 && typeof wp[4] === "number" ? wp[4] : 0;
  if (mode === "catmull" && n >= 3) {
    const p0 = sorted[Math.max(0, idx - 1)];
    const p3 = sorted[Math.min(n - 1, idx + 2)];
    const x2 = catmull1D(p0[1], p1[1], p2[1], p3[1], u);
    const y2 = catmull1D(p0[2], p1[2], p2[2], p3[2], u);
    const z2 = catmull1D(p0[3], p1[3], p2[3], p3[3], u);
    const rzDeg2 = hasRz ? nz(catmull1D(rzAt(p0), rzAt(p1), rzAt(p2), rzAt(p3), u)) : null;
    const uNext = Math.min(1, u + 0.01);
    const uPrev = Math.max(0, u - 0.01);
    const tx = catmull1D(p0[1], p1[1], p2[1], p3[1], uNext) - catmull1D(p0[1], p1[1], p2[1], p3[1], uPrev);
    const ty = catmull1D(p0[2], p1[2], p2[2], p3[2], uNext) - catmull1D(p0[2], p1[2], p2[2], p3[2], uPrev);
    return {
      pos: [nz(x2), nz(y2), nz(z2)],
      rzDeg: rzDeg2,
      tangentXY: Math.hypot(tx, ty) > 1e-4 ? [tx, ty] : null
    };
  }
  const eu = mode === "linear" ? u : applyEase(u, "in_out");
  const x = p1[1] + (p2[1] - p1[1]) * eu;
  const y = p1[2] + (p2[2] - p1[2]) * eu;
  const z = p1[3] + (p2[3] - p1[3]) * eu;
  const rzDeg = hasRz ? nz(rzAt(p1) + (rzAt(p2) - rzAt(p1)) * eu) : null;
  const dx = p2[1] - p1[1];
  const dy = p2[2] - p1[2];
  return {
    pos: [nz(x), nz(y), nz(z)],
    rzDeg,
    tangentXY: Math.hypot(dx, dy) > 1e-3 ? [dx, dy] : null
  };
}
function evalPoseKeys(keys, tS, ease, interp) {
  const sorted = [...keys].sort((a, b) => a[0] - b[0]);
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1 || tS <= sorted[0][0]) return nz(sorted[0][1]);
  if (tS >= sorted[n - 1][0]) return nz(sorted[n - 1][1]);
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    if (tS >= sorted[i][0] && tS <= sorted[i + 1][0]) {
      idx = i;
      break;
    }
  }
  const k1 = sorted[idx];
  const k2 = sorted[idx + 1];
  const span = Math.max(1e-6, k2[0] - k1[0]);
  const u = Math.max(0, Math.min(1, (tS - k1[0]) / span));
  if (interp === "catmull" && n >= 3) {
    const k0 = sorted[Math.max(0, idx - 1)];
    const k3 = sorted[Math.min(n - 1, idx + 2)];
    return nz(catmull1D(k0[1], k1[1], k2[1], k3[1], u));
  }
  const eu = interp === "linear" ? u : applyEase(u, ease ?? "in_out");
  return nz(k1[1] + (k2[1] - k1[1]) * eu);
}
function evalWave(wave, ampDeg, periodS, elapsedS, span, phaseDeg, phaseRad, offsetDeg = 0, fadeInS = 0, fadeOutS = 0) {
  const period = Math.max(0.1, periodS);
  const phi = typeof phaseDeg === "number" ? phaseDeg * Math.PI / 180 : phaseRad ?? 0;
  const theta = 2 * Math.PI * elapsedS / period + phi;
  let s;
  if (wave === "cosine") s = Math.cos(theta);
  else if (wave === "triangle") s = 2 / Math.PI * Math.asin(Math.sin(theta));
  else s = Math.sin(theta);
  let env = 1;
  if (fadeInS > 0 && elapsedS < fadeInS) {
    env *= applyEase(Math.max(0, elapsedS) / fadeInS, "in_out");
  }
  const remain = span - elapsedS;
  if (fadeOutS > 0 && remain < fadeOutS) {
    env *= applyEase(Math.max(0, remain) / fadeOutS, "in_out");
  }
  return nz(offsetDeg + ampDeg * s * env);
}
function resolveJointAxis(jointMeta, explicitAxis) {
  if (explicitAxis === "X") return { idx: 0, sign: 1 };
  if (explicitAxis === "Y") return { idx: 1, sign: 1 };
  if (explicitAxis === "Z") return { idx: 2, sign: 1 };
  const ax = jointMeta?.axis;
  if (typeof ax === "string") {
    const clean = ax.trim().toUpperCase();
    const sign = clean.startsWith("-") ? -1 : 1;
    const ch = clean.replace(/^[+-]/, "");
    if (ch === "X") return { idx: 0, sign };
    if (ch === "Y") return { idx: 1, sign };
    if (ch === "Z") return { idx: 2, sign };
  } else if (Array.isArray(ax) && ax.length >= 3) {
    const abs = [Math.abs(ax[0]), Math.abs(ax[1]), Math.abs(ax[2])];
    let best = 2;
    if (abs[0] >= abs[1] && abs[0] >= abs[2]) best = 0;
    else if (abs[1] >= abs[0] && abs[1] >= abs[2]) best = 1;
    else best = 2;
    return { idx: best, sign: ax[best] < 0 ? -1 : 1 };
  }
  return { idx: 2, sign: 1 };
}
function resolvePoseTarget(hierarchy, targetName, explicitJoint) {
  if (explicitJoint) {
    const jm2 = hierarchy.jointByName.get(explicitJoint) ?? hierarchy.joints.find((j) => j.name === explicitJoint) ?? null;
    const jNode = hierarchy.nodeByJointName.get(explicitJoint) ?? hierarchy.byName.get(targetName) ?? null;
    if (jNode) return { node: jNode, jointMeta: jm2 };
  }
  const byJoint = hierarchy.nodeByJointName.get(targetName);
  if (byJoint) {
    return { node: byJoint, jointMeta: hierarchy.jointByName.get(targetName) ?? null };
  }
  const node = hierarchy.byName.get(targetName);
  if (!node) return null;
  const jm = hierarchy.joints.find((j) => j.nodePath === node.path || j.node === node.nodeName || j.name === targetName) ?? null;
  return { node, jointMeta: jm };
}
function resolveScopedJoint(hierarchy, actorNode, key) {
  const exactJoint = hierarchy.jointByName.get(key);
  if (exactJoint) {
    const jNode = hierarchy.nodeByJointName.get(key);
    if (jNode && jNode.rootPath === actorNode.rootPath) {
      return { node: jNode, jointMeta: exactJoint };
    }
  }
  const prefixed = `${actorNode.nodeName}_${key}`;
  const prefJoint = hierarchy.jointByName.get(prefixed);
  if (prefJoint) {
    const jNode = hierarchy.nodeByJointName.get(prefixed);
    if (jNode) return { node: jNode, jointMeta: prefJoint };
  }
  const scopedNode = hierarchy.byName.get(`${actorNode.path}/${key}`);
  if (scopedNode) {
    const jm = hierarchy.joints.find((j) => j.nodePath === scopedNode.path) ?? null;
    return { node: scopedNode, jointMeta: jm };
  }
  const prefixPath = `${actorNode.path}/`;
  const suffix = `_${key}`;
  for (const j of hierarchy.joints) {
    if (j.nodePath !== actorNode.path && !(j.nodePath && j.nodePath.startsWith(prefixPath))) continue;
    if (j.name === key || j.name === prefixed || j.name.endsWith(suffix) || j.node === key || j.node.endsWith(suffix)) {
      const jNode = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
      if (jNode) return { node: jNode, jointMeta: j };
    }
  }
  const walkFind = (n) => {
    if (n.nodeName === key || n.nodeName === prefixed || n.nodeName.endsWith(suffix)) return n;
    for (const c of n.children) {
      const hit = walkFind(c);
      if (hit) return hit;
    }
    return null;
  };
  const desc = walkFind(actorNode);
  if (desc) {
    const jm = hierarchy.joints.find((j) => j.nodePath === desc.path) ?? null;
    return { node: desc, jointMeta: jm };
  }
  if (exactJoint) {
    const jNode = hierarchy.nodeByJointName.get(key);
    if (jNode) return { node: jNode, jointMeta: exactJoint };
  }
  const globalNode = hierarchy.byName.get(key);
  if (globalNode) {
    const jm = hierarchy.joints.find((j) => j.nodePath === globalNode.path) ?? null;
    return { node: globalNode, jointMeta: jm };
  }
  return null;
}
function evaluateReelAt(spec, hierarchy, rawTS) {
  const durationS = Math.max(0.1, spec.durationS);
  const { tS, tickIndex } = quantizeReelTime(spec, rawTS);
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0;
  const actors = /* @__PURE__ */ new Map();
  const lights = /* @__PURE__ */ new Map();
  const handLinks = [];
  const ensureActor = (name2) => {
    const node = hierarchy.byName.get(name2) ?? hierarchy.nodeByJointName.get(name2);
    if (!node) return null;
    let pose = actors.get(node.path);
    if (!pose) {
      pose = {
        name: node.path,
        rootPath: node.rootPath,
        offsetMm: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        pivotMm: [...node.centerMm],
        worldMatrix: matIdentity(),
        worldOriginMm: [...node.originMm],
        worldBboxMm: { min: [...node.bboxMm.min], max: [...node.bboxMm.max] },
        directWorldBboxMm: node.directMeshBboxMm ? { min: [...node.directMeshBboxMm.min], max: [...node.directMeshBboxMm.max] } : null,
        worldCenterMm: [...node.centerMm],
        visible: true,
        moved: false,
        localMoved: false,
        groundClamped: false,
        footContact: false,
        hasVerticalLift: false,
        attachedTo: null,
        coupledWith: []
      };
      actors.set(node.path, pose);
    }
    return { node, pose };
  };
  const ensureSubtree = (root) => {
    ensureActor(root.path);
    for (const c of root.children) ensureSubtree(c);
  };
  for (const top of hierarchy.topActors) {
    ensureActor(top.path);
  }
  for (const l of hierarchy.lights) {
    lights.set(l.name, { name: l.name, intensityScale: 1, colorHex: l.colorHex });
  }
  const activeCues = spec.cues.filter((c) => !c.muted);
  const spinDegByCueTarget = /* @__PURE__ */ new Map();
  const groupedPoseFrames = /* @__PURE__ */ new Map();
  const applyJointAngle = (node, jointMeta, rawAngleDeg, explicitAxis) => {
    const res = ensureActor(node.path);
    if (!res) return;
    let angle = rawAngleDeg;
    if (jointMeta?.range) {
      angle = Math.max(jointMeta.range[0], Math.min(jointMeta.range[1], angle));
    }
    const { idx, sign } = resolveJointAxis(jointMeta, explicitAxis);
    if (jointMeta) res.pose.pivotMm = [...jointMeta.positionMm];
    else res.pose.pivotMm = [...node.originMm];
    res.pose.rotationDeg[idx] = nz(res.pose.rotationDeg[idx] + angle * sign);
    res.pose.moved = true;
    res.pose.localMoved = true;
  };
  for (const cue of activeCues) {
    const [t0, t1] = resolveCueWindow(cue, spec);
    const span = t1 - t0;
    if (cue.verb === "swap") {
      if (!Array.isArray(cue.variants) || cue.variants.length === 0) continue;
      const parentActor = cue.target && cue.target !== "__scene__" ? hierarchy.byName.get(cue.target) ?? null : null;
      const resolvedVariants = cue.variants.map((v) => ({ name: v, node: resolveSwapVariant(hierarchy, parentActor, v) })).filter((x) => x.node !== null);
      if (resolvedVariants.length === 0) continue;
      const mode = cue.mode ?? "exclusive";
      let activeIdx = 0;
      const inWindow = tS >= t0 && tS <= t1;
      if (Array.isArray(cue.swapKeys) && cue.swapKeys.length > 0) {
        const sortedKeys = [...cue.swapKeys].sort((a, b) => a[0] - b[0]);
        let chosen = sortedKeys[0][1];
        for (const [kt, val] of sortedKeys) {
          if (tS + 1e-6 >= kt) chosen = val;
          else break;
        }
        if (typeof chosen === "number") {
          activeIdx = Math.max(0, Math.min(resolvedVariants.length - 1, Math.trunc(chosen)));
        } else {
          const hitIdx = resolvedVariants.findIndex(
            (rv) => rv.name === chosen || rv.node.nodeName === chosen || rv.node.path === chosen
          );
          activeIdx = hitIdx >= 0 ? hitIdx : 0;
        }
      } else {
        let stepDurS;
        if (typeof cue.stepS === "number" && cue.stepS > 0) {
          stepDurS = cue.stepS;
        } else if (typeof cue.stepBeats === "number" && cue.stepBeats > 0 && typeof spec.bpm === "number" && spec.bpm > 0) {
          stepDurS = beatToSeconds(cue.stepBeats, spec.bpm);
        } else if (typeof cue.fps === "number" && cue.fps > 0) {
          stepDurS = 1 / cue.fps;
        } else if (typeof spec.stepFps === "number" && spec.stepFps > 0) {
          stepDurS = 1 / spec.stepFps;
        } else {
          stepDurS = 1 / 8;
        }
        const elapsed = Math.max(0, Math.min(tS, t1) - t0);
        const rawStep = Math.floor(elapsed / Math.max(1e-4, stepDurS) + 1e-9);
        const shouldLoop = typeof cue.loop === "boolean" ? cue.loop : mode === "exclusive";
        activeIdx = shouldLoop ? rawStep % resolvedVariants.length : Math.min(resolvedVariants.length - 1, rawStep);
      }
      for (let i = 0; i < resolvedVariants.length; i++) {
        const res = ensureActor(resolvedVariants[i].node.path);
        if (!res) continue;
        if (mode === "cumulative") {
          res.pose.visible = tS < t0 ? false : i <= activeIdx;
        } else {
          res.pose.visible = inWindow || tS > t1 ? i === activeIdx : i === 0;
        }
        res.pose.moved = true;
      }
      continue;
    }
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
    if (cue.verb === "pose_frame") {
      const actorName = cue.actor ?? cue.target;
      const actorRes = ensureActor(actorName);
      if (!actorRes) continue;
      const { node: actorNode, pose: actorPose } = actorRes;
      if (cue.groundClamp) actorPose.groundClamped = true;
      if (cue.footContact) actorPose.footContact = true;
      if (Array.isArray(cue.frames) && cue.frames.length > 0) {
        if (Array.isArray(cue.t) && tS < cue.t[0]) continue;
        const evalT = Array.isArray(cue.t) ? Math.min(tS, cue.t[1]) : tS;
        const trackMap = /* @__PURE__ */ new Map();
        const sortedFrames = [...cue.frames].sort((a, b) => a.t - b.t);
        for (const fr of sortedFrames) {
          if (!fr.joints || typeof fr.joints !== "object") continue;
          for (const [jKey, degVal] of Object.entries(fr.joints)) {
            if (typeof degVal !== "number" || !Number.isFinite(degVal)) continue;
            let entry = trackMap.get(jKey);
            if (!entry) {
              entry = { keys: [], ease: fr.ease ?? cue.ease };
              trackMap.set(jKey, entry);
            }
            entry.keys.push([fr.t, degVal]);
          }
        }
        for (const [jKey, track] of trackMap) {
          const resolved2 = resolveScopedJoint(hierarchy, actorNode, jKey);
          if (!resolved2) continue;
          const angle = evalPoseKeys(track.keys, evalT, track.ease ?? cue.ease, cue.interp);
          applyJointAngle(resolved2.node, resolved2.jointMeta, angle);
        }
      } else if (cue.joints && typeof cue.joints === "object") {
        let g = groupedPoseFrames.get(actorNode.path);
        if (!g) {
          g = { actorNode, cues: [] };
          groupedPoseFrames.set(actorNode.path, g);
        }
        g.cues.push(cue);
      }
      continue;
    }
    if (cue.verb === "couple" || cue.verb === "couple_orbit") {
      if (tS < t0) continue;
      const leaderName = cue.actors?.[0] ?? cue.target;
      const followerName = cue.actors?.[1] ?? cue.partner;
      if (!leaderName || !followerName) continue;
      const leaderRes = ensureActor(leaderName);
      const followerRes = ensureActor(followerName);
      if (!leaderRes || !followerRes) continue;
      const clampedT = Math.min(tS, t1);
      const elapsed = clampedT - t0;
      const u = Math.max(0, Math.min(1, elapsed / span));
      const eu = applyEase(u, cue.ease ?? "in_out");
      const baseA = resolveAnchor(leaderRes.node, cue.anchor ?? "bottom");
      const baseB = resolveAnchor(followerRes.node, cue.anchor ?? "bottom");
      const curA = add3(baseA, leaderRes.pose.offsetMm);
      const curB = add3(baseB, followerRes.pose.offsetMm);
      const restMid = cue.center ? [nz(cue.center[0]), nz(cue.center[1]), nz(cue.center[2])] : [nz((curA[0] + curB[0]) / 2), nz((curA[1] + curB[1]) / 2), nz(Math.min(curA[2], curB[2]))];
      let centerT = [...restMid];
      let wpYawDeg = 0;
      if (Array.isArray(cue.waypoints) && cue.waypoints.length > 0) {
        const wp = evalWaypoints(cue.waypoints, clampedT, cue.interp);
        centerT = wp.pos;
        if (wp.rzDeg !== null) wpYawDeg = wp.rzDeg;
      } else if (cue.around !== void 0 || typeof cue.radiusMm === "number") {
        let orbitOrigin = [...restMid];
        if (Array.isArray(cue.around) && cue.around.length === 3) {
          orbitOrigin = [cue.around[0], cue.around[1], cue.around[2]];
        } else if (typeof cue.around === "string") {
          const ref = hierarchy.byName.get(cue.around);
          if (ref) orbitOrigin = [ref.centerMm[0], ref.centerMm[1], restMid[2]];
        }
        const dx0 = restMid[0] - orbitOrigin[0];
        const dy0 = restMid[1] - orbitOrigin[1];
        const initR = Math.hypot(dx0, dy0);
        const radius = cue.radiusMm ?? (initR > 1 ? initR : 800);
        const baseAng = typeof cue.phaseDeg === "number" ? cue.phaseDeg * Math.PI / 180 : initR > 1 ? Math.atan2(dy0, dx0) : 0;
        const turns = cue.turns ?? 1;
        const theta = baseAng + eu * turns * 2 * Math.PI;
        centerT = [
          nz(orbitOrigin[0] + radius * Math.cos(theta)),
          nz(orbitOrigin[1] + radius * Math.sin(theta)),
          nz(restMid[2] + (cue.heightOffsetMm ?? 0))
        ];
      }
      let extraSpinDeg = 0;
      if (typeof cue.spinRpm === "number") {
        extraSpinDeg += cue.spinRpm * 6 * elapsed;
      }
      if (typeof cue.degPerS === "number") {
        extraSpinDeg += cue.degPerS * elapsed;
      }
      if (typeof cue.spinDeg === "number") {
        extraSpinDeg += cue.spinDeg * eu;
      } else if (cue.around === void 0 && typeof cue.radiusMm !== "number" && typeof cue.turns === "number") {
        extraSpinDeg += cue.turns * 360 * eu;
      }
      const totalYawDeg = nz(wpYawDeg + extraSpinDeg);
      let vA;
      let vB;
      let baseYawA = leaderRes.pose.rotationDeg[2];
      let baseYawB = followerRes.pose.rotationDeg[2];
      if (typeof cue.separationMm === "number") {
        const halfSep = cue.separationMm / 2;
        const halfLat = (cue.lateralOffsetMm ?? 0) / 2;
        vA = [-halfSep, -halfLat, 0];
        vB = [halfSep, halfLat, 0];
        if (cue.faceEachOther !== false) {
          baseYawA = 0;
          baseYawB = 180;
        }
      } else {
        vA = sub3(curA, restMid);
        vB = sub3(curB, restMid);
      }
      const rotMat = matRotateEulerDeg([0, 0, totalYawDeg]);
      const worldA = add3(centerT, matTransformPoint(rotMat, vA));
      const worldB = add3(centerT, matTransformPoint(rotMat, vB));
      const envelope = cue.pingPong ? 0.5 - 0.5 * Math.cos(2 * Math.PI * u) : eu;
      const liftZ = typeof cue.liftMm === "number" ? cue.liftMm * envelope : 0;
      const dipDeg = (cue.dipDeg ?? cue.partnerPitchDeg ?? 0) * envelope;
      worldB[2] = nz(worldB[2] + liftZ);
      leaderRes.pose.pivotMm = [...baseA];
      leaderRes.pose.offsetMm = sub3(worldA, baseA);
      leaderRes.pose.rotationDeg[2] = nz(baseYawA + totalYawDeg);
      leaderRes.pose.moved = true;
      leaderRes.pose.localMoved = true;
      followerRes.pose.pivotMm = [...baseB];
      followerRes.pose.offsetMm = sub3(worldB, baseB);
      followerRes.pose.rotationDeg[2] = nz(baseYawB + totalYawDeg);
      if (dipDeg !== 0) {
        followerRes.pose.rotationDeg[1] = nz(followerRes.pose.rotationDeg[1] + dipDeg);
      }
      followerRes.pose.moved = true;
      followerRes.pose.localMoved = true;
      if (Math.abs(liftZ) > 5) {
        followerRes.pose.hasVerticalLift = true;
      }
      if (cue.groundClamp) {
        leaderRes.pose.groundClamped = true;
        if (liftZ <= 0) followerRes.pose.groundClamped = true;
      }
      if (cue.footContact) {
        leaderRes.pose.footContact = true;
        if (liftZ <= 0) followerRes.pose.footContact = true;
      }
      if (cue.allowContact !== false && tS <= t1) {
        if (!leaderRes.pose.coupledWith.includes(followerRes.node.rootPath)) {
          leaderRes.pose.coupledWith.push(followerRes.node.rootPath);
        }
        if (!followerRes.pose.coupledWith.includes(leaderRes.node.rootPath)) {
          followerRes.pose.coupledWith.push(leaderRes.node.rootPath);
        }
      }
      if (cue.handLink && tS <= t1) {
        const hl = cue.handLink;
        const fromNode = hierarchy.byName.get(hl.from) ?? hierarchy.nodeByJointName.get(hl.from);
        const toNode = hierarchy.byName.get(hl.to) ?? hierarchy.nodeByJointName.get(hl.to);
        if (fromNode && toNode) {
          ensureSubtree(hierarchy.byName.get(fromNode.rootPath) ?? fromNode);
          ensureSubtree(hierarchy.byName.get(toNode.rootPath) ?? toNode);
          handLinks.push({
            cueId: cue.id,
            fromPath: fromNode.path,
            toPath: toNode.path,
            maxDriftMm: typeof hl.maxDriftMm === "number" && hl.maxDriftMm > 0 ? hl.maxDriftMm : 140
          });
        }
      }
      continue;
    }
    if (cue.verb === "pose") {
      const resolvedPose = resolvePoseTarget(hierarchy, cue.target, cue.joint);
      if (!resolvedPose) continue;
      const { node: node2, jointMeta } = resolvedPose;
      if (Array.isArray(cue.t) && tS < t0) continue;
      const clampedT = Math.min(tS, t1);
      const elapsed = clampedT - t0;
      let angle = 0;
      let applied = false;
      if (Array.isArray(cue.keys) && cue.keys.length > 0) {
        angle += evalPoseKeys(cue.keys, clampedT, cue.ease, cue.interp);
        applied = true;
      }
      if (cue.wave) {
        if (tS >= t0 && tS <= t1) {
          angle += evalWave(
            cue.wave,
            cue.ampDeg ?? 10,
            resolvePeriodS(cue, spec, 2),
            tS - t0,
            span,
            cue.phaseDeg,
            cue.phase,
            cue.offsetDeg ?? 0,
            cue.fadeInS ?? 0,
            cue.fadeOutS ?? 0
          );
          applied = true;
        }
      }
      if (!applied) {
        const fromDeg = cue.from ?? 0;
        const toDeg = cue.toDeg ?? (typeof cue.to === "number" ? cue.to : 0);
        let u;
        if (cue.pingPong) {
          const period = Math.max(0.2, resolvePeriodS(cue, spec, span));
          u = 0.5 - 0.5 * Math.cos(2 * Math.PI * elapsed / period);
        } else {
          u = applyEase(Math.max(0, Math.min(1, elapsed / span)), cue.ease ?? "in_out");
        }
        angle = fromDeg + (toDeg - fromDeg) * u;
      }
      applyJointAngle(node2, jointMeta, angle, cue.axis);
      continue;
    }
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
      } else if (typeof cue.degPerS === "number") {
        angleDeg = cue.degPerS * elapsed;
      } else if (typeof cue.deg === "number") {
        const u = Math.max(0, Math.min(1, elapsed / span));
        angleDeg = cue.deg * applyEase(u, cue.ease ?? "linear");
      }
      const axis = cue.axis ?? "Z";
      const idx = axis === "X" ? 0 : axis === "Y" ? 1 : 2;
      pose.pivotMm = resolvePivot(node, cue.pivot ?? "center");
      pose.rotationDeg[idx] = nz(pose.rotationDeg[idx] + angleDeg);
      pose.moved = true;
      pose.localMoved = true;
      spinDegByCueTarget.set(cue.target, angleDeg);
      spinDegByCueTarget.set(cue.id, angleDeg);
      continue;
    }
    if (cue.verb === "bob") {
      if (tS < t0 || tS > t1) continue;
      const period = Math.max(0.1, resolvePeriodS(cue, spec, 3));
      const phase = typeof cue.phaseDeg === "number" ? cue.phaseDeg * Math.PI / 180 : cue.phase ?? 0;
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
      pose.localMoved = true;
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
      pose.localMoved = true;
      continue;
    }
    if (cue.verb === "move") {
      if (Array.isArray(cue.waypoints) && cue.waypoints.length > 0) {
        if (Array.isArray(cue.t) && tS < t0) continue;
        const evalT = Array.isArray(cue.t) ? Math.min(tS, t1) : tS;
        const wp = evalWaypoints(cue.waypoints, evalT, cue.interp);
        const refAnchor = resolveAnchor(node, cue.anchor ?? "bottom");
        pose.pivotMm = [...refAnchor];
        pose.offsetMm = sub3(wp.pos, refAnchor);
        if (wp.rzDeg !== null) {
          pose.rotationDeg[2] = wp.rzDeg;
        } else if (cue.faceMotion && wp.tangentXY) {
          pose.rotationDeg[2] = nz(Math.atan2(wp.tangentXY[1], wp.tangentXY[0]) * 180 / Math.PI);
        }
        if (wp.pos[2] - groundZ > 30) {
          pose.hasVerticalLift = true;
        }
        if (cue.groundClamp) pose.groundClamped = true;
        if (cue.footContact) pose.footContact = true;
        pose.moved = true;
        pose.localMoved = true;
        continue;
      }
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
      if (arcZ > 5 || delta[2] * eu > 30) {
        pose.hasVerticalLift = true;
      }
      pose.offsetMm = add3(pose.offsetMm, [delta[0] * eu, delta[1] * eu, delta[2] * eu + arcZ]);
      if (cue.faceMotion && (Math.abs(delta[0]) > 1e-3 || Math.abs(delta[1]) > 1e-3)) {
        pose.rotationDeg[2] = nz(Math.atan2(delta[1], delta[0]) * 180 / Math.PI);
      }
      if (cue.groundClamp) pose.groundClamped = true;
      if (cue.footContact) pose.footContact = true;
      pose.moved = true;
      pose.localMoved = true;
      continue;
    }
  }
  for (const { actorNode, cues } of groupedPoseFrames.values()) {
    const ordered = [...cues].sort((a, b) => {
      const ta = typeof a.t === "number" ? a.t : a.t?.[0] ?? 0;
      const tb = typeof b.t === "number" ? b.t : b.t?.[0] ?? 0;
      return ta - tb;
    });
    const perJoint = /* @__PURE__ */ new Map();
    for (const cue of ordered) {
      if (!cue.joints) continue;
      for (const [jKey, degVal] of Object.entries(cue.joints)) {
        if (typeof degVal !== "number" || !Number.isFinite(degVal)) continue;
        let tr = perJoint.get(jKey);
        if (!tr) {
          tr = { keys: [], ease: cue.ease };
          perJoint.set(jKey, tr);
        }
        if (typeof cue.t === "number") {
          tr.keys.push([cue.t, degVal]);
        } else if (Array.isArray(cue.t)) {
          const [w0, w1] = cue.t;
          const prevVal = tr.keys.length > 0 ? tr.keys[tr.keys.length - 1][1] : 0;
          if (tr.keys.length === 0 || tr.keys[tr.keys.length - 1][0] < w0 - 1e-5) {
            tr.keys.push([w0, prevVal]);
          }
          tr.keys.push([w1, degVal]);
        } else {
          tr.keys.push([0, degVal]);
        }
      }
    }
    for (const [jKey, tr] of perJoint) {
      const resolved = resolveScopedJoint(hierarchy, actorNode, jKey);
      if (!resolved) continue;
      const angle = evalPoseKeys(tr.keys, tS, tr.ease);
      applyJointAngle(resolved.node, resolved.jointMeta, angle);
    }
  }
  for (const cue of activeCues) {
    if (cue.verb !== "attach" || !cue.parent) continue;
    const [t0, t1] = resolveCueWindow(cue, spec);
    if (tS < t0 || tS > t1) continue;
    const childRes = ensureActor(cue.target);
    const parentRes = ensureActor(cue.parent);
    if (!childRes || !parentRes) continue;
    const parentMat = makeLocalTransformMatrix(
      parentRes.pose.pivotMm,
      parentRes.pose.rotationDeg,
      parentRes.pose.offsetMm
    );
    const movedPivot = matTransformPoint(parentMat, childRes.pose.pivotMm);
    const deltaFromParent = sub3(movedPivot, childRes.pose.pivotMm);
    childRes.pose.offsetMm = add3(childRes.pose.offsetMm, deltaFromParent);
    childRes.pose.rotationDeg = add3(childRes.pose.rotationDeg, parentRes.pose.rotationDeg);
    childRes.pose.attachedTo = parentRes.node.path;
    childRes.pose.moved = childRes.pose.moved || parentRes.pose.moved;
    childRes.pose.localMoved = childRes.pose.localMoved || parentRes.pose.localMoved;
  }
  const jitterMm = typeof spec.jitterMm === "number" && spec.jitterMm > 0 ? spec.jitterMm : 0;
  const jitterDeg = typeof spec.jitterDeg === "number" && spec.jitterDeg > 0 ? spec.jitterDeg : 0;
  if (jitterMm > 0 || jitterDeg > 0) {
    const jTick = tickIndex ?? Math.floor(Math.max(0, tS) * 12 + 1e-9);
    for (const top of hierarchy.topActors) {
      const p = actors.get(top.path);
      if (!p) continue;
      const hasAnyMotion = p.moved || [...actors.values()].some((x) => x.rootPath === top.path && x.moved);
      if (!hasAnyMotion) continue;
      if (jitterMm > 0) {
        p.offsetMm[0] = nz(p.offsetMm[0] + jitterMm * deterministicJitter(`${top.path}:${jTick}:x`));
        p.offsetMm[1] = nz(p.offsetMm[1] + jitterMm * deterministicJitter(`${top.path}:${jTick}:y`));
        p.offsetMm[2] = nz(p.offsetMm[2] + jitterMm * 0.35 * deterministicJitter(`${top.path}:${jTick}:z`));
      }
      if (jitterDeg > 0) {
        p.rotationDeg[0] = nz(p.rotationDeg[0] + jitterDeg * deterministicJitter(`${top.path}:${jTick}:rx`));
        p.rotationDeg[1] = nz(p.rotationDeg[1] + jitterDeg * deterministicJitter(`${top.path}:${jTick}:ry`));
        p.rotationDeg[2] = nz(p.rotationDeg[2] + jitterDeg * deterministicJitter(`${top.path}:${jTick}:rz`));
      }
      p.moved = true;
      p.localMoved = true;
    }
  }
  for (const top of hierarchy.topActors) {
    const topPose = actors.get(top.path);
    const hasMovedDescendant = topPose?.moved || [...actors.values()].some((p) => p.rootPath === top.path && p.moved);
    if (hasMovedDescendant) {
      ensureSubtree(top);
    }
  }
  const propagateSubtree = (node, parentMatrix, parentMoved, parentVisible) => {
    const pose = actors.get(node.path);
    const localMat = makeLocalTransformMatrix(pose.pivotMm, pose.rotationDeg, pose.offsetMm);
    const worldMat = matMul(parentMatrix, localMat);
    const moved = pose.moved || parentMoved;
    const visible = pose.visible && parentVisible;
    pose.worldMatrix = worldMat;
    pose.moved = moved;
    pose.visible = visible;
    pose.worldOriginMm = matTransformPoint(worldMat, node.originMm);
    const ownBox = node.directMeshBboxMm ? matTransformBbox(node.directMeshBboxMm, worldMat) : null;
    pose.directWorldBboxMm = ownBox;
    let accBox = ownBox;
    for (const child of node.children) {
      if (actors.has(child.path)) {
        const cb = propagateSubtree(child, worldMat, moved, visible);
        const childVisible = actors.get(child.path).visible;
        if (childVisible) {
          accBox = accBox ? unionBbox2(accBox, cb) : cb;
        }
      } else {
        const cb = matTransformBbox(child.bboxMm, worldMat);
        accBox = accBox ? unionBbox2(accBox, cb) : cb;
      }
    }
    if (!accBox) {
      accBox = matTransformBbox(node.bboxMm, worldMat);
    } else {
      accBox = { min: [...accBox.min], max: [...accBox.max] };
    }
    pose.worldBboxMm = accBox;
    pose.worldCenterMm = [
      nz((accBox.min[0] + accBox.max[0]) / 2),
      nz((accBox.min[1] + accBox.max[1]) / 2),
      nz((accBox.min[2] + accBox.max[2]) / 2)
    ];
    return accBox;
  };
  const shiftSubtreeZ = (node, dz) => {
    const pose = actors.get(node.path);
    if (!pose) return;
    pose.worldMatrix[14] = nz(pose.worldMatrix[14] + dz);
    pose.worldOriginMm[2] = nz(pose.worldOriginMm[2] + dz);
    pose.worldBboxMm.min[2] = nz(pose.worldBboxMm.min[2] + dz);
    pose.worldBboxMm.max[2] = nz(pose.worldBboxMm.max[2] + dz);
    if (pose.directWorldBboxMm) {
      pose.directWorldBboxMm.min[2] = nz(pose.directWorldBboxMm.min[2] + dz);
      pose.directWorldBboxMm.max[2] = nz(pose.directWorldBboxMm.max[2] + dz);
    }
    pose.worldCenterMm[2] = nz(pose.worldCenterMm[2] + dz);
    for (const c of node.children) {
      if (actors.has(c.path)) shiftSubtreeZ(c, dz);
    }
  };
  const findLowestFootZ = (node) => {
    let best = null;
    const walk = (n) => {
      const p = actors.get(n.path);
      if (p && isFootNodeName(n.nodeName)) {
        best = best === null ? p.worldBboxMm.min[2] : Math.min(best, p.worldBboxMm.min[2]);
      }
      for (const c of n.children) walk(c);
    };
    walk(node);
    return best;
  };
  for (const top of hierarchy.topActors) {
    propagateSubtree(top, matIdentity(), false, true);
    const rootPose = actors.get(top.path);
    if (rootPose.groundClamped || rootPose.footContact) {
      const footMinZ = findLowestFootZ(top);
      const lowestZ = footMinZ !== null ? Math.min(footMinZ, rootPose.worldBboxMm.min[2]) : rootPose.worldBboxMm.min[2];
      let dz = 0;
      if (rootPose.footContact && !rootPose.hasVerticalLift) {
        dz = groundZ - lowestZ;
      } else if (rootPose.groundClamped && lowestZ < groundZ) {
        dz = groundZ - lowestZ;
      }
      if (Math.abs(dz) > 1e-4) {
        rootPose.offsetMm[2] = nz(rootPose.offsetMm[2] + dz);
        rootPose.localMoved = true;
        shiftSubtreeZ(top, dz);
      }
    }
  }
  for (const cue of activeCues) {
    if (cue.verb !== "look_at" || cue.aimAt === void 0) continue;
    const [t0, t1] = resolveCueWindow(cue, spec);
    if (tS < t0 || tS > t1) continue;
    const res = ensureActor(cue.target);
    if (!res) continue;
    let aimPoint = null;
    if (Array.isArray(cue.aimAt) && cue.aimAt.length === 3) {
      aimPoint = [cue.aimAt[0], cue.aimAt[1], cue.aimAt[2]];
    } else if (typeof cue.aimAt === "string") {
      const targetNode = hierarchy.byName.get(cue.aimAt) ?? hierarchy.nodeByJointName.get(cue.aimAt);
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
      res.pose.localMoved = true;
    }
  }
  return { tS, tickIndex, actors, lights, handLinks };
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
function resolveShotWindow(shot, spec) {
  if (Array.isArray(shot.t) && shot.t.length >= 2) {
    return [shot.t[0], Math.max(shot.t[0] + 1e-4, shot.t[1])];
  }
  if (Array.isArray(shot.beats) && shot.beats.length >= 2 && typeof spec.bpm === "number" && spec.bpm > 0) {
    const t0 = beatToSeconds(shot.beats[0], spec.bpm);
    const t1 = beatToSeconds(shot.beats[1], spec.bpm);
    return [t0, Math.max(t0 + 1e-4, t1)];
  }
  return [0, Math.max(0.1, spec.durationS)];
}
function findActiveShot(spec, rawTS) {
  const { tS } = quantizeReelTime(spec, rawTS);
  const unmuted = spec.shots.filter((s) => !s.muted);
  if (unmuted.length === 0) return null;
  for (const shot of unmuted) {
    const [t0, t1] = resolveShotWindow(shot, spec);
    if (tS >= t0 && tS <= t1) return shot;
  }
  let fallback = unmuted[0];
  for (const shot of unmuted) {
    if (resolveShotWindow(shot, spec)[0] <= tS) fallback = shot;
  }
  return fallback;
}
function evaluateCameraAt(spec, hierarchy, frame, rawTS) {
  const { tS } = quantizeReelTime(spec, rawTS);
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
  const [t0, t1] = resolveShotWindow(shot, spec);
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
function aabbDistance(a, b) {
  const dx = Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0]);
  const dy = Math.max(0, a.min[1] - b.max[1], b.min[1] - a.max[1]);
  const dz = Math.max(0, a.min[2] - b.max[2], b.min[2] - a.max[2]);
  return Math.hypot(dx, dy, dz);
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
  const jointNames = hierarchy.joints.map((j) => j.name);
  const lightNames = hierarchy.lights.map((l) => l.name);
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0;
  for (const cue of spec.cues) {
    if (cue.muted) continue;
    const startT = typeof cue.t === "number" ? cue.t : cue.t?.[0] ?? 0;
    if (cue.verb === "light_cue") {
      if (!lightNames.includes(cue.target)) {
        const hint = closestName(cue.target, lightNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `light_cue "${cue.id}" targets unknown light "${cue.target}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast() to list lights` : "call reel_cast() \u2014 scene has no punctual lights"
        });
      }
    } else if (cue.verb === "pose") {
      if (!resolvePoseTarget(hierarchy, cue.target, cue.joint)) {
        const hint = closestName(cue.joint ?? cue.target, [...jointNames, ...actorNames]);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `pose cue "${cue.id}" targets unknown joint/actor "${cue.joint ?? cue.target}"`,
          fix: hint ? `replace target/joint with "${hint}" or call reel_cast()` : "call reel_cast() to list valid joints"
        });
      }
    } else if (cue.verb === "pose_frame") {
      const actorName = cue.actor ?? cue.target;
      const actorNode = hierarchy.byName.get(actorName);
      if (!actorNode) {
        const hint = closestName(actorName, actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `pose_frame "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : "call reel_cast() to list valid actors"
        });
      } else {
        const checkedKeys = /* @__PURE__ */ new Set();
        const allJointMaps = [];
        if (cue.joints) allJointMaps.push(cue.joints);
        if (Array.isArray(cue.frames)) {
          for (const fr of cue.frames) {
            if (fr.joints) allJointMaps.push(fr.joints);
          }
        }
        for (const jm of allJointMaps) {
          for (const k of Object.keys(jm)) {
            if (checkedKeys.has(k)) continue;
            checkedKeys.add(k);
            if (!resolveScopedJoint(hierarchy, actorNode, k)) {
              const hint = closestName(k, actorNode.joints.length > 0 ? actorNode.joints : jointNames);
              findings.push({
                severity: "error",
                kind: "missing_target",
                id: cue.id,
                tS: startT,
                message: `pose_frame "${cue.id}" references unknown joint "${k}" on "${actorName}"`,
                fix: hint ? `replace "${k}" with "${hint}" or call reel_cast()` : "call reel_cast() to inspect joint names"
              });
            }
          }
        }
      }
    } else if (cue.verb === "couple" || cue.verb === "couple_orbit") {
      const leader = cue.actors?.[0] ?? cue.target;
      const follower = cue.actors?.[1] ?? cue.partner;
      if (!leader || !hierarchy.byName.has(leader)) {
        const hint = closestName(leader ?? "", actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" targets unknown leader "${leader ?? ""}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : "call reel_cast() to list valid actors"
        });
      }
      if (!follower || !hierarchy.byName.has(follower)) {
        const hint = closestName(follower ?? "", actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" targets unknown partner "${follower ?? ""}"`,
          fix: hint ? `set partner to "${hint}" or call reel_cast()` : "set partner to a valid actor from reel_cast()"
        });
      }
      if (cue.handLink) {
        for (const endName of [cue.handLink.from, cue.handLink.to]) {
          if (!hierarchy.byName.has(endName) && !hierarchy.nodeByJointName.has(endName)) {
            const hint = closestName(endName, [...jointNames, ...actorNames]);
            findings.push({
              severity: "warn",
              kind: "missing_target",
              id: cue.id,
              tS: startT,
              message: `${cue.verb} "${cue.id}" handLink references unknown node/joint "${endName}"`,
              fix: hint ? `use "${hint}" or call reel_cast(expand=...)` : "call reel_cast(expand=...) to find hand node names"
            });
          }
        }
      }
    } else if (cue.verb === "swap") {
      const parentActor = cue.target && cue.target !== "__scene__" ? hierarchy.byName.get(cue.target) ?? null : null;
      if (cue.target && cue.target !== "__scene__" && !parentActor) {
        const hint = closestName(cue.target, actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `swap "${cue.id}" targets unknown actor "${cue.target}"`,
          fix: hint ? `replace target with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()'
        });
      }
      for (const v of cue.variants ?? []) {
        if (!resolveSwapVariant(hierarchy, parentActor, v)) {
          const hint = closestName(v, actorNames);
          findings.push({
            severity: "error",
            kind: "missing_target",
            id: cue.id,
            tS: startT,
            message: `swap "${cue.id}" references unknown variant "${v}"`,
            fix: hint ? `replace variant "${v}" with "${hint}" or call reel_cast(expand=...)` : "call reel_cast(expand=...) to list variant nodes"
          });
        }
      }
    } else if (!hierarchy.byName.has(cue.target) && !hierarchy.nodeByJointName.has(cue.target)) {
      const hint = closestName(cue.target, actorNames);
      findings.push({
        severity: "error",
        kind: "missing_target",
        id: cue.id,
        tS: startT,
        message: `cue "${cue.id}" targets unknown actor "${cue.target}"`,
        fix: hint ? `replace target with "${hint}" or call reel_cast()` : "call reel_cast() to see valid actor names"
      });
    }
    if (typeof cue.t === "number") {
      if (cue.t < 0 || cue.t > durationS + 1e-3) {
        findings.push({
          severity: "warn",
          kind: "timing",
          id: cue.id,
          tS: cue.t,
          message: `cue "${cue.id}" timestamp t=${cue.t}s is outside [0, ${durationS}]`,
          fix: `set t within [0, ${durationS}]`
        });
      }
    } else if (Array.isArray(cue.t) && (cue.t[1] <= cue.t[0] || cue.t[0] < 0 || cue.t[1] > durationS + 1e-3)) {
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
  const pairKey = (a, b) => a < b ? `${a}|${b}` : `${b}|${a}`;
  const reportedGround = /* @__PURE__ */ new Set();
  const reportedFootFloat = /* @__PURE__ */ new Set();
  const reportedCollision = /* @__PURE__ */ new Set();
  const reportedHandDrift = /* @__PURE__ */ new Set();
  const reportedOcclusion = /* @__PURE__ */ new Set();
  const reportedFraming = /* @__PURE__ */ new Set();
  const hasShots = spec.shots.some((s) => !s.muted);
  const groundedArticulatedRoots = /* @__PURE__ */ new Set();
  for (const top of hierarchy.topActors) {
    if (top.joints.length > 0 && top.bboxMm.min[2] <= groundZ + 15) {
      groundedArticulatedRoots.add(top.path);
    }
  }
  for (let s = 0; s < samples; s++) {
    const tS = samples === 1 ? 0 : durationS * s / (samples - 1);
    const frame = evaluateReelAt(spec, hierarchy, tS);
    const poses = [...frame.actors.values()];
    const colliders = [];
    for (const p of poses) {
      if (!p.visible) continue;
      const node = hierarchy.byName.get(p.name);
      if (!node) continue;
      const hasMaterializedChild = node.children.some((c) => frame.actors.has(c.path));
      if (node.directMeshBboxMm !== null || !hasMaterializedChild) {
        colliders.push(p);
      }
    }
    for (const top of hierarchy.topActors) {
      const rootPose = frame.actors.get(top.path);
      if (!rootPose || !rootPose.visible) continue;
      const descendants = poses.filter((p) => p.rootPath === top.path && p.visible);
      const anyMoved = descendants.some((p) => p.moved);
      if (!anyMoved) continue;
      let lowestZ = rootPose.worldBboxMm.min[2];
      let lowestFootZ = null;
      for (const p of descendants) {
        const node = hierarchy.byName.get(p.name);
        if (!node) continue;
        if (p.worldBboxMm.min[2] < lowestZ) lowestZ = p.worldBboxMm.min[2];
        if (isFootNodeName(node.nodeName)) {
          lowestFootZ = lowestFootZ === null ? p.worldBboxMm.min[2] : Math.min(lowestFootZ, p.worldBboxMm.min[2]);
        }
      }
      if (!rootPose.groundClamped && !rootPose.footContact && lowestZ < groundZ - 2 && !reportedGround.has(top.path)) {
        reportedGround.add(top.path);
        findings.push({
          severity: "warn",
          kind: "ground_clamp",
          id: top.path,
          tS: round1(tS),
          message: `"${top.path}" dips ${round1(groundZ - lowestZ)} mm below floor at t=${round1(tS)}s`,
          fix: `add "groundClamp": true or "footContact": true on "${top.path}"'s cue, or raise its Z offset`
        });
      }
      if (groundedArticulatedRoots.has(top.path) && !rootPose.footContact && !rootPose.hasVerticalLift && !reportedFootFloat.has(top.path)) {
        const hasChildJointMotion = descendants.some((p) => p.name !== top.path && p.localMoved);
        const footZ = lowestFootZ ?? lowestZ;
        if (hasChildJointMotion && footZ > groundZ + 25) {
          reportedFootFloat.add(top.path);
          findings.push({
            severity: "warn",
            kind: "foot_contact",
            id: top.path,
            tS: round1(tS),
            message: `"${top.path}" feet float ${round1(footZ - groundZ)} mm above floor during pose at t=${round1(tS)}s`,
            fix: `set "footContact": true on "${top.path}"'s move/pose_frame/couple_orbit cue to keep feet planted on z=${round1(groundZ)}`
          });
        }
      }
    }
    for (let i = 0; i < colliders.length; i++) {
      const a = colliders[i];
      if (!a.moved) continue;
      const rootPoseA = frame.actors.get(a.rootPath);
      const nodeA = hierarchy.byName.get(a.name);
      if (!nodeA) continue;
      for (let j = 0; j < colliders.length; j++) {
        if (i === j) continue;
        const b = colliders[j];
        if (a.rootPath === b.rootPath) continue;
        const rootPoseB = frame.actors.get(b.rootPath);
        if (a.attachedTo === b.name || b.attachedTo === a.name || rootPoseA?.attachedTo === b.rootPath || rootPoseB?.attachedTo === a.rootPath) {
          continue;
        }
        if (rootPoseA?.coupledWith.includes(b.rootPath) || rootPoseB?.coupledWith.includes(a.rootPath)) {
          continue;
        }
        const rootPair = pairKey(a.rootPath, b.rootPath);
        if (reportedCollision.has(rootPair)) continue;
        const nodeB = hierarchy.byName.get(b.name);
        if (!nodeB) continue;
        const restBoxA = nodeA.directMeshBboxMm ?? nodeA.bboxMm;
        const restBoxB = nodeB.directMeshBboxMm ?? nodeB.bboxMm;
        if (aabbOverlap(restBoxA, restBoxB)) continue;
        const liveBoxA = a.directWorldBboxMm ?? a.worldBboxMm;
        const liveBoxB = b.directWorldBboxMm ?? b.worldBboxMm;
        if (aabbOverlap(liveBoxA, liveBoxB)) {
          reportedCollision.add(rootPair);
          findings.push({
            severity: "warn",
            kind: "collision",
            id: a.name,
            tS: round1(tS),
            message: `"${a.name}" collides with "${b.name}" at t=${round1(tS)}s`,
            fix: `increase clearance, add arcMm lift, or adjust waypoints/separationMm on "${a.rootPath}"`
          });
        }
      }
    }
    for (const hl of frame.handLinks) {
      if (reportedHandDrift.has(hl.cueId)) continue;
      const pFrom = frame.actors.get(hl.fromPath);
      const pTo = frame.actors.get(hl.toPath);
      if (!pFrom || !pTo) continue;
      const gap = aabbDistance(pFrom.worldBboxMm, pTo.worldBboxMm);
      if (gap > hl.maxDriftMm) {
        reportedHandDrift.add(hl.cueId);
        findings.push({
          severity: "warn",
          kind: "hand_drift",
          id: hl.cueId,
          tS: round1(tS),
          message: `handLink "${hl.fromPath}" \u2194 "${hl.toPath}" drifted ${round1(gap)} mm apart (max ${hl.maxDriftMm} mm) at t=${round1(tS)}s`,
          fix: `adjust separationMm or arm pose angles on "${hl.cueId}" so linked hands stay within ${hl.maxDriftMm} mm`
        });
      }
    }
    if (hasShots) {
      const cam = evaluateCameraAt(spec, hierarchy, frame, tS);
      const shotId = cam.shotId ?? "camera";
      const shot = spec.shots.find((sh) => sh.id === shotId);
      const subjectPath = shot && typeof shot.subject === "string" && shot.subject !== "__scene__" ? hierarchy.byName.get(shot.subject)?.path ?? null : null;
      const subjectRoot = subjectPath ? hierarchy.byName.get(subjectPath)?.rootPath ?? subjectPath : null;
      if (!reportedOcclusion.has(shotId)) {
        for (const top of hierarchy.topActors) {
          if (subjectRoot && top.path === subjectRoot) continue;
          const p = frame.actors.get(top.path);
          if (!p) continue;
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

// src/core/preview.ts
var REEL_PILOT_SYSTEM_MESSAGE = "You are a choreography & cinematography visual QA pilot for animated 3D scenes. Inspect the temporal storyboard frames (in chronological order) for pose readability, partner hand contact, grounded feet, silhouette, and camera framing. Reply with ONE JSON object only.";
function unionBbox3(a, b) {
  return {
    min: [nz(Math.min(a.min[0], b.min[0])), nz(Math.min(a.min[1], b.min[1])), nz(Math.min(a.min[2], b.min[2]))],
    max: [nz(Math.max(a.max[0], b.max[0])), nz(Math.max(a.max[1], b.max[1])), nz(Math.max(a.max[2], b.max[2]))]
  };
}
function sphericalEye2(target, dist, azimuthDeg, elevationDeg) {
  const az = azimuthDeg * Math.PI / 180;
  const el = elevationDeg * Math.PI / 180;
  const horiz = dist * Math.cos(el);
  return [
    nz(target[0] + horiz * Math.cos(az)),
    nz(target[1] + horiz * Math.sin(az)),
    nz(target[2] + dist * Math.sin(el))
  ];
}
function resolvePreviewTimes(durationS, times) {
  const dur = Math.max(0.1, durationS);
  if (Array.isArray(times) && times.length > 0) {
    const valid = times.filter((t) => typeof t === "number" && Number.isFinite(t)).map((t) => round1(Math.max(0, Math.min(dur, t)))).slice(0, 6);
    if (valid.length > 0) return valid;
  }
  return [0.1, 0.37, 0.65, 0.9].map((f) => round1(dur * f));
}
function buildReelRenderPlan(scene, spec, hierarchy, opts) {
  const times = resolvePreviewTimes(spec.durationS, opts?.times);
  const size = Math.max(256, Math.min(1024, Math.trunc(opts?.size ?? 512)));
  const cameraMode = opts?.camera ?? (spec.shots.some((s) => !s.muted) ? "director" : "auto");
  const frames = times.map((tS, index) => {
    const frame = evaluateReelAt(spec, hierarchy, tS);
    const transforms = {};
    const hiddenSet = /* @__PURE__ */ new Set();
    for (const [path, pose] of frame.actors) {
      if (!pose.visible) {
        hiddenSet.add(path);
        const node2 = hierarchy.byName.get(path);
        if (node2) hiddenSet.add(node2.nodeName);
      }
      if (!pose.moved) continue;
      transforms[path] = pose.worldMatrix;
      const node = hierarchy.byName.get(path);
      if (node && !(node.nodeName in transforms)) {
        transforms[node.nodeName] = pose.worldMatrix;
      }
    }
    const lights = {};
    for (const [name2, lp] of frame.lights) {
      lights[name2] = { intensityScale: lp.intensityScale, colorHex: lp.colorHex };
    }
    let cam;
    if (cameraMode === "director" && spec.shots.some((s) => !s.muted)) {
      const cp = evaluateCameraAt(spec, hierarchy, frame, tS);
      cam = {
        eyeMm: cp.eyeMm,
        targetMm: cp.targetMm,
        lensMm: cp.lensMm,
        fovDeg: cp.fovDeg,
        shotId: cp.shotId
      };
    } else {
      const ov = typeof cameraMode === "object" && cameraMode !== null ? cameraMode : {};
      let box = null;
      if (typeof ov.subject === "string" && ov.subject !== "__scene__") {
        const sn = hierarchy.byName.get(ov.subject);
        if (sn) {
          box = frame.actors.get(sn.path)?.worldBboxMm ?? sn.bboxMm;
        }
      } else if (!Array.isArray(ov.subject)) {
        for (const top of hierarchy.topActors) {
          const p = frame.actors.get(top.path);
          const b = p ? p.worldBboxMm : top.bboxMm;
          if (p?.moved) {
            box = box ? unionBbox3(box, b) : b;
          }
        }
      }
      if (!box) {
        for (const top of hierarchy.topActors) {
          const b = frame.actors.get(top.path)?.worldBboxMm ?? top.bboxMm;
          box = box ? unionBbox3(box, b) : b;
        }
      }
      const fallbackBox = box ?? hierarchy.totalBboxMm ?? { min: [-500, -500, 0], max: [500, 500, 1e3] };
      const targetMm = Array.isArray(ov.subject) && ov.subject.length === 3 ? [nz(ov.subject[0]), nz(ov.subject[1]), nz(ov.subject[2])] : [
        nz((fallbackBox.min[0] + fallbackBox.max[0]) / 2),
        nz((fallbackBox.min[1] + fallbackBox.max[1]) / 2),
        nz((fallbackBox.min[2] + fallbackBox.max[2]) / 2)
      ];
      const diag = Math.max(
        100,
        Math.hypot(
          fallbackBox.max[0] - fallbackBox.min[0],
          fallbackBox.max[1] - fallbackBox.min[1],
          fallbackBox.max[2] - fallbackBox.min[2]
        )
      );
      const lensMm = ov.lensMm ?? 38;
      const fovDeg = lensMmToFovDeg(lensMm);
      const halfFov = fovDeg * Math.PI / 360;
      const framingFactor = ov.framingFactor ?? 0.92;
      const dist = 0.5 * diag * framingFactor / Math.max(0.1, Math.sin(halfFov));
      const az = ov.azimuthDeg ?? 40;
      const el = ov.elevationDeg ?? 20;
      cam = {
        eyeMm: sphericalEye2(targetMm, dist, az, el),
        targetMm,
        lensMm,
        fovDeg,
        shotId: null
      };
    }
    return {
      index,
      tS: frame.tS,
      tickIndex: frame.tickIndex,
      label: frame.tickIndex !== null ? `f${frame.tickIndex} (t=${frame.tS.toFixed(2)}s)` : `t=${frame.tS.toFixed(1)}s`,
      transforms,
      hidden: [...hiddenSet],
      lights,
      camera: cam
    };
  });
  return {
    scene,
    reel: spec.name,
    durationS: spec.durationS,
    size,
    frames
  };
}
function buildReelPilotMessages(req) {
  const timesStr = req.times.map((t, i) => `Frame ${i + 1}: t=${t.toFixed(1)}s`).join(", ");
  const actorsStr = req.actorNames.length > 0 ? `Actors: ${req.actorNames.slice(0, 40).join(", ")}.` : "";
  const focusStr = req.focus && req.focus.trim().length > 0 ? `Focus: ${req.focus.trim()}` : "";
  const text = [
    `Scene "${req.scene}", reel "${req.reel}". Timestamps: ${timesStr}.`,
    actorsStr,
    focusStr,
    "Inspect poses, hand contact, grounded feet, silhouette, and camera framing across the frames.",
    "Reply with ONE JSON object exactly of the form:",
    '{"verdict":"forward|revise|reset","poses":"natural|stiff|clipping","handContact":"ok|drifted|na","silhouette":"clear|occluded|cropped","framing":"ok|too_tight|too_wide|occluded","anomalies":[],"notes":null}',
    "Use verdict=forward when motion & framing read clearly; revise when targeted cue/shot fixes are needed; reset only if fundamentally broken."
  ].filter(Boolean).join("\n");
  const content = [{ type: "text", text }];
  for (const url of req.images) {
    content.push({ type: "image_url", image_url: { url } });
  }
  return [
    { role: "system", content: REEL_PILOT_SYSTEM_MESSAGE },
    { role: "user", content }
  ];
}
var VALID_REEL_VERDICTS = /* @__PURE__ */ new Set(["forward", "revise", "reset"]);
function extractReelPilotVerdict(raw) {
  const text = raw.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error(`reel pilot returned no JSON object: ${text.slice(0, 160)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    throw new Error(
      `reel pilot returned unparseable JSON: ${err instanceof Error ? err.message : String(err)} \u2014 raw: ${text.slice(0, 160)}`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`reel pilot JSON is not an object`);
  }
  const obj = parsed;
  const verdict = typeof obj.verdict === "string" && VALID_REEL_VERDICTS.has(obj.verdict) ? obj.verdict : obj.verdict === "reshot_part" ? "revise" : null;
  if (!verdict) {
    throw new Error(`reel pilot verdict must be forward|revise|reset, got ${JSON.stringify(obj.verdict)}`);
  }
  const strOrNull = (v) => typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
  return {
    verdict,
    poses: strOrNull(obj.poses),
    handContact: strOrNull(obj.handContact),
    silhouette: strOrNull(obj.silhouette),
    framing: strOrNull(obj.framing),
    anomalies: Array.isArray(obj.anomalies) ? obj.anomalies.filter((a) => typeof a === "string") : [],
    notes: strOrNull(obj.notes)
  };
}
async function requestReelPilotVerdict(cfg, req, fetchImpl = fetch) {
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  const body = {
    messages: buildReelPilotMessages(req),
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
    throw new Error(`reel pilot provider unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`reel pilot provider HTTP ${res.status}: ${text.slice(0, 240)}`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`reel pilot provider returned non-JSON body: ${text.slice(0, 240)}`);
  }
  const choice = json.choices?.[0];
  const raw = choice?.message?.content;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error(
      "reel pilot returned an empty completion \u2014 reasoning model? raise pilotProvider.maxTokens"
    );
  }
  return {
    verdict: extractReelPilotVerdict(raw),
    raw,
    usage: json.usage,
    finishReason: choice?.finish_reason
  };
}

// src/host/service.ts
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir as mkdir2, readFile as readFile2, stat, writeFile as writeFile2 } from "node:fs/promises";
import { dirname, join as join2, resolve } from "node:path";
import { fileURLToPath } from "node:url";
var SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
function defaultRenderScriptPath() {
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return join2(pkgRoot, "sidecar", "render-reel.py");
}
async function runBlenderRenderScript(args) {
  if (!existsSync(args.pythonBin)) {
    return {
      ok: false,
      stage: "config",
      error: `Blender sidecar python not found at "${args.pythonBin}" \u2014 configure dsh-sprue pythonBin or SPRUE_SIDECAR_PYTHON`
    };
  }
  if (!existsSync(args.scriptPath)) {
    return {
      ok: false,
      stage: "config",
      error: `render-reel.py script missing at "${args.scriptPath}"`
    };
  }
  await mkdir2(args.outDir, { recursive: true });
  const planPath = join2(args.outDir, "plan.json");
  await writeFile2(planPath, JSON.stringify(args.plan), "utf8");
  return new Promise((resolveReceipt) => {
    const child = nodeSpawn(
      args.pythonBin,
      [args.scriptPath, args.glbPath, "--plan", planPath, "--out-dir", args.outDir],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (rec) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveReceipt(rec);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
      }
      finish({ ok: false, stage: "timeout", error: `reel preview render exceeded ${args.timeoutMs} ms` });
    }, args.timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 65536) stdout = stdout.slice(-65536);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });
    child.on("error", (err) => {
      finish({ ok: false, stage: "spawn", error: err.message });
    });
    child.on("exit", (code) => {
      const lines = stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{") && l.endsWith("}"));
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (typeof parsed.ok === "boolean") {
            finish(parsed);
            return;
          }
        } catch {
        }
      }
      const tail = stderr.trim().slice(-240);
      finish({
        ok: false,
        stage: "render",
        error: `render-reel.py exited ${code} without JSON receipt${tail ? `: ${tail}` : ""}`
      });
    });
  });
}
var ReelService = class {
  storeDir;
  reels = new ReelStore();
  cfg;
  spruePeer = null;
  hierarchyCache = null;
  constructor(cfg) {
    this.cfg = cfg;
    this.storeDir = resolve(cfg.storeDir);
  }
  attachSpruePeer(peer) {
    this.spruePeer = peer;
  }
  effectiveStoreDir() {
    const peerDir = this.spruePeer?.cfg?.storeDir;
    return typeof peerDir === "string" && peerDir.trim() ? resolve(peerDir) : this.storeDir;
  }
  effectivePythonBin() {
    return this.cfg.pythonBin || this.spruePeer?.cfg?.pythonBin || process.env.SPRUE_SIDECAR_PYTHON?.trim() || "";
  }
  effectivePilotConfig() {
    if (this.cfg.pilot?.baseUrl) return this.cfg.pilot;
    const peerPilot = this.spruePeer?.cfg?.pilot;
    if (peerPilot?.baseUrl) {
      return {
        baseUrl: peerPilot.baseUrl,
        ...peerPilot.model ? { model: peerPilot.model } : {},
        ...peerPilot.apiKey ? { apiKey: peerPilot.apiKey } : {},
        maxTokens: Math.max(peerPilot.maxTokens ?? 4096, 4096)
      };
    }
    const envBase = process.env.SPRUE_PILOT_BASE_URL?.trim();
    if (envBase) {
      return {
        baseUrl: envBase,
        ...process.env.SPRUE_PILOT_MODEL?.trim() ? { model: process.env.SPRUE_PILOT_MODEL.trim() } : {},
        ...process.env.SPRUE_PILOT_API_KEY?.trim() ? { apiKey: process.env.SPRUE_PILOT_API_KEY.trim() } : {},
        maxTokens: Number(process.env.SPRUE_PILOT_MAX_TOKENS) || 4096
      };
    }
    return null;
  }
  api(topic) {
    return getReelApiRef(topic);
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
      const candidate = parsed.activeScene ?? parsed.active;
      if (typeof candidate === "string" && SCENE_ID_RE.test(candidate)) {
        return candidate;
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
  async clone(input) {
    const scene = await this.resolveSceneName(input.scene);
    const spec = await this.reels.clone(this.sceneDir(scene), input);
    return {
      ok: true,
      scene,
      from: input.from,
      reel: spec.name,
      durationS: spec.durationS,
      loop: spec.loop,
      cueCount: spec.cues.length,
      shotCount: spec.shots.length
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
  async preview(input = {}) {
    const loaded = await this.loadHierarchy(input.scene);
    const scene = loaded?.scene ?? await this.resolveSceneName(input.scene);
    const dir = this.sceneDir(scene);
    const spec = await this.reels.load(dir, input.reel);
    if (!loaded) {
      return {
        ok: false,
        scene,
        reel: spec.name,
        times: [],
        stage: "store",
        error: `scene "${scene}" has no compiled asset.glb yet`
      };
    }
    const plan = buildReelRenderPlan(scene, spec, loaded.hierarchy, {
      times: input.times,
      camera: input.camera,
      size: input.size
    });
    const times = plan.frames.map((f) => f.tS);
    const outDir = join2(dir, "reels", "stills", spec.name);
    const renderFn = this.cfg.renderFramesFn ?? runBlenderRenderScript;
    const timeoutMs = Math.max(this.spruePeer?.cfg?.sidecarTimeoutMs ?? 3e4, 18e4);
    const renderRes = await renderFn({
      glbPath: this.glbPath(scene),
      plan,
      outDir,
      pythonBin: this.effectivePythonBin(),
      scriptPath: this.cfg.renderScriptPath ?? defaultRenderScriptPath(),
      timeoutMs
    });
    if (!renderRes.ok) {
      return {
        ok: false,
        scene,
        reel: spec.name,
        times,
        stage: renderRes.stage ?? "render",
        error: renderRes.error ?? "reel preview render failed"
      };
    }
    const frames = renderRes.frames ?? [];
    const contactSheet = renderRes.contactSheet ?? null;
    const wantPilot = input.pilot !== false;
    const pilotCfg = wantPilot ? this.effectivePilotConfig() : null;
    if (!wantPilot || !pilotCfg) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        frames,
        contactSheet,
        pilot: null,
        ...wantPilot && !pilotCfg ? {
          pilotError: "pilotProvider not configured \u2014 set pilotProvider.baseUrl (or SPRUE_PILOT_BASE_URL) to enable VLM critique"
        } : {}
      };
    }
    const imagePaths = frames.length > 0 ? frames : contactSheet ? [contactSheet] : [];
    const images = [];
    for (const fp of imagePaths) {
      const data = await readFile2(fp);
      const mime = fp.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      images.push(`data:${mime};base64,${data.toString("base64")}`);
    }
    try {
      const verdictRes = await requestReelPilotVerdict(
        pilotCfg,
        {
          images,
          scene,
          reel: spec.name,
          times,
          actorNames: loaded.hierarchy.topActors.map((a) => a.path),
          focus: input.focus
        },
        this.cfg.fetchImpl
      );
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        frames,
        contactSheet,
        pilot: verdictRes.verdict,
        usage: verdictRes.usage
      };
    } catch (err) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        frames,
        contactSheet,
        pilot: null,
        pilotError: err instanceof Error ? err.message : String(err)
      };
    }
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
function numArrayOpt(v) {
  if (!Array.isArray(v)) return void 0;
  const nums = v.filter((x) => typeof x === "number" && Number.isFinite(x));
  return nums.length > 0 ? nums : void 0;
}
function cameraOpt(v) {
  if (v === "director" || v === "auto") return v;
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return v;
  }
  return void 0;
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
      name: "reel_api",
      description: "Read-only dsh-reel API reference (mirroring sprue_api). Call BEFORE authoring cues to get exact verb schemas, Sand3D z-up mm units, additive vs. absolute waypoints semantics, pose keys/waves, whole-body pose_frame presets, couple_orbit partner frames, reel_camera conventions, reel_clone, and reel_preview.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          topic: {
            type: "string",
            enum: [...REEL_API_TOPICS],
            description: 'Optional topic filter (default "all").'
          }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(async () => service.api(strOpt(args.topic)))
    },
    {
      name: "reel_cast",
      description: "Return the compact Director's Cast Sheet (<600 tokens) for the active (or named) scene's immutable asset.glb: top-level actors, world bboxes (z-up mm), pivots, s3d_joint names/axes/ranges, and lights. Pass `expand` to inspect sub-dolls inside one hero actor.",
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
      description: 'Choreograph actors and lights on a named reel (default "idle"; e.g. "idle" for ambient loops, "trailer" for directed cuts) without rebuilding CAD. Call reel_api() for exact schemas. Supports: move (additive by/to OR absolute waypoints [[t,x,y,z,rz?],...] + footContact), spin, bob, orbit, pose (keys [[t,deg],...] & wave sine/cosine/triangle), pose_frame (whole-body keyframes), couple_orbit (coupled partner frame + handLink), look_at, light_cue, attach. Pass cloneFrom to copy cues from another reel first.',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: 'Named reel (defaults to active reel, e.g. "idle" or "trailer").' },
          cloneFrom: { type: "string", description: "Optional source reel to clone cues & duration from before patching." },
          durationS: { type: "number", description: "Reel duration in seconds (default 12)." },
          loop: { type: "boolean", description: "Loop playback continuously (default true)." },
          stepFps: { type: "number", description: 'Master stop-motion tick rate in fps (e.g. 12 = "on twos", 8, 6; 0 = smooth 60 FPS).' },
          bpm: { type: "number", description: "Optional musical tempo (beats per minute) for beat-locked timing (beats / periodBeats / stepBeats)." },
          beatsPerBar: { type: "integer", description: "Optional beats per bar (default 4; e.g. 3 for 3/4 waltz)." },
          jitterMm: { type: "number", description: "Optional deterministic per-tick stop-motion puppet position tremor in mm (e.g. 1.2)." },
          jitterDeg: { type: "number", description: "Optional deterministic per-tick stop-motion puppet angle tremor in deg (e.g. 0.4)." },
          mode: { type: "string", enum: ["merge", "replace"], description: "Merge cues by id (default) or replace all cues." },
          removeIds: {
            type: "array",
            items: { type: "string" },
            description: 'Optional cue ids to remove when mode="merge".'
          },
          cues: {
            type: "array",
            description: "Array of choreography cues (each needs id, target, verb). Call reel_api() for exact fields.",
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
          cloneFrom: strOpt(args.cloneFrom),
          durationS: numOpt(args.durationS),
          loop: typeof args.loop === "boolean" ? args.loop : void 0,
          stepFps: args.stepFps === null ? null : numOpt(args.stepFps),
          bpm: args.bpm === null ? null : numOpt(args.bpm),
          beatsPerBar: args.beatsPerBar === null ? null : numOpt(args.beatsPerBar),
          jitterMm: numOpt(args.jitterMm),
          jitterDeg: numOpt(args.jitterDeg),
          mode: args.mode === "replace" ? "replace" : "merge",
          removeIds: Array.isArray(args.removeIds) ? args.removeIds : void 0,
          cues: Array.isArray(args.cues) ? args.cues : void 0
        })
      )
    },
    {
      name: "reel_camera",
      description: 'Author subject-relative camera shots for Director Cut mode on a named reel. Specify subject (actor name, "__scene__", or [x,y,z] mm), move (static|establishing|orbit|dolly_in|dolly_out|crane_up|crane_down|track|flythrough), framing (extreme_wide|wide|medium|closeup|detail), angle (eye_level|low_hero|high_34|top_down|over_shoulder), azimuthDeg, elevationDeg, and lensMm.',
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
      description: "Deterministic ~10 ms FK-aware kinematic linter (10 Hz). Propagates parent transforms down s3d_joint skeletons, skips intra-character sibling-joint collisions, and checks missing targets, groundClamp drops, foot_contact float, hand_drift on couple_orbit, inter-character/static collisions, camera occlusions, and framing coverage.",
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
    },
    {
      name: "reel_clone",
      description: 'Clone choreography cues (and optionally camera shots) from one named reel to another in a single call (e.g. copy "trailer" choreography onto "idle" with includeShots: false and loop: true without resending cues).',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          from: { type: "string", description: 'Source reel name (e.g. "trailer").' },
          to: { type: "string", description: 'Target reel name (e.g. "idle").' },
          includeCues: { type: "boolean", description: "Copy cues from source reel (default true)." },
          includeShots: { type: "boolean", description: "Copy camera shots from source reel (default true)." },
          loop: { type: "boolean", description: "Optional loop override on the cloned reel." },
          durationS: { type: "number", description: "Optional duration override on the cloned reel." },
          overwrite: { type: "boolean", description: "Overwrite target reel if it already exists (default true)." }
        },
        required: ["from", "to"]
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(
        () => service.clone({
          scene: strOpt(args.scene),
          from: strOpt(args.from) ?? "",
          to: strOpt(args.to) ?? "",
          includeCues: typeof args.includeCues === "boolean" ? args.includeCues : void 0,
          includeShots: typeof args.includeShots === "boolean" ? args.includeShots : void 0,
          loop: typeof args.loop === "boolean" ? args.loop : void 0,
          durationS: numOpt(args.durationS),
          overwrite: typeof args.overwrite === "boolean" ? args.overwrite : void 0
        })
      )
    },
    {
      name: "reel_preview",
      description: "Render animated keyframes (default 4 timestamps, e.g. times: [3.5, 16.5, 25.0, 38.0]) + a 2x2 contact sheet PNG of the live FK reel via headless Blender, and optionally send them to the configured pilotProvider VLM (default pilot: true) to critique actual poses, hand contact, grounded feet, silhouette, and camera framing.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: "Optional reel name (defaults to active reel)." },
          times: {
            type: "array",
            items: { type: "number" },
            description: "Up to 6 timestamps in seconds to render (default: 4 evenly spread timestamps)."
          },
          camera: {
            description: 'Camera mode: "director" (default when shots exist), "auto" (studio 3/4 framing), or { azimuthDeg, elevationDeg, subject?, lensMm? }.',
            oneOf: [
              { type: "string", enum: ["director", "auto"] },
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  azimuthDeg: { type: "number" },
                  elevationDeg: { type: "number" },
                  subject: { type: "string" },
                  lensMm: { type: "number" },
                  framingFactor: { type: "number" }
                }
              }
            ]
          },
          size: { type: "integer", description: "Per-frame render resolution in px (256..1024, default 512)." },
          pilot: { type: "boolean", description: "Send rendered frames to pilotProvider VLM for structured critique (default true)." },
          focus: { type: "string", description: 'Optional critique focus hint for the VLM (e.g. "check hand hold and dip posture at t=38s").' }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(
        () => service.preview({
          scene: strOpt(args.scene),
          reel: strOpt(args.reel),
          times: numArrayOpt(args.times),
          camera: cameraOpt(args.camera),
          size: numOpt(args.size),
          pilot: typeof args.pilot === "boolean" ? args.pilot : void 0,
          focus: strOpt(args.focus)
        })
      )
    }
  ];
}
function apply(ctx, rawConfig) {
  const storeDir = resolve2(
    typeof rawConfig?.storeDir === "string" && rawConfig.storeDir.trim() ? rawConfig.storeDir.trim() : process.env.SPRUE_STORE_DIR?.trim() || join3(process.cwd(), ".dsh", "sprue")
  );
  const svcCfg = {
    storeDir,
    ...typeof rawConfig?.pythonBin === "string" && rawConfig.pythonBin.trim() ? { pythonBin: rawConfig.pythonBin.trim() } : {},
    ...typeof rawConfig?.renderScriptPath === "string" && rawConfig.renderScriptPath.trim() ? { renderScriptPath: rawConfig.renderScriptPath.trim() } : {},
    ...rawConfig?.pilot && typeof rawConfig.pilot === "object" ? { pilot: rawConfig.pilot } : {},
    ...typeof rawConfig?.renderFramesFn === "function" ? { renderFramesFn: rawConfig.renderFramesFn } : {},
    ...typeof rawConfig?.fetchImpl === "function" ? { fetchImpl: rawConfig.fetchImpl } : {}
  };
  const service = new ReelService(svcCfg);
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
  const pkgRoot = resolve2(dirname2(fileURLToPath2(import.meta.url)), "..");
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
          path: "/api/reel/api",
          handler: async (req, res) => {
            const q = queryParams(req);
            sendJson(res, 200, service.api(q.get("topic") ?? void 0));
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
                cloneFrom: strOpt(body.cloneFrom),
                durationS: numOpt(body.durationS),
                loop: typeof body.loop === "boolean" ? body.loop : void 0,
                stepFps: body.stepFps === null ? null : numOpt(body.stepFps),
                bpm: body.bpm === null ? null : numOpt(body.bpm),
                beatsPerBar: body.beatsPerBar === null ? null : numOpt(body.beatsPerBar),
                jitterMm: numOpt(body.jitterMm),
                jitterDeg: numOpt(body.jitterDeg),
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
          path: "/api/reel/clone",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const from = strOpt(body.from);
              const to = strOpt(body.to);
              if (!from || !to) return sendJson(res, 400, { ok: false, error: "missing from or to reel name" });
              const out = await service.clone({
                scene: strOpt(body.scene),
                from,
                to,
                includeCues: typeof body.includeCues === "boolean" ? body.includeCues : void 0,
                includeShots: typeof body.includeShots === "boolean" ? body.includeShots : void 0,
                loop: typeof body.loop === "boolean" ? body.loop : void 0,
                durationS: numOpt(body.durationS),
                overwrite: typeof body.overwrite === "boolean" ? body.overwrite : void 0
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
          path: "/api/reel/preview",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const out = await service.preview({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                times: numArrayOpt(body.times),
                camera: cameraOpt(body.camera),
                size: numOpt(body.size),
                pilot: typeof body.pilot === "boolean" ? body.pilot : void 0,
                focus: strOpt(body.focus)
              });
              sendJson(res, out.ok ? 200 : 400, out);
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
