/**
 * Pure deterministic kinematics for dsh-reel (Sand3D z-up millimetres).
 *
 * Shared by the 10 ms Node linter (reel_check), the headless Blender preview
 * renderer (reel_preview), and the browser Three.js player (ReelStage) so
 * collision checks, contact sheets, and 60 FPS playback agree 1:1.
 *
 * v0.2 upgrades:
 * - Full top-down Forward Kinematics (FK) 4x4 matrix propagation from root actors
 *   down through s3d_joint child chains (zero ghost collisions at rest poses).
 * - Absolute spline `move.waypoints` ([[t, x, y, z, rz?], ...], Catmull-Rom / smoothstep / linear).
 * - `pose` keyframe arrays (`keys: [[t, deg], ...]`) & rhythmic `wave` oscillation (sine/cosine/triangle).
 * - Whole-body `pose_frame` presets (`frames` array or grouped scalar/window cues).
 * - Coupled partner frame (`couple_orbit` / `couple`) with shared moving/spinning virtual pivot,
 *   supported lifts/dips, and hand-link metadata.
 * - Full rigid `attach` (translation + rotation around parent pivot).
 * - Ground-clamp & active `footContact` floor-pinning across articulated subtrees.
 */
import {
  nz,
  type ActionClipData,
  type ActorMaterialOverride,
  type AxisName,
  type AxisSpec,
  type BboxMm,
  type CastJoint,
  type EaseKind,
  type ForwardAxis,
  type HandLinkSpec,
  type HandLockMode,
  type HandPresetName,
  type InterpKind,
  type MoveWaypoint,
  type NormalizedMaterialOverrideMode,
  type PoseFrameKeyframe,
  type PoseKey,
  type ReelCue,
  type ReelSpec,
  type Vec3,
  type WaveKind,
  type WaypointAnchor,
} from '../shared/types.ts'
import type { ParsedActorNode, ParsedGlbHierarchy } from './cast.ts'
import {
  discoverArmChain,
  expandPoseFrameJoints,
  solveFootLock,
  solveHandLock,
  type ArmIkPoseAccess,
} from './ik.ts'

export type Mat4 = number[]

export interface ActorPose {
  name: string
  /** Top-level root actor path (for intra-character collision skipping). */
  rootPath: string
  /** Local translation offset in Sand3D z-up mm relative to rest pose. */
  offsetMm: Vec3
  /** Local Euler rotation in degrees around [X, Y, Z] (Sand3D z-up) about pivotMm. */
  rotationDeg: Vec3
  /** Uniform local scale multiplier about pivotMm (default 1.0, propagated through FK worldMatrix). */
  scale: number
  /** Optional arbitrary-axis rotations in Sand3D z-up (used for inclined/oblique s3d_joint axes). */
  axisRotations?: Array<{ axis: Vec3; deg: number }>
  /** Local pivot point in Sand3D rest world mm. */
  pivotMm: Vec3
  /** Propagated 4x4 FK world delta matrix in Sand3D mm (column-major). */
  worldMatrix: Mat4
  /** Evaluated FK world origin in Sand3D mm. */
  worldOriginMm: Vec3
  /** Evaluated FK world bbox in Sand3D mm (union of descendants for parent nodes). */
  worldBboxMm: BboxMm
  /** Evaluated FK world bbox of THIS node's own mesh only (null for pure group nodes). */
  directWorldBboxMm: BboxMm | null
  /** Evaluated FK world center in Sand3D mm. */
  worldCenterMm: Vec3
  /** Visibility flag (false when swapped out by a `swap` replacement-animation cue). */
  visible: boolean
  /** Resolved material override (wireframe / bbox-cage / wireframe_bbox) inherited down subtree. */
  materialOverride?: ActorMaterialOverride | null
  /** True when THIS node is the explicit root for a bbox-cage (prevents duplicate cages on descendants). */
  materialCageRoot?: boolean
  /** Internal own material intent before inheritance (keeps propagateSubtree idempotent). */
  ownMaterialState?: 'solid' | ActorMaterialOverride
  /** True if this node or any ancestor moved/rotated at time tS. */
  moved: boolean
  /** True if THIS node itself had a local transform applied (for Three.js/Blender track emission). */
  localMoved: boolean
  /** True if any active cue requested groundClamp on this actor. */
  groundClamped: boolean
  /** True if any active cue requested strict footContact pinning on this actor. */
  footContact: boolean
  /** True if actor has deliberate vertical arc/lift at tS (suppresses foot-float pull-down/warn). */
  hasVerticalLift: boolean
  /** Parent actor path if currently locked by an active `attach` cue. */
  attachedTo: string | null
  /** Partner root paths coupled with allowContact !== false at tS. */
  coupledWith: string[]
}

export interface LightPose {
  name: string
  /** Multiplier relative to base GLB light intensity (1.0 = unchanged). */
  intensityScale: number
  /** Optional target sRGB hex color override. */
  colorHex: string | null
}

export interface ActiveHandLink {
  cueId: string
  fromPath: string
  toPath: string
  maxDriftMm: number
  /** Exact evaluated grip world point (when available from hand_lock). */
  fromPointMm?: Vec3
  /** Exact evaluated target world point (including local offsetMm when available from hand_lock). */
  targetPointMm?: Vec3
}

export interface FrameIkResidual {
  cueId: string
  errorMm: number
  clamped: boolean
  targetReachMm: number
  maxReachMm: number
}

export interface ReelFrame {
  tS: number
  /** Discrete stop-motion tick index when reel.stepFps > 0 (null in smooth mode). */
  tickIndex: number | null
  actors: Map<string, ActorPose>
  lights: Map<string, LightPose>
  handLinks: ActiveHandLink[]
  ikResiduals?: FrameIkResidual[]
}

export const DEFAULT_WIREFRAME_COLOR = '#58e6d9'

export function normalizeMaterialStyle(raw: unknown): 'solid' | NormalizedMaterialOverrideMode | null {
  if (typeof raw !== 'string') return null
  const k = raw.trim().toLowerCase().replace(/-/g, '_')
  if (k === 'solid' || k === 'normal' || k === 'default') return 'solid'
  if (k === 'wireframe' || k === 'wire') return 'wireframe'
  if (k === 'bbox' || k === 'bbox_cage' || k === 'cage' || k === 'bounds') return 'bbox'
  if (k === 'wireframe_bbox' || k === 'wire_bbox' || k === 'both') return 'wireframe_bbox'
  if (k === 'emissive' || k === 'glow') return 'emissive'
  return null
}

const MOUTH_PLATE_NAMES = [
  'mouth_neutral',
  'mouth_frown',
  'mouth_smirk',
  'mouth_open_o',
  'mouth_clench',
] as const

const EXPRESSION_PRESETS: Record<
  string,
  { browL?: number; browR?: number; eyelidL?: number; eyelidR?: number; mouth?: (typeof MOUTH_PLATE_NAMES)[number] }
> = {
  deadpan: { browL: 0, browR: 0, eyelidL: 12, eyelidR: 12, mouth: 'mouth_neutral' },
  skeptical: { browL: -10, browR: 18, eyelidL: 28, eyelidR: 5, mouth: 'mouth_smirk' },
  weary: { browL: -14, browR: -14, eyelidL: 55, eyelidR: 55, mouth: 'mouth_frown' },
  surprised: { browL: 24, browR: 24, eyelidL: -10, eyelidR: -10, mouth: 'mouth_open_o' },
  stern: { browL: -20, browR: -20, eyelidL: 30, eyelidR: 30, mouth: 'mouth_clench' },
  smirk: { browL: 6, browR: 12, eyelidL: 15, eyelidR: 22, mouth: 'mouth_smirk' },
  blink: { browL: 0, browR: 0, eyelidL: 100, eyelidR: 100 },
  squint: { browL: -12, browR: -12, eyelidL: 68, eyelidR: 68, mouth: 'mouth_clench' },
}

function normalizeHexColor(raw: unknown, fallback = DEFAULT_WIREFRAME_COLOR): string {
  if (typeof raw !== 'string') return fallback
  const s = raw.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase()
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase()
  }
  return fallback
}

export function beatToSeconds(beat: number, bpm: number): number {
  return nz((beat * 60) / Math.max(1, bpm))
}

/**
 * Quantize a continuous playback time `rawTS` onto the reel's master stop-motion
 * tick grid when `spec.stepFps > 0`. Returns `{ tS, tickIndex, stepFps }`.
 */
export function quantizeReelTime(
  spec: Pick<ReelSpec, 'durationS' | 'stepFps'>,
  rawTS: number,
): { tS: number; tickIndex: number | null; stepFps: number | null } {
  const durationS = Math.max(0.1, spec.durationS)
  if (typeof spec.stepFps === 'number' && Number.isFinite(spec.stepFps) && spec.stepFps > 0) {
    const stepFps = Math.max(1, Math.min(60, spec.stepFps))
    const clamped = Math.max(0, Math.min(durationS, rawTS))
    const tickIndex = Math.floor(clamped * stepFps + 1e-9)
    const tS = Math.min(durationS, tickIndex / stepFps)
    return { tS: nz(tS), tickIndex, stepFps }
  }
  return { tS: nz(rawTS), tickIndex: null, stepFps: null }
}

/** Deterministic pseudo-random number in [-1, 1] for per-tick stop-motion jitter. */
function deterministicJitter(seedKey: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < seedKey.length; i++) {
    h ^= seedKey.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  // Final avalanche mix
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b) >>> 0
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35) >>> 0
  h ^= h >>> 16
  return nz((h / 0xffffffff) * 2 - 1)
}

const FOOT_NAME_RE = /(?:^|[_/-])(foot|feet|shoe|boot|sole|heel|toe)(?:$|[_/-]|[lr0-9])/i

export function isFootNodeName(nodeName: string): boolean {
  return FOOT_NAME_RE.test(nodeName)
}

export function applyEase(u: number, ease: EaseKind = 'in_out'): number {
  const x = Math.max(0, Math.min(1, u))
  switch (ease) {
    case 'linear':
      return x
    case 'in':
      return x * x * (3 - 2 * x) * x + (1 - x) * x * x
    case 'out':
      return 1 - (1 - x) * (1 - x)
    case 'anticipate': {
      const c = 1.70158
      return (c + 1) * x * x * x - c * x * x
    }
    case 'overshoot': {
      const c = 1.70158
      const t = x - 1
      return 1 + (c + 1) * t * t * t + c * t * t
    }
    case 'snap_settle': {
      if (x < 0.7) {
        const s = x / 0.7
        return s * s * 1.08
      }
      const s = (x - 0.7) / 0.3
      return 1.08 - 0.08 * (s * s * (3 - 2 * s))
    }
    case 'in_out':
    default:
      return x * x * (3 - 2 * x)
  }
}

/** Proximal -> distal joint tier (0..5) for natural `overlapS` follow-through stagger. */
function jointDistalTier(jointKey: string): number {
  const k = jointKey.toLowerCase()
  if (/(?:pelvis|waist|lumbar|spine|root)/.test(k)) return 0
  if (/(?:chest|torso|rib|clav|neck)/.test(k)) return 1
  if (/(?:head|sh_|shoulder|hip_)/.test(k)) return 2
  if (/(?:elb|elbow|knee)/.test(k)) return 3
  if (/(?:wri|wrist|ank|ankle)/.test(k)) return 4
  return 5
}

/** Convert a Sand3D z-up mm vector to glTF / Three.js y-up stage mm. */
export function sand3dToGltfVec3(v: Vec3): Vec3 {
  return [nz(v[0]), nz(v[2]), nz(-v[1])]
}

/** Convert a Sand3D z-up axis to the corresponding glTF / Three.js unit axis. */
export function sand3dAxisToGltf(axis: AxisName): Vec3 {
  if (axis === 'X') return [1, 0, 0]
  if (axis === 'Y') return [0, 0, -1]
  return [0, 1, 0] // Sand3D +Z = glTF +Y
}

// ------------------------------------------------------------------ 4x4 Math

export function matIdentity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

export function matMul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r]! * b[c * 4 + k]!
      out[c * 4 + r] = nz(sum)
    }
  }
  return out
}

function matTranslate(tx: number, ty: number, tz: number): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, nz(tx), nz(ty), nz(tz), 1]
}

function matRotateEulerDeg(rotDeg: Vec3): Mat4 {
  const rx = rotDeg[0]
  const ry = rotDeg[1]
  const rz = rotDeg[2]
  if (rx === 0 && ry === 0 && rz === 0) return matIdentity()
  const rad = Math.PI / 180
  let m = matIdentity()
  // Order: Rz * Ry * Rx (applied to column vector: X first, then Y, then Z)
  if (rz !== 0) {
    const a = rz * rad
    const c = Math.cos(a)
    const s = Math.sin(a)
    m = matMul(m, [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  }
  if (ry !== 0) {
    const a = ry * rad
    const c = Math.cos(a)
    const s = Math.sin(a)
    m = matMul(m, [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1])
  }
  if (rx !== 0) {
    const a = rx * rad
    const c = Math.cos(a)
    const s = Math.sin(a)
    m = matMul(m, [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1])
  }
  return m
}

function matRotateAxisAngleDeg(axis: Vec3, deg: number): Mat4 {
  if (deg === 0) return matIdentity()
  const len = Math.hypot(axis[0], axis[1], axis[2])
  if (!Number.isFinite(len) || len < 1e-8) return matIdentity()
  const ux = axis[0] / len
  const uy = axis[1] / len
  const uz = axis[2] / len
  const rad = (deg * Math.PI) / 180
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const t = 1 - c
  // Column-major Rodrigues rotation matrix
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
    1,
  ]
}

export function matScale(s: number): Mat4 {
  return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]
}

export function makeLocalTransformMatrix(
  pivot: Vec3,
  rotDeg: Vec3,
  offset: Vec3,
  axisRotations?: Array<{ axis: Vec3; deg: number }>,
  scale = 1,
): Mat4 {
  const hasEuler = rotDeg[0] !== 0 || rotDeg[1] !== 0 || rotDeg[2] !== 0
  const hasAxis = Boolean(axisRotations && axisRotations.some((r) => r.deg !== 0))
  const hasRot = hasEuler || hasAxis
  const hasScale = Math.abs(scale - 1) > 1e-6
  const hasOff = offset[0] !== 0 || offset[1] !== 0 || offset[2] !== 0
  if (!hasRot && !hasOff && !hasScale) return matIdentity()
  if (!hasRot && !hasScale) return matTranslate(offset[0], offset[1], offset[2])
  let rs = hasEuler ? matRotateEulerDeg(rotDeg) : matIdentity()
  if (hasAxis && axisRotations) {
    for (const ar of axisRotations) {
      if (ar.deg !== 0) rs = matMul(rs, matRotateAxisAngleDeg(ar.axis, ar.deg))
    }
  }
  if (hasScale) {
    rs = matMul(rs, matScale(scale))
  }
  // M = T(offset + pivot) * R * S * T(-pivot)
  const tp = matTranslate(offset[0] + pivot[0], offset[1] + pivot[1], offset[2] + pivot[2])
  const tm = matTranslate(-pivot[0], -pivot[1], -pivot[2])
  return matMul(matMul(tp, rs), tm)
}

export function matTransformPoint(m: Mat4, p: Vec3): Vec3 {
  const [x, y, z] = p
  return [
    nz(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!),
    nz(m[1]! * x + m[5]! * y + m[9]! * z + m[13]!),
    nz(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!),
  ]
}

function matTransformBbox(bbox: BboxMm, m: Mat4): BboxMm {
  const xs = [bbox.min[0], bbox.max[0]]
  const ys = [bbox.min[1], bbox.max[1]]
  const zs = [bbox.min[2], bbox.max[2]]
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const rp = matTransformPoint(m, [x, y, z])
        if (rp[0] < minX) minX = rp[0]
        if (rp[1] < minY) minY = rp[1]
        if (rp[2] < minZ) minZ = rp[2]
        if (rp[0] > maxX) maxX = rp[0]
        if (rp[1] > maxY) maxY = rp[1]
        if (rp[2] > maxZ) maxZ = rp[2]
      }
    }
  }
  return {
    min: [nz(minX), nz(minY), nz(minZ)],
    max: [nz(maxX), nz(maxY), nz(maxZ)],
  }
}

function unionBbox(a: BboxMm, b: BboxMm): BboxMm {
  return {
    min: [nz(Math.min(a.min[0], b.min[0])), nz(Math.min(a.min[1], b.min[1])), nz(Math.min(a.min[2], b.min[2]))],
    max: [nz(Math.max(a.max[0], b.max[0])), nz(Math.max(a.max[1], b.max[1])), nz(Math.max(a.max[2], b.max[2]))],
  }
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [nz(a[0] + b[0]), nz(a[1] + b[1]), nz(a[2] + b[2])]
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [nz(a[0] - b[0]), nz(a[1] - b[1]), nz(a[2] - b[2])]
}

function len3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}

function parseHex(hex: string): [number, number, number] | null {
  const m = hex.trim().match(/^#?([0-9a-f]{6})$/i)
  if (!m) return null
  const n = Number.parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function lerpHex(a: string, b: string, u: number): string {
  const ca = parseHex(a)
  const cb = parseHex(b)
  if (!ca || !cb) return u < 0.5 ? a : b
  const t = Math.max(0, Math.min(1, u))
  const ch = (i: number) =>
    Math.max(0, Math.min(255, Math.round(ca[i]! + (cb[i]! - ca[i]!) * t)))
      .toString(16)
      .padStart(2, '0')
  return `#${ch(0)}${ch(1)}${ch(2)}`
}

function resolvePivot(actor: ParsedActorNode, pivot: ReelCue['pivot']): Vec3 {
  if (Array.isArray(pivot) && pivot.length === 3) {
    return [nz(pivot[0]), nz(pivot[1]), nz(pivot[2])]
  }
  if (pivot === 'origin') return [...actor.originMm]
  if (pivot === 'bottom') {
    return [actor.centerMm[0], actor.centerMm[1], actor.bboxMm.min[2]]
  }
  return [...actor.centerMm]
}

function unwrapEffectiveOrigin(actor: ParsedActorNode): Vec3 {
  let cur = actor
  let depth = 0
  while (
    depth < 6 &&
    cur.children.length === 1 &&
    Math.hypot(cur.originMm[0], cur.originMm[1], cur.originMm[2]) < 1e-3
  ) {
    const only = cur.children[0]!
    if (Math.hypot(only.originMm[0], only.originMm[1], only.originMm[2]) > 1e-3) {
      return [...only.originMm]
    }
    cur = only
    depth++
  }
  return [...cur.originMm]
}

function resolveAnchor(actor: ParsedActorNode, anchor: WaypointAnchor = 'bottom'): Vec3 {
  if (anchor === 'world') return [0, 0, 0]
  if (anchor === 'origin') return unwrapEffectiveOrigin(actor)
  if (anchor === 'center') return [...actor.centerMm]
  // For Russian-Doll assets placed with s3d.at(), originMm lies inside the actor's
  // XY bbox and marks the true body/spine axis (unaffected by asymmetric outstretched arms).
  const effOrigin = unwrapEffectiveOrigin(actor)
  const ox = effOrigin[0]
  const oy = effOrigin[1]
  const originInXY =
    ox >= actor.bboxMm.min[0] &&
    ox <= actor.bboxMm.max[0] &&
    oy >= actor.bboxMm.min[1] &&
    oy <= actor.bboxMm.max[1]
  if (originInXY) {
    return [ox, oy, actor.bboxMm.min[2]]
  }
  return [actor.centerMm[0], actor.centerMm[1], actor.bboxMm.min[2]]
}

export function resolveCueWindow(cue: ReelCue, spec: Pick<ReelSpec, 'durationS' | 'bpm'>): [number, number] {
  const durationS = Math.max(0.1, spec.durationS)
  if (typeof cue.t === 'number' && Number.isFinite(cue.t)) {
    return [cue.t, cue.t + 1e-6]
  }
  if (Array.isArray(cue.t) && cue.t.length >= 1) {
    const start = typeof cue.t[0] === 'number' && Number.isFinite(cue.t[0]) ? cue.t[0] : 0
    const end = typeof cue.t[1] === 'number' && Number.isFinite(cue.t[1]) ? cue.t[1] : durationS
    return [start, Math.max(start + 1e-6, end)]
  }
  if (cue.beats !== undefined && typeof spec.bpm === 'number' && Number.isFinite(spec.bpm) && spec.bpm > 0) {
    if (typeof cue.beats === 'number' && Number.isFinite(cue.beats)) {
      const s = beatToSeconds(cue.beats, spec.bpm)
      return [s, s + 1e-6]
    }
    if (Array.isArray(cue.beats) && cue.beats.length >= 1) {
      const b0 = typeof cue.beats[0] === 'number' && Number.isFinite(cue.beats[0]) ? cue.beats[0] : 0
      const b1 = typeof cue.beats[1] === 'number' && Number.isFinite(cue.beats[1]) ? cue.beats[1] : b0
      const start = beatToSeconds(b0, spec.bpm)
      const end = cue.beats.length >= 2 ? beatToSeconds(b1, spec.bpm) : durationS
      return [start, Math.max(start + 1e-6, end)]
    }
  }
  return [0, durationS]
}

function resolvePoseFrameTime(fr: PoseFrameKeyframe, spec: Pick<ReelSpec, 'bpm'>): number {
  if (typeof fr.t === 'number' && Number.isFinite(fr.t)) return fr.t
  if (
    typeof fr.beats === 'number' &&
    Number.isFinite(fr.beats) &&
    typeof spec.bpm === 'number' &&
    Number.isFinite(spec.bpm) &&
    spec.bpm > 0
  ) {
    return beatToSeconds(fr.beats, spec.bpm)
  }
  return 0
}

function matTransformDir(m: Mat4, v: Vec3): Vec3 {
  return [
    nz(m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2]),
    nz(m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2]),
    nz(m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2]),
  ]
}

interface PendingHandLock {
  cueId: string
  from: string
  to: string | Vec3
  t0: number
  t1: number
  mode?: HandLockMode
  handPose?: HandPresetName
  partnerHandPose?: HandPresetName
  blendS?: number
  offsetMm?: Vec3
  pole?: Vec3
  clearancePlaneZ?: number
  ease?: EaseKind
  allowContact?: boolean
  maxDriftMm?: number
}

function resolvePeriodS(cue: ReelCue, spec: Pick<ReelSpec, 'bpm'>, fallbackS: number): number {
  if (typeof cue.periodS === 'number' && Number.isFinite(cue.periodS) && cue.periodS > 0) {
    return cue.periodS
  }
  if (
    typeof cue.periodBeats === 'number' &&
    Number.isFinite(cue.periodBeats) &&
    cue.periodBeats > 0 &&
    typeof spec.bpm === 'number' &&
    spec.bpm > 0
  ) {
    return beatToSeconds(cue.periodBeats, spec.bpm)
  }
  return fallbackS
}

export function resolveSwapVariant(
  hierarchy: ParsedGlbHierarchy,
  parentActor: ParsedActorNode | null,
  variantName: string,
): ParsedActorNode | null {
  if (parentActor) {
    const scoped = hierarchy.byName.get(`${parentActor.path}/${variantName}`)
    if (scoped) return scoped
    const prefixed = `${parentActor.nodeName}_${variantName}`
    const walkFind = (n: ParsedActorNode): ParsedActorNode | null => {
      if (n.nodeName === variantName || n.nodeName === prefixed) return n
      for (const c of n.children) {
        const hit = walkFind(c)
        if (hit) return hit
      }
      return null
    }
    const found = walkFind(parentActor)
    if (found) return found
  }
  return hierarchy.byName.get(variantName) ?? null
}

// ------------------------------------------------------------------ Splines & Waves

function catmull1D(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u
  const u3 = u2 * u
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
  )
}

function evalWaypoints(
  waypoints: MoveWaypoint[],
  tS: number,
  interp?: InterpKind,
): { pos: Vec3; rzDeg: number | null; tangentXY: [number, number] | null } {
  const sorted = [...waypoints].sort((a, b) => a[0] - b[0])
  const n = sorted.length
  if (n === 0) return { pos: [0, 0, 0], rzDeg: null, tangentXY: null }
  if (n === 1 || tS <= sorted[0]![0]) {
    const wp = sorted[0]!
    const next = sorted[Math.min(1, n - 1)]!
    const dx = next[1] - wp[1]
    const dy = next[2] - wp[2]
    return {
      pos: [nz(wp[1]), nz(wp[2]), nz(wp[3])],
      rzDeg: wp.length >= 5 && typeof wp[4] === 'number' ? nz(wp[4]) : null,
      tangentXY: Math.hypot(dx, dy) > 1e-3 ? [dx, dy] : null,
    }
  }
  if (tS >= sorted[n - 1]![0]) {
    const wp = sorted[n - 1]!
    const prev = sorted[Math.max(0, n - 2)]!
    const dx = wp[1] - prev[1]
    const dy = wp[2] - prev[2]
    return {
      pos: [nz(wp[1]), nz(wp[2]), nz(wp[3])],
      rzDeg: wp.length >= 5 && typeof wp[4] === 'number' ? nz(wp[4]) : null,
      tangentXY: Math.hypot(dx, dy) > 1e-3 ? [dx, dy] : null,
    }
  }

  let idx = 0
  for (let i = 0; i < n - 1; i++) {
    if (tS >= sorted[i]![0] && tS <= sorted[i + 1]![0]) {
      idx = i
      break
    }
  }
  const p1 = sorted[idx]!
  const p2 = sorted[idx + 1]!
  const span = Math.max(1e-6, p2[0] - p1[0])
  const u = Math.max(0, Math.min(1, (tS - p1[0]) / span))
  const mode: InterpKind = interp ?? (n >= 3 ? 'catmull' : 'smoothstep')

  const hasRz = (p1.length >= 5 && typeof p1[4] === 'number') || (p2.length >= 5 && typeof p2[4] === 'number')
  const rzAt = (wp: MoveWaypoint) => (wp.length >= 5 && typeof wp[4] === 'number' ? wp[4] : 0)

  if (mode === 'catmull' && n >= 3) {
    const p0 = sorted[Math.max(0, idx - 1)]!
    const p3 = sorted[Math.min(n - 1, idx + 2)]!
    const x = catmull1D(p0[1], p1[1], p2[1], p3[1], u)
    const y = catmull1D(p0[2], p1[2], p2[2], p3[2], u)
    const z = catmull1D(p0[3], p1[3], p2[3], p3[3], u)
    const rzDeg = hasRz ? nz(catmull1D(rzAt(p0), rzAt(p1), rzAt(p2), rzAt(p3), u)) : null
    // Finite-difference tangent for faceMotion
    const uNext = Math.min(1, u + 0.01)
    const uPrev = Math.max(0, u - 0.01)
    const tx = catmull1D(p0[1], p1[1], p2[1], p3[1], uNext) - catmull1D(p0[1], p1[1], p2[1], p3[1], uPrev)
    const ty = catmull1D(p0[2], p1[2], p2[2], p3[2], uNext) - catmull1D(p0[2], p1[2], p2[2], p3[2], uPrev)
    return {
      pos: [nz(x), nz(y), nz(z)],
      rzDeg,
      tangentXY: Math.hypot(tx, ty) > 1e-4 ? [tx, ty] : null,
    }
  }

  const eu = mode === 'linear' ? u : applyEase(u, 'in_out')
  const x = p1[1] + (p2[1] - p1[1]) * eu
  const y = p1[2] + (p2[2] - p1[2]) * eu
  const z = p1[3] + (p2[3] - p1[3]) * eu
  const rzDeg = hasRz ? nz(rzAt(p1) + (rzAt(p2) - rzAt(p1)) * eu) : null
  const dx = p2[1] - p1[1]
  const dy = p2[2] - p1[2]
  return {
    pos: [nz(x), nz(y), nz(z)],
    rzDeg,
    tangentXY: Math.hypot(dx, dy) > 1e-3 ? [dx, dy] : null,
  }
}

function evalPoseKeys(keys: PoseKey[], tS: number, ease?: EaseKind, interp?: InterpKind): number {
  const sorted = [...keys].sort((a, b) => a[0] - b[0])
  const n = sorted.length
  if (n === 0) return 0
  if (n === 1 || tS <= sorted[0]![0]) return nz(sorted[0]![1])
  if (tS >= sorted[n - 1]![0]) return nz(sorted[n - 1]![1])
  let idx = 0
  for (let i = 0; i < n - 1; i++) {
    if (tS >= sorted[i]![0] && tS <= sorted[i + 1]![0]) {
      idx = i
      break
    }
  }
  const k1 = sorted[idx]!
  const k2 = sorted[idx + 1]!
  const span = Math.max(1e-6, k2[0] - k1[0])
  const u = Math.max(0, Math.min(1, (tS - k1[0]) / span))
  if (interp === 'catmull' && n >= 3) {
    const k0 = sorted[Math.max(0, idx - 1)]!
    const k3 = sorted[Math.min(n - 1, idx + 2)]!
    return nz(catmull1D(k0[1], k1[1], k2[1], k3[1], u))
  }
  const eu = interp === 'linear' ? u : applyEase(u, ease ?? 'in_out')
  return nz(k1[1] + (k2[1] - k1[1]) * eu)
}

function evalWave(
  wave: WaveKind,
  ampDeg: number,
  periodS: number,
  elapsedS: number,
  span: number,
  phaseDeg?: number,
  phaseRad?: number,
  offsetDeg = 0,
  fadeInS = 0,
  fadeOutS = 0,
): number {
  const period = Math.max(0.1, periodS)
  const phi = typeof phaseDeg === 'number' ? (phaseDeg * Math.PI) / 180 : (phaseRad ?? 0)
  const theta = (2 * Math.PI * elapsedS) / period + phi
  let s: number
  if (wave === 'cosine') s = Math.cos(theta)
  else if (wave === 'triangle') s = (2 / Math.PI) * Math.asin(Math.sin(theta))
  else s = Math.sin(theta)

  let env = 1
  if (fadeInS > 0 && elapsedS < fadeInS) {
    env *= applyEase(Math.max(0, elapsedS) / fadeInS, 'in_out')
  }
  const remain = span - elapsedS
  if (fadeOutS > 0 && remain < fadeOutS) {
    env *= applyEase(Math.max(0, remain) / fadeOutS, 'in_out')
  }
  return nz(offsetDeg + ampDeg * s * env)
}

// ------------------------------------------------------------------ Joint Resolution

export function resolveAxisSpecToVec(spec: AxisSpec | Vec3 | string | null | undefined): Vec3 | null {
  if (typeof spec === 'string') {
    const clean = spec.trim().toUpperCase()
    const sign = clean.startsWith('-') ? -1 : 1
    const ch = clean.replace(/^[+-]/, '')
    if (ch === 'X') return [sign, 0, 0]
    if (ch === 'Y') return [0, sign, 0]
    if (ch === 'Z') return [0, 0, sign]
    return null
  }
  if (Array.isArray(spec) && spec.length >= 3) {
    const x = Number(spec[0])
    const y = Number(spec[1])
    const z = Number(spec[2])
    const len = Math.hypot(x, y, z)
    if (Number.isFinite(len) && len > 1e-8) {
      return [nz(x / len), nz(y / len), nz(z / len)]
    }
  }
  return null
}

function cardinalFromUnitVec(v: Vec3): { idx: 0 | 1 | 2; sign: 1 | -1 } | null {
  const ax = Math.abs(v[0])
  const ay = Math.abs(v[1])
  const az = Math.abs(v[2])
  if (ax >= 0.9995 && ay < 0.01 && az < 0.01) return { idx: 0, sign: v[0] < 0 ? -1 : 1 }
  if (ay >= 0.9995 && ax < 0.01 && az < 0.01) return { idx: 1, sign: v[1] < 0 ? -1 : 1 }
  if (az >= 0.9995 && ax < 0.01 && ay < 0.01) return { idx: 2, sign: v[2] < 0 ? -1 : 1 }
  return null
}

export function resolveJointAxis(
  jointMeta: CastJoint | null,
  explicitAxis?: AxisSpec,
): { idx: 0 | 1 | 2; sign: 1 | -1 } {
  const vec =
    resolveAxisSpecToVec(explicitAxis) ??
    resolveAxisSpecToVec(jointMeta?.axisVec) ??
    resolveAxisSpecToVec(jointMeta?.axis) ??
    [0, 0, 1]
  const abs = [Math.abs(vec[0]), Math.abs(vec[1]), Math.abs(vec[2])]
  let best: 0 | 1 | 2 = 2
  if (abs[0]! >= abs[1]! && abs[0]! >= abs[2]!) best = 0
  else if (abs[1]! >= abs[0]! && abs[1]! >= abs[2]!) best = 1
  else best = 2
  return { idx: best, sign: vec[best]! < 0 ? -1 : 1 }
}

export type StrictJointBindResult =
  | { ok: true; node: ParsedActorNode; jointMeta: CastJoint }
  | { ok: false; reason: 'missing' | 'ambiguous'; matches?: string[] }

function isDescendantOrSelf(node: ParsedActorNode, ancestor: ParsedActorNode): boolean {
  return node.path === ancestor.path || node.path.startsWith(`${ancestor.path}/`)
}

/**
 * Strict actor-scoped joint resolver for `action` channels and explicit `pose.joint` lookups.
 * Only binds to an unambiguous joint on `actorNode` or its descendants — NEVER falls back
 * to a global joint on another actor or to the actor's root node with default Z.
 */
export function resolveStrictScopedJoint(
  hierarchy: ParsedGlbHierarchy,
  actorNode: ParsedActorNode,
  key: string,
): StrictJointBindResult {
  const cleanKey = key.trim()
  if (!cleanKey) return { ok: false, reason: 'missing' }

  const candidates: Array<{ node: ParsedActorNode; jointMeta: CastJoint }> = []
  const seenPaths = new Set<string>()
  for (const j of hierarchy.joints) {
    const jNode = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
    if (!jNode || !isDescendantOrSelf(jNode, actorNode)) continue
    const dedupKey = `${jNode.path}::${j.name}`
    if (seenPaths.has(dedupKey)) continue
    seenPaths.add(dedupKey)
    candidates.push({ node: jNode, jointMeta: j })
  }
  if (candidates.length === 0) return { ok: false, reason: 'missing' }

  const prefixed = `${actorNode.nodeName}_${cleanKey}`
  const scopedPath = `${actorNode.path}/${cleanKey}`
  const suffix = `_${cleanKey}`
  const stripDup = (s: string): string => s.trim().replace(/(?:\.\d{3}|_\d+)$/, '')
  const cleanStripped = stripDup(cleanKey)
  const strippedSuffix = `_${cleanStripped}`

  const tiers: Array<(c: { node: ParsedActorNode; jointMeta: CastJoint }) => boolean> = [
    (c) => c.jointMeta.name === cleanKey,
    (c) => c.jointMeta.name === prefixed,
    (c) =>
      c.node.path === scopedPath ||
      c.node.path === cleanKey ||
      c.node.nodeName === cleanKey ||
      c.jointMeta.node === cleanKey,
    (c) => c.jointMeta.name.endsWith(suffix) || c.node.nodeName.endsWith(suffix),
    // Duplicate-suffix normalized match (e.g. "hum_sh_r_pitch" -> "hum_sh_r_pitch_2" or "hum_sh_r_pitch.001")
    (c) => stripDup(c.jointMeta.name) === cleanStripped || stripDup(c.node.nodeName) === cleanStripped,
    (c) =>
      stripDup(c.jointMeta.name).endsWith(strippedSuffix) ||
      stripDup(c.node.nodeName).endsWith(strippedSuffix),
  ]

  for (const match of tiers) {
    const hits = candidates.filter(match)
    if (hits.length === 1) {
      return { ok: true, node: hits[0]!.node, jointMeta: hits[0]!.jointMeta }
    }
    if (hits.length > 1) {
      return { ok: false, reason: 'ambiguous', matches: hits.map((h) => h.jointMeta.name) }
    }
  }
  return { ok: false, reason: 'missing' }
}

export function resolvePoseTarget(
  hierarchy: ParsedGlbHierarchy,
  targetName: string,
  explicitJoint?: string,
): { node: ParsedActorNode; jointMeta: CastJoint | null } | null {
  if (explicitJoint) {
    const actorNode = targetName ? hierarchy.byName.get(targetName) : undefined
    if (actorNode) {
      const strict = resolveStrictScopedJoint(hierarchy, actorNode, explicitJoint)
      return strict.ok ? { node: strict.node, jointMeta: strict.jointMeta } : null
    }
    // No actor scope provided: allow unambiguous global joint lookup, NEVER fall back to an arbitrary actor root.
    const byJoint = hierarchy.nodeByJointName.get(explicitJoint)
    if (byJoint) {
      const jm = hierarchy.jointByName.get(explicitJoint) ?? hierarchy.joints.find((j) => j.name === explicitJoint) ?? null
      return { node: byJoint, jointMeta: jm }
    }
    return null
  }
  const byJoint = hierarchy.nodeByJointName.get(targetName)
  if (byJoint) {
    return { node: byJoint, jointMeta: hierarchy.jointByName.get(targetName) ?? null }
  }
  const node = hierarchy.byName.get(targetName)
  if (!node) return null
  const jm =
    hierarchy.joints.find((j) => j.nodePath === node.path || j.node === node.nodeName || j.name === targetName) ?? null
  return { node, jointMeta: jm }
}

export function resolveScopedJoint(
  hierarchy: ParsedGlbHierarchy,
  actorNode: ParsedActorNode,
  key: string,
): { node: ParsedActorNode; jointMeta: CastJoint | null } | null {
  // 1. Exact joint name belonging to this actor (or global)
  const exactJoint = hierarchy.jointByName.get(key)
  if (exactJoint) {
    const jNode = hierarchy.nodeByJointName.get(key)
    if (jNode && jNode.rootPath === actorNode.rootPath) {
      return { node: jNode, jointMeta: exactJoint }
    }
  }
  // 2. Actor-prefixed joint name (e.g. actor="woman", key="waist_pitch" -> "woman_waist_pitch")
  const prefixed = `${actorNode.nodeName}_${key}`
  const prefJoint = hierarchy.jointByName.get(prefixed)
  if (prefJoint) {
    const jNode = hierarchy.nodeByJointName.get(prefixed)
    if (jNode) return { node: jNode, jointMeta: prefJoint }
  }
  // 3. Path-scoped node (e.g. "woman/waist_pitch")
  const scopedNode = hierarchy.byName.get(`${actorNode.path}/${key}`)
  if (scopedNode) {
    const jm = hierarchy.joints.find((j) => j.nodePath === scopedNode.path) ?? null
    return { node: scopedNode, jointMeta: jm }
  }
  // 4. Descendant joint whose name or node matches suffix `_key`, exact `key`, or duplicate-suffix normalized `_2`/`.001`
  const prefixPath = `${actorNode.path}/`
  const suffix = `_${key}`
  const stripDup = (s: string): string => s.trim().replace(/(?:\.\d{3}|_\d+)$/, '')
  const keyStripped = stripDup(key)
  const strippedSuffix = `_${keyStripped}`
  for (const j of hierarchy.joints) {
    if (j.nodePath !== actorNode.path && !(j.nodePath && j.nodePath.startsWith(prefixPath))) continue
    if (j.name === key || j.name === prefixed || j.name.endsWith(suffix) || j.node === key || j.node.endsWith(suffix)) {
      const jNode = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
      if (jNode) return { node: jNode, jointMeta: j }
    }
  }
  for (const j of hierarchy.joints) {
    if (j.nodePath !== actorNode.path && !(j.nodePath && j.nodePath.startsWith(prefixPath))) continue
    const jStripped = stripDup(j.name)
    const nStripped = stripDup(j.node)
    if (
      jStripped === keyStripped ||
      nStripped === keyStripped ||
      jStripped.endsWith(strippedSuffix) ||
      nStripped.endsWith(strippedSuffix)
    ) {
      const jNode = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
      if (jNode) return { node: jNode, jointMeta: j }
    }
  }
  // 5. Fallback: descendant node name match even without s3d_joint extra
  const walkFind = (n: ParsedActorNode): ParsedActorNode | null => {
    const ns = stripDup(n.nodeName)
    if (
      n.nodeName === key ||
      n.nodeName === prefixed ||
      n.nodeName.endsWith(suffix) ||
      ns === keyStripped ||
      ns.endsWith(strippedSuffix)
    ) {
      return n
    }
    for (const c of n.children) {
      const hit = walkFind(c)
      if (hit) return hit
    }
    return null
  }
  const desc = walkFind(actorNode)
  if (desc) {
    const jm = hierarchy.joints.find((j) => j.nodePath === desc.path) ?? null
    return { node: desc, jointMeta: jm }
  }
  // 6. Strict subtree guard: if this actor owns its own articulated joints, NEVER leak a missing key to another actor
  if (actorNode.joints.length > 0) {
    return null
  }
  // 7. Global exact fallback (only for unarticulated/wrapper targets)
  if (exactJoint) {
    const jNode = hierarchy.nodeByJointName.get(key)
    if (jNode) return { node: jNode, jointMeta: exactJoint }
  }
  const globalNode = hierarchy.byName.get(key)
  if (globalNode) {
    const jm = hierarchy.joints.find((j) => j.nodePath === globalNode.path) ?? null
    return { node: globalNode, jointMeta: jm }
  }
  return null
}

// ------------------------------------------------------------------ Main Evaluator

/**
 * Evaluate all unmuted cues in `spec` at time `tS` against `hierarchy`,
 * including full top-down FK propagation and floor/foot contact resolution.
 */
export interface EvaluateReelOptions {
  /** Pre-resolved sealed `wk.action.v1` motion clips keyed by clip slug. */
  actionClips?: Record<string, ActionClipData>
}

export function evaluateReelAt(
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  rawTS: number,
  opts?: EvaluateReelOptions,
): ReelFrame {
  const durationS = Math.max(0.1, spec.durationS)
  const { tS, tickIndex } = quantizeReelTime(spec, rawTS)
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0
  const actors = new Map<string, ActorPose>()
  const lights = new Map<string, LightPose>()
  const handLinks: ActiveHandLink[] = []

  const ensureActor = (name: string): { node: ParsedActorNode; pose: ActorPose } | null => {
    const node = hierarchy.byName.get(name) ?? hierarchy.nodeByJointName.get(name)
    if (!node) return null
    let pose = actors.get(node.path)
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
        directWorldBboxMm: node.directMeshBboxMm
          ? { min: [...node.directMeshBboxMm.min], max: [...node.directMeshBboxMm.max] }
          : null,
        worldCenterMm: [...node.centerMm],
        visible: true,
        moved: false,
        localMoved: false,
        groundClamped: false,
        footContact: false,
        hasVerticalLift: false,
        attachedTo: null,
        coupledWith: [],
      }
      actors.set(node.path, pose)
    }
    return { node, pose }
  }

  const ensureSubtree = (root: ParsedActorNode): void => {
    ensureActor(root.path)
    for (const c of root.children) ensureSubtree(c)
  }

  for (const top of hierarchy.topActors) {
    ensureActor(top.path)
  }
  for (const l of hierarchy.lights) {
    lights.set(l.name, { name: l.name, intensityScale: 1, colorHex: l.colorHex })
  }

  const activeCues = spec.cues.filter((c) => !c.muted)
  const spinDegByCueTarget = new Map<string, number>()

  // Collect single-frame pose_frame cues (without `frames` array) to group by actor
  const groupedPoseFrames = new Map<string, { actorNode: ParsedActorNode; cues: ReelCue[] }>()
  // Collect active hand_lock / active handLink Arm-IK constraints for Pass 3b
  const pendingHandLocks: PendingHandLock[] = []
  // Collect active foot_lock 2-bone Leg-IK constraints for Pass 3c
  const pendingFootLocks: Array<{
    actorNode: ParsedActorNode
    stance: 'both' | 'left' | 'right'
    groundZ: number
    footTargetL?: Vec3 | null
    footTargetR?: Vec3 | null
    flatFeet: boolean
    t0: number
    t1: number
    blendS: number
    ease?: EaseKind
  }> = []
  // Track actors that explicitly opted out of default doll grounding (airborne: true, footContact: false, groundMode: 'off')
  // and actors seated via groundMode: 'seat' / seatAt
  const airborneActors = new Set<string>()
  const seatTargets = new Map<string, number>()
  const ikResiduals: FrameIkResidual[] = []
  const pelvisIsolateActors = new Set<string>()
  const flatFeetActors = new Set<string>()

  const forwardAxisToYawDeg = (axis?: ForwardAxis): number => {
    switch (axis) {
      case '+X': return 0
      case '-X': return 180
      case '-Y': return -90
      case '+Y':
      default: return 90
    }
  }

  const normalizeAngleDeltaDeg = (deg: number): number => {
    let d = ((deg + 180) % 360 + 360) % 360 - 180
    if (d === -180) d = 180
    return d
  }

  const resolveFaceYawDeg = (
    actorNode: ParsedActorNode,
    face: ReelCue['face'],
    forwardAxis?: ForwardAxis,
  ): number | null => {
    const restYaw = forwardAxisToYawDeg(forwardAxis)
    if (face === '+X' || face === '-X' || face === '+Y' || face === '-Y') {
      return normalizeAngleDeltaDeg(forwardAxisToYawDeg(face) - restYaw)
    }
    let pt: Vec3 | null = null
    if (Array.isArray(face) && face.length === 3) {
      pt = [face[0], face[1], face[2]]
    } else if (typeof face === 'string') {
      const tgt = hierarchy.byName.get(face) ?? hierarchy.nodeByJointName.get(face)
      if (tgt) pt = tgt.centerMm
    }
    if (!pt) return null
    const dx = pt[0] - actorNode.centerMm[0]
    const dy = pt[1] - actorNode.centerMm[1]
    if (Math.hypot(dx, dy) < 1e-3) return 0
    const targetYaw = (Math.atan2(dy, dx) * 180) / Math.PI
    return normalizeAngleDeltaDeg(targetYaw - restYaw)
  }

  // Accumulate all joint angle contributions per physical joint/DOF first, then clamp ONCE to [minDeg, maxDeg]
  const jointAccum = new Map<
    string,
    {
      node: ParsedActorNode
      jointMeta: CastJoint | null
      axisVec: Vec3
      deg: number
      committedDeg: number
      appliedOnce: boolean
      axisRotIdx: number
    }
  >()

  const applyJointAngle = (
    node: ParsedActorNode,
    jointMeta: CastJoint | null,
    rawAngleDeg: number,
    explicitAxis?: AxisSpec,
  ) => {
    const res = ensureActor(node.path)
    if (!res) return
    const axisVec =
      resolveAxisSpecToVec(explicitAxis) ??
      resolveAxisSpecToVec(jointMeta?.axisVec) ??
      resolveAxisSpecToVec(jointMeta?.axis) ??
      [0, 0, 1]
    if (jointMeta) res.pose.pivotMm = [...jointMeta.positionMm]
    else res.pose.pivotMm = [...node.originMm]
    const dofKey = `${node.path}|${axisVec[0].toFixed(3)},${axisVec[1].toFixed(3)},${axisVec[2].toFixed(3)}`
    let entry = jointAccum.get(dofKey)
    if (!entry) {
      entry = {
        node,
        jointMeta,
        axisVec,
        deg: 0,
        committedDeg: 0,
        appliedOnce: false,
        axisRotIdx: -1,
      }
      jointAccum.set(dofKey, entry)
    } else if (!entry.jointMeta && jointMeta) {
      entry.jointMeta = jointMeta
    }
    entry.deg = nz(entry.deg + rawAngleDeg)
    res.pose.moved = true
    res.pose.localMoved = true
  }

  const commitJointAccum = () => {
    for (const entry of jointAccum.values()) {
      const res = ensureActor(entry.node.path)
      if (!res) continue
      let clamped = entry.deg
      if (entry.jointMeta?.range) {
        clamped = Math.max(entry.jointMeta.range[0], Math.min(entry.jointMeta.range[1], clamped))
      }
      clamped = nz(clamped)
      const delta = nz(clamped - entry.committedDeg)
      if (entry.appliedOnce && Math.abs(delta) < 1e-9) continue
      const cardinal = cardinalFromUnitVec(entry.axisVec)
      if (cardinal) {
        res.pose.rotationDeg[cardinal.idx] = nz(res.pose.rotationDeg[cardinal.idx]! + delta * cardinal.sign)
      } else {
        if (!res.pose.axisRotations) res.pose.axisRotations = []
        if (entry.axisRotIdx >= 0 && entry.axisRotIdx < res.pose.axisRotations.length) {
          res.pose.axisRotations[entry.axisRotIdx] = { axis: entry.axisVec, deg: clamped }
        } else {
          entry.axisRotIdx = res.pose.axisRotations.length
          res.pose.axisRotations.push({ axis: entry.axisVec, deg: clamped })
        }
      }
      entry.committedDeg = clamped
      entry.appliedOnce = true
      res.pose.moved = true
      res.pose.localMoved = true
    }
  }

  // Pass 1: primary motion verbs (spin, bob, orbit, move, pose, pose_frame, couple/couple_orbit, swap, light_cue)
  for (const cue of activeCues) {
    const [t0, t1] = resolveCueWindow(cue, spec)
    const span = t1 - t0

    // Track explicit grounding / posture assist flags across all verbs (supports both actor & joint targets)
    if (cue.target || cue.actor || cue.joint) {
      const key = cue.target ?? cue.actor ?? cue.joint ?? ''
      const flagNode = hierarchy.byName.get(key) ?? hierarchy.nodeByJointName.get(key)
      if (flagNode) {
        if (cue.airborne === true || cue.footContact === false || cue.groundMode === 'off') {
          airborneActors.add(flagNode.rootPath)
        }
        if (cue.groundMode === 'seat' || cue.seatAt !== undefined) {
          airborneActors.add(flagNode.rootPath)
          const seatZ =
            typeof cue.seatAt === 'number' && Number.isFinite(cue.seatAt)
              ? cue.seatAt
              : Array.isArray(cue.seatAt) && cue.seatAt.length === 3 && Number.isFinite(cue.seatAt[2])
                ? cue.seatAt[2]
                : groundZ + 450
          seatTargets.set(flagNode.rootPath, seatZ)
        }
        if (cue.pelvisIsolate === true) pelvisIsolateActors.add(flagNode.rootPath)
        if (cue.flatFeet === true) flatFeetActors.add(flagNode.rootPath)
      }
    }

    // ---- breathe (one-cue deterministic living idle: breath, head micro-drift, finger flutter, autoBlink)
    if (cue.verb === 'breathe') {
      const actorName = cue.actor ?? cue.target ?? ''
      const actorRes = ensureActor(actorName)
      if (!actorRes) continue
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats)
      if (hasWindow && (tS < t0 || tS > t1)) continue
      const actorNode = actorRes.node
      const mood = cue.mood ?? 'calm'
      const rawIntensity = typeof cue.intensity === 'number' && Number.isFinite(cue.intensity) ? cue.intensity : 1
      const amp = Math.max(0, Math.min(3, rawIntensity))
      const cfg =
        mood === 'tense'
          ? { periodS: 2.1, chestDeg: 2.2, waistDeg: 1.0, headYawDeg: 2.0, headPitchDeg: 0.9, shDeg: 1.8, fingerDeg: 3.0, blinkS: 2.9 }
          : mood === 'weary'
            ? { periodS: 4.9, chestDeg: 2.4, waistDeg: 1.8, headYawDeg: 1.0, headPitchDeg: 1.8, shDeg: 1.2, fingerDeg: 1.5, blinkS: 4.4 }
            : mood === 'alert'
              ? { periodS: 2.9, chestDeg: 1.5, waistDeg: 0.8, headYawDeg: 2.8, headPitchDeg: 1.1, shDeg: 1.0, fingerDeg: 2.2, blinkS: 3.4 }
              : { periodS: 3.7, chestDeg: 1.6, waistDeg: 1.1, headYawDeg: 1.3, headPitchDeg: 0.8, shDeg: 0.8, fingerDeg: 2.4, blinkS: 3.8 }

      const phaseSeed = (deterministicJitter(`${actorNode.path}:breathe`) + 1) * Math.PI
      const elapsed = Math.max(0, tS - t0)
      const wBreath = Math.sin((2 * Math.PI * elapsed) / cfg.periodS + phaseSeed)
      const wDrift = Math.sin((2 * Math.PI * elapsed) / (cfg.periodS * 1.618) + phaseSeed * 0.7)
      const wDrift2 = Math.cos((2 * Math.PI * elapsed) / (cfg.periodS * 2.13) + phaseSeed * 1.3)
      const wFinger = Math.sin((2 * Math.PI * elapsed) / (cfg.periodS * 0.83) + phaseSeed * 1.9)

      const applyIfFound = (keys: string[], deg: number) => {
        if (Math.abs(deg) < 1e-4) return
        for (const k of keys) {
          const hit = resolveScopedJoint(hierarchy, actorNode, k)
          if (hit) {
            applyJointAngle(hit.node, hit.jointMeta, deg)
            return
          }
        }
      }
      const chestHit =
        resolveScopedJoint(hierarchy, actorNode, 'hum_chest_pitch') ??
        resolveScopedJoint(hierarchy, actorNode, 'chest_pitch')
      if (chestHit) {
        applyJointAngle(chestHit.node, chestHit.jointMeta, cfg.chestDeg * amp * wBreath)
        applyIfFound(['hum_waist_pitch', 'waist_pitch', 'hum_waist'], cfg.waistDeg * 0.5 * amp * wBreath)
      } else {
        applyIfFound(['hum_waist_pitch', 'waist_pitch', 'hum_waist'], cfg.chestDeg * amp * wBreath)
      }
      applyIfFound(['hum_head_yaw', 'head_yaw', 'neck_yaw'], cfg.headYawDeg * amp * wDrift)
      applyIfFound(['hum_head_pitch', 'head_pitch', 'neck_pitch'], cfg.headPitchDeg * amp * wDrift2)
      applyIfFound(['hum_sh_l_pitch', 'sh_l_pitch'], cfg.shDeg * amp * wBreath)
      applyIfFound(['hum_sh_r_pitch', 'sh_r_pitch'], cfg.shDeg * amp * wBreath)
      applyIfFound(['hum_fingers_l', 'fingers_l'], cfg.fingerDeg * amp * wFinger)
      applyIfFound(['hum_fingers_r', 'fingers_r'], cfg.fingerDeg * amp * -wFinger)

      if (cue.autoBlink !== false) {
        const blinkPhase = (elapsed + (phaseSeed % cfg.blinkS)) % cfg.blinkS
        const blinkDeg = blinkPhase < 0.16 ? 100 * Math.sin((Math.PI * blinkPhase) / 0.16) : 0
        if (blinkDeg > 0.5) {
          applyIfFound(['hum_eyelid_l', 'eyelid_l'], blinkDeg)
          applyIfFound(['hum_eyelid_r', 'eyelid_r'], blinkDeg)
        }
      }
      continue
    }

    // ---- express (stop-motion facial acting: brows, eyelids, gazeAt eye-leads-head, Laika mouth plates)
    if (cue.verb === 'express') {
      const actorName = cue.actor ?? cue.target ?? ''
      const actorRes = ensureActor(actorName)
      if (!actorRes) continue
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats)
      if (hasWindow && (tS < t0 || tS > t1)) continue
      const actorNode = actorRes.node
      const presetKey = (cue.preset ?? cue.expression ?? '').trim().toLowerCase()
      const preset = EXPRESSION_PRESETS[presetKey] ?? {}
      const rawIntensity = typeof cue.intensity === 'number' && Number.isFinite(cue.intensity) ? cue.intensity : 1
      const amp = Math.max(0, Math.min(2, rawIntensity))

      // Smooth fade-in/out over blendS (default 0.08 s; snappy on stepFps=12)
      const blendS = typeof cue.blendS === 'number' && Number.isFinite(cue.blendS) && cue.blendS >= 0 ? cue.blendS : 0.08
      let env = 1
      if (hasWindow && blendS > 1e-4) {
        if (tS < t0 + blendS) env = applyEase((tS - t0) / blendS, cue.ease ?? 'out')
        else if (tS > t1 - blendS) env = applyEase((t1 - tS) / blendS, cue.ease ?? 'in')
      }
      const w = env * amp

      const applyFaceJoint = (keys: string[], deg: number | undefined) => {
        if (typeof deg !== 'number' || !Number.isFinite(deg) || Math.abs(deg * w) < 1e-4) return
        for (const k of keys) {
          const hit = resolveScopedJoint(hierarchy, actorNode, k)
          if (hit) {
            applyJointAngle(hit.node, hit.jointMeta, deg * w)
            return
          }
        }
      }

      applyFaceJoint(['hum_brow_l', 'brow_l'], cue.browL ?? preset.browL)
      applyFaceJoint(['hum_brow_r', 'brow_r'], cue.browR ?? preset.browR)
      applyFaceJoint(['hum_eyelid_l', 'eyelid_l'], cue.eyelidL ?? preset.eyelidL)
      applyFaceJoint(['hum_eyelid_r', 'eyelid_r'], cue.eyelidR ?? preset.eyelidR)

      // Eye-gaze + eye-leads-head anticipation
      let eyeYawDeg = cue.eyeYaw
      let eyePitchDeg = cue.eyePitch
      let headFollowYaw = 0
      let headFollowPitch = 0
      if (cue.gazeAt !== undefined) {
        let aimPt: Vec3 | null = null
        if (Array.isArray(cue.gazeAt) && cue.gazeAt.length === 3) {
          aimPt = [cue.gazeAt[0], cue.gazeAt[1], cue.gazeAt[2]]
        } else if (typeof cue.gazeAt === 'string') {
          const tNode = hierarchy.byName.get(cue.gazeAt) ?? hierarchy.nodeByJointName.get(cue.gazeAt)
          if (tNode) {
            const tPose = actors.get(tNode.path)
            aimPt = tPose ? tPose.worldCenterMm : tNode.centerMm
          }
        }
        if (aimPt) {
          const headRef =
            resolveScopedJoint(hierarchy, actorNode, 'hum_head_yaw')?.node ??
            resolveScopedJoint(hierarchy, actorNode, 'hum_eye_yaw')?.node ??
            actorNode
          const headOrigin: Vec3 = [headRef.originMm[0], headRef.originMm[1], headRef.originMm[2]]
          const dir = sub3(aimPt, headOrigin)
          const horiz = Math.hypot(dir[0], dir[1])
          if (horiz > 1e-3 || Math.abs(dir[2]) > 1e-3) {
            const restFwd = forwardAxisToYawDeg(cue.forwardAxis ?? '+Y')
            const rawYaw = normalizeAngleDeltaDeg((Math.atan2(dir[1], dir[0]) * 180) / Math.PI - restFwd)
            const rawPitch = (Math.atan2(dir[2], Math.max(1e-3, horiz)) * 180) / Math.PI
            eyeYawDeg = Math.max(-35, Math.min(35, rawYaw))
            eyePitchDeg = Math.max(-25, Math.min(25, rawPitch))
            // Eye-leads-head: head begins following after `eyeLeadS` (default 0.12 s)
            const eyeLeadS = typeof cue.eyeLeadS === 'number' && Number.isFinite(cue.eyeLeadS) && cue.eyeLeadS >= 0 ? cue.eyeLeadS : 0.12
            const headElapsed = tS - (t0 + eyeLeadS)
            if (headElapsed > 0) {
              const headU = applyEase(Math.min(1, headElapsed / Math.max(0.08, blendS * 2)), 'in_out')
              headFollowYaw = Math.max(-45, Math.min(45, rawYaw * 0.45)) * headU
              headFollowPitch = Math.max(-25, Math.min(25, rawPitch * 0.35)) * headU
            }
          }
        }
      }
      applyFaceJoint(['hum_eye_yaw', 'eye_yaw'], eyeYawDeg)
      applyFaceJoint(['hum_eye_pitch', 'eye_pitch'], eyePitchDeg)
      if (Math.abs(headFollowYaw) > 0.1) applyFaceJoint(['hum_head_yaw', 'head_yaw'], headFollowYaw)
      if (Math.abs(headFollowPitch) > 0.1) applyFaceJoint(['hum_head_pitch', 'head_pitch'], headFollowPitch)

      // Laika-style replacement mouth plate swap (show chosen plate, hide sibling mouth plates)
      const chosenMouth = cue.mouth ?? preset.mouth
      if (chosenMouth) {
        const foundPlates: Array<{ name: string; node: ParsedActorNode }> = []
        const walkPlates = (n: ParsedActorNode) => {
          const low = n.nodeName.toLowerCase().replace(/(?:\.\d{3}|_\d+)$/, '')
          for (const mp of MOUTH_PLATE_NAMES) {
            if (low === mp || low.endsWith(`_${mp}`)) {
              foundPlates.push({ name: mp, node: n })
              break
            }
          }
          for (const c of n.children) walkPlates(c)
        }
        walkPlates(actorNode)
        if (foundPlates.length > 0) {
          for (const fp of foundPlates) {
            const pRes = ensureActor(fp.node.path)
            if (!pRes) continue
            ensureSubtree(pRes.node)
            pRes.pose.visible = fp.name === chosenMouth
          }
        }
      }
      continue
    }

    // ---- glow (per-actor / per-sub-mesh emissive override across Three.js & Blender EEVEE)
    if (cue.verb === 'glow') {
      const targetNames: string[] = []
      if (typeof cue.target === 'string' && cue.target.trim()) targetNames.push(cue.target.trim())
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === 'string' && tn.trim() && !targetNames.includes(tn.trim())) {
            targetNames.push(tn.trim())
          }
        }
      }
      if (targetNames.length === 0) continue
      const durationS = Math.max(0.1, spec.durationS || 12)
      const glowT0 = typeof cue.t === 'number' && Number.isFinite(cue.t) ? Math.max(0, cue.t) : t0
      const glowT1 = typeof cue.t === 'number' && Number.isFinite(cue.t) ? durationS : t1
      if (tS + 1e-6 < glowT0 || tS > glowT1 + 1e-6) continue

      const u = Math.max(0, Math.min(1, (tS - glowT0) / Math.max(1e-6, glowT1 - glowT0)))
      const eu = applyEase(u, cue.ease ?? 'linear')
      let glowIntensity = 3.5
      if (typeof cue.intensity === 'number' && Number.isFinite(cue.intensity)) {
        glowIntensity = cue.intensity
      } else if (Array.isArray(cue.intensity) && cue.intensity.length >= 2) {
        glowIntensity = cue.intensity[0]! + (cue.intensity[1]! - cue.intensity[0]!) * eu
      }
      if (cue.flicker) {
        const flickPeriod =
          typeof cue.flicker.periodS === 'number' && Number.isFinite(cue.flicker.periodS) && cue.flicker.periodS > 0
            ? cue.flicker.periodS
            : resolvePeriodS(cue, spec, 0)
        if (flickPeriod > 0) {
          glowIntensity *= 1 + cue.flicker.amp * Math.sin((2 * Math.PI * (tS - glowT0)) / flickPeriod)
        }
      }
      glowIntensity = nz(Math.max(0, glowIntensity))
      const glowColor =
        typeof cue.color === 'string'
          ? normalizeHexColor(cue.color, '#ffaa33')
          : Array.isArray(cue.color) && cue.color.length >= 2
            ? lerpHex(cue.color[0]!, cue.color[1]!, eu)
            : '#ffaa33'
      const nextState: 'solid' | ActorMaterialOverride =
        glowIntensity <= 1e-4
          ? 'solid'
          : { mode: 'emissive', color: glowColor, opacity: 1, intensity: glowIntensity }
      for (const tn of targetNames) {
        const res = ensureActor(tn)
        if (!res) continue
        ensureSubtree(res.node)
        res.pose.ownMaterialState = nextState
      }
      continue
    }

    if (cue.verb === 'foot_lock') {
      const actorName = cue.target ?? cue.actor ?? ''
      const actorNode = hierarchy.byName.get(actorName)
      if (!actorNode) continue
      if (tS < t0 || tS > t1) continue
      ensureSubtree(hierarchy.byName.get(actorNode.rootPath) ?? actorNode)
      const stance = cue.stance === 'left' || cue.stance === 'right' ? cue.stance : 'both'
      pendingFootLocks.push({
        actorNode: hierarchy.byName.get(actorNode.rootPath) ?? actorNode,
        stance,
        groundZ: typeof cue.groundZ === 'number' && Number.isFinite(cue.groundZ) ? cue.groundZ : groundZ,
        footTargetL: Array.isArray(cue.footTargetL) && cue.footTargetL.length === 3 ? cue.footTargetL : null,
        footTargetR: Array.isArray(cue.footTargetR) && cue.footTargetR.length === 3 ? cue.footTargetR : null,
        flatFeet: cue.flatFeet !== false,
        t0,
        t1,
        blendS: typeof cue.blendS === 'number' && Number.isFinite(cue.blendS) && cue.blendS >= 0 ? cue.blendS : 0.25,
        ease: cue.ease,
      })
      continue
    }

    if (cue.verb === 'turn') {
      if (tS < t0) continue
      const res = ensureActor(cue.target ?? cue.actor ?? '')
      if (!res) continue
      const { node, pose } = res
      const u = Math.max(0, Math.min(1, (Math.min(tS, t1) - t0) / Math.max(1e-6, span)))
      const eu = applyEase(u, cue.ease ?? 'in_out')
      const fromDeg = typeof cue.from === 'number' && Number.isFinite(cue.from) ? cue.from : 0
      let targetYawDeg: number | null = null
      if (typeof cue.rzDeg === 'number' && Number.isFinite(cue.rzDeg)) {
        targetYawDeg = cue.rzDeg
      } else if (typeof cue.deg === 'number' && Number.isFinite(cue.deg)) {
        targetYawDeg = cue.deg
      } else if (cue.face !== undefined) {
        targetYawDeg = resolveFaceYawDeg(node, cue.face, cue.forwardAxis)
      }
      if (targetYawDeg !== null) {
        pose.pivotMm = resolvePivot(node, cue.pivot ?? 'bottom')
        pose.rotationDeg[2] = nz(pose.rotationDeg[2]! + fromDeg + (targetYawDeg - fromDeg) * eu)
        pose.moved = true
        pose.localMoved = true
      }
      if (cue.groundSnap !== false) {
        pose.footContact = true
        pose.groundClamped = true
      }
      continue
    }

    if (cue.verb === 'swap') {
      if (!Array.isArray(cue.variants) || cue.variants.length === 0) continue
      const parentActor =
        cue.target && cue.target !== '__scene__' ? (hierarchy.byName.get(cue.target) ?? null) : null
      const resolvedVariants = cue.variants
        .map((v) => ({ name: v, node: resolveSwapVariant(hierarchy, parentActor, v) }))
        .filter((x): x is { name: string; node: ParsedActorNode } => x.node !== null)
      if (resolvedVariants.length === 0) continue

      const mode = cue.mode ?? 'exclusive'
      let activeIdx = 0
      const inWindow = tS >= t0 && tS <= t1

      if (Array.isArray(cue.swapKeys) && cue.swapKeys.length > 0) {
        const sortedKeys = [...cue.swapKeys].sort((a, b) => a[0] - b[0])
        let chosen: string | number = sortedKeys[0]![1]
        for (const [kt, val] of sortedKeys) {
          if (tS + 1e-6 >= kt) chosen = val
          else break
        }
        if (typeof chosen === 'number') {
          activeIdx = Math.max(0, Math.min(resolvedVariants.length - 1, Math.trunc(chosen)))
        } else {
          const hitIdx = resolvedVariants.findIndex(
            (rv) => rv.name === chosen || rv.node.nodeName === chosen || rv.node.path === chosen,
          )
          activeIdx = hitIdx >= 0 ? hitIdx : 0
        }
      } else {
        let stepDurS: number
        if (typeof cue.stepS === 'number' && cue.stepS > 0) {
          stepDurS = cue.stepS
        } else if (
          typeof cue.stepBeats === 'number' &&
          cue.stepBeats > 0 &&
          typeof spec.bpm === 'number' &&
          spec.bpm > 0
        ) {
          stepDurS = beatToSeconds(cue.stepBeats, spec.bpm)
        } else if (typeof cue.fps === 'number' && Number.isFinite(cue.fps) && cue.fps > 0) {
          stepDurS = 1 / cue.fps
        } else if (typeof spec.stepFps === 'number' && Number.isFinite(spec.stepFps) && spec.stepFps > 0) {
          stepDurS = 1 / spec.stepFps
        } else {
          stepDurS = 1 / 8
        }
        const elapsed = Math.max(0, Math.min(tS, t1) - t0)
        const rawStep = Math.floor(elapsed / Math.max(1e-4, stepDurS) + 1e-9)
        const shouldLoop = typeof cue.loop === 'boolean' ? cue.loop : mode === 'exclusive'
        activeIdx = shouldLoop
          ? rawStep % resolvedVariants.length
          : Math.min(resolvedVariants.length - 1, rawStep)
      }

      for (let i = 0; i < resolvedVariants.length; i++) {
        const res = ensureActor(resolvedVariants[i]!.node.path)
        if (!res) continue
        if (mode === 'cumulative') {
          res.pose.visible = tS < t0 ? false : i <= activeIdx
        } else {
          res.pose.visible = inWindow || tS > t1 ? i === activeIdx : i === 0
        }
        res.pose.moved = true
      }
      continue
    }

    if (cue.verb === 'hide') {
      const targetNames: string[] = []
      if (typeof cue.target === 'string' && cue.target.trim()) targetNames.push(cue.target.trim())
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === 'string' && tn.trim() && !targetNames.includes(tn.trim())) {
            targetNames.push(tn.trim())
          }
        }
      }
      if (targetNames.length === 0) continue

      const durationS = Math.max(0.1, spec.durationS || 12)
      const hasExplicitWindow = cue.t !== undefined || cue.beats !== undefined
      // Scalar t (e.g. t: 64) means "from tS onward until end of reel"
      const hideT0 = typeof cue.t === 'number' && Number.isFinite(cue.t) ? Math.max(0, cue.t) : t0
      const hideT1 = typeof cue.t === 'number' && Number.isFinite(cue.t) ? durationS : t1
      const inWindow = tS + 1e-6 >= hideT0 && tS <= hideT1 + 1e-6

      let nextVisible: boolean | null = null
      if (Array.isArray(cue.visKeys) && cue.visKeys.length > 0) {
        const sortedKeys = [...cue.visKeys]
          .filter((k): k is [number, boolean | number] => Array.isArray(k) && k.length >= 2 && Number.isFinite(k[0]))
          .sort((a, b) => a[0] - b[0])
        if (sortedKeys.length > 0) {
          let chosen: boolean | number = sortedKeys[0]![1]
          for (const [kt, val] of sortedKeys) {
            if (tS + 1e-6 >= kt) chosen = val
            else break
          }
          nextVisible = Boolean(chosen)
        }
      } else if (cue.visible === true) {
        nextVisible = hasExplicitWindow ? inWindow : true
      } else {
        if (inWindow) nextVisible = false
      }

      if (nextVisible !== null) {
        for (const tn of targetNames) {
          const res = ensureActor(tn)
          if (!res) continue
          ensureSubtree(res.node)
          res.pose.visible = nextVisible
        }
      }
      continue
    }

    if (cue.verb === 'material' || cue.verb === 'wireframe') {
      const targetNames: string[] = []
      if (typeof cue.target === 'string' && cue.target.trim()) targetNames.push(cue.target.trim())
      if (Array.isArray(cue.targets)) {
        for (const tn of cue.targets) {
          if (typeof tn === 'string' && tn.trim() && !targetNames.includes(tn.trim())) {
            targetNames.push(tn.trim())
          }
        }
      }
      if (targetNames.length === 0) continue

      const durationS = Math.max(0.1, spec.durationS || 12)
      const matT0 = typeof cue.t === 'number' && Number.isFinite(cue.t) ? Math.max(0, cue.t) : t0
      const matT1 = typeof cue.t === 'number' && Number.isFinite(cue.t) ? durationS : t1
      const inWindow = tS + 1e-6 >= matT0 && tS <= matT1 + 1e-6

      let chosenStyle: 'solid' | NormalizedMaterialOverrideMode | null = null
      if (Array.isArray(cue.matKeys) && cue.matKeys.length > 0) {
        const sortedKeys = [...cue.matKeys]
          .filter((k) => Array.isArray(k) && k.length >= 2 && Number.isFinite(k[0]))
          .sort((a, b) => a[0] - b[0])
        if (sortedKeys.length > 0) {
          let chosen: unknown = sortedKeys[0]![1]
          for (const [kt, val] of sortedKeys) {
            if (tS + 1e-6 >= kt) chosen = val
            else break
          }
          chosenStyle = normalizeMaterialStyle(chosen)
        }
      } else if (inWindow) {
        chosenStyle = normalizeMaterialStyle(cue.style ?? 'wireframe') ?? 'wireframe'
      }

      if (chosenStyle !== null) {
        const rawColor = Array.isArray(cue.color) ? cue.color[0] : cue.color
        const color = normalizeHexColor(rawColor, DEFAULT_WIREFRAME_COLOR)
        const opacity =
          typeof cue.opacity === 'number' && Number.isFinite(cue.opacity)
            ? Math.max(0.05, Math.min(1, cue.opacity))
            : 1
        const thicknessMm =
          typeof cue.thicknessMm === 'number' && Number.isFinite(cue.thicknessMm) && cue.thicknessMm > 0
            ? Math.max(0.5, Math.min(50, cue.thicknessMm))
            : undefined
        const nextState: 'solid' | ActorMaterialOverride =
          chosenStyle === 'solid'
            ? 'solid'
            : {
                mode: chosenStyle,
                color,
                opacity,
                ...(thicknessMm !== undefined ? { thicknessMm } : {}),
                ...(chosenStyle === 'emissive'
                  ? {
                      intensity:
                        typeof cue.intensity === 'number' && Number.isFinite(cue.intensity)
                          ? Math.max(0.05, cue.intensity)
                          : 3.5,
                    }
                  : {}),
              }
        for (const tn of targetNames) {
          const res = ensureActor(tn)
          if (!res) continue
          ensureSubtree(res.node)
          res.pose.ownMaterialState = nextState
        }
      }
      continue
    }

    if (cue.verb === 'text_card') {
      // Timed text cards are exported to .srt/.json sidecars & shown in UI HUD (no 3D transform).
      continue
    }

    if (cue.verb === 'light_cue') {
      if (tS < t0 || tS > t1) continue
      const lightTarget = cue.target ?? ''
      const u = Math.max(0, Math.min(1, (tS - t0) / span))
      const eu = applyEase(u, cue.ease ?? 'linear')
      const entry = lights.get(lightTarget) ?? { name: lightTarget, intensityScale: 1, colorHex: null }
      let scale = entry.intensityScale
      if (typeof cue.intensity === 'number') {
        scale = cue.intensity
      } else if (Array.isArray(cue.intensity) && cue.intensity.length >= 2) {
        scale = cue.intensity[0]! + (cue.intensity[1]! - cue.intensity[0]!) * eu
      }
      if (cue.flicker) {
        const flickPeriod =
          typeof cue.flicker.periodS === 'number' && Number.isFinite(cue.flicker.periodS) && cue.flicker.periodS > 0
            ? cue.flicker.periodS
            : typeof cue.flicker.periodBeats === 'number' &&
                Number.isFinite(cue.flicker.periodBeats) &&
                cue.flicker.periodBeats > 0 &&
                typeof spec.bpm === 'number' &&
                spec.bpm > 0
              ? beatToSeconds(cue.flicker.periodBeats, spec.bpm)
              : resolvePeriodS(cue, spec, 0)
        if (flickPeriod > 0) {
          scale *= 1 + cue.flicker.amp * Math.sin((2 * Math.PI * (tS - t0)) / flickPeriod)
        }
      }
      entry.intensityScale = nz(Math.max(0, scale))
      if (typeof cue.color === 'string') {
        entry.colorHex = cue.color
      } else if (Array.isArray(cue.color) && cue.color.length >= 2) {
        entry.colorHex = lerpHex(cue.color[0]!, cue.color[1]!, eu)
      }
      lights.set(lightTarget, entry)
      continue
    }

    if (cue.verb === 'hand_lock') {
      const fromName = typeof cue.from === 'string' && cue.from.trim() ? cue.from.trim() : (cue.target ?? '')
      if (fromName && cue.to !== undefined && tS >= t0 && tS <= t1) {
        const hlMode =
          cue.mode === 'palm_to_palm' ||
          cue.mode === 'palm_to_target' ||
          cue.mode === 'midpoint' ||
          cue.mode === 'follow' ||
          cue.mode === 'position'
            ? cue.mode
            : undefined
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
          clearancePlaneZ:
            typeof cue.clearancePlaneZ === 'number' && Number.isFinite(cue.clearancePlaneZ)
              ? cue.clearancePlaneZ
              : undefined,
          ease: cue.ease,
          allowContact: cue.allowContact,
          maxDriftMm: cue.maxDriftMm,
        })
      }
      continue
    }

    if (cue.verb === 'look_at' || cue.verb === 'attach') continue

    // ---- pose_frame (whole-body articulated keyframes + handL/handR semantic presets)
    if (cue.verb === 'pose_frame') {
      const actorName = cue.actor ?? cue.target ?? ''
      const actorRes = ensureActor(actorName)
      if (!actorRes) continue
      const { node: actorNode, pose: actorPose } = actorRes
      if (cue.groundClamp) actorPose.groundClamped = true
      if (cue.footContact) actorPose.footContact = true

      if (Array.isArray(cue.frames) && cue.frames.length > 0) {
        const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats)
        if (hasWindow && tS < t0) continue
        const evalT = hasWindow ? Math.min(tS, t1) : tS
        // Collect per-joint keyframe tracks across frames (expanding handL/handR presets)
        const trackMap = new Map<string, { keys: PoseKey[]; ease?: EaseKind }>()
        const sortedFrames = [...cue.frames].sort(
          (a, b) => resolvePoseFrameTime(a, spec) - resolvePoseFrameTime(b, spec),
        )
        for (const fr of sortedFrames) {
          const frT = resolvePoseFrameTime(fr, spec)
          const expanded = expandPoseFrameJoints(
            hierarchy,
            actorNode,
            fr.joints,
            fr.handL,
            fr.handR,
            resolveScopedJoint,
          )
          for (const [jKey, degVal] of Object.entries(expanded)) {
            if (typeof degVal !== 'number' || !Number.isFinite(degVal)) continue
            let entry = trackMap.get(jKey)
            if (!entry) {
              entry = { keys: [], ease: fr.ease ?? cue.ease }
              trackMap.set(jKey, entry)
            }
            entry.keys.push([frT, degVal])
          }
        }
        const overlapS = typeof cue.overlapS === 'number' && Number.isFinite(cue.overlapS) && cue.overlapS > 0 ? cue.overlapS : 0
        for (const [jKey, track] of trackMap) {
          const resolved = resolveScopedJoint(hierarchy, actorNode, jKey)
          if (!resolved) continue
          const lagS = overlapS > 0 ? jointDistalTier(jKey) * overlapS : 0
          const laggedT = lagS > 0 ? Math.max(t0, evalT - lagS) : evalT
          const angle = evalPoseKeys(track.keys, laggedT, track.ease ?? cue.ease, cue.interp)
          applyJointAngle(resolved.node, resolved.jointMeta, angle)
        }
      } else if ((cue.joints && typeof cue.joints === 'object') || cue.handL || cue.handR) {
        let g = groupedPoseFrames.get(actorNode.path)
        if (!g) {
          g = { actorNode, cues: [] }
          groupedPoseFrames.set(actorNode.path, g)
        }
        g.cues.push(cue)
      }
      continue
    }

    // ---- couple / couple_orbit (coupled partner frame)
    if (cue.verb === 'couple' || cue.verb === 'couple_orbit') {
      if (tS < t0) continue
      const leaderName = cue.actors?.[0] ?? cue.target
      const followerName = cue.actors?.[1] ?? cue.partner
      if (!leaderName || !followerName) continue
      const leaderRes = ensureActor(leaderName)
      const followerRes = ensureActor(followerName)
      if (!leaderRes || !followerRes) continue

      const clampedT = Math.min(tS, t1)
      const elapsed = clampedT - t0
      const u = Math.max(0, Math.min(1, elapsed / span))
      const eu = applyEase(u, cue.ease ?? 'in_out')

      const baseA = resolveAnchor(leaderRes.node, cue.anchor ?? 'bottom')
      const baseB = resolveAnchor(followerRes.node, cue.anchor ?? 'bottom')
      const curA = add3(baseA, leaderRes.pose.offsetMm)
      const curB = add3(baseB, followerRes.pose.offsetMm)

      const restMid: Vec3 = cue.center
        ? [nz(cue.center[0]), nz(cue.center[1]), nz(cue.center[2])]
        : [nz((curA[0] + curB[0]) / 2), nz((curA[1] + curB[1]) / 2), nz(Math.min(curA[2], curB[2]))]

      // 1. Evaluate virtual couple center C(t) and couple yaw deltaDeg
      let centerT: Vec3 = [...restMid]
      let wpYawDeg = 0
      if (Array.isArray(cue.waypoints) && cue.waypoints.length > 0) {
        const wp = evalWaypoints(cue.waypoints, clampedT, cue.interp)
        centerT = wp.pos
        if (wp.rzDeg !== null) wpYawDeg = wp.rzDeg
      } else if (cue.around !== undefined || typeof cue.radiusMm === 'number') {
        let orbitOrigin: Vec3 = [...restMid]
        if (Array.isArray(cue.around) && cue.around.length === 3) {
          orbitOrigin = [cue.around[0], cue.around[1], cue.around[2]]
        } else if (typeof cue.around === 'string') {
          const ref = hierarchy.byName.get(cue.around)
          if (ref) orbitOrigin = [ref.centerMm[0], ref.centerMm[1], restMid[2]]
        }
        const dx0 = restMid[0] - orbitOrigin[0]
        const dy0 = restMid[1] - orbitOrigin[1]
        const initR = Math.hypot(dx0, dy0)
        const radius = cue.radiusMm ?? (initR > 1 ? initR : 800)
        const baseAng =
          typeof cue.phaseDeg === 'number'
            ? (cue.phaseDeg * Math.PI) / 180
            : initR > 1
              ? Math.atan2(dy0, dx0)
              : 0
        const turns = cue.turns ?? 1
        const theta = baseAng + eu * turns * 2 * Math.PI
        centerT = [
          nz(orbitOrigin[0] + radius * Math.cos(theta)),
          nz(orbitOrigin[1] + radius * Math.sin(theta)),
          nz(restMid[2] + (cue.heightOffsetMm ?? 0)),
        ]
      }

      let extraSpinDeg = 0
      if (typeof cue.spinRpm === 'number') {
        extraSpinDeg += cue.spinRpm * 6 * elapsed
      }
      if (typeof cue.degPerS === 'number') {
        extraSpinDeg += cue.degPerS * elapsed
      }
      if (typeof cue.spinDeg === 'number') {
        extraSpinDeg += cue.spinDeg * eu
      } else if (cue.around === undefined && typeof cue.radiusMm !== 'number' && typeof cue.turns === 'number') {
        extraSpinDeg += cue.turns * 360 * eu
      }
      const totalYawDeg = nz(wpYawDeg + extraSpinDeg)

      // 2. Partner local offsets relative to couple center before rotation
      let vA: Vec3
      let vB: Vec3
      let baseYawA = leaderRes.pose.rotationDeg[2]
      let baseYawB = followerRes.pose.rotationDeg[2]

      if (typeof cue.separationMm === 'number') {
        const halfSep = cue.separationMm / 2
        const halfLat = (cue.lateralOffsetMm ?? 0) / 2
        vA = [-halfSep, -halfLat, 0]
        vB = [halfSep, halfLat, 0]
        if (cue.faceEachOther !== false) {
          baseYawA = 0
          baseYawB = 180
        }
      } else {
        vA = sub3(curA, restMid)
        vB = sub3(curB, restMid)
      }

      // 3. Rotate partner offsets around virtual couple pivot
      const rotMat = matRotateEulerDeg([0, 0, totalYawDeg])
      const worldA = add3(centerT, matTransformPoint(rotMat, vA))
      const worldB = add3(centerT, matTransformPoint(rotMat, vB))

      // 4. Optional supported lift & dip on follower
      const envelope = cue.pingPong ? 0.5 - 0.5 * Math.cos(2 * Math.PI * u) : eu
      const liftZ = typeof cue.liftMm === 'number' ? cue.liftMm * envelope : 0
      const dipDeg = (cue.dipDeg ?? cue.partnerPitchDeg ?? 0) * envelope
      worldB[2] = nz(worldB[2] + liftZ)

      // Set exact per-actor pivot=base, rotation, and offset so every point on both bodies
      // satisfies q(t) = centerT + R(totalYawDeg) * (q - restMid) with ZERO hand drift!
      leaderRes.pose.pivotMm = [...baseA]
      leaderRes.pose.offsetMm = sub3(worldA, baseA)
      leaderRes.pose.rotationDeg[2] = nz(baseYawA + totalYawDeg)
      leaderRes.pose.moved = true
      leaderRes.pose.localMoved = true

      followerRes.pose.pivotMm = [...baseB]
      followerRes.pose.offsetMm = sub3(worldB, baseB)
      followerRes.pose.rotationDeg[2] = nz(baseYawB + totalYawDeg)
      if (dipDeg !== 0) {
        followerRes.pose.rotationDeg[1] = nz(followerRes.pose.rotationDeg[1]! + dipDeg)
      }
      followerRes.pose.moved = true
      followerRes.pose.localMoved = true
      if (Math.abs(liftZ) > 5) {
        followerRes.pose.hasVerticalLift = true
      }

      if (cue.groundClamp) {
        leaderRes.pose.groundClamped = true
        if (liftZ <= 0) followerRes.pose.groundClamped = true
      }
      if (cue.footContact) {
        leaderRes.pose.footContact = true
        if (liftZ <= 0) followerRes.pose.footContact = true
      }
      if (cue.allowContact !== false && tS <= t1) {
        if (!leaderRes.pose.coupledWith.includes(followerRes.node.rootPath)) {
          leaderRes.pose.coupledWith.push(followerRes.node.rootPath)
        }
        if (!followerRes.pose.coupledWith.includes(leaderRes.node.rootPath)) {
          followerRes.pose.coupledWith.push(leaderRes.node.rootPath)
        }
      }
      if (cue.handLink && tS <= t1) {
        const hl: HandLinkSpec = cue.handLink
        const fromNode = hierarchy.byName.get(hl.from) ?? hierarchy.nodeByJointName.get(hl.from)
        const toNode = hierarchy.byName.get(hl.to) ?? hierarchy.nodeByJointName.get(hl.to)
        if (hl.active || hl.mode) {
          pendingHandLocks.push({
            cueId: cue.id,
            from: hl.from,
            to: hl.to,
            t0,
            t1,
            mode: hl.mode ?? 'palm_to_palm',
            handPose: hl.handPose,
            partnerHandPose: hl.partnerHandPose,
            blendS: hl.blendS ?? 0.3,
            offsetMm: hl.offsetMm,
            pole: hl.pole,
            ease: cue.ease,
            allowContact: cue.allowContact,
            maxDriftMm: hl.maxDriftMm,
          })
        } else if (fromNode && toNode) {
          ensureSubtree(hierarchy.byName.get(fromNode.rootPath) ?? fromNode)
          ensureSubtree(hierarchy.byName.get(toNode.rootPath) ?? toNode)
          handLinks.push({
            cueId: cue.id,
            fromPath: fromNode.path,
            toPath: toNode.path,
            maxDriftMm: typeof hl.maxDriftMm === 'number' && hl.maxDriftMm > 0 ? hl.maxDriftMm : 140,
          })
        }
      }
      continue
    }

    // ---- pose (s3d_joint: single transition, keys[], or wave)
    if (cue.verb === 'pose') {
      const resolvedPose = resolvePoseTarget(hierarchy, cue.target ?? '', cue.joint)
      if (!resolvedPose) continue
      const { node, jointMeta } = resolvedPose

      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats)
      if (hasWindow && tS < t0) continue
      const clampedT = Math.min(tS, t1)
      const elapsed = clampedT - t0

      let angle = 0
      let applied = false

      if (Array.isArray(cue.keys) && cue.keys.length > 0) {
        angle += evalPoseKeys(cue.keys, clampedT, cue.ease, cue.interp)
        applied = true
      }

      if (cue.wave) {
        if (tS >= t0 && tS <= t1) {
          angle += evalWave(
            cue.wave,
            cue.ampDeg ?? 10,
            resolvePeriodS(cue, spec, 2.0),
            tS - t0,
            span,
            cue.phaseDeg,
            cue.phase,
            cue.offsetDeg ?? 0,
            cue.fadeInS ?? 0,
            cue.fadeOutS ?? 0,
          )
          applied = true
        } else if (!applied) {
          continue
        }
      }

      if (!applied) {
        const fromDeg = typeof cue.from === 'number' ? cue.from : 0
        const toDeg =
          cue.toDeg ??
          (typeof (cue as unknown as { to?: number }).to === 'number'
            ? (cue as unknown as { to: number }).to
            : 0)
        let u: number
        if (cue.pingPong) {
          const period = Math.max(0.2, resolvePeriodS(cue, spec, span))
          u = 0.5 - 0.5 * Math.cos((2 * Math.PI * elapsed) / period)
        } else {
          u = applyEase(Math.max(0, Math.min(1, elapsed / span)), cue.ease ?? 'in_out')
        }
        angle = fromDeg + (toDeg - fromDeg) * u
      }

      applyJointAngle(node, jointMeta, angle, cue.axis)
      continue
    }

    // ---- action (sealed wk.action.v1 motion clip replay)
    if (cue.verb === 'action') {
      const clipSlug = typeof cue.clip === 'string' ? cue.clip.trim() : ''
      const pinKey = clipSlug && typeof cue.clipSha256 === 'string' && cue.clipSha256.trim() ? `${clipSlug}@${cue.clipSha256.trim()}` : ''
      const clip =
        opts?.actionClips?.[`__cue__:${cue.id}`] ??
        (pinKey ? opts?.actionClips?.[pinKey] : undefined) ??
        (clipSlug ? opts?.actionClips?.[clipSlug] : undefined)
      if (!clip || !clip.channels) continue
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats)
      if (hasWindow && tS < t0) continue
      const clampedT = Math.min(tS, t1)
      const trimStart = Math.max(0, cue.trim?.[0] ?? 0)
      const trimEnd = Math.max(trimStart + 0.001, cue.trim?.[1] ?? Math.max(0.001, clip.durationS))
      const clipSpan = Math.max(0.001, trimEnd - trimStart)
      const speed = Math.max(0.05, Math.min(20, cue.speed ?? 1))
      const rawElapsed = Math.max(0, (clampedT - t0) * speed)
      const localT = cue.loopClip
        ? trimStart + (((rawElapsed % clipSpan) + clipSpan) % clipSpan)
        : trimStart + Math.min(clipSpan, rawElapsed)
      const gain = typeof cue.gain === 'number' && Number.isFinite(cue.gain) ? cue.gain : 1
      let env = 1
      if (cue.fadeInS && cue.fadeInS > 0) env *= Math.min(1, Math.max(0, (clampedT - t0) / cue.fadeInS))
      if (cue.fadeOutS && cue.fadeOutS > 0 && hasWindow) env *= Math.min(1, Math.max(0, (t1 - clampedT) / cue.fadeOutS))
      const mult = gain * env
      if (Math.abs(mult) < 1e-6) continue

      const targetActor = cue.target ?? cue.actor ?? ''
      const actorNode = targetActor ? (hierarchy.byName.get(targetActor) ?? null) : null
      if (!actorNode) continue
      for (const [chName, keys] of Object.entries(clip.channels)) {
        if (!Array.isArray(keys) || keys.length === 0) continue
        const mapped = cue.jointMap?.[chName] ?? chName
        const bound = resolveStrictScopedJoint(hierarchy, actorNode, mapped)
        if (!bound.ok) continue
        const angle = evalPoseKeys(keys, localT, 'linear', 'linear') * mult
        applyJointAngle(bound.node, bound.jointMeta, angle)
      }
      continue
    }

    const cueTarget = cue.target ?? ''
    const resolved = ensureActor(cueTarget)
    if (!resolved) continue
    const { node, pose } = resolved

    if (cue.verb === 'scale') {
      const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats)
      if (hasWindow && tS < t0) continue
      const clampedT = Math.min(tS, t1)
      let s = 1
      if (Array.isArray(cue.keys) && cue.keys.length > 0) {
        s = evalPoseKeys(cue.keys, clampedT, cue.ease, cue.interp)
      } else if (Array.isArray(cue.scale) && cue.scale.length >= 2) {
        const u = applyEase(Math.max(0, Math.min(1, (clampedT - t0) / span)), cue.ease ?? 'in_out')
        s = cue.scale[0]! + (cue.scale[1]! - cue.scale[0]!) * u
      } else {
        const s0 = typeof cue.from === 'number' ? cue.from : 1
        const s1 =
          typeof cue.toScale === 'number'
            ? cue.toScale
            : typeof cue.scale === 'number'
              ? cue.scale
              : 1
        const u = applyEase(Math.max(0, Math.min(1, (clampedT - t0) / span)), cue.ease ?? 'in_out')
        s = s0 + (s1 - s0) * u
      }
      const clampedScale = Math.max(0.005, Math.min(100, Number.isFinite(s) ? s : 1))
      pose.scale = nz(pose.scale * clampedScale)
      pose.pivotMm = cue.pivot === 'origin' ? [...node.originMm] : cue.pivot === 'bottom' ? [node.centerMm[0], node.centerMm[1], node.bboxMm.min[2]] : Array.isArray(cue.pivot) ? [...cue.pivot] : [...node.centerMm]
      pose.moved = true
      pose.localMoved = true
      continue
    }

    if (cue.verb === 'spin') {
      if (tS < t0) continue
      const elapsed = Math.min(tS, t1) - t0
      let angleDeg = 0
      if (cue.follows && spinDegByCueTarget.has(cue.follows)) {
        angleDeg = spinDegByCueTarget.get(cue.follows)! * (cue.gearRatio ?? 1)
      } else if (typeof cue.rpm === 'number') {
        angleDeg = cue.rpm * 6 * elapsed
      } else if (typeof cue.degPerS === 'number') {
        angleDeg = cue.degPerS * elapsed
      } else if (typeof cue.deg === 'number') {
        const u = Math.max(0, Math.min(1, elapsed / span))
        angleDeg = cue.deg * applyEase(u, cue.ease ?? 'linear')
      }
      const axisVec = resolveAxisSpecToVec(cue.axis) ?? [0, 0, 1]
      const cardinal = cardinalFromUnitVec(axisVec)
      pose.pivotMm = resolvePivot(node, cue.pivot ?? 'center')
      if (cardinal) {
        pose.rotationDeg[cardinal.idx] = nz(pose.rotationDeg[cardinal.idx]! + angleDeg * cardinal.sign)
      } else {
        if (!pose.axisRotations) pose.axisRotations = []
        pose.axisRotations.push({ axis: axisVec, deg: nz(angleDeg) })
      }
      pose.moved = true
      pose.localMoved = true
      spinDegByCueTarget.set(cueTarget, angleDeg)
      spinDegByCueTarget.set(cue.id, angleDeg)
      continue
    }

    if (cue.verb === 'bob') {
      if (tS < t0 || tS > t1) continue
      const period = Math.max(0.1, resolvePeriodS(cue, spec, 3.0))
      const phase = typeof cue.phaseDeg === 'number' ? (cue.phaseDeg * Math.PI) / 180 : (cue.phase ?? 0)
      const theta = (2 * Math.PI * (tS - t0)) / period + phase
      const amp = cue.ampMm ?? 40
      const axisVec = resolveAxisSpecToVec(cue.axis) ?? [0, 0, 1]
      const delta = amp * Math.sin(theta)
      pose.offsetMm[0] = nz(pose.offsetMm[0] + axisVec[0] * delta)
      pose.offsetMm[1] = nz(pose.offsetMm[1] + axisVec[1] * delta)
      pose.offsetMm[2] = nz(pose.offsetMm[2] + axisVec[2] * delta)
      if (typeof cue.pitchDeg === 'number') {
        pose.rotationDeg[0] = nz(pose.rotationDeg[0]! + cue.pitchDeg * Math.cos(theta))
      }
      if (typeof cue.rollDeg === 'number') {
        pose.rotationDeg[1] = nz(pose.rotationDeg[1]! + cue.rollDeg * Math.sin(theta))
      }
      pose.moved = true
      pose.localMoved = true
      continue
    }

    if (cue.verb === 'orbit') {
      if (tS < t0) continue
      const u = Math.max(0, Math.min(1, (Math.min(tS, t1) - t0) / span))
      const eu = applyEase(u, cue.ease ?? 'linear')
      let center: Vec3 = [0, 0, node.centerMm[2]]
      if (Array.isArray(cue.around) && cue.around.length === 3) {
        center = [cue.around[0], cue.around[1], cue.around[2]]
      } else if (typeof cue.around === 'string') {
        const ref = hierarchy.byName.get(cue.around)
        if (ref) center = [ref.centerMm[0], ref.centerMm[1], node.centerMm[2]]
      }
      const dx0 = node.centerMm[0] - center[0]
      const dy0 = node.centerMm[1] - center[1]
      const initR = Math.hypot(dx0, dy0)
      const radius = cue.radiusMm ?? (initR > 1 ? initR : 1000)
      const baseAngle =
        typeof cue.phaseDeg === 'number'
          ? (cue.phaseDeg * Math.PI) / 180
          : initR > 1
            ? Math.atan2(dy0, dx0)
            : 0
      const turns = cue.turns ?? 1
      const theta = baseAngle + eu * turns * 2 * Math.PI
      const targetX = center[0] + radius * Math.cos(theta)
      const targetY = center[1] + radius * Math.sin(theta)
      const targetZ = node.centerMm[2] + (cue.heightOffsetMm ?? 0)
      pose.offsetMm = add3(pose.offsetMm, [
        targetX - node.centerMm[0],
        targetY - node.centerMm[1],
        targetZ - node.centerMm[2],
      ])
      if (cue.faceMotion !== false) {
        const tangentYawDeg = ((theta + (turns >= 0 ? Math.PI / 2 : -Math.PI / 2)) * 180) / Math.PI
        pose.rotationDeg[2] = nz(tangentYawDeg)
      }
      if (typeof cue.bankDeg === 'number') {
        pose.rotationDeg[1] = nz(pose.rotationDeg[1]! + (turns >= 0 ? cue.bankDeg : -cue.bankDeg))
      }
      pose.moved = true
      pose.localMoved = true
      continue
    }

    if (cue.verb === 'move') {
      if (Array.isArray(cue.waypoints) && cue.waypoints.length > 0) {
        // Absolute trajectory mode: waypoints [[t, x, y, z, rz?], ...]
        const hasWindow = Array.isArray(cue.t) || Array.isArray(cue.beats)
        if (hasWindow && tS < t0) continue
        const evalT = hasWindow ? Math.min(tS, t1) : tS
        const wp = evalWaypoints(cue.waypoints, evalT, cue.interp)
        const refAnchor = resolveAnchor(node, cue.anchor ?? 'bottom')
        pose.pivotMm = [...refAnchor]
        pose.offsetMm = sub3(wp.pos, refAnchor)
        if (cue.autoYaw && wp.tangentXY) {
          const headingDeg = (Math.atan2(wp.tangentXY[1], wp.tangentXY[0]) * 180) / Math.PI
          const restOffset = forwardAxisToYawDeg(cue.forwardAxis ?? '+Y')
          pose.rotationDeg[2] = nz(normalizeAngleDeltaDeg(headingDeg - restOffset))
        } else if (wp.rzDeg !== null) {
          pose.rotationDeg[2] = wp.rzDeg
        } else if (cue.faceMotion && wp.tangentXY) {
          const headingDeg = (Math.atan2(wp.tangentXY[1], wp.tangentXY[0]) * 180) / Math.PI
          const restOffset = cue.forwardAxis ? forwardAxisToYawDeg(cue.forwardAxis) : 0
          pose.rotationDeg[2] = nz(restOffset ? normalizeAngleDeltaDeg(headingDeg - restOffset) : headingDeg)
        }
        if (wp.pos[2] - groundZ > 30) {
          pose.hasVerticalLift = true
        }
        if (cue.groundClamp) pose.groundClamped = true
        if (cue.footContact) pose.footContact = true
        pose.moved = true
        pose.localMoved = true
        continue
      }

      if (tS < t0) continue
      const u = Math.max(0, Math.min(1, (Math.min(tS, t1) - t0) / span))
      const eu = applyEase(u, cue.ease ?? 'in_out')
      let delta: Vec3 = [0, 0, 0]
      if (Array.isArray(cue.by) && cue.by.length === 3) {
        delta = [cue.by[0], cue.by[1], cue.by[2]]
      } else if (Array.isArray(cue.to) && cue.to.length === 3) {
        delta = sub3([cue.to[0], cue.to[1], cue.to[2]], node.centerMm)
      } else if (typeof cue.toward === 'string') {
        const ref = hierarchy.byName.get(cue.toward)
        if (ref) {
          const raw = sub3(ref.centerMm, node.centerMm)
          const dist = len3(raw)
          const stop = cue.stopDistanceMm ?? 0
          const travel = Math.max(0, dist - stop)
          if (dist > 1e-3) {
            delta = [(raw[0] / dist) * travel, (raw[1] / dist) * travel, (raw[2] / dist) * travel]
          }
        }
      }
      const arcZ = typeof cue.arcMm === 'number' ? 4 * cue.arcMm * u * (1 - u) : 0
      if (arcZ > 5 || delta[2] * eu > 30) {
        pose.hasVerticalLift = true
      }
      pose.offsetMm = add3(pose.offsetMm, [delta[0] * eu, delta[1] * eu, delta[2] * eu + arcZ])
      if (cue.autoYaw && (Math.abs(delta[0]) > 1e-3 || Math.abs(delta[1]) > 1e-3)) {
        const headingDeg = (Math.atan2(delta[1], delta[0]) * 180) / Math.PI
        const restOffset = forwardAxisToYawDeg(cue.forwardAxis ?? '+Y')
        pose.rotationDeg[2] = nz(normalizeAngleDeltaDeg(headingDeg - restOffset))
      } else if (cue.faceMotion && (Math.abs(delta[0]) > 1e-3 || Math.abs(delta[1]) > 1e-3)) {
        const headingDeg = (Math.atan2(delta[1], delta[0]) * 180) / Math.PI
        const restOffset = cue.forwardAxis ? forwardAxisToYawDeg(cue.forwardAxis) : 0
        pose.rotationDeg[2] = nz(restOffset ? normalizeAngleDeltaDeg(headingDeg - restOffset) : headingDeg)
      }
      if (cue.groundClamp) pose.groundClamped = true
      if (cue.footContact) pose.footContact = true
      pose.moved = true
      pose.localMoved = true
      continue
    }
  }

  // Pass 1b: evaluate grouped single-frame pose_frame cues per actor (expanding handL/handR presets)
  for (const { actorNode, cues } of groupedPoseFrames.values()) {
    const ordered = [...cues].sort((a, b) => resolveCueWindow(a, spec)[0] - resolveCueWindow(b, spec)[0])
    const perJoint = new Map<string, { keys: PoseKey[]; ease?: EaseKind }>()
    for (const cue of ordered) {
      const expanded = expandPoseFrameJoints(
        hierarchy,
        actorNode,
        cue.joints,
        cue.handL,
        cue.handR,
        resolveScopedJoint,
      )
      const entries = Object.entries(expanded)
      if (entries.length === 0) continue
      const [w0, w1] = resolveCueWindow(cue, spec)
      const isScalarInstant =
        typeof cue.t === 'number' || (cue.t === undefined && typeof cue.beats === 'number')
      const isExplicitWindow =
        Array.isArray(cue.t) || (cue.t === undefined && Array.isArray(cue.beats))
      for (const [jKey, degVal] of entries) {
        if (typeof degVal !== 'number' || !Number.isFinite(degVal)) continue
        let tr = perJoint.get(jKey)
        if (!tr) {
          tr = { keys: [], ease: cue.ease }
          perJoint.set(jKey, tr)
        }
        if (isScalarInstant) {
          tr.keys.push([w0, degVal])
        } else if (isExplicitWindow) {
          const prevVal = tr.keys.length > 0 ? tr.keys[tr.keys.length - 1]![1] : 0
          if (tr.keys.length === 0 || tr.keys[tr.keys.length - 1]![0] < w0 - 1e-5) {
            tr.keys.push([w0, prevVal])
          }
          tr.keys.push([w1, degVal])
        } else {
          tr.keys.push([0, degVal])
        }
      }
    }
    for (const [jKey, tr] of perJoint) {
      const resolved = resolveScopedJoint(hierarchy, actorNode, jKey)
      if (!resolved) continue
      const angle = evalPoseKeys(tr.keys, tS, tr.ease)
      applyJointAngle(resolved.node, resolved.jointMeta, angle)
    }
  }

  // Commit accumulated joint angles before kinematic assists (single clamp per physical DOF)
  commitJointAccum()
  // Note: `verb: "attach"` runs in Pass 3d (post-FK & post-IK) so props follow hands/joints with 0.0 mm drift!

  // Optional deterministic per-tick stop-motion puppet micro-jitter (whole top-level moved bodies only)
  const jitterMm = typeof spec.jitterMm === 'number' && spec.jitterMm > 0 ? spec.jitterMm : 0
  const jitterDeg = typeof spec.jitterDeg === 'number' && spec.jitterDeg > 0 ? spec.jitterDeg : 0
  if (jitterMm > 0 || jitterDeg > 0) {
    const jTick = tickIndex ?? Math.floor(Math.max(0, tS) * 12 + 1e-9)
    for (const top of hierarchy.topActors) {
      const p = actors.get(top.path)
      if (!p) continue
      const hasAnyMotion =
        p.moved || [...actors.values()].some((x) => x.rootPath === top.path && x.moved)
      if (!hasAnyMotion) continue
      if (jitterMm > 0) {
        p.offsetMm[0] = nz(p.offsetMm[0] + jitterMm * deterministicJitter(`${top.path}:${jTick}:x`))
        p.offsetMm[1] = nz(p.offsetMm[1] + jitterMm * deterministicJitter(`${top.path}:${jTick}:y`))
        p.offsetMm[2] = nz(p.offsetMm[2] + jitterMm * 0.35 * deterministicJitter(`${top.path}:${jTick}:z`))
      }
      if (jitterDeg > 0) {
        p.rotationDeg[0] = nz(p.rotationDeg[0] + jitterDeg * deterministicJitter(`${top.path}:${jTick}:rx`))
        p.rotationDeg[1] = nz(p.rotationDeg[1] + jitterDeg * deterministicJitter(`${top.path}:${jTick}:ry`))
        p.rotationDeg[2] = nz(p.rotationDeg[2] + jitterDeg * deterministicJitter(`${top.path}:${jTick}:rz`))
      }
      p.moved = true
      p.localMoved = true
    }
  }

  // Ensure every descendant of any moved or articulated root actor is materialized
  // so FK transforms propagate through the entire skeleton (joints, limbs, feet, hands).
  for (const top of hierarchy.topActors) {
    const topPose = actors.get(top.path)
    const hasMovedDescendant =
      topPose?.moved ||
      topPose?.visible === false ||
      topPose?.ownMaterialState !== undefined ||
      [...actors.values()].some(
        (p) => p.rootPath === top.path && (p.moved || !p.visible || p.ownMaterialState !== undefined),
      )
    if (hasMovedDescendant) {
      ensureSubtree(top)
    }
  }

  // Pass 3: Top-down FK propagation, visibility & material-override inheritance, bottom-up bbox union
  const propagateSubtree = (
    node: ParsedActorNode,
    parentMatrix: Mat4,
    parentMoved: boolean,
    parentVisible: boolean,
    parentMaterial: ActorMaterialOverride | null = null,
  ): BboxMm => {
    const pose = actors.get(node.path)!
    const localMat = makeLocalTransformMatrix(pose.pivotMm, pose.rotationDeg, pose.offsetMm, pose.axisRotations, pose.scale)
    const worldMat = matMul(parentMatrix, localMat)
    const moved = pose.moved || parentMoved
    const visible = pose.visible && parentVisible

    let effectiveMaterial: ActorMaterialOverride | null = parentMaterial
    let isCageRoot = false
    if (pose.ownMaterialState === 'solid') {
      effectiveMaterial = null
      isCageRoot = false
    } else if (pose.ownMaterialState) {
      effectiveMaterial = pose.ownMaterialState
      isCageRoot = effectiveMaterial.mode === 'bbox' || effectiveMaterial.mode === 'wireframe_bbox'
    }

    pose.worldMatrix = worldMat
    pose.moved = moved
    pose.visible = visible
    pose.materialOverride = effectiveMaterial
    pose.materialCageRoot = isCageRoot
    pose.worldOriginMm = matTransformPoint(worldMat, node.originMm)

    const ownBox = node.directMeshBboxMm ? matTransformBbox(node.directMeshBboxMm, worldMat) : null
    pose.directWorldBboxMm = ownBox
    let accBox: BboxMm | null = ownBox
    for (const child of node.children) {
      if (actors.has(child.path)) {
        const cb = propagateSubtree(child, worldMat, moved, visible, effectiveMaterial)
        const childVisible = actors.get(child.path)!.visible
        if (childVisible && !child.isAnchor) {
          accBox = accBox ? unionBbox(accBox, cb) : cb
        }
      } else if (!child.isAnchor) {
        const cb = matTransformBbox(child.bboxMm, worldMat)
        accBox = accBox ? unionBbox(accBox, cb) : cb
      }
    }
    if (!accBox) {
      accBox = node.isAnchor
        ? { min: [...pose.worldOriginMm], max: [...pose.worldOriginMm] }
        : matTransformBbox(node.bboxMm, worldMat)
    } else {
      accBox = { min: [...accBox.min], max: [...accBox.max] }
    }
    pose.worldBboxMm = accBox
    pose.worldCenterMm = node.isAnchor
      ? [...pose.worldOriginMm]
      : [
          nz((accBox.min[0] + accBox.max[0]) / 2),
          nz((accBox.min[1] + accBox.max[1]) / 2),
          nz((accBox.min[2] + accBox.max[2]) / 2),
        ]
    return accBox
  }

  const shiftSubtreeZ = (node: ParsedActorNode, dz: number): void => {
    const pose = actors.get(node.path)
    if (!pose) return
    pose.worldMatrix[14] = nz(pose.worldMatrix[14]! + dz)
    pose.worldOriginMm[2] = nz(pose.worldOriginMm[2] + dz)
    pose.worldBboxMm.min[2] = nz(pose.worldBboxMm.min[2] + dz)
    pose.worldBboxMm.max[2] = nz(pose.worldBboxMm.max[2] + dz)
    if (pose.directWorldBboxMm) {
      pose.directWorldBboxMm.min[2] = nz(pose.directWorldBboxMm.min[2] + dz)
      pose.directWorldBboxMm.max[2] = nz(pose.directWorldBboxMm.max[2] + dz)
    }
    pose.worldCenterMm[2] = nz(pose.worldCenterMm[2] + dz)
    for (const c of node.children) {
      if (actors.has(c.path)) shiftSubtreeZ(c, dz)
    }
  }

  const findLowestFootZ = (node: ParsedActorNode): number | null => {
    let best: number | null = null
    const walk = (n: ParsedActorNode) => {
      const p = actors.get(n.path)
      if (p && (isFootNodeName(n.nodeName) || n.role?.startsWith('foot_') || n.role?.endsWith('.sole'))) {
        const zVal = n.isAnchor ? p.worldOriginMm[2] : p.worldBboxMm.min[2]
        best = best === null ? zVal : Math.min(best, zVal)
      }
      for (const c of n.children) walk(c)
    }
    walk(node)
    return best
  }

  // Commit accumulated joint angle totals (single clamp per physical DOF) before kinematic assists
  commitJointAccum()

  // Optional pelvisIsolate & flatFeet kinematic assists (stops "hanging on a hook" pendulum legs)
  for (const rootPath of pelvisIsolateActors) {
    const rootActor = hierarchy.byName.get(rootPath)
    if (!rootActor) continue
    let pelvYaw = 0
    let pelvRoll = 0
    for (const j of hierarchy.joints) {
      const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
      if (!n || n.rootPath !== rootPath) continue
      const p = actors.get(n.path)
      if (!p) continue
      const low = `${j.name} ${n.nodeName}`.toLowerCase()
      if (/pelvis.*yaw/.test(low)) pelvYaw += p.rotationDeg[2] ?? 0
      if (/pelvis.*roll/.test(low)) pelvRoll += p.rotationDeg[1] ?? 0
    }
    if (Math.abs(pelvYaw) > 0.1 || Math.abs(pelvRoll) > 0.1) {
      for (const j of hierarchy.joints) {
        const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
        if (!n || n.rootPath !== rootPath) continue
        const low = `${j.name} ${n.nodeName}`.toLowerCase()
        if (/hip_[lr]_yaw/.test(low) && Math.abs(pelvYaw) > 0.1) {
          applyJointAngle(n, j, -pelvYaw)
        } else if (/hip_[lr]_roll/.test(low) && Math.abs(pelvRoll) > 0.1) {
          applyJointAngle(n, j, -pelvRoll)
        }
      }
    }
  }
  for (const rootPath of flatFeetActors) {
    const rootActor = hierarchy.byName.get(rootPath)
    if (!rootActor) continue
    for (const side of ['l', 'r'] as const) {
      let sumPitch = 0
      let ankleNode: ParsedActorNode | null = null
      let ankleMeta: CastJoint | null = null
      for (const j of hierarchy.joints) {
        const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
        if (!n || n.rootPath !== rootPath) continue
        const p = actors.get(n.path)
        const low = `${j.name} ${n.nodeName}`.toLowerCase()
        if (new RegExp(`(?:^|[_/-])(hip|thigh|knee)_${side}(?:_pitch)?$`).test(low) || j.role === `leg_${side}.hip` || j.role === `leg_${side}.knee`) {
          if (p) sumPitch += p.rotationDeg[0] ?? 0
        }
        if (new RegExp(`(?:^|[_/-])(ank|ankle)_${side}(?:_pitch)?$`).test(low) || j.role === `leg_${side}.ankle`) {
          ankleNode = n
          ankleMeta = j
        }
      }
      if (ankleNode && Math.abs(sumPitch) > 0.5) {
        applyJointAngle(ankleNode, ankleMeta, -sumPitch)
      }
    }
  }

  // Re-commit after pelvisIsolate / flatFeet so combined totals are clamped once per joint
  commitJointAccum()

  for (const top of hierarchy.topActors) {
    propagateSubtree(top, matIdentity(), false, true)
    const rootPose = actors.get(top.path)!

    // Seated grounding (`groundMode: 'seat'` or `seatAt`): lock seat_anchor (or pelvis) Z cleanly to target seat height
    if (seatTargets.has(top.path)) {
      const targetSeatZ = seatTargets.get(top.path)!
      const findSeatNode = (n: ParsedActorNode): ParsedActorNode | null => {
        if (/(?:^|[_/-])seat_anchor(?:$|[_/-])/i.test(n.nodeName)) return n
        for (const c of n.children) {
          const hit = findSeatNode(c)
          if (hit) return hit
        }
        return null
      }
      const findPelvisNode = (n: ParsedActorNode): ParsedActorNode | null => {
        if (/(?:^|[_/-])(pelvis|hip_root|hips)(?:$|[_/-])/i.test(n.nodeName)) return n
        for (const c of n.children) {
          const hit = findPelvisNode(c)
          if (hit) return hit
        }
        return null
      }
      const seatNode = findSeatNode(top) ?? findPelvisNode(top) ?? top
      const seatPose = actors.get(seatNode.path)
      const currentSeatZ = seatPose ? seatPose.worldOriginMm[2] : seatNode.originMm[2]
      const dz = targetSeatZ - currentSeatZ
      if (Math.abs(dz) > 1e-4) {
        rootPose.offsetMm[2] = nz(rootPose.offsetMm[2] + dz)
        rootPose.localMoved = true
        rootPose.moved = true
        shiftSubtreeZ(top, dz)
      }
      continue
    }
    // Smart Default Grounding: articulated humanoid dolls resting near floor (<= 80 mm) auto-enable footContact
    // when posed/animated unless explicitly marked airborne: true or footContact: false.
    // Never ground a whole room/set container.
    const lowTop = top.nodeName.toLowerCase()
    const isSetContainer =
      lowTop === 'wunderkammer_scene' ||
      lowTop === 'scene' ||
      /(?:^|_)set(?:_|$)/.test(lowTop)
    const hasHumanoidJoints = top.joints.some((jn) =>
      /(?:hip|knee|ankle|thigh|pelvis|waist|hum_|foot|sole)/i.test(jn),
    )
    const footMinZRest = !isSetContainer && hasHumanoidJoints ? findLowestFootZ(top) : null
    const isGroundArticulatedDoll =
      footMinZRest !== null &&
      top.joints.length >= 2 &&
      Math.abs(top.bboxMm.min[2] - groundZ) <= 80 &&
      !airborneActors.has(top.path) &&
      !rootPose.hasVerticalLift &&
      rootPose.attachedTo === null &&
      (rootPose.moved || [...actors.values()].some((p) => p.rootPath === top.path && p.moved))
    const effectiveFootContact = rootPose.footContact || isGroundArticulatedDoll

    if (rootPose.groundClamped || effectiveFootContact) {
      const footMinZ = footMinZRest
      const lowestZ = footMinZ !== null ? Math.min(footMinZ, rootPose.worldBboxMm.min[2]) : rootPose.worldBboxMm.min[2]
      let dz = 0
      if (effectiveFootContact && !rootPose.hasVerticalLift) {
        dz = groundZ - lowestZ
      } else if (rootPose.groundClamped && lowestZ < groundZ) {
        dz = groundZ - lowestZ
      }
      if (Math.abs(dz) > 1e-4) {
        rootPose.offsetMm[2] = nz(rootPose.offsetMm[2] + dz)
        rootPose.localMoved = true
        shiftSubtreeZ(top, dz)
      }
    }
  }

  // Pass 3b: Active 2-Bone Arm-IK + 3-DOF Wrist Orientation Lock (`hand_lock` & active `handLink`)
  if (pendingHandLocks.length > 0) {
    const ikAccess: ArmIkPoseAccess = {
      getWorldMatrix: (nodePath: string | null): Mat4 => {
        if (!nodePath) return matIdentity()
        const p = actors.get(nodePath)
        return p ? p.worldMatrix : matIdentity()
      },
      getAxisRotDeg: (nodePath: string, idx: 0 | 1 | 2): number => {
        const p = actors.get(nodePath)
        return p ? (p.rotationDeg[idx] ?? 0) : 0
      },
      setAxisRotDeg: (nodePath: string, pivotMm: Vec3, idx: 0 | 1 | 2, deg: number): void => {
        const res = ensureActor(nodePath)
        if (!res) return
        res.pose.pivotMm = [...pivotMm]
        res.pose.rotationDeg[idx] = nz(deg)
        res.pose.moved = true
        res.pose.localMoved = true
      },
      getJointAngleDeg: (dof): number => {
        const p = actors.get(dof.node.path)
        if (!p) return 0
        if (!dof.isArbitraryAxis) return p.rotationDeg[dof.idx] ?? 0
        const match = p.axisRotations?.find(
          (ar) =>
            Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 &&
            Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 &&
            Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3,
        )
        return match ? match.deg : 0
      },
      setJointAngleDeg: (dof, deg: number): void => {
        const res = ensureActor(dof.node.path)
        if (!res) return
        res.pose.pivotMm = [...dof.jointMeta.positionMm]
        if (!dof.isArbitraryAxis) {
          res.pose.rotationDeg[dof.idx] = nz(deg)
        } else {
          if (!res.pose.axisRotations) res.pose.axisRotations = []
          const idx = res.pose.axisRotations.findIndex(
            (ar) =>
              Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 &&
              Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 &&
              Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3,
          )
          if (idx >= 0) {
            res.pose.axisRotations[idx] = { axis: [...dof.axisVec], deg: nz(deg) }
          } else {
            res.pose.axisRotations.push({ axis: [...dof.axisVec], deg: nz(deg) })
          }
        }
        res.pose.moved = true
        res.pose.localMoved = true
      },
      propagateActor: (rootActor: ParsedActorNode): void => {
        ensureSubtree(rootActor)
        propagateSubtree(rootActor, matIdentity(), false, true)
      },
    }

    for (const hl of pendingHandLocks) {
      const span = Math.max(1e-6, hl.t1 - hl.t0)
      const rawBlend = typeof hl.blendS === 'number' && Number.isFinite(hl.blendS) && hl.blendS >= 0 ? hl.blendS : 0.3
      const blendS = Math.min(rawBlend, span * 0.5)
      let weight = 1
      if (blendS > 1e-4) {
        if (tS < hl.t0 + blendS) {
          weight = applyEase((tS - hl.t0) / blendS, hl.ease ?? 'in_out')
        } else if (tS > hl.t1 - blendS) {
          weight = applyEase((hl.t1 - tS) / blendS, hl.ease ?? 'in_out')
        }
      }
      if (weight <= 1e-5) continue

      const fromChain = discoverArmChain(hierarchy, hl.from)
      if (!fromChain) continue
      ensureSubtree(fromChain.rootActor)
      propagateSubtree(fromChain.rootActor, matIdentity(), false, true)

      let toChain = null
      let toNode: ParsedActorNode | null = null
      let toWorldPointMm: Vec3
      let toCenterMm: Vec3

      if (Array.isArray(hl.to) && hl.to.length === 3) {
        const off = hl.offsetMm ?? [0, 0, 0]
        toWorldPointMm = [nz(hl.to[0] + off[0]), nz(hl.to[1] + off[1]), nz(hl.to[2] + off[2])]
        toCenterMm = [nz(hl.to[0]), nz(hl.to[1]), nz(hl.to[2])]
      } else if (typeof hl.to === 'string') {
        toNode = hierarchy.byName.get(hl.to) ?? hierarchy.nodeByJointName.get(hl.to) ?? null
        if (!toNode) continue
        const toRoot = hierarchy.byName.get(toNode.rootPath) ?? toNode
        ensureSubtree(toRoot)
        propagateSubtree(toRoot, matIdentity(), false, true)
        toChain = discoverArmChain(hierarchy, hl.to)
        const toPose = actors.get((toChain ? toChain.endNode : toNode).path)!
        const basePt: Vec3 = (toChain ? toChain.endNode : toNode).isAnchor
          ? [...toPose.worldOriginMm]
          : [...toPose.worldCenterMm]
        if (Array.isArray(hl.offsetMm) && hl.offsetMm.length === 3) {
          const rotOff = matTransformDir(toPose.worldMatrix, hl.offsetMm)
          toWorldPointMm = add3(basePt, rotOff)
        } else {
          toWorldPointMm = basePt
        }
        toCenterMm = [...toPose.worldCenterMm]
      } else {
        continue
      }

      const effectiveMode: HandLockMode =
        hl.mode ??
        (toChain && toChain.rootActor.path !== fromChain.rootActor.path ? 'palm_to_palm' : 'palm_to_target')

      const ikRes = solveHandLock(ikAccess, {
        fromChain,
        toChain,
        toWorldPointMm,
        toCenterMm,
        midpointOffsetMm:
          toChain && (effectiveMode === 'palm_to_palm' || effectiveMode === 'midpoint') ? hl.offsetMm : undefined,
        mode: effectiveMode,
        weight,
        handPose: hl.handPose,
        partnerHandPose: hl.partnerHandPose,
        pole: hl.pole,
        clearancePlaneZ: hl.clearancePlaneZ,
      })

      if (ikRes && weight >= 0.5) {
        const fromPosePost = actors.get(fromChain.endNode.path)
        const actualGrip: Vec3 | null = fromPosePost
          ? fromChain.endNode.isAnchor
            ? fromPosePost.worldOriginMm
            : fromPosePost.worldCenterMm
          : null
        const errMm = actualGrip
          ? Math.hypot(
              actualGrip[0] - toWorldPointMm[0],
              actualGrip[1] - toWorldPointMm[1],
              actualGrip[2] - toWorldPointMm[2],
            )
          : 0
        ikResiduals.push({
          cueId: hl.cueId,
          errorMm: nz(errMm),
          clamped: ikRes.clamped,
          targetReachMm: ikRes.targetReachMm,
          maxReachMm: ikRes.maxReachMm,
        })
      }

      // Mark intentional partner/prop contact so reel_check skips false collision warnings
      if (hl.allowContact !== false && weight > 0.05 && toNode && toNode.rootPath !== fromChain.rootActor.path) {
        const fromRootPose = actors.get(fromChain.rootActor.path)
        const toRootPose = actors.get(toNode.rootPath)
        if (fromRootPose && !fromRootPose.coupledWith.includes(toNode.rootPath)) {
          fromRootPose.coupledWith.push(toNode.rootPath)
        }
        if (toRootPose && !toRootPose.coupledWith.includes(fromChain.rootActor.path)) {
          toRootPose.coupledWith.push(fromChain.rootActor.path)
        }
      }

      // Record verification link during plateau so reel_check catches out-of-reach targets
      if (weight >= 0.99) {
        const fromPoseAfter = actors.get(fromChain.endNode.path)
        const fromPt: Vec3 | undefined = fromPoseAfter
          ? fromChain.endNode.isAnchor
            ? [...fromPoseAfter.worldOriginMm]
            : [...fromPoseAfter.worldCenterMm]
          : undefined
        const targetNode = toChain ? toChain.endNode : toNode
        const targetPoseAfter = targetNode ? actors.get(targetNode.path) : null
        let tgtPt: Vec3 | undefined
        if (toChain && (effectiveMode === 'palm_to_palm' || effectiveMode === 'midpoint')) {
          tgtPt = targetPoseAfter
            ? toChain.endNode.isAnchor
              ? [...targetPoseAfter.worldOriginMm]
              : [...targetPoseAfter.worldCenterMm]
            : undefined
        } else {
          tgtPt = [...toWorldPointMm]
        }
        handLinks.push({
          cueId: hl.cueId,
          fromPath: fromChain.endNode.path,
          toPath: targetNode ? targetNode.path : '__world__',
          maxDriftMm: typeof hl.maxDriftMm === 'number' && hl.maxDriftMm > 0 ? hl.maxDriftMm : 80,
          fromPointMm: fromPt,
          targetPointMm: tgtPt,
        })
      }
    }
  }

  // Pass 3c: Active 2-Bone Leg-IK + Flat-Feet Ground Planting (`foot_lock`)
  if (pendingFootLocks.length > 0) {
    const legIkAccess: ArmIkPoseAccess = {
      getWorldMatrix: (nodePath: string | null): Mat4 => {
        if (!nodePath) return matIdentity()
        const p = actors.get(nodePath)
        return p ? p.worldMatrix : matIdentity()
      },
      getAxisRotDeg: (nodePath: string, idx: 0 | 1 | 2): number => {
        const p = actors.get(nodePath)
        return p ? (p.rotationDeg[idx] ?? 0) : 0
      },
      setAxisRotDeg: (nodePath: string, pivotMm: Vec3, idx: 0 | 1 | 2, deg: number): void => {
        const res = ensureActor(nodePath)
        if (!res) return
        res.pose.pivotMm = [...pivotMm]
        res.pose.rotationDeg[idx] = nz(deg)
        res.pose.moved = true
        res.pose.localMoved = true
      },
      getJointAngleDeg: (dof): number => {
        const p = actors.get(dof.node.path)
        if (!p) return 0
        if (!dof.isArbitraryAxis) return p.rotationDeg[dof.idx] ?? 0
        const match = p.axisRotations?.find(
          (ar) =>
            Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 &&
            Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 &&
            Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3,
        )
        return match ? match.deg : 0
      },
      setJointAngleDeg: (dof, deg: number): void => {
        const res = ensureActor(dof.node.path)
        if (!res) return
        res.pose.pivotMm = [...dof.jointMeta.positionMm]
        if (!dof.isArbitraryAxis) {
          res.pose.rotationDeg[dof.idx] = nz(deg)
        } else {
          if (!res.pose.axisRotations) res.pose.axisRotations = []
          const idx = res.pose.axisRotations.findIndex(
            (ar) =>
              Math.abs(ar.axis[0] - dof.axisVec[0]) < 1e-3 &&
              Math.abs(ar.axis[1] - dof.axisVec[1]) < 1e-3 &&
              Math.abs(ar.axis[2] - dof.axisVec[2]) < 1e-3,
          )
          if (idx >= 0) {
            res.pose.axisRotations[idx] = { axis: [...dof.axisVec], deg: nz(deg) }
          } else {
            res.pose.axisRotations.push({ axis: [...dof.axisVec], deg: nz(deg) })
          }
        }
        res.pose.moved = true
        res.pose.localMoved = true
      },
      propagateActor: (rootActor: ParsedActorNode): void => {
        ensureSubtree(rootActor)
        propagateSubtree(rootActor, matIdentity(), false, true)
      },
    }
    for (const fl of pendingFootLocks) {
      const span = Math.max(1e-6, fl.t1 - fl.t0)
      const blendS = Math.min(fl.blendS, span * 0.5)
      let weight = 1
      if (blendS > 1e-4) {
        if (tS < fl.t0 + blendS) weight = applyEase((tS - fl.t0) / blendS, fl.ease ?? 'in_out')
        else if (tS > fl.t1 - blendS) weight = applyEase((fl.t1 - tS) / blendS, fl.ease ?? 'in_out')
      }
      if (weight <= 1e-5) continue
      solveFootLock(legIkAccess, {
        hierarchy,
        actorNode: fl.actorNode,
        stance: fl.stance,
        groundZ: fl.groundZ,
        footTargetL: fl.footTargetL,
        footTargetR: fl.footTargetR,
        flatFeet: fl.flatFeet,
        weight,
      })
    }
  }

  // Pass 3d: Post-FK & Post-IK `verb: "attach"` (pickup -> carry -> release with 0.0 mm drift!)
  // Runs AFTER FK propagation, Arm-IK, and Leg-IK so props follow any hand/grip/joint's real worldMatrix.
  const extractEulerZyxDeg = (m: Mat4): Vec3 => {
    const s0 = Math.hypot(m[0]!, m[1]!, m[2]!) || 1
    const s1 = Math.hypot(m[4]!, m[5]!, m[6]!) || 1
    const s2 = Math.hypot(m[8]!, m[9]!, m[10]!) || 1
    const r00 = m[0]! / s0
    const r10 = m[1]! / s0
    const r20 = m[2]! / s0
    const r21 = m[6]! / s1
    const r22 = m[10]! / s2
    const r01 = m[4]! / s1
    const r11 = m[5]! / s1
    const sy = Math.max(-1, Math.min(1, -r20))
    const ry = Math.asin(sy)
    let rx: number
    let rz: number
    if (Math.abs(Math.cos(ry)) > 1e-5) {
      rx = Math.atan2(r21, r22)
      rz = Math.atan2(r10, r00)
    } else {
      rx = Math.atan2(-r01, r11)
      rz = 0
    }
    return [nz((rx * 180) / Math.PI), nz((ry * 180) / Math.PI), nz((rz * 180) / Math.PI)]
  }

  for (const cue of activeCues) {
    if (cue.verb !== 'attach' || !cue.parent) continue
    const [t0, t1] = resolveCueWindow(cue, spec)
    const childRes = ensureActor(cue.target ?? '')
    const parentNode = hierarchy.byName.get(cue.parent) ?? hierarchy.nodeByJointName.get(cue.parent)
    if (!childRes || !parentNode) continue

    const childOrigin = unwrapEffectiveOrigin(childRes.node)

    if (tS < t0) {
      // Before tPick: prop rests at its authored rest/move pose
      continue
    }
    if (tS > t1) {
      // After tDrop: if restAt is supplied, park prop cleanly at restAt
      if (cue.restAt && Array.isArray(cue.restAt.pos) && cue.restAt.pos.length === 3) {
        childRes.pose.pivotMm = [...childOrigin]
        childRes.pose.offsetMm = sub3(cue.restAt.pos, childOrigin)
        if (typeof cue.restAt.rz === 'number' && Number.isFinite(cue.restAt.rz)) {
          childRes.pose.rotationDeg = [0, 0, nz(cue.restAt.rz)]
        }
        childRes.pose.axisRotations = undefined
        childRes.pose.moved = true
        childRes.pose.localMoved = true
        ensureSubtree(childRes.node)
        propagateSubtree(childRes.node, matIdentity(), false, true)
      }
      continue
    }

    // Active carry window [tPick, tDrop]: ride parent joint/anchor's real post-FK/IK worldMatrix
    const parentRoot = hierarchy.byName.get(parentNode.rootPath) ?? parentNode
    if (!actors.has(parentNode.path)) {
      ensureSubtree(parentRoot)
      propagateSubtree(parentRoot, matIdentity(), false, true)
    }
    const parentPose = actors.get(parentNode.path)
    const parentMat = parentPose ? parentPose.worldMatrix : matIdentity()
    const attachMode = cue.mode === 'snap' || cue.keepOffset === false ? 'snap' : 'preserve'

    if (attachMode === 'snap') {
      const parentLivePt = matTransformPoint(parentMat, parentNode.originMm)
      const localOff: Vec3 =
        Array.isArray(cue.offsetMm) && cue.offsetMm.length === 3 ? cue.offsetMm : [0, 0, 0]
      const worldOff = matTransformDir(parentMat, localOff)
      const targetPt = add3(parentLivePt, worldOff)
      const extraRot =
        Array.isArray(cue.rotDeg) && cue.rotDeg.length === 3
          ? matRotateEulerDeg(cue.rotDeg)
          : matIdentity()
      const totalRotMat = matMul(parentMat, extraRot)
      childRes.pose.pivotMm = [...childOrigin]
      childRes.pose.offsetMm = sub3(targetPt, childOrigin)
      childRes.pose.rotationDeg = extractEulerZyxDeg(totalRotMat)
      childRes.pose.axisRotations = undefined
    } else {
      const curBasePt = add3(childOrigin, childRes.pose.offsetMm)
      const movedPt = matTransformPoint(parentMat, curBasePt)
      const curRotMat = matRotateEulerDeg(childRes.pose.rotationDeg)
      const totalRotMat = matMul(parentMat, curRotMat)
      childRes.pose.pivotMm = [...childOrigin]
      childRes.pose.offsetMm = sub3(movedPt, childOrigin)
      childRes.pose.rotationDeg = extractEulerZyxDeg(totalRotMat)
      childRes.pose.axisRotations = undefined
    }
    childRes.pose.attachedTo = parentNode.path
    childRes.pose.moved = true
    childRes.pose.localMoved = true
    ensureSubtree(childRes.node)
    propagateSubtree(childRes.node, matIdentity(), false, true)
  }

  // Pass 4: look_at cues — resolve aims against the frozen first pass, convert into the parent's
  // orthonormalized frame, update local rotations, and re-run top-down FK + bottom-up bbox propagation.
  const worldDirToParentLocal = (parentMat: Mat4, dir: Vec3): Vec3 => {
    const s0 = Math.hypot(parentMat[0]!, parentMat[1]!, parentMat[2]!) || 1
    const s1 = Math.hypot(parentMat[4]!, parentMat[5]!, parentMat[6]!) || 1
    const s2 = Math.hypot(parentMat[8]!, parentMat[9]!, parentMat[10]!) || 1
    const u0x = parentMat[0]! / s0
    const u0y = parentMat[1]! / s0
    const u0z = parentMat[2]! / s0
    const u1x = parentMat[4]! / s1
    const u1y = parentMat[5]! / s1
    const u1z = parentMat[6]! / s1
    const u2x = parentMat[8]! / s2
    const u2y = parentMat[9]! / s2
    const u2z = parentMat[10]! / s2
    return [
      nz(u0x * dir[0] + u0y * dir[1] + u0z * dir[2]),
      nz(u1x * dir[0] + u1y * dir[1] + u1z * dir[2]),
      nz(u2x * dir[0] + u2y * dir[1] + u2z * dir[2]),
    ]
  }

  const pendingLookAts: Array<{
    node: ParsedActorNode
    pose: ActorPose
    localDir: Vec3
    pivot?: ReelCue['pivot']
    forwardAxis?: ForwardAxis
  }> = []

  for (const cue of activeCues) {
    if (cue.verb !== 'look_at' || cue.aimAt === undefined) continue
    const [t0, t1] = resolveCueWindow(cue, spec)
    if (tS < t0 || tS > t1) continue
    const res = ensureActor(cue.target ?? '')
    if (!res) continue
    let aimPoint: Vec3 | null = null
    if (Array.isArray(cue.aimAt) && cue.aimAt.length === 3) {
      aimPoint = [cue.aimAt[0], cue.aimAt[1], cue.aimAt[2]]
    } else if (typeof cue.aimAt === 'string') {
      const targetNode = hierarchy.byName.get(cue.aimAt) ?? hierarchy.nodeByJointName.get(cue.aimAt)
      if (targetNode) {
        const targetPose = actors.get(targetNode.path)
        aimPoint = targetPose ? targetPose.worldCenterMm : targetNode.centerMm
      }
    }
    if (!aimPoint) continue
    const worldDir = sub3(aimPoint, res.pose.worldCenterMm)
    const parentPose = res.node.parentPath ? actors.get(res.node.parentPath) : undefined
    const localDir = parentPose ? worldDirToParentLocal(parentPose.worldMatrix, worldDir) : worldDir
    pendingLookAts.push({
      node: res.node,
      pose: res.pose,
      localDir,
      pivot: cue.pivot,
      forwardAxis: cue.forwardAxis,
    })
  }

  if (pendingLookAts.length > 0) {
    const affectedRoots = new Set<string>()
    for (const la of pendingLookAts) {
      const horiz = Math.hypot(la.localDir[0], la.localDir[1])
      if (horiz > 1e-3 || Math.abs(la.localDir[2]) > 1e-3) {
        if (la.pivot !== undefined) {
          la.pose.pivotMm = resolvePivot(la.node, la.pivot)
        }
        const rawYawDeg = (Math.atan2(la.localDir[1], la.localDir[0]) * 180) / Math.PI
        const yawOffset = la.forwardAxis ? forwardAxisToYawDeg(la.forwardAxis) : 0
        la.pose.rotationDeg[2] = nz(yawOffset ? normalizeAngleDeltaDeg(rawYawDeg - yawOffset) : rawYawDeg)
        la.pose.rotationDeg[0] = nz((Math.atan2(la.localDir[2], Math.max(1e-3, horiz)) * 180) / Math.PI)
        la.pose.moved = true
        la.pose.localMoved = true
        affectedRoots.add(la.node.rootPath)
      }
    }
    for (const rootPath of affectedRoots) {
      const rootActor = hierarchy.byName.get(rootPath)
      if (!rootActor) continue
      ensureSubtree(rootActor)
      propagateSubtree(rootActor, matIdentity(), false, true)
    }
  }

  return {
    tS,
    tickIndex,
    actors,
    lights,
    handLinks,
    ...(ikResiduals.length > 0 ? { ikResiduals } : {}),
  }
}
