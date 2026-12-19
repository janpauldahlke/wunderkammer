/**
 * Pure deterministic kinematics for dsh-reel (Sand3D z-up millimetres).
 *
 * Shared by both the 10 ms Node linter (reel_check) and the browser Three.js
 * player (ReelStage) so collision checks and 60 FPS playback agree 1:1.
 */
import {
  nz,
  type AxisName,
  type BboxMm,
  type EaseKind,
  type ReelCue,
  type ReelSpec,
  type Vec3,
} from '../shared/types.ts'
import type { ParsedActorNode, ParsedGlbHierarchy } from './cast.ts'

export interface ActorPose {
  name: string
  /** Translation offset in Sand3D z-up mm relative to rest pose. */
  offsetMm: Vec3
  /** Euler rotation in degrees around [X, Y, Z] (Sand3D z-up) about pivotMm. */
  rotationDeg: Vec3
  /** Pivot point in Sand3D world mm (rest pose). */
  pivotMm: Vec3
  /** Evaluated world bbox in Sand3D mm. */
  worldBboxMm: BboxMm
  /** Evaluated world center in Sand3D mm. */
  worldCenterMm: Vec3
  /** True if any active cue moved or rotated this actor at time tS. */
  moved: boolean
  /** True if any active move cue requested groundClamp. */
  groundClamped: boolean
  /** Parent actor name if currently locked by an active `attach` cue. */
  attachedTo: string | null
}

export interface LightPose {
  name: string
  /** Multiplier relative to base GLB light intensity (1.0 = unchanged). */
  intensityScale: number
  /** Optional target sRGB hex color override. */
  colorHex: string | null
}

export interface ReelFrame {
  tS: number
  actors: Map<string, ActorPose>
  lights: Map<string, LightPose>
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
    case 'in_out':
    default:
      return x * x * (3 - 2 * x)
  }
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

function rotatePointEulerDeg(p: Vec3, pivot: Vec3, rotDeg: Vec3): Vec3 {
  if (rotDeg[0] === 0 && rotDeg[1] === 0 && rotDeg[2] === 0) return p
  let x = p[0] - pivot[0]
  let y = p[1] - pivot[1]
  let z = p[2] - pivot[2]
  const rad = Math.PI / 180
  if (rotDeg[0] !== 0) {
    const a = rotDeg[0] * rad
    const c = Math.cos(a)
    const s = Math.sin(a)
    const ny = y * c - z * s
    const nzz = y * s + z * c
    y = ny
    z = nzz
  }
  if (rotDeg[1] !== 0) {
    const a = rotDeg[1] * rad
    const c = Math.cos(a)
    const s = Math.sin(a)
    const nx = x * c + z * s
    const nzz = -x * s + z * c
    x = nx
    z = nzz
  }
  if (rotDeg[2] !== 0) {
    const a = rotDeg[2] * rad
    const c = Math.cos(a)
    const s = Math.sin(a)
    const nx = x * c - y * s
    const ny = x * s + y * c
    x = nx
    y = ny
  }
  return [nz(x + pivot[0]), nz(y + pivot[1]), nz(z + pivot[2])]
}

function transformBbox(bbox: BboxMm, pivot: Vec3, rotDeg: Vec3, offset: Vec3): BboxMm {
  if (rotDeg[0] === 0 && rotDeg[1] === 0 && rotDeg[2] === 0) {
    return {
      min: add3(bbox.min, offset),
      max: add3(bbox.max, offset),
    }
  }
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
        const rp = add3(rotatePointEulerDeg([x, y, z], pivot, rotDeg), offset)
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

function cueWindow(cue: ReelCue, durationS: number): [number, number] {
  const start = cue.t?.[0] ?? 0
  const end = cue.t?.[1] ?? durationS
  return [start, Math.max(start + 1e-6, end)]
}

/**
 * Evaluate all unmuted cues in `spec` at time `tS` against `hierarchy`.
 */
export function evaluateReelAt(
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  tS: number,
): ReelFrame {
  const durationS = Math.max(0.1, spec.durationS)
  const groundZ = hierarchy.totalBboxMm?.min[2] ?? 0
  const actors = new Map<string, ActorPose>()
  const lights = new Map<string, LightPose>()

  // Seed rest poses for all top-level actors + any explicitly targeted sub-dolls
  const ensureActor = (name: string): { node: ParsedActorNode; pose: ActorPose } | null => {
    const node = hierarchy.byName.get(name)
    if (!node) return null
    let pose = actors.get(node.path)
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
        attachedTo: null,
      }
      actors.set(node.path, pose)
    }
    return { node, pose }
  }

  for (const top of hierarchy.topActors) {
    ensureActor(top.path)
  }
  for (const l of hierarchy.lights) {
    lights.set(l.name, { name: l.name, intensityScale: 1, colorHex: l.colorHex })
  }

  const activeCues = spec.cues.filter((c) => !c.muted)
  const spinDegByCueTarget = new Map<string, number>()

  // Pass 1: primary motion verbs (spin, bob, orbit, move, pose, light_cue)
  for (const cue of activeCues) {
    const [t0, t1] = cueWindow(cue, durationS)
    const span = t1 - t0

    if (cue.verb === 'light_cue') {
      if (tS < t0 || tS > t1) continue
      const u = Math.max(0, Math.min(1, (tS - t0) / span))
      const eu = applyEase(u, cue.ease ?? 'linear')
      const entry = lights.get(cue.target) ?? { name: cue.target, intensityScale: 1, colorHex: null }
      let scale = entry.intensityScale
      if (typeof cue.intensity === 'number') {
        scale = cue.intensity
      } else if (Array.isArray(cue.intensity) && cue.intensity.length >= 2) {
        scale = cue.intensity[0]! + (cue.intensity[1]! - cue.intensity[0]!) * eu
      }
      if (cue.flicker && cue.flicker.periodS > 0) {
        scale *= 1 + cue.flicker.amp * Math.sin((2 * Math.PI * (tS - t0)) / cue.flicker.periodS)
      }
      entry.intensityScale = nz(Math.max(0, scale))
      if (typeof cue.color === 'string') {
        entry.colorHex = cue.color
      } else if (Array.isArray(cue.color) && cue.color.length >= 2) {
        entry.colorHex = lerpHex(cue.color[0]!, cue.color[1]!, eu)
      }
      lights.set(cue.target, entry)
      continue
    }

    if (cue.verb === 'look_at' || cue.verb === 'attach') continue

    const resolved = ensureActor(cue.target)
    if (!resolved) continue
    const { node, pose } = resolved

    if (cue.verb === 'spin') {
      if (tS < t0) continue
      const elapsed = Math.min(tS, t1) - t0
      let angleDeg = 0
      if (cue.follows && spinDegByCueTarget.has(cue.follows)) {
        angleDeg = spinDegByCueTarget.get(cue.follows)! * (cue.gearRatio ?? 1)
      } else if (typeof cue.rpm === 'number') {
        angleDeg = cue.rpm * 6 * elapsed
      } else if (typeof cue.deg === 'number') {
        const u = Math.max(0, Math.min(1, elapsed / span))
        angleDeg = cue.deg * applyEase(u, cue.ease ?? 'linear')
      }
      const axis = cue.axis ?? 'Z'
      const idx = axis === 'X' ? 0 : axis === 'Y' ? 1 : 2
      pose.pivotMm = resolvePivot(node, cue.pivot ?? 'center')
      pose.rotationDeg[idx] = nz(pose.rotationDeg[idx]! + angleDeg)
      pose.moved = true
      spinDegByCueTarget.set(cue.target, angleDeg)
      spinDegByCueTarget.set(cue.id, angleDeg)
      continue
    }

    if (cue.verb === 'bob') {
      if (tS < t0 || tS > t1) continue
      const period = Math.max(0.1, cue.periodS ?? 3.0)
      const phase = cue.phase ?? 0
      const theta = (2 * Math.PI * (tS - t0)) / period + phase
      const amp = cue.ampMm ?? 40
      const axis = cue.axis ?? 'Z'
      const idx = axis === 'X' ? 0 : axis === 'Y' ? 1 : 2
      pose.offsetMm[idx] = nz(pose.offsetMm[idx]! + amp * Math.sin(theta))
      if (typeof cue.pitchDeg === 'number') {
        pose.rotationDeg[0] = nz(pose.rotationDeg[0]! + cue.pitchDeg * Math.cos(theta))
      }
      if (typeof cue.rollDeg === 'number') {
        pose.rotationDeg[1] = nz(pose.rotationDeg[1]! + cue.rollDeg * Math.sin(theta))
      }
      pose.moved = true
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
      continue
    }

    if (cue.verb === 'move') {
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
      pose.offsetMm = add3(pose.offsetMm, [delta[0] * eu, delta[1] * eu, delta[2] * eu + arcZ])
      if (cue.faceMotion && (Math.abs(delta[0]) > 1e-3 || Math.abs(delta[1]) > 1e-3)) {
        pose.rotationDeg[2] = nz((Math.atan2(delta[1], delta[0]) * 180) / Math.PI)
      }
      if (cue.groundClamp) {
        pose.groundClamped = true
      }
      pose.moved = true
      continue
    }

    if (cue.verb === 'pose') {
      if (tS < t0) continue
      const elapsed = Math.min(tS, t1) - t0
      const jointMeta =
        hierarchy.joints.find((j) => j.name === cue.joint || j.node === node.nodeName) ?? null
      const fromDeg = cue.from ?? 0
      const toDeg = cue.toDeg ?? (typeof (cue as unknown as { to?: number }).to === 'number' ? (cue as unknown as { to: number }).to : 0)
      let u: number
      if (cue.pingPong) {
        const period = Math.max(0.2, cue.periodS ?? span)
        u = 0.5 - 0.5 * Math.cos((2 * Math.PI * elapsed) / period)
      } else {
        u = applyEase(Math.max(0, Math.min(1, elapsed / span)), cue.ease ?? 'in_out')
      }
      let angle = fromDeg + (toDeg - fromDeg) * u
      if (jointMeta?.range) {
        angle = Math.max(jointMeta.range[0], Math.min(jointMeta.range[1], angle))
      }
      const axis =
        typeof jointMeta?.axis === 'string' && (jointMeta.axis === 'X' || jointMeta.axis === 'Y' || jointMeta.axis === 'Z')
          ? jointMeta.axis
          : cue.axis ?? 'Z'
      const idx = axis === 'X' ? 0 : axis === 'Y' ? 1 : 2
      if (jointMeta) pose.pivotMm = [...jointMeta.positionMm]
      pose.rotationDeg[idx] = nz(pose.rotationDeg[idx]! + angle)
      pose.moved = true
      continue
    }
  }

  // Pass 2: attach cues (lock child offset to parent offset over [t0, t1])
  for (const cue of activeCues) {
    if (cue.verb !== 'attach' || !cue.parent) continue
    const [t0, t1] = cueWindow(cue, durationS)
    if (tS < t0 || tS > t1) continue
    const childRes = ensureActor(cue.target)
    const parentRes = ensureActor(cue.parent)
    if (!childRes || !parentRes) continue
    childRes.pose.offsetMm = add3(childRes.pose.offsetMm, parentRes.pose.offsetMm)
    childRes.pose.attachedTo = parentRes.node.path
    childRes.pose.moved = childRes.pose.moved || parentRes.pose.moved
  }

  // Finalize world bboxes + groundClamp
  for (const [path, pose] of actors) {
    const node = hierarchy.byName.get(path)!
    let wb = transformBbox(node.bboxMm, pose.pivotMm, pose.rotationDeg, pose.offsetMm)
    if (pose.groundClamped && wb.min[2] < groundZ) {
      const lift = groundZ - wb.min[2]
      pose.offsetMm[2] = nz(pose.offsetMm[2] + lift)
      wb = {
        min: [wb.min[0], wb.min[1], nz(wb.min[2] + lift)],
        max: [wb.max[0], wb.max[1], nz(wb.max[2] + lift)],
      }
    }
    pose.worldBboxMm = wb
    pose.worldCenterMm = [
      nz((wb.min[0] + wb.max[0]) / 2),
      nz((wb.min[1] + wb.max[1]) / 2),
      nz((wb.min[2] + wb.max[2]) / 2),
    ]
  }

  // Pass 3: look_at cues (orient toward evaluated worldCenterMm of aimAt)
  for (const cue of activeCues) {
    if (cue.verb !== 'look_at' || cue.aimAt === undefined) continue
    const [t0, t1] = cueWindow(cue, durationS)
    if (tS < t0 || tS > t1) continue
    const res = ensureActor(cue.target)
    if (!res) continue
    let aimPoint: Vec3 | null = null
    if (Array.isArray(cue.aimAt) && cue.aimAt.length === 3) {
      aimPoint = [cue.aimAt[0], cue.aimAt[1], cue.aimAt[2]]
    } else if (typeof cue.aimAt === 'string') {
      const targetNode = hierarchy.byName.get(cue.aimAt)
      if (targetNode) {
        const targetPose = actors.get(targetNode.path)
        aimPoint = targetPose ? targetPose.worldCenterMm : targetNode.centerMm
      }
    }
    if (!aimPoint) continue
    const dir = sub3(aimPoint, res.pose.worldCenterMm)
    const horiz = Math.hypot(dir[0], dir[1])
    if (horiz > 1e-3 || Math.abs(dir[2]) > 1e-3) {
      res.pose.rotationDeg[2] = nz((Math.atan2(dir[1], dir[0]) * 180) / Math.PI)
      res.pose.rotationDeg[0] = nz((Math.atan2(dir[2], Math.max(1e-3, horiz)) * 180) / Math.PI)
      res.pose.moved = true
    }
  }

  return { tS, actors, lights }
}
