/**
 * dsh-reel shared types — wire contract between pure-Node core, host tools/routes,
 * the 'The Reel' right-sidebar tab, and the standalone /api/reel/player cinema view.
 *
 * Coordinate convention: all positions, sizes, and bounding boxes in reel JSON
 * and tool responses are Sand3D z-up millimetres. Angles are degrees; times are seconds.
 */

export const PLUGIN_NAME = 'dsh-reel'
export const PLUGIN_VERSION = '0.2.0'
export const DEFAULT_REEL_NAME = 'idle'
export const DEFAULT_DURATION_S = 12

export type Vec3 = [number, number, number]

export interface BboxMm {
  min: Vec3
  max: Vec3
}

export type AxisName = 'X' | 'Y' | 'Z'

export type SignedAxisName = AxisName | '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z'

export type AxisSpec = SignedAxisName | Vec3

export type EaseKind = 'linear' | 'in' | 'out' | 'in_out' | 'anticipate' | 'overshoot' | 'snap_settle'

export type InterpKind = 'catmull' | 'smoothstep' | 'linear'

export type WaveKind = 'sine' | 'cosine' | 'triangle'

export type WaypointAnchor = 'bottom' | 'center' | 'origin' | 'world'

/** Absolute waypoint: [tS, xMm, yMm, zMm] or [tS, xMm, yMm, zMm, rzDeg]. */
export type MoveWaypoint = [number, number, number, number] | [number, number, number, number, number]

/** Joint pose keyframe: [tS, angleDeg]. */
export type PoseKey = [number, number]

/** Replacement-animation swap keyframe: [tS, variantNameOrIndex]. */
export type SwapKey = [number, string | number]

export type SwapMode = 'exclusive' | 'cumulative'

export type HandPresetName = 'open' | 'relaxed' | 'cup' | 'hold' | 'fist'

export type HandLockMode =
  | 'palm_to_palm'
  | 'palm_to_target'
  | 'midpoint'
  | 'follow'
  | 'position'

/** Whole-body keyframe for pose_frame verb. */
export interface PoseFrameKeyframe {
  t?: number
  beats?: number
  joints?: Record<string, number>
  /** Semantic left-hand curl preset ('open'|'relaxed'|'cup'|'hold'|'fist'). */
  handL?: HandPresetName
  /** Semantic right-hand curl preset ('open'|'relaxed'|'cup'|'hold'|'fist'). */
  handR?: HandPresetName
  ease?: EaseKind
}

/** Optional partner hand-contact verification / active Arm-IK link on couple / couple_orbit cues. */
export interface HandLinkSpec {
  from: string
  to: string
  /** Max allowed world-space separation in mm before reel_check warns (default 140). */
  maxDriftMm?: number
  /** When true (or when `mode` is set), runs active 2-bone Arm-IK + 3-DOF wrist orientation lock. */
  active?: boolean
  mode?: HandLockMode
  handPose?: HandPresetName
  partnerHandPose?: HandPresetName
  blendS?: number
  offsetMm?: Vec3
  pole?: Vec3
}

export type ForwardAxis = '+Y' | '-Y' | '+X' | '-X'

export type ReelCueVerb =
  | 'spin'
  | 'bob'
  | 'orbit'
  | 'move'
  | 'turn'
  | 'scale'
  | 'action'
  | 'pose'
  | 'pose_frame'
  | 'couple'
  | 'couple_orbit'
  | 'hand_lock'
  | 'foot_lock'
  | 'swap'
  | 'hide'
  | 'material'
  | 'wireframe'
  | 'text_card'
  | 'look_at'
  | 'light_cue'
  | 'attach'
  | 'breathe'
  | 'express'
  | 'glow'

/** Semantic facial expression presets for `verb: "express"`. */
export type ExpressionPresetName =
  | 'deadpan'
  | 'skeptical'
  | 'weary'
  | 'surprised'
  | 'stern'
  | 'smirk'
  | 'blink'
  | 'squint'

/** Swappable Laika-style replacement mouth plate names for `verb: "express"`. */
export type MouthPlateName =
  | 'mouth_neutral'
  | 'mouth_frown'
  | 'mouth_smirk'
  | 'mouth_open_o'
  | 'mouth_clench'

/** Per-actor material / cage / emissive override style (P2 + Wave 9 glow). */
export type MaterialStyleName = 'solid' | 'wireframe' | 'bbox' | 'bbox_cage' | 'wireframe_bbox' | 'emissive'

export type NormalizedMaterialOverrideMode = 'wireframe' | 'bbox' | 'wireframe_bbox' | 'emissive'

export interface ActorMaterialOverride {
  mode: NormalizedMaterialOverrideMode
  /** Hex color for wireframe / bbox-cage / emissive glow (default '#58e6d9'). */
  color: string
  /** Line/material opacity (0.05..1, default 1). */
  opacity: number
  /** Optional strut / wireframe thickness in mm for Blender EEVEE export. */
  thicknessMm?: number
  /** Emissive glow strength for mode === 'emissive' (default 3.5). */
  intensity?: number
}

/** Dual-delivery safe-frame guide overlay mode (P1: 16:9 feature + 9:16 Short center-third crop). */
export type ReelSafeFrameMode = 'off' | '9:16'

/** Timed text card / caption entry exported as .srt and .json sidecars alongside MP4 (P3). */
export interface ReelTextCard {
  id: string
  /** Time window [startS, endS] in seconds (optional when `beats` is provided with `reel.bpm`). */
  t?: [number, number]
  /** Optional musical beat window [startBeat, endBeat] (converted to seconds when reel.bpm > 0). */
  beats?: [number, number]
  /** Display text (multi-line supported via \n). */
  text: string
  /** Optional semantic role (e.g. 'title', 'chapter', 'narration', 'dialogue', 'lower_third', 'hack_overlay'). */
  role?: string
  /** Optional speaker name. */
  speaker?: string
  /** Optional placement hint for Flimmerkiste NLE ingest. */
  position?: 'top' | 'center' | 'bottom' | 'lower_third' | 'safe_9x16'
  /** Optional style / template tag for Flimmerkiste. */
  style?: string
  muted?: boolean
  note?: string
}

/** Portable sealed motion clip wire payload (`wk.action.v1`) resolved from Kitbox vault.db. */
export interface ActionClipData {
  schema: 'wk.action.v1'
  slug: string
  rigFamily: string
  rigFingerprint: string | null
  clipSha256: string
  durationS: number
  channels: Record<string, Array<[number, number]>>
  roles?: Record<string, string>
}

export interface ReelDofSpec {
  /** Lens aperture f-number (0.7..32, e.g. 1.8 for shallow macro bokeh, 8 for deep tabletop). */
  fStop: number
  /** Focus target: 'subject' (default), an actor name, world [x,y,z] mm point, or explicit distance in mm. */
  focus?: 'subject' | string | Vec3 | number
  /** Virtual observer scale multiplier (default 1.0; e.g. 0.05 = 20x miniature/ant-scale observer). */
  observerScale?: number
  /** Sensor height in mm (default 24 = full-frame 35mm). */
  sensorHeightMm?: number
}

export interface ReelDofMetrics {
  fStop: number
  lensMm: number
  focusDistanceMm: number
  dofNearMm: number
  dofFarMm: number | null
  dofSpanMm: number | null
  hyperfocalMm: number
  circleOfConfusionMm: number
  observerScale: number
  regime: 'macro_miniature' | 'tabletop' | 'human' | 'monumental'
}

export interface LightFlickerSpec {
  amp: number
  periodS?: number
  periodBeats?: number
}

export interface ReelCue {
  id: string
  /** Primary target actor/joint/light name (optional on hand_lock when `from` is set). */
  target?: string
  verb: ReelCueVerb
  /** Time window [startS, endS] (defaults to [0, durationS]), or scalar tS for single-instant pose_frame keyframes. */
  t?: [number, number] | number
  /** Optional musical beat window [startBeat, endBeat] or scalar beat (converted to seconds when reel.bpm > 0). */
  beats?: [number, number] | number
  /** Optional musical period in beats (converted to periodS via reel.bpm for pose wave/pingPong, bob, light flicker). */
  periodBeats?: number
  muted?: boolean
  note?: string

  // spin / pose axis override (Sand3D z-up: 'X'|'Y'|'Z'|'+X'|'-Z' or unit [x,y,z])
  axis?: AxisSpec
  rpm?: number
  deg?: number
  /** Optional angular speed in deg/s (alternative to rpm; degPerS = rpm * 6). */
  degPerS?: number
  pivot?: 'center' | 'origin' | 'bottom' | Vec3
  gearRatio?: number
  follows?: string

  // bob / shared wave timing
  ampMm?: number
  periodS?: number
  pitchDeg?: number
  rollDeg?: number
  phase?: number

  // orbit
  around?: string | Vec3
  radiusMm?: number
  turns?: number
  bankDeg?: number
  faceMotion?: boolean
  heightOffsetMm?: number
  phaseDeg?: number

  // move / hand_lock shared target
  by?: Vec3
  /** Target world point [x,y,z] mm (move / hand_lock) OR target node/anchor name (hand_lock). */
  to?: Vec3 | string
  toward?: string
  stopDistanceMm?: number
  arcMm?: number
  groundClamp?: boolean
  /** Pin lowest foot/base strictly to floor Z=groundZ (defaults ON for ground-standing articulated dolls unless airborne=true). */
  footContact?: boolean
  /** Opt-out of automatic ground-pinning for deliberate jumps, flying, or swimming cues. */
  airborne?: boolean
  /** Counter-rotate hip yaw/roll when pelvis twists/sways so legs stay planted instead of swinging like a pendulum. */
  pelvisIsolate?: boolean
  /** Counter-rotate ankles so foot soles remain parallel to the ground plane during knee bends/dips. */
  flatFeet?: boolean
  /** Canonical rest facing direction of the doll in Sand3D XY plane (default '+Y'). */
  forwardAxis?: ForwardAxis
  /** Automatically compute right-handed Z-up yaw along the waypoint velocity vector (respects forwardAxis, default '+Y'). */
  autoYaw?: boolean
  /** In-place `turn` target: cardinal ('+Y'|'-Y'|'+X'|'-X'), another actor name, or world [x,y,z] mm. */
  face?: ForwardAxis | string | Vec3
  /** Explicit yaw delta/target in degrees for in-place `turn` around the actor's bottom bbox center. */
  rzDeg?: number
  /** Snap actor minZ to groundZ during `turn` (default true). */
  groundSnap?: boolean
  /** 2-bone Leg-IK stance mode for `foot_lock`: 'both' (default) | 'left' | 'right'. */
  stance?: 'both' | 'left' | 'right'
  /** Optional explicit world floor target [x,y,z] mm for left sole on `foot_lock` (defaults to current planted X/Y on groundZ). */
  footTargetL?: Vec3
  /** Optional explicit world floor target [x,y,z] mm for right sole on `foot_lock` (defaults to current planted X/Y on groundZ). */
  footTargetR?: Vec3
  /** Optional floor height override in mm for `foot_lock` / `turn` (defaults to scene groundZ). */
  groundZ?: number
  /** Absolute trajectory waypoints [[t, x, y, z, rz?], ...] in Sand3D world mm. */
  waypoints?: MoveWaypoint[]
  /** Reference point for absolute waypoints (default 'bottom' = [centerX, centerY, minZ]). */
  anchor?: WaypointAnchor
  /** Spline interpolation for waypoints/keys (default 'catmull' for ≥3 waypoints, 'smoothstep' otherwise). */
  interp?: InterpKind

  // pose (s3d_joint) & hand_lock
  joint?: string
  /** Start angle in deg (pose) OR source hand/grip node name (hand_lock, e.g. 'kai_grip_l'). */
  from?: number | string
  toDeg?: number
  pingPong?: boolean
  /** Piecewise keyframe array [[tS, deg], ...] — one cue drives a joint for the entire reel. */
  keys?: PoseKey[]
  /** Rhythmic oscillation mode ('sine' | 'cosine' | 'triangle') for waltz sway, breathing, footwork. */
  wave?: WaveKind
  ampDeg?: number
  offsetDeg?: number
  fadeInS?: number
  fadeOutS?: number

  // pose_frame (whole-body articulated preset)
  /** Optional alias for target actor name on pose_frame. */
  actor?: string
  /** Map of jointName (full or actor-scoped short name) -> angleDeg. */
  joints?: Record<string, number>
  /** Semantic left-hand curl preset on single-frame pose_frame ('open'|'relaxed'|'cup'|'hold'|'fist'). */
  handL?: HandPresetName
  /** Semantic right-hand curl preset on single-frame pose_frame ('open'|'relaxed'|'cup'|'hold'|'fist'). */
  handR?: HandPresetName
  /** Multi-timestamp whole-body keyframe sequence inside a single pose_frame cue. */
  frames?: PoseFrameKeyframe[]

  // couple / couple_orbit (coupled partner frame)
  /** Second partner actor name (paired with target). */
  partner?: string
  /** Optional [leader, follower] tuple (alternative to target + partner). */
  actors?: [string, string]
  /** Fixed world center [x, y, z] for couple spin when waypoints/around are omitted. */
  center?: Vec3
  /** Shared rotation rate (rpm) around couple virtual pivot. */
  spinRpm?: number
  /** Shared total rotation (deg) around couple virtual pivot over [t0, t1]. */
  spinDeg?: number
  spinAxis?: AxisName
  /** Explicit center-to-center distance between partners in mm (overrides keepOffset). */
  separationMm?: number
  /** Ballroom closed-hold right-hip lateral offset in mm (default 0). */
  lateralOffsetMm?: number
  /** Vertical lift of partner in mm (parabolic or eased over cue window). */
  liftMm?: number
  /** Supported dip pitch angle of partner in degrees. */
  dipDeg?: number
  /** Partner pitch angle in degrees (alias for dipDeg). */
  partnerPitchDeg?: number
  /** Orient partners to face each other when separationMm is set (default true). */
  faceEachOther?: boolean
  /** Allow intentional hand/body contact between coupled partners in reel_check (default true). */
  allowContact?: boolean
  /** Optional hand-link nodes verified (or actively Arm-IK locked) by dsh-reel. */
  handLink?: HandLinkSpec

  // hand_lock (active 2-bone Arm-IK + 3-DOF wrist orientation lock)
  /** Semantic hand preset applied smoothly during hand_lock ('open'|'relaxed'|'cup'|'hold'|'fist'). */
  handPose?: HandPresetName
  /** Optional separate hand preset for partner hand in partner-to-partner hand_lock (defaults to handPose). */
  partnerHandPose?: HandPresetName
  /** Smooth ease-in / ease-out blend duration at window edges in seconds (default 0.3). */
  blendS?: number
  /** Optional local offset [x, y, z] mm relative to `to` node/anchor on hand_lock. */
  offsetMm?: Vec3
  /** Optional world-space elbow pole direction hint [x, y, z] for Arm-IK. */
  pole?: Vec3
  /** Max allowed world-space grip separation in mm before reel_check warns on hand_lock (default 80). */
  maxDriftMm?: number

  // swap (Laika/stop-motion replacement animation — visibility toggle across sibling sub-dolls)
  /** Ordered list of sibling actor/sub-doll names to cycle or switch between. */
  variants?: string[]
  /** swap: 'exclusive'|'cumulative'; hand_lock: 'palm_to_palm'|'palm_to_target'|'midpoint'|'follow'|'position'. */
  mode?: SwapMode | HandLockMode | 'snap' | 'preserve'
  /** Flipbook rate in swaps/sec (defaults to reel.stepFps ?? 8 when swapKeys omitted). */
  fps?: number
  /** Seconds per variant step (alternative to fps). */
  stepS?: number
  /** Musical beats per variant step when reel.bpm > 0. */
  stepBeats?: number
  /** Loop cycling through variants (default true for 'exclusive', false for 'cumulative'). */
  loop?: boolean
  /** Explicit timestamped variant switches [[tS, variantNameOrIndex], ...]. */
  swapKeys?: SwapKey[]

  // hide (single-truth visibility toggle across Three.js, Blender export, camera occlusion & collision lint)
  /** Optional list of actor/part/joint names to hide or show in one cue (combines with `target`). */
  targets?: string[]
  /** hide: false (default) hides target(s) during [t0, t1]; true shows target(s) ONLY during [t0, t1] (or always if no window). */
  visible?: boolean
  /** Stepped visibility keyframes [[tS, boolean], ...] (true = visible, false = hidden). */
  visKeys?: Array<[number, boolean | number]>

  // material / wireframe (P2: per-actor wireframe / bbox-cage toggle for 4th-wall Wunderkammer hacks)
  /** Material render mode ('solid'|'wireframe'|'bbox'|'bbox_cage'|'wireframe_bbox') OR Flimmerkiste style tag on text_card. */
  style?: MaterialStyleName | string
  /** Opacity for wireframe / bbox-cage override (0.05..1, default 1.0). */
  opacity?: number
  /** Strut / wireframe thickness in mm for Blender EEVEE export (optional; auto-scaled by actor size if omitted). */
  thicknessMm?: number
  /** Stepped material keyframes [[tS, 'solid'|'wireframe'|'bbox'|'bbox_cage'|'wireframe_bbox'], ...]. */
  matKeys?: Array<[number, MaterialStyleName]>

  // text_card (P3: timed text-card cue alternative to top-level reel.textCards[])
  /** Text content for verb: "text_card" cues. */
  text?: string
  /** Semantic role for verb: "text_card" ('title'|'chapter'|'narration'|'dialogue'|'lower_third'|'hack_overlay'). */
  role?: string
  /** Optional speaker name for verb: "text_card". */
  speaker?: string
  /** Optional screen placement hint for Flimmerkiste NLE ingest. */
  position?: ReelTextCard['position']

  // look_at
  aimAt?: string | Vec3

  // light_cue
  intensity?: number | [number, number]
  color?: string | [string, string]
  flicker?: LightFlickerSpec

  // attach (Pass 3d post-FK/IK parent-anchor binding: pickup -> carry -> release)
  parent?: string
  keepOffset?: boolean
  /** Attach rotation offset [rx, ry, rz] in deg (used with mode: 'snap'). */
  rotDeg?: Vec3
  /** Optional world rest pose after tDrop for stateful pickup/carry/release attach cues. */
  restAt?: { pos: Vec3; rz?: number }

  // hand_lock / IK tabletop clearance
  /** Optional horizontal plane Z (mm) that wrists and elbows must stay above (e.g. desk top at 760 mm). */
  clearancePlaneZ?: number

  // natural movement primitives (additive layering, breathe living idle, overlapS stagger, seated grounding)
  /** Stack this cue additively on top of base stance/action cues (default true for joints). */
  additive?: boolean
  /** Living-idle mood for `verb: "breathe"` ('calm' | 'tense' | 'weary' | 'alert'). */
  mood?: 'calm' | 'tense' | 'weary' | 'alert'
  /** Enable deterministic 2-frame blinks on face eyelid joints during `verb: "breathe"` (default true). */
  autoBlink?: boolean
  /** Proximal -> distal joint follow-through stagger in seconds (e.g. 0.04..0.12 s) on pose_frame / hand_lock. */
  overlapS?: number
  /** Grounding mode: 'feet' (default standing), 'seat' (seat_anchor/pelvis Z lock), or 'off' (free/airborne). */
  groundMode?: 'feet' | 'seat' | 'off'
  /** Target seat height Z (mm) or [x, y, z] point for seated grounding (`groundMode: 'seat'`). */
  seatAt?: number | Vec3

  // express (stop-motion facial acting: brows, eyelids, gazeAt eye-leads-head, Laika mouth plates)
  /** Semantic expression preset ('deadpan'|'skeptical'|'weary'|'surprised'|'stern'|'smirk'|'blink'|'squint'). */
  preset?: ExpressionPresetName
  /** Alias for `preset` on `verb: "express"`. */
  expression?: ExpressionPresetName
  /** Explicit Laika replacement mouth plate ('mouth_neutral'|'mouth_frown'|'mouth_smirk'|'mouth_open_o'|'mouth_clench'). */
  mouth?: MouthPlateName
  /** Actor name or world [x,y,z] mm point for eye-leads-head gaze targeting. */
  gazeAt?: string | Vec3
  /** Eye-leads-head anticipation lead time in seconds (default 0.12 s). */
  eyeLeadS?: number
  /** Direct mechanical face joint overrides in degrees (merged on top of preset). */
  browL?: number
  browR?: number
  eyelidL?: number
  eyelidR?: number
  eyeYaw?: number
  eyePitch?: number

  // scale (uniform continuous observer/actor scale, propagated through 4x4 FK worldMatrix)
  /** Uniform scale target or [startScale, endScale] ramp (0.005..100). Also supports `from` + `toScale` or `keys: [[tS, s], ...]`. */
  scale?: number | [number, number]
  /** Optional explicit end scale when paired with numeric `from`. */
  toScale?: number

  // action (sealed wk.action.v1 Kitbox motion clip replay)
  /** Kitbox action clip slug (e.g. "shaolin_bow_stance"). */
  clip?: string
  /** Optional pinned immutable SHA-256 clip seal (zero shadow staleness). */
  clipSha256?: string
  /** Optional [startS, endS] trim window inside the source clip. */
  trim?: [number, number]
  /** Playback speed multiplier (default 1.0). */
  speed?: number
  /** Loop the clip when cue window exceeds clip duration (default false). */
  loopClip?: boolean
  /** Amplitude gain multiplier on clip angles (default 1.0). */
  gain?: number
  /** Optional clipChannel -> targetJoint rename map. */
  jointMap?: Record<string, string>

  // shared easing
  ease?: EaseKind
}

export type ShotMoveKind =
  | 'static'
  | 'establishing'
  | 'orbit'
  | 'dolly_in'
  | 'dolly_out'
  | 'crane_up'
  | 'crane_down'
  | 'track'
  | 'flythrough'

export type ShotFramingKind = 'extreme_wide' | 'wide' | 'medium' | 'closeup' | 'detail'

export type ShotAngleKind = 'eye_level' | 'low_hero' | 'high_34' | 'top_down' | 'over_shoulder'

export type TrackAnchorMode = 'root' | 'hips' | 'chest' | 'core' | 'bbox'

export interface ReelShot {
  id: string
  /** Time window [startS, endS] in seconds (optional when `beats` is provided with `reel.bpm`). */
  t?: [number, number]
  /** Optional musical beat window [startBeat, endBeat] (converted to seconds when reel.bpm > 0). */
  beats?: [number, number]
  move: ShotMoveKind
  /** Actor name, '__scene__' for whole diorama, or world point [x,y,z] mm. */
  subject: string | Vec3
  endSubject?: string | Vec3
  framing?: ShotFramingKind
  angle?: ShotAngleKind
  azimuthDeg?: number
  azimuthSpanDeg?: [number, number]
  elevationDeg?: number
  /** Scalar focal length in mm (12..200) OR [startMm, endMm] ramp (Vertigo / dolly-zoom). */
  lensMm?: number | [number, number]
  /** Optional actor name whose live 4x4 FK transform carries this camera in apparatus-local space. */
  attachTo?: string
  /** Optional deterministic thin-lens Depth of Field (Tiefenschärfe) spec (Blender EEVEE + opt-in WebGL Bokeh). */
  dof?: ReelDofSpec
  ease?: EaseKind
  waypoints?: Vec3[]
  /**
   * Decoupled subject framing mode (never uses descendant limb union except 'bbox'):
   * - 'root': tracks actor root worldOriginMm only (zero joint/breath/limb bleed).
   * - 'hips': tracks `cam_lock_hips` anchor or pelvis direct mesh/origin only.
   * - 'chest': tracks `cam_lock_chest` anchor or chest/torso direct mesh/origin only.
   * - 'core' (default): tracks stable core anchor direct mesh/origin + locked rest-pose radius.
   * - 'bbox': recomputes center & radius from the live animated subtree AABB every frame.
   */
  trackAnchor?: TrackAnchorMode
  /** Optional world-space [dx, dy, dz] mm offset added to the decoupled look-at target (e.g. [0, 0, 580] over hips to frame face cleanly). */
  aimOffsetMm?: Vec3
  /** Optional deterministic temporal damping constant in seconds (e.g. 0.25..0.5 s) for steadicam follow. */
  smoothS?: number
  /** Optional list of actor/prop names that must remain inside the active 9:16 safe-frame crop (checked by reel_check). */
  keepInFrame?: string[]
  /** Explicit subject framing radius in mm (overrides auto bbox/point fallback so closeups on [x,y,z] points are predictable). */
  subjectRadiusMm?: number
  /** Explicit tripod camera eye position [x, y, z] in Sand3D world mm (bypasses spherical distance math). */
  eye?: Vec3
  /** Explicit camera look-at target [x, y, z] in Sand3D world mm (overrides subject center). */
  target?: Vec3
  /** Explicit camera-to-target distance in mm (overrides framing/radius distance math). */
  distanceMm?: number
  /** Auto sightline-pullback mode: 'smooth' (default for auto-solved cameras), 'on', or 'off' (default when explicit eye/waypoints are supplied). */
  sightlineClearance?: 'smooth' | 'on' | 'off'
  muted?: boolean
  note?: string
}

export type ReelBackgroundMode = 'grid' | 'sky' | 'gradient' | 'solid' | 'hdri'

export type ReelHorizonSilhouette = 'none' | 'mountains' | 'hills' | 'observatory'

export type ReelBackgroundPreset =
  | 'workshop_grid'
  | 'golden_hour'
  | 'daylight_sky'
  | 'overcast_studio'
  | 'twilight'
  | 'night_stars'
  | 'void_dark'

/**
 * Pure World / Stage skydome backdrop (never scene geometry in asset.glb).
 * Rendered identically by Three.js ReelStage and headless Blender `scene.world`.
 */
export interface ReelBackgroundSpec {
  mode: ReelBackgroundMode
  preset?: ReelBackgroundPreset
  /** Show/hide the adaptive decade floor grid ("matrix grid"). Defaults to true only when mode === 'grid'. */
  showGrid?: boolean
  /** Physical sky sun elevation in degrees (-5..90, mode === 'sky'). */
  sunElevationDeg?: number
  /** Physical sky sun azimuth in degrees (0..360, mode === 'sky'). */
  sunAzimuthDeg?: number
  /** Atmospheric turbidity / haze (1..12, mode === 'sky'). */
  turbidity?: number
  /** World backdrop / IBL strength multiplier (0.1..4.0, default 1.0). */
  strength?: number
  /** Zenith hex color (mode === 'gradient' or 'solid'). */
  topColor?: string
  /** Horizon hex color (mode === 'gradient'). */
  horizonColor?: string
  /** Nadir / ground-bounce hex color (mode === 'gradient'). */
  bottomColor?: string
  /** Subtle procedural starfield in upper hemisphere (mode === 'gradient'). */
  stars?: boolean
  /** Procedural tilted Milky Way galactic band + nebula glow (mode === 'gradient'). */
  milkyWay?: boolean
  /** Starfield density multiplier (0.1..3.0, default 1.0). */
  starDensity?: number
  /** Soft procedural 360° cloud layer coverage (0..1, mode === 'sky' or 'gradient'). */
  clouds?: number
  /** Infinite 360° distant horizon silhouette ring painted at infinity (never scene geometry). */
  horizonSilhouette?: ReelHorizonSilhouette
  /** Optional equirectangular 360° HDRI/panorama file path on disk (mode === 'hdri'). */
  hdriPath?: string
  /** World Z-rotation in degrees (mode === 'hdri', 'sky', or 'gradient'). */
  rotationDeg?: number
}

export interface ReelSpec {
  version: 1
  name: string
  durationS: number
  loop: boolean
  /** Master stop-motion tick rate in fps (e.g. 12 = "on twos", 8, 6). Null/omitted = smooth 60 FPS. */
  stepFps?: number | null
  /** Optional master musical tempo (beats per minute) for beat-locked choreography & camera cuts. */
  bpm?: number | null
  /** Beats per musical bar (default 4; e.g. 3 for 3/4 waltz). */
  beatsPerBar?: number | null
  /** Optional deterministic per-tick stop-motion puppet position tremor in mm (default 0). */
  jitterMm?: number
  /** Optional deterministic per-tick stop-motion puppet rotation tremor in deg (default 0). */
  jitterDeg?: number
  /** Optional World/Stage skydome backdrop (overrides scene default when set). */
  background?: ReelBackgroundSpec
  /** Optional dual-delivery safe-frame guide overlay ('9:16' shows center-third vertical Short crop in viewport & reel_preview). */
  safeFrame?: ReelSafeFrameMode
  /** Optional timed text cards exported as .srt + wk.textcards.v1 .json sidecars alongside MP4. */
  textCards?: ReelTextCard[]
  cues: ReelCue[]
  shots: ReelShot[]
  updatedAt: string
}

export interface CastJoint {
  name: string
  node: string
  /** Full hierarchical path of the joint's GLB node (e.g. 'woman/torso/sh_l'). */
  nodePath?: string
  /** Direct parent GLB node path (null for top-level joint). */
  parentPath?: string | null
  /** Nearest ancestor joint name (or parent node name if no ancestor joint). */
  parent?: string | null
  /** Rest 3D Euclidean segment length in mm from parent joint to this joint (when parent joint exists). */
  segmentLenMm?: number
  /** Optional semantic IK role from s3d.joint(..., role="arm_l.shoulder" | "leg_l.knee" | ...). */
  role?: string | null
  kind: string | null
  /** Resolved axis in Sand3D z-up coordinates (unit vector or cardinal string). */
  axis: Vec3 | string | null
  /** Normalized Sand3D z-up world-space rotation axis unit vector. */
  axisVec?: Vec3
  /** Human-readable axis summary in Sand3D z-up (e.g. "+Z" or "15.0° from +Z"). */
  axisLabel?: string | null
  /** Rest tilt angle (deg) of this joint node's frame from identity, when >= 0.5°. */
  frameTiltDeg?: number
  range: [number, number] | null
  follows: string | null
  ratio: number | null
  positionMm: Vec3
}

export interface CastAnchor {
  name: string
  nodePath: string
  rootPath: string
  /** Optional semantic anchor role from s3d.anchor(..., role="hand_l.grip" | "foot_l.sole" | ...). */
  role: string | null
  positionMm: Vec3
  /** Optional rest palm/contact normal in Sand3D z-up coordinates. */
  normal?: Vec3 | null
}

export interface CastLight {
  name: string
  type: string | null
  powerLm: number | null
  intensityCd: number | null
  colorHex: string | null
  positionMm: Vec3
  occludedBy?: string | null
}

export interface CastActor {
  /** Hierarchical path or top-level GLB node name (e.g. 'orr_celestial_orrery_2' or 'orr_celestial_orrery_2/oc_gear_main'). */
  name: string
  /** Leaf/node name in glTF. */
  nodeName: string
  /** Number of descendant mesh parts collapsed into this actor. */
  meshCount: number
  /** Number of direct child sub-dolls available via expand. */
  childCount: number
  bboxMm: BboxMm
  centerMm: Vec3
  sizeMm: Vec3
  originMm: Vec3
  joints: string[]
  /** Per-actor subtree SHA-256 rig fingerprint (normalized across _2 / .001 duplicates). */
  rigFingerprint?: string | null
}

export interface CastCueSummary {
  id: string
  verb: ReelCueVerb
  target?: string
  joint?: string
  t?: [number, number] | number
  summary: string
}

export interface CastSheet {
  scene: string
  totalBboxMm: BboxMm | null
  totalMeshCount: number
  expanded?: string
  actors: CastActor[]
  lights: CastLight[]
  joints: CastJoint[]
  /** Compact scannable nested joint tree lines (`joint (parent) @ pivot · axis · range`). */
  jointTree?: string[]
  /** Deterministic SHA-256 rig topology fingerprint (matches Kitbox wk.action.v1 rigFingerprint). */
  rigFingerprint?: string | null
  /** Explicit IK/contact anchors (e.g. grip_l/r, sole_l/r, s3d_anchor extras) when present. */
  anchors?: CastAnchor[]
  /** Active reel summary & cues when requested via reel_cast(). */
  activeReel?: string
  cues?: CastCueSummary[]
}

export type LintSeverity = 'error' | 'warn'

export interface LintFinding {
  severity: LintSeverity
  kind:
    | 'collision'
    | 'ground_clamp'
    | 'foot_contact'
    | 'hand_drift'
    | 'camera_occlusion'
    | 'framing'
    | 'missing_target'
    | 'timing'
    | 'double_rotation'
    | 'unknown_field'
    | 'scale_ik_conflict'
    | 'action_seal'
    | 'action_rig'
    | 'optics'
    | 'wrong_facing'
    | 'export_budget'
  id: string
  tS: number
  message: string
  fix: string
}

export interface ReelShotTelemetry {
  id: string
  move: ShotMoveKind
  eyeMm: Vec3
  targetMm: Vec3
  distMm: number
  lensMm: number
  fillPct: number
  /** Vertical 9:16 center-third crop width at target depth in mm (when safeFrame === '9:16' or keepInFrame set). */
  cropWidth9x16Mm?: number
  /** Vertical 9:16 center-third crop height at target depth in mm (when safeFrame === '9:16' or keepInFrame set). */
  cropHeight9x16Mm?: number
  /** True when subject / all keepInFrame nodes fit inside the 9:16 vertical Short column at midpoint. */
  inSafe9x16?: boolean
  /** Names of keepInFrame / subject nodes clipped outside the 9:16 vertical Short column at midpoint. */
  clippedNodes9x16?: string[]
}

export interface DeadCueEntry {
  id: string
  verb: ReelCueVerb
  target?: string
  reason: string
}

export interface MotionProbeSample {
  tS: number
  worldOriginMm: Vec3
  worldCenterMm: Vec3
  visible: boolean
  rotationDeg: Vec3
}

export interface MotionProbeNodeReport {
  node: string
  path: string
  samples: MotionProbeSample[]
  motionDeltaMm: number
}

export interface MotionProbePairwiseReport {
  from: string
  to: string
  minDistMm: number
  maxDistMm: number
  distancesMm: Array<{ tS: number; distMm: number }>
}

export interface MotionProbeReport {
  times: number[]
  nodes: MotionProbeNodeReport[]
  pairwise?: MotionProbePairwiseReport[]
}

export interface IkResidualEntry {
  cueId: string
  maxErrorMm: number
  clamped: boolean
  targetReachMm: number
  maxReachMm: number
}

export interface ReelCheckReport {
  ok: boolean
  scene: string
  reel: string
  durationS: number
  sampleHz: number
  samples: number
  elapsedMs: number
  errorCount: number
  warnCount: number
  findings: LintFinding[]
  /** Cues targeting 0 nodes or producing 0.0 mm / 0.0° delta across the entire reel. */
  deadCues?: DeadCueEntry[]
  /** Per-cue Arm-IK residual error & reach clamping telemetry for `hand_lock` cues. */
  ikResiduals?: IkResidualEntry[]
  /** Optional post-FK/IK numeric motion probe at requested `probeTimes` / `probeNodes`. */
  motionProbe?: MotionProbeReport
  /** Deterministic thin-lens Depth-of-Field (Tiefenschärfe) metrics for shots declaring `dof`. */
  optics?: Array<{ shotId: string; tS: number } & ReelDofMetrics>
  /** Per-shot midpoint camera telemetry (eye, target, distance, lens, subject fill %) for text-only models. */
  shotTelemetry?: ReelShotTelemetry[]
}

export interface ReelPilotVerdict {
  verdict: 'forward' | 'revise' | 'reset'
  /** Non-blocking advisory signal ('ok' | 'note'): reel_check is the hard gate; human operator is the visual gate. */
  advisory?: 'ok' | 'note'
  poses?: string | null
  handContact?: string | null
  silhouette?: string | null
  framing?: string | null
  anomalies?: string[]
  notes?: string | null
}

export interface NativeImageRef {
  attachmentId: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  bytes: number
  width: number
  height: number
  name?: string
  originalDimensions?: { width: number; height: number }
}

export interface ReelPreviewReport {
  ok: boolean
  scene: string
  reel: string
  times: number[]
  /** Active dual-delivery safe-frame guide overlay applied to the preview sheet ('9:16' | 'off'). */
  safeFrame?: ReelSafeFrameMode
  /** 'browser_webgl' (zero disk writes, <400ms, 1:1 viewport parity) | 'blender' (fixed overwrite slots). */
  source?: 'browser_webgl' | 'blender'
  /** True when call was skipped by the 1-shot per-reel-state cap on an unchanged reel. */
  skipped?: boolean
  advisoryOnly?: boolean
  /** True when a native 2x2 contact sheet image block was attached directly for the calling model. */
  visualAttached?: boolean
  /** Explains why native image attachment was withheld (e.g. blocked provider or text-only model). */
  visionBlockedReason?: string | null
  diskBytesAdded?: number
  operatorGateHint?: string
  frames?: string[]
  contactSheet?: string | null
  /** Internal durable attachment ref rendered as a native image block by tool output.render. */
  image?: NativeImageRef
  /** Transient base64 data URL produced by service.preview() before host attachment commit (stripped from tool JSON). */
  imageDataUrl?: string | null
  pilot?: ReelPilotVerdict | null
  pilotError?: string | null
  usage?: unknown
  error?: string
  stage?: string
}

export type CameraMode = 'free' | 'director'

export type ReelPreviewLayout = '2x2' | '3x3' | '4x2'

export type ReelExportPreset = '360p' | '480p' | '720p' | '1080p' | 'square'

export type ReelExportQuality = 'draft' | 'standard' | 'cinema'

export type ReelRenderDevice = 'cpu' | 'gpu' | 'auto'

export type ReelExportStatus = 'queued' | 'rendering' | 'encoding' | 'done' | 'error' | 'cancelled'

export interface ReelExportJob {
  id: string
  scene: string
  reel: string
  status: ReelExportStatus
  preset: ReelExportPreset
  quality?: ReelExportQuality
  width: number
  height: number
  fps: number
  durationS: number
  totalFrames: number
  framesRendered: number
  framesEncoded: number
  progressPct: number
  /** Measured Blender frame render throughput (frames/sec) once >= 1 frame has finished. */
  renderFps?: number
  /** Estimated remaining wall time in milliseconds (null until first frame completes). */
  etaMs?: number | null
  /** Active Blender render device mode ('cpu' protects local LLM GPUs; 'gpu' uses hardware GPU). */
  renderDevice?: ReelRenderDevice
  /** OpenGL/GPU renderer string reported by Blender (e.g. 'NVIDIA GeForce RTX 4080 SUPER' or 'llvmpipe'). */
  renderer?: string | null
  createdAt: string
  updatedAt: string
  elapsedMs: number
  filename?: string
  outPath?: string
  bytes?: number
  downloadUrl?: string
  /** Text-card timing sidecars (.json always, .srt when cardCount > 0) written alongside the MP4. */
  sidecars?: ReelExportSidecars
  error?: string
}

export interface ReelExportSidecars {
  cardCount: number
  jsonFilename: string
  jsonPath: string
  jsonDownloadUrl: string
  srtFilename?: string
  srtPath?: string
  srtDownloadUrl?: string
}

export interface ReelActivityStamp {
  at: number
  kind: 'direct' | 'camera' | 'clone' | 'save' | 'delete' | 'active' | 'background' | 'export'
  scene: string
  reel: string
  summary: string
}

export interface ReelStatePayload {
  ok: boolean
  scene: string
  hasGlb: boolean
  buildStamp: string | null
  activeReel: string
  reels: Array<{
    name: string
    durationS: number
    loop: boolean
    cueCount: number
    shotCount: number
    updatedAt: string
  }>
  reel: ReelSpec
  /** Scene-wide default skydome backdrop inherited by reels without their own background override. */
  sceneBackground?: ReelBackgroundSpec | null
  /** Effective resolved skydome backdrop for the active reel (reel.background ?? sceneBackground ?? workshop_grid). */
  effectiveBackground?: ReelBackgroundSpec
  cast: CastSheet | null
  /** Sealed wk.action.v1 clips referenced by the active reel (for 60 FPS browser playback). */
  actionClips?: Record<string, ActionClipData>
  lastActivity?: ReelActivityStamp | null
  error?: string
}

/** Normalize -0 → +0 and clamp non-finite NaN/Infinity → 0 so every serialized number passes lossless-JSON checks. */
export function nz(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0
  return v
}

export function round1(v: number): number {
  if (!Number.isFinite(v)) return 0
  return nz(Math.round(v * 10) / 10)
}

export function round3(v: number): number {
  if (!Number.isFinite(v)) return 0
  return nz(Math.round(v * 1000) / 1000)
}
