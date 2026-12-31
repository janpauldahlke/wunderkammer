/**
 * Subject-relative cinematographer — compiles high-level ReelShot specs
 * (framing, angle, lensMm, move) into exact Sand3D z-up mm camera poses with
 * smart auto-clearance around solid actor bboxes.
 */
import {
  nz,
  round1,
  type ActionClipData,
  type BboxMm,
  type ReelDofMetrics,
  type ReelDofSpec,
  type ReelShot,
  type ReelSpec,
  type ShotAngleKind,
  type ShotFramingKind,
  type TrackAnchorMode,
  type Vec3,
} from '../shared/types.ts'
import type { ParsedGlbHierarchy } from './cast.ts'
import {
  applyEase,
  beatToSeconds,
  evaluateReelAt,
  matTransformPoint,
  quantizeReelTime,
  type ReelFrame,
} from './kinematics.ts'

export interface CameraPose {
  shotId: string | null
  eyeMm: Vec3
  targetMm: Vec3
  fovDeg: number
  lensMm: number
  subjectRadiusMm: number
  nudged: boolean
  dof?: ReelDofMetrics
}

const FRAMING_FACTOR: Record<ShotFramingKind, number> = {
  extreme_wide: 3.3,
  wide: 2.35,
  medium: 1.65,
  closeup: 1.08,
  detail: 0.68,
}

const ANGLE_ELEVATION_DEG: Record<ShotAngleKind, number> = {
  eye_level: 9,
  low_hero: -5,
  high_34: 32,
  top_down: 74,
  over_shoulder: 14,
}

/** 35mm full-frame vertical FOV (24 mm sensor height). */
export function lensMmToFovDeg(lensMm = 35): number {
  const f = Math.max(12, Math.min(200, lensMm))
  return (2 * Math.atan(24 / (2 * f)) * 180) / Math.PI
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function catmullRom3(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t2 = t * t
  const t3 = t2 * t
  const eval1 = (v0: number, v1: number, v2: number, v3: number) =>
    0.5 *
    (2 * v1 +
      (-v0 + v2) * t +
      (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
      (-v0 + 3 * v1 - 3 * v2 + v3) * t3)
  return [
    nz(eval1(p0[0], p1[0], p2[0], p3[0])),
    nz(eval1(p0[1], p1[1], p2[1], p3[1])),
    nz(eval1(p0[2], p1[2], p2[2], p3[2])),
  ]
}

/**
 * Deterministic thin-lens Depth-of-Field (Tiefenschärfe) optics solver.
 * Supports `observerScale` (e.g. 0.05 for miniature/ant-scale bokeh) and sensor height.
 */
export function computeDofMetrics(
  dof: ReelDofSpec,
  lensMm: number,
  eyeMm: Vec3,
  targetMm: Vec3,
  hierarchy: ParsedGlbHierarchy,
  frame: ReelFrame,
): ReelDofMetrics {
  const fStop = Math.max(0.7, Math.min(32, Number.isFinite(dof.fStop) ? dof.fStop : 4))
  const f = Math.max(12, Math.min(200, lensMm))
  const observerScale = Math.max(0.001, Math.min(1000, dof.observerScale ?? 1))
  const sensorHeightMm = Math.max(4, Math.min(70, dof.sensorHeightMm ?? 24))

  let focusDistanceMm = Math.max(10, dist3(eyeMm, targetMm))
  if (typeof dof.focus === 'number' && Number.isFinite(dof.focus)) {
    focusDistanceMm = Math.max(10, dof.focus)
  } else if (Array.isArray(dof.focus) && dof.focus.length === 3) {
    focusDistanceMm = Math.max(10, dist3(eyeMm, dof.focus))
  } else if (typeof dof.focus === 'string' && dof.focus !== 'subject') {
    const sub = resolveSubject(dof.focus, hierarchy, frame, 'core')
    focusDistanceMm = Math.max(10, dist3(eyeMm, sub.center))
  }

  // Thin-lens equations in observer-scaled mm
  const effDist = focusDistanceMm * observerScale
  const cocMm = sensorHeightMm / 800 // 0.03 mm on 24 mm full-frame
  const hyperfocalEff = (f * f) / (fStop * cocMm) + f
  const nearEff =
    (effDist * Math.max(1, hyperfocalEff - f)) /
    Math.max(1e-3, hyperfocalEff + effDist - 2 * f)
  const farEff =
    effDist < hyperfocalEff
      ? (effDist * Math.max(1, hyperfocalEff - f)) / Math.max(1e-3, hyperfocalEff - effDist)
      : null

  const dofNearMm = round1(nearEff / observerScale)
  const dofFarMm = farEff !== null ? round1(farEff / observerScale) : null
  const dofSpanMm = dofFarMm !== null ? round1(Math.max(0, dofFarMm - dofNearMm)) : null
  const hyperfocalMm = round1(hyperfocalEff / observerScale)

  const regime: ReelDofMetrics['regime'] =
    effDist < 600
      ? 'macro_miniature'
      : effDist < 2500
        ? 'tabletop'
        : effDist < 15000
          ? 'human'
          : 'monumental'

  return {
    fStop: round1(fStop),
    lensMm: round1(f),
    focusDistanceMm: round1(focusDistanceMm),
    dofNearMm,
    dofFarMm,
    dofSpanMm,
    hyperfocalMm,
    circleOfConfusionMm: Math.round(cocMm * 1000) / 1000,
    observerScale,
    regime,
  }
}

function bboxRadius(b: BboxMm): number {
  const dx = b.max[0] - b.min[0]
  const dy = b.max[1] - b.min[1]
  const dz = b.max[2] - b.min[2]
  return Math.max(10, 0.5 * Math.hypot(dx, dy, dz))
}

function bboxCenter(b: BboxMm): Vec3 {
  return [
    nz((b.min[0] + b.max[0]) / 2),
    nz((b.min[1] + b.max[1]) / 2),
    nz((b.min[2] + b.max[2]) / 2),
  ]
}

const HIPS_LOCK_RE = /(?:^|[_/-])cam_lock_hips(?:$|[_/-])/i
const CHEST_LOCK_RE = /(?:^|[_/-])cam_lock_chest(?:$|[_/-])/i
const CORE_ANCHOR_PRIMARY_RE = /(?:^|[_/-])(pelvis|hip_root|hips|floorpan|chassis|hull)(?:$|[_/-])/i
const CORE_ANCHOR_SECONDARY_RE = /(?:^|[_/-])(chest|torso|ribcage|trunk|body|cabin)(?:$|[_/-])/i

function findSubtreeNodeByRegex(
  actorPath: string,
  hierarchy: ParsedGlbHierarchy,
  re: RegExp,
): string | null {
  const actor = hierarchy.byName.get(actorPath)
  if (!actor) return null
  const prefix = `${actor.path}/`
  const seen = new Set<string>()
  for (const node of hierarchy.byName.values()) {
    if (seen.has(node.path)) continue
    seen.add(node.path)
    if (node.path !== actor.path && !node.path.startsWith(prefix)) continue
    if (re.test(node.nodeName)) return node.path
  }
  return null
}

function findCoreAnchorPath(
  actorPath: string,
  hierarchy: ParsedGlbHierarchy,
  mode: 'hips' | 'chest' | 'core' = 'core',
): string | null {
  const actor = hierarchy.byName.get(actorPath)
  if (!actor || actor.children.length === 0) return null
  if (mode === 'hips') {
    return (
      findSubtreeNodeByRegex(actorPath, hierarchy, HIPS_LOCK_RE) ??
      findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_PRIMARY_RE)
    )
  }
  if (mode === 'chest') {
    return (
      findSubtreeNodeByRegex(actorPath, hierarchy, CHEST_LOCK_RE) ??
      findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_SECONDARY_RE) ??
      findSubtreeNodeByRegex(actorPath, hierarchy, HIPS_LOCK_RE) ??
      findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_PRIMARY_RE)
    )
  }
  return (
    findSubtreeNodeByRegex(actorPath, hierarchy, HIPS_LOCK_RE) ??
    findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_PRIMARY_RE) ??
    findSubtreeNodeByRegex(actorPath, hierarchy, CORE_ANCHOR_SECONDARY_RE)
  )
}

function isFiniteVec3(v: unknown): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    Number.isFinite(v[0]) &&
    typeof v[1] === 'number' &&
    Number.isFinite(v[1]) &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[2])
  )
}

/**
 * Rotate a direction vector by the orthonormalized (scale-stripped) 3x3 upper-left of `m`.
 * Prevents actor scaling from skewing or blowing up rigidly mounted cameras.
 */
function rigidRotateDir(m: number[], v: Vec3): Vec3 {
  const s0 = Math.hypot(m[0]!, m[1]!, m[2]!) || 1
  const s1 = Math.hypot(m[4]!, m[5]!, m[6]!) || 1
  const s2 = Math.hypot(m[8]!, m[9]!, m[10]!) || 1
  const r00 = m[0]! / s0
  const r10 = m[1]! / s0
  const r20 = m[2]! / s0
  const r01 = m[4]! / s1
  const r11 = m[5]! / s1
  const r21 = m[6]! / s1
  const r02 = m[8]! / s2
  const r12 = m[9]! / s2
  const r22 = m[10]! / s2
  return [
    nz(r00 * v[0] + r01 * v[1] + r02 * v[2]),
    nz(r10 * v[0] + r11 * v[1] + r12 * v[2]),
    nz(r20 * v[0] + r21 * v[1] + r22 * v[2]),
  ]
}

function resolveSubject(
  subject: string | Vec3 | undefined,
  hierarchy: ParsedGlbHierarchy,
  frame: ReelFrame,
  trackAnchor: TrackAnchorMode = 'core',
): { center: Vec3; radius: number; actorPath: string | null } {
  if (Array.isArray(subject) && subject.length === 3) {
    const sceneR = hierarchy.totalBboxMm ? bboxRadius(hierarchy.totalBboxMm) : 2000
    const fallbackR = sceneR > 4800 ? 800 : Math.min(1200, sceneR * 0.25)
    return { center: [nz(subject[0]), nz(subject[1]), nz(subject[2])], radius: fallbackR, actorPath: null }
  }
  if (typeof subject === 'string' && subject !== '__scene__') {
    const node = hierarchy.byName.get(subject)
    if (node) {
      const pose = frame.actors.get(node.path)
      if (trackAnchor !== 'bbox' && pose) {
        const restCenter = bboxCenter(node.bboxMm)
        const restRadius = bboxRadius(node.bboxMm)
        // 'root' tracks actor root translation ONLY (zero joint/breath/limb bleed!)
        if (trackAnchor === 'root') {
          const dx = pose.worldOriginMm[0] - node.originMm[0]
          const dy = pose.worldOriginMm[1] - node.originMm[1]
          const dz = pose.worldOriginMm[2] - node.originMm[2]
          return {
            center: [nz(restCenter[0] + dx), nz(restCenter[1] + dy), nz(restCenter[2] + dz)],
            radius: restRadius,
            actorPath: node.path,
          }
        }
        // 'hips' | 'chest' | 'core': track explicit anchor / direct mesh / worldOriginMm ONLY — NEVER descendant union bbox!
        const anchorPath = findCoreAnchorPath(node.path, hierarchy, trackAnchor)
        if (anchorPath) {
          const anchorNode = hierarchy.byName.get(anchorPath)
          const anchorPose = frame.actors.get(anchorPath)
          if (anchorNode && anchorPose) {
            // For explicit 'hips' or 'chest' locks, aim directly at the anchor's worldOriginMm (or direct mesh center)
            // so `aimOffsetMm: [0, 0, 580]` offsets cleanly from the actual hips/chest point!
            if (trackAnchor === 'hips' || trackAnchor === 'chest') {
              const livePt = anchorPose.directWorldBboxMm
                ? bboxCenter(anchorPose.directWorldBboxMm)
                : anchorPose.worldOriginMm
              return {
                center: [nz(livePt[0]), nz(livePt[1]), nz(livePt[2])],
                radius: restRadius,
                actorPath: node.path,
              }
            }
            // 'core': preserve rest-pose vertical framing offset while tracking ONLY direct mesh / worldOriginMm displacement
            const restAnchorPt = anchorNode.directMeshBboxMm
              ? bboxCenter(anchorNode.directMeshBboxMm)
              : anchorNode.originMm
            const liveAnchorPt = anchorPose.directWorldBboxMm
              ? bboxCenter(anchorPose.directWorldBboxMm)
              : anchorPose.worldOriginMm
            const center: Vec3 = [
              nz(restCenter[0] + (liveAnchorPt[0] - restAnchorPt[0])),
              nz(restCenter[1] + (liveAnchorPt[1] - restAnchorPt[1])),
              nz(restCenter[2] + (liveAnchorPt[2] - restAnchorPt[2])),
            ]
            return { center, radius: restRadius, actorPath: node.path }
          }
        }
        // Fallback: track root origin displacement with locked rest radius (no limb-flail bounce)
        const dx = pose.worldOriginMm[0] - node.originMm[0]
        const dy = pose.worldOriginMm[1] - node.originMm[1]
        const dz = pose.worldOriginMm[2] - node.originMm[2]
        const center: Vec3 = [
          nz(restCenter[0] + dx),
          nz(restCenter[1] + dy),
          nz(restCenter[2] + dz),
        ]
        return { center, radius: restRadius, actorPath: node.path }
      }
      const box = pose ? pose.worldBboxMm : node.bboxMm
      return { center: bboxCenter(box), radius: bboxRadius(box), actorPath: node.path }
    }
  }
  if (hierarchy.totalBboxMm) {
    return {
      center: bboxCenter(hierarchy.totalBboxMm),
      radius: bboxRadius(hierarchy.totalBboxMm),
      actorPath: null,
    }
  }
  return { center: [0, 0, 0], radius: 500, actorPath: null }
}

function lerp3(a: Vec3, b: Vec3, u: number): Vec3 {
  return [
    nz(a[0] + (b[0] - a[0]) * u),
    nz(a[1] + (b[1] - a[1]) * u),
    nz(a[2] + (b[2] - a[2]) * u),
  ]
}

function sphericalEye(target: Vec3, dist: number, azimuthDeg: number, elevationDeg: number): Vec3 {
  const az = (azimuthDeg * Math.PI) / 180
  const el = (elevationDeg * Math.PI) / 180
  const horiz = dist * Math.cos(el)
  return [
    nz(target[0] + horiz * Math.cos(az)),
    nz(target[1] + horiz * Math.sin(az)),
    nz(target[2] + dist * Math.sin(el)),
  ]
}

function pointInsideExpandedBox(p: Vec3, b: BboxMm, margin: number): boolean {
  return (
    p[0] >= b.min[0] - margin && p[0] <= b.max[0] + margin &&
    p[1] >= b.min[1] - margin && p[1] <= b.max[1] + margin &&
    p[2] >= b.min[2] - margin && p[2] <= b.max[2] + margin
  )
}

/** Slab ray-AABB intersection for segment p0 -> p1; returns earliest hit t in (minT, maxT) or null. */
function segmentBoxFirstHit(p0: Vec3, p1: Vec3, b: BboxMm, minT = 0.16, maxT = 0.98): number | null {
  let tNear = minT
  let tFar = maxT
  for (let i = 0; i < 3; i++) {
    const dir = p1[i]! - p0[i]!
    const lo = b.min[i]!
    const hi = b.max[i]!
    if (Math.abs(dir) < 1e-6) {
      if (p0[i]! < lo || p0[i]! > hi) return null
    } else {
      let t1 = (lo - p0[i]!) / dir
      let t2 = (hi - p0[i]!) / dir
      if (t1 > t2) {
        const tmp = t1
        t1 = t2
        t2 = tmp
      }
      tNear = Math.max(tNear, t1)
      tFar = Math.min(tFar, t2)
      if (tNear > tFar) return null
    }
  }
  return tNear >= minT && tNear <= maxT ? tNear : null
}

function applyAutoClearance(
  eye: Vec3,
  target: Vec3,
  frame: ReelFrame,
  groundZ: number,
  subjectRootPath: string | null,
): { eye: Vec3; nudged: boolean } {
  let out: Vec3 = [...eye]
  let nudged = false
  const minClearZ = groundZ + 25
  if (out[2] < minClearZ) {
    out[2] = nz(minClearZ)
    nudged = true
  }
  for (const [path, pose] of frame.actors) {
    if (!pose.visible) continue
    if (subjectRootPath && (path === subjectRootPath || pose.rootPath === subjectRootPath)) continue
    const b = pose.directWorldBboxMm ?? pose.worldBboxMm
    const margin = Math.min(200, Math.max(20, bboxRadius(b) * 0.08))
    if (pointInsideExpandedBox(out, b, margin)) {
      const dx = out[0] - target[0]
      const dy = out[1] - target[1]
      const dz = out[2] - target[2]
      const d = Math.max(1, Math.hypot(dx, dy, dz))
      const push = bboxRadius(b) + margin
      out = [
        nz(out[0] + (dx / d) * push),
        nz(out[1] + (dy / d) * push),
        nz(Math.max(minClearZ, out[2] + Math.max(0, dz / d) * push + margin)),
      ]
      nudged = true
    }
  }

  // Sightline-ray pullback: if a solid wall/roof/frame bar sits strictly between target and eye,
  // pull eye just inside the clear span in front of the nearest occluder (prevents roof/wall clipping).
  const rayDist = Math.hypot(out[0] - target[0], out[1] - target[1], out[2] - target[2])
  if (rayDist > 120) {
    let earliestT = 1.0
    for (const [path, pose] of frame.actors) {
      if (!pose.visible) continue
      if (subjectRootPath && (path === subjectRootPath || pose.rootPath === subjectRootPath)) continue
      const b = pose.directWorldBboxMm
      if (!b) continue
      // Skip thin ground slabs and enclosing room shells that contain both target and eye
      if (b.max[2] - b.min[2] < 40) continue
      if (pointInsideExpandedBox(target, b, 0) && pointInsideExpandedBox(out, b, 0)) continue
      if (pointInsideExpandedBox(target, b, 10)) continue
      const hit = segmentBoxFirstHit(target, out, b, 0.18, 0.96)
      if (hit !== null && hit < earliestT) {
        earliestT = hit
      }
    }
    if (earliestT < 0.96) {
      const pullT = Math.max(0.28, earliestT - Math.min(0.08, 60 / rayDist))
      out = [
        nz(target[0] + (out[0] - target[0]) * pullT),
        nz(target[1] + (out[1] - target[1]) * pullT),
        nz(Math.max(minClearZ, target[2] + (out[2] - target[2]) * pullT)),
      ]
      nudged = true
    }
  }
  return { eye: out, nudged }
}

export function resolveShotWindow(shot: ReelShot, spec: Pick<ReelSpec, 'durationS' | 'bpm'>): [number, number] {
  if (
    Array.isArray(shot.t) &&
    shot.t.length >= 2 &&
    typeof shot.t[0] === 'number' &&
    Number.isFinite(shot.t[0]) &&
    typeof shot.t[1] === 'number' &&
    Number.isFinite(shot.t[1])
  ) {
    return [shot.t[0], Math.max(shot.t[0] + 1e-4, shot.t[1])]
  }
  if (
    Array.isArray(shot.beats) &&
    shot.beats.length >= 2 &&
    typeof shot.beats[0] === 'number' &&
    Number.isFinite(shot.beats[0]) &&
    typeof shot.beats[1] === 'number' &&
    Number.isFinite(shot.beats[1]) &&
    typeof spec.bpm === 'number' &&
    Number.isFinite(spec.bpm) &&
    spec.bpm > 0
  ) {
    const t0 = beatToSeconds(shot.beats[0], spec.bpm)
    const t1 = beatToSeconds(shot.beats[1], spec.bpm)
    return [t0, Math.max(t0 + 1e-4, t1)]
  }
  return [0, Math.max(0.1, spec.durationS)]
}

/** Find the active unmuted shot at time `tS` (or null if none). */
export function findActiveShot(spec: ReelSpec, rawTS: number): ReelShot | null {
  const { tS } = quantizeReelTime(spec, rawTS)
  const unmuted = spec.shots.filter((s) => !s.muted)
  if (unmuted.length === 0) return null
  for (const shot of unmuted) {
    const [t0, t1] = resolveShotWindow(shot, spec)
    if (tS >= t0 && tS <= t1) return shot
  }
  // Fallback: last shot before tS, else first shot
  let fallback = unmuted[0]!
  for (const shot of unmuted) {
    if (resolveShotWindow(shot, spec)[0] <= tS) fallback = shot
  }
  return fallback
}

function evaluateCameraPoseRaw(
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  frame: ReelFrame,
  tS: number,
  shot: ReelShot,
  opts?: { skipSmoothClearance?: boolean; actionClips?: Record<string, ActionClipData> },
): CameraPose {
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0
  const [t0, t1] = resolveShotWindow(shot, spec)
  const rawU = Math.max(0, Math.min(1, (tS - t0) / (t1 - t0)))
  const u = applyEase(rawU, shot.ease ?? 'in_out')

  const trackAnchor = shot.trackAnchor ?? 'core'
  const startSub = resolveSubject(shot.subject, hierarchy, frame, trackAnchor)
  const endSub = shot.endSubject !== undefined ? resolveSubject(shot.endSubject, hierarchy, frame, trackAnchor) : startSub

  const hasExplicitTarget = isFiniteVec3(shot.target)
  const hasExplicitEye = isFiniteVec3(shot.eye)
  const hasExplicitWaypoints = shot.move === 'flythrough' && Array.isArray(shot.waypoints) && shot.waypoints.length >= 2
  const aimOff: Vec3 = isFiniteVec3(shot.aimOffsetMm) ? shot.aimOffsetMm : [0, 0, 0]
  const baseTarget: Vec3 = hasExplicitTarget
    ? [nz(shot.target![0]), nz(shot.target![1]), nz(shot.target![2])]
    : lerp3(startSub.center, endSub.center, u)
  const liveTarget: Vec3 = [
    nz(baseTarget[0] + aimOff[0]),
    nz(baseTarget[1] + aimOff[1]),
    nz(baseTarget[2] + aimOff[2]),
  ]

  const autoRadius = startSub.radius + (endSub.radius - startSub.radius) * u
  const radius =
    typeof shot.subjectRadiusMm === 'number' && Number.isFinite(shot.subjectRadiusMm) && shot.subjectRadiusMm > 0
      ? Math.max(10, shot.subjectRadiusMm)
      : autoRadius

  const lensMm = Array.isArray(shot.lensMm)
    ? shot.lensMm[0] + (shot.lensMm[1] - shot.lensMm[0]) * u
    : (shot.lensMm ?? 35)
  const fovDeg = lensMmToFovDeg(lensMm)
  const halfFovRad = (fovDeg * Math.PI) / 360
  const framingFactor = FRAMING_FACTOR[shot.framing ?? 'medium'] ?? 1.65
  const baseDist =
    typeof shot.distanceMm === 'number' && Number.isFinite(shot.distanceMm) && shot.distanceMm > 0
      ? Math.max(10, shot.distanceMm)
      : (radius * framingFactor) / Math.max(0.1, Math.sin(halfFovRad))

  const baseAz = shot.azimuthDeg ?? 35
  const baseEl = shot.elevationDeg ?? ANGLE_ELEVATION_DEG[shot.angle ?? 'eye_level'] ?? 12

  const mountName = typeof shot.attachTo === 'string' && shot.attachTo.trim() ? shot.attachTo.trim() : null
  const mountNode = mountName ? (hierarchy.byName.get(mountName) ?? null) : null
  const mountPose = mountNode ? (frame.actors.get(mountNode.path) ?? null) : null
  const mountRestCenter = mountNode ? bboxCenter(mountNode.bboxMm) : null

  const eyeAnchor: Vec3 = mountRestCenter && mountPose ? mountRestCenter : liveTarget

  let eye: Vec3
  if (hasExplicitEye) {
    eye = [nz(shot.eye![0]), nz(shot.eye![1]), nz(shot.eye![2])]
  } else {
    switch (shot.move) {
      case 'static':
      case 'track': {
        eye = sphericalEye(eyeAnchor, baseDist, baseAz, baseEl)
        break
      }
      case 'establishing': {
        const span = shot.azimuthSpanDeg ?? [baseAz - 15, baseAz + 15]
        const az = span[0] + (span[1] - span[0]) * u
        eye = sphericalEye(eyeAnchor, baseDist * (1.15 - 0.1 * u), az, baseEl + 8)
        break
      }
      case 'orbit': {
        const span = shot.azimuthSpanDeg ?? [baseAz - 45, baseAz + 45]
        const az = span[0] + (span[1] - span[0]) * u
        eye = sphericalEye(eyeAnchor, baseDist, az, baseEl)
        break
      }
      case 'dolly_in': {
        const d = baseDist * (1.35 - 0.55 * u)
        eye = sphericalEye(eyeAnchor, d, baseAz, baseEl)
        break
      }
      case 'dolly_out': {
        const d = baseDist * (0.85 + 0.65 * u)
        eye = sphericalEye(eyeAnchor, d, baseAz, baseEl)
        break
      }
      case 'crane_up': {
        const el = baseEl - 8 + 32 * u
        const az = baseAz + 14 * u
        eye = sphericalEye(eyeAnchor, baseDist * (0.95 + 0.2 * u), az, el)
        break
      }
      case 'crane_down': {
        const el = baseEl + 28 - 28 * u
        const az = baseAz - 10 * u
        eye = sphericalEye(eyeAnchor, baseDist * (1.15 - 0.2 * u), az, el)
        break
      }
      case 'flythrough': {
        const pts = shot.waypoints && shot.waypoints.length >= 2 ? shot.waypoints : null
        if (pts) {
          const scaled = u * (pts.length - 1)
          const idx = Math.min(pts.length - 2, Math.floor(scaled))
          const frac = scaled - idx
          if (pts.length >= 3) {
            const p0 = pts[Math.max(0, idx - 1)]!
            const p1 = pts[idx]!
            const p2 = pts[idx + 1]!
            const p3 = pts[Math.min(pts.length - 1, idx + 2)]!
            eye = catmullRom3(p0, p1, p2, p3, frac)
          } else {
            eye = lerp3(pts[idx]!, pts[idx + 1]!, frac)
          }
        } else {
          eye = sphericalEye(eyeAnchor, baseDist * (1.2 - 0.4 * u), baseAz + 30 * u, baseEl)
        }
        break
      }
      default:
        eye = sphericalEye(eyeAnchor, baseDist, baseAz, baseEl)
    }
  }

  let finalTarget = liveTarget
  if (mountNode && mountPose && mountRestCenter) {
    const mountLiveCenter = matTransformPoint(mountPose.worldMatrix, mountRestCenter)
    const localOffset: Vec3 = [
      eye[0] - mountRestCenter[0],
      eye[1] - mountRestCenter[1],
      eye[2] - mountRestCenter[2],
    ]
    const rotatedOffset = rigidRotateDir(mountPose.worldMatrix, localOffset)
    eye = [
      nz(mountLiveCenter[0] + rotatedOffset[0]),
      nz(mountLiveCenter[1] + rotatedOffset[1]),
      nz(mountLiveCenter[2] + rotatedOffset[2]),
    ]
    if (!hasExplicitTarget && shot.subject === mountName) {
      finalTarget = [
        nz(mountLiveCenter[0] + aimOff[0]),
        nz(mountLiveCenter[1] + aimOff[1]),
        nz(mountLiveCenter[2] + aimOff[2]),
      ]
    }
  }

  const subjectRootPath =
    startSub.actorPath ? (hierarchy.byName.get(startSub.actorPath)?.rootPath ?? startSub.actorPath) : null
  // Zero-surprise tripod law: explicit `eye` or `flythrough` `waypoints` default to `sightlineClearance: 'off'`
  // unless explicitly opted into 'smooth' or 'on'.
  const effectiveClearance =
    shot.sightlineClearance ?? (hasExplicitEye || hasExplicitWaypoints ? 'off' : 'smooth')

  let cleared: { eye: Vec3; nudged: boolean }
  if (effectiveClearance === 'off') {
    cleared = { eye, nudged: false }
  } else if (effectiveClearance === 'smooth' && !opts?.skipSmoothClearance) {
    const rawCleared = applyAutoClearance(eye, finalTarget, frame, groundZ, subjectRootPath)
    if (!rawCleared.nudged) {
      cleared = rawCleared
    } else {
      // Smooth temporal Gaussian average of clearance eye over ±0.16s so thin foreground rings never 1-frame snap
      const offsets = [-0.16, -0.08, 0, 0.08, 0.16]
      const weights = [0.12, 0.22, 0.32, 0.22, 0.12]
      let sx = 0
      let sy = 0
      let sz = 0
      let wSum = 0
      for (let i = 0; i < offsets.length; i++) {
        const tk = Math.max(t0, Math.min(t1, tS + offsets[i]!))
        const w = weights[i]!
        if (Math.abs(tk - tS) < 1e-5) {
          sx += rawCleared.eye[0] * w
          sy += rawCleared.eye[1] * w
          sz += rawCleared.eye[2] * w
        } else {
          const fk = evaluateReelAt(spec, hierarchy, tk, { actionClips: opts?.actionClips })
          const pk = evaluateCameraPoseRaw(spec, hierarchy, fk, tk, shot, {
            skipSmoothClearance: true,
            actionClips: opts?.actionClips,
          })
          sx += pk.eyeMm[0] * w
          sy += pk.eyeMm[1] * w
          sz += pk.eyeMm[2] * w
        }
        wSum += w
      }
      cleared = {
        eye: [nz(sx / wSum), nz(sy / wSum), nz(sz / wSum)],
        nudged: true,
      }
    }
  } else {
    cleared = applyAutoClearance(eye, finalTarget, frame, groundZ, subjectRootPath)
  }

  const dof = shot.dof
    ? computeDofMetrics(shot.dof, lensMm, cleared.eye, finalTarget, hierarchy, frame)
    : undefined
  return {
    shotId: shot.id,
    eyeMm: cleared.eye,
    targetMm: finalTarget,
    fovDeg,
    lensMm,
    subjectRadiusMm: radius,
    nudged: cleared.nudged,
    ...(dof ? { dof } : {}),
  }
}

/**
 * Evaluate the camera pose in Sand3D z-up mm at time `tS` (synced to reel.stepFps tick).
 * Supports decoupled `trackAnchor` ('root'|'hips'|'chest'|'core'|'bbox'), `aimOffsetMm`,
 * deterministic temporal damping (`smoothS`), and zero-surprise tripod clearance.
 */
export function evaluateCameraAt(
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  frame: ReelFrame,
  rawTS: number,
  opts?: { actionClips?: Record<string, ActionClipData> },
): CameraPose {
  const { tS } = quantizeReelTime(spec, rawTS)
  const shot = findActiveShot(spec, tS)

  if (!shot) {
    const sceneSub = resolveSubject('__scene__', hierarchy, frame)
    const lensMm = 35
    const fovDeg = lensMmToFovDeg(lensMm)
    const dist = (sceneSub.radius * 2.2) / Math.sin((fovDeg * Math.PI) / 360)
    const eye = sphericalEye(sceneSub.center, dist, 40, 26)
    return {
      shotId: null,
      eyeMm: eye,
      targetMm: sceneSub.center,
      fovDeg,
      lensMm,
      subjectRadiusMm: sceneSub.radius,
      nudged: false,
    }
  }

  const cur = evaluateCameraPoseRaw(spec, hierarchy, frame, tS, shot, { actionClips: opts?.actionClips })
  const smoothS = typeof shot.smoothS === 'number' && Number.isFinite(shot.smoothS) ? shot.smoothS : 0
  if (smoothS <= 1e-3) return cur

  // Deterministic exponential temporal damping over past timestamps in [t0, tS]
  const [t0] = resolveShotWindow(shot, spec)
  const span = Math.min(tS - t0, smoothS * 3)
  if (span <= 1e-4) return cur
  const sampleCount = Math.min(8, Math.max(3, Math.ceil(span * 12)))
  let ex = 0
  let ey = 0
  let ez = 0
  let tx = 0
  let ty = 0
  let tz = 0
  let wSum = 0
  for (let i = 0; i < sampleCount; i++) {
    const dt = (span * i) / (sampleCount - 1)
    const tk = Math.max(t0, tS - dt)
    const w = Math.exp(-dt / smoothS)
    const p =
      i === 0
        ? cur
        : evaluateCameraPoseRaw(
            spec,
            hierarchy,
            evaluateReelAt(spec, hierarchy, tk, { actionClips: opts?.actionClips }),
            tk,
            shot,
            { skipSmoothClearance: true, actionClips: opts?.actionClips },
          )
    ex += p.eyeMm[0] * w
    ey += p.eyeMm[1] * w
    ez += p.eyeMm[2] * w
    tx += p.targetMm[0] * w
    ty += p.targetMm[1] * w
    tz += p.targetMm[2] * w
    wSum += w
  }
  const dampedEye: Vec3 = [nz(ex / wSum), nz(ey / wSum), nz(ez / wSum)]
  const dampedTarget: Vec3 = [nz(tx / wSum), nz(ty / wSum), nz(tz / wSum)]
  const dof = shot.dof
    ? computeDofMetrics(shot.dof, cur.lensMm, dampedEye, dampedTarget, hierarchy, frame)
    : undefined
  return {
    ...cur,
    eyeMm: dampedEye,
    targetMm: dampedTarget,
    ...(dof ? { dof } : {}),
  }
}
