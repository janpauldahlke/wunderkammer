// src/host/index.ts
import { readFile as readFile3 } from "node:fs/promises";
import { dirname as dirname2, join as join4, resolve as resolve3 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";

// src/shared/types.ts
var PLUGIN_NAME = "dsh-reel";
var PLUGIN_VERSION = "0.2.0";
var DEFAULT_REEL_NAME = "idle";
var DEFAULT_DURATION_S = 12;
function nz(v) {
  if (!Number.isFinite(v) || v === 0) return 0;
  return v;
}
function round1(v) {
  if (!Number.isFinite(v)) return 0;
  return nz(Math.round(v * 10) / 10);
}
function round3(v) {
  if (!Number.isFinite(v)) return 0;
  return nz(Math.round(v * 1e3) / 1e3);
}

// src/core/api-ref.ts
var REEL_API_TOPICS = [
  "all",
  "verbs",
  "keyframes",
  "hands",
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

- move (ADDITIVE mode): { by?: [dx,dy,dz], to?: [x,y,z], toward?: actor, stopDistanceMm?, arcMm?, faceMotion?, forwardAxis?: '+Y'|'-Y'|'+X'|'-X', groundClamp?, footContact?, airborne?, ease? }
  - Chained by/to cues are ADDITIVE deltas (to computes delta = to - restCenterMm and adds it).
  - For multi-point floor choreography WITHOUT additive math, use move with ABSOLUTE waypoints (see topic "keyframes")!
- turn (IN-PLACE rotation & ground-snap assist): { target, t|beats, face?: '+Y'|'-Y'|'+X'|'-X'|actor|[x,y,z], rzDeg?, from?, forwardAxis?: '+Y'|'-Y'|'+X'|'-X', groundSnap? (default true), ease? }
  - Rotates the doll IN PLACE around its own bottom-bbox center (never world origin!) and snaps minZ to groundZ.
- spin: { axis?: 'X'|'Y'|'Z' (default 'Z'), rpm?, degPerS?, deg?, pivot?: 'center'|'origin'|'bottom'|[x,y,z] (default 'center'), follows?: cueIdOrTarget, gearRatio?, ease? }
  - rpm and degPerS (= rpm * 6) rotate continuously over [t0, t1]; deg rotates a fixed total angle with ease.
- bob: { axis?: 'X'|'Y'|'Z' (default 'Z'), ampMm? (default 40), periodS? (default 3), pitchDeg?, rollDeg?, phase? (rad) }
- orbit: { around?: actor|[x,y,z], radiusMm?, turns? (default 1), bankDeg?, faceMotion? (default true), heightOffsetMm?, phaseDeg?, ease? }
- pose (s3d_joint): { joint?, from?, toDeg?, pingPong?, periodS?, keys?, wave?, ampDeg?, phaseDeg?, offsetDeg?, fadeInS?, fadeOutS?, axis?, ease? }
  - Supports single transitions, keyframe arrays (keys), AND rhythmic oscillation (wave). See topic "keyframes" & "joints".
- pose_frame (whole-body): { target/actor, frames?: [{ t|beats, handL?, handR?, joints?: { shortOrFullJoint: deg }, ease? }], OR single-frame t|beats + handL?/handR? + joints?, footContact?, airborne?, pelvisIsolate?, flatFeet?, groundClamp? }
- hand_lock (2-Bone Arm-IK + 3-DOF wrist lock): { from: "kai_grip_l", to: "lyra_grip_r"|"lyra_waist_sash"|[x,y,z], t|beats, mode?: "palm_to_palm"|"palm_to_target"|"midpoint"|"follow"|"position", handPose?, partnerHandPose?, blendS?, offsetMm?, pole? }. See topic "hands".
- foot_lock (2-Bone Leg-IK + flat-foot ground plant): { target: actor, t|beats, stance?: "both"|"left"|"right" (default "both"), footTargetL?: [x,y,z], footTargetR?: [x,y,z], groundZ?, flatFeet? (default true), blendS? }. Keeps feet planted during dips, kneels, and hip grooves!
- couple_orbit (alias: couple): Shared moving/spinning virtual pivot for 2 coupled partners (waltz, twirl, dip, lift; optional active handLink). See topic "couple".
- swap (stop-motion replacement animation): { target, variants: ["v1","v2",...], mode?: "exclusive"|"cumulative", fps?, stepS?, stepBeats?, loop?, swapKeys?: [[tS, variantOrIdx], ...] }. See topic "stopmotion".
- hide (visibility toggle \u2014 works in Three.js, Blender export, occlusion & collision lint): { target?, targets?: ["a","b"], verb: "hide", t?: [t0,t1] | tStartS, visible?: boolean, visKeys?: [[tS, true|false], ...] }.
  - Default (no visible/visKeys): hides target(s) during [t0, t1] (whole reel if t omitted; scalar t hides from t onward).
  - visible: true with t: [t0, t1] shows target(s) ONLY during [t0, t1] (appear on cue).
  - visKeys: [[0, false], [10, true], [25, false]] for stepped visibility timelines.
- material (alias: wireframe \u2014 per-actor wireframe / bbox-cage material toggle across Three.js & Blender EEVEE): { target?, targets?: ["a","b"], verb: "material"|"wireframe", style?: "wireframe"|"bbox"|"wireframe_bbox"|"solid", color?: "#58e6d9", opacity?: 0.05..1, thicknessMm?, t?: [t0,t1]|tStartS, beats?, matKeys?: [[tS, "solid"|"wireframe"|"bbox"|"wireframe_bbox"], ...] }.
  - Ideal for 4th-wall Wunderkammer hacks alongside background: "workshop_grid" + verb: "hide".
  - style: "bbox" (alias "bbox_cage") replaces the solid mesh with a crisp 12-edge live bounding-box cage; "wireframe_bbox" shows both.
- text_card (or top-level textCards[] on reel_direct): { id, verb: "text_card", t?: [t0,t1], beats?, text, role?, speaker?, position?: "top"|"center"|"bottom"|"lower_third"|"safe_9x16", style? }. Automatically exported to .srt + wk.textcards.v1 .json sidecars alongside every MP4!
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
- anchor: 'bottom' (default: [centerX, centerY, minZ] \u2014 so z=0 sits squarely on floor!), 'origin' (unwraps single-child zero-translation wrappers to true baked originMm), 'center' (node centerMm), or 'world' (raw [0,0,0]-relative translation).
- interp: 'catmull' (default for \u22653 points \u2014 smooth curved circles/arcs), 'smoothstep', or 'linear'.
- ease: 'linear' | 'in' | 'out' | 'in_out' | 'anticipate' | 'overshoot' | 'snap_settle' (stop-motion curves!).
- rzDeg interpolates continuously (0 \u2192 360 \u2192 720 spins cleanly without wrap-around snaps).

Wave 9 Natural Acting & Emissive Verbs:
- verb: "attach" (Pass 3d post-FK & post-IK): { target: "teacup", parent: "hum_grip_r", mode: "snap"|"preserve", offsetMm?: [dx,dy,dz], rotDeg?: [rx,ry,rz], t: [tPick, tDrop], restAt?: { pos: [x,y,z], rz? } } \u2014 0.0 mm drift pickup -> carry -> drop!
- verb: "breathe" (Living Idle): { target, mood?: "calm"|"tense"|"weary"|"alert", intensity?: 1.0, autoBlink?: true, groundMode?: "feet"|"seat"|"off", seatAt?: zMm } \u2014 deterministic phase-offset chest/waist breath, head micro-drift, finger flutter & 2-frame blinks.
- verb: "express" (Facial Acting): { target, preset?: "deadpan"|"skeptical"|"weary"|"surprised"|"stern"|"smirk"|"blink"|"squint", mouth?: "mouth_neutral"|"mouth_frown"|"mouth_smirk"|"mouth_open_o"|"mouth_clench", gazeAt?: actor|[x,y,z], eyeLeadS?: 0.12, browL/R, eyelidL/R, eyeYaw/Pitch } \u2014 drives mechanical face joints + Laika mouth plates (graceful no-op on doll_v1_2).
- verb: "glow" (Emissive Beat): { target, targets?, color: "#ff2b2b"|[c0,c1], intensity: 4.5|[i0,i1], t: [t0,t1], flicker? } \u2014 1:1 emissive glow across Three.js WebGL & Blender EEVEE (also via verb: "material", style: "emissive").
- overlapS on pose_frame: proximal -> distal stagger (torso -> shoulder -> elbow -> wrist -> fingers) for natural follow-through!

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
- Semantic hand presets: add handL / handR ("open" | "relaxed" | "cup" | "hold" | "fist") on any frame or single-frame pose_frame \u2014 explicit entries in joints override individual finger/thumb curls.
- You may also author separate scalar-t cues: { id: "dip", verb: "pose_frame", target: "woman", t: 38.0, handL: "hold", joints: { ... } } \u2014 cues on the same actor auto-interpolate in time!`,
  hands: `## Semantic Hand Presets, 2-Bone Arm-IK & 3-DOF Wrist Lock (hand_lock)
Effortless articulated hands & partner holds with zero manual trigonometry or per-finger keyframes (designed for doll_v1_2_human_rig & any role-tagged rig):

1. Semantic Hand Presets on pose_frame (handL / handR):
\`\`\`json
{ "t": 7.5, "handL": "hold", "handR": "cup", "joints": { "waist_pitch": 6 } }
\`\`\`
Preset table (auto-maps to fingers_{l,r}_curl & thumb_{l,r}_curl; explicit joints override):
- "open"    \u2192 fingers_curl: -12\xB0, thumb_curl: -8\xB0  (lyrical / ballet)
- "relaxed" \u2192 fingers_curl:  22\xB0, thumb_curl: 15\xB0  (natural idle)
- "cup"     \u2192 fingers_curl:  48\xB0, thumb_curl: 32\xB0  (partner waist / back hold)
- "hold"    \u2192 fingers_curl:  65\xB0, thumb_curl: 48\xB0  (clasped partner hand)
- "fist"    \u2192 fingers_curl:  98\xB0, thumb_curl: 72\xB0  (karate / tight prop grip)

2. Active 2-Bone Arm-IK + 3-DOF Wrist Orientation Lock (hand_lock):
- Partner-to-partner hand clasp (moves both grips to their shared mutually reachable midpoint & aligns both palms flat opposite each other via wri_yaw/wri/wri_roll):
\`\`\`json
{
  "id": "waltz_hand_hold",
  "verb": "hand_lock",
  "from": "kai_grip_l",
  "to": "lyra_grip_r",
  "t": [7.5, 13.5],
  "mode": "palm_to_palm",
  "handPose": "hold",
  "blendS": 0.4
}
\`\`\`
- Hand-to-body / Hand-to-prop hold (e.g. ballroom waist support or teacup handle, with local offsetMm rotated in target's frame & smooth blendS ease-in/out release):
\`\`\`json
{
  "id": "waist_support",
  "verb": "hand_lock",
  "from": "kai_grip_r",
  "to": "lyra_waist_sash",
  "offsetMm": [0, -60, 20],
  "t": [7.5, 13.5],
  "mode": "palm_to_target",
  "handPose": "cup",
  "blendS": 0.4
}
\`\`\`
- Modes: "palm_to_palm" (dual-arm midpoint + opposing palm normals), "midpoint" (dual-arm position only), "follow" (locks from onto moving to), "palm_to_target" (single-arm + palm flat against target surface), "position" (single-arm position only).
- Active handLink shortcut on couple_orbit: set handLink: { from, to, active: true, mode: "palm_to_palm", handPose: "hold", blendS: 0.4 }.

3. Shared Sand3D role + anchor contract:
- dsh-reel honors extras.s3d_joint.role ("arm_l.shoulder" | "arm_l.elbow" | "arm_l.wrist" | "hand_l.fingers_curl" | "hand_l.thumb_curl" | "leg_l.hip" | "leg_l.knee" | "leg_l.ankle") and extras.s3d_anchor / grip_{l,r} / sole_{l,r} anchors (surfaced in reel_cast().anchors), with automatic canonical-name fallback for doll_v0/doll_v1_2 rigs.`,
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
- trackAnchor: 'root' (actor root worldOriginMm only \u2014 ZERO breath/limb bleed!) | 'hips' (cam_lock_hips / pelvis direct mesh/origin) | 'chest' (cam_lock_chest / chest direct mesh/origin) | 'core' (DEFAULT \u2014 direct mesh/origin only, never descendant union bbox!) | 'bbox' (live dynamic AABB).
- aimOffsetMm: [dx, dy, dz] offsets the look-at target from the decoupled anchor (e.g. trackAnchor: "hips", aimOffsetMm: [0, 0, 580] frames the face with 0.0 mm breath jiggle).
- smoothS: optional deterministic temporal damping (e.g. 0.25..0.5 s) for human-like steadicam follow.
- sightlineClearance: defaults to 'off' whenever explicit eye or flythrough waypoints are supplied (zero-surprise tripod!); defaults to 'smooth' (Gaussian-damped pullback, no 1-frame snap wiggles) on auto-solved moving cameras.
- keepInFrame: optional [actorOrProp, ...] checked by reel_check against the 9:16 vertical safe-frame crop (cropWidth9x16Mm, cropHeight9x16Mm, inSafe9x16, clippedNodes9x16).
- move: 'static' | 'establishing' | 'orbit' | 'dolly_in' | 'dolly_out' | 'crane_up' | 'crane_down' | 'track' | 'flythrough' (with waypoints: [[x,y,z], ...]).
- framing: 'extreme_wide' (3.3\xD7) | 'wide' (2.35\xD7) | 'medium' (1.65\xD7) | 'closeup' (1.08\xD7) | 'detail' (0.68\xD7).
- angle: 'eye_level' (+9\xB0) | 'low_hero' (-5\xB0) | 'high_34' (+32\xB0) | 'top_down' (+74\xB0) | 'over_shoulder' (+14\xB0).
- Exact spherical overrides:
  - azimuthDeg: horizontal angle in Sand3D XY plane (0\xB0 = +X, 90\xB0 = +Y, 180\xB0 = -X, -90\xB0 = -Y). Default 35\xB0.
  - azimuthSpanDeg: [startAzDeg, endAzDeg] for 'orbit' and 'establishing'.
  - elevationDeg: vertical angle above XY plane in degrees (overrides angle preset).
  - lensMm: 35mm full-frame focal length (default 35; 24 wide, 50 portrait, 85 tight), OR [startMm, endMm] focal-length ramp (Vertigo / dolly-zoom).
  - attachTo: actor name whose live 4x4 FK worldMatrix carries the camera rigidly (e.g. mounted on a ship bow or carriage).
  - dof: { fStop: 0.7..32, focus?: "subject" | actorName | [x,y,z] | distMm, observerScale?: 1.0, sensorHeightMm?: 24 } \u2014 deterministic thin-lens Tiefensch\xE4rfe (Blender EEVEE DoF + reel_check optics telemetry).
  - flythrough: pass waypoints: [[x,y,z], ...] (\u22653 waypoints interpolate smoothly via Catmull-Rom spline!).
- Additional verbs:
  - verb: "scale" \u2014 uniform actor scaling (scale: target | [s0, s1], from + toScale, or keys: [[t, s], ...], propagated through 4x4 FK worldMatrix; avoid overlapping active IK).
  - verb: "action" \u2014 replay a sealed wk.action.v1 motion clip from Kitbox vault.db ({ verb: "action", target, clip: "<slug>", clipSha256?, trim?: [t0, t1], speed?, loopClip?, gain?, jointMap? }). reel_check verifies clipSha256 & rigFingerprint!
- Auto-clearance: nudges camera out of solid obstacles, keeps eye above groundZ + 25 mm, AND pulls eye inward along the sightline whenever a roof, wall, or frame bar slices between camera and subject.
- Filmmaker Craft Rules (learned from live dogfood):
  1. Prefer crisp 2\u20134 s closeups & mediums from multiple angles over long wandering camera drives \u2014 let the SUBJECT move while the camera holds steady or dollies gently.
  2. Puppenhaus / Diorama-Podest Rule: in enclosed interiors/streets, keep camera distance proportional to open air (tighter framing + 38\u201350 mm lens) instead of pulling back through walls/roofs.
- World Skydome / Background (pure World shader in Blender & Three.js \u2014 NEVER add a dome/box mesh to Sand3D!):
  - Pass background on reel_camera (e.g. background: "golden_hour" or full spec) + optional backgroundScope: "scene" (applies to ALL reels in the scene) | "reel" (default).
  - Presets: "workshop_grid" (matrix floor grid), "golden_hour" (warm Nishita sky + clouds), "daylight_sky" (crisp Nishita sky + clouds), "overcast_studio" (soft matte dome), "twilight" (indigo/amber dusk + stars + mountain horizon), "night_stars" (midnight starfield + Milky Way band), "void_dark" (clean dark cinema void).
  - Custom spec: { mode: "sky"|"gradient"|"solid"|"grid"|"hdri", showGrid?, sunElevationDeg?, sunAzimuthDeg?, turbidity?, topColor?, horizonColor?, bottomColor?, stars?, milkyWay?, starDensity?, clouds?, horizonSilhouette?: "none"|"mountains"|"hills"|"observatory", hdriPath?, rotationDeg?, strength? }.`,
  joints: `## Articulated Skeletons, FK Propagation & Foot Contact
- Call reel_cast() first to see top-level actors (with originMm, centerMm, per-actor rigFingerprint), lights, the resolved Sand3D z-up jointTree (parent, segmentLenMm, pivot mm, axisLabel, unit axisVec, frameTiltDeg, range), and current active reel cues. Pass expand: "actorName" to inspect sub-dolls.
- Rotated-rig Arm-IK: hand_lock solves tilted world axes on staged dolls (rz=35\xB0/125\xB0/180\xB0) via exact axisVec + axisRotations, supports clearancePlaneZ (tabletop clearance for wrists & elbows), and reports ikResiduals[] in reel_check!
- Seated Grounding: pass groundMode: "seat", seatAt: 500 (or groundMode: "off") to seat dolls via seat_anchor / pelvis cleanly with zero "feet float" warnings.
- pose target can be EITHER the joint's GLB node name/path OR the s3d_joint name directly.
- Axis & sign (100% Sand3D z-up): dsh-reel automatically converts glTF y-up s3d_joint.axis into Sand3D z-up world vectors and rotates around arbitrary inclined/tilted axes via exact axis-angle kinematics (so inclined joints like rx=15\xB0 work automatically!). You can also override axis on pose/spin with 'X'|'Y'|'Z'|'+X'|'-Z' or a Sand3D unit [x,y,z] vector. Joint range [minDeg, maxDeg] is enforced automatically.
- Full Forward Kinematics (FK): parent move/spin/couple transforms propagate down the entire joint chain (torso \u2192 shoulder \u2192 elbow \u2192 hand, hip \u2192 knee \u2192 foot) in BOTH playback AND reel_check!
- Sibling joints on the same body (same root actor) and compressed __static_merged_* static buckets NEVER trigger collision spam in reel_check.
- Grounding & Gravity:
  - Smart Default Grounding applies ONLY to humanoid/biped actors with foot/leg nodes (mechanical rigs like gears, clocks, and orreries are excluded automatically). Pass airborne: true for deliberate jumps, flights, or swimming.
  - pelvisIsolate: true on pose_frame/couple_orbit auto-counter-rotates hip yaw/roll when pelvis twists/sways so legs stay planted.
  - flatFeet: true counter-rotates ankles so soles remain flat against z=groundZ.
  - verb: "foot_lock" runs analytical 2-bone Leg-IK (hip\u2192knee\u2192ankle\u2192sole) to lock left/right/both soles onto world floor targets during kneels, squats, and grooves!
  - verb: "turn" rotates any doll in place around its bottom-bbox center toward face: "+Y"|"-Y"|"+X"|"-X"|actor|[x,y,z] while snapping feet to z=groundZ.`,
  preview: `## Native Vision Preview (reel_preview), Cloning (reel_clone) & Director Cut MP4 Export (reel_export)
1. reel_preview({ reel?, times?, camera?, size?, safeFrame?, source?, force? }):
   - Fast Live-Canvas Path (default when browser stage is open): grabs up to 4 timestamps directly from Three.js WebGL (<300 ms, 1:1 visual parity with the operator's screen, ZERO disk growth), stitches them into ONE 2x2 JPEG contact sheet, and attaches it natively for vision-capable local models (falls back to headless Blender when no browser tab is open).
   - Dual-Delivery 9:16 Safe-Frame Guides: pass safeFrame: "9:16" (or set safeFrame: "9:16" on reel_camera / reel_direct) to render 16:9 preview tiles with exact 9:16 center-third vertical crop guide lines + Shorts UI top/bottom safe ticks (also toggleable live in the viewport toolbar).
   - Mechanically capped at 1 visual shot per unchanged reel state (and blocked on external paid routes like OpenRouter).
2. reel_clone({ from, to, includeCues?, includeShots?, loop?, overwrite? }):
   - Clones choreography (cues, textCards, durationS, optionally shots) from one named reel to another in 1 tool call (e.g. from: "trailer", to: "idle", includeShots: false, loop: true).
3. reel_export({ action?: "start"|"status"|"cancel", reel?, preset?: "360p"|"480p"|"720p"|"1080p"|"square", quality?: "draft"|"standard"|"cinema", renderDevice?: "cpu"|"gpu"|"auto", fps?, camera?: "director"|"auto", crf?, jobId? }):
   - Exports a full Director Cut MP4 via headless Blender EEVEE (including World Skydome & per-actor wireframe/bbox-cage overrides) + FFmpeg H.264 asynchronously, returning jobId, progressPct, renderDevice, renderer, outPath, downloadUrl, AND automatic text-card timing sidecars (sidecars.jsonPath wk.textcards.v1 + sidecars.srtPath SubRip when textCards / verb:"text_card" cues exist).
   - Default renderDevice="cpu" protects local LLM GPUs; pass renderDevice="gpu" for 20-50x faster hardware GPU rendering (recommended for 720p/1080p/cinema when no local LLM is occupying VRAM, e.g. with remote models).`,
  gotchas: `## High-Frequency Gotchas (Read Once, Save 10 Minutes!)
1. Coordinate space: ALL units and joint axes in dsh-sprue and dsh-reel are Sand3D z-up millimetres (X right, Y depth, Z up), angles in degrees, times in seconds.
2. Additive vs. Absolute move:
   - Chained move cues with by: or to: ADD their deltas together.
   - Use ONE move cue with waypoints: [[t, x, y, z, rz?], ...] for absolute floor paths \u2014 zero manual delta math!
3. Floor height & facing: default waypoint anchor is 'bottom' (z=0 = feet on floor); pass forwardAxis ('+Y' default) if a fish/vehicle was sculpted facing '+X' or '-Y'; use verb: "turn" for clean in-place rotations.
4. Do NOT duplicate cues between "trailer" and "idle": author once, then call reel_clone({ from: "trailer", to: "idle", includeShots: false, loop: true }).
5. Export & Scene Budget (works fast on every GPU/CPU): keep <= 6 punctual lights per set (use verb: "glow" on emissive meshes for beacons/taillights/LEDs/bulbs), run sprue_compress(action="apply") when mesh count > 1,200, prefer quality="standard" (16 spp) for fast crisp 1080p MP4s, and leave jitterMm/jitterDeg off by default unless stop-motion puppet shake is explicitly requested.
6. Fast Workflow: reel_api() \u2192 reel_cast() \u2192 reel_direct() + reel_camera() \u2192 reel_check({ probeTimes?, probeNodes? }) (10 ms deterministic gate with deadCues[], ikResiduals[], shotTelemetry 9:16 crop & numeric motionProbe) \u2192 reel_preview() (native 2x2 contact sheet when visual confirmation helps) \u2192 present the live 60 FPS stage to the human operator!`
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

// src/core/background.ts
var REEL_BACKGROUND_PRESETS = {
  workshop_grid: {
    mode: "grid",
    preset: "workshop_grid",
    showGrid: true,
    topColor: "#14171c",
    strength: 1
  },
  golden_hour: {
    mode: "sky",
    preset: "golden_hour",
    showGrid: false,
    sunElevationDeg: 10,
    sunAzimuthDeg: 235,
    turbidity: 4.5,
    clouds: 0.28,
    strength: 0.95
  },
  daylight_sky: {
    mode: "sky",
    preset: "daylight_sky",
    showGrid: false,
    sunElevationDeg: 42,
    sunAzimuthDeg: 145,
    turbidity: 2.2,
    clouds: 0.38,
    strength: 1
  },
  overcast_studio: {
    mode: "gradient",
    preset: "overcast_studio",
    showGrid: false,
    topColor: "#c4cdd8",
    horizonColor: "#e2e6ec",
    bottomColor: "#8d939c",
    strength: 0.78
  },
  twilight: {
    mode: "gradient",
    preset: "twilight",
    showGrid: false,
    topColor: "#152042",
    horizonColor: "#d97b54",
    bottomColor: "#1a1824",
    stars: true,
    horizonSilhouette: "mountains",
    strength: 0.82
  },
  night_stars: {
    mode: "gradient",
    preset: "night_stars",
    showGrid: false,
    topColor: "#050814",
    horizonColor: "#131d36",
    bottomColor: "#07090f",
    stars: true,
    milkyWay: true,
    starDensity: 1.25,
    strength: 0.65
  },
  void_dark: {
    mode: "solid",
    preset: "void_dark",
    showGrid: false,
    topColor: "#14171c",
    strength: 0.85
  }
};
var REEL_BACKGROUND_PRESET_LIST = [
  { id: "workshop_grid", label: "Workshop Grid", shortLabel: "Grid", spec: REEL_BACKGROUND_PRESETS.workshop_grid },
  { id: "golden_hour", label: "Golden Hour Sky", shortLabel: "Golden Hour", spec: REEL_BACKGROUND_PRESETS.golden_hour },
  { id: "daylight_sky", label: "Daylight Sky", shortLabel: "Daylight", spec: REEL_BACKGROUND_PRESETS.daylight_sky },
  { id: "overcast_studio", label: "Overcast Studio", shortLabel: "Overcast", spec: REEL_BACKGROUND_PRESETS.overcast_studio },
  { id: "twilight", label: "Twilight Dusk", shortLabel: "Twilight", spec: REEL_BACKGROUND_PRESETS.twilight },
  { id: "night_stars", label: "Night Stars", shortLabel: "Night", spec: REEL_BACKGROUND_PRESETS.night_stars },
  { id: "void_dark", label: "Dark Cinema Void", shortLabel: "Void", spec: REEL_BACKGROUND_PRESETS.void_dark }
];
var REEL_BACKGROUND_PRESET_NAMES = Object.keys(REEL_BACKGROUND_PRESETS);
var VALID_MODES = /* @__PURE__ */ new Set(["grid", "sky", "gradient", "solid", "hdri"]);
var VALID_SILHOUETTES = /* @__PURE__ */ new Set(["none", "mountains", "hills", "observatory"]);
var HEX_COLOR_RE = /^#?[0-9a-fA-F]{6}$/;
function isBackgroundPreset(v) {
  return typeof v === "string" && v in REEL_BACKGROUND_PRESETS;
}
function cleanHex(v) {
  if (typeof v !== "string") return void 0;
  const s = v.trim();
  if (!HEX_COLOR_RE.test(s)) return void 0;
  return s.startsWith("#") ? s.toLowerCase() : `#${s.toLowerCase()}`;
}
function clampNum(v, min, max) {
  if (typeof v !== "number" || !Number.isFinite(v)) return void 0;
  return Math.max(min, Math.min(max, v));
}
function normalizeBackgroundSpec(raw) {
  if (raw === null || raw === void 0) return void 0;
  if (typeof raw === "string") {
    const key = raw.trim();
    if (isBackgroundPreset(key)) {
      return { ...REEL_BACKGROUND_PRESETS[key] };
    }
    if (VALID_MODES.has(key)) {
      return normalizeBackgroundSpec({ mode: key });
    }
    return void 0;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return void 0;
  const obj = raw;
  const presetKey = isBackgroundPreset(obj.preset) ? obj.preset : void 0;
  const base = presetKey ? { ...REEL_BACKGROUND_PRESETS[presetKey] } : {};
  const rawMode = typeof obj.mode === "string" && VALID_MODES.has(obj.mode) ? obj.mode : base.mode;
  if (!rawMode) return void 0;
  const mode = rawMode;
  const showGrid = typeof obj.showGrid === "boolean" ? obj.showGrid : typeof base.showGrid === "boolean" ? base.showGrid : mode === "grid";
  const out = {
    mode,
    ...presetKey ? { preset: presetKey } : {},
    showGrid
  };
  const strength = clampNum(obj.strength, 0.1, 4) ?? base.strength;
  if (strength !== void 0) out.strength = Math.round(strength * 100) / 100;
  const rawSil = typeof obj.horizonSilhouette === "string" && VALID_SILHOUETTES.has(obj.horizonSilhouette) ? obj.horizonSilhouette : base.horizonSilhouette;
  if (rawSil && rawSil !== "none" && (mode === "sky" || mode === "gradient")) {
    out.horizonSilhouette = rawSil;
  }
  if (mode === "sky") {
    out.sunElevationDeg = clampNum(obj.sunElevationDeg, -5, 90) ?? base.sunElevationDeg ?? 28;
    out.sunAzimuthDeg = clampNum(obj.sunAzimuthDeg, 0, 360) ?? base.sunAzimuthDeg ?? 210;
    out.turbidity = clampNum(obj.turbidity, 1, 12) ?? base.turbidity ?? 3;
    const clouds = clampNum(obj.clouds, 0, 1) ?? base.clouds;
    if (clouds !== void 0 && clouds > 0) out.clouds = Math.round(clouds * 100) / 100;
    const rot = clampNum(obj.rotationDeg, -360, 360) ?? base.rotationDeg;
    if (rot !== void 0) out.rotationDeg = rot;
  } else if (mode === "gradient") {
    out.topColor = cleanHex(obj.topColor) ?? base.topColor ?? "#1b2b4a";
    out.horizonColor = cleanHex(obj.horizonColor) ?? base.horizonColor ?? "#d49a6a";
    out.bottomColor = cleanHex(obj.bottomColor) ?? base.bottomColor ?? "#1a1c22";
    const stars = typeof obj.stars === "boolean" ? obj.stars : base.stars;
    if (stars) out.stars = true;
    const milkyWay = typeof obj.milkyWay === "boolean" ? obj.milkyWay : base.milkyWay;
    if (milkyWay) out.milkyWay = true;
    const starDensity = clampNum(obj.starDensity, 0.1, 3) ?? base.starDensity;
    if (starDensity !== void 0 && (stars || milkyWay)) out.starDensity = Math.round(starDensity * 100) / 100;
    const clouds = clampNum(obj.clouds, 0, 1) ?? base.clouds;
    if (clouds !== void 0 && clouds > 0) out.clouds = Math.round(clouds * 100) / 100;
    const rot = clampNum(obj.rotationDeg, -360, 360) ?? base.rotationDeg;
    if (rot !== void 0) out.rotationDeg = rot;
  } else if (mode === "solid" || mode === "grid") {
    const c = cleanHex(obj.topColor) ?? base.topColor;
    if (c) out.topColor = c;
  } else if (mode === "hdri") {
    const hdriPath = typeof obj.hdriPath === "string" && obj.hdriPath.trim() ? obj.hdriPath.trim() : base.hdriPath;
    if (hdriPath) out.hdriPath = hdriPath;
    const rot = clampNum(obj.rotationDeg, -360, 360) ?? base.rotationDeg;
    if (rot !== void 0) out.rotationDeg = rot;
  }
  return out;
}
function resolveBackgroundSpec(reelBg, sceneBg) {
  return normalizeBackgroundSpec(reelBg) ?? normalizeBackgroundSpec(sceneBg) ?? { ...REEL_BACKGROUND_PRESETS.workshop_grid };
}

// src/core/safe-frame.ts
var ASPECT_16_9 = 16 / 9;
var ASPECT_9_16 = 9 / 16;
var SAFE_9_16_IN_16_9_RATIO = ASPECT_9_16 / ASPECT_16_9;
function normalizeSafeFrameMode(raw) {
  if (raw === true || raw === "9:16" || raw === "9x16" || raw === "dual" || raw === "shorts") {
    return "9:16";
  }
  if (raw === false || raw === "off" || raw === "none") {
    return "off";
  }
  return void 0;
}
function computeSafeFramePreviewTileDims(size) {
  const clamped = Math.max(256, Math.min(1024, Math.trunc(Number.isFinite(size) ? size : 448)));
  const rawW = Math.min(768, Math.max(384, Math.round(clamped * 16 / 9 / 2) * 2));
  const height = Math.max(216, Math.round(rawW * 9 / 16 / 2) * 2);
  const width = Math.round(height * 16 / 9 / 2) * 2;
  return { width, height };
}

// src/core/ik.ts
var HAND_PRESETS = {
  open: { fingersCurlDeg: -12, thumbCurlDeg: -8 },
  relaxed: { fingersCurlDeg: 22, thumbCurlDeg: 15 },
  cup: { fingersCurlDeg: 48, thumbCurlDeg: 32 },
  hold: { fingersCurlDeg: 65, thumbCurlDeg: 48 },
  fist: { fingersCurlDeg: 98, thumbCurlDeg: 72 }
};
var HAND_PRESET_NAMES = Object.keys(HAND_PRESETS);
function isHandPresetName(v) {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(HAND_PRESETS, v);
}
function resolveHandFingerJoints(hierarchy, actorNode, side) {
  const rootPath = actorNode.rootPath;
  const prefix = `${actorNode.path}/`;
  const inSubtree = (j) => {
    const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
    if (!n) return false;
    if (n.path === actorNode.path || n.path.startsWith(prefix)) return true;
    return n.rootPath === rootPath;
  };
  const pickJoint = (roleMatches, nameRe) => {
    for (const j of hierarchy.joints) {
      if (!inSubtree(j)) continue;
      const r = j.role?.toLowerCase();
      if (r && roleMatches.includes(r)) {
        const node = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
        if (node) return { node, jointMeta: j };
      }
    }
    for (const j of hierarchy.joints) {
      if (!inSubtree(j)) continue;
      if (nameRe.test(j.name) || nameRe.test(j.node)) {
        const node = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
        if (node) return { node, jointMeta: j };
      }
    }
    return null;
  };
  const fingersRe = new RegExp(`(?:^|[_/-])fingers?_${side}(?:_curl)?$`, "i");
  const thumbRe = new RegExp(`(?:^|[_/-])thumb_${side}(?:_curl)?$`, "i");
  return {
    fingers: pickJoint([`hand_${side}.fingers_curl`, `hand_${side}.fingers`], fingersRe),
    thumb: pickJoint([`hand_${side}.thumb_curl`, `hand_${side}.thumb`], thumbRe)
  };
}
function expandPoseFrameJoints(hierarchy, actorNode, explicitJoints, handL, handR, resolveJointFn) {
  const out = {};
  const explicitCanon = /* @__PURE__ */ new Set();
  if (explicitJoints && typeof explicitJoints === "object") {
    for (const [k, v] of Object.entries(explicitJoints)) {
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const res = resolveJointFn(hierarchy, actorNode, k);
      const canon = res ? res.jointMeta?.name ?? res.node.path : k;
      out[canon] = v;
      explicitCanon.add(canon);
    }
  }
  const applySide = (side, preset) => {
    if (!preset || !isHandPresetName(preset)) return;
    const angles = HAND_PRESETS[preset];
    const hj = resolveHandFingerJoints(hierarchy, actorNode, side);
    if (hj.fingers) {
      const canon = hj.fingers.jointMeta.name;
      if (!explicitCanon.has(canon)) out[canon] = angles.fingersCurlDeg;
    }
    if (hj.thumb) {
      const canon = hj.thumb.jointMeta.name;
      if (!explicitCanon.has(canon)) out[canon] = angles.thumbCurlDeg;
    }
  };
  applySide("l", handL);
  applySide("r", handR);
  return out;
}
var DEG2RAD = Math.PI / 180;
var RAD2DEG = 180 / Math.PI;
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function wrapRad(a) {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
}
function vAdd(a, b) {
  return [nz(a[0] + b[0]), nz(a[1] + b[1]), nz(a[2] + b[2])];
}
function vSub(a, b) {
  return [nz(a[0] - b[0]), nz(a[1] - b[1]), nz(a[2] - b[2])];
}
function vScale(v, s) {
  return [nz(v[0] * s), nz(v[1] * s), nz(v[2] * s)];
}
function vDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function vCross(a, b) {
  return [
    nz(a[1] * b[2] - a[2] * b[1]),
    nz(a[2] * b[0] - a[0] * b[2]),
    nz(a[0] * b[1] - a[1] * b[0])
  ];
}
function vLen(v) {
  return Math.hypot(v[0], v[1], v[2]);
}
function vNorm(v, fallback = [0, 1, 0]) {
  const l = vLen(v);
  if (!Number.isFinite(l) || l < 1e-8) return [...fallback];
  return [nz(v[0] / l), nz(v[1] / l), nz(v[2] / l)];
}
function anyOrthogonal(v) {
  const ax = Math.abs(v[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  return vNorm(vCross(v, ax), [0, 0, 1]);
}
function mat4ToMat3(m) {
  return [
    m[0],
    m[4],
    m[8],
    m[1],
    m[5],
    m[9],
    m[2],
    m[6],
    m[10]
  ];
}
function mat3Transpose(m) {
  return [
    m[0],
    m[3],
    m[6],
    m[1],
    m[4],
    m[7],
    m[2],
    m[5],
    m[8]
  ];
}
function mat3Mul(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3 + 0] * b[0 * 3 + c] + a[r * 3 + 1] * b[1 * 3 + c] + a[r * 3 + 2] * b[2 * 3 + c];
    }
  }
  return out;
}
function mat3MulVec(m, v) {
  return [
    nz(m[0] * v[0] + m[1] * v[1] + m[2] * v[2]),
    nz(m[3] * v[0] + m[4] * v[1] + m[5] * v[2]),
    nz(m[6] * v[0] + m[7] * v[1] + m[8] * v[2])
  ];
}
function mat3FromCols(c0, c1, c2) {
  return [
    c0[0],
    c1[0],
    c2[0],
    c0[1],
    c1[1],
    c2[1],
    c0[2],
    c1[2],
    c2[2]
  ];
}
function rotAxisMat3(axisIdx, rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  if (axisIdx === 0) {
    return [1, 0, 0, 0, c, -s, 0, s, c];
  }
  if (axisIdx === 1) {
    return [c, 0, s, 0, 1, 0, -s, 0, c];
  }
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}
function mat3FrobDistSq(a, b) {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum;
}
function mat4TransformPoint(m, p) {
  return [
    nz(m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]),
    nz(m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]),
    nz(m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14])
  ];
}
function makeBasis(primary, secondaryHint) {
  const e0 = vNorm(primary, [0, 0, -1]);
  const proj = vSub(secondaryHint, vScale(e0, vDot(secondaryHint, e0)));
  const e1 = vLen(proj) > 1e-6 ? vNorm(proj) : anyOrthogonal(e0);
  const e2 = vCross(e0, e1);
  return mat3FromCols(e0, e1, e2);
}
function axisUnitVec(idx, sign) {
  if (idx === 0) return [sign, 0, 0];
  if (idx === 1) return [0, sign, 0];
  return [0, 0, sign];
}
function mat3AxisAngle(axis, rad) {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-8 || Math.abs(rad) < 1e-10) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  const x = axis[0] / len;
  const y = axis[1] / len;
  const z = axis[2] / len;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c
  ];
}
function solveArbitraryAxisGimbal(dofs, fkDegs, primaryRest, primaryDes, secondaryRest, secondaryDes) {
  const n = dofs.length;
  const degs = dofs.map((d, i) => {
    const r = d.jointMeta.range;
    const v = fkDegs[i] ?? 0;
    return r ? clamp(v, r[0], r[1]) : v;
  });
  const compose = (angles) => {
    let acc = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let i = 0; i < n; i++) {
      acc = mat3Mul(acc, mat3AxisAngle(dofs[i].axisVec, angles[i] * DEG2RAD));
    }
    return acc;
  };
  const evalLoss = (angles) => {
    const R = compose(angles);
    const pRec = mat3MulVec(R, primaryRest);
    let loss = 1 - vDot(pRec, primaryDes);
    if (secondaryRest && secondaryDes) {
      const sRec = mat3MulVec(R, secondaryRest);
      loss += (1 - vDot(sRec, secondaryDes)) * 0.25;
    }
    return loss;
  };
  const steps = [30, 12, 4, 1.2, 0.3];
  for (const step of steps) {
    for (let iter = 0; iter < 3; iter++) {
      let improved = false;
      for (let i = 0; i < n; i++) {
        const r = dofs[i].jointMeta.range;
        const lo = r ? r[0] : -180;
        const hi = r ? r[1] : 180;
        const cur = degs[i];
        let bestAngle = cur;
        let bestLoss = evalLoss(degs);
        for (const delta of [-step, step, -step * 2, step * 2]) {
          const cand = clamp(cur + delta, lo, hi);
          degs[i] = cand;
          const l = evalLoss(degs);
          if (l + 1e-9 < bestLoss) {
            bestLoss = l;
            bestAngle = cand;
            improved = true;
          }
        }
        degs[i] = bestAngle;
      }
      if (!improved) break;
    }
  }
  return degs.map((v) => nz(v));
}
function clampJointDeg(thetaRad, dof) {
  const rawJointDeg = thetaRad * RAD2DEG * dof.sign;
  const r = dof.jointMeta.range;
  const clamped = r ? clamp(rawJointDeg, r[0], r[1]) : rawJointDeg;
  return nz(clamped * dof.sign);
}
function decomposeThreeAxisGimbal(R, dofs, fkAxisDegs) {
  const i = dofs[0].idx;
  const j = dofs[1].idx;
  const k = dofs[2].idx;
  const p = (j - i + 3) % 3 === 1 ? 1 : -1;
  const sinB = clamp(p * R[i * 3 + k], -1, 1);
  const b1 = Math.asin(sinB);
  const cosB = Math.cos(b1);
  const candidates = [];
  if (Math.abs(cosB) > 1e-5) {
    const a1 = Math.atan2(-p * R[j * 3 + k], R[k * 3 + k]);
    const g1 = Math.atan2(-p * R[i * 3 + j], R[i * 3 + i]);
    candidates.push([a1, b1, g1]);
    const b2 = (b1 >= 0 ? Math.PI : -Math.PI) - b1;
    candidates.push([wrapRad(a1 + Math.PI), b2, wrapRad(g1 + Math.PI)]);
  } else {
    const a0 = Math.atan2(p * R[k * 3 + j], R[j * 3 + j]);
    candidates.push([a0, b1, 0]);
  }
  let bestDegs = [0, 0, 0];
  let bestScore = Infinity;
  for (const cand of candidates) {
    const degs = [
      clampJointDeg(cand[0], dofs[0]),
      clampJointDeg(cand[1], dofs[1]),
      clampJointDeg(cand[2], dofs[2])
    ];
    const rec = mat3Mul(
      mat3Mul(rotAxisMat3(i, degs[0] * DEG2RAD), rotAxisMat3(j, degs[1] * DEG2RAD)),
      rotAxisMat3(k, degs[2] * DEG2RAD)
    );
    const rotErr = mat3FrobDistSq(R, rec);
    const fkDist = (Math.abs(degs[0] - fkAxisDegs[0]) + Math.abs(degs[1] - fkAxisDegs[1]) + Math.abs(degs[2] - fkAxisDegs[2])) * 1e-5;
    const score = rotErr + fkDist;
    if (score < bestScore) {
      bestScore = score;
      bestDegs = degs;
    }
  }
  return bestDegs;
}
function solveTwoAxisAim(v0, vDes, dofs, fkAxisDegs, secondary0, secondaryDes) {
  const a0 = dofs[0].idx;
  const a1 = dofs[1].idx;
  const m1 = (a1 + 1) % 3;
  const n1 = (a1 + 2) % 3;
  const m0 = (a0 + 1) % 3;
  const n0 = (a0 + 2) % 3;
  const A = a0 === m1 ? v0[m1] : v0[n1];
  const B = a0 === m1 ? -v0[n1] : v0[m1];
  const C = vDes[a0];
  const R_ab = Math.hypot(A, B);
  const t1Cands = [];
  if (R_ab > 1e-7) {
    const phi = Math.atan2(B, A);
    const cosD = clamp(C / R_ab, -1, 1);
    const delta = Math.acos(cosD);
    t1Cands.push(wrapRad(phi + delta));
    if (delta > 1e-5) t1Cands.push(wrapRad(phi - delta));
  } else {
    t1Cands.push(0);
  }
  let best = [0, 0];
  let bestScore = Infinity;
  for (const t1 of t1Cands) {
    const vMid = mat3MulVec(rotAxisMat3(a1, t1), v0);
    const t0 = Math.hypot(vMid[m0], vMid[n0]) > 1e-7 && Math.hypot(vDes[m0], vDes[n0]) > 1e-7 ? wrapRad(Math.atan2(vDes[n0], vDes[m0]) - Math.atan2(vMid[n0], vMid[m0])) : 0;
    const deg0 = clampJointDeg(t0, dofs[0]);
    const deg1 = clampJointDeg(t1, dofs[1]);
    const R = mat3Mul(rotAxisMat3(a0, deg0 * DEG2RAD), rotAxisMat3(a1, deg1 * DEG2RAD));
    const vRec = mat3MulVec(R, v0);
    const primErr = 1 - vDot(vRec, vDes);
    let secErr = 0;
    if (secondary0 && secondaryDes) {
      const sRec = mat3MulVec(R, secondary0);
      secErr = (1 - vDot(sRec, secondaryDes)) * 0.08;
    }
    const fkDist = (Math.abs(deg0 - fkAxisDegs[0]) + Math.abs(deg1 - fkAxisDegs[1])) * 1e-5;
    const score = primErr + secErr + fkDist;
    if (score < bestScore) {
      bestScore = score;
      best = [deg0, deg1];
    }
  }
  return best;
}
function solveOneAxisAim(v0, vDes, dof) {
  const a0 = dof.idx;
  const m0 = (a0 + 1) % 3;
  const n0 = (a0 + 2) % 3;
  if (Math.hypot(v0[m0], v0[n0]) < 1e-7 || Math.hypot(vDes[m0], vDes[n0]) < 1e-7) {
    return 0;
  }
  const t0 = wrapRad(Math.atan2(vDes[n0], vDes[m0]) - Math.atan2(v0[n0], v0[m0]));
  return clampJointDeg(t0, dof);
}
function solveGimbalForRotation(R, dofs, fkAxisDegs, primaryRest, primaryDes, secondaryRest, secondaryDes) {
  if (dofs.length === 0) return [];
  if (dofs.some((d) => d.isArbitraryAxis)) {
    return solveArbitraryAxisGimbal(dofs, fkAxisDegs, primaryRest, primaryDes, secondaryRest, secondaryDes);
  }
  if (dofs.length >= 3) {
    const distinct = [];
    const seen = /* @__PURE__ */ new Set();
    for (const d of dofs) {
      if (!seen.has(d.idx)) {
        seen.add(d.idx);
        distinct.push(d);
      }
      if (distinct.length === 3) break;
    }
    if (distinct.length === 3) {
      const fk3 = [
        fkAxisDegs[dofs.indexOf(distinct[0])] ?? 0,
        fkAxisDegs[dofs.indexOf(distinct[1])] ?? 0,
        fkAxisDegs[dofs.indexOf(distinct[2])] ?? 0
      ];
      const sol3 = decomposeThreeAxisGimbal(R, [distinct[0], distinct[1], distinct[2]], fk3);
      return dofs.map((d) => {
        const k = distinct.indexOf(d);
        return k >= 0 ? sol3[k] : 0;
      });
    }
  }
  if (dofs.length >= 2 && dofs[0].idx !== dofs[1].idx) {
    const sol2 = solveTwoAxisAim(
      primaryRest,
      primaryDes,
      [dofs[0], dofs[1]],
      [fkAxisDegs[0] ?? 0, fkAxisDegs[1] ?? 0],
      secondaryRest,
      secondaryDes
    );
    return dofs.map((_, i) => i < 2 ? sol2[i] : 0);
  }
  const sol1 = solveOneAxisAim(primaryRest, primaryDes, dofs[0]);
  return dofs.map((_, i) => i === 0 ? sol1 : 0);
}
var SHOULDER_RE = /(?:^|[_/-])(sh|shoulder)(?:$|[_/-]|[lr0-9])/i;
var ELBOW_RE = /(?:^|[_/-])(elb|elbow)(?:$|[_/-]|[lr0-9])/i;
var WRIST_RE = /(?:^|[_/-])(wri|wrist)(?:$|[_/-]|[lr0-9])/i;
var GRIP_RE = /(?:^|[_/-])grip(?:$|[_/-]|[lr0-9])/i;
function inferSideFromText(text) {
  if (/(?:^|[_/-])(left|l)(?:$|[_/-]|\.)/i.test(text) || /_l_/i.test(text) || /_l$/i.test(text)) return "l";
  if (/(?:^|[_/-])(right|r)(?:$|[_/-]|\.)/i.test(text) || /_r_/i.test(text) || /_r$/i.test(text)) return "r";
  return null;
}
function resolveAxisFromMeta(jointMeta) {
  if (Array.isArray(jointMeta.axisVec) && jointMeta.axisVec.length === 3) {
    const len = Math.hypot(jointMeta.axisVec[0], jointMeta.axisVec[1], jointMeta.axisVec[2]);
    if (len > 1e-6) {
      const av = [jointMeta.axisVec[0] / len, jointMeta.axisVec[1] / len, jointMeta.axisVec[2] / len];
      const abs = [Math.abs(av[0]), Math.abs(av[1]), Math.abs(av[2])];
      let best = 2;
      if (abs[0] >= abs[1] && abs[0] >= abs[2]) best = 0;
      else if (abs[1] >= abs[0] && abs[1] >= abs[2]) best = 1;
      else best = 2;
      const isArbitraryAxis = abs[best] < 0.9998;
      return { idx: best, sign: av[best] < 0 ? -1 : 1, axisVec: av, isArbitraryAxis };
    }
  }
  const ax = jointMeta.axis;
  if (typeof ax === "string") {
    const clean = ax.trim().toUpperCase();
    const sign = clean.startsWith("-") ? -1 : 1;
    const ch = clean.replace(/^[+-]/, "");
    if (ch === "X") return { idx: 0, sign, axisVec: [sign, 0, 0], isArbitraryAxis: false };
    if (ch === "Y") return { idx: 1, sign, axisVec: [0, sign, 0], isArbitraryAxis: false };
    if (ch === "Z") return { idx: 2, sign, axisVec: [0, 0, sign], isArbitraryAxis: false };
  } else if (Array.isArray(ax) && ax.length >= 3) {
    const len = Math.hypot(ax[0], ax[1], ax[2]);
    const av = len > 1e-6 ? [ax[0] / len, ax[1] / len, ax[2] / len] : [1, 0, 0];
    const abs = [Math.abs(av[0]), Math.abs(av[1]), Math.abs(av[2])];
    let best = 2;
    if (abs[0] >= abs[1] && abs[0] >= abs[2]) best = 0;
    else if (abs[1] >= abs[0] && abs[1] >= abs[2]) best = 1;
    else best = 2;
    const isArbitraryAxis = abs[best] < 0.9998;
    return { idx: best, sign: av[best] < 0 ? -1 : 1, axisVec: av, isArbitraryAxis };
  }
  return { idx: 0, sign: 1, axisVec: [1, 0, 0], isArbitraryAxis: false };
}
function findDescendantGrip(node) {
  if (node.isAnchor && (node.role?.endsWith(".grip") || GRIP_RE.test(node.nodeName))) {
    return node;
  }
  for (const c of node.children) {
    const hit = findDescendantGrip(c);
    if (hit) return hit;
  }
  return null;
}
function discoverArmChain(hierarchy, endName) {
  const rawNode = hierarchy.byName.get(endName) ?? hierarchy.nodeByJointName.get(endName);
  if (!rawNode) return null;
  const endNode = rawNode.isAnchor ? rawNode : findDescendantGrip(rawNode) ?? rawNode;
  const rootActor = hierarchy.byName.get(endNode.rootPath);
  if (!rootActor) return null;
  const ancestors = [];
  let cur = endNode;
  while (cur) {
    ancestors.push(cur);
    cur = cur.parentPath ? hierarchy.byName.get(cur.parentPath) : void 0;
  }
  ancestors.reverse();
  const shoulderDofs = [];
  const elbowDofs = [];
  const wristDofs = [];
  const classifyJoint = (j, node) => {
    const role = j.role?.toLowerCase() ?? "";
    if (role.includes(".shoulder")) return "shoulder";
    if (role.includes(".elbow")) return "elbow";
    if (role.includes(".wrist")) return "wrist";
    if (SHOULDER_RE.test(j.name) || SHOULDER_RE.test(node.nodeName)) return "shoulder";
    if (ELBOW_RE.test(j.name) || ELBOW_RE.test(node.nodeName)) return "elbow";
    if (WRIST_RE.test(j.name) || WRIST_RE.test(node.nodeName)) return "wrist";
    return null;
  };
  for (const anc of ancestors) {
    const nodeJoints = hierarchy.joints.filter((j) => j.nodePath === anc.path);
    const sorted = nodeJoints.map((j) => {
      const ax = resolveAxisFromMeta(j);
      return {
        node: anc,
        jointMeta: j,
        idx: ax.idx,
        sign: ax.sign,
        axisVec: ax.axisVec,
        isArbitraryAxis: ax.isArbitraryAxis
      };
    }).sort((a, b) => b.idx - a.idx);
    for (const dof of sorted) {
      const cls = classifyJoint(dof.jointMeta, anc);
      if (cls === "shoulder") shoulderDofs.push(dof);
      else if (cls === "elbow") elbowDofs.push(dof);
      else if (cls === "wrist") wristDofs.push(dof);
    }
  }
  if (shoulderDofs.length === 0 || elbowDofs.length === 0) return null;
  const elbowDof = elbowDofs[0];
  const outermostShoulder = shoulderDofs[0];
  const parentOfShoulderPath = outermostShoulder.node.parentPath;
  const side = inferSideFromText(endNode.role ?? "") ?? inferSideFromText(endNode.nodeName) ?? inferSideFromText(outermostShoulder.jointMeta.role ?? "") ?? inferSideFromText(outermostShoulder.jointMeta.name);
  const S0 = [...outermostShoulder.jointMeta.positionMm];
  const E0 = [...elbowDof.jointMeta.positionMm];
  const G0 = endNode.isAnchor ? [...endNode.originMm] : [...endNode.centerMm];
  const W0 = wristDofs.length > 0 ? [...wristDofs[0].jointMeta.positionMm] : [...G0];
  const u0 = vSub(E0, S0);
  const f0 = vSub(W0, E0);
  const L1 = vLen(u0);
  const L2 = vLen(f0);
  if (L1 < 5 || L2 < 5) return null;
  const u0Hat = vNorm(u0, [0, 0, -1]);
  const f0Hat = vNorm(f0, u0Hat);
  const h0Vec = vSub(G0, W0);
  const Lh = vLen(h0Vec);
  const h0Hat = Lh > 2 ? vNorm(h0Vec, f0Hat) : [f0Hat[0], f0Hat[1], f0Hat[2]];
  const handJoints = side ? resolveHandFingerJoints(hierarchy, rootActor, side) : { fingers: null, thumb: null };
  let n0Hat;
  if (endNode.anchorNormal) {
    n0Hat = vNorm(endNode.anchorNormal, [0, 1, 0]);
  } else if (handJoints.fingers) {
    const fAx = resolveAxisFromMeta(handJoints.fingers.jointMeta);
    const fAxisVec = axisUnitVec(fAx.idx, fAx.sign);
    const curlDir = vCross(fAxisVec, h0Hat);
    n0Hat = vLen(curlDir) > 1e-4 ? vNorm(curlDir) : [0, 1, 0];
  } else {
    const perpH = vSub(h0Vec, vScale(f0Hat, vDot(h0Vec, f0Hat)));
    n0Hat = vLen(perpH) > 2 ? vNorm(perpH) : [0, 1, 0];
  }
  const eRawAxis = axisUnitVec(elbowDof.idx, elbowDof.sign);
  const eRange = elbowDof.jointMeta.range;
  const elbowBendSign = eRange && Math.abs(eRange[0]) > Math.abs(eRange[1]) ? -1 : 1;
  const elbowBendAxis0 = vNorm(vScale(eRawAxis, elbowBendSign), [1, 0, 0]);
  const restElbowBendRad = Math.atan2(vDot(vCross(u0Hat, f0Hat), elbowBendAxis0), vDot(u0Hat, f0Hat));
  const backDir = vNorm(vScale(vCross(elbowBendAxis0, u0Hat), -1), [0, -1, 0]);
  const outXY = [S0[0] - rootActor.centerMm[0], S0[1] - rootActor.centerMm[1], 0];
  const outDir = vLen(outXY) > 10 ? vNorm(outXY) : [0, 0, 0];
  const downDir = [0, 0, -1];
  const defaultPole0 = vNorm(
    vAdd(vAdd(vScale(backDir, 0.72), vScale(outDir, 0.52)), vScale(downDir, 0.28)),
    backDir
  );
  return {
    rootActor,
    endNode,
    side,
    parentOfShoulderPath,
    shoulderDofs,
    elbowDof,
    wristDofs,
    fingersJoint: handJoints.fingers,
    thumbJoint: handJoints.thumb,
    S0,
    E0,
    W0,
    G0,
    L1,
    L2,
    Lh,
    u0Hat,
    f0Hat,
    h0Vec,
    h0Hat,
    n0Hat,
    elbowBendAxis0,
    elbowBendSign,
    restElbowBendRad,
    defaultPole0
  };
}
function solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs) {
  const R_parent = mat4ToMat3(parentMat);
  const R_parentT = mat3Transpose(R_parent);
  const S = mat4TransformPoint(parentMat, chain.S0);
  const D = vSub(targetWristMm, S);
  const rawDist = vLen(D);
  const minDist = Math.abs(chain.L1 - chain.L2) + 0.01;
  const maxDist = (chain.L1 + chain.L2) * 0.9995;
  const d = clamp(rawDist, minDist, maxDist);
  const dir = rawDist > 1e-5 ? vScale(D, 1 / rawDist) : mat3MulVec(R_parent, chain.u0Hat);
  const poleProj = vSub(poleWorld, vScale(dir, vDot(poleWorld, dir)));
  const bendPerp = vLen(poleProj) > 1e-5 ? vNorm(poleProj) : anyOrthogonal(dir);
  const cosAlpha = clamp((chain.L1 * chain.L1 + d * d - chain.L2 * chain.L2) / (2 * chain.L1 * d), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const cosBeta = clamp((chain.L1 * chain.L1 + chain.L2 * chain.L2 - d * d) / (2 * chain.L1 * chain.L2), -1, 1);
  const elbowFlexRad = Math.PI - Math.acos(cosBeta);
  const clampedTargetWrist = vAdd(S, vScale(dir, d));
  const elbowWorld = vAdd(
    S,
    vAdd(vScale(dir, chain.L1 * cosAlpha), vScale(bendPerp, chain.L1 * sinAlpha))
  );
  const uDes = vNorm(vSub(elbowWorld, S), dir);
  const fDes = vNorm(vSub(clampedTargetWrist, elbowWorld), dir);
  const eDes = sinAlpha > 1e-4 ? vNorm(vCross(uDes, fDes), vCross(bendPerp, dir)) : vNorm(vCross(bendPerp, dir));
  const uLoc = mat3MulVec(R_parentT, uDes);
  const eLoc = mat3MulVec(R_parentT, eDes);
  const B0 = makeBasis(chain.u0Hat, chain.elbowBendAxis0);
  const Bdes = makeBasis(uLoc, eLoc);
  const R_sh_local = mat3Mul(Bdes, mat3Transpose(B0));
  const shoulderAxisDegs = solveGimbalForRotation(
    R_sh_local,
    chain.shoulderDofs,
    fkShoulderDegs,
    chain.u0Hat,
    uLoc,
    chain.elbowBendAxis0,
    eLoc
  );
  const deltaElbowRad = elbowFlexRad - chain.restElbowBendRad;
  const rawElbowJointDeg = deltaElbowRad * RAD2DEG * chain.elbowBendSign;
  const eRange = chain.elbowDof.jointMeta.range;
  const clampedJointDeg = eRange ? clamp(rawElbowJointDeg, eRange[0], eRange[1]) : rawElbowJointDeg;
  const elbowAxisDeg = nz(clampedJointDeg * chain.elbowDof.sign);
  return { shoulderAxisDegs, elbowAxisDeg, forearmDirWorld: fDes, elbowWorld };
}
function buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, forearmDirWorld) {
  const nDes = vNorm(desiredPalmNormalWorld, [0, 1, 0]);
  const hProj = vSub(forearmDirWorld, vScale(nDes, vDot(forearmDirWorld, nDes)));
  const hDes = vLen(hProj) > 1e-4 ? vNorm(hProj) : anyOrthogonal(nDes);
  const B0 = makeBasis(chain.n0Hat, chain.h0Hat);
  const Bdes = makeBasis(nDes, hDes);
  return mat3Mul(Bdes, mat3Transpose(B0));
}
function solveSingleArmIK(access, input) {
  const { chain, targetGripMm, desiredPalmNormalWorld, poleOverrideWorld, clearancePlaneZ, weight, handPose } = input;
  const w = clamp(weight, 0, 1);
  if (w <= 1e-5) return null;
  const getDofDeg = (dof) => access.getJointAngleDeg ? access.getJointAngleDeg(dof) : access.getAxisRotDeg(dof.node.path, dof.idx);
  const setDofDeg = (dof, deg) => {
    if (access.setJointAngleDeg) {
      access.setJointAngleDeg(dof, deg);
    } else {
      access.setAxisRotDeg(dof.node.path, dof.jointMeta.positionMm, dof.idx, deg);
    }
  };
  const fkShoulderDegs = chain.shoulderDofs.map(getDofDeg);
  const fkElbowDeg = getDofDeg(chain.elbowDof);
  const fkWristDegs = chain.wristDofs.map(getDofDeg);
  const parentMat = access.getWorldMatrix(chain.parentOfShoulderPath);
  const R_parent = mat4ToMat3(parentMat);
  const S = mat4TransformPoint(parentMat, chain.S0);
  let poleWorld = poleOverrideWorld ? vNorm(poleOverrideWorld) : vNorm(mat3MulVec(R_parent, chain.defaultPole0));
  let targetWristMm = [...targetGripMm];
  let desiredHandWorldRot = null;
  if (chain.Lh > 1e-3) {
    if (desiredPalmNormalWorld) {
      const fInit = vNorm(vSub(targetGripMm, S), mat3MulVec(R_parent, chain.f0Hat));
      desiredHandWorldRot = buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, fInit);
      targetWristMm = vSub(targetGripMm, mat3MulVec(desiredHandWorldRot, chain.h0Vec));
      const pass1 = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs);
      desiredHandWorldRot = buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, pass1.forearmDirWorld);
      targetWristMm = vSub(targetGripMm, mat3MulVec(desiredHandWorldRot, chain.h0Vec));
    } else {
      const fInit = vNorm(vSub(targetGripMm, S), mat3MulVec(R_parent, chain.f0Hat));
      targetWristMm = vSub(targetGripMm, vScale(fInit, chain.Lh));
      const pass1 = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs);
      targetWristMm = vSub(targetGripMm, vScale(pass1.forearmDirWorld, chain.Lh));
    }
  } else if (desiredPalmNormalWorld) {
    const fInit = vNorm(vSub(targetGripMm, S), mat3MulVec(R_parent, chain.f0Hat));
    desiredHandWorldRot = buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, fInit);
  }
  const hasClearance = typeof clearancePlaneZ === "number" && Number.isFinite(clearancePlaneZ);
  if (hasClearance && targetWristMm[2] < clearancePlaneZ) {
    targetWristMm = [targetWristMm[0], targetWristMm[1], nz(clearancePlaneZ)];
  }
  let solved = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs);
  if (hasClearance && solved.elbowWorld[2] < clearancePlaneZ) {
    for (let step = 1; step <= 3 && solved.elbowWorld[2] < clearancePlaneZ; step++) {
      poleWorld = vNorm([poleWorld[0], poleWorld[1], poleWorld[2] + 0.75 * step], [0, 0, 1]);
      solved = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs);
    }
  }
  const maxReachMm = nz(chain.L1 + chain.L2);
  const targetReachMm = nz(vLen(vSub(targetWristMm, S)));
  const clamped = targetReachMm > maxReachMm * 0.9995;
  for (let i = 0; i < chain.shoulderDofs.length; i++) {
    const dof = chain.shoulderDofs[i];
    const fk = fkShoulderDegs[i];
    const ik = solved.shoulderAxisDegs[i];
    setDofDeg(dof, nz(fk + (ik - fk) * w));
  }
  const elbowTargetDeg = chain.elbowDof.isArbitraryAxis ? nz(solved.elbowAxisDeg * chain.elbowDof.sign) : solved.elbowAxisDeg;
  setDofDeg(chain.elbowDof, nz(fkElbowDeg + (elbowTargetDeg - fkElbowDeg) * w));
  access.propagateActor(chain.rootActor);
  if (chain.wristDofs.length > 0 && desiredPalmNormalWorld) {
    const forearmNodePath = chain.wristDofs[0].node.parentPath;
    const R_forearm = mat4ToMat3(access.getWorldMatrix(forearmNodePath));
    const R_handDes = desiredHandWorldRot ?? buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, solved.forearmDirWorld);
    const R_wri_local = mat3Mul(mat3Transpose(R_forearm), R_handDes);
    const nLoc = mat3MulVec(mat3Transpose(R_forearm), vNorm(desiredPalmNormalWorld));
    const hLoc = mat3MulVec(R_wri_local, chain.h0Hat);
    const ikWristDegs = solveGimbalForRotation(
      R_wri_local,
      chain.wristDofs,
      fkWristDegs,
      chain.n0Hat,
      nLoc,
      chain.h0Hat,
      hLoc
    );
    for (let i = 0; i < chain.wristDofs.length; i++) {
      const dof = chain.wristDofs[i];
      const fk = fkWristDegs[i];
      const ik = ikWristDegs[i];
      setDofDeg(dof, nz(fk + (ik - fk) * w));
    }
    if (chain.Lh > 1e-3 && w > 0.5) {
      access.propagateActor(chain.rootActor);
      const R_handActual = mat4ToMat3(access.getWorldMatrix(chain.endNode.path));
      const actualOff = mat3MulVec(R_handActual, chain.h0Vec);
      const desOff = mat3MulVec(R_handDes, chain.h0Vec);
      if (vLen(vSub(actualOff, desOff)) > 1) {
        const compWristTarget = vSub(targetGripMm, actualOff);
        const compSolved = solveArmGeometryPass(chain, parentMat, compWristTarget, poleWorld, fkShoulderDegs);
        for (let i = 0; i < chain.shoulderDofs.length; i++) {
          const dof = chain.shoulderDofs[i];
          const fk = fkShoulderDegs[i];
          const ik = compSolved.shoulderAxisDegs[i];
          setDofDeg(dof, nz(fk + (ik - fk) * w));
        }
        const compElbowDeg = chain.elbowDof.isArbitraryAxis ? nz(compSolved.elbowAxisDeg * chain.elbowDof.sign) : compSolved.elbowAxisDeg;
        setDofDeg(chain.elbowDof, nz(fkElbowDeg + (compElbowDeg - fkElbowDeg) * w));
      }
    }
  }
  if (handPose && isHandPresetName(handPose)) {
    const preset = HAND_PRESETS[handPose];
    const blendFinger = (entry, targetJointDeg) => {
      if (!entry) return;
      const ax = resolveAxisFromMeta(entry.jointMeta);
      const dof = {
        node: entry.node,
        jointMeta: entry.jointMeta,
        idx: ax.idx,
        sign: ax.sign,
        axisVec: ax.axisVec,
        isArbitraryAxis: ax.isArbitraryAxis
      };
      const range = entry.jointMeta.range;
      const clampedJoint = range ? clamp(targetJointDeg, range[0], range[1]) : targetJointDeg;
      const targetDeg = dof.isArbitraryAxis ? clampedJoint : clampedJoint * ax.sign;
      const fkDeg = getDofDeg(dof);
      setDofDeg(dof, nz(fkDeg + (targetDeg - fkDeg) * w));
    };
    blendFinger(chain.fingersJoint, preset.fingersCurlDeg);
    blendFinger(chain.thumbJoint, preset.thumbCurlDeg);
  }
  access.propagateActor(chain.rootActor);
  return {
    clamped,
    targetReachMm,
    maxReachMm,
    elbowWorld: solved.elbowWorld
  };
}
function projectMutuallyReachable(T, S_A, maxR_A, S_B, maxR_B) {
  let p = [...T];
  const clampToBall = (pt, center, r) => {
    const d = vSub(pt, center);
    const dist = vLen(d);
    if (dist <= r || dist < 1e-6) return pt;
    return vAdd(center, vScale(d, r / dist));
  };
  for (let iter = 0; iter < 8; iter++) {
    p = clampToBall(p, S_A, maxR_A);
    p = clampToBall(p, S_B, maxR_B);
  }
  return p;
}
function solveHandLock(access, input) {
  const {
    fromChain,
    toChain,
    toWorldPointMm,
    toCenterMm,
    midpointOffsetMm,
    mode,
    weight,
    handPose,
    partnerHandPose,
    pole,
    clearancePlaneZ
  } = input;
  const w = clamp(weight, 0, 1);
  if (w <= 1e-5) return null;
  const isDualPartner = toChain !== null && (mode === "palm_to_palm" || mode === "midpoint") && toChain.rootActor.path !== fromChain.rootActor.path;
  if (isDualPartner && toChain) {
    const matA = access.getWorldMatrix(fromChain.endNode.path);
    const matB = access.getWorldMatrix(toChain.endNode.path);
    const G_fk_A = mat4TransformPoint(matA, fromChain.G0);
    const G_fk_B = mat4TransformPoint(matB, toChain.G0);
    const S_A = mat4TransformPoint(access.getWorldMatrix(fromChain.parentOfShoulderPath), fromChain.S0);
    const S_B = mat4TransformPoint(access.getWorldMatrix(toChain.parentOfShoulderPath), toChain.S0);
    const maxR_A = (fromChain.L1 + fromChain.L2) * 0.985 + fromChain.Lh * 0.85;
    const maxR_B = (toChain.L1 + toChain.L2) * 0.985 + toChain.Lh * 0.85;
    const off = midpointOffsetMm ?? [0, 0, 0];
    const rawMid = [
      nz((G_fk_A[0] + G_fk_B[0]) * 0.5 + off[0]),
      nz((G_fk_A[1] + G_fk_B[1]) * 0.5 + off[1]),
      nz((G_fk_A[2] + G_fk_B[2]) * 0.5 + off[2])
    ];
    const targetMid = projectMutuallyReachable(rawMid, S_A, maxR_A, S_B, maxR_B);
    let nDesA = null;
    let nDesB = null;
    if (mode === "palm_to_palm") {
      const nFkA = mat3MulVec(mat4ToMat3(matA), fromChain.n0Hat);
      const nFkB = mat3MulVec(mat4ToMat3(matB), toChain.n0Hat);
      const shoulderDir = vSub(S_B, S_A);
      const naturalAxis = vAdd(vSub(nFkA, nFkB), vScale(vNorm(shoulderDir, [0, 1, 0]), 0.5));
      nDesA = vLen(naturalAxis) > 1e-4 ? vNorm(naturalAxis) : vNorm(shoulderDir, [0, 1, 0]);
      nDesB = vScale(nDesA, -1);
    }
    const resA = solveSingleArmIK(access, {
      chain: fromChain,
      targetGripMm: targetMid,
      desiredPalmNormalWorld: nDesA,
      poleOverrideWorld: pole ?? null,
      clearancePlaneZ,
      weight: w,
      handPose
    });
    solveSingleArmIK(access, {
      chain: toChain,
      targetGripMm: targetMid,
      desiredPalmNormalWorld: nDesB,
      poleOverrideWorld: null,
      clearancePlaneZ,
      weight: w,
      handPose: partnerHandPose ?? handPose
    });
    return resA;
  }
  let desiredPalmNormal = null;
  if (mode === "palm_to_target") {
    const towardCenter = vSub(toCenterMm, toWorldPointMm);
    if (vLen(towardCenter) > 3) {
      desiredPalmNormal = vNorm(towardCenter);
    } else {
      const parentMat = access.getWorldMatrix(fromChain.parentOfShoulderPath);
      const S_A = mat4TransformPoint(parentMat, fromChain.S0);
      const reachDir = vNorm(vSub(toWorldPointMm, S_A), [0, 1, 0]);
      const naturalPalm = mat3MulVec(mat4ToMat3(parentMat), fromChain.n0Hat);
      const perp = vSub(naturalPalm, vScale(reachDir, vDot(naturalPalm, reachDir)));
      desiredPalmNormal = vLen(perp) > 1e-3 ? vNorm(perp) : anyOrthogonal(reachDir);
    }
  } else if (mode === "palm_to_palm" && toChain) {
    const matB = access.getWorldMatrix(toChain.endNode.path);
    const nB = mat3MulVec(mat4ToMat3(matB), toChain.n0Hat);
    desiredPalmNormal = vScale(vNorm(nB, [0, -1, 0]), -1);
  }
  return solveSingleArmIK(access, {
    chain: fromChain,
    targetGripMm: toWorldPointMm,
    desiredPalmNormalWorld: desiredPalmNormal,
    poleOverrideWorld: pole ?? null,
    clearancePlaneZ,
    weight: w,
    handPose
  });
}
function classifyLegJoint(j, node) {
  const r = j.role?.toLowerCase() ?? "";
  if (r.includes(".hip") || r.endsWith("_hip")) return "hip";
  if (r.includes(".knee") || r.endsWith("_knee")) return "knee";
  if (r.includes(".ankle") || r.endsWith("_ankle")) return "ankle";
  const txt = `${j.name} ${node.nodeName}`.toLowerCase();
  if (/(?:^|[_/-])(hip|thigh)(?:$|[_/-])/.test(txt)) return "hip";
  if (/(?:^|[_/-])(knee|shin|calf)(?:$|[_/-])/.test(txt)) return "knee";
  if (/(?:^|[_/-])(ank|ankle|foot)(?:$|[_/-])/.test(txt)) return "ankle";
  return null;
}
function discoverLegChain(hierarchy, actorNode, side) {
  const rootActor = hierarchy.byName.get(actorNode.rootPath) ?? actorNode;
  const prefix = `${rootActor.path}/`;
  const sideRe = side === "l" ? /(?:^|[_/-])(l|left)(?:$|[_/-])/i : /(?:^|[_/-])(r|right)(?:$|[_/-])/i;
  const uniqueNodes = [...new Map([...hierarchy.byName.values()].map((n) => [n.path, n])).values()];
  let endNode = null;
  for (const n of uniqueNodes) {
    if (n.path !== rootActor.path && !n.path.startsWith(prefix)) continue;
    const r = n.role?.toLowerCase() ?? "";
    if (r === `foot_${side}.sole` || r === `sole_${side}`) {
      endNode = n;
      break;
    }
  }
  if (!endNode) {
    for (const n of uniqueNodes) {
      if (n.path !== rootActor.path && !n.path.startsWith(prefix)) continue;
      if (/(?:^|[_/-])sole(?:$|[_/-])/i.test(n.nodeName) && sideRe.test(n.nodeName)) {
        endNode = n;
        break;
      }
    }
  }
  if (!endNode) {
    for (const n of uniqueNodes) {
      if (n.path !== rootActor.path && !n.path.startsWith(prefix)) continue;
      if (/(?:^|[_/-])(foot|boot|shoe|toe|ank|ankle)(?:$|[_/-])/i.test(n.nodeName) && sideRe.test(n.nodeName)) {
        endNode = n;
        break;
      }
    }
  }
  if (!endNode) return null;
  const ancestors = [];
  let cur = endNode;
  while (cur) {
    ancestors.push(cur);
    if (cur.path === rootActor.path) break;
    cur = cur.parentPath ? hierarchy.byName.get(cur.parentPath) ?? null : null;
  }
  ancestors.reverse();
  const hipDofs = [];
  const kneeDofs = [];
  const ankleDofs = [];
  for (const anc of ancestors) {
    const jlist = hierarchy.joints.filter((j) => j.nodePath ? j.nodePath === anc.path : j.node === anc.nodeName);
    const sorted = jlist.map((j) => {
      const ax = resolveAxisFromMeta(j);
      return {
        node: anc,
        jointMeta: j,
        idx: ax.idx,
        sign: ax.sign,
        axisVec: ax.axisVec,
        isArbitraryAxis: ax.isArbitraryAxis
      };
    }).sort((a, b) => b.idx - a.idx);
    for (const dof of sorted) {
      const cls = classifyLegJoint(dof.jointMeta, anc);
      if (cls === "hip") hipDofs.push(dof);
      else if (cls === "knee") kneeDofs.push(dof);
      else if (cls === "ankle") ankleDofs.push(dof);
    }
  }
  if (hipDofs.length === 0 || kneeDofs.length === 0) return null;
  const kneeDof = kneeDofs[0];
  const outermostHip = hipDofs[0];
  const parentOfHipPath = outermostHip.node.parentPath;
  const S0 = [...outermostHip.jointMeta.positionMm];
  const E0 = [...kneeDof.jointMeta.positionMm];
  const G0 = endNode.isAnchor ? [...endNode.originMm] : [nz((endNode.bboxMm.min[0] + endNode.bboxMm.max[0]) * 0.5), nz((endNode.bboxMm.min[1] + endNode.bboxMm.max[1]) * 0.5), nz(endNode.bboxMm.min[2])];
  const W0 = ankleDofs.length > 0 ? [...ankleDofs[0].jointMeta.positionMm] : [...G0];
  const u0 = vSub(E0, S0);
  const f0 = vSub(W0, E0);
  const L1 = vLen(u0);
  const L2 = vLen(f0);
  if (L1 < 5 || L2 < 5) return null;
  const u0Hat = vNorm(u0, [0, 0, -1]);
  const f0Hat = vNorm(f0, u0Hat);
  const h0Vec = vSub(G0, W0);
  const Lh = vLen(h0Vec);
  const h0Hat = Lh > 2 ? vNorm(h0Vec, [0, 0, -1]) : [0, 0, -1];
  const n0Hat = [0, 0, -1];
  const kRawAxis = axisUnitVec(kneeDof.idx, kneeDof.sign);
  const kRange = kneeDof.jointMeta.range;
  const kneeBendSign = kRange && Math.abs(kRange[0]) > Math.abs(kRange[1]) ? -1 : 1;
  const kneeBendAxis0 = vNorm(vScale(kRawAxis, kneeBendSign), [1, 0, 0]);
  const restKneeBendRad = Math.atan2(vDot(vCross(u0Hat, f0Hat), kneeBendAxis0), vDot(u0Hat, f0Hat));
  const fwdDir = vNorm(vCross(kneeBendAxis0, u0Hat), [0, 1, 0]);
  const defaultPole0 = fwdDir[1] < 0 ? vScale(fwdDir, -1) : fwdDir;
  return {
    rootActor,
    endNode,
    side,
    parentOfShoulderPath: parentOfHipPath,
    shoulderDofs: hipDofs,
    elbowDof: kneeDof,
    wristDofs: ankleDofs,
    fingersJoint: null,
    thumbJoint: null,
    S0,
    E0,
    W0,
    G0,
    L1,
    L2,
    Lh,
    u0Hat,
    f0Hat,
    h0Vec,
    h0Hat,
    n0Hat,
    elbowBendAxis0: kneeBendAxis0,
    elbowBendSign: kneeBendSign,
    restElbowBendRad: restKneeBendRad,
    defaultPole0
  };
}
function solveFootLock(access, input) {
  const { hierarchy, actorNode, stance, groundZ, footTargetL, footTargetR, flatFeet = true, weight } = input;
  const w = Math.max(0, Math.min(1, weight));
  if (w <= 1e-5) return;
  const sides = stance === "left" ? ["l"] : stance === "right" ? ["r"] : ["l", "r"];
  for (const side of sides) {
    const chain = discoverLegChain(hierarchy, actorNode, side);
    if (!chain) continue;
    const explicitTarget = side === "l" ? footTargetL : footTargetR;
    let targetSoleMm;
    if (explicitTarget) {
      targetSoleMm = [nz(explicitTarget[0]), nz(explicitTarget[1]), nz(explicitTarget[2])];
    } else {
      const rootMat = access.getWorldMatrix(chain.rootActor.path);
      const planted = mat4TransformPoint(rootMat, chain.G0);
      targetSoleMm = [nz(planted[0]), nz(planted[1]), nz(groundZ)];
    }
    solveSingleArmIK(access, {
      chain,
      targetGripMm: targetSoleMm,
      desiredPalmNormalWorld: flatFeet ? [0, 0, -1] : null,
      poleOverrideWorld: null,
      weight: w
    });
  }
}

// src/core/kinematics.ts
var DEFAULT_WIREFRAME_COLOR = "#58e6d9";
function normalizeMaterialStyle(raw) {
  if (typeof raw !== "string") return null;
  const k = raw.trim().toLowerCase().replace(/-/g, "_");
  if (k === "solid" || k === "normal" || k === "default") return "solid";
  if (k === "wireframe" || k === "wire") return "wireframe";
  if (k === "bbox" || k === "bbox_cage" || k === "cage" || k === "bounds") return "bbox";
  if (k === "wireframe_bbox" || k === "wire_bbox" || k === "both") return "wireframe_bbox";
  if (k === "emissive" || k === "glow") return "emissive";
  return null;
}
var MOUTH_PLATE_NAMES = [
  "mouth_neutral",
  "mouth_frown",
  "mouth_smirk",
  "mouth_open_o",
  "mouth_clench"
];
var EXPRESSION_PRESETS = {
  deadpan: { browL: 0, browR: 0, eyelidL: 12, eyelidR: 12, mouth: "mouth_neutral" },
  skeptical: { browL: -10, browR: 18, eyelidL: 28, eyelidR: 5, mouth: "mouth_smirk" },
  weary: { browL: -14, browR: -14, eyelidL: 55, eyelidR: 55, mouth: "mouth_frown" },
  surprised: { browL: 24, browR: 24, eyelidL: -10, eyelidR: -10, mouth: "mouth_open_o" },
  stern: { browL: -20, browR: -20, eyelidL: 30, eyelidR: 30, mouth: "mouth_clench" },
  smirk: { browL: 6, browR: 12, eyelidL: 15, eyelidR: 22, mouth: "mouth_smirk" },
  blink: { browL: 0, browR: 0, eyelidL: 100, eyelidR: 100 },
  squint: { browL: -12, browR: -12, eyelidL: 68, eyelidR: 68, mouth: "mouth_clench" }
};
function normalizeHexColor(raw, fallback = DEFAULT_WIREFRAME_COLOR) {
  if (typeof raw !== "string") return fallback;
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  return fallback;
}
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
    case "anticipate": {
      const c = 1.70158;
      return (c + 1) * x * x * x - c * x * x;
    }
    case "overshoot": {
      const c = 1.70158;
      const t = x - 1;
      return 1 + (c + 1) * t * t * t + c * t * t;
    }
    case "snap_settle": {
      if (x < 0.7) {
        const s2 = x / 0.7;
        return s2 * s2 * 1.08;
      }
      const s = (x - 0.7) / 0.3;
      return 1.08 - 0.08 * (s * s * (3 - 2 * s));
    }
    case "in_out":
    default:
      return x * x * (3 - 2 * x);
  }
}
function jointDistalTier(jointKey) {
  const k = jointKey.toLowerCase();
  if (/(?:pelvis|waist|lumbar|spine|root)/.test(k)) return 0;
  if (/(?:chest|torso|rib|clav|neck)/.test(k)) return 1;
  if (/(?:head|sh_|shoulder|hip_)/.test(k)) return 2;
  if (/(?:elb|elbow|knee)/.test(k)) return 3;
  if (/(?:wri|wrist|ank|ankle)/.test(k)) return 4;
  return 5;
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
function matRotateAxisAngleDeg(axis, deg) {
  if (deg === 0) return matIdentity();
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (!Number.isFinite(len) || len < 1e-8) return matIdentity();
  const ux = axis[0] / len;
  const uy = axis[1] / len;
  const uz = axis[2] / len;
  const rad = deg * Math.PI / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  return [
    nz(t * ux * ux + c),
    nz(t * ux * uy + s * uz),
    nz(t * ux * uz - s * uy),
    0,
    nz(t * ux * uy - s * uz),
    nz(t * uy * uy + c),
    nz(t * uy * uz + s * ux),
    0,
    nz(t * ux * uz + s * uy),
    nz(t * uy * uz - s * ux),
    nz(t * uz * uz + c),
    0,
    0,
    0,
    0,
    1
  ];
}
function matScale(s) {
  return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
}
function makeLocalTransformMatrix(pivot, rotDeg, offset, axisRotations, scale = 1) {
  const hasEuler = rotDeg[0] !== 0 || rotDeg[1] !== 0 || rotDeg[2] !== 0;
  const hasAxis = Boolean(axisRotations && axisRotations.some((r) => r.deg !== 0));
  const hasRot = hasEuler || hasAxis;
  const hasScale = Math.abs(scale - 1) > 1e-6;
  const hasOff = offset[0] !== 0 || offset[1] !== 0 || offset[2] !== 0;
  if (!hasRot && !hasOff && !hasScale) return matIdentity();
  if (!hasRot && !hasScale) return matTranslate(offset[0], offset[1], offset[2]);
  let rs = hasEuler ? matRotateEulerDeg(rotDeg) : matIdentity();
  if (hasAxis && axisRotations) {
    for (const ar of axisRotations) {
      if (ar.deg !== 0) rs = matMul(rs, matRotateAxisAngleDeg(ar.axis, ar.deg));
    }
  }
  if (hasScale) {
    rs = matMul(rs, matScale(scale));
  }
  const tp = matTranslate(offset[0] + pivot[0], offset[1] + pivot[1], offset[2] + pivot[2]);
  const tm = matTranslate(-pivot[0], -pivot[1], -pivot[2]);
  return matMul(matMul(tp, rs), tm);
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
function unionBbox(a, b) {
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
function unwrapEffectiveOrigin(actor) {
  let cur = actor;
  let depth = 0;
  while (depth < 6 && cur.children.length === 1 && Math.hypot(cur.originMm[0], cur.originMm[1], cur.originMm[2]) < 1e-3) {
    const only = cur.children[0];
    if (Math.hypot(only.originMm[0], only.originMm[1], only.originMm[2]) > 1e-3) {
      return [...only.originMm];
    }
    cur = only;
    depth++;
  }
  return [...cur.originMm];
}
function resolveAnchor(actor, anchor = "bottom") {
  if (anchor === "world") return [0, 0, 0];
  if (anchor === "origin") return unwrapEffectiveOrigin(actor);
  if (anchor === "center") return [...actor.centerMm];
  const effOrigin = unwrapEffectiveOrigin(actor);
  const ox = effOrigin[0];
  const oy = effOrigin[1];
  const originInXY = ox >= actor.bboxMm.min[0] && ox <= actor.bboxMm.max[0] && oy >= actor.bboxMm.min[1] && oy <= actor.bboxMm.max[1];
  if (originInXY) {
    return [ox, oy, actor.bboxMm.min[2]];
  }
  return [actor.centerMm[0], actor.centerMm[1], actor.bboxMm.min[2]];
}
function resolveCueWindow(cue, spec) {
  const durationS = Math.max(0.1, spec.durationS);
  if (typeof cue.t === "number" && Number.isFinite(cue.t)) {
    return [cue.t, cue.t + 1e-6];
  }
  if (Array.isArray(cue.t) && cue.t.length >= 1) {
    const start = typeof cue.t[0] === "number" && Number.isFinite(cue.t[0]) ? cue.t[0] : 0;
    const end = typeof cue.t[1] === "number" && Number.isFinite(cue.t[1]) ? cue.t[1] : durationS;
    return [start, Math.max(start + 1e-6, end)];
  }
  if (cue.beats !== void 0 && typeof spec.bpm === "number" && Number.isFinite(spec.bpm) && spec.bpm > 0) {
    if (typeof cue.beats === "number" && Number.isFinite(cue.beats)) {
      const s = beatToSeconds(cue.beats, spec.bpm);
      return [s, s + 1e-6];
    }
    if (Array.isArray(cue.beats) && cue.beats.length >= 1) {
      const b0 = typeof cue.beats[0] === "number" && Number.isFinite(cue.beats[0]) ? cue.beats[0] : 0;
      const b1 = typeof cue.beats[1] === "number" && Number.isFinite(cue.beats[1]) ? cue.beats[1] : b0;
      const start = beatToSeconds(b0, spec.bpm);
      const end = cue.beats.length >= 2 ? beatToSeconds(b1, spec.bpm) : durationS;
      return [start, Math.max(start + 1e-6, end)];
    }
  }
  return [0, durationS];
}
function resolvePoseFrameTime(fr, spec) {
  if (typeof fr.t === "number" && Number.isFinite(fr.t)) return fr.t;
  if (typeof fr.beats === "number" && Number.isFinite(fr.beats) && typeof spec.bpm === "number" && Number.isFinite(spec.bpm) && spec.bpm > 0) {
    return beatToSeconds(fr.beats, spec.bpm);
  }
  return 0;
}
function matTransformDir(m, v) {
  return [
    nz(m[0] * v[0] + m[4] * v[1] + m[8] * v[2]),
    nz(m[1] * v[0] + m[5] * v[1] + m[9] * v[2]),
    nz(m[2] * v[0] + m[6] * v[1] + m[10] * v[2])
  ];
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
function resolveAxisSpecToVec(spec) {
  if (typeof spec === "string") {
    const clean = spec.trim().toUpperCase();
    const sign = clean.startsWith("-") ? -1 : 1;
    const ch = clean.replace(/^[+-]/, "");
    if (ch === "X") return [sign, 0, 0];
    if (ch === "Y") return [0, sign, 0];
    if (ch === "Z") return [0, 0, sign];
    return null;
  }
  if (Array.isArray(spec) && spec.length >= 3) {
    const x = Number(spec[0]);
    const y = Number(spec[1]);
    const z = Number(spec[2]);
    const len = Math.hypot(x, y, z);
    if (Number.isFinite(len) && len > 1e-8) {
      return [nz(x / len), nz(y / len), nz(z / len)];
    }
  }
  return null;
}
function cardinalFromUnitVec(v) {
  const ax = Math.abs(v[0]);
  const ay = Math.abs(v[1]);
  const az = Math.abs(v[2]);
  if (ax >= 0.9995 && ay < 0.01 && az < 0.01) return { idx: 0, sign: v[0] < 0 ? -1 : 1 };
  if (ay >= 0.9995 && ax < 0.01 && az < 0.01) return { idx: 1, sign: v[1] < 0 ? -1 : 1 };
  if (az >= 0.9995 && ax < 0.01 && ay < 0.01) return { idx: 2, sign: v[2] < 0 ? -1 : 1 };
  return null;
}
function isDescendantOrSelf(node, ancestor) {
  return node.path === ancestor.path || node.path.startsWith(`${ancestor.path}/`);
}
function resolveStrictScopedJoint(hierarchy, actorNode, key) {
  const cleanKey = key.trim();
  if (!cleanKey) return { ok: false, reason: "missing" };
  const candidates = [];
  const seenPaths = /* @__PURE__ */ new Set();
  for (const j of hierarchy.joints) {
    const jNode = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
    if (!jNode || !isDescendantOrSelf(jNode, actorNode)) continue;
    const dedupKey = `${jNode.path}::${j.name}`;
    if (seenPaths.has(dedupKey)) continue;
    seenPaths.add(dedupKey);
    candidates.push({ node: jNode, jointMeta: j });
  }
  if (candidates.length === 0) return { ok: false, reason: "missing" };
  const prefixed = `${actorNode.nodeName}_${cleanKey}`;
  const scopedPath = `${actorNode.path}/${cleanKey}`;
  const suffix = `_${cleanKey}`;
  const stripDup = (s) => s.trim().replace(/(?:\.\d{3}|_\d+)$/, "");
  const cleanStripped = stripDup(cleanKey);
  const strippedSuffix = `_${cleanStripped}`;
  const tiers = [
    (c) => c.jointMeta.name === cleanKey,
    (c) => c.jointMeta.name === prefixed,
    (c) => c.node.path === scopedPath || c.node.path === cleanKey || c.node.nodeName === cleanKey || c.jointMeta.node === cleanKey,
    (c) => c.jointMeta.name.endsWith(suffix) || c.node.nodeName.endsWith(suffix),
    // Duplicate-suffix normalized match (e.g. "hum_sh_r_pitch" -> "hum_sh_r_pitch_2" or "hum_sh_r_pitch.001")
    (c) => stripDup(c.jointMeta.name) === cleanStripped || stripDup(c.node.nodeName) === cleanStripped,
    (c) => stripDup(c.jointMeta.name).endsWith(strippedSuffix) || stripDup(c.node.nodeName).endsWith(strippedSuffix)
  ];
  for (const match of tiers) {
    const hits = candidates.filter(match);
    if (hits.length === 1) {
      return { ok: true, node: hits[0].node, jointMeta: hits[0].jointMeta };
    }
    if (hits.length > 1) {
      return { ok: false, reason: "ambiguous", matches: hits.map((h) => h.jointMeta.name) };
    }
  }
  return { ok: false, reason: "missing" };
}
function resolvePoseTarget(hierarchy, targetName, explicitJoint) {
  if (explicitJoint) {
    const actorNode = targetName ? hierarchy.byName.get(targetName) : void 0;
    if (actorNode) {
      const strict = resolveStrictScopedJoint(hierarchy, actorNode, explicitJoint);
      return strict.ok ? { node: strict.node, jointMeta: strict.jointMeta } : null;
    }
    const byJoint2 = hierarchy.nodeByJointName.get(explicitJoint);
    if (byJoint2) {
      const jm2 = hierarchy.jointByName.get(explicitJoint) ?? hierarchy.joints.find((j) => j.name === explicitJoint) ?? null;
      return { node: byJoint2, jointMeta: jm2 };
    }
    return null;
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
  const stripDup = (s) => s.trim().replace(/(?:\.\d{3}|_\d+)$/, "");
  const keyStripped = stripDup(key);
  const strippedSuffix = `_${keyStripped}`;
  for (const j of hierarchy.joints) {
    if (j.nodePath !== actorNode.path && !(j.nodePath && j.nodePath.startsWith(prefixPath))) continue;
    if (j.name === key || j.name === prefixed || j.name.endsWith(suffix) || j.node === key || j.node.endsWith(suffix)) {
      const jNode = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
      if (jNode) return { node: jNode, jointMeta: j };
    }
  }
  for (const j of hierarchy.joints) {
    if (j.nodePath !== actorNode.path && !(j.nodePath && j.nodePath.startsWith(prefixPath))) continue;
    const jStripped = stripDup(j.name);
    const nStripped = stripDup(j.node);
    if (jStripped === keyStripped || nStripped === keyStripped || jStripped.endsWith(strippedSuffix) || nStripped.endsWith(strippedSuffix)) {
      const jNode = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
      if (jNode) return { node: jNode, jointMeta: j };
    }
  }
  const walkFind = (n) => {
    const ns = stripDup(n.nodeName);
    if (n.nodeName === key || n.nodeName === prefixed || n.nodeName.endsWith(suffix) || ns === keyStripped || ns.endsWith(strippedSuffix)) {
      return n;
    }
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
  if (actorNode.joints.length > 0) {
    return null;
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
function evaluateReelAt(spec, hierarchy, rawTS, opts) {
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
        scale: 1,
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
  const pendingHandLocks = [];
  const pendingFootLocks = [];
  const airborneActors = /* @__PURE__ */ new Set();
  const seatTargets = /* @__PURE__ */ new Map();
  const ikResiduals = [];
  const pelvisIsolateActors = /* @__PURE__ */ new Set();
  const flatFeetActors = /* @__PURE__ */ new Set();
  const forwardAxisToYawDeg = (axis) => {
    switch (axis) {
      case "+X":
        return 0;
      case "-X":
        return 180;
      case "-Y":
        return -90;
      case "+Y":
      default:
        return 90;
    }
  };
  const normalizeAngleDeltaDeg = (deg) => {
    let d = ((deg + 180) % 360 + 360) % 360 - 180;
    if (d === -180) d = 180;
    return d;
  };
  const resolveFaceYawDeg = (actorNode, face, forwardAxis) => {
    const restYaw = forwardAxisToYawDeg(forwardAxis);
    if (face === "+X" || face === "-X" || face === "+Y" || face === "-Y") {
      return normalizeAngleDeltaDeg(forwardAxisToYawDeg(face) - restYaw);
    }
    let pt = null;
    if (Array.isArray(face) && face.length === 3) {
      pt = [face[0], face[1], face[2]];
    } else if (typeof face === "string") {
      const tgt = hierarchy.byName.get(face) ?? hierarchy.nodeByJointName.get(face);
      if (tgt) pt = tgt.centerMm;
    }
    if (!pt) return null;
    const dx = pt[0] - actorNode.centerMm[0];
    const dy = pt[1] - actorNode.centerMm[1];
    if (Math.hypot(dx, dy) < 1e-3) return 0;
    const targetYaw = Math.atan2(dy, dx) * 180 / Math.PI;
    return normalizeAngleDeltaDeg(targetYaw - restYaw);
  };
  const jointAccum = /* @__PURE__ */ new Map();
  const applyJointAngle = (node, jointMeta, rawAngleDeg, explicitAxis) => {
    const res = ensureActor(node.path);
    if (!res) return;
    const axisVec = resolveAxisSpecToVec(explicitAxis) ?? resolveAxisSpecToVec(jointMeta?.axisVec) ?? resolveAxisSpecToVec(jointMeta?.axis) ?? [0, 0, 1];
    if (jointMeta) res.pose.pivotMm = [...jointMeta.positionMm];
    else res.pose.pivotMm = [...node.originMm];
    const dofKey = `${node.path}|${axisVec[0].toFixed(3)},${axisVec[1].toFixed(3)},${axisVec[2].toFixed(3)}`;
    let entry = jointAccum.get(dofKey);
    if (!entry) {
      entry = {
        node,
        jointMeta,
        axisVec,
        deg: 0,
        committedDeg: 0,
        appliedOnce: false,
        axisRotIdx: -1
      };
      jointAccum.set(dofKey, entry);
    } else if (!entry.jointMeta && jointMeta) {
      entry.jointMeta = jointMeta;
    }
    entry.deg = nz(entry.deg + rawAngleDeg);
    res.pose.moved = true;
    res.pose.localMoved = true;
  };
  const commitJointAccum = () => {
    for (const entry of jointAccum.values()) {
      const res = ensureActor(entry.node.path);
      if (!res) continue;
      let clamped = entry.deg;
      if (entry.jointMeta?.range) {
        clamped = Math.max(entry.jointMeta.range[0], Math.min(entry.jointMeta.range[1], clamped));
      }
      clamped = nz(clamped);
      const delta = nz(clamped - entry.committedDeg);
      if (entry.appliedOnce && Math.abs(delta) < 1e-9) continue;
      const cardinal = cardinalFromUnitVec(entry.axisVec);
      if (cardinal) {
        res.pose.rotationDeg[cardinal.idx] = nz(res.pose.rotationDeg[cardinal.idx] + delta * cardinal.sign);
      } else {
        if (!res.pose.axisRotations) res.pose.axisRotations = [];
        if (entry.axisRotIdx >= 0 && entry.axisRotIdx < res.pose.axisRotations.length) {
          res.pose.axisRotations[entry.axisRotIdx] = { axis: entry.axisVec, deg: clamped };
        } else {
          entry.axisRotIdx = res.pose.axisRotations.length;
          res.pose.axisRotations.push({ axis: entry.axisVec, deg: clamped });
        }
      }
      entry.committedDeg = clamped;
      entry.appliedOnce = true;
      res.pose.moved = true;
      res.pose.localMoved = true;
    }
  };
  for (const cue of activeCues) {
    const [t0, t1] = resolveCueWindow(cue, spec);
    const span = t1 - t0;
    if (cue.target || cue.actor || cue.joint) {
      const key = cue.target ?? cue.actor ?? cue.joint ?? "";
      const flagNode = hierarchy.byName.get(key) ?? hierarchy.nodeByJointName.get(key);
      if (flagNode) {
        if (cue.airborne === true || cue.footContact === false || cue.groundMode === "off") {
          airborneActors.add(flagNode.rootPath);
        }
        if (cue.groundMode === "seat" || cue.seatAt !== void 0) {
          airborneActors.add(flagNode.rootPath);
          const seatZ = typeof cue.seatAt === "number" && Number.isFinite(cue.seatAt) ? cue.seatAt : Array.isArray(cue.seatAt) && cue.seatAt.length === 3 && Number.isFinite(cue.seatAt[2]) ? cue.seatAt[2] : groundZ + 450;
          seatTargets.set(flagNode.rootPath, seatZ);
        }
        if (cue.pelvisIsolate === true) pelvisIsolateActors.add(flagNode.rootPath);
        if (cue.flatFeet === true) flatFeetActors.add(flagNode.rootPath);
      }
    }
    if (cue.verb === "breathe") {
      const actorName = cue.actor ?? cue.target ?? "";
      const actorRes = ensureActor(actorName);
      if (!actorRes) continue;
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats);
      if (hasWindow && (tS < t0 || tS > t1)) continue;
      const actorNode = actorRes.node;
      const mood = cue.mood ?? "calm";
      const rawIntensity = typeof cue.intensity === "number" && Number.isFinite(cue.intensity) ? cue.intensity : 1;
      const amp = Math.max(0, Math.min(3, rawIntensity));
      const cfg = mood === "tense" ? { periodS: 2.1, chestDeg: 2.2, waistDeg: 1, headYawDeg: 2, headPitchDeg: 0.9, shDeg: 1.8, fingerDeg: 3, blinkS: 2.9 } : mood === "weary" ? { periodS: 4.9, chestDeg: 2.4, waistDeg: 1.8, headYawDeg: 1, headPitchDeg: 1.8, shDeg: 1.2, fingerDeg: 1.5, blinkS: 4.4 } : mood === "alert" ? { periodS: 2.9, chestDeg: 1.5, waistDeg: 0.8, headYawDeg: 2.8, headPitchDeg: 1.1, shDeg: 1, fingerDeg: 2.2, blinkS: 3.4 } : { periodS: 3.7, chestDeg: 1.6, waistDeg: 1.1, headYawDeg: 1.3, headPitchDeg: 0.8, shDeg: 0.8, fingerDeg: 2.4, blinkS: 3.8 };
      const phaseSeed = (deterministicJitter(`${actorNode.path}:breathe`) + 1) * Math.PI;
      const elapsed = Math.max(0, tS - t0);
      const wBreath = Math.sin(2 * Math.PI * elapsed / cfg.periodS + phaseSeed);
      const wDrift = Math.sin(2 * Math.PI * elapsed / (cfg.periodS * 1.618) + phaseSeed * 0.7);
      const wDrift2 = Math.cos(2 * Math.PI * elapsed / (cfg.periodS * 2.13) + phaseSeed * 1.3);
      const wFinger = Math.sin(2 * Math.PI * elapsed / (cfg.periodS * 0.83) + phaseSeed * 1.9);
      const applyIfFound = (keys, deg) => {
        if (Math.abs(deg) < 1e-4) return;
        for (const k of keys) {
          const hit = resolveScopedJoint(hierarchy, actorNode, k);
          if (hit) {
            applyJointAngle(hit.node, hit.jointMeta, deg);
            return;
          }
        }
      };
      const chestHit = resolveScopedJoint(hierarchy, actorNode, "hum_chest_pitch") ?? resolveScopedJoint(hierarchy, actorNode, "chest_pitch");
      if (chestHit) {
        applyJointAngle(chestHit.node, chestHit.jointMeta, cfg.chestDeg * amp * wBreath);
        applyIfFound(["hum_waist_pitch", "waist_pitch", "hum_waist"], cfg.waistDeg * 0.5 * amp * wBreath);
      } else {
        applyIfFound(["hum_waist_pitch", "waist_pitch", "hum_waist"], cfg.chestDeg * amp * wBreath);
      }
      applyIfFound(["hum_head_yaw", "head_yaw", "neck_yaw"], cfg.headYawDeg * amp * wDrift);
      applyIfFound(["hum_head_pitch", "head_pitch", "neck_pitch"], cfg.headPitchDeg * amp * wDrift2);
      applyIfFound(["hum_sh_l_pitch", "sh_l_pitch"], cfg.shDeg * amp * wBreath);
      applyIfFound(["hum_sh_r_pitch", "sh_r_pitch"], cfg.shDeg * amp * wBreath);
      applyIfFound(["hum_fingers_l", "fingers_l"], cfg.fingerDeg * amp * wFinger);
      applyIfFound(["hum_fingers_r", "fingers_r"], cfg.fingerDeg * amp * -wFinger);
      if (cue.autoBlink !== false) {
        const blinkPhase = (elapsed + phaseSeed % cfg.blinkS) % cfg.blinkS;
        const blinkDeg = blinkPhase < 0.16 ? 100 * Math.sin(Math.PI * blinkPhase / 0.16) : 0;
        if (blinkDeg > 0.5) {
          applyIfFound(["hum_eyelid_l", "eyelid_l"], blinkDeg);
          applyIfFound(["hum_eyelid_r", "eyelid_r"], blinkDeg);
        }
      }
      continue;
    }
    if (cue.verb === "express") {
      const actorName = cue.actor ?? cue.target ?? "";
      const actorRes = ensureActor(actorName);
      if (!actorRes) continue;
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats);
      if (hasWindow && (tS < t0 || tS > t1)) continue;
      const actorNode = actorRes.node;
      const presetKey = (cue.preset ?? cue.expression ?? "").trim().toLowerCase();
      const preset = EXPRESSION_PRESETS[presetKey] ?? {};
      const rawIntensity = typeof cue.intensity === "number" && Number.isFinite(cue.intensity) ? cue.intensity : 1;
      const amp = Math.max(0, Math.min(2, rawIntensity));
      const blendS = typeof cue.blendS === "number" && Number.isFinite(cue.blendS) && cue.blendS >= 0 ? cue.blendS : 0.08;
      let env = 1;
      if (hasWindow && blendS > 1e-4) {
        if (tS < t0 + blendS) env = applyEase((tS - t0) / blendS, cue.ease ?? "out");
        else if (tS > t1 - blendS) env = applyEase((t1 - tS) / blendS, cue.ease ?? "in");
      }
      const w = env * amp;
      const applyFaceJoint = (keys, deg) => {
        if (typeof deg !== "number" || !Number.isFinite(deg) || Math.abs(deg * w) < 1e-4) return;
        for (const k of keys) {
          const hit = resolveScopedJoint(hierarchy, actorNode, k);
          if (hit) {
            applyJointAngle(hit.node, hit.jointMeta, deg * w);
            return;
          }
        }
      };
      applyFaceJoint(["hum_brow_l", "brow_l"], cue.browL ?? preset.browL);
      applyFaceJoint(["hum_brow_r", "brow_r"], cue.browR ?? preset.browR);
      applyFaceJoint(["hum_eyelid_l", "eyelid_l"], cue.eyelidL ?? preset.eyelidL);
      applyFaceJoint(["hum_eyelid_r", "eyelid_r"], cue.eyelidR ?? preset.eyelidR);
      let eyeYawDeg = cue.eyeYaw;
      let eyePitchDeg = cue.eyePitch;
      let headFollowYaw = 0;
      let headFollowPitch = 0;
      if (cue.gazeAt !== void 0) {
        let aimPt = null;
        if (Array.isArray(cue.gazeAt) && cue.gazeAt.length === 3) {
          aimPt = [cue.gazeAt[0], cue.gazeAt[1], cue.gazeAt[2]];
        } else if (typeof cue.gazeAt === "string") {
          const tNode = hierarchy.byName.get(cue.gazeAt) ?? hierarchy.nodeByJointName.get(cue.gazeAt);
          if (tNode) {
            const tPose = actors.get(tNode.path);
            aimPt = tPose ? tPose.worldCenterMm : tNode.centerMm;
          }
        }
        if (aimPt) {
          const headRef = resolveScopedJoint(hierarchy, actorNode, "hum_head_yaw")?.node ?? resolveScopedJoint(hierarchy, actorNode, "hum_eye_yaw")?.node ?? actorNode;
          const headOrigin = [headRef.originMm[0], headRef.originMm[1], headRef.originMm[2]];
          const dir = sub3(aimPt, headOrigin);
          const horiz = Math.hypot(dir[0], dir[1]);
          if (horiz > 1e-3 || Math.abs(dir[2]) > 1e-3) {
            const restFwd = forwardAxisToYawDeg(cue.forwardAxis ?? "+Y");
            const rawYaw = normalizeAngleDeltaDeg(Math.atan2(dir[1], dir[0]) * 180 / Math.PI - restFwd);
            const rawPitch = Math.atan2(dir[2], Math.max(1e-3, horiz)) * 180 / Math.PI;
            eyeYawDeg = Math.max(-35, Math.min(35, rawYaw));
            eyePitchDeg = Math.max(-25, Math.min(25, rawPitch));
            const eyeLeadS = typeof cue.eyeLeadS === "number" && Number.isFinite(cue.eyeLeadS) && cue.eyeLeadS >= 0 ? cue.eyeLeadS : 0.12;
            const headElapsed = tS - (t0 + eyeLeadS);
            if (headElapsed > 0) {
              const headU = applyEase(Math.min(1, headElapsed / Math.max(0.08, blendS * 2)), "in_out");
              headFollowYaw = Math.max(-45, Math.min(45, rawYaw * 0.45)) * headU;
              headFollowPitch = Math.max(-25, Math.min(25, rawPitch * 0.35)) * headU;
            }
          }
        }
      }
      applyFaceJoint(["hum_eye_yaw", "eye_yaw"], eyeYawDeg);
      applyFaceJoint(["hum_eye_pitch", "eye_pitch"], eyePitchDeg);
      if (Math.abs(headFollowYaw) > 0.1) applyFaceJoint(["hum_head_yaw", "head_yaw"], headFollowYaw);
      if (Math.abs(headFollowPitch) > 0.1) applyFaceJoint(["hum_head_pitch", "head_pitch"], headFollowPitch);
      const chosenMouth = cue.mouth ?? preset.mouth;
      if (chosenMouth) {
        const foundPlates = [];
        const walkPlates = (n) => {
          const low = n.nodeName.toLowerCase().replace(/(?:\.\d{3}|_\d+)$/, "");
          for (const mp of MOUTH_PLATE_NAMES) {
            if (low === mp || low.endsWith(`_${mp}`)) {
              foundPlates.push({ name: mp, node: n });
              break;
            }
          }
          for (const c of n.children) walkPlates(c);
        };
        walkPlates(actorNode);
        if (foundPlates.length > 0) {
          for (const fp of foundPlates) {
            const pRes = ensureActor(fp.node.path);
            if (!pRes) continue;
            ensureSubtree(pRes.node);
            pRes.pose.visible = fp.name === chosenMouth;
          }
        }
      }
      continue;
    }
    if (cue.verb === "glow") {
      const targetNames = [];
      if (typeof cue.target === "string" && cue.target.trim()) targetNames.push(cue.target.trim());
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === "string" && tn.trim() && !targetNames.includes(tn.trim())) {
            targetNames.push(tn.trim());
          }
        }
      }
      if (targetNames.length === 0) continue;
      const durationS2 = Math.max(0.1, spec.durationS || 12);
      const glowT0 = typeof cue.t === "number" && Number.isFinite(cue.t) ? Math.max(0, cue.t) : t0;
      const glowT1 = typeof cue.t === "number" && Number.isFinite(cue.t) ? durationS2 : t1;
      if (tS + 1e-6 < glowT0 || tS > glowT1 + 1e-6) continue;
      const u = Math.max(0, Math.min(1, (tS - glowT0) / Math.max(1e-6, glowT1 - glowT0)));
      const eu = applyEase(u, cue.ease ?? "linear");
      let glowIntensity = 3.5;
      if (typeof cue.intensity === "number" && Number.isFinite(cue.intensity)) {
        glowIntensity = cue.intensity;
      } else if (Array.isArray(cue.intensity) && cue.intensity.length >= 2) {
        glowIntensity = cue.intensity[0] + (cue.intensity[1] - cue.intensity[0]) * eu;
      }
      if (cue.flicker) {
        const flickPeriod = typeof cue.flicker.periodS === "number" && Number.isFinite(cue.flicker.periodS) && cue.flicker.periodS > 0 ? cue.flicker.periodS : resolvePeriodS(cue, spec, 0);
        if (flickPeriod > 0) {
          glowIntensity *= 1 + cue.flicker.amp * Math.sin(2 * Math.PI * (tS - glowT0) / flickPeriod);
        }
      }
      glowIntensity = nz(Math.max(0, glowIntensity));
      const glowColor = typeof cue.color === "string" ? normalizeHexColor(cue.color, "#ffaa33") : Array.isArray(cue.color) && cue.color.length >= 2 ? lerpHex(cue.color[0], cue.color[1], eu) : "#ffaa33";
      const nextState = glowIntensity <= 1e-4 ? "solid" : { mode: "emissive", color: glowColor, opacity: 1, intensity: glowIntensity };
      for (const tn of targetNames) {
        const res = ensureActor(tn);
        if (!res) continue;
        ensureSubtree(res.node);
        res.pose.ownMaterialState = nextState;
      }
      continue;
    }
    if (cue.verb === "foot_lock") {
      const actorName = cue.target ?? cue.actor ?? "";
      const actorNode = hierarchy.byName.get(actorName);
      if (!actorNode) continue;
      if (tS < t0 || tS > t1) continue;
      ensureSubtree(hierarchy.byName.get(actorNode.rootPath) ?? actorNode);
      const stance = cue.stance === "left" || cue.stance === "right" ? cue.stance : "both";
      pendingFootLocks.push({
        actorNode: hierarchy.byName.get(actorNode.rootPath) ?? actorNode,
        stance,
        groundZ: typeof cue.groundZ === "number" && Number.isFinite(cue.groundZ) ? cue.groundZ : groundZ,
        footTargetL: Array.isArray(cue.footTargetL) && cue.footTargetL.length === 3 ? cue.footTargetL : null,
        footTargetR: Array.isArray(cue.footTargetR) && cue.footTargetR.length === 3 ? cue.footTargetR : null,
        flatFeet: cue.flatFeet !== false,
        t0,
        t1,
        blendS: typeof cue.blendS === "number" && Number.isFinite(cue.blendS) && cue.blendS >= 0 ? cue.blendS : 0.25,
        ease: cue.ease
      });
      continue;
    }
    if (cue.verb === "turn") {
      if (tS < t0) continue;
      const res = ensureActor(cue.target ?? cue.actor ?? "");
      if (!res) continue;
      const { node: node2, pose: pose2 } = res;
      const u = Math.max(0, Math.min(1, (Math.min(tS, t1) - t0) / Math.max(1e-6, span)));
      const eu = applyEase(u, cue.ease ?? "in_out");
      const fromDeg = typeof cue.from === "number" && Number.isFinite(cue.from) ? cue.from : 0;
      let targetYawDeg = null;
      if (typeof cue.rzDeg === "number" && Number.isFinite(cue.rzDeg)) {
        targetYawDeg = cue.rzDeg;
      } else if (typeof cue.deg === "number" && Number.isFinite(cue.deg)) {
        targetYawDeg = cue.deg;
      } else if (cue.face !== void 0) {
        targetYawDeg = resolveFaceYawDeg(node2, cue.face, cue.forwardAxis);
      }
      if (targetYawDeg !== null) {
        pose2.pivotMm = resolvePivot(node2, cue.pivot ?? "bottom");
        pose2.rotationDeg[2] = nz(pose2.rotationDeg[2] + fromDeg + (targetYawDeg - fromDeg) * eu);
        pose2.moved = true;
        pose2.localMoved = true;
      }
      if (cue.groundSnap !== false) {
        pose2.footContact = true;
        pose2.groundClamped = true;
      }
      continue;
    }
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
        } else if (typeof cue.fps === "number" && Number.isFinite(cue.fps) && cue.fps > 0) {
          stepDurS = 1 / cue.fps;
        } else if (typeof spec.stepFps === "number" && Number.isFinite(spec.stepFps) && spec.stepFps > 0) {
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
    if (cue.verb === "hide") {
      const targetNames = [];
      if (typeof cue.target === "string" && cue.target.trim()) targetNames.push(cue.target.trim());
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === "string" && tn.trim() && !targetNames.includes(tn.trim())) {
            targetNames.push(tn.trim());
          }
        }
      }
      if (targetNames.length === 0) continue;
      const durationS2 = Math.max(0.1, spec.durationS || 12);
      const hasExplicitWindow = cue.t !== void 0 || cue.beats !== void 0;
      const hideT0 = typeof cue.t === "number" && Number.isFinite(cue.t) ? Math.max(0, cue.t) : t0;
      const hideT1 = typeof cue.t === "number" && Number.isFinite(cue.t) ? durationS2 : t1;
      const inWindow = tS + 1e-6 >= hideT0 && tS <= hideT1 + 1e-6;
      let nextVisible = null;
      if (Array.isArray(cue.visKeys) && cue.visKeys.length > 0) {
        const sortedKeys = [...cue.visKeys].filter((k) => Array.isArray(k) && k.length >= 2 && Number.isFinite(k[0])).sort((a, b) => a[0] - b[0]);
        if (sortedKeys.length > 0) {
          let chosen = sortedKeys[0][1];
          for (const [kt, val] of sortedKeys) {
            if (tS + 1e-6 >= kt) chosen = val;
            else break;
          }
          nextVisible = Boolean(chosen);
        }
      } else if (cue.visible === true) {
        nextVisible = hasExplicitWindow ? inWindow : true;
      } else {
        if (inWindow) nextVisible = false;
      }
      if (nextVisible !== null) {
        for (const tn of targetNames) {
          const res = ensureActor(tn);
          if (!res) continue;
          ensureSubtree(res.node);
          res.pose.visible = nextVisible;
        }
      }
      continue;
    }
    if (cue.verb === "material" || cue.verb === "wireframe") {
      const targetNames = [];
      if (typeof cue.target === "string" && cue.target.trim()) targetNames.push(cue.target.trim());
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === "string" && tn.trim() && !targetNames.includes(tn.trim())) {
            targetNames.push(tn.trim());
          }
        }
      }
      if (targetNames.length === 0) continue;
      const durationS2 = Math.max(0.1, spec.durationS || 12);
      const matT0 = typeof cue.t === "number" && Number.isFinite(cue.t) ? Math.max(0, cue.t) : t0;
      const matT1 = typeof cue.t === "number" && Number.isFinite(cue.t) ? durationS2 : t1;
      const inWindow = tS + 1e-6 >= matT0 && tS <= matT1 + 1e-6;
      let chosenStyle = null;
      if (Array.isArray(cue.matKeys) && cue.matKeys.length > 0) {
        const sortedKeys = [...cue.matKeys].filter((k) => Array.isArray(k) && k.length >= 2 && Number.isFinite(k[0])).sort((a, b) => a[0] - b[0]);
        if (sortedKeys.length > 0) {
          let chosen = sortedKeys[0][1];
          for (const [kt, val] of sortedKeys) {
            if (tS + 1e-6 >= kt) chosen = val;
            else break;
          }
          chosenStyle = normalizeMaterialStyle(chosen);
        }
      } else if (inWindow) {
        chosenStyle = normalizeMaterialStyle(cue.style ?? "wireframe") ?? "wireframe";
      }
      if (chosenStyle !== null) {
        const rawColor = Array.isArray(cue.color) ? cue.color[0] : cue.color;
        const color = normalizeHexColor(rawColor, DEFAULT_WIREFRAME_COLOR);
        const opacity = typeof cue.opacity === "number" && Number.isFinite(cue.opacity) ? Math.max(0.05, Math.min(1, cue.opacity)) : 1;
        const thicknessMm = typeof cue.thicknessMm === "number" && Number.isFinite(cue.thicknessMm) && cue.thicknessMm > 0 ? Math.max(0.5, Math.min(50, cue.thicknessMm)) : void 0;
        const nextState = chosenStyle === "solid" ? "solid" : {
          mode: chosenStyle,
          color,
          opacity,
          ...thicknessMm !== void 0 ? { thicknessMm } : {},
          ...chosenStyle === "emissive" ? {
            intensity: typeof cue.intensity === "number" && Number.isFinite(cue.intensity) ? Math.max(0.05, cue.intensity) : 3.5
          } : {}
        };
        for (const tn of targetNames) {
          const res = ensureActor(tn);
          if (!res) continue;
          ensureSubtree(res.node);
          res.pose.ownMaterialState = nextState;
        }
      }
      continue;
    }
    if (cue.verb === "text_card") {
      continue;
    }
    if (cue.verb === "light_cue") {
      if (tS < t0 || tS > t1) continue;
      const lightTarget = cue.target ?? "";
      const u = Math.max(0, Math.min(1, (tS - t0) / span));
      const eu = applyEase(u, cue.ease ?? "linear");
      const entry = lights.get(lightTarget) ?? { name: lightTarget, intensityScale: 1, colorHex: null };
      let scale = entry.intensityScale;
      if (typeof cue.intensity === "number") {
        scale = cue.intensity;
      } else if (Array.isArray(cue.intensity) && cue.intensity.length >= 2) {
        scale = cue.intensity[0] + (cue.intensity[1] - cue.intensity[0]) * eu;
      }
      if (cue.flicker) {
        const flickPeriod = typeof cue.flicker.periodS === "number" && Number.isFinite(cue.flicker.periodS) && cue.flicker.periodS > 0 ? cue.flicker.periodS : typeof cue.flicker.periodBeats === "number" && Number.isFinite(cue.flicker.periodBeats) && cue.flicker.periodBeats > 0 && typeof spec.bpm === "number" && spec.bpm > 0 ? beatToSeconds(cue.flicker.periodBeats, spec.bpm) : resolvePeriodS(cue, spec, 0);
        if (flickPeriod > 0) {
          scale *= 1 + cue.flicker.amp * Math.sin(2 * Math.PI * (tS - t0) / flickPeriod);
        }
      }
      entry.intensityScale = nz(Math.max(0, scale));
      if (typeof cue.color === "string") {
        entry.colorHex = cue.color;
      } else if (Array.isArray(cue.color) && cue.color.length >= 2) {
        entry.colorHex = lerpHex(cue.color[0], cue.color[1], eu);
      }
      lights.set(lightTarget, entry);
      continue;
    }
    if (cue.verb === "hand_lock") {
      const fromName = typeof cue.from === "string" && cue.from.trim() ? cue.from.trim() : cue.target ?? "";
      if (fromName && cue.to !== void 0 && tS >= t0 && tS <= t1) {
        const hlMode = cue.mode === "palm_to_palm" || cue.mode === "palm_to_target" || cue.mode === "midpoint" || cue.mode === "follow" || cue.mode === "position" ? cue.mode : void 0;
        pendingHandLocks.push({
          cueId: cue.id,
          from: fromName,
          to: cue.to,
          t0,
          t1,
          mode: hlMode,
          handPose: cue.handPose,
          partnerHandPose: cue.partnerHandPose,
          blendS: cue.blendS,
          offsetMm: cue.offsetMm,
          pole: cue.pole,
          clearancePlaneZ: typeof cue.clearancePlaneZ === "number" && Number.isFinite(cue.clearancePlaneZ) ? cue.clearancePlaneZ : void 0,
          ease: cue.ease,
          allowContact: cue.allowContact,
          maxDriftMm: cue.maxDriftMm
        });
      }
      continue;
    }
    if (cue.verb === "look_at" || cue.verb === "attach") continue;
    if (cue.verb === "pose_frame") {
      const actorName = cue.actor ?? cue.target ?? "";
      const actorRes = ensureActor(actorName);
      if (!actorRes) continue;
      const { node: actorNode, pose: actorPose } = actorRes;
      if (cue.groundClamp) actorPose.groundClamped = true;
      if (cue.footContact) actorPose.footContact = true;
      if (Array.isArray(cue.frames) && cue.frames.length > 0) {
        const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats);
        if (hasWindow && tS < t0) continue;
        const evalT = hasWindow ? Math.min(tS, t1) : tS;
        const trackMap = /* @__PURE__ */ new Map();
        const sortedFrames = [...cue.frames].sort(
          (a, b) => resolvePoseFrameTime(a, spec) - resolvePoseFrameTime(b, spec)
        );
        for (const fr of sortedFrames) {
          const frT = resolvePoseFrameTime(fr, spec);
          const expanded = expandPoseFrameJoints(
            hierarchy,
            actorNode,
            fr.joints,
            fr.handL,
            fr.handR,
            resolveScopedJoint
          );
          for (const [jKey, degVal] of Object.entries(expanded)) {
            if (typeof degVal !== "number" || !Number.isFinite(degVal)) continue;
            let entry = trackMap.get(jKey);
            if (!entry) {
              entry = { keys: [], ease: fr.ease ?? cue.ease };
              trackMap.set(jKey, entry);
            }
            entry.keys.push([frT, degVal]);
          }
        }
        const overlapS = typeof cue.overlapS === "number" && Number.isFinite(cue.overlapS) && cue.overlapS > 0 ? cue.overlapS : 0;
        for (const [jKey, track] of trackMap) {
          const resolved2 = resolveScopedJoint(hierarchy, actorNode, jKey);
          if (!resolved2) continue;
          const lagS = overlapS > 0 ? jointDistalTier(jKey) * overlapS : 0;
          const laggedT = lagS > 0 ? Math.max(t0, evalT - lagS) : evalT;
          const angle = evalPoseKeys(track.keys, laggedT, track.ease ?? cue.ease, cue.interp);
          applyJointAngle(resolved2.node, resolved2.jointMeta, angle);
        }
      } else if (cue.joints && typeof cue.joints === "object" || cue.handL || cue.handR) {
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
        if (hl.active || hl.mode) {
          pendingHandLocks.push({
            cueId: cue.id,
            from: hl.from,
            to: hl.to,
            t0,
            t1,
            mode: hl.mode ?? "palm_to_palm",
            handPose: hl.handPose,
            partnerHandPose: hl.partnerHandPose,
            blendS: hl.blendS ?? 0.3,
            offsetMm: hl.offsetMm,
            pole: hl.pole,
            ease: cue.ease,
            allowContact: cue.allowContact,
            maxDriftMm: hl.maxDriftMm
          });
        } else if (fromNode && toNode) {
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
      const resolvedPose = resolvePoseTarget(hierarchy, cue.target ?? "", cue.joint);
      if (!resolvedPose) continue;
      const { node: node2, jointMeta } = resolvedPose;
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats);
      if (hasWindow && tS < t0) continue;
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
        } else if (!applied) {
          continue;
        }
      }
      if (!applied) {
        const fromDeg = typeof cue.from === "number" ? cue.from : 0;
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
    if (cue.verb === "action") {
      const clipSlug = typeof cue.clip === "string" ? cue.clip.trim() : "";
      const pinKey = clipSlug && typeof cue.clipSha256 === "string" && cue.clipSha256.trim() ? `${clipSlug}@${cue.clipSha256.trim()}` : "";
      const clip = opts?.actionClips?.[`__cue__:${cue.id}`] ?? (pinKey ? opts?.actionClips?.[pinKey] : void 0) ?? (clipSlug ? opts?.actionClips?.[clipSlug] : void 0);
      if (!clip || !clip.channels) continue;
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats);
      if (hasWindow && tS < t0) continue;
      const clampedT = Math.min(tS, t1);
      const trimStart = Math.max(0, cue.trim?.[0] ?? 0);
      const trimEnd = Math.max(trimStart + 1e-3, cue.trim?.[1] ?? Math.max(1e-3, clip.durationS));
      const clipSpan = Math.max(1e-3, trimEnd - trimStart);
      const speed = Math.max(0.05, Math.min(20, cue.speed ?? 1));
      const rawElapsed = Math.max(0, (clampedT - t0) * speed);
      const localT = cue.loopClip ? trimStart + (rawElapsed % clipSpan + clipSpan) % clipSpan : trimStart + Math.min(clipSpan, rawElapsed);
      const gain = typeof cue.gain === "number" && Number.isFinite(cue.gain) ? cue.gain : 1;
      let env = 1;
      if (cue.fadeInS && cue.fadeInS > 0) env *= Math.min(1, Math.max(0, (clampedT - t0) / cue.fadeInS));
      if (cue.fadeOutS && cue.fadeOutS > 0 && hasWindow) env *= Math.min(1, Math.max(0, (t1 - clampedT) / cue.fadeOutS));
      const mult = gain * env;
      if (Math.abs(mult) < 1e-6) continue;
      const targetActor = cue.target ?? cue.actor ?? "";
      const actorNode = targetActor ? hierarchy.byName.get(targetActor) ?? null : null;
      if (!actorNode) continue;
      for (const [chName, keys] of Object.entries(clip.channels)) {
        if (!Array.isArray(keys) || keys.length === 0) continue;
        const mapped = cue.jointMap?.[chName] ?? chName;
        const bound = resolveStrictScopedJoint(hierarchy, actorNode, mapped);
        if (!bound.ok) continue;
        const angle = evalPoseKeys(keys, localT, "linear", "linear") * mult;
        applyJointAngle(bound.node, bound.jointMeta, angle);
      }
      continue;
    }
    const cueTarget = cue.target ?? "";
    const resolved = ensureActor(cueTarget);
    if (!resolved) continue;
    const { node, pose } = resolved;
    if (cue.verb === "scale") {
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats);
      if (hasWindow && tS < t0) continue;
      const clampedT = Math.min(tS, t1);
      let s = 1;
      if (Array.isArray(cue.keys) && cue.keys.length > 0) {
        s = evalPoseKeys(cue.keys, clampedT, cue.ease, cue.interp);
      } else if (Array.isArray(cue.scale) && cue.scale.length >= 2) {
        const u = applyEase(Math.max(0, Math.min(1, (clampedT - t0) / span)), cue.ease ?? "in_out");
        s = cue.scale[0] + (cue.scale[1] - cue.scale[0]) * u;
      } else {
        const s0 = typeof cue.from === "number" ? cue.from : 1;
        const s1 = typeof cue.toScale === "number" ? cue.toScale : typeof cue.scale === "number" ? cue.scale : 1;
        const u = applyEase(Math.max(0, Math.min(1, (clampedT - t0) / span)), cue.ease ?? "in_out");
        s = s0 + (s1 - s0) * u;
      }
      const clampedScale = Math.max(5e-3, Math.min(100, Number.isFinite(s) ? s : 1));
      pose.scale = nz(pose.scale * clampedScale);
      pose.pivotMm = cue.pivot === "origin" ? [...node.originMm] : cue.pivot === "bottom" ? [node.centerMm[0], node.centerMm[1], node.bboxMm.min[2]] : Array.isArray(cue.pivot) ? [...cue.pivot] : [...node.centerMm];
      pose.moved = true;
      pose.localMoved = true;
      continue;
    }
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
      const axisVec = resolveAxisSpecToVec(cue.axis) ?? [0, 0, 1];
      const cardinal = cardinalFromUnitVec(axisVec);
      pose.pivotMm = resolvePivot(node, cue.pivot ?? "center");
      if (cardinal) {
        pose.rotationDeg[cardinal.idx] = nz(pose.rotationDeg[cardinal.idx] + angleDeg * cardinal.sign);
      } else {
        if (!pose.axisRotations) pose.axisRotations = [];
        pose.axisRotations.push({ axis: axisVec, deg: nz(angleDeg) });
      }
      pose.moved = true;
      pose.localMoved = true;
      spinDegByCueTarget.set(cueTarget, angleDeg);
      spinDegByCueTarget.set(cue.id, angleDeg);
      continue;
    }
    if (cue.verb === "bob") {
      if (tS < t0 || tS > t1) continue;
      const period = Math.max(0.1, resolvePeriodS(cue, spec, 3));
      const phase = typeof cue.phaseDeg === "number" ? cue.phaseDeg * Math.PI / 180 : cue.phase ?? 0;
      const theta = 2 * Math.PI * (tS - t0) / period + phase;
      const amp = cue.ampMm ?? 40;
      const axisVec = resolveAxisSpecToVec(cue.axis) ?? [0, 0, 1];
      const delta = amp * Math.sin(theta);
      pose.offsetMm[0] = nz(pose.offsetMm[0] + axisVec[0] * delta);
      pose.offsetMm[1] = nz(pose.offsetMm[1] + axisVec[1] * delta);
      pose.offsetMm[2] = nz(pose.offsetMm[2] + axisVec[2] * delta);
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
        const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats);
        if (hasWindow && tS < t0) continue;
        const evalT = hasWindow ? Math.min(tS, t1) : tS;
        const wp = evalWaypoints(cue.waypoints, evalT, cue.interp);
        const refAnchor = resolveAnchor(node, cue.anchor ?? "bottom");
        pose.pivotMm = [...refAnchor];
        pose.offsetMm = sub3(wp.pos, refAnchor);
        if (cue.autoYaw && wp.tangentXY) {
          const headingDeg = Math.atan2(wp.tangentXY[1], wp.tangentXY[0]) * 180 / Math.PI;
          const restOffset = forwardAxisToYawDeg(cue.forwardAxis ?? "+Y");
          pose.rotationDeg[2] = nz(normalizeAngleDeltaDeg(headingDeg - restOffset));
        } else if (wp.rzDeg !== null) {
          pose.rotationDeg[2] = wp.rzDeg;
        } else if (cue.faceMotion && wp.tangentXY) {
          const headingDeg = Math.atan2(wp.tangentXY[1], wp.tangentXY[0]) * 180 / Math.PI;
          const restOffset = cue.forwardAxis ? forwardAxisToYawDeg(cue.forwardAxis) : 0;
          pose.rotationDeg[2] = nz(restOffset ? normalizeAngleDeltaDeg(headingDeg - restOffset) : headingDeg);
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
      if (cue.autoYaw && (Math.abs(delta[0]) > 1e-3 || Math.abs(delta[1]) > 1e-3)) {
        const headingDeg = Math.atan2(delta[1], delta[0]) * 180 / Math.PI;
        const restOffset = forwardAxisToYawDeg(cue.forwardAxis ?? "+Y");
        pose.rotationDeg[2] = nz(normalizeAngleDeltaDeg(headingDeg - restOffset));
      } else if (cue.faceMotion && (Math.abs(delta[0]) > 1e-3 || Math.abs(delta[1]) > 1e-3)) {
        const headingDeg = Math.atan2(delta[1], delta[0]) * 180 / Math.PI;
        const restOffset = cue.forwardAxis ? forwardAxisToYawDeg(cue.forwardAxis) : 0;
        pose.rotationDeg[2] = nz(restOffset ? normalizeAngleDeltaDeg(headingDeg - restOffset) : headingDeg);
      }
      if (cue.groundClamp) pose.groundClamped = true;
      if (cue.footContact) pose.footContact = true;
      pose.moved = true;
      pose.localMoved = true;
      continue;
    }
  }
  for (const { actorNode, cues } of groupedPoseFrames.values()) {
    const ordered = [...cues].sort((a, b) => resolveCueWindow(a, spec)[0] - resolveCueWindow(b, spec)[0]);
    const perJoint = /* @__PURE__ */ new Map();
    for (const cue of ordered) {
      const expanded = expandPoseFrameJoints(
        hierarchy,
        actorNode,
        cue.joints,
        cue.handL,
        cue.handR,
        resolveScopedJoint
      );
      const entries = Object.entries(expanded);
      if (entries.length === 0) continue;
      const [w0, w1] = resolveCueWindow(cue, spec);
      const isScalarInstant = typeof cue.t === "number" || cue.t === void 0 && typeof cue.beats === "number";
      const isExplicitWindow = Array.isArray(cue.t) || cue.t === void 0 && Array.isArray(cue.beats);
      for (const [jKey, degVal] of entries) {
        if (typeof degVal !== "number" || !Number.isFinite(degVal)) continue;
        let tr = perJoint.get(jKey);
        if (!tr) {
          tr = { keys: [], ease: cue.ease };
          perJoint.set(jKey, tr);
        }
        if (isScalarInstant) {
          tr.keys.push([w0, degVal]);
        } else if (isExplicitWindow) {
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
  commitJointAccum();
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
    const hasMovedDescendant = topPose?.moved || topPose?.visible === false || topPose?.ownMaterialState !== void 0 || [...actors.values()].some(
      (p) => p.rootPath === top.path && (p.moved || !p.visible || p.ownMaterialState !== void 0)
    );
    if (hasMovedDescendant) {
      ensureSubtree(top);
    }
  }
  const propagateSubtree = (node, parentMatrix, parentMoved, parentVisible, parentMaterial = null) => {
    const pose = actors.get(node.path);
    const localMat = makeLocalTransformMatrix(pose.pivotMm, pose.rotationDeg, pose.offsetMm, pose.axisRotations, pose.scale);
    const worldMat = matMul(parentMatrix, localMat);
    const moved = pose.moved || parentMoved;
    const visible = pose.visible && parentVisible;
    let effectiveMaterial = parentMaterial;
    let isCageRoot = false;
    if (pose.ownMaterialState === "solid") {
      effectiveMaterial = null;
      isCageRoot = false;
    } else if (pose.ownMaterialState) {
      effectiveMaterial = pose.ownMaterialState;
      isCageRoot = effectiveMaterial.mode === "bbox" || effectiveMaterial.mode === "wireframe_bbox";
    }
    pose.worldMatrix = worldMat;
    pose.moved = moved;
    pose.visible = visible;
    pose.materialOverride = effectiveMaterial;
    pose.materialCageRoot = isCageRoot;
    pose.worldOriginMm = matTransformPoint(worldMat, node.originMm);
    const ownBox = node.directMeshBboxMm ? matTransformBbox(node.directMeshBboxMm, worldMat) : null;
    pose.directWorldBboxMm = ownBox;
    let accBox = ownBox;
    for (const child of node.children) {
      if (actors.has(child.path)) {
        const cb = propagateSubtree(child, worldMat, moved, visible, effectiveMaterial);
        const childVisible = actors.get(child.path).visible;
        if (childVisible && !child.isAnchor) {
          accBox = accBox ? unionBbox(accBox, cb) : cb;
        }
      } else if (!child.isAnchor) {
        const cb = matTransformBbox(child.bboxMm, worldMat);
        accBox = accBox ? unionBbox(accBox, cb) : cb;
      }
    }
    if (!accBox) {
      accBox = node.isAnchor ? { min: [...pose.worldOriginMm], max: [...pose.worldOriginMm] } : matTransformBbox(node.bboxMm, worldMat);
    } else {
      accBox = { min: [...accBox.min], max: [...accBox.max] };
    }
    pose.worldBboxMm = accBox;
    pose.worldCenterMm = node.isAnchor ? [...pose.worldOriginMm] : [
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
      if (p && (isFootNodeName(n.nodeName) || n.role?.startsWith("foot_") || n.role?.endsWith(".sole"))) {
        const zVal = n.isAnchor ? p.worldOriginMm[2] : p.worldBboxMm.min[2];
        best = best === null ? zVal : Math.min(best, zVal);
      }
      for (const c of n.children) walk(c);
    };
    walk(node);
    return best;
  };
  commitJointAccum();
  for (const rootPath of pelvisIsolateActors) {
    const rootActor = hierarchy.byName.get(rootPath);
    if (!rootActor) continue;
    let pelvYaw = 0;
    let pelvRoll = 0;
    for (const j of hierarchy.joints) {
      const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
      if (!n || n.rootPath !== rootPath) continue;
      const p = actors.get(n.path);
      if (!p) continue;
      const low = `${j.name} ${n.nodeName}`.toLowerCase();
      if (/pelvis.*yaw/.test(low)) pelvYaw += p.rotationDeg[2] ?? 0;
      if (/pelvis.*roll/.test(low)) pelvRoll += p.rotationDeg[1] ?? 0;
    }
    if (Math.abs(pelvYaw) > 0.1 || Math.abs(pelvRoll) > 0.1) {
      for (const j of hierarchy.joints) {
        const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
        if (!n || n.rootPath !== rootPath) continue;
        const low = `${j.name} ${n.nodeName}`.toLowerCase();
        if (/hip_[lr]_yaw/.test(low) && Math.abs(pelvYaw) > 0.1) {
          applyJointAngle(n, j, -pelvYaw);
        } else if (/hip_[lr]_roll/.test(low) && Math.abs(pelvRoll) > 0.1) {
          applyJointAngle(n, j, -pelvRoll);
        }
      }
    }
  }
  for (const rootPath of flatFeetActors) {
    const rootActor = hierarchy.byName.get(rootPath);
    if (!rootActor) continue;
    for (const side of ["l", "r"]) {
      let sumPitch = 0;
      let ankleNode = null;
      let ankleMeta = null;
      for (const j of hierarchy.joints) {
        const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name);
        if (!n || n.rootPath !== rootPath) continue;
        const p = actors.get(n.path);
        const low = `${j.name} ${n.nodeName}`.toLowerCase();
        if (new RegExp(`(?:^|[_/-])(hip|thigh|knee)_${side}(?:_pitch)?$`).test(low) || j.role === `leg_${side}.hip` || j.role === `leg_${side}.knee`) {
          if (p) sumPitch += p.rotationDeg[0] ?? 0;
        }
        if (new RegExp(`(?:^|[_/-])(ank|ankle)_${side}(?:_pitch)?$`).test(low) || j.role === `leg_${side}.ankle`) {
          ankleNode = n;
          ankleMeta = j;
        }
      }
      if (ankleNode && Math.abs(sumPitch) > 0.5) {
        applyJointAngle(ankleNode, ankleMeta, -sumPitch);
      }
    }
  }
  commitJointAccum();
  for (const top of hierarchy.topActors) {
    propagateSubtree(top, matIdentity(), false, true);
    const rootPose = actors.get(top.path);
    if (seatTargets.has(top.path)) {
      const targetSeatZ = seatTargets.get(top.path);
      const findSeatNode = (n) => {
        if (/(?:^|[_/-])seat_anchor(?:$|[_/-])/i.test(n.nodeName)) return n;
        for (const c of n.children) {
          const hit = findSeatNode(c);
          if (hit) return hit;
        }
        return null;
      };
      const findPelvisNode = (n) => {
        if (/(?:^|[_/-])(pelvis|hip_root|hips)(?:$|[_/-])/i.test(n.nodeName)) return n;
        for (const c of n.children) {
          const hit = findPelvisNode(c);
          if (hit) return hit;
        }
        return null;
      };
      const seatNode = findSeatNode(top) ?? findPelvisNode(top) ?? top;
      const seatPose = actors.get(seatNode.path);
      const currentSeatZ = seatPose ? seatPose.worldOriginMm[2] : seatNode.originMm[2];
      const dz = targetSeatZ - currentSeatZ;
      if (Math.abs(dz) > 1e-4) {
        rootPose.offsetMm[2] = nz(rootPose.offsetMm[2] + dz);
        rootPose.localMoved = true;
        rootPose.moved = true;
        shiftSubtreeZ(top, dz);
      }
      continue;
    }
    const lowTop = top.nodeName.toLowerCase();
    const isSetContainer = lowTop === "wunderkammer_scene" || lowTop === "scene" || /(?:^|_)set(?:_|$)/.test(lowTop);
    const hasHumanoidJoints = top.joints.some(
      (jn) => /(?:hip|knee|ankle|thigh|pelvis|waist|hum_|foot|sole)/i.test(jn)
    );
    const footMinZRest = !isSetContainer && hasHumanoidJoints ? findLowestFootZ(top) : null;
    const isGroundArticulatedDoll = footMinZRest !== null && top.joints.length >= 2 && Math.abs(top.bboxMm.min[2] - groundZ) <= 80 && !airborneActors.has(top.path) && !rootPose.hasVerticalLift && rootPose.attachedTo === null && (rootPose.moved || [...actors.values()].some((p) => p.rootPath === top.path && p.moved));
    const effectiveFootContact = rootPose.footContact || isGroundArticulatedDoll;
    if (rootPose.groundClamped || effectiveFootContact) {
      const footMinZ = footMinZRest;
      const lowestZ = footMinZ !== null ? Math.min(footMinZ, rootPose.worldBboxMm.min[2]) : rootPose.worldBboxMm.min[2];
      let dz = 0;
      if (effectiveFootContact && !rootPose.hasVerticalLift) {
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
  if (pendingHandLocks.length > 0) {
    const ikAccess = {
      getWorldMatrix: (nodePath) => {
        if (!nodePath) return matIdentity();
        const p = actors.get(nodePath);
        return p ? p.worldMatrix : matIdentity();
      },
      getAxisRotDeg: (nodePath, idx) => {
        const p = actors.get(nodePath);
        return p ? p.rotationDeg[idx] ?? 0 : 0;
      },
      setAxisRotDeg: (nodePath, pivotMm, idx, deg) => {
        const res = ensureActor(nodePath);
        if (!res) return;
        res.pose.pivotMm = [...pivotMm];
        res.pose.rotationDeg[idx] = nz(deg);
        res.pose.moved = true;
        res.pose.localMoved = true;
      },
      getJointAngleDeg: (dof) => {
        const p = actors.get(dof.node.path);
        if (!p) return 0;
        if (!dof.isArbitraryAxis) return p.rotationDeg[dof.idx] ?? 0;
        const match = p.axisRotations?.find(
          (ar) => Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 && Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 && Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3
        );
        return match ? match.deg : 0;
      },
      setJointAngleDeg: (dof, deg) => {
        const res = ensureActor(dof.node.path);
        if (!res) return;
        res.pose.pivotMm = [...dof.jointMeta.positionMm];
        if (!dof.isArbitraryAxis) {
          res.pose.rotationDeg[dof.idx] = nz(deg);
        } else {
          if (!res.pose.axisRotations) res.pose.axisRotations = [];
          const idx = res.pose.axisRotations.findIndex(
            (ar) => Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 && Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 && Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3
          );
          if (idx >= 0) {
            res.pose.axisRotations[idx] = { axis: [...dof.axisVec], deg: nz(deg) };
          } else {
            res.pose.axisRotations.push({ axis: [...dof.axisVec], deg: nz(deg) });
          }
        }
        res.pose.moved = true;
        res.pose.localMoved = true;
      },
      propagateActor: (rootActor) => {
        ensureSubtree(rootActor);
        propagateSubtree(rootActor, matIdentity(), false, true);
      }
    };
    for (const hl of pendingHandLocks) {
      const span = Math.max(1e-6, hl.t1 - hl.t0);
      const rawBlend = typeof hl.blendS === "number" && Number.isFinite(hl.blendS) && hl.blendS >= 0 ? hl.blendS : 0.3;
      const blendS = Math.min(rawBlend, span * 0.5);
      let weight = 1;
      if (blendS > 1e-4) {
        if (tS < hl.t0 + blendS) {
          weight = applyEase((tS - hl.t0) / blendS, hl.ease ?? "in_out");
        } else if (tS > hl.t1 - blendS) {
          weight = applyEase((hl.t1 - tS) / blendS, hl.ease ?? "in_out");
        }
      }
      if (weight <= 1e-5) continue;
      const fromChain = discoverArmChain(hierarchy, hl.from);
      if (!fromChain) continue;
      ensureSubtree(fromChain.rootActor);
      propagateSubtree(fromChain.rootActor, matIdentity(), false, true);
      let toChain = null;
      let toNode = null;
      let toWorldPointMm;
      let toCenterMm;
      if (Array.isArray(hl.to) && hl.to.length === 3) {
        const off = hl.offsetMm ?? [0, 0, 0];
        toWorldPointMm = [nz(hl.to[0] + off[0]), nz(hl.to[1] + off[1]), nz(hl.to[2] + off[2])];
        toCenterMm = [nz(hl.to[0]), nz(hl.to[1]), nz(hl.to[2])];
      } else if (typeof hl.to === "string") {
        toNode = hierarchy.byName.get(hl.to) ?? hierarchy.nodeByJointName.get(hl.to) ?? null;
        if (!toNode) continue;
        const toRoot = hierarchy.byName.get(toNode.rootPath) ?? toNode;
        ensureSubtree(toRoot);
        propagateSubtree(toRoot, matIdentity(), false, true);
        toChain = discoverArmChain(hierarchy, hl.to);
        const toPose = actors.get((toChain ? toChain.endNode : toNode).path);
        const basePt = (toChain ? toChain.endNode : toNode).isAnchor ? [...toPose.worldOriginMm] : [...toPose.worldCenterMm];
        if (Array.isArray(hl.offsetMm) && hl.offsetMm.length === 3) {
          const rotOff = matTransformDir(toPose.worldMatrix, hl.offsetMm);
          toWorldPointMm = add3(basePt, rotOff);
        } else {
          toWorldPointMm = basePt;
        }
        toCenterMm = [...toPose.worldCenterMm];
      } else {
        continue;
      }
      const effectiveMode = hl.mode ?? (toChain && toChain.rootActor.path !== fromChain.rootActor.path ? "palm_to_palm" : "palm_to_target");
      const ikRes = solveHandLock(ikAccess, {
        fromChain,
        toChain,
        toWorldPointMm,
        toCenterMm,
        midpointOffsetMm: toChain && (effectiveMode === "palm_to_palm" || effectiveMode === "midpoint") ? hl.offsetMm : void 0,
        mode: effectiveMode,
        weight,
        handPose: hl.handPose,
        partnerHandPose: hl.partnerHandPose,
        pole: hl.pole,
        clearancePlaneZ: hl.clearancePlaneZ
      });
      if (ikRes && weight >= 0.5) {
        const fromPosePost = actors.get(fromChain.endNode.path);
        const actualGrip = fromPosePost ? fromChain.endNode.isAnchor ? fromPosePost.worldOriginMm : fromPosePost.worldCenterMm : null;
        const errMm = actualGrip ? Math.hypot(
          actualGrip[0] - toWorldPointMm[0],
          actualGrip[1] - toWorldPointMm[1],
          actualGrip[2] - toWorldPointMm[2]
        ) : 0;
        ikResiduals.push({
          cueId: hl.cueId,
          errorMm: nz(errMm),
          clamped: ikRes.clamped,
          targetReachMm: ikRes.targetReachMm,
          maxReachMm: ikRes.maxReachMm
        });
      }
      if (hl.allowContact !== false && weight > 0.05 && toNode && toNode.rootPath !== fromChain.rootActor.path) {
        const fromRootPose = actors.get(fromChain.rootActor.path);
        const toRootPose = actors.get(toNode.rootPath);
        if (fromRootPose && !fromRootPose.coupledWith.includes(toNode.rootPath)) {
          fromRootPose.coupledWith.push(toNode.rootPath);
        }
        if (toRootPose && !toRootPose.coupledWith.includes(fromChain.rootActor.path)) {
          toRootPose.coupledWith.push(fromChain.rootActor.path);
        }
      }
      if (weight >= 0.99) {
        const fromPoseAfter = actors.get(fromChain.endNode.path);
        const fromPt = fromPoseAfter ? fromChain.endNode.isAnchor ? [...fromPoseAfter.worldOriginMm] : [...fromPoseAfter.worldCenterMm] : void 0;
        const targetNode = toChain ? toChain.endNode : toNode;
        const targetPoseAfter = targetNode ? actors.get(targetNode.path) : null;
        let tgtPt;
        if (toChain && (effectiveMode === "palm_to_palm" || effectiveMode === "midpoint")) {
          tgtPt = targetPoseAfter ? toChain.endNode.isAnchor ? [...targetPoseAfter.worldOriginMm] : [...targetPoseAfter.worldCenterMm] : void 0;
        } else {
          tgtPt = [...toWorldPointMm];
        }
        handLinks.push({
          cueId: hl.cueId,
          fromPath: fromChain.endNode.path,
          toPath: targetNode ? targetNode.path : "__world__",
          maxDriftMm: typeof hl.maxDriftMm === "number" && hl.maxDriftMm > 0 ? hl.maxDriftMm : 80,
          fromPointMm: fromPt,
          targetPointMm: tgtPt
        });
      }
    }
  }
  if (pendingFootLocks.length > 0) {
    const legIkAccess = {
      getWorldMatrix: (nodePath) => {
        if (!nodePath) return matIdentity();
        const p = actors.get(nodePath);
        return p ? p.worldMatrix : matIdentity();
      },
      getAxisRotDeg: (nodePath, idx) => {
        const p = actors.get(nodePath);
        return p ? p.rotationDeg[idx] ?? 0 : 0;
      },
      setAxisRotDeg: (nodePath, pivotMm, idx, deg) => {
        const res = ensureActor(nodePath);
        if (!res) return;
        res.pose.pivotMm = [...pivotMm];
        res.pose.rotationDeg[idx] = nz(deg);
        res.pose.moved = true;
        res.pose.localMoved = true;
      },
      getJointAngleDeg: (dof) => {
        const p = actors.get(dof.node.path);
        if (!p) return 0;
        if (!dof.isArbitraryAxis) return p.rotationDeg[dof.idx] ?? 0;
        const match = p.axisRotations?.find(
          (ar) => Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 && Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 && Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3
        );
        return match ? match.deg : 0;
      },
      setJointAngleDeg: (dof, deg) => {
        const res = ensureActor(dof.node.path);
        if (!res) return;
        res.pose.pivotMm = [...dof.jointMeta.positionMm];
        if (!dof.isArbitraryAxis) {
          res.pose.rotationDeg[dof.idx] = nz(deg);
        } else {
          if (!res.pose.axisRotations) res.pose.axisRotations = [];
          const idx = res.pose.axisRotations.findIndex(
            (ar) => Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 && Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 && Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3
          );
          if (idx >= 0) {
            res.pose.axisRotations[idx] = { axis: [...dof.axisVec], deg: nz(deg) };
          } else {
            res.pose.axisRotations.push({ axis: [...dof.axisVec], deg: nz(deg) });
          }
        }
        res.pose.moved = true;
        res.pose.localMoved = true;
      },
      propagateActor: (rootActor) => {
        ensureSubtree(rootActor);
        propagateSubtree(rootActor, matIdentity(), false, true);
      }
    };
    for (const fl of pendingFootLocks) {
      const span = Math.max(1e-6, fl.t1 - fl.t0);
      const blendS = Math.min(fl.blendS, span * 0.5);
      let weight = 1;
      if (blendS > 1e-4) {
        if (tS < fl.t0 + blendS) weight = applyEase((tS - fl.t0) / blendS, fl.ease ?? "in_out");
        else if (tS > fl.t1 - blendS) weight = applyEase((fl.t1 - tS) / blendS, fl.ease ?? "in_out");
      }
      if (weight <= 1e-5) continue;
      solveFootLock(legIkAccess, {
        hierarchy,
        actorNode: fl.actorNode,
        stance: fl.stance,
        groundZ: fl.groundZ,
        footTargetL: fl.footTargetL,
        footTargetR: fl.footTargetR,
        flatFeet: fl.flatFeet,
        weight
      });
    }
  }
  const extractEulerZyxDeg = (m) => {
    const s0 = Math.hypot(m[0], m[1], m[2]) || 1;
    const s1 = Math.hypot(m[4], m[5], m[6]) || 1;
    const s2 = Math.hypot(m[8], m[9], m[10]) || 1;
    const r00 = m[0] / s0;
    const r10 = m[1] / s0;
    const r20 = m[2] / s0;
    const r21 = m[6] / s1;
    const r22 = m[10] / s2;
    const r01 = m[4] / s1;
    const r11 = m[5] / s1;
    const sy = Math.max(-1, Math.min(1, -r20));
    const ry = Math.asin(sy);
    let rx;
    let rz;
    if (Math.abs(Math.cos(ry)) > 1e-5) {
      rx = Math.atan2(r21, r22);
      rz = Math.atan2(r10, r00);
    } else {
      rx = Math.atan2(-r01, r11);
      rz = 0;
    }
    return [nz(rx * 180 / Math.PI), nz(ry * 180 / Math.PI), nz(rz * 180 / Math.PI)];
  };
  for (const cue of activeCues) {
    if (cue.verb !== "attach" || !cue.parent) continue;
    const [t0, t1] = resolveCueWindow(cue, spec);
    const childRes = ensureActor(cue.target ?? "");
    const parentNode = hierarchy.byName.get(cue.parent) ?? hierarchy.nodeByJointName.get(cue.parent);
    if (!childRes || !parentNode) continue;
    const childOrigin = unwrapEffectiveOrigin(childRes.node);
    if (tS < t0) {
      continue;
    }
    if (tS > t1) {
      if (cue.restAt && Array.isArray(cue.restAt.pos) && cue.restAt.pos.length === 3) {
        childRes.pose.pivotMm = [...childOrigin];
        childRes.pose.offsetMm = sub3(cue.restAt.pos, childOrigin);
        if (typeof cue.restAt.rz === "number" && Number.isFinite(cue.restAt.rz)) {
          childRes.pose.rotationDeg = [0, 0, nz(cue.restAt.rz)];
        }
        childRes.pose.axisRotations = void 0;
        childRes.pose.moved = true;
        childRes.pose.localMoved = true;
        ensureSubtree(childRes.node);
        propagateSubtree(childRes.node, matIdentity(), false, true);
      }
      continue;
    }
    const parentRoot = hierarchy.byName.get(parentNode.rootPath) ?? parentNode;
    if (!actors.has(parentNode.path)) {
      ensureSubtree(parentRoot);
      propagateSubtree(parentRoot, matIdentity(), false, true);
    }
    const parentPose = actors.get(parentNode.path);
    const parentMat = parentPose ? parentPose.worldMatrix : matIdentity();
    const attachMode = cue.mode === "snap" || cue.keepOffset === false ? "snap" : "preserve";
    if (attachMode === "snap") {
      const parentLivePt = matTransformPoint(parentMat, parentNode.originMm);
      const localOff = Array.isArray(cue.offsetMm) && cue.offsetMm.length === 3 ? cue.offsetMm : [0, 0, 0];
      const worldOff = matTransformDir(parentMat, localOff);
      const targetPt = add3(parentLivePt, worldOff);
      const extraRot = Array.isArray(cue.rotDeg) && cue.rotDeg.length === 3 ? matRotateEulerDeg(cue.rotDeg) : matIdentity();
      const totalRotMat = matMul(parentMat, extraRot);
      childRes.pose.pivotMm = [...childOrigin];
      childRes.pose.offsetMm = sub3(targetPt, childOrigin);
      childRes.pose.rotationDeg = extractEulerZyxDeg(totalRotMat);
      childRes.pose.axisRotations = void 0;
    } else {
      const curBasePt = add3(childOrigin, childRes.pose.offsetMm);
      const movedPt = matTransformPoint(parentMat, curBasePt);
      const curRotMat = matRotateEulerDeg(childRes.pose.rotationDeg);
      const totalRotMat = matMul(parentMat, curRotMat);
      childRes.pose.pivotMm = [...childOrigin];
      childRes.pose.offsetMm = sub3(movedPt, childOrigin);
      childRes.pose.rotationDeg = extractEulerZyxDeg(totalRotMat);
      childRes.pose.axisRotations = void 0;
    }
    childRes.pose.attachedTo = parentNode.path;
    childRes.pose.moved = true;
    childRes.pose.localMoved = true;
    ensureSubtree(childRes.node);
    propagateSubtree(childRes.node, matIdentity(), false, true);
  }
  const worldDirToParentLocal = (parentMat, dir) => {
    const s0 = Math.hypot(parentMat[0], parentMat[1], parentMat[2]) || 1;
    const s1 = Math.hypot(parentMat[4], parentMat[5], parentMat[6]) || 1;
    const s2 = Math.hypot(parentMat[8], parentMat[9], parentMat[10]) || 1;
    const u0x = parentMat[0] / s0;
    const u0y = parentMat[1] / s0;
    const u0z = parentMat[2] / s0;
    const u1x = parentMat[4] / s1;
    const u1y = parentMat[5] / s1;
    const u1z = parentMat[6] / s1;
    const u2x = parentMat[8] / s2;
    const u2y = parentMat[9] / s2;
    const u2z = parentMat[10] / s2;
    return [
      nz(u0x * dir[0] + u0y * dir[1] + u0z * dir[2]),
      nz(u1x * dir[0] + u1y * dir[1] + u1z * dir[2]),
      nz(u2x * dir[0] + u2y * dir[1] + u2z * dir[2])
    ];
  };
  const pendingLookAts = [];
  for (const cue of activeCues) {
    if (cue.verb !== "look_at" || cue.aimAt === void 0) continue;
    const [t0, t1] = resolveCueWindow(cue, spec);
    if (tS < t0 || tS > t1) continue;
    const res = ensureActor(cue.target ?? "");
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
    const worldDir = sub3(aimPoint, res.pose.worldCenterMm);
    const parentPose = res.node.parentPath ? actors.get(res.node.parentPath) : void 0;
    const localDir = parentPose ? worldDirToParentLocal(parentPose.worldMatrix, worldDir) : worldDir;
    pendingLookAts.push({
      node: res.node,
      pose: res.pose,
      localDir,
      pivot: cue.pivot,
      forwardAxis: cue.forwardAxis
    });
  }
  if (pendingLookAts.length > 0) {
    const affectedRoots = /* @__PURE__ */ new Set();
    for (const la of pendingLookAts) {
      const horiz = Math.hypot(la.localDir[0], la.localDir[1]);
      if (horiz > 1e-3 || Math.abs(la.localDir[2]) > 1e-3) {
        if (la.pivot !== void 0) {
          la.pose.pivotMm = resolvePivot(la.node, la.pivot);
        }
        const rawYawDeg = Math.atan2(la.localDir[1], la.localDir[0]) * 180 / Math.PI;
        const yawOffset = la.forwardAxis ? forwardAxisToYawDeg(la.forwardAxis) : 0;
        la.pose.rotationDeg[2] = nz(yawOffset ? normalizeAngleDeltaDeg(rawYawDeg - yawOffset) : rawYawDeg);
        la.pose.rotationDeg[0] = nz(Math.atan2(la.localDir[2], Math.max(1e-3, horiz)) * 180 / Math.PI);
        la.pose.moved = true;
        la.pose.localMoved = true;
        affectedRoots.add(la.node.rootPath);
      }
    }
    for (const rootPath of affectedRoots) {
      const rootActor = hierarchy.byName.get(rootPath);
      if (!rootActor) continue;
      ensureSubtree(rootActor);
      propagateSubtree(rootActor, matIdentity(), false, true);
    }
  }
  return {
    tS,
    tickIndex,
    actors,
    lights,
    handLinks,
    ...ikResiduals.length > 0 ? { ikResiduals } : {}
  };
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
function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function catmullRom3(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  const eval1 = (v0, v1, v2, v3) => 0.5 * (2 * v1 + (-v0 + v2) * t + (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 + (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
  return [
    nz(eval1(p0[0], p1[0], p2[0], p3[0])),
    nz(eval1(p0[1], p1[1], p2[1], p3[1])),
    nz(eval1(p0[2], p1[2], p2[2], p3[2]))
  ];
}
function computeDofMetrics(dof, lensMm, eyeMm, targetMm, hierarchy, frame) {
  const fStop = Math.max(0.7, Math.min(32, Number.isFinite(dof.fStop) ? dof.fStop : 4));
  const f = Math.max(12, Math.min(200, lensMm));
  const observerScale = Math.max(1e-3, Math.min(1e3, dof.observerScale ?? 1));
  const sensorHeightMm = Math.max(4, Math.min(70, dof.sensorHeightMm ?? 24));
  let focusDistanceMm = Math.max(10, dist3(eyeMm, targetMm));
  if (typeof dof.focus === "number" && Number.isFinite(dof.focus)) {
    focusDistanceMm = Math.max(10, dof.focus);
  } else if (Array.isArray(dof.focus) && dof.focus.length === 3) {
    focusDistanceMm = Math.max(10, dist3(eyeMm, dof.focus));
  } else if (typeof dof.focus === "string" && dof.focus !== "subject") {
    const sub = resolveSubject(dof.focus, hierarchy, frame, "core");
    focusDistanceMm = Math.max(10, dist3(eyeMm, sub.center));
  }
  const effDist = focusDistanceMm * observerScale;
  const cocMm = sensorHeightMm / 800;
  const hyperfocalEff = f * f / (fStop * cocMm) + f;
  const nearEff = effDist * Math.max(1, hyperfocalEff - f) / Math.max(1e-3, hyperfocalEff + effDist - 2 * f);
  const farEff = effDist < hyperfocalEff ? effDist * Math.max(1, hyperfocalEff - f) / Math.max(1e-3, hyperfocalEff - effDist) : null;
  const dofNearMm = round1(nearEff / observerScale);
  const dofFarMm = farEff !== null ? round1(farEff / observerScale) : null;
  const dofSpanMm = dofFarMm !== null ? round1(Math.max(0, dofFarMm - dofNearMm)) : null;
  const hyperfocalMm = round1(hyperfocalEff / observerScale);
  const regime = effDist < 600 ? "macro_miniature" : effDist < 2500 ? "tabletop" : effDist < 15e3 ? "human" : "monumental";
  return {
    fStop: round1(fStop),
    lensMm: round1(f),
    focusDistanceMm: round1(focusDistanceMm),
    dofNearMm,
    dofFarMm,
    dofSpanMm,
    hyperfocalMm,
    circleOfConfusionMm: Math.round(cocMm * 1e3) / 1e3,
    observerScale,
    regime
  };
}
function bboxRadius(b) {
  const dx = b.max[0] - b.min[0];
  const dy = b.max[1] - b.min[1];
  const dz = b.max[2] - b.min[2];
  return Math.max(10, 0.5 * Math.hypot(dx, dy, dz));
}
function bboxCenter(b) {
  return [
    nz((b.min[0] + b.max[0]) / 2),
    nz((b.min[1] + b.max[1]) / 2),
    nz((b.min[2] + b.max[2]) / 2)
  ];
}
var HIPS_LOCK_RE = /(?:^|[_/-])cam_lock_hips(?:$|[_/-])/i;
var CHEST_LOCK_RE = /(?:^|[_/-])cam_lock_chest(?:$|[_/-])/i;
var CORE_ANCHOR_PRIMARY_RE = /(?:^|[_/-])(pelvis|hip_root|hips|floorpan|chassis|hull)(?:$|[_/-])/i;
var CORE_ANCHOR_SECONDARY_RE = /(?:^|[_/-])(chest|torso|ribcage|trunk|body|cabin)(?:$|[_/-])/i;
function findSubtreeNodeByRegex(actorPath, hierarchy, re) {
  const actor = hierarchy.byName.get(actorPath);
  if (!actor) return null;
  const prefix = `${actor.path}/`;
  const seen = /* @__PURE__ */ new Set();
  for (const node of hierarchy.byName.values()) {
    if (seen.has(node.path)) continue;
    seen.add(node.path);
    if (node.path !== actor.path && !node.path.startsWith(prefix)) continue;
    if (re.test(node.nodeName)) return node.path;
  }
  return null;
}
function findCoreAnchorPath(actorPath, hierarchy, mode = "core") {
  const actor = hierarchy.byName.get(actorPath);
  if (!actor || actor.children.length === 0) return null;
  if (mode === "hips") {
    return findSubtreeNodeByRegex(actorPath, hierarchy, HIPS_LOCK_RE) ?? findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_PRIMARY_RE);
  }
  if (mode === "chest") {
    return findSubtreeNodeByRegex(actorPath, hierarchy, CHEST_LOCK_RE) ?? findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_SECONDARY_RE) ?? findSubtreeNodeByRegex(actorPath, hierarchy, HIPS_LOCK_RE) ?? findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_PRIMARY_RE);
  }
  return findSubtreeNodeByRegex(actorPath, hierarchy, HIPS_LOCK_RE) ?? findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_PRIMARY_RE) ?? findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_SECONDARY_RE);
}
function isFiniteVec3(v) {
  return Array.isArray(v) && v.length === 3 && typeof v[0] === "number" && Number.isFinite(v[0]) && typeof v[1] === "number" && Number.isFinite(v[1]) && typeof v[2] === "number" && Number.isFinite(v[2]);
}
function rigidRotateDir(m, v) {
  const s0 = Math.hypot(m[0], m[1], m[2]) || 1;
  const s1 = Math.hypot(m[4], m[5], m[6]) || 1;
  const s2 = Math.hypot(m[8], m[9], m[10]) || 1;
  const r00 = m[0] / s0;
  const r10 = m[1] / s0;
  const r20 = m[2] / s0;
  const r01 = m[4] / s1;
  const r11 = m[5] / s1;
  const r21 = m[6] / s1;
  const r02 = m[8] / s2;
  const r12 = m[9] / s2;
  const r22 = m[10] / s2;
  return [
    nz(r00 * v[0] + r01 * v[1] + r02 * v[2]),
    nz(r10 * v[0] + r11 * v[1] + r12 * v[2]),
    nz(r20 * v[0] + r21 * v[1] + r22 * v[2])
  ];
}
function resolveSubject(subject, hierarchy, frame, trackAnchor = "core") {
  if (Array.isArray(subject) && subject.length === 3) {
    const sceneR = hierarchy.totalBboxMm ? bboxRadius(hierarchy.totalBboxMm) : 2e3;
    const fallbackR = sceneR > 4800 ? 800 : Math.min(1200, sceneR * 0.25);
    return { center: [nz(subject[0]), nz(subject[1]), nz(subject[2])], radius: fallbackR, actorPath: null };
  }
  if (typeof subject === "string" && subject !== "__scene__") {
    const node = hierarchy.byName.get(subject);
    if (node) {
      const pose = frame.actors.get(node.path);
      if (trackAnchor !== "bbox" && pose) {
        const restCenter = bboxCenter(node.bboxMm);
        const restRadius = bboxRadius(node.bboxMm);
        if (trackAnchor === "root") {
          const dx2 = pose.worldOriginMm[0] - node.originMm[0];
          const dy2 = pose.worldOriginMm[1] - node.originMm[1];
          const dz2 = pose.worldOriginMm[2] - node.originMm[2];
          return {
            center: [nz(restCenter[0] + dx2), nz(restCenter[1] + dy2), nz(restCenter[2] + dz2)],
            radius: restRadius,
            actorPath: node.path
          };
        }
        const anchorPath = findCoreAnchorPath(node.path, hierarchy, trackAnchor);
        if (anchorPath) {
          const anchorNode = hierarchy.byName.get(anchorPath);
          const anchorPose = frame.actors.get(anchorPath);
          if (anchorNode && anchorPose) {
            if (trackAnchor === "hips" || trackAnchor === "chest") {
              const livePt = anchorPose.directWorldBboxMm ? bboxCenter(anchorPose.directWorldBboxMm) : anchorPose.worldOriginMm;
              return {
                center: [nz(livePt[0]), nz(livePt[1]), nz(livePt[2])],
                radius: restRadius,
                actorPath: node.path
              };
            }
            const restAnchorPt = anchorNode.directMeshBboxMm ? bboxCenter(anchorNode.directMeshBboxMm) : anchorNode.originMm;
            const liveAnchorPt = anchorPose.directWorldBboxMm ? bboxCenter(anchorPose.directWorldBboxMm) : anchorPose.worldOriginMm;
            const center2 = [
              nz(restCenter[0] + (liveAnchorPt[0] - restAnchorPt[0])),
              nz(restCenter[1] + (liveAnchorPt[1] - restAnchorPt[1])),
              nz(restCenter[2] + (liveAnchorPt[2] - restAnchorPt[2]))
            ];
            return { center: center2, radius: restRadius, actorPath: node.path };
          }
        }
        const dx = pose.worldOriginMm[0] - node.originMm[0];
        const dy = pose.worldOriginMm[1] - node.originMm[1];
        const dz = pose.worldOriginMm[2] - node.originMm[2];
        const center = [
          nz(restCenter[0] + dx),
          nz(restCenter[1] + dy),
          nz(restCenter[2] + dz)
        ];
        return { center, radius: restRadius, actorPath: node.path };
      }
      const box = pose ? pose.worldBboxMm : node.bboxMm;
      return { center: bboxCenter(box), radius: bboxRadius(box), actorPath: node.path };
    }
  }
  if (hierarchy.totalBboxMm) {
    return {
      center: bboxCenter(hierarchy.totalBboxMm),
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
function segmentBoxFirstHit(p0, p1, b, minT = 0.16, maxT = 0.98) {
  let tNear = minT;
  let tFar = maxT;
  for (let i = 0; i < 3; i++) {
    const dir = p1[i] - p0[i];
    const lo = b.min[i];
    const hi = b.max[i];
    if (Math.abs(dir) < 1e-6) {
      if (p0[i] < lo || p0[i] > hi) return null;
    } else {
      let t1 = (lo - p0[i]) / dir;
      let t2 = (hi - p0[i]) / dir;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tNear = Math.max(tNear, t1);
      tFar = Math.min(tFar, t2);
      if (tNear > tFar) return null;
    }
  }
  return tNear >= minT && tNear <= maxT ? tNear : null;
}
function applyAutoClearance(eye, target, frame, groundZ, subjectRootPath) {
  let out = [...eye];
  let nudged = false;
  const minClearZ = groundZ + 25;
  if (out[2] < minClearZ) {
    out[2] = nz(minClearZ);
    nudged = true;
  }
  for (const [path, pose] of frame.actors) {
    if (!pose.visible) continue;
    if (subjectRootPath && (path === subjectRootPath || pose.rootPath === subjectRootPath)) continue;
    const b = pose.directWorldBboxMm ?? pose.worldBboxMm;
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
  const rayDist = Math.hypot(out[0] - target[0], out[1] - target[1], out[2] - target[2]);
  if (rayDist > 120) {
    let earliestT = 1;
    for (const [path, pose] of frame.actors) {
      if (!pose.visible) continue;
      if (subjectRootPath && (path === subjectRootPath || pose.rootPath === subjectRootPath)) continue;
      const b = pose.directWorldBboxMm;
      if (!b) continue;
      if (b.max[2] - b.min[2] < 40) continue;
      if (pointInsideExpandedBox(target, b, 0) && pointInsideExpandedBox(out, b, 0)) continue;
      if (pointInsideExpandedBox(target, b, 10)) continue;
      const hit = segmentBoxFirstHit(target, out, b, 0.18, 0.96);
      if (hit !== null && hit < earliestT) {
        earliestT = hit;
      }
    }
    if (earliestT < 0.96) {
      const pullT = Math.max(0.28, earliestT - Math.min(0.08, 60 / rayDist));
      out = [
        nz(target[0] + (out[0] - target[0]) * pullT),
        nz(target[1] + (out[1] - target[1]) * pullT),
        nz(Math.max(minClearZ, target[2] + (out[2] - target[2]) * pullT))
      ];
      nudged = true;
    }
  }
  return { eye: out, nudged };
}
function resolveShotWindow(shot, spec) {
  if (Array.isArray(shot.t) && shot.t.length >= 2 && typeof shot.t[0] === "number" && Number.isFinite(shot.t[0]) && typeof shot.t[1] === "number" && Number.isFinite(shot.t[1])) {
    return [shot.t[0], Math.max(shot.t[0] + 1e-4, shot.t[1])];
  }
  if (Array.isArray(shot.beats) && shot.beats.length >= 2 && typeof shot.beats[0] === "number" && Number.isFinite(shot.beats[0]) && typeof shot.beats[1] === "number" && Number.isFinite(shot.beats[1]) && typeof spec.bpm === "number" && Number.isFinite(spec.bpm) && spec.bpm > 0) {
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
function evaluateCameraPoseRaw(spec, hierarchy, frame, tS, shot, opts) {
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0;
  const [t0, t1] = resolveShotWindow(shot, spec);
  const rawU = Math.max(0, Math.min(1, (tS - t0) / (t1 - t0)));
  const u = applyEase(rawU, shot.ease ?? "in_out");
  const trackAnchor = shot.trackAnchor ?? "core";
  const startSub = resolveSubject(shot.subject, hierarchy, frame, trackAnchor);
  const endSub = shot.endSubject !== void 0 ? resolveSubject(shot.endSubject, hierarchy, frame, trackAnchor) : startSub;
  const hasExplicitTarget = isFiniteVec3(shot.target);
  const hasExplicitEye = isFiniteVec3(shot.eye);
  const hasExplicitWaypoints = shot.move === "flythrough" && Array.isArray(shot.waypoints) && shot.waypoints.length >= 2;
  const aimOff = isFiniteVec3(shot.aimOffsetMm) ? shot.aimOffsetMm : [0, 0, 0];
  const baseTarget = hasExplicitTarget ? [nz(shot.target[0]), nz(shot.target[1]), nz(shot.target[2])] : lerp3(startSub.center, endSub.center, u);
  const liveTarget = [
    nz(baseTarget[0] + aimOff[0]),
    nz(baseTarget[1] + aimOff[1]),
    nz(baseTarget[2] + aimOff[2])
  ];
  const autoRadius = startSub.radius + (endSub.radius - startSub.radius) * u;
  const radius = typeof shot.subjectRadiusMm === "number" && Number.isFinite(shot.subjectRadiusMm) && shot.subjectRadiusMm > 0 ? Math.max(10, shot.subjectRadiusMm) : autoRadius;
  const lensMm = Array.isArray(shot.lensMm) ? shot.lensMm[0] + (shot.lensMm[1] - shot.lensMm[0]) * u : shot.lensMm ?? 35;
  const fovDeg = lensMmToFovDeg(lensMm);
  const halfFovRad = fovDeg * Math.PI / 360;
  const framingFactor = FRAMING_FACTOR[shot.framing ?? "medium"] ?? 1.65;
  const baseDist = typeof shot.distanceMm === "number" && Number.isFinite(shot.distanceMm) && shot.distanceMm > 0 ? Math.max(10, shot.distanceMm) : radius * framingFactor / Math.max(0.1, Math.sin(halfFovRad));
  const baseAz = shot.azimuthDeg ?? 35;
  const baseEl = shot.elevationDeg ?? ANGLE_ELEVATION_DEG[shot.angle ?? "eye_level"] ?? 12;
  const mountName = typeof shot.attachTo === "string" && shot.attachTo.trim() ? shot.attachTo.trim() : null;
  const mountNode = mountName ? hierarchy.byName.get(mountName) ?? null : null;
  const mountPose = mountNode ? frame.actors.get(mountNode.path) ?? null : null;
  const mountRestCenter = mountNode ? bboxCenter(mountNode.bboxMm) : null;
  const eyeAnchor = mountRestCenter && mountPose ? mountRestCenter : liveTarget;
  let eye;
  if (hasExplicitEye) {
    eye = [nz(shot.eye[0]), nz(shot.eye[1]), nz(shot.eye[2])];
  } else {
    switch (shot.move) {
      case "static":
      case "track": {
        eye = sphericalEye(eyeAnchor, baseDist, baseAz, baseEl);
        break;
      }
      case "establishing": {
        const span = shot.azimuthSpanDeg ?? [baseAz - 15, baseAz + 15];
        const az = span[0] + (span[1] - span[0]) * u;
        eye = sphericalEye(eyeAnchor, baseDist * (1.15 - 0.1 * u), az, baseEl + 8);
        break;
      }
      case "orbit": {
        const span = shot.azimuthSpanDeg ?? [baseAz - 45, baseAz + 45];
        const az = span[0] + (span[1] - span[0]) * u;
        eye = sphericalEye(eyeAnchor, baseDist, az, baseEl);
        break;
      }
      case "dolly_in": {
        const d = baseDist * (1.35 - 0.55 * u);
        eye = sphericalEye(eyeAnchor, d, baseAz, baseEl);
        break;
      }
      case "dolly_out": {
        const d = baseDist * (0.85 + 0.65 * u);
        eye = sphericalEye(eyeAnchor, d, baseAz, baseEl);
        break;
      }
      case "crane_up": {
        const el = baseEl - 8 + 32 * u;
        const az = baseAz + 14 * u;
        eye = sphericalEye(eyeAnchor, baseDist * (0.95 + 0.2 * u), az, el);
        break;
      }
      case "crane_down": {
        const el = baseEl + 28 - 28 * u;
        const az = baseAz - 10 * u;
        eye = sphericalEye(eyeAnchor, baseDist * (1.15 - 0.2 * u), az, el);
        break;
      }
      case "flythrough": {
        const pts = shot.waypoints && shot.waypoints.length >= 2 ? shot.waypoints : null;
        if (pts) {
          const scaled = u * (pts.length - 1);
          const idx = Math.min(pts.length - 2, Math.floor(scaled));
          const frac = scaled - idx;
          if (pts.length >= 3) {
            const p0 = pts[Math.max(0, idx - 1)];
            const p1 = pts[idx];
            const p2 = pts[idx + 1];
            const p3 = pts[Math.min(pts.length - 1, idx + 2)];
            eye = catmullRom3(p0, p1, p2, p3, frac);
          } else {
            eye = lerp3(pts[idx], pts[idx + 1], frac);
          }
        } else {
          eye = sphericalEye(eyeAnchor, baseDist * (1.2 - 0.4 * u), baseAz + 30 * u, baseEl);
        }
        break;
      }
      default:
        eye = sphericalEye(eyeAnchor, baseDist, baseAz, baseEl);
    }
  }
  let finalTarget = liveTarget;
  if (mountNode && mountPose && mountRestCenter) {
    const mountLiveCenter = matTransformPoint(mountPose.worldMatrix, mountRestCenter);
    const localOffset = [
      eye[0] - mountRestCenter[0],
      eye[1] - mountRestCenter[1],
      eye[2] - mountRestCenter[2]
    ];
    const rotatedOffset = rigidRotateDir(mountPose.worldMatrix, localOffset);
    eye = [
      nz(mountLiveCenter[0] + rotatedOffset[0]),
      nz(mountLiveCenter[1] + rotatedOffset[1]),
      nz(mountLiveCenter[2] + rotatedOffset[2])
    ];
    if (!hasExplicitTarget && shot.subject === mountName) {
      finalTarget = [
        nz(mountLiveCenter[0] + aimOff[0]),
        nz(mountLiveCenter[1] + aimOff[1]),
        nz(mountLiveCenter[2] + aimOff[2])
      ];
    }
  }
  const subjectRootPath = startSub.actorPath ? hierarchy.byName.get(startSub.actorPath)?.rootPath ?? startSub.actorPath : null;
  const effectiveClearance = shot.sightlineClearance ?? (hasExplicitEye || hasExplicitWaypoints ? "off" : "smooth");
  let cleared;
  if (effectiveClearance === "off") {
    cleared = { eye, nudged: false };
  } else if (effectiveClearance === "smooth" && !opts?.skipSmoothClearance) {
    const rawCleared = applyAutoClearance(eye, finalTarget, frame, groundZ, subjectRootPath);
    if (!rawCleared.nudged) {
      cleared = rawCleared;
    } else {
      const offsets = [-0.16, -0.08, 0, 0.08, 0.16];
      const weights = [0.12, 0.22, 0.32, 0.22, 0.12];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let wSum = 0;
      for (let i = 0; i < offsets.length; i++) {
        const tk = Math.max(t0, Math.min(t1, tS + offsets[i]));
        const w = weights[i];
        if (Math.abs(tk - tS) < 1e-5) {
          sx += rawCleared.eye[0] * w;
          sy += rawCleared.eye[1] * w;
          sz += rawCleared.eye[2] * w;
        } else {
          const fk = evaluateReelAt(spec, hierarchy, tk, { actionClips: opts?.actionClips });
          const pk = evaluateCameraPoseRaw(spec, hierarchy, fk, tk, shot, {
            skipSmoothClearance: true,
            actionClips: opts?.actionClips
          });
          sx += pk.eyeMm[0] * w;
          sy += pk.eyeMm[1] * w;
          sz += pk.eyeMm[2] * w;
        }
        wSum += w;
      }
      cleared = {
        eye: [nz(sx / wSum), nz(sy / wSum), nz(sz / wSum)],
        nudged: true
      };
    }
  } else {
    cleared = applyAutoClearance(eye, finalTarget, frame, groundZ, subjectRootPath);
  }
  const dof = shot.dof ? computeDofMetrics(shot.dof, lensMm, cleared.eye, finalTarget, hierarchy, frame) : void 0;
  return {
    shotId: shot.id,
    eyeMm: cleared.eye,
    targetMm: finalTarget,
    fovDeg,
    lensMm,
    subjectRadiusMm: radius,
    nudged: cleared.nudged,
    ...dof ? { dof } : {}
  };
}
function evaluateCameraAt(spec, hierarchy, frame, rawTS, opts) {
  const { tS } = quantizeReelTime(spec, rawTS);
  const shot = findActiveShot(spec, tS);
  if (!shot) {
    const sceneSub = resolveSubject("__scene__", hierarchy, frame);
    const lensMm = 35;
    const fovDeg = lensMmToFovDeg(lensMm);
    const dist = sceneSub.radius * 2.2 / Math.sin(fovDeg * Math.PI / 360);
    const eye = sphericalEye(sceneSub.center, dist, 40, 26);
    return {
      shotId: null,
      eyeMm: eye,
      targetMm: sceneSub.center,
      fovDeg,
      lensMm,
      subjectRadiusMm: sceneSub.radius,
      nudged: false
    };
  }
  const cur = evaluateCameraPoseRaw(spec, hierarchy, frame, tS, shot, { actionClips: opts?.actionClips });
  const smoothS = typeof shot.smoothS === "number" && Number.isFinite(shot.smoothS) ? shot.smoothS : 0;
  if (smoothS <= 1e-3) return cur;
  const [t0] = resolveShotWindow(shot, spec);
  const span = Math.min(tS - t0, smoothS * 3);
  if (span <= 1e-4) return cur;
  const sampleCount = Math.min(8, Math.max(3, Math.ceil(span * 12)));
  let ex = 0;
  let ey = 0;
  let ez = 0;
  let tx = 0;
  let ty = 0;
  let tz = 0;
  let wSum = 0;
  for (let i = 0; i < sampleCount; i++) {
    const dt = span * i / (sampleCount - 1);
    const tk = Math.max(t0, tS - dt);
    const w = Math.exp(-dt / smoothS);
    const p = i === 0 ? cur : evaluateCameraPoseRaw(
      spec,
      hierarchy,
      evaluateReelAt(spec, hierarchy, tk, { actionClips: opts?.actionClips }),
      tk,
      shot,
      { skipSmoothClearance: true, actionClips: opts?.actionClips }
    );
    ex += p.eyeMm[0] * w;
    ey += p.eyeMm[1] * w;
    ez += p.eyeMm[2] * w;
    tx += p.targetMm[0] * w;
    ty += p.targetMm[1] * w;
    tz += p.targetMm[2] * w;
    wSum += w;
  }
  const dampedEye = [nz(ex / wSum), nz(ey / wSum), nz(ez / wSum)];
  const dampedTarget = [nz(tx / wSum), nz(ty / wSum), nz(tz / wSum)];
  const dof = shot.dof ? computeDofMetrics(shot.dof, cur.lensMm, dampedEye, dampedTarget, hierarchy, frame) : void 0;
  return {
    ...cur,
    eyeMm: dampedEye,
    targetMm: dampedTarget,
    ...dof ? { dof } : {}
  };
}

// src/core/text-cards.ts
function formatSrtTimecode(seconds) {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(clamped * 1e3);
  const ms = totalMs % 1e3;
  const totalS = Math.floor(totalMs / 1e3);
  const sec = totalS % 60;
  const totalM = Math.floor(totalS / 60);
  const min = totalM % 60;
  const hr = Math.floor(totalM / 60);
  return `${String(hr).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}
function resolveTextCardWindow(card, spec) {
  const dur = Math.max(0.1, spec.durationS || 12);
  if (Array.isArray(card.t) && card.t.length >= 2) {
    const t0 = Number.isFinite(card.t[0]) ? Math.max(0, Math.min(dur, card.t[0])) : 0;
    const t1 = Number.isFinite(card.t[1]) ? Math.max(t0, Math.min(dur, card.t[1])) : dur;
    return [nz(t0), nz(t1)];
  }
  if (Array.isArray(card.beats) && card.beats.length >= 2 && typeof spec.bpm === "number" && Number.isFinite(spec.bpm) && spec.bpm > 0) {
    const b0 = Number.isFinite(card.beats[0]) ? Math.max(0, beatToSeconds(card.beats[0], spec.bpm)) : 0;
    const b1 = Number.isFinite(card.beats[1]) ? Math.max(b0, beatToSeconds(card.beats[1], spec.bpm)) : dur;
    return [nz(Math.min(dur, b0)), nz(Math.min(dur, b1))];
  }
  return [0, nz(dur)];
}
function resolveReelTextCards(spec, opts) {
  const fps = Math.max(1, Math.min(120, Math.round(opts?.fps ?? (spec.stepFps && spec.stepFps > 0 ? spec.stepFps : 24))));
  const rawMap = /* @__PURE__ */ new Map();
  for (const cue of spec.cues ?? []) {
    if (cue.muted || cue.verb !== "text_card") continue;
    const text = typeof cue.text === "string" ? cue.text.trim() : "";
    if (!text) continue;
    const tWin = Array.isArray(cue.t) && cue.t.length >= 2 ? [cue.t[0], cue.t[1]] : void 0;
    const bWin = Array.isArray(cue.beats) && cue.beats.length >= 2 ? [cue.beats[0], cue.beats[1]] : void 0;
    rawMap.set(cue.id, {
      id: cue.id,
      ...tWin ? { t: tWin } : {},
      ...bWin ? { beats: bWin } : {},
      text,
      ...typeof cue.role === "string" && cue.role.trim() ? { role: cue.role.trim() } : {},
      ...typeof cue.speaker === "string" && cue.speaker.trim() ? { speaker: cue.speaker.trim() } : {},
      ...cue.position ? { position: cue.position } : {},
      ...typeof cue.style === "string" && cue.style.trim() ? { style: cue.style.trim() } : {},
      ...typeof cue.note === "string" && cue.note.trim() ? { note: cue.note.trim() } : {}
    });
  }
  for (const card of spec.textCards ?? []) {
    if (!card || card.muted) continue;
    const text = typeof card.text === "string" ? card.text.trim() : "";
    if (!text) continue;
    rawMap.set(card.id, { ...card, text });
  }
  const resolved = [];
  for (const card of rawMap.values()) {
    const [rawStart, rawEnd] = resolveTextCardWindow(card, spec);
    const startS = round3(rawStart);
    const endS = round3(Math.max(rawStart, rawEnd));
    if (endS <= startS + 1e-4) continue;
    const startFrame = Math.max(0, Math.round(startS * fps));
    const endFrame = Math.max(startFrame + 1, Math.round(endS * fps));
    resolved.push({
      id: card.id,
      startS,
      endS,
      durationS: round3(endS - startS),
      startFrame,
      endFrame,
      startTimecode: formatSrtTimecode(startS),
      endTimecode: formatSrtTimecode(endS),
      text: card.text.replace(/\r\n/g, "\n"),
      role: typeof card.role === "string" && card.role.trim() ? card.role.trim() : null,
      speaker: typeof card.speaker === "string" && card.speaker.trim() ? card.speaker.trim() : null,
      position: card.position ?? null,
      style: typeof card.style === "string" && card.style.trim() ? card.style.trim() : null,
      note: typeof card.note === "string" && card.note.trim() ? card.note.trim() : null
    });
  }
  resolved.sort((a, b) => a.startS - b.startS || a.endS - b.endS || a.id.localeCompare(b.id));
  return resolved.map((c, i) => ({ index: i + 1, ...c }));
}
function formatTextCardsSrt(cards) {
  if (cards.length === 0) return "";
  return cards.map(
    (c, i) => `${i + 1}
${c.startTimecode} --> ${c.endTimecode}
${c.text}`
  ).join("\n\n") + "\n";
}
function buildTextCardSidecarJson(scene, spec, opts) {
  const fps = Math.max(1, Math.min(120, Math.round(opts?.fps ?? (spec.stepFps && spec.stepFps > 0 ? spec.stepFps : 24))));
  const cards = resolveReelTextCards(spec, { fps });
  const shots = (spec.shots ?? []).filter((sh) => !sh.muted).map((sh) => {
    const [s0, s1] = resolveShotWindow(sh, spec);
    const startS = round3(s0);
    const endS = round3(Math.max(s0, s1));
    return {
      id: sh.id,
      move: sh.move,
      subject: sh.subject,
      startS,
      endS,
      startFrame: Math.max(0, Math.round(startS * fps)),
      endFrame: Math.max(0, Math.round(endS * fps)),
      lensMm: sh.lensMm ?? null,
      note: typeof sh.note === "string" && sh.note.trim() ? sh.note.trim() : null
    };
  }).sort((a, b) => a.startS - b.startS || a.id.localeCompare(b.id));
  return {
    schema: "wk.textcards.v1",
    scene,
    reel: spec.name,
    mp4: opts?.mp4Filename ?? null,
    srt: cards.length > 0 ? opts?.srtFilename ?? null : null,
    fps,
    width: typeof opts?.width === "number" ? opts.width : null,
    height: typeof opts?.height === "number" ? opts.height : null,
    durationS: round3(Math.max(0.1, spec.durationS || 12)),
    bpm: typeof spec.bpm === "number" && spec.bpm > 0 ? spec.bpm : null,
    safeFrame: spec.safeFrame === "9:16" ? "9:16" : "off",
    exportedAt: opts?.exportedAt ?? (/* @__PURE__ */ new Date()).toISOString(),
    cardCount: cards.length,
    cards,
    shots
  };
}

// src/core/cast.ts
var ANCHOR_NODE_NAME_RE = /(?:^|[_/-])(grip|sole|anchor|socket|palm_anchor)(?:$|[_/-]|[lr0-9])/i;
var EXPLICIT_RIG_ANCHOR_RE = /(?:^|[_/-])(grip|sole)_[lr]$/i;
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
function axisStringToVec3(s) {
  const clean = s.trim().toUpperCase();
  const sign = clean.startsWith("-") ? -1 : 1;
  const ch = clean.replace(/^[+-]/, "");
  if (ch === "X") return [sign, 0, 0];
  if (ch === "Y") return [0, sign, 0];
  return [0, 0, sign];
}
function formatAxisLabel(axis, axisVec) {
  if (typeof axis === "string") {
    const clean = axis.trim().toUpperCase();
    if (!clean) return null;
    return /^[+-]/.test(clean) ? clean : `+${clean}`;
  }
  const [x, y, z] = axisVec;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  const best = ax >= ay && ax >= az ? 0 : ay >= ax && ay >= az ? 1 : 2;
  const dom = best === 0 ? x : best === 1 ? y : z;
  const name2 = best === 0 ? "X" : best === 1 ? "Y" : "Z";
  const sign = dom < 0 ? "-" : "+";
  const tiltDeg = round1(Math.acos(Math.min(1, Math.abs(dom))) * 180 / Math.PI);
  return tiltDeg <= 0.2 ? `${sign}${name2}` : `${tiltDeg}\xB0 from ${sign}${name2}`;
}
function nodeLocalTiltDeg(node) {
  const r = node.rotation;
  if (Array.isArray(r) && r.length >= 4) {
    const qw = Math.min(1, Math.abs(Number(r[3]) || 1));
    const deg = 2 * Math.acos(qw) * 180 / Math.PI;
    return deg >= 0.5 ? round1(deg) : 0;
  }
  return 0;
}
function parseNormalVec3(raw) {
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    const z = Number(raw[2]);
    const len = Math.hypot(x, y, z);
    if (Number.isFinite(len) && len > 1e-6) {
      return [nz(x / len), nz(y / len), nz(z / len)];
    }
  }
  if (typeof raw === "string") {
    const clean = raw.trim().toUpperCase();
    const sign = clean.startsWith("-") ? -1 : 1;
    const ch = clean.replace(/^[+-]/, "");
    if (ch === "X") return [sign, 0, 0];
    if (ch === "Y") return [0, sign, 0];
    if (ch === "Z") return [0, 0, sign];
  }
  return null;
}
function inferAnchorRoleFromName(nodeName) {
  const mGrip = nodeName.match(/(?:^|[_/-])grip_([lr])$/i);
  if (mGrip) return `hand_${mGrip[1].toLowerCase()}.grip`;
  const mSole = nodeName.match(/(?:^|[_/-])sole_([lr])$/i);
  if (mSole) return `foot_${mSole[1].toLowerCase()}.sole`;
  return null;
}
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
function unionBbox2(a, b) {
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
function bboxCenter2(b) {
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
          acc = acc ? unionBbox2(acc, ptBox) : ptBox;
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
    const tiltDeg = nodeLocalTiltDeg(node);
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
      const kind = j.kind ?? j.type ?? null;
      const rangeRaw = j.range ?? j.limits;
      let range = Array.isArray(rangeRaw) && rangeRaw.length >= 2 ? [nz(Number(rangeRaw[0])), nz(Number(rangeRaw[1]))] : null;
      if (range === null && typeof j.lower === "number" && typeof j.upper === "number" && Number.isFinite(j.lower) && Number.isFinite(j.upper)) {
        const scale = kind === "prismatic" ? 1e3 : 180 / Math.PI;
        range = [round1(j.lower * scale), round1(j.upper * scale)];
      }
      const axis = Array.isArray(j.axis) && j.axis.length >= 3 ? gltfLocalAxisToSand3dWorld(world, [Number(j.axis[0]), Number(j.axis[1]), Number(j.axis[2])]) : typeof j.axis === "string" ? j.axis : null;
      const axisVec = Array.isArray(axis) ? axis : typeof axis === "string" ? axisStringToVec3(axis) : [0, 0, 1];
      const axisLabel = formatAxisLabel(axis, axisVec);
      const role2 = typeof j.role === "string" && j.role.trim() ? j.role.trim() : null;
      const follows = typeof j.follows === "string" ? j.follows : typeof j.mimic?.joint === "string" ? j.mimic.joint : null;
      const ratio = typeof j.ratio === "number" && Number.isFinite(j.ratio) ? nz(j.ratio) : typeof j.mimic?.multiplier === "number" && Number.isFinite(j.mimic.multiplier) ? nz(j.mimic.multiplier) : null;
      nodeJointNames.push(jName);
      const cj = {
        name: jName,
        node: nodeName,
        ...role2 ? { role: role2 } : {},
        kind,
        axis,
        axisVec,
        ...axisLabel ? { axisLabel } : {},
        ...tiltDeg >= 0.5 ? { frameTiltDeg: tiltDeg } : {},
        range,
        follows,
        ratio,
        positionMm: originMm
      };
      ownJoints.push(cj);
      joints.push(cj);
    }
    const rawAnchor = node.extras?.s3d_anchor;
    const firstAnchor = Array.isArray(rawAnchor) ? rawAnchor[0] : rawAnchor;
    const extraRole = typeof firstAnchor?.role === "string" && firstAnchor.role.trim() || typeof node.extras?.role === "string" && node.extras.role.trim() || null;
    const anchorName = typeof firstAnchor?.name === "string" && firstAnchor.name.trim() ? firstAnchor.name.trim() : null;
    const anchorNormal = parseNormalVec3(firstAnchor?.normal);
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
    let hasStructuralDescendant = false;
    for (const childIdx of node.children ?? []) {
      const built = buildSubtree(childIdx, world);
      if (built) {
        builtChildren.push(built);
        meshCount += built.meshCount;
        if (built.bboxMm) bboxMm = bboxMm ? unionBbox2(bboxMm, built.bboxMm) : built.bboxMm;
        if (built.isAnchor || built.ownJoints.length > 0 || built.hasStructuralDescendant) {
          hasStructuralDescendant = true;
        }
        for (const jn of built.joints) {
          if (!nodeJointNames.includes(jn)) nodeJointNames.push(jn);
        }
      }
    }
    const isTinyHelperMesh = directMeshBboxMm !== null && Math.max(
      directMeshBboxMm.max[0] - directMeshBboxMm.min[0],
      directMeshBboxMm.max[1] - directMeshBboxMm.min[1],
      directMeshBboxMm.max[2] - directMeshBboxMm.min[2]
    ) <= 18;
    const isAnchor = Boolean(firstAnchor) || bboxMm === null && (extraRole !== null || ANCHOR_NODE_NAME_RE.test(nodeName)) || EXPLICIT_RIG_ANCHOR_RE.test(nodeName) && (bboxMm === null || isTinyHelperMesh);
    const role = extraRole ?? (isAnchor ? inferAnchorRoleFromName(nodeName) : null);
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
      role,
      isAnchor,
      anchorName,
      anchorNormal,
      localTiltDeg: tiltDeg,
      hasStructuralDescendant,
      children: builtChildren
    };
  };
  let builtRoots = [];
  for (const idx of rootIndices) {
    const b = buildSubtree(idx, identity());
    if (b) builtRoots.push(b);
  }
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    const nextRoots = [];
    for (const r of builtRoots) {
      const meshChildren = r.children.filter((c) => c.bboxMm !== null);
      const lname = r.nodeName.toLowerCase();
      const isGeneric = lname === "scene" || lname === "root" || lname === "world" || lname === "stage" || lname === "wunderkammer_scene" || lname.startsWith("node_");
      if (r.children.length >= 2 && meshChildren.length >= 2 && (isGeneric || !r.nodeName)) {
        nextRoots.push(...meshChildren);
        changed = true;
      } else {
        nextRoots.push(r);
      }
    }
    builtRoots = nextRoots;
    if (!changed) break;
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
  const anchors = [];
  const leafCounts = /* @__PURE__ */ new Map();
  const countLeaves = (bn) => {
    if (bn.bboxMm || bn.isAnchor || bn.ownJoints.length > 0 || bn.hasStructuralDescendant) {
      leafCounts.set(bn.nodeName, (leafCounts.get(bn.nodeName) ?? 0) + 1);
    }
    for (const c of bn.children) countLeaves(c);
  };
  for (const r of builtRoots) countLeaves(r);
  const finalize = (bn, parentPath, rootPath, depth) => {
    if (!bn.bboxMm && !bn.isAnchor && bn.ownJoints.length === 0 && !bn.hasStructuralDescendant) return null;
    const path = parentPath ? `${parentPath}/${bn.nodeName}` : bn.nodeName;
    const topRoot = rootPath ?? path;
    const childActors = [];
    for (const c of bn.children) {
      const fin = finalize(c, path, topRoot, depth + 1);
      if (fin) childActors.push(fin);
    }
    const effectiveBbox = bn.bboxMm ?? { min: [...bn.originMm], max: [...bn.originMm] };
    const actor = {
      path,
      rootPath: topRoot,
      nodeName: bn.nodeName,
      parentPath,
      depth,
      meshCount: bn.meshCount,
      children: childActors,
      bboxMm: effectiveBbox,
      directMeshBboxMm: bn.isAnchor ? null : bn.directMeshBboxMm,
      centerMm: bn.isAnchor ? [...bn.originMm] : bboxCenter2(effectiveBbox),
      sizeMm: bn.isAnchor ? [0, 0, 0] : bboxSize(effectiveBbox),
      originMm: bn.originMm,
      joints: bn.joints,
      ...bn.role ? { role: bn.role } : {},
      ...bn.isAnchor ? { isAnchor: true } : {},
      ...bn.anchorNormal ? { anchorNormal: bn.anchorNormal } : {},
      ...bn.localTiltDeg >= 0.5 ? { localTiltDeg: bn.localTiltDeg } : {}
    };
    byName.set(path, actor);
    if (!byName.has(bn.nodeName)) {
      byName.set(bn.nodeName, actor);
    }
    if (bn.anchorName && !byName.has(bn.anchorName)) {
      byName.set(bn.anchorName, actor);
    }
    for (const cj of bn.ownJoints) {
      cj.nodePath = path;
      cj.parentPath = parentPath;
      jointByName.set(cj.name, cj);
      nodeByJointName.set(cj.name, actor);
    }
    if (bn.isAnchor) {
      anchors.push({
        name: bn.anchorName ?? bn.nodeName,
        nodePath: path,
        rootPath: topRoot,
        role: bn.role,
        positionMm: bn.originMm,
        ...bn.anchorNormal ? { normal: bn.anchorNormal } : {}
      });
    }
    return actor;
  };
  const topActors = [];
  let totalBboxMm = null;
  for (const r of builtRoots) {
    const fin = finalize(r, null, null, 0);
    if (fin && fin.meshCount > 0) {
      topActors.push(fin);
      totalBboxMm = totalBboxMm ? unionBbox2(totalBboxMm, fin.bboxMm) : fin.bboxMm;
    }
  }
  const jointByNodePath = /* @__PURE__ */ new Map();
  for (const j of joints) {
    if (j.nodePath && !jointByNodePath.has(j.nodePath)) {
      jointByNodePath.set(j.nodePath, j);
    }
  }
  for (const j of joints) {
    let curPath = j.parentPath ?? null;
    let parentJoint = null;
    while (curPath) {
      const hit = jointByNodePath.get(curPath);
      if (hit) {
        parentJoint = hit;
        break;
      }
      const curNode = byName.get(curPath);
      curPath = curNode?.parentPath ?? null;
    }
    if (parentJoint) {
      j.parent = parentJoint.name;
      const dx = j.positionMm[0] - parentJoint.positionMm[0];
      const dy = j.positionMm[1] - parentJoint.positionMm[1];
      const dz = j.positionMm[2] - parentJoint.positionMm[2];
      j.segmentLenMm = round1(Math.hypot(dx, dy, dz));
    } else {
      j.parent = j.parentPath ? byName.get(j.parentPath)?.nodeName ?? j.parentPath : null;
    }
  }
  return {
    totalBboxMm,
    totalMeshCount,
    topActors,
    byName,
    jointByName,
    nodeByJointName,
    anchors,
    lights,
    joints
  };
}

// src/core/cast-sheet.ts
import { createHash } from "node:crypto";
var MAX_CAST_ACTORS = 40;
function toCastActor(node, hierarchy) {
  const actorFp = node.joints.length > 0 ? computeActorRigFingerprint(hierarchy, node) : null;
  return {
    name: node.path,
    nodeName: node.nodeName,
    meshCount: node.meshCount,
    childCount: node.children.length,
    bboxMm: node.bboxMm,
    centerMm: node.centerMm,
    sizeMm: node.sizeMm,
    originMm: node.originMm,
    joints: node.joints,
    ...actorFp ? { rigFingerprint: actorFp } : {}
  };
}
function stripDuplicateSuffix(name2) {
  return name2.trim().replace(/(?:\.\d{3}|_\d+)$/, "");
}
function normalizePathForFingerprint(path, actorRootPath) {
  if (!path || !path.trim()) return null;
  let p = path.trim();
  if (actorRootPath) {
    if (p === actorRootPath) return null;
    if (p.startsWith(`${actorRootPath}/`)) {
      p = p.slice(actorRootPath.length + 1);
    }
  }
  const segs = p.split("/").map((s) => stripDuplicateSuffix(s));
  return segs.join("/") || null;
}
function computeJointsRigFingerprint(joints) {
  if (!joints || joints.length === 0) return null;
  const quantAxis = (v) => {
    if (!v || v.length !== 3) return null;
    const len = Math.hypot(v[0], v[1], v[2]);
    if (!Number.isFinite(len) || len < 1e-6) return null;
    return [
      Math.round(v[0] / len * 100) / 100,
      Math.round(v[1] / len * 100) / 100,
      Math.round(v[2] / len * 100) / 100
    ];
  };
  const canonical = [...joints].filter((j) => typeof j.name === "string" && j.name.trim().length > 0).map((j) => ({
    name: j.name.trim(),
    parent: j.parentPath ? j.parentPath.trim() : null,
    axis: quantAxis(j.axisVec),
    range: j.range && j.range.length === 2 && Number.isFinite(j.range[0]) && Number.isFinite(j.range[1]) ? [round1(j.range[0]), round1(j.range[1])] : null
  })).sort((a, b) => a.name.localeCompare(b.name));
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}
function computeNormalizedJointsRigFingerprint(joints, actorRootPath) {
  if (!joints || joints.length === 0) return null;
  const quantAxis = (v) => {
    if (!v || v.length !== 3) return null;
    const len = Math.hypot(v[0], v[1], v[2]);
    if (!Number.isFinite(len) || len < 1e-6) return null;
    return [
      Math.round(v[0] / len * 100) / 100,
      Math.round(v[1] / len * 100) / 100,
      Math.round(v[2] / len * 100) / 100
    ];
  };
  const canonical = [...joints].filter((j) => typeof j.name === "string" && j.name.trim().length > 0).map((j) => ({
    name: stripDuplicateSuffix(j.name),
    parent: normalizePathForFingerprint(j.parentPath, actorRootPath),
    axis: quantAxis(j.axisVec),
    range: j.range && j.range.length === 2 && Number.isFinite(j.range[0]) && Number.isFinite(j.range[1]) ? [round1(j.range[0]), round1(j.range[1])] : null
  })).sort((a, b) => a.name.localeCompare(b.name));
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}
function getActorSubtreeJoints(hierarchy, actorNode) {
  const prefix = `${actorNode.path}/`;
  return hierarchy.joints.filter(
    (j) => j.nodePath === actorNode.path || typeof j.nodePath === "string" && j.nodePath.startsWith(prefix)
  );
}
function computeActorRigFingerprint(hierarchy, actorNode) {
  const sub = getActorSubtreeJoints(hierarchy, actorNode);
  if (sub.length === 0) return null;
  return computeNormalizedJointsRigFingerprint(sub, actorNode.path);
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
  const jointTree = hierarchy.joints.map((j) => {
    const parent = j.parent ?? j.parentPath ?? "(root)";
    const segStr = typeof j.segmentLenMm === "number" ? ` len=${j.segmentLenMm}mm` : "";
    const pos = `[${j.positionMm.map((v) => round1(v)).join(", ")}]`;
    const axStr = j.axisLabel ?? (Array.isArray(j.axis) ? `[${j.axis.join(", ")}]` : String(j.axis ?? "+Z"));
    const vecStr = j.axisVec ? ` [${j.axisVec.join(", ")}]` : "";
    const tiltStr = j.frameTiltDeg ? ` frameTilt=${j.frameTiltDeg}\xB0` : "";
    const rangeStr = j.range ? ` range=[${j.range[0]}\xB0, ${j.range[1]}\xB0]` : ` ${j.kind ?? "continuous"}`;
    return `${j.name} (parent: ${parent}${segStr}) @ ${pos}mm \xB7 axis=${axStr}${vecStr}${tiltStr} \xB7${rangeStr}`;
  });
  const rigFingerprint = computeJointsRigFingerprint(hierarchy.joints);
  return {
    scene,
    totalBboxMm: hierarchy.totalBboxMm,
    totalMeshCount: hierarchy.totalMeshCount,
    ...expanded ? { expanded } : {},
    actors: capped.map((a) => toCastActor(a, hierarchy)),
    lights: hierarchy.lights,
    joints: hierarchy.joints,
    ...jointTree.length > 0 ? { jointTree } : {},
    ...rigFingerprint ? { rigFingerprint } : {},
    ...hierarchy.anchors.length > 0 ? { anchors: hierarchy.anchors } : {}
  };
}

// src/core/store.ts
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
var REEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
var RESERVED_REEL_NAMES = /* @__PURE__ */ new Set(["active", "background"]);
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
  if (RESERVED_REEL_NAMES.has(trimmed.toLowerCase())) {
    throw new Error(
      `dsh-reel: reserved reel name ${JSON.stringify(trimmed)} is not allowed (conflicts with store metadata)`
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
  /** Per-scene FIFO mutex preventing read-modify-write races during parallel tool bursts. */
  sceneLocks = /* @__PURE__ */ new Map();
  async withSceneLock(sceneDir, fn) {
    const key = resolve(sceneDir);
    const prev = this.sceneLocks.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolveGate) => {
      release = resolveGate;
    });
    const tail = prev.then(() => gate, () => gate);
    this.sceneLocks.set(key, tail);
    await prev.catch(() => void 0);
    try {
      return await fn();
    } finally {
      release();
      if (this.sceneLocks.get(key) === tail) {
        this.sceneLocks.delete(key);
      }
    }
  }
  reelsDir(sceneDir) {
    return join(sceneDir, "reels");
  }
  reelPath(sceneDir, name2) {
    return join(this.reelsDir(sceneDir), `${assertValidReelName(name2)}.json`);
  }
  activeFile(sceneDir) {
    return join(this.reelsDir(sceneDir), "active.json");
  }
  backgroundFile(sceneDir) {
    return join(this.reelsDir(sceneDir), "background.json");
  }
  async getSceneBackground(sceneDir) {
    try {
      const raw = await readFile(this.backgroundFile(sceneDir), "utf8");
      const parsed = JSON.parse(raw);
      return normalizeBackgroundSpec(parsed) ?? null;
    } catch {
      return null;
    }
  }
  async setSceneBackgroundUnlocked(sceneDir, bg) {
    const file = this.backgroundFile(sceneDir);
    if (bg === null) {
      await rm(file, { force: true }).catch(() => void 0);
      return null;
    }
    const norm = normalizeBackgroundSpec(bg);
    if (!norm) {
      throw new Error(`dsh-reel: invalid background spec ${JSON.stringify(bg)}`);
    }
    await mkdir(this.reelsDir(sceneDir), { recursive: true });
    await atomicWriteFile(file, JSON.stringify(norm, null, 2));
    return norm;
  }
  async setSceneBackground(sceneDir, bg) {
    return this.withSceneLock(sceneDir, () => this.setSceneBackgroundUnlocked(sceneDir, bg));
  }
  async patchBackground(sceneDir, input) {
    return this.withSceneLock(sceneDir, async () => {
      const scope = input.scope === "scene" ? "scene" : "reel";
      const reelName = assertValidReelName(input.reel ?? await this.getActive(sceneDir));
      if (scope === "scene") {
        const sceneBg2 = await this.setSceneBackgroundUnlocked(sceneDir, input.background);
        const current2 = await this.load(sceneDir, reelName);
        if (current2.background) {
          delete current2.background;
          const saved2 = await this.saveUnlocked(sceneDir, current2);
          return { scope, reel: saved2, sceneBackground: sceneBg2 };
        }
        return { scope, reel: current2, sceneBackground: sceneBg2 };
      }
      const current = await this.load(sceneDir, reelName);
      if (input.background === null) {
        delete current.background;
      } else {
        const norm = normalizeBackgroundSpec(input.background);
        if (!norm) {
          throw new Error(`dsh-reel: invalid background spec ${JSON.stringify(input.background)}`);
        }
        current.background = norm;
      }
      const saved = await this.saveUnlocked(sceneDir, current);
      const sceneBg = await this.getSceneBackground(sceneDir);
      return { scope, reel: saved, sceneBackground: sceneBg };
    });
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
  async setActiveUnlocked(sceneDir, name2) {
    const valid = assertValidReelName(name2);
    await mkdir(this.reelsDir(sceneDir), { recursive: true });
    await atomicWriteFile(this.activeFile(sceneDir), JSON.stringify({ active: valid }, null, 2));
    return valid;
  }
  async setActive(sceneDir, name2) {
    return this.withSceneLock(sceneDir, () => this.setActiveUnlocked(sceneDir, name2));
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
      if (!file.endsWith(".json") || file === "active.json" || file === "background.json") continue;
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
  parseReelJson(reelName, raw) {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`dsh-reel: reel ${JSON.stringify(reelName)} is not a JSON object`);
    }
    const spec = {
      version: 1,
      name: reelName,
      durationS: typeof parsed.durationS === "number" && parsed.durationS > 0 ? parsed.durationS : DEFAULT_DURATION_S,
      loop: typeof parsed.loop === "boolean" ? parsed.loop : true,
      ...typeof parsed.stepFps === "number" && parsed.stepFps > 0 ? { stepFps: parsed.stepFps } : {},
      ...typeof parsed.bpm === "number" && parsed.bpm > 0 ? { bpm: parsed.bpm } : {},
      ...typeof parsed.beatsPerBar === "number" && parsed.beatsPerBar > 0 ? { beatsPerBar: parsed.beatsPerBar } : {},
      ...typeof parsed.jitterMm === "number" && parsed.jitterMm > 0 ? { jitterMm: parsed.jitterMm } : {},
      ...typeof parsed.jitterDeg === "number" && parsed.jitterDeg > 0 ? { jitterDeg: parsed.jitterDeg } : {},
      ...normalizeBackgroundSpec(parsed.background) ? { background: normalizeBackgroundSpec(parsed.background) } : {},
      ...normalizeSafeFrameMode(parsed.safeFrame) === "9:16" ? { safeFrame: "9:16" } : {},
      ...Array.isArray(parsed.textCards) && parsed.textCards.length > 0 ? { textCards: parsed.textCards } : {},
      cues: Array.isArray(parsed.cues) ? parsed.cues : [],
      shots: Array.isArray(parsed.shots) ? parsed.shots : [],
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : (/* @__PURE__ */ new Date()).toISOString()
    };
    if (typeof parsed.rev === "number" && Number.isInteger(parsed.rev) && parsed.rev >= 0) {
      spec.rev = parsed.rev;
    }
    return spec;
  }
  async readExisting(sceneDir, name2) {
    const reelName = assertValidReelName(name2);
    let raw;
    try {
      raw = await readFile(this.reelPath(sceneDir, reelName), "utf8");
    } catch (err) {
      const code = err?.code;
      if (code === "ENOENT") {
        throw new Error(`dsh-reel: reel ${JSON.stringify(reelName)} does not exist`);
      }
      throw new Error(`dsh-reel: failed to read reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      return this.parseReelJson(reelName, raw);
    } catch (err) {
      throw new Error(`dsh-reel: malformed JSON in reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  async load(sceneDir, name2) {
    const reelName = assertValidReelName(name2 ?? await this.getActive(sceneDir));
    let raw;
    try {
      raw = await readFile(this.reelPath(sceneDir, reelName), "utf8");
    } catch (err) {
      const code = err?.code;
      if (code === "ENOENT") {
        return createEmptyReel(reelName);
      }
      throw new Error(`dsh-reel: failed to read reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      return this.parseReelJson(reelName, raw);
    } catch (err) {
      throw new Error(`dsh-reel: malformed JSON in reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  async saveUnlocked(sceneDir, spec, opts) {
    const validName = assertValidReelName(spec.name);
    const dir = this.reelsDir(sceneDir);
    await mkdir(dir, { recursive: true });
    let prevRev = 0;
    try {
      const existingRaw = await readFile(this.reelPath(sceneDir, validName), "utf8");
      const existing = this.parseReelJson(validName, existingRaw);
      prevRev = typeof existing.rev === "number" ? existing.rev : 0;
    } catch (err) {
      const code = err?.code;
      if (code !== "ENOENT") {
        if (opts?.expectedRev !== void 0) throw err;
      }
    }
    if (opts?.expectedRev !== void 0 && opts.expectedRev !== prevRev) {
      throw new Error(
        `dsh-reel: revision conflict saving reel ${JSON.stringify(validName)} (expected rev ${opts.expectedRev}, current rev ${prevRev})`
      );
    }
    const normalized = {
      version: 1,
      name: validName,
      rev: prevRev + 1,
      durationS: Number.isFinite(spec.durationS) && spec.durationS > 0 ? spec.durationS : DEFAULT_DURATION_S,
      loop: typeof spec.loop === "boolean" ? spec.loop : true,
      ...typeof spec.stepFps === "number" && Number.isFinite(spec.stepFps) && spec.stepFps > 0 ? { stepFps: Math.max(1, Math.min(60, spec.stepFps)) } : {},
      ...typeof spec.bpm === "number" && Number.isFinite(spec.bpm) && spec.bpm > 0 ? { bpm: Math.max(20, Math.min(300, spec.bpm)) } : {},
      ...typeof spec.beatsPerBar === "number" && Number.isFinite(spec.beatsPerBar) && spec.beatsPerBar > 0 ? { beatsPerBar: Math.max(1, Math.min(16, Math.trunc(spec.beatsPerBar))) } : {},
      ...typeof spec.jitterMm === "number" && Number.isFinite(spec.jitterMm) && spec.jitterMm > 0 ? { jitterMm: Math.min(50, spec.jitterMm) } : {},
      ...typeof spec.jitterDeg === "number" && Number.isFinite(spec.jitterDeg) && spec.jitterDeg > 0 ? { jitterDeg: Math.min(15, spec.jitterDeg) } : {},
      ...normalizeBackgroundSpec(spec.background) ? { background: normalizeBackgroundSpec(spec.background) } : {},
      ...normalizeSafeFrameMode(spec.safeFrame) === "9:16" ? { safeFrame: "9:16" } : {},
      ...Array.isArray(spec.textCards) && spec.textCards.length > 0 ? { textCards: spec.textCards } : {},
      cues: Array.isArray(spec.cues) ? spec.cues : [],
      shots: Array.isArray(spec.shots) ? spec.shots : [],
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await atomicWriteFile(this.reelPath(sceneDir, validName), JSON.stringify(normalized, null, 2));
    return normalized;
  }
  async save(sceneDir, spec, opts) {
    return this.withSceneLock(sceneDir, () => this.saveUnlocked(sceneDir, spec, opts));
  }
  async saveAndActivate(sceneDir, spec, opts) {
    return this.withSceneLock(sceneDir, async () => {
      const saved = await this.saveUnlocked(sceneDir, spec, opts);
      await this.setActiveUnlocked(sceneDir, saved.name);
      return saved;
    });
  }
  async patchDirect(sceneDir, input) {
    return this.withSceneLock(sceneDir, async () => {
      const reelName = assertValidReelName(input.reel ?? await this.getActive(sceneDir));
      let current = await this.load(sceneDir, reelName);
      if (input.cloneFrom && input.cloneFrom.trim()) {
        const srcName = assertValidReelName(input.cloneFrom);
        const src = await this.readExisting(sceneDir, srcName);
        current = {
          ...current,
          durationS: src.durationS,
          stepFps: src.stepFps,
          bpm: src.bpm,
          beatsPerBar: src.beatsPerBar,
          jitterMm: src.jitterMm,
          jitterDeg: src.jitterDeg,
          ...src.safeFrame ? { safeFrame: src.safeFrame } : {},
          ...src.textCards && src.textCards.length > 0 ? { textCards: src.textCards.map((tc) => structuredClone(tc)) } : {},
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
      if (input.background === null) {
        delete current.background;
      } else if (input.background !== void 0) {
        const normBg = normalizeBackgroundSpec(input.background);
        if (normBg) current.background = normBg;
      }
      if (input.safeFrame === null) {
        delete current.safeFrame;
      } else if (input.safeFrame !== void 0) {
        const sf = normalizeSafeFrameMode(input.safeFrame);
        if (sf === "9:16") current.safeFrame = "9:16";
        else if (sf === "off") delete current.safeFrame;
      }
      const mode = input.mode ?? "merge";
      if (mode === "replace") {
        if (Array.isArray(input.cues)) {
          current.cues = [...input.cues];
        } else if (!Array.isArray(input.textCards)) {
          current.cues = [];
        }
        if (Array.isArray(input.textCards)) {
          current.textCards = [...input.textCards];
        }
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
        if (Array.isArray(input.textCards) || Array.isArray(input.removeTextCardIds) || removeSet.size > 0) {
          const rmTc = /* @__PURE__ */ new Set([...input.removeTextCardIds ?? [], ...removeSet]);
          const nextTc = (current.textCards ?? []).filter((tc) => !rmTc.has(tc.id));
          const tcById = new Map(nextTc.map((tc, idx) => [tc.id, idx]));
          for (const tc of input.textCards ?? []) {
            const idx = tcById.get(tc.id);
            if (idx !== void 0) nextTc[idx] = tc;
            else {
              tcById.set(tc.id, nextTc.length);
              nextTc.push(tc);
            }
          }
          if (nextTc.length > 0) current.textCards = nextTc;
          else delete current.textCards;
        }
      }
      const saved = await this.saveUnlocked(sceneDir, current);
      await this.setActiveUnlocked(sceneDir, saved.name);
      return saved;
    });
  }
  async clone(sceneDir, input) {
    return this.withSceneLock(sceneDir, async () => {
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
        ...src.background ? { background: structuredClone(src.background) } : {},
        ...src.safeFrame ? { safeFrame: src.safeFrame } : {},
        ...includeCues && src.textCards && src.textCards.length > 0 ? { textCards: src.textCards.map((tc) => structuredClone(tc)) } : !includeCues && dstExisting.textCards && dstExisting.textCards.length > 0 ? { textCards: dstExisting.textCards } : {},
        cues: includeCues ? src.cues.map((c) => structuredClone(c)) : dstExisting.cues,
        shots: includeShots ? src.shots.map((s) => structuredClone(s)) : dstExisting.shots,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const saved = await this.saveUnlocked(sceneDir, next);
      await this.setActiveUnlocked(sceneDir, saved.name);
      return saved;
    });
  }
  async patchCamera(sceneDir, input) {
    return this.withSceneLock(sceneDir, async () => {
      const reelName = assertValidReelName(input.reel ?? await this.getActive(sceneDir));
      const current = await this.load(sceneDir, reelName);
      if (typeof input.durationS === "number" && Number.isFinite(input.durationS) && input.durationS > 0) {
        current.durationS = input.durationS;
      }
      if (input.background !== void 0) {
        if (input.backgroundScope === "scene") {
          await this.setSceneBackgroundUnlocked(sceneDir, input.background);
          delete current.background;
        } else if (input.background === null) {
          delete current.background;
        } else {
          const normBg = normalizeBackgroundSpec(input.background);
          if (normBg) current.background = normBg;
        }
      }
      if (input.safeFrame === null) {
        delete current.safeFrame;
      } else if (input.safeFrame !== void 0) {
        const sf = normalizeSafeFrameMode(input.safeFrame);
        if (sf === "9:16") current.safeFrame = "9:16";
        else if (sf === "off") delete current.safeFrame;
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
      current.shots.sort((a, b) => resolveShotWindow(a, current)[0] - resolveShotWindow(b, current)[0]);
      const saved = await this.saveUnlocked(sceneDir, current);
      await this.setActiveUnlocked(sceneDir, saved.name);
      return saved;
    });
  }
  async delete(sceneDir, name2) {
    return this.withSceneLock(sceneDir, async () => {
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
        await this.setActiveUnlocked(sceneDir, nextActive);
      }
      return { deleted, activeReel: nextActive };
    });
  }
};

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
function lintReel(scene, spec, hierarchy, sampleHz = 10, opts) {
  const tStart = performance.now();
  const hz = Math.max(2, Math.min(20, Math.round(sampleHz)));
  const durationS = Math.max(0.1, spec.durationS);
  const samples = Math.min(600, Math.max(2, Math.ceil(durationS * hz) + 1));
  const findings = [];
  const actorNames = [...hierarchy.byName.keys()];
  const jointNames = hierarchy.joints.map((j) => j.name);
  const lightNames = hierarchy.lights.map((l) => l.name);
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0;
  const hasBpm = typeof spec.bpm === "number" && Number.isFinite(spec.bpm) && spec.bpm > 0;
  for (const cue of spec.cues) {
    if (cue.muted) continue;
    const [winStart] = resolveCueWindow(cue, spec);
    const startT = round1(winStart);
    const cueTarget = cue.target ?? "";
    if (cue.verb === "light_cue") {
      if (!lightNames.includes(cueTarget)) {
        const hint = closestName(cueTarget, lightNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `light_cue "${cue.id}" targets unknown light "${cueTarget}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast() to list lights` : "call reel_cast() \u2014 scene has no punctual lights"
        });
      }
    } else if (cue.verb === "action") {
      const actorName = cueTarget || cue.actor || "";
      const actorNode = actorName ? hierarchy.byName.get(actorName) ?? null : null;
      if (!actorNode) {
        const hint = closestName(actorName, actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `action cue "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : "call reel_cast() to list valid actors"
        });
      }
      const clipSlug = typeof cue.clip === "string" ? cue.clip.trim() : "";
      if (!clipSlug) {
        findings.push({
          severity: "error",
          kind: "action_seal",
          id: cue.id,
          tS: startT,
          message: `action cue "${cue.id}" is missing required "clip" slug`,
          fix: 'set clip: "<kitbox_action_slug>" (call kitbox_query(kind="actions") to see sealed clips)'
        });
      } else {
        const pinKey = clipSlug && typeof cue.clipSha256 === "string" && cue.clipSha256.trim() ? `${clipSlug}@${cue.clipSha256.trim()}` : "";
        const clip = opts?.actionClips?.[`__cue__:${cue.id}`] ?? (pinKey ? opts?.actionClips?.[pinKey] : void 0) ?? opts?.actionClips?.[clipSlug];
        if (!clip) {
          findings.push({
            severity: "error",
            kind: "action_seal",
            id: cue.id,
            tS: startT,
            message: `action cue "${cue.id}" references sealed clip "${clipSlug}" which is not in Kitbox vault.db`,
            fix: `import "${clipSlug}" via kitbox_import_action() or check kitbox_query(kind="actions")`
          });
        } else {
          if (cue.clipSha256 && clip.clipSha256 !== cue.clipSha256.trim().toLowerCase()) {
            findings.push({
              severity: "error",
              kind: "action_seal",
              id: cue.id,
              tS: startT,
              message: `action cue "${cue.id}" pinned clipSha256 ${cue.clipSha256.slice(0, 12)}\u2026 does not match vault clip "${clipSlug}" (${clip.clipSha256.slice(0, 12)}\u2026)`,
              fix: `update clipSha256 to "${clip.clipSha256}" or import the expected immutable clip version`
            });
          }
          let allChannelsBound = true;
          const boundJoints = [];
          const channelKeys = clip.channels ? Object.keys(clip.channels) : [];
          if (actorNode && channelKeys.length > 0) {
            for (const chName of channelKeys) {
              const mapped = cue.jointMap?.[chName] ?? chName;
              const bound = resolveStrictScopedJoint(hierarchy, actorNode, mapped);
              if (!bound.ok) {
                allChannelsBound = false;
                const hint = closestName(mapped, actorNode.joints.length > 0 ? actorNode.joints : jointNames);
                findings.push({
                  severity: "error",
                  kind: "action_rig",
                  id: cue.id,
                  tS: startT,
                  message: bound.reason === "ambiguous" ? `action cue "${cue.id}" channel "${chName}" (mapped "${mapped}") is ambiguous on "${actorName}" (matches: ${(bound.matches ?? []).join(", ")})` : `action cue "${cue.id}" channel "${chName}" (mapped "${mapped}") does not bind to any joint on "${actorName}"`,
                  fix: bound.reason === "ambiguous" ? `disambiguate "${chName}" in cue.jointMap using a full joint name on "${actorName}"` : hint ? `map "${chName}" -> "${hint}" in cue.jointMap or call reel_cast()` : `ensure "${actorName}" has matching joints or set cue.jointMap`
                });
              } else {
                boundJoints.push(bound.jointMeta);
              }
            }
          }
          if (clip.rigFingerprint && actorNode) {
            const subJoints = getActorSubtreeJoints(hierarchy, actorNode);
            const actorExactFp = computeJointsRigFingerprint(subJoints);
            const actorNormFp = computeActorRigFingerprint(hierarchy, actorNode);
            const subsetExactFp = boundJoints.length > 0 ? computeJointsRigFingerprint(boundJoints) : null;
            const subsetNormFp = boundJoints.length > 0 ? computeNormalizedJointsRigFingerprint(boundJoints, actorNode.path) : null;
            const fpMatches = clip.rigFingerprint === actorExactFp || clip.rigFingerprint === actorNormFp || clip.rigFingerprint === subsetExactFp || clip.rigFingerprint === subsetNormFp || opts?.rigFingerprint != null && clip.rigFingerprint === opts.rigFingerprint;
            if (!fpMatches) {
              findings.push({
                severity: "warn",
                kind: "action_rig",
                id: cue.id,
                tS: startT,
                message: `action cue "${cue.id}" clip "${clipSlug}" rigFingerprint (${clip.rigFingerprint.slice(0, 10)}\u2026) differs from actor "${actorName}" rig (${(actorNormFp ?? actorExactFp ?? opts?.rigFingerprint ?? "none").slice(0, 10)}\u2026)`,
                fix: allChannelsBound ? "all clip channels bound cleanly \u2014 re-import clip against the current actor rig to clear fingerprint warning" : "verify jointMap bindings or re-import clip against the current rig fingerprint"
              });
            }
          }
        }
      }
    } else if (cue.verb === "pose") {
      if (!resolvePoseTarget(hierarchy, cueTarget, cue.joint)) {
        const hint = closestName(cue.joint ?? cueTarget, [...jointNames, ...actorNames]);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `pose cue "${cue.id}" targets unknown joint/actor "${cue.joint ?? cueTarget}"`,
          fix: hint ? `replace target/joint with "${hint}" or call reel_cast()` : "call reel_cast() to list valid joints"
        });
      }
    } else if (cue.verb === "pose_frame") {
      const actorName = cue.actor ?? cueTarget;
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
        const checkHandPreset = (field, val) => {
          if (val !== void 0 && !isHandPresetName(val)) {
            findings.push({
              severity: "error",
              kind: "missing_target",
              id: cue.id,
              tS: startT,
              message: `pose_frame "${cue.id}" has unknown ${field} preset ${JSON.stringify(val)}`,
              fix: `use one of: ${HAND_PRESET_NAMES.join(", ")}`
            });
          }
        };
        checkHandPreset("handL", cue.handL);
        checkHandPreset("handR", cue.handR);
        const checkedKeys = /* @__PURE__ */ new Set();
        const allJointMaps = [];
        if (cue.joints) allJointMaps.push(cue.joints);
        if (Array.isArray(cue.frames)) {
          for (const fr of cue.frames) {
            checkHandPreset("handL", fr.handL);
            checkHandPreset("handR", fr.handR);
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
    } else if (cue.verb === "hand_lock") {
      const fromName = typeof cue.from === "string" && cue.from.trim() ? cue.from.trim() : cueTarget;
      if (!fromName || !hierarchy.byName.has(fromName) && !hierarchy.nodeByJointName.has(fromName)) {
        const hint = closestName(fromName, [...hierarchy.anchors.map((a) => a.name), ...actorNames]);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" references unknown source hand/grip "${fromName}"`,
          fix: hint ? `replace from with "${hint}" or call reel_cast()` : "call reel_cast() to inspect grip/hand nodes"
        });
      } else if (!discoverArmChain(hierarchy, fromName)) {
        findings.push({
          severity: "warn",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" could not discover a shoulder\u2192elbow arm chain above "${fromName}"`,
          fix: 'point from at a grip/hand/wrist node under a shoulder+elbow joint hierarchy (or tag joints with role="arm_l.shoulder" / "arm_l.elbow")'
        });
      }
      if (cue.to === void 0) {
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" is missing target "to" (partner grip, body/prop node, or [x,y,z] mm)`,
          fix: 'set to to a partner grip node (e.g. "lyra_grip_r"), body/prop node, or [x, y, z] mm point'
        });
      } else if (typeof cue.to === "string" && !hierarchy.byName.has(cue.to) && !hierarchy.nodeByJointName.has(cue.to)) {
        const hint = closestName(cue.to, [...hierarchy.anchors.map((a) => a.name), ...actorNames]);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" targets unknown node/anchor "${cue.to}"`,
          fix: hint ? `replace to with "${hint}" or call reel_cast()` : "call reel_cast() to list valid nodes/anchors"
        });
      }
      if (cue.handPose !== void 0 && !isHandPresetName(cue.handPose)) {
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" has unknown handPose ${JSON.stringify(cue.handPose)}`,
          fix: `use one of: ${HAND_PRESET_NAMES.join(", ")}`
        });
      }
      if (cue.partnerHandPose !== void 0 && !isHandPresetName(cue.partnerHandPose)) {
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `hand_lock "${cue.id}" has unknown partnerHandPose ${JSON.stringify(cue.partnerHandPose)}`,
          fix: `use one of: ${HAND_PRESET_NAMES.join(", ")}`
        });
      }
    } else if (cue.verb === "foot_lock") {
      const actorName = cueTarget || cue.actor || "";
      const actorNode = hierarchy.byName.get(actorName);
      if (!actorNode) {
        const hint = closestName(actorName, actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `foot_lock "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : "call reel_cast() to list valid actors"
        });
      } else {
        const stance = cue.stance === "left" || cue.stance === "right" ? cue.stance : "both";
        const needL = stance === "both" || stance === "left";
        const needR = stance === "both" || stance === "right";
        if (needL && !discoverLegChain(hierarchy, actorNode, "l")) {
          findings.push({
            severity: "warn",
            kind: "foot_contact",
            id: cue.id,
            tS: startT,
            message: `foot_lock "${cue.id}" could not discover left hip\u2192knee leg chain on "${actorName}"`,
            fix: 'ensure hip_l/knee_l joints (or role="leg_l.hip"/"leg_l.knee") + sole_l/foot_l exist'
          });
        }
        if (needR && !discoverLegChain(hierarchy, actorNode, "r")) {
          findings.push({
            severity: "warn",
            kind: "foot_contact",
            id: cue.id,
            tS: startT,
            message: `foot_lock "${cue.id}" could not discover right hip\u2192knee leg chain on "${actorName}"`,
            fix: 'ensure hip_r/knee_r joints (or role="leg_r.hip"/"leg_r.knee") + sole_r/foot_r exist'
          });
        }
      }
    } else if (cue.verb === "turn") {
      const actorName = cueTarget || cue.actor || "";
      if (!hierarchy.byName.has(actorName)) {
        const hint = closestName(actorName, actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `turn "${cue.id}" targets unknown actor "${actorName}"`,
          fix: hint ? `replace target with "${hint}" or call reel_cast()` : "call reel_cast() to list valid actors"
        });
      }
    } else if (cue.verb === "couple" || cue.verb === "couple_orbit") {
      const leader = cue.actors?.[0] ?? cueTarget;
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
            const hint = closestName(endName, [...hierarchy.anchors.map((a) => a.name), ...jointNames, ...actorNames]);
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
      const parentActor = cueTarget && cueTarget !== "__scene__" ? hierarchy.byName.get(cueTarget) ?? null : null;
      if (cueTarget && cueTarget !== "__scene__" && !parentActor) {
        const hint = closestName(cueTarget, actorNames);
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `swap "${cue.id}" targets unknown actor "${cueTarget}"`,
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
    } else if (cue.verb === "hide") {
      const hideTargets = [];
      if (cueTarget) hideTargets.push(cueTarget);
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === "string" && tn.trim() && !hideTargets.includes(tn.trim())) {
            hideTargets.push(tn.trim());
          }
        }
      }
      if (hideTargets.length === 0) {
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `hide "${cue.id}" has no target or targets[]`,
          fix: 'set target: "<actor>" or targets: ["<actor1>", "<actor2>"]'
        });
      } else {
        for (const ht of hideTargets) {
          if (!hierarchy.byName.has(ht) && !hierarchy.nodeByJointName.has(ht)) {
            const hint = closestName(ht, actorNames);
            findings.push({
              severity: "error",
              kind: "missing_target",
              id: cue.id,
              tS: startT,
              message: `hide "${cue.id}" targets unknown actor/part "${ht}"`,
              fix: hint ? `replace "${ht}" with "${hint}" or call reel_cast()` : "call reel_cast() to list valid actor/part names"
            });
          }
        }
      }
    } else if (cue.verb === "material" || cue.verb === "wireframe") {
      const matTargets = [];
      if (cueTarget) matTargets.push(cueTarget);
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === "string" && tn.trim() && !matTargets.includes(tn.trim())) {
            matTargets.push(tn.trim());
          }
        }
      }
      if (matTargets.length === 0) {
        findings.push({
          severity: "error",
          kind: "missing_target",
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" has no target or targets[]`,
          fix: 'set target: "<actor>" or targets: ["<actor1>", "<actor2>"]'
        });
      } else {
        for (const mt of matTargets) {
          if (!hierarchy.byName.has(mt) && !hierarchy.nodeByJointName.has(mt)) {
            const hint = closestName(mt, actorNames);
            findings.push({
              severity: "error",
              kind: "missing_target",
              id: cue.id,
              tS: startT,
              message: `${cue.verb} "${cue.id}" targets unknown actor/part "${mt}"`,
              fix: hint ? `replace "${mt}" with "${hint}" or call reel_cast()` : "call reel_cast() to list valid actor/part names"
            });
          }
        }
      }
      if (cue.style !== void 0 && normalizeMaterialStyle(cue.style) === null) {
        findings.push({
          severity: "error",
          kind: "unknown_field",
          id: cue.id,
          tS: startT,
          message: `${cue.verb} "${cue.id}" has invalid style ${JSON.stringify(cue.style)}`,
          fix: 'use style: "wireframe" | "bbox" | "wireframe_bbox" | "solid"'
        });
      }
      if (Array.isArray(cue.matKeys)) {
        for (const mk of cue.matKeys) {
          if (!Array.isArray(mk) || mk.length < 2 || normalizeMaterialStyle(mk[1]) === null) {
            findings.push({
              severity: "error",
              kind: "unknown_field",
              id: cue.id,
              tS: startT,
              message: `${cue.verb} "${cue.id}" has invalid matKeys entry ${JSON.stringify(mk)}`,
              fix: 'each matKeys entry must be [tS, "solid"|"wireframe"|"bbox"|"wireframe_bbox"]'
            });
            break;
          }
        }
      }
    } else if (cue.verb === "text_card") {
      if (typeof cue.text !== "string" || cue.text.trim().length === 0) {
        findings.push({
          severity: "warn",
          kind: "unknown_field",
          id: cue.id,
          tS: startT,
          message: `text_card "${cue.id}" has empty text`,
          fix: 'set non-empty text: "..." on the text_card cue'
        });
      }
    } else if (!hierarchy.byName.has(cueTarget) && !hierarchy.nodeByJointName.has(cueTarget)) {
      const hint = closestName(cueTarget, actorNames);
      findings.push({
        severity: "error",
        kind: "missing_target",
        id: cue.id,
        tS: startT,
        message: `cue "${cue.id}" targets unknown actor "${cueTarget}"`,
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
    } else if (cue.t === void 0 && cue.beats !== void 0) {
      if (!hasBpm) {
        findings.push({
          severity: "warn",
          kind: "timing",
          id: cue.id,
          tS: 0,
          message: `cue "${cue.id}" uses beats without reel.bpm set`,
          fix: "set bpm (e.g. bpm: 120) on reel_direct or pass explicit t: [startS, endS]"
        });
      } else if (typeof cue.beats === "number") {
        const s = beatToSeconds(cue.beats, spec.bpm);
        if (s < 0 || s > durationS + 1e-3) {
          findings.push({
            severity: "warn",
            kind: "timing",
            id: cue.id,
            tS: round1(s),
            message: `cue "${cue.id}" beat ${cue.beats} (${round1(s)}s) is outside [0, ${durationS}]`,
            fix: `keep beats within [0, ${round1(durationS * spec.bpm / 60)}] or increase durationS`
          });
        }
      } else if (Array.isArray(cue.beats) && cue.beats.length >= 2) {
        const s0 = beatToSeconds(cue.beats[0], spec.bpm);
        const s1 = beatToSeconds(cue.beats[1], spec.bpm);
        if (s1 <= s0 || s0 < 0 || s1 > durationS + 1e-3) {
          findings.push({
            severity: "warn",
            kind: "timing",
            id: cue.id,
            tS: round1(s0),
            message: `cue "${cue.id}" beats [${cue.beats[0]}, ${cue.beats[1]}] (${round1(s0)}\u2013${round1(s1)}s) is outside [0, ${durationS}]`,
            fix: `keep beats within [0, ${round1(durationS * spec.bpm / 60)}] with end > start`
          });
        }
      }
    }
  }
  for (const tc of spec.textCards ?? []) {
    if (!tc || tc.muted) continue;
    if (typeof tc.text !== "string" || tc.text.trim().length === 0) {
      findings.push({
        severity: "warn",
        kind: "unknown_field",
        id: tc.id,
        tS: Array.isArray(tc.t) ? tc.t[0] : 0,
        message: `textCard "${tc.id}" has empty text`,
        fix: 'set non-empty text: "..." on the textCard entry'
      });
    }
    if (Array.isArray(tc.t) && (tc.t[1] <= tc.t[0] || tc.t[0] < 0 || tc.t[1] > durationS + 1e-3)) {
      findings.push({
        severity: "warn",
        kind: "timing",
        id: tc.id,
        tS: tc.t[0],
        message: `textCard "${tc.id}" window [${tc.t[0]}, ${tc.t[1]}] is outside [0, ${durationS}]`,
        fix: `set t within [0, ${durationS}] with end > start`
      });
    } else if (tc.t === void 0 && Array.isArray(tc.beats) && !hasBpm) {
      findings.push({
        severity: "warn",
        kind: "timing",
        id: tc.id,
        tS: 0,
        message: `textCard "${tc.id}" uses beats without reel.bpm set`,
        fix: "set bpm on reel_direct or pass explicit t: [startS, endS]"
      });
    }
  }
  for (const shot of spec.shots) {
    if (shot.muted) continue;
    const [shotStart] = resolveShotWindow(shot, spec);
    if (typeof shot.subject === "string" && shot.subject !== "__scene__" && !hierarchy.byName.has(shot.subject)) {
      const hint = closestName(shot.subject, actorNames);
      findings.push({
        severity: "error",
        kind: "missing_target",
        id: shot.id,
        tS: round1(shotStart),
        message: `shot "${shot.id}" targets unknown subject "${shot.subject}"`,
        fix: hint ? `replace subject with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()'
      });
    }
    if (typeof shot.endSubject === "string" && shot.endSubject !== "__scene__" && !hierarchy.byName.has(shot.endSubject)) {
      const hint = closestName(shot.endSubject, actorNames);
      findings.push({
        severity: "error",
        kind: "missing_target",
        id: shot.id,
        tS: round1(shotStart),
        message: `shot "${shot.id}" targets unknown endSubject "${shot.endSubject}"`,
        fix: hint ? `replace endSubject with "${hint}" or "__scene__"` : 'use "__scene__" or call reel_cast()'
      });
    }
    if (Array.isArray(shot.t) && shot.t.length >= 2) {
      if (shot.t[1] <= shot.t[0] || shot.t[0] < 0 || shot.t[1] > durationS + 1e-3) {
        findings.push({
          severity: "warn",
          kind: "timing",
          id: shot.id,
          tS: shot.t[0],
          message: `shot "${shot.id}" window [${shot.t[0]}, ${shot.t[1]}] is outside [0, ${durationS}]`,
          fix: `set t within [0, ${durationS}] with end > start`
        });
      }
    } else if (Array.isArray(shot.beats) && shot.beats.length >= 2) {
      if (!hasBpm) {
        findings.push({
          severity: "warn",
          kind: "timing",
          id: shot.id,
          tS: 0,
          message: `shot "${shot.id}" uses beats without reel.bpm set`,
          fix: "set bpm (e.g. bpm: 120) on reel_direct or pass explicit t: [startS, endS]"
        });
      } else {
        const s0 = beatToSeconds(shot.beats[0], spec.bpm);
        const s1 = beatToSeconds(shot.beats[1], spec.bpm);
        if (s1 <= s0 || s0 < 0 || s1 > durationS + 1e-3) {
          findings.push({
            severity: "warn",
            kind: "timing",
            id: shot.id,
            tS: round1(s0),
            message: `shot "${shot.id}" beats [${shot.beats[0]}, ${shot.beats[1]}] (${round1(s0)}\u2013${round1(s1)}s) is outside [0, ${durationS}]`,
            fix: `keep beats within [0, ${round1(durationS * spec.bpm / 60)}] with end > start`
          });
        }
      }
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
  const isMergedStaticBucket = (name2) => {
    const leaf = name2.includes("/") ? name2.slice(name2.lastIndexOf("/") + 1) : name2;
    return leaf.startsWith("__static_merged_");
  };
  const hasHumanoidFeetOrLegs = (n) => {
    if (isFootNodeName(n.nodeName) || n.role?.startsWith("foot_") || n.role?.startsWith("leg_") || n.role?.endsWith(".sole")) {
      return true;
    }
    return n.children.some((c) => hasHumanoidFeetOrLegs(c));
  };
  for (const j of hierarchy.joints) {
    if (!j.frameTiltDeg || j.frameTiltDeg < 5) continue;
    const jNode = j.nodePath ? hierarchy.byName.get(j.nodePath) : hierarchy.nodeByJointName.get(j.name);
    if (!jNode) continue;
    for (const child of jNode.children) {
      if (child.localTiltDeg && child.localTiltDeg >= 5) {
        findings.push({
          severity: "warn",
          kind: "double_rotation",
          id: j.name,
          tS: 0,
          message: `joint "${j.name}" frame is tilted ${j.frameTiltDeg}\xB0 and child "${child.nodeName}" is also pre-rotated ${child.localTiltDeg}\xB0 (risk of double-tilt precession)`,
          fix: `keep "${child.nodeName}" un-rotated in local space and express the inclination once on "${j.name}"'s joint frame (or use axis="normal" on the tilted frame)`
        });
      }
    }
  }
  const nonStandingRoots = /* @__PURE__ */ new Set();
  for (const c of spec.cues) {
    if (c.muted) continue;
    if (c.groundMode === "seat" || c.groundMode === "off" || c.seatAt !== void 0 || c.airborne === true) {
      const k = c.target ?? c.actor ?? "";
      const n = k ? hierarchy.byName.get(k) ?? hierarchy.nodeByJointName.get(k) : null;
      if (n) nonStandingRoots.add(n.rootPath);
    }
  }
  const groundedArticulatedRoots = /* @__PURE__ */ new Set();
  for (const top of hierarchy.topActors) {
    if (!nonStandingRoots.has(top.path) && top.joints.length > 0 && top.bboxMm.min[2] <= groundZ + 15 && hasHumanoidFeetOrLegs(top)) {
      groundedArticulatedRoots.add(top.path);
    }
  }
  const scaleCues = spec.cues.filter((c) => !c.muted && c.verb === "scale" && c.target);
  const ikCues = spec.cues.filter((c) => !c.muted && (c.verb === "hand_lock" || c.verb === "foot_lock"));
  for (const sc of scaleCues) {
    const [st0, st1] = resolveCueWindow(sc, spec);
    for (const ik of ikCues) {
      const ikTarget = ik.target ?? (typeof ik.from === "string" ? ik.from : "");
      if (!ikTarget) continue;
      const sameRoot = ikTarget === sc.target || ikTarget.startsWith(`${sc.target}/`) || hierarchy.byName.get(ikTarget)?.rootPath === hierarchy.byName.get(sc.target)?.rootPath;
      if (!sameRoot) continue;
      const [it0, it1] = resolveCueWindow(ik, spec);
      if (st0 < it1 && it0 < st1) {
        findings.push({
          severity: "warn",
          kind: "scale_ik_conflict",
          id: sc.id,
          tS: round1(Math.max(st0, it0)),
          message: `scale cue "${sc.id}" overlaps active ${ik.verb} "${ik.id}" on "${sc.target}"`,
          fix: "avoid scaling a rig while 2-bone IK is locked, or end the IK cue before scaling"
        });
      }
    }
  }
  const forwardAxisYaw = (axis) => {
    switch (axis) {
      case "+X":
        return 0;
      case "-X":
        return 180;
      case "-Y":
        return -90;
      case "+Y":
      default:
        return 90;
    }
  };
  const normDeltaDeg = (deg) => {
    let d = ((deg + 180) % 360 + 360) % 360 - 180;
    if (d === -180) d = 180;
    return d;
  };
  for (const cue of spec.cues) {
    if (cue.muted || cue.verb !== "move" || cue.autoYaw) continue;
    if (!Array.isArray(cue.waypoints) || cue.waypoints.length < 2) continue;
    const sortedWp = [...cue.waypoints].sort((a, b) => a[0] - b[0]);
    const restOffset = forwardAxisYaw(cue.forwardAxis ?? "+Y");
    for (let i = 0; i < sortedWp.length - 1; i++) {
      const w0 = sortedWp[i];
      const w1 = sortedWp[i + 1];
      const dx = w1[1] - w0[1];
      const dy = w1[2] - w0[2];
      if (Math.hypot(dx, dy) < 50) continue;
      const explicitRz = w0.length >= 5 && typeof w0[4] === "number" && Number.isFinite(w0[4]) ? w0[4] : w1.length >= 5 && typeof w1[4] === "number" && Number.isFinite(w1[4]) ? w1[4] : null;
      if (explicitRz === null) continue;
      const headingDeg = Math.atan2(dy, dx) * 180 / Math.PI;
      const expectedRz = normDeltaDeg(headingDeg - restOffset);
      const diff = Math.abs(normDeltaDeg(explicitRz - expectedRz));
      if (diff > 75) {
        findings.push({
          severity: "warn",
          kind: "wrong_facing",
          id: cue.id,
          tS: round1(w0[0]),
          message: `move cue "${cue.id}" explicit rz=${round1(explicitRz)}\xB0 diverges ${round1(diff)}\xB0 from waypoint velocity (expected ~${round1(expectedRz)}\xB0 for forwardAxis="${cue.forwardAxis ?? "+Y"}")`,
          fix: `set autoYaw: true on "${cue.id}" or update waypoint rz to ~${round1(expectedRz)}\xB0`
        });
        break;
      }
    }
  }
  const optics = [];
  const recordedOpticsShots = /* @__PURE__ */ new Set();
  const reportedThinDof = /* @__PURE__ */ new Set();
  const ikResidualMap = /* @__PURE__ */ new Map();
  for (let s = 0; s < samples; s++) {
    const tS = samples === 1 ? 0 : durationS * s / (samples - 1);
    const frame = evaluateReelAt(spec, hierarchy, tS, { actionClips: opts?.actionClips });
    if (frame.ikResiduals) {
      for (const r of frame.ikResiduals) {
        const prev = ikResidualMap.get(r.cueId);
        if (!prev) {
          ikResidualMap.set(r.cueId, {
            cueId: r.cueId,
            maxErrorMm: round1(r.errorMm),
            clamped: r.clamped,
            targetReachMm: round1(r.targetReachMm),
            maxReachMm: round1(r.maxReachMm)
          });
        } else {
          if (r.errorMm > prev.maxErrorMm) prev.maxErrorMm = round1(r.errorMm);
          if (r.clamped) prev.clamped = true;
          if (r.targetReachMm > prev.targetReachMm) prev.targetReachMm = round1(r.targetReachMm);
        }
      }
    }
    const poses = [...frame.actors.values()];
    const colliders = [];
    for (const p of poses) {
      if (!p.visible) continue;
      const node = hierarchy.byName.get(p.name);
      if (!node || node.isAnchor) continue;
      if (isMergedStaticBucket(node.nodeName) || isMergedStaticBucket(p.name)) continue;
      const hasMaterializedChild = node.children.some((c) => !c.isAnchor && frame.actors.has(c.path));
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
        if (!node.isAnchor && p.worldBboxMm.min[2] < lowestZ) lowestZ = p.worldBboxMm.min[2];
        if (isFootNodeName(node.nodeName) || node.role?.startsWith("foot_") || node.role?.endsWith(".sole")) {
          const zVal = node.isAnchor ? p.worldOriginMm[2] : p.worldBboxMm.min[2];
          lowestFootZ = lowestFootZ === null ? zVal : Math.min(lowestFootZ, zVal);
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
      let gap;
      if (hl.fromPointMm && hl.targetPointMm) {
        gap = Math.hypot(
          hl.fromPointMm[0] - hl.targetPointMm[0],
          hl.fromPointMm[1] - hl.targetPointMm[1],
          hl.fromPointMm[2] - hl.targetPointMm[2]
        );
      } else {
        const pFrom = frame.actors.get(hl.fromPath);
        const pTo = frame.actors.get(hl.toPath);
        if (!pFrom || !pTo) continue;
        gap = aabbDistance(pFrom.worldBboxMm, pTo.worldBboxMm);
      }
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
      const pointInsideBox2 = (pt, b, margin = 0) => pt[0] >= b.min[0] - margin && pt[0] <= b.max[0] + margin && pt[1] >= b.min[1] - margin && pt[1] <= b.max[1] + margin && pt[2] >= b.min[2] - margin && pt[2] <= b.max[2] + margin;
      if (!reportedOcclusion.has(shotId) && shot?.sightlineClearance !== "off") {
        for (const c of colliders) {
          if (subjectRoot && (c.name === subjectRoot || c.rootPath === subjectRoot)) continue;
          const box = c.directWorldBboxMm ?? c.worldBboxMm;
          if (box.max[2] - box.min[2] < 40) continue;
          if (pointInsideBox2(cam.targetMm, box, 10) || pointInsideBox2(cam.eyeMm, box, 10)) continue;
          if (segmentIntersectsBox(cam.eyeMm, cam.targetMm, box)) {
            reportedOcclusion.add(shotId);
            findings.push({
              severity: "warn",
              kind: "camera_occlusion",
              id: shotId,
              tS: round1(tS),
              message: `shot "${shotId}" occluded by "${c.name}" at t=${round1(tS)}s`,
              fix: `adjust "${shotId}" azimuth/elevation around "${c.name}" or set sightlineClearance: "off" if foreground framing is intentional`
            });
            break;
          }
        }
      }
      if (cam.dof && !recordedOpticsShots.has(shotId)) {
        recordedOpticsShots.add(shotId);
        optics.push({ shotId, tS: round1(tS), ...cam.dof });
      }
      if (cam.dof && !reportedThinDof.has(shotId) && cam.dof.dofSpanMm !== null && cam.dof.dofSpanMm < 5) {
        reportedThinDof.add(shotId);
        findings.push({
          severity: "warn",
          kind: "optics",
          id: shotId,
          tS: round1(tS),
          message: `shot "${shotId}" has razor-thin DoF span (${cam.dof.dofSpanMm}mm at f/${cam.dof.fStop}, ${cam.dof.lensMm}mm)`,
          fix: `stop down dof.fStop (e.g. f/4..f/8) or adjust dof.observerScale if macro blur is too extreme`
        });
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
  const shotTelemetry = [];
  for (const shot of spec.shots) {
    if (shot.muted) continue;
    const [s0, s1] = resolveShotWindow(shot, spec);
    const midT = Math.max(0, Math.min(durationS, (s0 + s1) / 2));
    const midFrame = evaluateReelAt(spec, hierarchy, midT, { actionClips: opts?.actionClips });
    const cam = evaluateCameraAt(spec, hierarchy, midFrame, midT);
    const distMm = round1(
      Math.hypot(
        cam.eyeMm[0] - cam.targetMm[0],
        cam.eyeMm[1] - cam.targetMm[1],
        cam.eyeMm[2] - cam.targetMm[2]
      )
    );
    const visibleHeight = 2 * Math.max(1, distMm) * Math.tan(cam.fovDeg * Math.PI / 360);
    const fillPct = Math.round(2 * cam.subjectRadiusMm / Math.max(1, visibleHeight) * 100);
    let cropWidth9x16Mm;
    let cropHeight9x16Mm;
    let inSafe9x16;
    let clippedNodes9x16;
    const want9x16 = spec.safeFrame === "9:16" || Array.isArray(shot.keepInFrame) && shot.keepInFrame.length > 0;
    if (want9x16) {
      cropHeight9x16Mm = round1(visibleHeight);
      cropWidth9x16Mm = round1(visibleHeight * (9 / 16));
      const fx = cam.targetMm[0] - cam.eyeMm[0];
      const fy = cam.targetMm[1] - cam.eyeMm[1];
      const fz = cam.targetMm[2] - cam.eyeMm[2];
      const fLen = Math.max(1e-3, Math.hypot(fx, fy, fz));
      const fwd = [fx / fLen, fy / fLen, fz / fLen];
      let rx = fwd[1];
      let ry = -fwd[0];
      let rLen = Math.hypot(rx, ry);
      if (rLen < 1e-4) {
        rx = 1;
        ry = 0;
        rLen = 1;
      }
      const right = [rx / rLen, ry / rLen, 0];
      const up = [
        right[1] * fwd[2] - right[2] * fwd[1],
        right[2] * fwd[0] - right[0] * fwd[2],
        right[0] * fwd[1] - right[1] * fwd[0]
      ];
      const tanHalfV = Math.tan(cam.fovDeg * Math.PI / 360);
      const tanHalfH9x16 = tanHalfV * (9 / 16);
      const checkList = Array.isArray(shot.keepInFrame) && shot.keepInFrame.length > 0 ? shot.keepInFrame : typeof shot.subject === "string" && shot.subject !== "__scene__" ? [shot.subject] : [];
      const clipped = [];
      for (const name2 of checkList) {
        const node = hierarchy.byName.get(name2) ?? hierarchy.nodeByJointName.get(name2);
        if (!node) continue;
        const pose = midFrame.actors.get(node.path);
        const box = pose ? pose.worldBboxMm : node.bboxMm;
        const cx = (box.min[0] + box.max[0]) * 0.5;
        const cy = (box.min[1] + box.max[1]) * 0.5;
        const cz = (box.min[2] + box.max[2]) * 0.5;
        const dx = cx - cam.eyeMm[0];
        const dy = cy - cam.eyeMm[1];
        const dz = cz - cam.eyeMm[2];
        const depth = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
        const px = dx * right[0] + dy * right[1] + dz * right[2];
        const py = dx * up[0] + dy * up[1] + dz * up[2];
        const halfW = 0.5 * Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1]);
        const halfH = 0.5 * (box.max[2] - box.min[2]);
        const maxX = depth * tanHalfH9x16;
        const maxY = depth * tanHalfV;
        if (depth <= 10 || Math.abs(px) + halfW * 0.7 > maxX || Math.abs(py) + halfH * 0.7 > maxY) {
          clipped.push(name2);
        }
      }
      inSafe9x16 = clipped.length === 0;
      if (clipped.length > 0) {
        clippedNodes9x16 = clipped;
        if (Array.isArray(shot.keepInFrame) && shot.keepInFrame.length > 0) {
          findings.push({
            severity: "warn",
            kind: "framing",
            id: shot.id,
            tS: round1(midT),
            message: `shot "${shot.id}" clips keepInFrame node(s) [${clipped.join(", ")}] outside 9:16 vertical safe-frame (${cropWidth9x16Mm}x${cropHeight9x16Mm} mm) at t=${round1(midT)}s`,
            fix: `pull camera back, widen lensMm, or adjust aimOffsetMm so [${clipped.join(", ")}] fit inside ${cropWidth9x16Mm} mm width`
          });
        }
      }
    }
    shotTelemetry.push({
      id: shot.id,
      move: shot.move,
      eyeMm: [round1(cam.eyeMm[0]), round1(cam.eyeMm[1]), round1(cam.eyeMm[2])],
      targetMm: [round1(cam.targetMm[0]), round1(cam.targetMm[1]), round1(cam.targetMm[2])],
      distMm,
      lensMm: round1(cam.lensMm),
      fillPct,
      ...cropWidth9x16Mm !== void 0 ? { cropWidth9x16Mm, cropHeight9x16Mm, inSafe9x16 } : {},
      ...clippedNodes9x16 ? { clippedNodes9x16 } : {}
    });
  }
  if (typeof spec.stepFps === "number" && Number.isFinite(spec.stepFps) && spec.stepFps > 0) {
    const dt = 1 / spec.stepFps;
    for (const cue of spec.cues) {
      if (cue.muted) continue;
      const candidatePeriods = [];
      if (typeof cue.periodS === "number" && Number.isFinite(cue.periodS) && cue.periodS > 0) {
        candidatePeriods.push(cue.periodS);
      }
      if (cue.flicker && typeof cue.flicker.periodS === "number" && Number.isFinite(cue.flicker.periodS) && cue.flicker.periodS > 0) {
        candidatePeriods.push(cue.flicker.periodS);
      }
      if (hasBpm && typeof cue.periodBeats === "number" && cue.periodBeats > 0) {
        candidatePeriods.push(beatToSeconds(cue.periodBeats, spec.bpm));
      }
      for (const pS of candidatePeriods) {
        const ticksPerCycle = pS * spec.stepFps;
        const nearAliased = ticksPerCycle < 2 - 1e-4;
        const phaseRatio = dt / pS;
        const phaseLock = phaseRatio >= 0.95 && Math.abs(phaseRatio - Math.round(phaseRatio)) < 0.05;
        if (nearAliased || phaseLock) {
          const [w0] = resolveCueWindow(cue, spec);
          findings.push({
            severity: "warn",
            kind: "timing",
            id: cue.id,
            tS: round1(w0),
            message: `cue "${cue.id}" periodS=${round1(pS)}s aliases against stepFps=${spec.stepFps} (${round1(ticksPerCycle)} ticks/cycle \u2014 wave may freeze or strobe)`,
            fix: `increase periodS to >= ${round1(2.5 * dt)}s (e.g. non-integer multiple of ${round1(dt)}s) or raise stepFps`
          });
          break;
        }
      }
    }
  }
  const deadCues = [];
  const auditTimes = [0, durationS * 0.25, durationS * 0.5, durationS * 0.75, durationS];
  const auditFrames = auditTimes.map((t) => evaluateReelAt(spec, hierarchy, t, { actionClips: opts?.actionClips }));
  for (const cue of spec.cues) {
    if (cue.muted || cue.verb === "text_card") continue;
    const cueTarget = cue.target ?? cue.actor ?? "";
    if (cue.verb === "light_cue") {
      if (!lightNames.includes(cueTarget)) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: "light target not found in scene" });
      }
      continue;
    }
    if (cue.verb === "hide" || cue.verb === "material" || cue.verb === "wireframe" || cue.verb === "glow") {
      const names = [];
      if (typeof cue.target === "string" && cue.target.trim()) names.push(cue.target.trim());
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === "string" && tn.trim()) names.push(tn.trim());
        }
      }
      const matched = names.filter((n) => hierarchy.byName.has(n));
      if (matched.length === 0) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget || names.join(","), reason: "target not found (0 nodes)" });
      }
      continue;
    }
    if (cue.verb === "express") {
      const actorNode = hierarchy.byName.get(cueTarget);
      if (!actorNode) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: "target actor not found" });
      }
      continue;
    }
    if (cue.verb === "swap") {
      const variants = Array.isArray(cue.variants) ? cue.variants : [];
      const anyFound = variants.some((v) => hierarchy.byName.has(v) || cueTarget && hierarchy.byName.has(`${cueTarget}/${v}`));
      if (!anyFound) {
        deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: "no swap variants resolved (0 nodes)" });
      }
      continue;
    }
    const probePaths = [];
    if (cue.verb === "pose") {
      const res = resolvePoseTarget(hierarchy, cueTarget, cue.joint);
      if (res) probePaths.push(res.node.path);
    } else if (cue.verb === "pose_frame" || cue.verb === "action" || cue.verb === "breathe") {
      const actorNode = hierarchy.byName.get(cueTarget);
      if (actorNode) {
        const prefix = `${actorNode.path}/`;
        for (const j of hierarchy.joints) {
          if (j.nodePath === actorNode.path || j.nodePath && j.nodePath.startsWith(prefix)) {
            probePaths.push(j.nodePath);
          }
        }
        if (probePaths.length === 0) probePaths.push(actorNode.path);
      }
    } else if (cue.verb === "hand_lock") {
      const fromName = typeof cue.from === "string" && cue.from.trim() ? cue.from.trim() : cueTarget;
      const fromNode = hierarchy.byName.get(fromName) ?? hierarchy.nodeByJointName.get(fromName);
      if (fromNode) probePaths.push(fromNode.path);
    } else if (cue.verb === "couple" || cue.verb === "couple_orbit") {
      const a0 = cue.actors?.[0] ?? cueTarget;
      const a1 = cue.actors?.[1] ?? cue.partner ?? "";
      const n0 = hierarchy.byName.get(a0);
      const n1 = hierarchy.byName.get(a1);
      if (n0) probePaths.push(n0.path);
      if (n1) probePaths.push(n1.path);
    } else {
      const n = hierarchy.byName.get(cueTarget) ?? hierarchy.nodeByJointName.get(cueTarget);
      if (n) probePaths.push(n.path);
    }
    if (probePaths.length === 0) {
      deadCues.push({ id: cue.id, verb: cue.verb, target: cueTarget, reason: "target not found (0 nodes)" });
      continue;
    }
    const [cw0, cw1] = resolveCueWindow(cue, spec);
    const cueFrames = [
      ...auditFrames,
      evaluateReelAt(spec, hierarchy, Math.max(0, Math.min(durationS, cw0)), { actionClips: opts?.actionClips }),
      evaluateReelAt(spec, hierarchy, Math.max(0, Math.min(durationS, (cw0 + cw1) / 2)), { actionClips: opts?.actionClips }),
      evaluateReelAt(spec, hierarchy, Math.max(0, Math.min(durationS, cw1)), { actionClips: opts?.actionClips })
    ];
    let maxPosMm = 0;
    let maxRotDeg = 0;
    let maxScaleDelta = 0;
    for (const p of probePaths) {
      for (const fr of cueFrames) {
        const pose = fr.actors.get(p);
        if (!pose) continue;
        const dOff = Math.hypot(pose.offsetMm[0], pose.offsetMm[1], pose.offsetMm[2]);
        if (dOff > maxPosMm) maxPosMm = dOff;
        const dRot = Math.abs(pose.rotationDeg[0]) + Math.abs(pose.rotationDeg[1]) + Math.abs(pose.rotationDeg[2]) + (pose.axisRotations?.reduce((acc, ar) => acc + Math.abs(ar.deg), 0) ?? 0);
        if (dRot > maxRotDeg) maxRotDeg = dRot;
        const dSc = Math.abs(pose.scale - 1);
        if (dSc > maxScaleDelta) maxScaleDelta = dSc;
      }
      if (maxPosMm > 0.05 || maxRotDeg > 0.05 || maxScaleDelta > 1e-4) break;
    }
    if (maxPosMm <= 0.05 && maxRotDeg <= 0.05 && maxScaleDelta <= 1e-4) {
      deadCues.push({
        id: cue.id,
        verb: cue.verb,
        target: cueTarget,
        reason: "0.0 mm / 0.0\xB0 delta across reel"
      });
    }
  }
  let motionProbe;
  const wantProbe = Array.isArray(opts?.probeTimes) && opts.probeTimes.length > 0 || Array.isArray(opts?.probeNodes) && opts.probeNodes.length > 0;
  if (wantProbe) {
    const rawTimes = Array.isArray(opts?.probeTimes) && opts.probeTimes.length > 0 ? opts.probeTimes.slice(0, 20).map((t) => round1(Math.max(0, Math.min(durationS, t)))) : [0, round1(durationS * 0.5), round1(durationS)];
    const probedFrames = rawTimes.map((t) => ({
      tS: t,
      frame: evaluateReelAt(spec, hierarchy, t, { actionClips: opts?.actionClips })
    }));
    const requestedNodes = Array.isArray(opts?.probeNodes) && opts.probeNodes.length > 0 ? opts.probeNodes : hierarchy.topActors.map((a) => a.path);
    const nodeReports = [];
    for (const reqName of requestedNodes) {
      const node = hierarchy.byName.get(reqName) ?? hierarchy.nodeByJointName.get(reqName);
      if (!node) continue;
      const nodeSamples = [];
      let maxDeltaMm = 0;
      let firstOrigin = null;
      for (const { tS, frame } of probedFrames) {
        const pose = frame.actors.get(node.path);
        const wo = pose ? [round1(pose.worldOriginMm[0]), round1(pose.worldOriginMm[1]), round1(pose.worldOriginMm[2])] : [round1(node.originMm[0]), round1(node.originMm[1]), round1(node.originMm[2])];
        const wc = pose ? [round1(pose.worldCenterMm[0]), round1(pose.worldCenterMm[1]), round1(pose.worldCenterMm[2])] : [round1(node.centerMm[0]), round1(node.centerMm[1]), round1(node.centerMm[2])];
        if (!firstOrigin) firstOrigin = wo;
        else {
          const d = Math.hypot(wo[0] - firstOrigin[0], wo[1] - firstOrigin[1], wo[2] - firstOrigin[2]);
          if (d > maxDeltaMm) maxDeltaMm = d;
        }
        nodeSamples.push({
          tS,
          worldOriginMm: wo,
          worldCenterMm: wc,
          visible: pose ? pose.visible : true,
          rotationDeg: pose ? [round1(pose.rotationDeg[0]), round1(pose.rotationDeg[1]), round1(pose.rotationDeg[2])] : [0, 0, 0]
        });
      }
      nodeReports.push({
        node: reqName,
        path: node.path,
        samples: nodeSamples,
        motionDeltaMm: round1(maxDeltaMm)
      });
    }
    const pairwise = [];
    if (nodeReports.length >= 2) {
      for (let i = 0; i < nodeReports.length; i++) {
        for (let j = i + 1; j < nodeReports.length; j++) {
          const a = nodeReports[i];
          const b = nodeReports[j];
          const distancesMm = [];
          let minD = Infinity;
          let maxD = 0;
          for (let k = 0; k < rawTimes.length; k++) {
            const sa = a.samples[k];
            const sb = b.samples[k];
            const d = round1(
              Math.hypot(
                sa.worldOriginMm[0] - sb.worldOriginMm[0],
                sa.worldOriginMm[1] - sb.worldOriginMm[1],
                sa.worldOriginMm[2] - sb.worldOriginMm[2]
              )
            );
            distancesMm.push({ tS: rawTimes[k], distMm: d });
            if (d < minD) minD = d;
            if (d > maxD) maxD = d;
          }
          pairwise.push({
            from: a.node,
            to: b.node,
            minDistMm: Number.isFinite(minD) ? minD : 0,
            maxDistMm: maxD,
            distancesMm
          });
        }
      }
    }
    motionProbe = {
      times: rawTimes,
      nodes: nodeReports,
      ...pairwise.length > 0 ? { pairwise } : {}
    };
  }
  const punctualLightCount = hierarchy.lights.filter((l) => l.type !== "directional").length;
  if (punctualLightCount > 6) {
    findings.push({
      severity: "warn",
      kind: "export_budget",
      id: "__lights__",
      tS: 0,
      message: `Scene has ${punctualLightCount} punctual lights (recommended <= 6; export caps shadow casting to the top 6 brightest key lights to prevent EEVEE shadow-pool overflow)`,
      fix: 'keep <= 6 punctual lights for key/street illumination and use verb: "glow" (emissive meshes) for beacons, taillights, LEDs, and bulbs'
    });
  }
  const totalMeshNodes = hierarchy.topActors.reduce((acc, a) => acc + a.meshCount, 0);
  if (totalMeshNodes > 1200) {
    findings.push({
      severity: "warn",
      kind: "export_budget",
      id: "__meshes__",
      tS: 0,
      message: `Scene has ${totalMeshNodes} mesh nodes (draw-call pressure slows viewport & MP4 export)`,
      fix: 'run sprue_compress(action="apply") to merge static set/prop meshes before reel_export'
    });
  }
  const hasGlobalJitter = typeof spec.jitterMm === "number" && spec.jitterMm > 0 || typeof spec.jitterDeg === "number" && spec.jitterDeg > 0;
  if (hasGlobalJitter && totalMeshNodes > 800) {
    findings.push({
      severity: "warn",
      kind: "export_budget",
      id: "__jitter__",
      tS: 0,
      message: `Stop-motion jitter (jitterMm=${spec.jitterMm ?? 0}, jitterDeg=${spec.jitterDeg ?? 0}) is enabled on a ${totalMeshNodes}-mesh scene, increasing per-frame sync & export size`,
      fix: "omit jitterMm/jitterDeg on large multi-actor sets unless stop-motion puppet shake is explicitly requested"
    });
  }
  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warnCount = findings.filter((f) => f.severity === "warn").length;
  const elapsedMs = round1(performance.now() - tStart);
  const ikResiduals = [...ikResidualMap.values()];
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
    findings,
    ...deadCues.length > 0 ? { deadCues } : {},
    ...ikResiduals.length > 0 ? { ikResiduals } : {},
    ...motionProbe ? { motionProbe } : {},
    ...optics.length > 0 ? { optics } : {},
    ...shotTelemetry.length > 0 ? { shotTelemetry } : {}
  };
}

// src/core/preview.ts
var REEL_PILOT_SYSTEM_MESSAGE = "You are an advisory visual observer for animated 3D scenes. Report concise, grounded observations on pose readability, hand contact, grounded feet, silhouette, and framing (the human operator in the live 60 FPS viewport is the final visual gate \u2014 never invent defects). Reply with ONE JSON object only.";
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
function resolvePreviewTimes(durationS, times, layout = "2x2") {
  const dur = Math.max(0.1, durationS);
  const maxFrames = layout === "3x3" ? 9 : layout === "4x2" ? 8 : 6;
  if (Array.isArray(times) && times.length > 0) {
    const valid = times.filter((t) => typeof t === "number" && Number.isFinite(t)).map((t) => round1(Math.max(0, Math.min(dur, t)))).slice(0, maxFrames);
    if (valid.length > 0) return valid;
  }
  const targetCount = layout === "3x3" ? 9 : layout === "4x2" ? 8 : 4;
  if (targetCount === 4) {
    return [0.1, 0.37, 0.65, 0.9].map((f) => round1(dur * f));
  }
  return Array.from(
    { length: targetCount },
    (_, i) => round1(dur * (0.05 + 0.9 * i / Math.max(1, targetCount - 1)))
  );
}
var MAX_EXPORT_FRAMES = 3600;
function planFrame(spec, hierarchy, tS, opts) {
  const index = opts?.index ?? 0;
  const cameraMode = opts?.camera ?? (spec.shots.some((s) => !s.muted) ? "director" : "auto");
  const frame = evaluateReelAt(spec, hierarchy, tS, { actionClips: opts?.actionClips });
  const transforms = {};
  const hiddenSet = /* @__PURE__ */ new Set();
  const materials = {};
  const bboxCages = [];
  for (const [path, pose] of frame.actors) {
    const node = hierarchy.byName.get(path);
    if (!pose.visible) {
      hiddenSet.add(path);
      if (node) hiddenSet.add(node.nodeName);
    } else if (pose.ownMaterialState === "solid") {
      materials[path] = { mode: "solid" };
      if (node && !(node.nodeName in materials)) {
        materials[node.nodeName] = { mode: "solid" };
      }
    } else if (pose.materialOverride) {
      materials[path] = { ...pose.materialOverride };
      if (node && !(node.nodeName in materials)) {
        materials[node.nodeName] = { ...pose.materialOverride };
      }
      if (pose.materialCageRoot && (pose.materialOverride.mode === "bbox" || pose.materialOverride.mode === "wireframe_bbox")) {
        bboxCages.push({
          path,
          bboxMm: {
            min: [...pose.worldBboxMm.min],
            max: [...pose.worldBboxMm.max]
          },
          color: pose.materialOverride.color,
          opacity: pose.materialOverride.opacity,
          ...pose.materialOverride.thicknessMm !== void 0 ? { thicknessMm: pose.materialOverride.thicknessMm } : {}
        });
      }
    }
    if (!pose.moved) continue;
    transforms[path] = pose.worldMatrix;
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
      shotId: cp.shotId,
      ...cp.dof ? { dof: { fStop: cp.dof.fStop, focusDistanceMm: cp.dof.focusDistanceMm } } : {}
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
    label: opts?.label ?? (frame.tickIndex !== null ? `f${frame.tickIndex} (t=${frame.tS.toFixed(2)}s)` : `t=${frame.tS.toFixed(1)}s`),
    transforms,
    hidden: [...hiddenSet],
    ...Object.keys(materials).length > 0 ? { materials } : {},
    ...bboxCages.length > 0 ? { bboxCages } : {},
    lights,
    camera: cam
  };
}
function buildReelRenderPlan(scene, spec, hierarchy, opts) {
  const layout = opts?.layout === "3x3" || opts?.layout === "4x2" ? opts.layout : "2x2";
  const times = resolvePreviewTimes(spec.durationS, opts?.times, layout);
  const defaultTile = layout === "2x2" ? 512 : 320;
  const size = Math.max(256, Math.min(1024, Math.trunc(opts?.size ?? defaultTile)));
  const cameraMode = opts?.camera ?? (spec.shots.some((s) => !s.muted) ? "director" : "auto");
  const safeFrame = normalizeSafeFrameMode(opts?.safeFrame) ?? normalizeSafeFrameMode(spec.safeFrame) ?? "off";
  const tileDims = safeFrame === "9:16" ? computeSafeFramePreviewTileDims(size) : null;
  const frames = times.map(
    (tS, index) => planFrame(spec, hierarchy, tS, {
      index,
      camera: cameraMode,
      actionClips: opts?.actionClips
    })
  );
  const background = resolveBackgroundSpec(spec.background, opts?.background);
  return {
    scene,
    reel: spec.name,
    durationS: spec.durationS,
    size,
    ...tileDims ? { width: tileDims.width, height: tileDims.height } : {},
    ...safeFrame === "9:16" ? { safeFrame } : {},
    layout,
    background,
    frames
  };
}
var REEL_EXPORT_PRESETS = {
  "360p": { width: 640, height: 360 },
  "480p": { width: 854, height: 480 },
  "720p": { width: 1280, height: 720 },
  "1080p": { width: 1920, height: 1080 },
  square: { width: 720, height: 720 }
};
var REEL_EXPORT_QUALITIES = {
  draft: { samples: 8, defaultFps: 12 },
  standard: { samples: 16, defaultFps: 24 },
  cinema: { samples: 48, defaultFps: 24 }
};
function buildReelExportPlan(scene, spec, hierarchy, opts) {
  const preset = opts?.preset === "360p" || opts?.preset === "480p" || opts?.preset === "1080p" || opts?.preset === "square" ? opts.preset : "720p";
  const quality = opts?.quality === "draft" || opts?.quality === "cinema" ? opts.quality : "standard";
  const qualSpec = REEL_EXPORT_QUALITIES[quality];
  const baseDims = REEL_EXPORT_PRESETS[preset];
  const width = Math.max(256, Math.min(3840, Math.round((opts?.width ?? baseDims.width) / 2) * 2));
  const height = Math.max(256, Math.min(2160, Math.round((opts?.height ?? baseDims.height) / 2) * 2));
  const defaultFps = typeof spec.stepFps === "number" && Number.isFinite(spec.stepFps) && spec.stepFps > 0 ? spec.stepFps : qualSpec.defaultFps;
  const fps = Math.max(6, Math.min(60, Math.round(opts?.fps ?? defaultFps)));
  const durationS = Math.max(0.1, spec.durationS);
  const requestedFrames = Math.ceil(durationS * fps);
  if (requestedFrames > MAX_EXPORT_FRAMES) {
    const maxFps = Math.max(1, Math.floor(MAX_EXPORT_FRAMES / durationS));
    const maxDurationS = round1(MAX_EXPORT_FRAMES / fps);
    throw new Error(
      `Export exceeds ${MAX_EXPORT_FRAMES}-frame limit (${requestedFrames} frames for ${durationS}s @ ${fps}fps); lower fps to <= ${maxFps} or shorten durationS to <= ${maxDurationS}s`
    );
  }
  const totalFrames = Math.max(1, Math.round(durationS * fps));
  const cameraMode = opts?.camera ?? (spec.shots.some((s) => !s.muted) ? "director" : "auto");
  const background = resolveBackgroundSpec(spec.background, opts?.background);
  const frames = [];
  for (let i = 0; i < totalFrames; i++) {
    const tS = Math.min(durationS, i / fps);
    frames.push(
      planFrame(spec, hierarchy, tS, {
        index: i,
        label: `f${i}`,
        camera: cameraMode,
        actionClips: opts?.actionClips
      })
    );
  }
  return {
    plan: {
      scene,
      reel: spec.name,
      durationS,
      size: Math.min(width, height),
      width,
      height,
      zeroPad: true,
      skipContactSheet: true,
      samples: qualSpec.samples,
      quality,
      background,
      frames
    },
    fps,
    width,
    height,
    preset,
    quality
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
    "Report brief advisory observations on poses, hand contact, grounded feet, silhouette, and camera framing.",
    "Reply with ONE JSON object exactly of the form:",
    '{"advisory":"ok|note","verdict":"forward|revise|reset","poses":"natural|stiff|clipping","handContact":"ok|drifted|na","silhouette":"clear|occluded|cropped","framing":"ok|too_tight|too_wide|occluded","anomalies":[],"notes":null}',
    "Use advisory=ok and verdict=forward whenever frames read clearly; list only concrete, visually certain anomalies."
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
  const rawAdvisory = obj.advisory;
  const verdict = typeof obj.verdict === "string" && VALID_REEL_VERDICTS.has(obj.verdict) ? obj.verdict : obj.verdict === "reshot_part" ? "revise" : rawAdvisory === "ok" ? "forward" : rawAdvisory === "note" ? "revise" : null;
  if (!verdict) {
    throw new Error(`reel pilot verdict must be forward|revise|reset, got ${JSON.stringify(obj.verdict)}`);
  }
  const strOrNull = (v) => typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
  const anomalies = Array.isArray(obj.anomalies) ? obj.anomalies.filter((a) => typeof a === "string") : [];
  const advisory = rawAdvisory === "ok" || rawAdvisory === "note" ? rawAdvisory : verdict === "forward" && anomalies.length === 0 ? "ok" : "note";
  return {
    verdict,
    advisory,
    poses: strOrNull(obj.poses),
    handContact: strOrNull(obj.handContact),
    silhouette: strOrNull(obj.silhouette),
    framing: strOrNull(obj.framing),
    anomalies,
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
import { spawn as nodeSpawn2 } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir as mkdir2, open, readdir as readdir2, readFile as readFile2, rename as rename2, rm as rm2, stat as stat2, writeFile as writeFile2 } from "node:fs/promises";
import { dirname, join as join3, resolve as resolve2 } from "node:path";
import { fileURLToPath } from "node:url";

// src/host/ffmpeg.ts
import { spawn as nodeSpawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { cpus } from "node:os";
import { join as join2 } from "node:path";
function resolveFfmpegBin(explicit) {
  return explicit?.trim() || process.env.FFMPEG_BIN?.trim() || "ffmpeg";
}
async function probeFfmpeg(explicitBin) {
  const bin = resolveFfmpegBin(explicitBin);
  return new Promise((resolveProbe) => {
    const child = nodeSpawn(bin, ["-version"], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveProbe(res);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
      }
      finish({ available: false, bin, version: null, error: "ffmpeg -version timed out" });
    }, 5e3);
    child.stdout.on("data", (c) => {
      out += c.toString("utf8");
      if (out.length > 4096) out = out.slice(0, 4096);
    });
    child.on("error", (err) => {
      finish({ available: false, bin, version: null, error: err.message });
    });
    child.on("exit", (code) => {
      if (code === 0) {
        const firstLine = out.split(/\r?\n/)[0]?.trim() || "ffmpeg";
        finish({ available: true, bin, version: firstLine });
      } else {
        finish({ available: false, bin, version: null, error: `ffmpeg exited ${code}` });
      }
    });
  });
}
async function encodeFrameSequence(input, explicitBin) {
  const started = Date.now();
  const bin = resolveFfmpegBin(explicitBin);
  if (input.signal?.aborted) {
    return { ok: false, cancelled: true, elapsedMs: 0, error: "export cancelled" };
  }
  const fps = Math.max(1, Math.min(60, Math.round(input.fps)));
  const crf = Math.max(14, Math.min(32, Math.round(input.crf ?? 18)));
  const preset = input.preset ?? "medium";
  const defaultThreads = Math.max(1, Math.min(4, Math.floor((cpus().length || 2) / 2)));
  const threads = Math.max(1, Math.min(8, Math.round(input.threads ?? defaultThreads)));
  const pattern = join2(input.framesDir, input.framePattern ?? "frame-%05d.png");
  const totalFrames = typeof input.totalFrames === "number" && input.totalFrames > 0 ? input.totalFrames : null;
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostats",
    "-progress",
    "pipe:1",
    "-framerate",
    String(fps),
    "-i",
    pattern,
    "-vf",
    "pad=ceil(iw/2)*2:ceil(ih/2)*2",
    "-c:v",
    "libx264",
    "-profile:v",
    "main",
    "-level",
    "3.1",
    "-preset",
    preset,
    "-crf",
    String(crf),
    "-pix_fmt",
    "yuv420p",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-color_range",
    "tv",
    "-movflags",
    "+faststart",
    "-threads",
    String(threads),
    input.outPath
  ];
  return new Promise((resolveEncode) => {
    const child = nodeSpawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let progressBuf = "";
    let settled = false;
    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      try {
        child.kill("SIGTERM");
      } catch {
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }, 1500).unref();
    };
    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
      } else {
        input.signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    const finish = (res) => {
      if (settled) return;
      settled = true;
      input.signal?.removeEventListener("abort", onAbort);
      resolveEncode(res);
    };
    child.stdout.on("data", (chunk) => {
      progressBuf += chunk.toString("utf8");
      const lines = progressBuf.split(/\r?\n/);
      progressBuf = lines.pop() ?? "";
      for (const line of lines) {
        const m = /^frame=(\d+)/.exec(line.trim());
        if (m) {
          const frame = Number(m[1]);
          if (Number.isFinite(frame)) {
            const pct = totalFrames ? Math.min(100, Math.round(frame / totalFrames * 100)) : null;
            input.onProgress?.({ frame, totalFrames, pct });
          }
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });
    child.on("error", (err) => {
      finish({ ok: false, elapsedMs: Date.now() - started, error: `ffmpeg spawn failed: ${err.message}` });
    });
    child.on("exit", async (code) => {
      const elapsedMs = Date.now() - started;
      if (cancelled) {
        finish({ ok: false, cancelled: true, elapsedMs, error: "export cancelled" });
        return;
      }
      if (code !== 0) {
        const tail = stderr.trim().slice(-320);
        finish({
          ok: false,
          elapsedMs,
          error: `ffmpeg exited ${code}${tail ? `: ${tail}` : ""}`
        });
        return;
      }
      try {
        const st = await stat(input.outPath);
        finish({ ok: true, outPath: input.outPath, bytes: st.size, elapsedMs });
      } catch (err) {
        finish({
          ok: false,
          elapsedMs,
          error: `ffmpeg finished but output missing: ${err instanceof Error ? err.message : String(err)}`
        });
      }
    });
  });
}
function createFfmpegEncoder(explicitBin) {
  return {
    probe: () => probeFfmpeg(explicitBin),
    encodeFrames: (input) => encodeFrameSequence(input, explicitBin)
  };
}

// src/host/service.ts
var BLENDER_CPU_SAFE_ENV = Object.freeze({
  CUDA_VISIBLE_DEVICES: "",
  HIP_VISIBLE_DEVICES: "",
  LIBGL_ALWAYS_SOFTWARE: "1",
  GALLIUM_DRIVER: "llvmpipe",
  __GLX_VENDOR_LIBRARY_NAME: "mesa"
});
function buildBlenderSpawnEnv(renderDevice = "cpu", baseEnv = process.env, hasNvidiaDevice = existsSync("/dev/nvidia0")) {
  if (renderDevice === "cpu") {
    return { ...baseEnv, ...BLENDER_CPU_SAFE_ENV };
  }
  if (renderDevice === "gpu") {
    const env = { ...baseEnv };
    delete env.LIBGL_ALWAYS_SOFTWARE;
    delete env.GALLIUM_DRIVER;
    if (env.CUDA_VISIBLE_DEVICES === "") delete env.CUDA_VISIBLE_DEVICES;
    if (env.HIP_VISIBLE_DEVICES === "") delete env.HIP_VISIBLE_DEVICES;
    if (env.__GLX_VENDOR_LIBRARY_NAME === "mesa") delete env.__GLX_VENDOR_LIBRARY_NAME;
    if (hasNvidiaDevice) {
      env.__NV_PRIME_RENDER_OFFLOAD = "1";
      env.__GLX_VENDOR_LIBRARY_NAME = "nvidia";
    }
    return env;
  }
  return { ...baseEnv };
}
var SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
function defaultRenderScriptPath() {
  const pkgRoot = resolve2(dirname(fileURLToPath(import.meta.url)), "..");
  return join3(pkgRoot, "sidecar", "render-reel.py");
}
async function writeReelRenderPlanFiles(outDir, plan) {
  await mkdir2(outDir, { recursive: true });
  const planPath = join3(outDir, "plan.json");
  const framesFilename = "frames.jsonl";
  const framesPath = join3(outDir, framesFilename);
  const frames = Array.isArray(plan.frames) ? plan.frames : [];
  const fh = await open(framesPath, "w");
  try {
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      let line;
      try {
        line = JSON.stringify(frame) + "\n";
      } catch (err) {
        const nodeCount = frame?.transforms ? Object.keys(frame.transforms).length : 0;
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(
          `dsh-reel: failed to serialize export frame ${i}/${frames.length} (${nodeCount} transform entries): ${reason}. Run sprue_compress(action="apply") to merge static meshes before exporting.`
        );
      }
      await fh.write(line, null, "utf8");
    }
  } finally {
    await fh.close();
  }
  const { frames: _omittedFrames, ...header } = plan;
  await writeFile2(
    planPath,
    JSON.stringify({
      ...header,
      frames: [],
      framesFile: framesFilename,
      frameCount: frames.length
    }),
    "utf8"
  );
  return { planPath, framesPath, frameCount: frames.length };
}
async function runBlenderRenderScript(args) {
  if (args.signal?.aborted) {
    return { ok: false, stage: "cancelled", error: "render cancelled" };
  }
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
  const { planPath } = await writeReelRenderPlanFiles(args.outDir, args.plan);
  const renderDevice = args.renderDevice ?? "cpu";
  const spawnEnv = buildBlenderSpawnEnv(renderDevice, process.env);
  return new Promise((resolveReceipt) => {
    const child = nodeSpawn2(
      args.pythonBin,
      [args.scriptPath, args.glbPath, "--plan", planPath, "--out-dir", args.outDir],
      { stdio: ["ignore", "pipe", "pipe"], env: spawnEnv }
    );
    let stdout = "";
    let stderr = "";
    let stderrBuf = "";
    let settled = false;
    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      try {
        child.kill("SIGTERM");
      } catch {
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }, 1500).unref();
    };
    if (args.signal) {
      if (args.signal.aborted) onAbort();
      else args.signal.addEventListener("abort", onAbort, { once: true });
    }
    const finish = (rec) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      args.signal?.removeEventListener("abort", onAbort);
      resolveReceipt(rec);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
      }
      finish({ ok: false, stage: "timeout", error: `reel render exceeded ${args.timeoutMs} ms` });
    }, args.timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 524288) stdout = stdout.slice(-524288);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
      if (args.onProgress) {
        stderrBuf += text;
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? "";
        for (const line of lines) {
          const t = line.trim();
          if (t.startsWith("{") && t.endsWith("}")) {
            try {
              const p = JSON.parse(t);
              if (p.progress && typeof p.done === "number" && typeof p.total === "number") {
                args.onProgress(p.done, p.total, typeof p.renderer === "string" ? p.renderer : void 0);
              }
            } catch {
            }
          }
        }
      }
    });
    child.on("error", (err) => {
      finish({ ok: false, stage: "spawn", error: err.message });
    });
    child.on("close", (code) => {
      if (cancelled) {
        finish({ ok: false, stage: "cancelled", error: "render cancelled" });
        return;
      }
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
  kitboxPeer = null;
  hierarchyCache = null;
  /** Last live agent/UI mutation stamp for the Follow-Agent monitor. */
  lastActivity = null;
  /** Advisory 1-shot VLM budget: tracks last previewed signature ("scene:reel:updatedAt") to prevent blind loops. */
  lastPreviewedKey = null;
  /** Live browser WebGL snapshot relay (zero disk growth, <400ms, 1:1 viewport parity). */
  browserHeartbeatAt = 0;
  browserHeartbeatScene = null;
  snapshotSeq = 0;
  pendingSnapshot = null;
  encoder;
  exportJobs = /* @__PURE__ */ new Map();
  activeExportId = null;
  latestExportId = null;
  constructor(cfg) {
    this.cfg = cfg;
    this.storeDir = resolve2(cfg.storeDir);
    this.encoder = cfg.videoEncoder ?? createFfmpegEncoder(cfg.ffmpegBin);
  }
  recordActivity(kind, scene, reel, summary) {
    this.lastActivity = { at: Date.now(), kind, scene, reel, summary };
  }
  /** Called by browser UI pollers (/api/reel/state, /api/reel/snapshot/pending) to advertise a live WebGL canvas. */
  markBrowserHeartbeat(scene) {
    this.browserHeartbeatAt = Date.now();
    if (scene && scene.trim()) this.browserHeartbeatScene = scene.trim();
  }
  getPendingSnapshot() {
    this.markBrowserHeartbeat();
    return this.pendingSnapshot?.req ?? null;
  }
  submitBrowserSnapshot(id, images) {
    if (!this.pendingSnapshot || this.pendingSnapshot.req.id !== id) return false;
    const valid = Array.isArray(images) ? images.filter((u) => typeof u === "string" && u.startsWith("data:image/")) : [];
    const pending = this.pendingSnapshot;
    this.pendingSnapshot = null;
    clearTimeout(pending.timer);
    pending.resolve(valid.length > 0 ? valid : null);
    return true;
  }
  requestBrowserSnapshot(plan, timeoutMs = 4500, meta) {
    if (this.pendingSnapshot) {
      clearTimeout(this.pendingSnapshot.timer);
      this.pendingSnapshot.resolve(null);
      this.pendingSnapshot = null;
    }
    const id = `snap-${++this.snapshotSeq}-${Date.now()}`;
    const req = {
      id,
      scene: plan.scene,
      reel: plan.reel,
      ...meta?.updatedAt ? { updatedAt: meta.updatedAt } : {},
      ...typeof meta?.rev === "number" ? { rev: meta.rev } : {},
      plan,
      createdAt: Date.now()
    };
    return new Promise((resolveSnap) => {
      const timer = setTimeout(() => {
        if (this.pendingSnapshot?.req.id === id) {
          this.pendingSnapshot = null;
          resolveSnap(null);
        }
      }, timeoutMs);
      this.pendingSnapshot = { req, resolve: resolveSnap, timer };
    });
  }
  attachSpruePeer(peer) {
    this.spruePeer = peer;
  }
  attachKitboxPeer(peer) {
    this.kitboxPeer = peer;
  }
  async resolveActionClipsDetailed(spec) {
    const clips = {};
    const missing = [];
    const seenPins = /* @__PURE__ */ new Map();
    for (const cue of spec.cues) {
      if (cue.muted || cue.verb !== "action" || typeof cue.clip !== "string" || !cue.clip.trim()) continue;
      const slug = cue.clip.trim();
      const pin = typeof cue.clipSha256 === "string" && cue.clipSha256.trim() ? cue.clipSha256.trim() : "";
      const cacheKey = `${slug}@${pin}`;
      let clip = null;
      if (seenPins.has(cacheKey)) {
        clip = seenPins.get(cacheKey) ?? null;
      } else if (this.kitboxPeer?.getAction) {
        try {
          const fetched = await this.kitboxPeer.getAction(slug, pin || void 0);
          if (fetched && fetched.schema === "wk.action.v1") {
            if (!pin || fetched.clipSha256 === pin) {
              clip = fetched;
            }
          }
        } catch {
          clip = null;
        }
        seenPins.set(cacheKey, clip);
      }
      if (clip) {
        clips[`__cue__:${cue.id}`] = clip;
        if (pin) clips[`${slug}@${pin}`] = clip;
        if (!(slug in clips)) clips[slug] = clip;
      } else {
        missing.push(pin ? `${cue.id} (${slug}@${pin.slice(0, 12)})` : `${cue.id} (${slug})`);
      }
    }
    return { clips, missing };
  }
  async resolveActionClips(spec) {
    const { clips } = await this.resolveActionClipsDetailed(spec);
    return clips;
  }
  effectiveStoreDir() {
    const peerDir = this.spruePeer?.cfg?.storeDir;
    return typeof peerDir === "string" && peerDir.trim() ? resolve2(peerDir) : this.storeDir;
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
        maxTokens: peerPilot.maxTokens ?? 1536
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
    if (explicit !== void 0 && explicit !== null && explicit.trim().length > 0) {
      const trimmed = explicit.trim();
      if (!SCENE_ID_RE.test(trimmed)) {
        throw new Error(`dsh-reel: invalid scene name ${JSON.stringify(explicit)}`);
      }
      return trimmed;
    }
    if (typeof this.spruePeer?.modelId === "string" && SCENE_ID_RE.test(this.spruePeer.modelId)) {
      return this.spruePeer.modelId;
    }
    try {
      const raw = await readFile2(join3(this.effectiveStoreDir(), "active-scene.json"), "utf8");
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
    return join3(this.effectiveStoreDir(), scene);
  }
  glbPath(scene) {
    return join3(this.sceneDir(scene), "build", "asset.glb");
  }
  async readGlb(explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const p = this.glbPath(scene);
    try {
      const st = await stat2(p);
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
      st = await stat2(p);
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
  async cast(explicitScene, expand, explicitReel, includeCues = true) {
    const loaded = await this.loadHierarchy(explicitScene);
    const scene = loaded?.scene ?? await this.resolveSceneName(explicitScene);
    const sheet = loaded ? buildCastSheet(loaded.scene, loaded.hierarchy, expand) : {
      scene,
      totalBboxMm: null,
      totalMeshCount: 0,
      actors: [],
      lights: [],
      joints: []
    };
    if (includeCues) {
      try {
        const spec = await this.reels.load(this.sceneDir(scene), explicitReel);
        sheet.activeReel = spec.name;
        sheet.cues = spec.cues.map((c) => {
          const parts = [c.verb];
          if (c.target) parts.push(`target=${c.target}`);
          if (c.joint && c.joint !== c.target) parts.push(`joint=${c.joint}`);
          if (c.axis !== void 0) parts.push(`axis=${Array.isArray(c.axis) ? `[${c.axis.join(",")}]` : c.axis}`);
          if (Array.isArray(c.keys)) parts.push(`keys=${c.keys.length}`);
          if (typeof c.rpm === "number") parts.push(`rpm=${c.rpm}`);
          if (typeof c.deg === "number") parts.push(`deg=${c.deg}`);
          if (c.wave) parts.push(`wave=${c.wave}`);
          if (c.muted) parts.push("muted");
          return {
            id: c.id,
            verb: c.verb,
            ...c.target ? { target: c.target } : {},
            ...c.joint ? { joint: c.joint } : {},
            ...c.t !== void 0 ? { t: c.t } : {},
            summary: parts.join(" ")
          };
        });
      } catch {
      }
    }
    return sheet;
  }
  async direct(input) {
    const scene = await this.resolveSceneName(input.scene);
    const spec = await this.reels.patchDirect(this.sceneDir(scene), input);
    this.recordActivity("direct", scene, spec.name, `${spec.cues.length} cues \xB7 ${spec.durationS}s`);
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
    this.recordActivity("clone", scene, spec.name, `cloned from ${input.from} (${spec.cues.length} cues)`);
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
    this.recordActivity("camera", scene, spec.name, `${spec.shots.length} shots \xB7 ${spec.durationS}s`);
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
  /**
   * Load an explicit reel or error loudly when it does not exist in `scene`,
   * listing existing reels in `scene` AND which other scenes contain that reel name.
   */
  async loadReelOrThrowWithHints(scene, explicitReel) {
    const dir = this.sceneDir(scene);
    if (!explicitReel || !explicitReel.trim()) {
      return this.reels.load(dir);
    }
    const targetName = explicitReel.trim();
    try {
      return await this.reels.readExisting(dir, targetName);
    } catch (err) {
      const msg2 = err instanceof Error ? err.message : String(err);
      if (!msg2.includes("does not exist")) throw err;
      if (targetName === "idle") {
        return this.reels.load(dir, targetName);
      }
      const localReels = (await this.reels.list(dir)).map((r) => r.name);
      const foundInScenes = [];
      try {
        const entries = await readdir2(this.storeDir, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.name === scene || ent.name.startsWith(".")) continue;
          const otherReels = await this.reels.list(join3(this.storeDir, ent.name));
          if (otherReels.some((r) => r.name === targetName)) {
            foundInScenes.push(ent.name);
          }
        }
      } catch {
      }
      const localHint = localReels.length > 0 ? `reels in "${scene}": [${localReels.join(", ")}]` : `scene "${scene}" has no saved reels yet`;
      const otherHint = foundInScenes.length > 0 ? `; reel "${targetName}" exists in scene(s): [${foundInScenes.join(", ")}]` : "";
      throw new Error(`dsh-reel: reel ${JSON.stringify(targetName)} does not exist in scene ${JSON.stringify(scene)} (${localHint}${otherHint})`);
    }
  }
  async check(explicitScene, explicitReel, sampleHz = 10, opts) {
    const loaded = await this.loadHierarchy(explicitScene);
    const scene = loaded?.scene ?? await this.resolveSceneName(explicitScene);
    const spec = await this.loadReelOrThrowWithHints(scene, explicitReel);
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
    const actionClips = await this.resolveActionClips(spec);
    const rigFingerprint = computeJointsRigFingerprint(loaded.hierarchy.joints);
    return lintReel(scene, spec, loaded.hierarchy, sampleHz, {
      actionClips,
      rigFingerprint,
      probeTimes: opts?.probeTimes,
      probeNodes: opts?.probeNodes
    });
  }
  async preview(input = {}) {
    const loaded = await this.loadHierarchy(input.scene);
    const scene = loaded?.scene ?? await this.resolveSceneName(input.scene);
    const dir = this.sceneDir(scene);
    const spec = await this.loadReelOrThrowWithHints(scene, input.reel);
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
    const sceneBg = await this.reels.getSceneBackground(dir);
    const actionClips = await this.resolveActionClips(spec);
    const plan = buildReelRenderPlan(scene, spec, loaded.hierarchy, {
      times: input.times,
      layout: input.layout,
      camera: input.camera,
      size: input.size,
      safeFrame: input.safeFrame,
      background: sceneBg,
      actionClips
    });
    const times = plan.frames.map((f) => f.tS);
    const sourcePref = input.source ?? "auto";
    const bgStamp = plan.background ? `${plan.background.mode}:${plan.background.preset ?? ""}:${plan.background.showGrid ? 1 : 0}` : "";
    const sfStamp = plan.safeFrame ?? "off";
    const previewKey = `${scene}:${spec.name}:${spec.updatedAt ?? ""}:${sourcePref}:${bgStamp}:${sfStamp}:${loaded.stamp}:${plan.layout ?? "2x2"}:${times.join(",")}`;
    const operatorGateHint = "reel_check (10 ms) is the deterministic gate; this 2x2 contact sheet gives 1-shot visual confirmation per reel mutation.";
    if (!input.force && this.lastPreviewedKey === previewKey) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        skipped: true,
        visualAttached: false,
        advisoryOnly: true,
        diskBytesAdded: 0,
        pilot: null,
        operatorGateHint: "Already visually previewed this unchanged reel \u2014 mutate cues/camera or present the live stage to the operator (pass force: true only if explicitly asked)."
      };
    }
    const browserLive = Date.now() - this.browserHeartbeatAt < 6e3;
    const canTryBrowser = !this.cfg.renderFramesFn && sourcePref !== "blender" && (browserLive || sourcePref === "browser");
    let images = [];
    let frames = [];
    let contactSheet = null;
    let sourceUsed = "blender";
    let diskBytesAdded = 0;
    if (canTryBrowser) {
      const specRev = spec.rev;
      const snapped = await this.requestBrowserSnapshot(plan, 4500, {
        updatedAt: spec.updatedAt,
        rev: specRev
      });
      if (snapped && snapped.length > 0) {
        images = snapped;
        sourceUsed = "browser_webgl";
        diskBytesAdded = 0;
      } else if (sourcePref === "browser") {
        return {
          ok: false,
          scene,
          reel: spec.name,
          times,
          stage: "browser_snapshot",
          error: "no open browser ReelStage responded within 4.5s \u2014 open The Reel pane or /api/reel/player, or omit source to allow Blender fallback"
        };
      }
    }
    if (images.length === 0) {
      const outDir = join3(dir, "reels", "stills", spec.name);
      const renderFn = this.cfg.renderFramesFn ?? runBlenderRenderScript;
      const timeoutMs = Math.max(this.spruePeer?.cfg?.sidecarTimeoutMs ?? 3e4, 18e4);
      const renderRes = await renderFn({
        glbPath: this.glbPath(scene),
        plan,
        outDir,
        pythonBin: this.effectivePythonBin(),
        scriptPath: this.cfg.renderScriptPath ?? defaultRenderScriptPath(),
        timeoutMs,
        renderDevice: this.cfg.renderDevice ?? "cpu"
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
      frames = renderRes.frames ?? [];
      contactSheet = renderRes.contactSheet ?? null;
      sourceUsed = "blender";
      const primaryPaths = contactSheet ? [contactSheet] : frames;
      for (const fp of primaryPaths) {
        const data = await readFile2(fp);
        const mime = fp.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
        images.push(`data:${mime};base64,${data.toString("base64")}`);
      }
      if (!this.cfg.renderFramesFn) {
        const toClean = /* @__PURE__ */ new Set([...frames, ...contactSheet ? [contactSheet] : []]);
        for (const fp of toClean) {
          await rm2(fp, { force: true }).catch(() => {
          });
        }
        frames = [];
        contactSheet = null;
      }
      diskBytesAdded = 0;
    }
    const imageDataUrl = images[0] ?? null;
    this.lastPreviewedKey = previewKey;
    const pilotCfg = input.pilot === false ? null : this.effectivePilotConfig();
    const wantPilot = input.pilot === true || Boolean(pilotCfg);
    if (!wantPilot || !pilotCfg) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        safeFrame: plan.safeFrame ?? "off",
        source: sourceUsed,
        advisoryOnly: true,
        diskBytesAdded,
        operatorGateHint,
        frames,
        contactSheet,
        imageDataUrl,
        pilot: null,
        ...wantPilot && !pilotCfg ? {
          pilotError: "pilotProvider not configured \u2014 native vision returns the contact sheet directly without an external VLM"
        } : {}
      };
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
        safeFrame: plan.safeFrame ?? "off",
        source: sourceUsed,
        advisoryOnly: true,
        diskBytesAdded,
        operatorGateHint,
        frames,
        contactSheet,
        imageDataUrl,
        pilot: verdictRes.verdict,
        usage: verdictRes.usage
      };
    } catch (err) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        safeFrame: plan.safeFrame ?? "off",
        source: sourceUsed,
        advisoryOnly: true,
        diskBytesAdded,
        operatorGateHint,
        frames,
        contactSheet,
        imageDataUrl,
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
  async saveReel(spec, explicitScene, opts) {
    const scene = await this.resolveSceneName(explicitScene);
    const dir = this.sceneDir(scene);
    const saved = await this.reels.saveAndActivate(dir, spec, opts);
    return { scene, spec: saved };
  }
  async deleteReel(reel, explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const res = await this.reels.delete(this.sceneDir(scene), reel);
    return { scene, ...res };
  }
  async setBackground(input) {
    const scene = await this.resolveSceneName(input.scene);
    const res = await this.reels.patchBackground(this.sceneDir(scene), input);
    const effectiveBackground = resolveBackgroundSpec(res.reel.background, res.sceneBackground);
    const label = effectiveBackground.preset ?? effectiveBackground.mode;
    this.recordActivity(
      "background",
      scene,
      res.reel.name,
      `skydome ${label}${res.scope === "scene" ? " (all reels)" : ""}`
    );
    return {
      ok: true,
      scene,
      scope: res.scope,
      reel: res.reel,
      sceneBackground: res.sceneBackground,
      effectiveBackground
    };
  }
  async readBackgroundImage(explicitScene, explicitReel) {
    const scene = await this.resolveSceneName(explicitScene);
    const dir = this.sceneDir(scene);
    const activeReel = explicitReel?.trim() || await this.reels.getActive(dir);
    const [reel, sceneBg] = await Promise.all([
      this.reels.load(dir, activeReel),
      this.reels.getSceneBackground(dir)
    ]);
    const eff = resolveBackgroundSpec(reel.background, sceneBg);
    if (eff.mode !== "hdri" || !eff.hdriPath) return null;
    const filePath = resolve2(eff.hdriPath);
    if (!existsSync(filePath)) return null;
    const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
    const mimeByExt = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".hdr": "image/vnd.radiance",
      ".exr": "image/x-exr"
    };
    const contentType = mimeByExt[ext];
    if (!contentType) return null;
    const buffer = await readFile2(filePath);
    const filename = filePath.slice(filePath.lastIndexOf("/") + 1);
    return { buffer, contentType, filename };
  }
  async uploadBackgroundImage(input) {
    const scene = await this.resolveSceneName(input.scene);
    const rawName = (input.filename || "skydome.png").replace(/[^A-Za-z0-9._-]/g, "_");
    const dot = rawName.lastIndexOf(".");
    const ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : "";
    if (![".png", ".jpg", ".jpeg", ".webp", ".hdr"].includes(ext)) {
      throw new Error("unsupported 360\xB0 skydome format \u2014 use .png, .jpg, .webp, or .hdr");
    }
    const b64 = input.dataBase64.includes(",") ? input.dataBase64.slice(input.dataBase64.indexOf(",") + 1) : input.dataBase64;
    const buf = Buffer.from(b64, "base64");
    if (buf.length === 0) throw new Error("empty skydome image payload");
    if (buf.length > 32 * 1024 * 1024) throw new Error("skydome image exceeds 32 MB limit");
    const dir = join3(this.sceneDir(scene), "reels", "skydomes");
    await mkdir2(dir, { recursive: true });
    const safeFile = `${Date.now()}-${rawName}`;
    const hdriPath = join3(dir, safeFile);
    await writeFile2(hdriPath, buf);
    const res = await this.setBackground({
      scene,
      reel: input.reel,
      scope: input.scope ?? "scene",
      background: {
        mode: "hdri",
        hdriPath,
        showGrid: false,
        ...typeof input.rotationDeg === "number" ? { rotationDeg: input.rotationDeg } : {},
        ...typeof input.strength === "number" ? { strength: input.strength } : {}
      }
    });
    return { ...res, hdriPath };
  }
  async state(explicitScene, explicitReel) {
    const loaded = await this.loadHierarchy(explicitScene);
    const scene = loaded?.scene ?? await this.resolveSceneName(explicitScene);
    const dir = this.sceneDir(scene);
    const activeReel = explicitReel?.trim() || await this.reels.getActive(dir);
    const [reels, reel, sceneBackground] = await Promise.all([
      this.reels.list(dir),
      this.reels.load(dir, activeReel),
      this.reels.getSceneBackground(dir)
    ]);
    const actionClips = await this.resolveActionClips(reel);
    const effectiveBackground = resolveBackgroundSpec(reel.background, sceneBackground);
    const cast = loaded ? buildCastSheet(scene, loaded.hierarchy) : null;
    return {
      ok: true,
      scene,
      hasGlb: loaded !== null,
      buildStamp: loaded?.stamp ?? null,
      activeReel: reel.name,
      reels,
      reel,
      sceneBackground,
      effectiveBackground,
      ...Object.keys(actionClips).length > 0 ? { actionClips } : {},
      cast,
      lastActivity: this.lastActivity
    };
  }
  async probeVideoEncoder() {
    return this.encoder.probe();
  }
  async startExport(input = {}) {
    if (this.activeExportId) {
      if (this.activeExportId === "__reserving__") {
        return {
          ok: false,
          error: "another export job is currently starting \u2014 retry in a moment"
        };
      }
      const active = this.exportJobs.get(this.activeExportId);
      if (active && (active.job.status === "queued" || active.job.status === "rendering" || active.job.status === "encoding")) {
        return {
          ok: false,
          job: { ...active.job, elapsedMs: Date.now() - active.startedAtMs },
          error: `another export job (${active.job.id}) is already running \u2014 check status or cancel it first`
        };
      }
      this.activeExportId = null;
    }
    this.activeExportId = "__reserving__";
    let reservedJobId = null;
    try {
      const loaded = await this.loadHierarchy(input.scene);
      const scene = loaded?.scene ?? await this.resolveSceneName(input.scene);
      if (!loaded) {
        return { ok: false, error: `scene "${scene}" has no compiled asset.glb yet` };
      }
      const health = await this.encoder.probe();
      if (!health.available) {
        return {
          ok: false,
          error: `ffmpeg not available (${health.error ?? "missing binary"}) \u2014 install ffmpeg or set FFMPEG_BIN`
        };
      }
      const dir = this.sceneDir(scene);
      const [spec, sceneBg] = await Promise.all([
        this.reels.load(dir, input.reel),
        this.reels.getSceneBackground(dir)
      ]);
      const { clips: actionClips, missing: missingClips } = await this.resolveActionClipsDetailed(spec);
      if (missingClips.length > 0) {
        return {
          ok: false,
          error: `cannot export: missing or unverified action clip(s): ${missingClips.join(", ")}`
        };
      }
      const built = buildReelExportPlan(scene, spec, loaded.hierarchy, {
        preset: input.preset,
        quality: input.quality,
        width: input.width,
        height: input.height,
        fps: input.fps,
        camera: input.camera,
        background: sceneBg,
        actionClips
      });
      const id = `exp-${randomUUID().slice(0, 8)}`;
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      const startedAtMs = Date.now();
      const stamp = nowIso.replace(/[:.]/g, "-").slice(0, 19);
      const filename = `${scene}-${spec.name}-${built.preset}-${stamp}-${id.slice(-4)}.mp4`;
      const exportsDir = join3(dir, "reels", "exports");
      const outPath = join3(exportsDir, filename);
      const tmpOutPath = join3(exportsDir, `.tmp-${id}.mp4`);
      const tmpFramesDir = join3(exportsDir, `.tmp-${id}`);
      const renderDevice = input.renderDevice === "gpu" || input.renderDevice === "cpu" || input.renderDevice === "auto" ? input.renderDevice : this.cfg.renderDevice ?? "cpu";
      const job = {
        id,
        scene,
        reel: spec.name,
        status: "queued",
        preset: built.preset,
        quality: built.quality,
        width: built.width,
        height: built.height,
        fps: built.fps,
        durationS: spec.durationS,
        totalFrames: built.plan.frames.length,
        framesRendered: 0,
        framesEncoded: 0,
        progressPct: 0,
        renderFps: 0,
        etaMs: null,
        renderDevice,
        renderer: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        elapsedMs: 0,
        filename,
        outPath,
        downloadUrl: `/api/reel/export/download?id=${encodeURIComponent(id)}`
      };
      const abort = new AbortController();
      this.exportJobs.set(id, { job, abort, startedAtMs });
      this.activeExportId = id;
      this.latestExportId = id;
      reservedJobId = id;
      if (this.exportJobs.size > 16) {
        const oldest = this.exportJobs.keys().next().value;
        if (oldest && oldest !== this.activeExportId) this.exportJobs.delete(oldest);
      }
      this.recordActivity(
        "export",
        scene,
        spec.name,
        `exporting ${built.preset}/${built.quality} @ ${built.fps}fps (${renderDevice.toUpperCase()}, ${job.totalFrames}f)`
      );
      void (async () => {
        try {
          await mkdir2(exportsDir, { recursive: true });
          job.status = "rendering";
          job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          const renderFn = this.cfg.renderFramesFn ?? runBlenderRenderScript;
          const timeoutMs = Math.max(6e5, built.plan.frames.length * 1e4);
          const renderRes = await renderFn({
            glbPath: this.glbPath(scene),
            plan: built.plan,
            outDir: tmpFramesDir,
            pythonBin: this.effectivePythonBin(),
            scriptPath: this.cfg.renderScriptPath ?? defaultRenderScriptPath(),
            timeoutMs,
            renderDevice,
            signal: abort.signal,
            onProgress: (done, total, renderer) => {
              const elapsed = Math.max(1, Date.now() - startedAtMs);
              job.framesRendered = done;
              if (renderer && !job.renderer) job.renderer = renderer;
              job.progressPct = Math.min(85, Math.round(done / Math.max(1, total) * 85));
              job.elapsedMs = elapsed;
              if (done > 0) {
                const fpsMeasured = done / (elapsed / 1e3);
                job.renderFps = round1(fpsMeasured);
                const remaining = Math.max(0, total - done);
                job.etaMs = fpsMeasured > 0 ? Math.round(remaining / fpsMeasured * 1e3) : null;
              }
              job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
            }
          });
          if (renderRes.renderer && !job.renderer) {
            job.renderer = renderRes.renderer;
          }
          if (abort.signal.aborted || renderRes.stage === "cancelled") {
            job.status = "cancelled";
            job.error = "export cancelled";
            return;
          }
          if (!renderRes.ok) {
            job.status = "error";
            job.error = renderRes.error ?? "Blender frame render failed";
            return;
          }
          job.framesRendered = job.totalFrames;
          job.progressPct = 85;
          job.status = "encoding";
          job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          const encRes = await this.encoder.encodeFrames({
            framesDir: tmpFramesDir,
            framePattern: "frame-%05d.png",
            fps: built.fps,
            outPath: tmpOutPath,
            crf: input.crf,
            totalFrames: job.totalFrames,
            signal: abort.signal,
            onProgress: ({ frame, totalFrames }) => {
              job.framesEncoded = frame;
              const encRatio = totalFrames ? Math.min(1, frame / totalFrames) : 0.5;
              job.progressPct = Math.min(99, 85 + Math.round(encRatio * 14));
              job.elapsedMs = Date.now() - startedAtMs;
              job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
            }
          });
          if (abort.signal.aborted || encRes.cancelled) {
            await rm2(tmpOutPath, { force: true }).catch(() => void 0);
            job.status = "cancelled";
            job.error = "export cancelled";
            return;
          }
          if (!encRes.ok) {
            await rm2(tmpOutPath, { force: true }).catch(() => void 0);
            job.status = "error";
            job.error = encRes.error ?? "ffmpeg encode failed";
            return;
          }
          await rename2(tmpOutPath, outPath);
          await rm2(tmpFramesDir, { recursive: true, force: true }).catch(() => void 0);
          const jsonFilename = filename.replace(/\.mp4$/i, ".json");
          const srtFilename = filename.replace(/\.mp4$/i, ".srt");
          const jsonPath = join3(exportsDir, jsonFilename);
          const srtPath = join3(exportsDir, srtFilename);
          const sidecarJson = buildTextCardSidecarJson(scene, spec, {
            fps: built.fps,
            width: built.width,
            height: built.height,
            mp4Filename: filename,
            srtFilename
          });
          await writeFile2(jsonPath, JSON.stringify(sidecarJson, null, 2), "utf8");
          const sidecars = {
            cardCount: sidecarJson.cardCount,
            jsonFilename,
            jsonPath,
            jsonDownloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(jsonFilename)}`
          };
          if (sidecarJson.cards.length > 0) {
            await writeFile2(srtPath, formatTextCardsSrt(sidecarJson.cards), "utf8");
            sidecars.srtFilename = srtFilename;
            sidecars.srtPath = srtPath;
            sidecars.srtDownloadUrl = `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(srtFilename)}`;
          }
          job.status = "done";
          job.framesEncoded = job.totalFrames;
          job.progressPct = 100;
          job.etaMs = 0;
          job.bytes = encRes.bytes;
          job.sidecars = sidecars;
          job.elapsedMs = Date.now() - startedAtMs;
          job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          this.recordActivity(
            "export",
            scene,
            spec.name,
            `exported ${filename} (${Math.round((encRes.bytes ?? 0) / 1024)} KB${sidecarJson.cardCount > 0 ? ` + ${sidecarJson.cardCount} cards` : ""})`
          );
        } catch (err) {
          await rm2(tmpOutPath, { force: true }).catch(() => void 0);
          job.status = abort.signal.aborted ? "cancelled" : "error";
          job.error = err instanceof Error ? err.message : String(err);
        } finally {
          job.elapsedMs = Date.now() - startedAtMs;
          job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
          if (this.activeExportId === id) this.activeExportId = null;
          await rm2(tmpFramesDir, { recursive: true, force: true }).catch(() => void 0);
        }
      })();
      return { ok: true, job: { ...job } };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (!reservedJobId && this.activeExportId === "__reserving__") {
        this.activeExportId = null;
      }
    }
  }
  async getExportStatus(jobId) {
    const ffmpeg = await this.encoder.probe();
    const targetId = jobId?.trim() || this.activeExportId || this.latestExportId;
    if (!targetId) {
      return { ok: true, job: null, ffmpeg };
    }
    const entry = this.exportJobs.get(targetId);
    if (!entry) {
      return { ok: false, job: null, ffmpeg, error: `export job "${targetId}" not found` };
    }
    const liveElapsed = entry.job.status === "queued" || entry.job.status === "rendering" || entry.job.status === "encoding" ? Date.now() - entry.startedAtMs : entry.job.elapsedMs;
    return { ok: true, job: { ...entry.job, elapsedMs: liveElapsed }, ffmpeg };
  }
  cancelExport(jobId) {
    const targetId = jobId?.trim() || (this.activeExportId !== "__reserving__" ? this.activeExportId : null);
    if (!targetId) return { ok: false, error: "no active export job to cancel" };
    const entry = this.exportJobs.get(targetId);
    if (!entry) return { ok: false, error: `export job "${targetId}" not found` };
    if (entry.job.status === "done" || entry.job.status === "error" || entry.job.status === "cancelled") {
      return { ok: true, job: { ...entry.job } };
    }
    entry.abort.abort();
    entry.job.status = "cancelled";
    entry.job.error = "export cancelled";
    entry.job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    return { ok: true, job: { ...entry.job } };
  }
  async readExportFile(jobId) {
    const entry = this.exportJobs.get(jobId.trim());
    if (!entry || entry.job.status !== "done" || !entry.job.outPath || !entry.job.filename) {
      return null;
    }
    try {
      const bytes = await readFile2(entry.job.outPath);
      return { filename: entry.job.filename, bytes };
    } catch {
      return null;
    }
  }
  async listExports(explicitScene) {
    const scene = await this.resolveSceneName(explicitScene);
    const exportsDir = join3(this.sceneDir(scene), "reels", "exports");
    let entries;
    try {
      entries = await readdir2(exportsDir);
    } catch {
      return { ok: true, scene, exports: [] };
    }
    const entrySet = new Set(entries);
    const items = [];
    for (const filename of entries) {
      if (!filename.endsWith(".mp4") && !filename.endsWith(".webm")) continue;
      if (filename.startsWith(".")) continue;
      try {
        const st = await stat2(join3(exportsDir, filename));
        if (!st.isFile() || st.size <= 0) continue;
        const stem = filename.replace(/\.(mp4|webm)$/i, "");
        const jsonName = `${stem}.json`;
        const srtName = `${stem}.srt`;
        items.push({
          scene,
          filename,
          bytes: st.size,
          updatedAt: st.mtime.toISOString(),
          downloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(filename)}`,
          ...entrySet.has(jsonName) ? { jsonDownloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(jsonName)}` } : {},
          ...entrySet.has(srtName) ? { srtDownloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(srtName)}` } : {}
        });
      } catch {
      }
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { ok: true, scene, exports: items };
  }
  async readExportFileByName(explicitScene, filename) {
    const clean = filename.trim();
    if (!clean || clean.includes("/") || clean.includes("\\") || clean.startsWith(".")) return null;
    if (!/\.(mp4|webm|srt|json)$/i.test(clean)) return null;
    const scene = await this.resolveSceneName(explicitScene);
    const fullPath = join3(this.sceneDir(scene), "reels", "exports", clean);
    try {
      const bytes = await readFile2(fullPath);
      return { filename: clean, bytes };
    } catch {
      return null;
    }
  }
  async getTextCardSidecar(explicitScene, explicitReel, format = "json", fps) {
    const scene = await this.resolveSceneName(explicitScene);
    const spec = await this.reels.load(this.sceneDir(scene), explicitReel);
    const srtFilename = `${scene}-${spec.name}.srt`;
    const jsonFilename = `${scene}-${spec.name}.json`;
    const data = buildTextCardSidecarJson(scene, spec, {
      ...typeof fps === "number" && Number.isFinite(fps) ? { fps } : {},
      srtFilename
    });
    if (format === "srt") {
      return {
        scene,
        reel: spec.name,
        filename: srtFilename,
        contentType: "application/x-subrip; charset=utf-8",
        body: formatTextCardsSrt(data.cards),
        cardCount: data.cardCount
      };
    }
    return {
      scene,
      reel: spec.name,
      filename: jsonFilename,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(data, null, 2),
      cardCount: data.cardCount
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
var DEFAULT_VISION_PROVIDERS = ["llama-local", "akqui-litellm"];
var DEFAULT_MAX_VISUAL_PER_TURN = 4;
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
        return {
          allowed: false,
          reason: `model "${model}" does not declare image input`
        };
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
function buildToolDefs(service, ctx, visionProviders, maxVisualPerTurn, visionModels = []) {
  const wrap = async (run) => {
    try {
      return await run();
    } catch (err) {
      return { ok: false, error: msg(err) };
    }
  };
  const visualTurnCounts = /* @__PURE__ */ new Map();
  const sessionTurns = /* @__PURE__ */ new Map();
  attachSessionTurnTracker(ctx, sessionTurns);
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
      description: "Return the compact Director's Cast Sheet (<600 tokens) for the active (or named) scene's asset.glb: top-level actors, world bboxes (z-up mm), pivots, resolved Sand3D z-up s3d_joint tree (parent, pivot, axisVec, axisLabel, frameTiltDeg, range), IK/contact anchors, lights, and active reel cues summary. Pass `expand` to inspect sub-dolls inside one hero actor.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: "Optional reel name whose cues summary to include (defaults to active reel)." },
          expand: {
            type: "string",
            description: 'Optional actor name/path to expand into its direct sub-dolls (e.g. "orr_celestial_orrery_2").'
          },
          includeCues: {
            type: "boolean",
            description: "Include compact summary of current cues on the active/named reel (default true)."
          }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(async () => {
        const sheet = await service.cast(
          strOpt(args.scene),
          strOpt(args.expand),
          strOpt(args.reel),
          args.includeCues !== false
        );
        return { ok: true, ...sheet };
      })
    },
    {
      name: "reel_direct",
      description: 'Choreograph actors, lights, material overrides, and timed text cards on a named reel (default "idle"; e.g. "idle" for ambient loops, "trailer" for directed cuts) without rebuilding CAD. Call reel_api() for exact schemas. Supports: move (additive by/to OR absolute waypoints [[t,x,y,z,rz?],...] + footContact), spin, bob, orbit, scale, action, pose (keys [[t,deg],...] & wave sine/cosine/triangle), pose_frame (whole-body keyframes + handL/handR presets), hand_lock (2-bone Arm-IK + 3-DOF wrist lock), couple_orbit (coupled partner frame + active/passive handLink), swap, hide (unshow/show actors or parts whole-reel, by window t, targets[], or visKeys), material/wireframe (per-actor wireframe / bbox-cage material toggle with style, color, opacity, matKeys), text_card (or textCards[] for .srt/.json sidecar export), look_at, light_cue, attach. Pass cloneFrom to copy cues from another reel first.',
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
          safeFrame: {
            description: 'Optional dual-delivery safe-frame guide overlay ("9:16" shows center-third vertical Short crop in viewport & reel_preview; "off" or null disables).',
            oneOf: [
              { type: "string", enum: ["9:16", "off"] },
              { type: "boolean" },
              { type: "null" }
            ]
          },
          mode: { type: "string", enum: ["merge", "replace"], description: "Merge cues by id (default) or replace all cues." },
          removeIds: {
            type: "array",
            items: { type: "string" },
            description: 'Optional cue (or textCard) ids to remove when mode="merge".'
          },
          removeTextCardIds: {
            type: "array",
            items: { type: "string" },
            description: 'Optional textCard ids to remove when mode="merge".'
          },
          textCards: {
            type: "array",
            description: "Timed text cards ({ id, t?: [startS, endS], beats?: [b0, b1], text, role?, speaker?, position?, style? }) exported as .srt + .json sidecars alongside MP4.",
            items: { type: "object", additionalProperties: true }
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
          safeFrame: args.safeFrame === null ? null : normalizeSafeFrameMode(args.safeFrame),
          mode: args.mode === "replace" ? "replace" : "merge",
          removeIds: Array.isArray(args.removeIds) ? args.removeIds : void 0,
          removeTextCardIds: Array.isArray(args.removeTextCardIds) ? args.removeTextCardIds : void 0,
          textCards: Array.isArray(args.textCards) ? args.textCards : void 0,
          cues: Array.isArray(args.cues) ? args.cues : void 0
        })
      )
    },
    {
      name: "reel_camera",
      description: 'Author subject-relative camera shots and optional World Skydome background for Director Cut mode on a named reel. Specify subject (actor name, "__scene__", or [x,y,z] mm), move, framing, angle, azimuthDeg, elevationDeg, lensMm, and optional background preset/spec (pure World skydome in Three.js & Blender \u2014 never scene geometry).',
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
          background: {
            description: 'Optional World Skydome backdrop: preset string ("workshop_grid"|"golden_hour"|"daylight_sky"|"overcast_studio"|"twilight"|"night_stars"|"void_dark"), full { mode, showGrid?, sunElevationDeg?, sunAzimuthDeg?, turbidity?, topColor?, horizonColor?, bottomColor?, stars?, milkyWay?, starDensity?, clouds?, horizonSilhouette?, hdriPath?, rotationDeg?, strength? }, or null to clear override.',
            oneOf: [
              { type: "string", enum: [...REEL_BACKGROUND_PRESET_NAMES] },
              { type: "object", additionalProperties: true },
              { type: "null" }
            ]
          },
          backgroundScope: {
            type: "string",
            enum: ["reel", "scene"],
            description: '"reel" (default) sets skydome on this reel only; "scene" sets the default skydome for all reels in the scene.'
          },
          safeFrame: {
            description: 'Optional dual-delivery safe-frame guide overlay ("9:16" shows center-third vertical Short crop in viewport & reel_preview; "off" or null disables).',
            oneOf: [
              { type: "string", enum: ["9:16", "off"] },
              { type: "boolean" },
              { type: "null" }
            ]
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
          background: args.background === null ? null : typeof args.background === "string" || args.background && typeof args.background === "object" ? args.background : void 0,
          backgroundScope: args.backgroundScope === "scene" ? "scene" : "reel",
          safeFrame: args.safeFrame === null ? null : normalizeSafeFrameMode(args.safeFrame),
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
          sampleHz: { type: "number", description: "Sampling rate in Hz (default 10, range 2..20)." },
          probeTimes: {
            type: "array",
            items: { type: "number" },
            description: "Optional timestamps (s) for exact post-FK/IK numeric motion probe (<15 ms)."
          },
          probeNodes: {
            type: "array",
            items: { type: "string" },
            description: "Optional actor/joint/anchor names to probe (returns worldOriginMm, worldCenterMm, motionDeltaMm & pairwise distances)."
          }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(
        () => service.check(strOpt(args.scene), strOpt(args.reel), numOpt(args.sampleHz) ?? 10, {
          probeTimes: Array.isArray(args.probeTimes) ? args.probeTimes.filter((v) => typeof v === "number" && Number.isFinite(v)) : void 0,
          probeNodes: Array.isArray(args.probeNodes) ? args.probeNodes.filter((v) => typeof v === "string" && v.trim().length > 0) : void 0
        })
      )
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
      description: "Render a 2x2 animated contact sheet (up to 4 timestamps) via the live browser WebGL stage (<300 ms, 0 bytes disk growth, 1:1 viewport parity) or headless Blender fallback. On vision-capable local models, attaches the 2x2 sheet natively so you can visually verify poses, framing, and motion directly (capped to 1 shot per unchanged reel state).",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: "Optional reel name (defaults to active reel)." },
          times: {
            type: "array",
            items: { type: "number" },
            description: "Up to 4 timestamps in seconds to render into the 2x2 sheet (default: 4 evenly spread timestamps)."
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
          size: { type: "integer", description: "Per-tile render resolution in px (256..512, default 448 for 2x2 or 320 for 3x3/4x2)." },
          layout: {
            type: "string",
            enum: ["2x2", "3x3", "4x2"],
            description: 'Contact-sheet grid layout: "2x2" (default 4 frames), "4x2" (8-frame motion filmstrip), or "3x3" (9-frame motion filmstrip).'
          },
          safeFrame: {
            description: 'Overlay 9:16 center-third dual-delivery safe-frame guide lines on 16:9 preview tiles ("9:16" / true, or "off" / false; defaults to reel.safeFrame).',
            oneOf: [
              { type: "string", enum: ["9:16", "off"] },
              { type: "boolean" }
            ]
          },
          pilot: { type: "boolean", description: "Optional legacy external VLM critique (default false \u2014 native vision attaches the image directly)." },
          focus: { type: "string", description: "Optional focus hint when pilot: true." },
          source: {
            type: "string",
            enum: ["auto", "browser", "blender"],
            description: 'Snapshot source: "auto" (default: live browser WebGL canvas if open, else Blender), "browser", or "blender".'
          },
          force: { type: "boolean", description: "Bypass 1-shot-per-reel cap on an unchanged reel." }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderPreviewOutput
      },
      execute: (args, exec) => wrap(async () => {
        const wantPilot = args.pilot === true;
        const preGate = await resolveNativeVisionGate(
          ctx,
          exec,
          visionProviders,
          visualTurnCounts,
          maxVisualPerTurn,
          sessionTurns,
          visionModels
        );
        if (!wantPilot && (!preGate.allowed || !preGate.attachments)) {
          return {
            ok: true,
            skipped: true,
            visualAttached: false,
            visionBlockedReason: preGate.reason ?? "native vision unavailable"
          };
        }
        const report = await service.preview({
          scene: strOpt(args.scene),
          reel: strOpt(args.reel),
          times: numArrayOpt(args.times),
          layout: args.layout === "2x2" || args.layout === "3x3" || args.layout === "4x2" ? args.layout : void 0,
          camera: cameraOpt(args.camera),
          size: numOpt(args.size),
          safeFrame: normalizeSafeFrameMode(args.safeFrame),
          pilot: typeof args.pilot === "boolean" ? args.pilot : void 0,
          focus: strOpt(args.focus),
          source: args.source === "browser" || args.source === "blender" || args.source === "auto" ? args.source : void 0,
          force: typeof args.force === "boolean" ? args.force : void 0
        });
        const { imageDataUrl, ...clean } = report;
        if (!report.ok || report.skipped || !imageDataUrl) {
          return { ...clean, visualAttached: false };
        }
        const gate = preGate;
        if (!gate.allowed || !gate.attachments) {
          return {
            ...clean,
            visualAttached: false,
            visionBlockedReason: gate.reason ?? "native vision unavailable"
          };
        }
        const parsed = parseDataUrl(imageDataUrl);
        if (!parsed) {
          return { ...clean, visualAttached: false, visionBlockedReason: "invalid snapshot image encoding" };
        }
        try {
          const ref = await gate.attachments.saveImage({
            data: parsed.bytes,
            mediaType: parsed.mediaType,
            name: `${report.scene}-${report.reel}-preview.${parsed.mediaType === "image/png" ? "png" : "jpg"}`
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
            visionBlockedReason: `attachment save failed: ${msg(err)}`
          };
        }
      })
    },
    {
      name: "reel_export",
      description: 'Export a Director Cut MP4 video of a named reel via headless Blender EEVEE (including World Skydome & per-actor wireframe/bbox-cage overrides) + FFmpeg H.264, automatically writing text-card timing sidecars (.json wk.textcards.v1 + .srt when textCards / verb:"text_card" cues exist) alongside the MP4. Runs asynchronously: call with action="start" (default) to launch, action="status" to poll progress & get outPath/downloadUrl/sidecars, or action="cancel" to stop.',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: ["start", "status", "cancel"],
            description: 'Export lifecycle action: "start" (default), "status", or "cancel".'
          },
          jobId: { type: "string", description: 'Export job id for action="status" or action="cancel" (defaults to active/latest job).' },
          scene: { type: "string", description: "Optional scene name (defaults to active scene)." },
          reel: { type: "string", description: "Optional reel name (defaults to active reel)." },
          preset: {
            type: "string",
            enum: ["360p", "480p", "720p", "1080p", "square"],
            description: 'Resolution preset: "360p" (640x360), "480p" (854x480, fast CPU dailies), "720p" (1280x720, default), "1080p" (1920x1080), or "square" (720x720).'
          },
          quality: {
            type: "string",
            enum: ["draft", "standard", "cinema"],
            description: 'Render speed/quality: "draft" (8 EEVEE samples, 12fps default, fastest), "standard" (16 samples, raytracing off, default), or "cinema" (48 samples, full EEVEE).'
          },
          fps: { type: "integer", description: "Frames per second (6..60; defaults to reel.stepFps or 24; 15 for draft)." },
          camera: {
            type: "string",
            enum: ["director", "auto"],
            description: 'Camera mode: "director" (default when shots exist) or "auto".'
          },
          crf: { type: "integer", description: "H.264 CRF quality (14..32, lower=sharper, default 18)." },
          renderDevice: {
            type: "string",
            enum: ["cpu", "gpu", "auto"],
            description: 'Blender render device: "cpu" (default, GPU-safe when local LLMs use VRAM), "gpu" (hardware GPU, 20-50x faster for 720p/1080p/cinema when VRAM is free, e.g. with remote models), or "auto" (inherit host env).'
          }
        }
      },
      output: {
        schema: { type: "object", additionalProperties: true },
        render: renderJson
      },
      execute: (args) => wrap(async () => {
        const action = args.action === "status" || args.action === "cancel" ? args.action : "start";
        if (action === "status") {
          return service.getExportStatus(strOpt(args.jobId));
        }
        if (action === "cancel") {
          return service.cancelExport(strOpt(args.jobId));
        }
        const preset = args.preset === "360p" || args.preset === "480p" || args.preset === "1080p" || args.preset === "square" ? args.preset : "720p";
        const quality = args.quality === "draft" || args.quality === "cinema" ? args.quality : "standard";
        const renderDevice = args.renderDevice === "cpu" || args.renderDevice === "gpu" || args.renderDevice === "auto" ? args.renderDevice : void 0;
        return service.startExport({
          scene: strOpt(args.scene),
          reel: strOpt(args.reel),
          preset,
          quality,
          fps: numOpt(args.fps),
          camera: cameraOpt(args.camera),
          crf: numOpt(args.crf),
          renderDevice
        });
      })
    }
  ];
}
function apply(ctx, rawConfig) {
  const storeDir = resolve3(
    typeof rawConfig?.storeDir === "string" && rawConfig.storeDir.trim() ? rawConfig.storeDir.trim() : process.env.SPRUE_STORE_DIR?.trim() || join4(process.cwd(), ".dsh", "sprue")
  );
  const svcCfg = {
    storeDir,
    ...typeof rawConfig?.pythonBin === "string" && rawConfig.pythonBin.trim() ? { pythonBin: rawConfig.pythonBin.trim() } : {},
    ...typeof rawConfig?.ffmpegBin === "string" && rawConfig.ffmpegBin.trim() ? { ffmpegBin: rawConfig.ffmpegBin.trim() } : {},
    ...rawConfig?.videoEncoder && typeof rawConfig.videoEncoder === "object" ? { videoEncoder: rawConfig.videoEncoder } : {},
    ...typeof rawConfig?.renderScriptPath === "string" && rawConfig.renderScriptPath.trim() ? { renderScriptPath: rawConfig.renderScriptPath.trim() } : {},
    renderDevice: (() => {
      const raw = rawConfig?.renderDevice ?? process.env.REEL_RENDER_DEVICE ?? process.env.SPRUE_RENDER_DEVICE;
      return raw === "gpu" || raw === "auto" ? raw : "cpu";
    })(),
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
    "kitbox",
    (v) => Boolean(v && typeof v === "object"),
    (innerCtx, kitboxSvc) => {
      service.attachKitboxPeer(kitboxSvc);
      if (typeof innerCtx.effect === "function") {
        innerCtx.effect(() => () => service.attachKitboxPeer(null));
      }
    }
  );
  const visionProviders = Array.isArray(rawConfig?.visionProviders) ? rawConfig.visionProviders.filter((x) => typeof x === "string" && x.trim().length > 0) : [...DEFAULT_VISION_PROVIDERS];
  const visionModels = Array.isArray(rawConfig?.visionModels) ? rawConfig.visionModels.filter((x) => typeof x === "string" && x.trim().length > 0) : [];
  const maxVisualPerTurn = typeof rawConfig?.maxVisualPerTurn === "number" && Number.isFinite(rawConfig.maxVisualPerTurn) && rawConfig.maxVisualPerTurn >= 1 ? Math.trunc(rawConfig.maxVisualPerTurn) : DEFAULT_MAX_VISUAL_PER_TURN;
  withOptionalService(
    ctx,
    "tools",
    (v) => Boolean(v && typeof v.register === "function"),
    (innerCtx, tools) => {
      const defs = buildToolDefs(service, innerCtx, visionProviders, maxVisualPerTurn, visionModels);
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
  const pkgRoot = resolve3(dirname2(fileURLToPath2(import.meta.url)), "..");
  const playerJsPath = join4(pkgRoot, "lib", "player.js");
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
              if (q.get("client") === "live") {
                service.markBrowserHeartbeat(q.get("scene"));
              }
              const payload = await service.state(q.get("scene") ?? void 0, q.get("reel") ?? void 0);
              sendJson(res, 200, payload);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/snapshot/pending",
          handler: async (_req, res) => {
            const pending = service.getPendingSnapshot();
            sendJson(res, 200, { ok: true, pending });
          }
        },
        {
          path: "/api/reel/snapshot/submit",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req, 6 * 1024 * 1024);
              const id = strOpt(body.id);
              const images = Array.isArray(body.images) ? body.images : [];
              if (!id) return sendJson(res, 400, { ok: false, error: "missing snapshot id" });
              const accepted = service.submitBrowserSnapshot(id, images);
              sendJson(res, 200, { ok: true, accepted });
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) });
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
                safeFrame: body.safeFrame === null ? null : normalizeSafeFrameMode(body.safeFrame),
                mode: body.mode === "replace" ? "replace" : "merge",
                removeIds: Array.isArray(body.removeIds) ? body.removeIds : void 0,
                removeTextCardIds: Array.isArray(body.removeTextCardIds) ? body.removeTextCardIds : void 0,
                textCards: Array.isArray(body.textCards) ? body.textCards : void 0,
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
                background: body.background === null ? null : typeof body.background === "string" || body.background && typeof body.background === "object" ? body.background : void 0,
                backgroundScope: body.backgroundScope === "scene" ? "scene" : "reel",
                safeFrame: body.safeFrame === null ? null : normalizeSafeFrameMode(body.safeFrame),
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
          path: "/api/reel/background",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const rawBg = body.background === null ? null : typeof body.background === "string" || body.background && typeof body.background === "object" ? body.background : void 0;
              if (rawBg === void 0) {
                return sendJson(res, 400, { ok: false, error: "missing background preset or spec" });
              }
              const out = await service.setBackground({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                background: rawBg,
                scope: body.scope === "scene" ? "scene" : "reel"
              });
              sendJson(res, 200, out);
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/background/image",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const img = await service.readBackgroundImage(q.get("scene") ?? void 0, q.get("reel") ?? void 0);
              if (!img) {
                return sendJson(res, 404, { ok: false, error: "no 360\xB0 skydome image configured for this scene/reel" });
              }
              res.statusCode = 200;
              res.setHeader("cache-control", "no-store");
              res.setHeader("content-type", img.contentType);
              res.setHeader("content-length", img.buffer.length);
              res.end(img.buffer);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/background/upload",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req, 48 * 1024 * 1024);
              const filename = strOpt(body.filename) ?? "skydome.png";
              const dataBase64 = strOpt(body.dataBase64);
              if (!dataBase64) return sendJson(res, 400, { ok: false, error: "missing dataBase64" });
              const out = await service.uploadBackgroundImage({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                scope: body.scope === "reel" ? "reel" : "scene",
                filename,
                dataBase64,
                rotationDeg: numOpt(body.rotationDeg),
                strength: numOpt(body.strength)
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
                safeFrame: normalizeSafeFrameMode(body.safeFrame),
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
          path: "/api/reel/export",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const preset = body.preset === "360p" || body.preset === "480p" || body.preset === "1080p" || body.preset === "square" ? body.preset : "720p";
              const quality = body.quality === "draft" || body.quality === "cinema" ? body.quality : "standard";
              const renderDevice = body.renderDevice === "cpu" || body.renderDevice === "gpu" || body.renderDevice === "auto" ? body.renderDevice : void 0;
              const out = await service.startExport({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                preset,
                quality,
                width: numOpt(body.width),
                height: numOpt(body.height),
                fps: numOpt(body.fps),
                camera: cameraOpt(body.camera),
                crf: numOpt(body.crf),
                renderDevice
              });
              sendJson(res, out.ok ? 202 : 400, out);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/export/status",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const out = await service.getExportStatus(q.get("id") ?? void 0);
              sendJson(res, out.ok ? 200 : 404, out);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/export/cancel",
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req);
              const out = service.cancelExport(strOpt(body.id));
              sendJson(res, out.ok ? 200 : 400, out);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/exports",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const out = await service.listExports(q.get("scene") ?? void 0);
              sendJson(res, 200, out);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/export/download",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const id = q.get("id")?.trim();
              const filenameParam = q.get("file")?.trim();
              let file = null;
              if (id) {
                file = await service.readExportFile(id);
              } else if (filenameParam) {
                file = await service.readExportFileByName(q.get("scene") ?? void 0, filenameParam);
              } else {
                return sendJson(res, 400, { ok: false, error: "missing export job id or file parameter" });
              }
              if (!file) return sendJson(res, 404, { ok: false, error: "export file not found or not finished yet" });
              const total = file.bytes.byteLength;
              const inline = q.get("inline") === "1";
              const disp = inline ? "inline" : `attachment; filename="${file.filename.replace(/"/g, "")}"`;
              const contentType = file.filename.endsWith(".webm") ? "video/webm" : file.filename.endsWith(".srt") ? "application/x-subrip; charset=utf-8" : file.filename.endsWith(".json") ? "application/json; charset=utf-8" : "video/mp4";
              res.setHeader("cache-control", "no-store");
              res.setHeader("content-type", contentType);
              res.setHeader("accept-ranges", "bytes");
              res.setHeader("content-disposition", disp);
              const rangeHdr = typeof req.headers?.range === "string" ? req.headers.range : "";
              const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHdr.trim());
              if (m) {
                const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2] || 0));
                const end = m[2] && m[1] ? Math.min(total - 1, Number(m[2])) : total - 1;
                if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
                  res.statusCode = 416;
                  res.setHeader("content-range", `bytes */${total}`);
                  res.end();
                  return;
                }
                const slice = file.bytes.subarray(start, end + 1);
                res.statusCode = 206;
                res.setHeader("content-range", `bytes ${start}-${end}/${total}`);
                res.setHeader("content-length", slice.byteLength);
                res.end(slice);
                return;
              }
              res.statusCode = 200;
              res.setHeader("content-length", total);
              res.end(file.bytes);
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) });
            }
          }
        },
        {
          path: "/api/reel/sidecar",
          handler: async (req, res) => {
            try {
              const q = queryParams(req);
              const fmt = q.get("format")?.toLowerCase() === "srt" ? "srt" : "json";
              const fpsRaw = q.get("fps");
              const fps = fpsRaw ? Number(fpsRaw) : void 0;
              const out = await service.getTextCardSidecar(
                q.get("scene") ?? void 0,
                q.get("reel") ?? void 0,
                fmt,
                typeof fps === "number" && Number.isFinite(fps) ? fps : void 0
              );
              const buf = Buffer.from(out.body, "utf8");
              res.statusCode = 200;
              res.setHeader("cache-control", "no-store");
              res.setHeader("content-type", out.contentType);
              if (q.get("download") === "1") {
                res.setHeader("content-disposition", `attachment; filename="${out.filename.replace(/"/g, "")}"`);
              }
              res.setHeader("content-length", buf.byteLength);
              res.end(buf);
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
  BLENDER_CPU_SAFE_ENV,
  ReelService,
  apply,
  buildBlenderSpawnEnv,
  createFfmpegEncoder,
  encodeFrameSequence,
  inject,
  name,
  probeFfmpeg,
  resolveFfmpegBin,
  writeReelRenderPlanFiles
};
//# sourceMappingURL=index.js.map
