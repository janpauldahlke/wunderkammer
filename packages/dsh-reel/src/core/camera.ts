/**
 * Subject-relative cinematographer — compiles high-level ReelShot specs
 * (framing, angle, lensMm, move) into exact Sand3D z-up mm camera poses with
 * smart auto-clearance around solid actor bboxes.
 */
import {
  nz,
  type BboxMm,
  type ReelShot,
  type ReelSpec,
  type ShotAngleKind,
  type ShotFramingKind,
  type Vec3,
} from '../shared/types.ts'
import type { ParsedGlbHierarchy } from './cast.ts'
import { applyEase, beatToSeconds, quantizeReelTime, type ReelFrame } from './kinematics.ts'

export interface CameraPose {
  shotId: string | null
  eyeMm: Vec3
  targetMm: Vec3
  fovDeg: number
  lensMm: number
  subjectRadiusMm: number
  nudged: boolean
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

const CORE_ANCHOR_PRIMARY_RE = /(?:^|[_/-])(pelvis|hip_root|hips|floorpan|chassis|hull)(?:$|[_/-])/i
const CORE_ANCHOR_SECONDARY_RE = /(?:^|[_/-])(torso|chest|trunk|body|cabin)(?:$|[_/-])/i

function findCoreAnchorPath(
  actorPath: string,
  hierarchy: ParsedGlbHierarchy,
): string | null {
  const actor = hierarchy.byName.get(actorPath)
  if (!actor || actor.children.length === 0) return null
  const prefix = `${actor.path}/`
  let secondary: string | null = null
  const seen = new Set<string>()
  for (const node of hierarchy.byName.values()) {
    if (seen.has(node.path)) continue
    seen.add(node.path)
    if (!node.path.startsWith(prefix)) continue
    if (CORE_ANCHOR_PRIMARY_RE.test(node.nodeName)) return node.path
    if (!secondary && CORE_ANCHOR_SECONDARY_RE.test(node.nodeName)) secondary = node.path
  }
  return secondary
}

function resolveSubject(
  subject: string | Vec3 | undefined,
  hierarchy: ParsedGlbHierarchy,
  frame: ReelFrame,
  trackAnchor: 'core' | 'bbox' = 'core',
): { center: Vec3; radius: number; actorPath: string | null } {
  if (Array.isArray(subject) && subject.length === 3) {
    const fallbackR = hierarchy.totalBboxMm ? bboxRadius(hierarchy.totalBboxMm) * 0.25 : 500
    return { center: [nz(subject[0]), nz(subject[1]), nz(subject[2])], radius: fallbackR, actorPath: null }
  }
  if (typeof subject === 'string' && subject !== '__scene__') {
    const node = hierarchy.byName.get(subject)
    if (node) {
      const pose = frame.actors.get(node.path)
      if (trackAnchor === 'core' && pose) {
        const restCenter = bboxCenter(node.bboxMm)
        const restRadius = bboxRadius(node.bboxMm)
        const corePath = findCoreAnchorPath(node.path, hierarchy)
        if (corePath) {
          const coreNode = hierarchy.byName.get(corePath)
          const corePose = frame.actors.get(corePath)
          if (coreNode && corePose) {
            const coreRestCenter = bboxCenter(coreNode.bboxMm)
            const center: Vec3 = [
              nz(corePose.worldCenterMm[0] + (restCenter[0] - coreRestCenter[0])),
              nz(corePose.worldCenterMm[1] + (restCenter[1] - coreRestCenter[1])),
              nz(corePose.worldCenterMm[2] + (restCenter[2] - coreRestCenter[2])),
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

/**
 * Evaluate the camera pose in Sand3D z-up mm at time `tS` (synced to reel.stepFps tick).
 */
export function evaluateCameraAt(
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  frame: ReelFrame,
  rawTS: number,
): CameraPose {
  const { tS } = quantizeReelTime(spec, rawTS)
  const shot = findActiveShot(spec, tS)
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0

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

  const [t0, t1] = resolveShotWindow(shot, spec)
  const rawU = Math.max(0, Math.min(1, (tS - t0) / (t1 - t0)))
  const u = applyEase(rawU, shot.ease ?? 'in_out')

  const trackAnchor = shot.trackAnchor ?? 'core'
  const startSub = resolveSubject(shot.subject, hierarchy, frame, trackAnchor)
  const endSub = shot.endSubject !== undefined ? resolveSubject(shot.endSubject, hierarchy, frame, trackAnchor) : startSub

  const target = lerp3(startSub.center, endSub.center, u)
  const radius = startSub.radius + (endSub.radius - startSub.radius) * u

  const lensMm = shot.lensMm ?? 35
  const fovDeg = lensMmToFovDeg(lensMm)
  const halfFovRad = (fovDeg * Math.PI) / 360
  const framingFactor = FRAMING_FACTOR[shot.framing ?? 'medium'] ?? 1.65
  const baseDist = (radius * framingFactor) / Math.max(0.1, Math.sin(halfFovRad))

  const baseAz = shot.azimuthDeg ?? 35
  const baseEl = shot.elevationDeg ?? ANGLE_ELEVATION_DEG[shot.angle ?? 'eye_level'] ?? 12

  let eye: Vec3
  switch (shot.move) {
    case 'static':
    case 'track': {
      eye = sphericalEye(target, baseDist, baseAz, baseEl)
      break
    }
    case 'establishing': {
      const span = shot.azimuthSpanDeg ?? [baseAz - 15, baseAz + 15]
      const az = span[0] + (span[1] - span[0]) * u
      eye = sphericalEye(target, baseDist * (1.15 - 0.1 * u), az, baseEl + 8)
      break
    }
    case 'orbit': {
      const span = shot.azimuthSpanDeg ?? [baseAz - 45, baseAz + 45]
      const az = span[0] + (span[1] - span[0]) * u
      eye = sphericalEye(target, baseDist, az, baseEl)
      break
    }
    case 'dolly_in': {
      const d = baseDist * (1.35 - 0.55 * u)
      eye = sphericalEye(target, d, baseAz, baseEl)
      break
    }
    case 'dolly_out': {
      const d = baseDist * (0.85 + 0.65 * u)
      eye = sphericalEye(target, d, baseAz, baseEl)
      break
    }
    case 'crane_up': {
      const el = baseEl - 8 + 32 * u
      const az = baseAz + 14 * u
      eye = sphericalEye(target, baseDist * (0.95 + 0.2 * u), az, el)
      break
    }
    case 'crane_down': {
      const el = baseEl + 28 - 28 * u
      const az = baseAz - 10 * u
      eye = sphericalEye(target, baseDist * (1.15 - 0.2 * u), az, el)
      break
    }
    case 'flythrough': {
      const pts = shot.waypoints && shot.waypoints.length >= 2 ? shot.waypoints : null
      if (pts) {
        const scaled = u * (pts.length - 1)
        const idx = Math.min(pts.length - 2, Math.floor(scaled))
        const frac = scaled - idx
        eye = lerp3(pts[idx]!, pts[idx + 1]!, frac)
      } else {
        eye = sphericalEye(target, baseDist * (1.2 - 0.4 * u), baseAz + 30 * u, baseEl)
      }
      break
    }
    default:
      eye = sphericalEye(target, baseDist, baseAz, baseEl)
  }

  const subjectRootPath =
    startSub.actorPath ? (hierarchy.byName.get(startSub.actorPath)?.rootPath ?? startSub.actorPath) : null
  const cleared = applyAutoClearance(eye, target, frame, groundZ, subjectRootPath)
  return {
    shotId: shot.id,
    eyeMm: cleared.eye,
    targetMm: target,
    fovDeg,
    lensMm,
    subjectRadiusMm: radius,
    nudged: cleared.nudged,
  }
}
