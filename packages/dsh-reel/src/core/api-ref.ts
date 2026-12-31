/**
 * On-demand dsh-reel API reference (mirroring sprue_api — zero base prompt bloat).
 *
 * Eliminates blind reel_check probing by documenting exact verb schemas, units,
 * additive vs. absolute semantics, keyframe tracks, partner coupling, camera
 * presets, skeleton-aware linting, cloning, and visual contact-sheet preview.
 */

export const REEL_API_TOPICS = [
  'all',
  'verbs',
  'keyframes',
  'hands',
  'couple',
  'stopmotion',
  'camera',
  'joints',
  'preview',
  'gotchas',
] as const

export type ReelApiTopic = (typeof REEL_API_TOPICS)[number]

export interface ReelApiRef {
  ok: true
  reelVersion: string
  topic: ReelApiTopic
  availableTopics: readonly ReelApiTopic[]
  reference: string
}

const SECTIONS: Record<Exclude<ReelApiTopic, 'all'>, string> = {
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
- hide (visibility toggle — works in Three.js, Blender export, occlusion & collision lint): { target?, targets?: ["a","b"], verb: "hide", t?: [t0,t1] | tStartS, visible?: boolean, visKeys?: [[tS, true|false], ...] }.
  - Default (no visible/visKeys): hides target(s) during [t0, t1] (whole reel if t omitted; scalar t hides from t onward).
  - visible: true with t: [t0, t1] shows target(s) ONLY during [t0, t1] (appear on cue).
  - visKeys: [[0, false], [10, true], [25, false]] for stepped visibility timelines.
- material (alias: wireframe — per-actor wireframe / bbox-cage material toggle across Three.js & Blender EEVEE): { target?, targets?: ["a","b"], verb: "material"|"wireframe", style?: "wireframe"|"bbox"|"wireframe_bbox"|"solid", color?: "#58e6d9", opacity?: 0.05..1, thicknessMm?, t?: [t0,t1]|tStartS, beats?, matKeys?: [[tS, "solid"|"wireframe"|"bbox"|"wireframe_bbox"], ...] }.
  - Ideal for 4th-wall Wunderkammer hacks alongside background: "workshop_grid" + verb: "hide".
  - style: "bbox" (alias "bbox_cage") replaces the solid mesh with a crisp 12-edge live bounding-box cage; "wireframe_bbox" shows both.
- text_card (or top-level textCards[] on reel_direct): { id, verb: "text_card", t?: [t0,t1], beats?, text, role?, speaker?, position?: "top"|"center"|"bottom"|"lower_third"|"safe_9x16", style? }. Automatically exported to .srt + wk.textcards.v1 .json sidecars alongside every MP4!
- look_at: { aimAt: actor|[x,y,z] } — continuously aims target toward aimAt's live evaluated world center.
- light_cue: { target: lightName, intensity?: number|[start,end], color?: '#rrggbb'|['#a','#b'], flicker?: { amp, periodS }, ease? }
- attach: { target: childActor, parent: parentActor, t?: [t0, t1] } — full rigid parent-child lock (inherits parent translation AND rotation around parent pivot).`,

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
- anchor: 'bottom' (default: [centerX, centerY, minZ] — so z=0 sits squarely on floor!), 'origin' (unwraps single-child zero-translation wrappers to true baked originMm), 'center' (node centerMm), or 'world' (raw [0,0,0]-relative translation).
- interp: 'catmull' (default for ≥3 points — smooth curved circles/arcs), 'smoothstep', or 'linear'.
- ease: 'linear' | 'in' | 'out' | 'in_out' | 'anticipate' | 'overshoot' | 'snap_settle' (stop-motion curves!).
- rzDeg interpolates continuously (0 → 360 → 720 spins cleanly without wrap-around snaps).

Wave 9 Natural Acting & Emissive Verbs:
- verb: "attach" (Pass 3d post-FK & post-IK): { target: "teacup", parent: "hum_grip_r", mode: "snap"|"preserve", offsetMm?: [dx,dy,dz], rotDeg?: [rx,ry,rz], t: [tPick, tDrop], restAt?: { pos: [x,y,z], rz? } } — 0.0 mm drift pickup -> carry -> drop!
- verb: "breathe" (Living Idle): { target, mood?: "calm"|"tense"|"weary"|"alert", intensity?: 1.0, autoBlink?: true, groundMode?: "feet"|"seat"|"off", seatAt?: zMm } — deterministic phase-offset chest/waist breath, head micro-drift, finger flutter & 2-frame blinks.
- verb: "express" (Facial Acting): { target, preset?: "deadpan"|"skeptical"|"weary"|"surprised"|"stern"|"smirk"|"blink"|"squint", mouth?: "mouth_neutral"|"mouth_frown"|"mouth_smirk"|"mouth_open_o"|"mouth_clench", gazeAt?: actor|[x,y,z], eyeLeadS?: 0.12, browL/R, eyelidL/R, eyeYaw/Pitch } — drives mechanical face joints + Laika mouth plates (graceful no-op on doll_v1_2).
- verb: "glow" (Emissive Beat): { target, targets?, color: "#ff2b2b"|[c0,c1], intensity: 4.5|[i0,i1], t: [t0,t1], flicker? } — 1:1 emissive glow across Three.js WebGL & Blender EEVEE (also via verb: "material", style: "emissive").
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
- Semantic hand presets: add handL / handR ("open" | "relaxed" | "cup" | "hold" | "fist") on any frame or single-frame pose_frame — explicit entries in joints override individual finger/thumb curls.
- You may also author separate scalar-t cues: { id: "dip", verb: "pose_frame", target: "woman", t: 38.0, handL: "hold", joints: { ... } } — cues on the same actor auto-interpolate in time!`,

  hands: `## Semantic Hand Presets, 2-Bone Arm-IK & 3-DOF Wrist Lock (hand_lock)
Effortless articulated hands & partner holds with zero manual trigonometry or per-finger keyframes (designed for doll_v1_2_human_rig & any role-tagged rig):

1. Semantic Hand Presets on pose_frame (handL / handR):
\`\`\`json
{ "t": 7.5, "handL": "hold", "handR": "cup", "joints": { "waist_pitch": 6 } }
\`\`\`
Preset table (auto-maps to fingers_{l,r}_curl & thumb_{l,r}_curl; explicit joints override):
- "open"    → fingers_curl: -12°, thumb_curl: -8°  (lyrical / ballet)
- "relaxed" → fingers_curl:  22°, thumb_curl: 15°  (natural idle)
- "cup"     → fingers_curl:  48°, thumb_curl: 32°  (partner waist / back hold)
- "hold"    → fingers_curl:  65°, thumb_curl: 48°  (clasped partner hand)
- "fist"    → fingers_curl:  98°, thumb_curl: 72°  (karate / tight prop grip)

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
  - waypoints: [[t, x, y, z, rzDeg?], ...] — couple virtual pivot travels along absolute spline & rotates by rzDeg!
  - around: [x,y,z]|actor, radiusMm, turns, phaseDeg — couple orbits around floor center while turning!
  - center: [x,y,z] — fixed virtual center (defaults to midpoint of the two partners at t0).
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
  - handLink: { from: "man_hand_l", to: "woman_hand_r", maxDriftMm: 120 } — reel_check measures real world hand distance across the window and flags hand_drift if they separate!`,

  stopmotion: `## Stop-Motion Master Tick (stepFps), Musical Beat Sync (bpm) & Replacement swap
Give any diorama tactile claymation / Laika / model-kit stop-motion feel with 100% atomic tick sync across actors, joints, swaps, lights, and cameras:

1. Master Stop-Motion Tick on reel_direct:
   - stepFps: 12 ("on twos", classic Wallace & Gromit / Fantastic Mr. Fox), 8, 6, or 24; omit or set 0/null for smooth 60 FPS.
   - All actors, joints, cameras, lights, and swap frames quantize to the EXACT same tick (tTick = floor(tS * stepFps) / stepFps) using discrete stepped holds (zero sub-frame slerp drift!).
   - Optional handmade puppet micro-life: jitterMm (e.g. 1.2) and jitterDeg (e.g. 0.4) — deterministic per (actor, tickIndex) so playback, reel_check, and Blender reel_preview match 1:1.

2. Musical / Clockwork Beat Sync:
   - Set bpm (e.g. 120 → 0.5 s/beat) and beatsPerBar (e.g. 3 for 3/4 waltz, 4 for march) on reel_direct.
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

  camera: `## reel_camera — Subject-Relative Cinematography
Specify shots: [{ id, t: [startS, endS], move, subject, ... }] (mode="merge" default, or "replace").
- subject: actor name, "__scene__" (whole diorama), or world [x, y, z] mm. Optional endSubject pans/tracks from subject → endSubject.
- trackAnchor: 'root' (actor root worldOriginMm only — ZERO breath/limb bleed!) | 'hips' (cam_lock_hips / pelvis direct mesh/origin) | 'chest' (cam_lock_chest / chest direct mesh/origin) | 'core' (DEFAULT — direct mesh/origin only, never descendant union bbox!) | 'bbox' (live dynamic AABB).
- aimOffsetMm: [dx, dy, dz] offsets the look-at target from the decoupled anchor (e.g. trackAnchor: "hips", aimOffsetMm: [0, 0, 580] frames the face with 0.0 mm breath jiggle).
- smoothS: optional deterministic temporal damping (e.g. 0.25..0.5 s) for human-like steadicam follow.
- sightlineClearance: defaults to 'off' whenever explicit eye or flythrough waypoints are supplied (zero-surprise tripod!); defaults to 'smooth' (Gaussian-damped pullback, no 1-frame snap wiggles) on auto-solved moving cameras.
- keepInFrame: optional [actorOrProp, ...] checked by reel_check against the 9:16 vertical safe-frame crop (cropWidth9x16Mm, cropHeight9x16Mm, inSafe9x16, clippedNodes9x16).
- move: 'static' | 'establishing' | 'orbit' | 'dolly_in' | 'dolly_out' | 'crane_up' | 'crane_down' | 'track' | 'flythrough' (with waypoints: [[x,y,z], ...]).
- framing: 'extreme_wide' (3.3×) | 'wide' (2.35×) | 'medium' (1.65×) | 'closeup' (1.08×) | 'detail' (0.68×).
- angle: 'eye_level' (+9°) | 'low_hero' (-5°) | 'high_34' (+32°) | 'top_down' (+74°) | 'over_shoulder' (+14°).
- Exact spherical overrides:
  - azimuthDeg: horizontal angle in Sand3D XY plane (0° = +X, 90° = +Y, 180° = -X, -90° = -Y). Default 35°.
  - azimuthSpanDeg: [startAzDeg, endAzDeg] for 'orbit' and 'establishing'.
  - elevationDeg: vertical angle above XY plane in degrees (overrides angle preset).
  - lensMm: 35mm full-frame focal length (default 35; 24 wide, 50 portrait, 85 tight), OR [startMm, endMm] focal-length ramp (Vertigo / dolly-zoom).
  - attachTo: actor name whose live 4x4 FK worldMatrix carries the camera rigidly (e.g. mounted on a ship bow or carriage).
  - dof: { fStop: 0.7..32, focus?: "subject" | actorName | [x,y,z] | distMm, observerScale?: 1.0, sensorHeightMm?: 24 } — deterministic thin-lens Tiefenschärfe (Blender EEVEE DoF + reel_check optics telemetry).
  - flythrough: pass waypoints: [[x,y,z], ...] (≥3 waypoints interpolate smoothly via Catmull-Rom spline!).
- Additional verbs:
  - verb: "scale" — uniform actor scaling (scale: target | [s0, s1], from + toScale, or keys: [[t, s], ...], propagated through 4x4 FK worldMatrix; avoid overlapping active IK).
  - verb: "action" — replay a sealed wk.action.v1 motion clip from Kitbox vault.db ({ verb: "action", target, clip: "<slug>", clipSha256?, trim?: [t0, t1], speed?, loopClip?, gain?, jointMap? }). reel_check verifies clipSha256 & rigFingerprint!
- Auto-clearance: nudges camera out of solid obstacles, keeps eye above groundZ + 25 mm, AND pulls eye inward along the sightline whenever a roof, wall, or frame bar slices between camera and subject.
- Filmmaker Craft Rules (learned from live dogfood):
  1. Prefer crisp 2–4 s closeups & mediums from multiple angles over long wandering camera drives — let the SUBJECT move while the camera holds steady or dollies gently.
  2. Puppenhaus / Diorama-Podest Rule: in enclosed interiors/streets, keep camera distance proportional to open air (tighter framing + 38–50 mm lens) instead of pulling back through walls/roofs.
- World Skydome / Background (pure World shader in Blender & Three.js — NEVER add a dome/box mesh to Sand3D!):
  - Pass background on reel_camera (e.g. background: "golden_hour" or full spec) + optional backgroundScope: "scene" (applies to ALL reels in the scene) | "reel" (default).
  - Presets: "workshop_grid" (matrix floor grid), "golden_hour" (warm Nishita sky + clouds), "daylight_sky" (crisp Nishita sky + clouds), "overcast_studio" (soft matte dome), "twilight" (indigo/amber dusk + stars + mountain horizon), "night_stars" (midnight starfield + Milky Way band), "void_dark" (clean dark cinema void).
  - Custom spec: { mode: "sky"|"gradient"|"solid"|"grid"|"hdri", showGrid?, sunElevationDeg?, sunAzimuthDeg?, turbidity?, topColor?, horizonColor?, bottomColor?, stars?, milkyWay?, starDensity?, clouds?, horizonSilhouette?: "none"|"mountains"|"hills"|"observatory", hdriPath?, rotationDeg?, strength? }.`,

  joints: `## Articulated Skeletons, FK Propagation & Foot Contact
- Call reel_cast() first to see top-level actors (with originMm, centerMm, per-actor rigFingerprint), lights, the resolved Sand3D z-up jointTree (parent, segmentLenMm, pivot mm, axisLabel, unit axisVec, frameTiltDeg, range), and current active reel cues. Pass expand: "actorName" to inspect sub-dolls.
- Rotated-rig Arm-IK: hand_lock solves tilted world axes on staged dolls (rz=35°/125°/180°) via exact axisVec + axisRotations, supports clearancePlaneZ (tabletop clearance for wrists & elbows), and reports ikResiduals[] in reel_check!
- Seated Grounding: pass groundMode: "seat", seatAt: 500 (or groundMode: "off") to seat dolls via seat_anchor / pelvis cleanly with zero "feet float" warnings.
- pose target can be EITHER the joint's GLB node name/path OR the s3d_joint name directly.
- Axis & sign (100% Sand3D z-up): dsh-reel automatically converts glTF y-up s3d_joint.axis into Sand3D z-up world vectors and rotates around arbitrary inclined/tilted axes via exact axis-angle kinematics (so inclined joints like rx=15° work automatically!). You can also override axis on pose/spin with 'X'|'Y'|'Z'|'+X'|'-Z' or a Sand3D unit [x,y,z] vector. Joint range [minDeg, maxDeg] is enforced automatically.
- Full Forward Kinematics (FK): parent move/spin/couple transforms propagate down the entire joint chain (torso → shoulder → elbow → hand, hip → knee → foot) in BOTH playback AND reel_check!
- Sibling joints on the same body (same root actor) and compressed __static_merged_* static buckets NEVER trigger collision spam in reel_check.
- Grounding & Gravity:
  - Smart Default Grounding applies ONLY to humanoid/biped actors with foot/leg nodes (mechanical rigs like gears, clocks, and orreries are excluded automatically). Pass airborne: true for deliberate jumps, flights, or swimming.
  - pelvisIsolate: true on pose_frame/couple_orbit auto-counter-rotates hip yaw/roll when pelvis twists/sways so legs stay planted.
  - flatFeet: true counter-rotates ankles so soles remain flat against z=groundZ.
  - verb: "foot_lock" runs analytical 2-bone Leg-IK (hip→knee→ankle→sole) to lock left/right/both soles onto world floor targets during kneels, squats, and grooves!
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
   - Use ONE move cue with waypoints: [[t, x, y, z, rz?], ...] for absolute floor paths — zero manual delta math!
3. Floor height & facing: default waypoint anchor is 'bottom' (z=0 = feet on floor); pass forwardAxis ('+Y' default) if a fish/vehicle was sculpted facing '+X' or '-Y'; use verb: "turn" for clean in-place rotations.
4. Do NOT duplicate cues between "trailer" and "idle": author once, then call reel_clone({ from: "trailer", to: "idle", includeShots: false, loop: true }).
5. Export & Scene Budget (works fast on every GPU/CPU): keep <= 6 punctual lights per set (use verb: "glow" on emissive meshes for beacons/taillights/LEDs/bulbs), run sprue_compress(action="apply") when mesh count > 1,200, prefer quality="standard" (16 spp) for fast crisp 1080p MP4s, and leave jitterMm/jitterDeg off by default unless stop-motion puppet shake is explicitly requested.
6. Fast Workflow: reel_api() → reel_cast() → reel_direct() + reel_camera() → reel_check({ probeTimes?, probeNodes? }) (10 ms deterministic gate with deadCues[], ikResiduals[], shotTelemetry 9:16 crop & numeric motionProbe) → reel_preview() (native 2x2 contact sheet when visual confirmation helps) → present the live 60 FPS stage to the human operator!`,
}

export function getReelApiRef(topic?: string): ReelApiRef {
  const key = (topic ?? 'all').trim().toLowerCase() as ReelApiTopic
  const valid: ReelApiTopic = (REEL_API_TOPICS as readonly string[]).includes(key) ? key : 'all'
  const reference =
    valid === 'all'
      ? (Object.values(SECTIONS) as string[]).join('\n\n')
      : SECTIONS[valid]
  return {
    ok: true,
    reelVersion: '0.2.0',
    topic: valid,
    availableTopics: REEL_API_TOPICS,
    reference,
  }
}
