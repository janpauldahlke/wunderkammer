/**
 * Semantic Hand Presets, 2-Bone Analytical Arm-IK & 3-DOF Wrist Orientation Lock
 * for articulated Sand3D human rigs (e.g. doll_v1_2_human_rig & role-tagged rigs).
 *
 * Pure-Node, deterministic, zero external dependencies. Operates directly on
 * Sand3D z-up millimetre world coordinates & joint local Euler angles so
 * kinematics.ts, reel_check, Three.js ReelStage, and Blender reel_preview
 * agree 1:1.
 */
import {
  nz,
  type CastJoint,
  type HandLockMode,
  type HandPresetName,
  type Vec3,
} from '../shared/types.ts'
import type { ParsedActorNode, ParsedGlbHierarchy } from './cast.ts'

type Mat4 = number[]
/** Row-major 3x3 rotation matrix: [r00,r01,r02, r10,r11,r12, r20,r21,r22]. */
type Mat3 = [number, number, number, number, number, number, number, number, number]

// ------------------------------------------------------------------ Hand Presets

export interface HandPresetAngles {
  fingersCurlDeg: number
  thumbCurlDeg: number
}

/** Semantic hand presets matching doll_v1_2_human_rig's 2-DOF articulated hands. */
export const HAND_PRESETS: Readonly<Record<HandPresetName, HandPresetAngles>> = {
  open: { fingersCurlDeg: -12, thumbCurlDeg: -8 },
  relaxed: { fingersCurlDeg: 22, thumbCurlDeg: 15 },
  cup: { fingersCurlDeg: 48, thumbCurlDeg: 32 },
  hold: { fingersCurlDeg: 65, thumbCurlDeg: 48 },
  fist: { fingersCurlDeg: 98, thumbCurlDeg: 72 },
}

export const HAND_PRESET_NAMES = Object.keys(HAND_PRESETS) as HandPresetName[]

export function isHandPresetName(v: unknown): v is HandPresetName {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(HAND_PRESETS, v)
}

export interface ResolvedHandJoints {
  fingers: { node: ParsedActorNode; jointMeta: CastJoint } | null
  thumb: { node: ParsedActorNode; jointMeta: CastJoint } | null
}

/**
 * Locate left or right articulated hand curl joints (`fingers_{l,r}_curl`, `thumb_{l,r}_curl`)
 * on `actorNode` using `role` metadata first, falling back to canonical naming.
 */
export function resolveHandFingerJoints(
  hierarchy: ParsedGlbHierarchy,
  actorNode: ParsedActorNode,
  side: 'l' | 'r',
): ResolvedHandJoints {
  const rootPath = actorNode.rootPath
  const prefix = `${actorNode.path}/`
  const inSubtree = (j: CastJoint): boolean => {
    const n = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
    if (!n) return false
    if (n.path === actorNode.path || n.path.startsWith(prefix)) return true
    return n.rootPath === rootPath
  }

  const pickJoint = (
    roleMatches: string[],
    nameRe: RegExp,
  ): { node: ParsedActorNode; jointMeta: CastJoint } | null => {
    // 1. Exact role contract match
    for (const j of hierarchy.joints) {
      if (!inSubtree(j)) continue
      const r = j.role?.toLowerCase()
      if (r && roleMatches.includes(r)) {
        const node = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
        if (node) return { node, jointMeta: j }
      }
    }
    // 2. Canonical name fallback
    for (const j of hierarchy.joints) {
      if (!inSubtree(j)) continue
      if (nameRe.test(j.name) || nameRe.test(j.node)) {
        const node = (j.nodePath ? hierarchy.byName.get(j.nodePath) : null) ?? hierarchy.nodeByJointName.get(j.name)
        if (node) return { node, jointMeta: j }
      }
    }
    return null
  }

  const fingersRe = new RegExp(`(?:^|[_/-])fingers?_${side}(?:_curl)?$`, 'i')
  const thumbRe = new RegExp(`(?:^|[_/-])thumb_${side}(?:_curl)?$`, 'i')

  return {
    fingers: pickJoint([`hand_${side}.fingers_curl`, `hand_${side}.fingers`], fingersRe),
    thumb: pickJoint([`hand_${side}.thumb_curl`, `hand_${side}.thumb`], thumbRe),
  }
}

/**
 * Expand `handL` / `handR` semantic presets into concrete joint-angle entries,
 * letting any explicit key in `explicitJoints` override the preset cleanly.
 */
export function expandPoseFrameJoints(
  hierarchy: ParsedGlbHierarchy,
  actorNode: ParsedActorNode,
  explicitJoints: Record<string, number> | undefined,
  handL: HandPresetName | undefined,
  handR: HandPresetName | undefined,
  resolveJointFn: (
    h: ParsedGlbHierarchy,
    a: ParsedActorNode,
    key: string,
  ) => { node: ParsedActorNode; jointMeta: CastJoint | null } | null,
): Record<string, number> {
  const out: Record<string, number> = {}
  const explicitCanon = new Set<string>()

  if (explicitJoints && typeof explicitJoints === 'object') {
    for (const [k, v] of Object.entries(explicitJoints)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue
      const res = resolveJointFn(hierarchy, actorNode, k)
      const canon = res ? (res.jointMeta?.name ?? res.node.path) : k
      out[canon] = v
      explicitCanon.add(canon)
    }
  }

  const applySide = (side: 'l' | 'r', preset: HandPresetName | undefined) => {
    if (!preset || !isHandPresetName(preset)) return
    const angles = HAND_PRESETS[preset]
    const hj = resolveHandFingerJoints(hierarchy, actorNode, side)
    if (hj.fingers) {
      const canon = hj.fingers.jointMeta.name
      if (!explicitCanon.has(canon)) out[canon] = angles.fingersCurlDeg
    }
    if (hj.thumb) {
      const canon = hj.thumb.jointMeta.name
      if (!explicitCanon.has(canon)) out[canon] = angles.thumbCurlDeg
    }
  }

  applySide('l', handL)
  applySide('r', handR)
  return out
}

// ------------------------------------------------------------------ 3D Math Helpers

const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function wrapRad(a: number): number {
  let x = a
  while (x > Math.PI) x -= 2 * Math.PI
  while (x < -Math.PI) x += 2 * Math.PI
  return x
}

function vAdd(a: Vec3, b: Vec3): Vec3 {
  return [nz(a[0] + b[0]), nz(a[1] + b[1]), nz(a[2] + b[2])]
}

function vSub(a: Vec3, b: Vec3): Vec3 {
  return [nz(a[0] - b[0]), nz(a[1] - b[1]), nz(a[2] - b[2])]
}

function vScale(v: Vec3, s: number): Vec3 {
  return [nz(v[0] * s), nz(v[1] * s), nz(v[2] * s)]
}

function vDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function vCross(a: Vec3, b: Vec3): Vec3 {
  return [
    nz(a[1] * b[2] - a[2] * b[1]),
    nz(a[2] * b[0] - a[0] * b[2]),
    nz(a[0] * b[1] - a[1] * b[0]),
  ]
}

function vLen(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}

function vNorm(v: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const l = vLen(v)
  if (!Number.isFinite(l) || l < 1e-8) return [...fallback]
  return [nz(v[0] / l), nz(v[1] / l), nz(v[2] / l)]
}

function anyOrthogonal(v: Vec3): Vec3 {
  const ax: Vec3 = Math.abs(v[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0]
  return vNorm(vCross(v, ax), [0, 0, 1])
}

function mat4ToMat3(m: Mat4): Mat3 {
  return [
    m[0]!, m[4]!, m[8]!,
    m[1]!, m[5]!, m[9]!,
    m[2]!, m[6]!, m[10]!,
  ]
}

function mat3Transpose(m: Mat3): Mat3 {
  return [
    m[0], m[3], m[6],
    m[1], m[4], m[7],
    m[2], m[5], m[8],
  ]
}

function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const out = new Array<number>(9)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3 + 0]! * b[0 * 3 + c]! +
        a[r * 3 + 1]! * b[1 * 3 + c]! +
        a[r * 3 + 2]! * b[2 * 3 + c]!
    }
  }
  return out as Mat3
}

function mat3MulVec(m: Mat3, v: Vec3): Vec3 {
  return [
    nz(m[0] * v[0] + m[1] * v[1] + m[2] * v[2]),
    nz(m[3] * v[0] + m[4] * v[1] + m[5] * v[2]),
    nz(m[6] * v[0] + m[7] * v[1] + m[8] * v[2]),
  ]
}

function mat3FromCols(c0: Vec3, c1: Vec3, c2: Vec3): Mat3 {
  return [
    c0[0], c1[0], c2[0],
    c0[1], c1[1], c2[1],
    c0[2], c1[2], c2[2],
  ]
}

function rotAxisMat3(axisIdx: 0 | 1 | 2, rad: number): Mat3 {
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  if (axisIdx === 0) {
    return [1, 0, 0, 0, c, -s, 0, s, c]
  }
  if (axisIdx === 1) {
    return [c, 0, s, 0, 1, 0, -s, 0, c]
  }
  return [c, -s, 0, s, c, 0, 0, 0, 1]
}

function mat3FrobDistSq(a: Mat3, b: Mat3): number {
  let sum = 0
  for (let i = 0; i < 9; i++) {
    const d = a[i]! - b[i]!
    sum += d * d
  }
  return sum
}

function mat4TransformPoint(m: Mat4, p: Vec3): Vec3 {
  return [
    nz(m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!),
    nz(m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!),
    nz(m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!),
  ]
}

function makeBasis(primary: Vec3, secondaryHint: Vec3): Mat3 {
  const e0 = vNorm(primary, [0, 0, -1])
  const proj = vSub(secondaryHint, vScale(e0, vDot(secondaryHint, e0)))
  const e1 = vLen(proj) > 1e-6 ? vNorm(proj) : anyOrthogonal(e0)
  const e2 = vCross(e0, e1)
  return mat3FromCols(e0, e1, e2)
}

function axisUnitVec(idx: 0 | 1 | 2, sign: 1 | -1): Vec3 {
  if (idx === 0) return [sign, 0, 0]
  if (idx === 1) return [0, sign, 0]
  return [0, 0, sign]
}

// ------------------------------------------------------------------ Gimbal Decomposition

export interface GimbalDof {
  node: ParsedActorNode
  jointMeta: CastJoint
  idx: 0 | 1 | 2
  sign: 1 | -1
  /** Exact normalized Sand3D world-space rotation axis unit vector (supports rotated rigs at any rz). */
  axisVec: Vec3
  /** True when `axisVec` is tilted > 1° away from all cardinal X/Y/Z axes. */
  isArbitraryAxis: boolean
}

function mat3AxisAngle(axis: Vec3, rad: number): Mat3 {
  const len = Math.hypot(axis[0], axis[1], axis[2])
  if (len < 1e-8 || Math.abs(rad) < 1e-10) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  }
  const x = axis[0] / len
  const y = axis[1] / len
  const z = axis[2] / len
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const t = 1 - c
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ]
}

/**
 * Solve an arbitrary-axis gimbal (1..3 DOFs with tilted world axes on rotated rigs)
 * via fast Rodrigues coordinate descent respecting jointMeta.range.
 * Returns joint angles in degrees (signed around each DOF's true `axisVec`).
 */
function solveArbitraryAxisGimbal(
  dofs: GimbalDof[],
  fkDegs: number[],
  primaryRest: Vec3,
  primaryDes: Vec3,
  secondaryRest?: Vec3,
  secondaryDes?: Vec3,
): number[] {
  const n = dofs.length
  const degs = dofs.map((d, i) => {
    const r = d.jointMeta.range
    const v = fkDegs[i] ?? 0
    return r ? clamp(v, r[0], r[1]) : v
  })

  const compose = (angles: number[]): Mat3 => {
    let acc: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]
    for (let i = 0; i < n; i++) {
      acc = mat3Mul(acc, mat3AxisAngle(dofs[i]!.axisVec, angles[i]! * DEG2RAD))
    }
    return acc
  }

  const evalLoss = (angles: number[]): number => {
    const R = compose(angles)
    const pRec = mat3MulVec(R, primaryRest)
    let loss = 1 - vDot(pRec, primaryDes)
    if (secondaryRest && secondaryDes) {
      const sRec = mat3MulVec(R, secondaryRest)
      loss += (1 - vDot(sRec, secondaryDes)) * 0.25
    }
    return loss
  }

  // Coarse-to-fine coordinate search (fast, deterministic, zero gimbal-lock singularities)
  const steps = [30, 12, 4, 1.2, 0.3]
  for (const step of steps) {
    for (let iter = 0; iter < 3; iter++) {
      let improved = false
      for (let i = 0; i < n; i++) {
        const r = dofs[i]!.jointMeta.range
        const lo = r ? r[0] : -180
        const hi = r ? r[1] : 180
        const cur = degs[i]!
        let bestAngle = cur
        let bestLoss = evalLoss(degs)
        for (const delta of [-step, step, -step * 2, step * 2]) {
          const cand = clamp(cur + delta, lo, hi)
          degs[i] = cand
          const l = evalLoss(degs)
          if (l + 1e-9 < bestLoss) {
            bestLoss = l
            bestAngle = cand
            improved = true
          }
        }
        degs[i] = bestAngle
      }
      if (!improved) break
    }
  }
  return degs.map((v) => nz(v))
}

function clampJointDeg(thetaRad: number, dof: GimbalDof): number {
  const rawJointDeg = thetaRad * RAD2DEG * dof.sign
  const r = dof.jointMeta.range
  const clamped = r ? clamp(rawJointDeg, r[0], r[1]) : rawJointDeg
  return nz(clamped * dof.sign)
}

/**
 * Exact Tait-Bryan decomposition R = R_{a0}(t0) * R_{a1}(t1) * R_{a2}(t2) for all
 * 6 distinct-axis permutations (XYZ, XZY, YXZ, YZX, ZXY, ZYX), evaluating both
 * equivalent Euler branches and choosing the one with lowest post-clamp error.
 */
export function decomposeThreeAxisGimbal(
  R: Mat3,
  dofs: [GimbalDof, GimbalDof, GimbalDof],
  fkAxisDegs: [number, number, number],
): [number, number, number] {
  const i = dofs[0].idx
  const j = dofs[1].idx
  const k = dofs[2].idx
  const p = (j - i + 3) % 3 === 1 ? 1 : -1

  const sinB = clamp(p * R[i * 3 + k]!, -1, 1)
  const b1 = Math.asin(sinB)
  const cosB = Math.cos(b1)

  const candidates: Array<[number, number, number]> = []
  if (Math.abs(cosB) > 1e-5) {
    const a1 = Math.atan2(-p * R[j * 3 + k]!, R[k * 3 + k]!)
    const g1 = Math.atan2(-p * R[i * 3 + j]!, R[i * 3 + i]!)
    candidates.push([a1, b1, g1])
    // Second equivalent Euler branch (often avoids joint limit saturation!)
    const b2 = (b1 >= 0 ? Math.PI : -Math.PI) - b1
    candidates.push([wrapRad(a1 + Math.PI), b2, wrapRad(g1 + Math.PI)])
  } else {
    const a0 = Math.atan2(p * R[k * 3 + j]!, R[j * 3 + j]!)
    candidates.push([a0, b1, 0])
  }

  let bestDegs: [number, number, number] = [0, 0, 0]
  let bestScore = Infinity
  for (const cand of candidates) {
    const degs: [number, number, number] = [
      clampJointDeg(cand[0], dofs[0]),
      clampJointDeg(cand[1], dofs[1]),
      clampJointDeg(cand[2], dofs[2]),
    ]
    const rec = mat3Mul(
      mat3Mul(rotAxisMat3(i, degs[0] * DEG2RAD), rotAxisMat3(j, degs[1] * DEG2RAD)),
      rotAxisMat3(k, degs[2] * DEG2RAD),
    )
    const rotErr = mat3FrobDistSq(R, rec)
    const fkDist =
      (Math.abs(degs[0] - fkAxisDegs[0]) +
        Math.abs(degs[1] - fkAxisDegs[1]) +
        Math.abs(degs[2] - fkAxisDegs[2])) *
      1e-5
    const score = rotErr + fkDist
    if (score < bestScore) {
      bestScore = score
      bestDegs = degs
    }
  }
  return bestDegs
}

/**
 * Analytical 2-axis aim solver: find (t0, t1) so R_{a0}(t0) * R_{a1}(t1) * v0 ≈ vDes,
 * selecting between the 2 geometric branches by clamped reconstruction error & secondary hint.
 */
function solveTwoAxisAim(
  v0: Vec3,
  vDes: Vec3,
  dofs: [GimbalDof, GimbalDof],
  fkAxisDegs: [number, number],
  secondary0?: Vec3,
  secondaryDes?: Vec3,
): [number, number] {
  const a0 = dofs[0].idx
  const a1 = dofs[1].idx
  const m1 = ((a1 + 1) % 3) as 0 | 1 | 2
  const n1 = ((a1 + 2) % 3) as 0 | 1 | 2
  const m0 = ((a0 + 1) % 3) as 0 | 1 | 2
  const n0 = ((a0 + 2) % 3) as 0 | 1 | 2

  // (R_{a1}(t1) * v0)[a0] = vDes[a0]
  // Since (a1, m1, n1) is cyclic:
  //   comp m1 = v0[m1]*cos(t1) - v0[n1]*sin(t1)
  //   comp n1 = v0[m1]*sin(t1) + v0[n1]*cos(t1)
  const A = a0 === m1 ? v0[m1] : v0[n1]
  const B = a0 === m1 ? -v0[n1] : v0[m1]
  const C = vDes[a0]
  const R_ab = Math.hypot(A, B)

  const t1Cands: number[] = []
  if (R_ab > 1e-7) {
    const phi = Math.atan2(B, A)
    const cosD = clamp(C / R_ab, -1, 1)
    const delta = Math.acos(cosD)
    t1Cands.push(wrapRad(phi + delta))
    if (delta > 1e-5) t1Cands.push(wrapRad(phi - delta))
  } else {
    t1Cands.push(0)
  }

  let best: [number, number] = [0, 0]
  let bestScore = Infinity
  for (const t1 of t1Cands) {
    const vMid = mat3MulVec(rotAxisMat3(a1, t1), v0)
    const t0 =
      Math.hypot(vMid[m0], vMid[n0]) > 1e-7 && Math.hypot(vDes[m0], vDes[n0]) > 1e-7
        ? wrapRad(Math.atan2(vDes[n0], vDes[m0]) - Math.atan2(vMid[n0], vMid[m0]))
        : 0
    const deg0 = clampJointDeg(t0, dofs[0])
    const deg1 = clampJointDeg(t1, dofs[1])
    const R = mat3Mul(rotAxisMat3(a0, deg0 * DEG2RAD), rotAxisMat3(a1, deg1 * DEG2RAD))
    const vRec = mat3MulVec(R, v0)
    const primErr = 1 - vDot(vRec, vDes)
    let secErr = 0
    if (secondary0 && secondaryDes) {
      const sRec = mat3MulVec(R, secondary0)
      secErr = (1 - vDot(sRec, secondaryDes)) * 0.08
    }
    const fkDist = (Math.abs(deg0 - fkAxisDegs[0]) + Math.abs(deg1 - fkAxisDegs[1])) * 1e-5
    const score = primErr + secErr + fkDist
    if (score < bestScore) {
      bestScore = score
      best = [deg0, deg1]
    }
  }
  return best
}

function solveOneAxisAim(v0: Vec3, vDes: Vec3, dof: GimbalDof): number {
  const a0 = dof.idx
  const m0 = ((a0 + 1) % 3) as 0 | 1 | 2
  const n0 = ((a0 + 2) % 3) as 0 | 1 | 2
  if (Math.hypot(v0[m0], v0[n0]) < 1e-7 || Math.hypot(vDes[m0], vDes[n0]) < 1e-7) {
    return 0
  }
  const t0 = wrapRad(Math.atan2(vDes[n0], vDes[m0]) - Math.atan2(v0[n0], v0[m0]))
  return clampJointDeg(t0, dof)
}

function solveGimbalForRotation(
  R: Mat3,
  dofs: GimbalDof[],
  fkAxisDegs: number[],
  primaryRest: Vec3,
  primaryDes: Vec3,
  secondaryRest?: Vec3,
  secondaryDes?: Vec3,
): number[] {
  if (dofs.length === 0) return []
  // Rotated-rig arbitrary-axis solver (e.g. doll staged at rz=35°/125° with tilted axisVec)
  if (dofs.some((d) => d.isArbitraryAxis)) {
    return solveArbitraryAxisGimbal(dofs, fkAxisDegs, primaryRest, primaryDes, secondaryRest, secondaryDes)
  }
  // Deduplicate distinct axes while preserving top-down nesting order
  if (dofs.length >= 3) {
    const distinct: GimbalDof[] = []
    const seen = new Set<number>()
    for (const d of dofs) {
      if (!seen.has(d.idx)) {
        seen.add(d.idx)
        distinct.push(d)
      }
      if (distinct.length === 3) break
    }
    if (distinct.length === 3) {
      const fk3: [number, number, number] = [
        fkAxisDegs[dofs.indexOf(distinct[0]!)] ?? 0,
        fkAxisDegs[dofs.indexOf(distinct[1]!)] ?? 0,
        fkAxisDegs[dofs.indexOf(distinct[2]!)] ?? 0,
      ]
      const sol3 = decomposeThreeAxisGimbal(R, [distinct[0]!, distinct[1]!, distinct[2]!], fk3)
      return dofs.map((d) => {
        const k = distinct.indexOf(d)
        return k >= 0 ? sol3[k]! : 0
      })
    }
  }
  if (dofs.length >= 2 && dofs[0]!.idx !== dofs[1]!.idx) {
    const sol2 = solveTwoAxisAim(
      primaryRest,
      primaryDes,
      [dofs[0]!, dofs[1]!],
      [fkAxisDegs[0] ?? 0, fkAxisDegs[1] ?? 0],
      secondaryRest,
      secondaryDes,
    )
    return dofs.map((_, i) => (i < 2 ? sol2[i]! : 0))
  }
  const sol1 = solveOneAxisAim(primaryRest, primaryDes, dofs[0]!)
  return dofs.map((_, i) => (i === 0 ? sol1 : 0))
}

// ------------------------------------------------------------------ Arm Chain Discovery

export interface ArmIkChain {
  rootActor: ParsedActorNode
  endNode: ParsedActorNode
  side: 'l' | 'r' | null
  parentOfShoulderPath: string | null
  shoulderDofs: GimbalDof[]
  elbowDof: GimbalDof
  wristDofs: GimbalDof[]
  fingersJoint: { node: ParsedActorNode; jointMeta: CastJoint } | null
  thumbJoint: { node: ParsedActorNode; jointMeta: CastJoint } | null
  /** Rest positions in Sand3D z-up mm. */
  S0: Vec3
  E0: Vec3
  W0: Vec3
  G0: Vec3
  L1: number
  L2: number
  Lh: number
  /** Rest unit upper arm direction (S0 -> E0). */
  u0Hat: Vec3
  /** Rest unit forearm direction (E0 -> W0). */
  f0Hat: Vec3
  /** Rest unit hand offset vector (G0 - W0). */
  h0Vec: Vec3
  /** Rest unit hand long axis. */
  h0Hat: Vec3
  /** Rest unit palm normal (points out of palm, into grasped partner hand/surface). */
  n0Hat: Vec3
  /** Dominant anatomical elbow bend axis & sign (+1 or -1 relative to elbowDof axis). */
  elbowBendAxis0: Vec3
  elbowBendSign: 1 | -1
  restElbowBendRad: number
  /** Default anatomical elbow pole direction in rest frame (backward + slight outward). */
  defaultPole0: Vec3
}

const SHOULDER_RE = /(?:^|[_/-])(sh|shoulder)(?:$|[_/-]|[lr0-9])/i
const ELBOW_RE = /(?:^|[_/-])(elb|elbow)(?:$|[_/-]|[lr0-9])/i
const WRIST_RE = /(?:^|[_/-])(wri|wrist)(?:$|[_/-]|[lr0-9])/i
const GRIP_RE = /(?:^|[_/-])grip(?:$|[_/-]|[lr0-9])/i

function inferSideFromText(text: string): 'l' | 'r' | null {
  if (/(?:^|[_/-])(left|l)(?:$|[_/-]|\.)/i.test(text) || /_l_/i.test(text) || /_l$/i.test(text)) return 'l'
  if (/(?:^|[_/-])(right|r)(?:$|[_/-]|\.)/i.test(text) || /_r_/i.test(text) || /_r$/i.test(text)) return 'r'
  return null
}

function resolveAxisFromMeta(jointMeta: CastJoint): {
  idx: 0 | 1 | 2
  sign: 1 | -1
  axisVec: Vec3
  isArbitraryAxis: boolean
} {
  if (Array.isArray(jointMeta.axisVec) && jointMeta.axisVec.length === 3) {
    const len = Math.hypot(jointMeta.axisVec[0], jointMeta.axisVec[1], jointMeta.axisVec[2])
    if (len > 1e-6) {
      const av: Vec3 = [jointMeta.axisVec[0] / len, jointMeta.axisVec[1] / len, jointMeta.axisVec[2] / len]
      const abs = [Math.abs(av[0]), Math.abs(av[1]), Math.abs(av[2])]
      let best: 0 | 1 | 2 = 2
      if (abs[0]! >= abs[1]! && abs[0]! >= abs[2]!) best = 0
      else if (abs[1]! >= abs[0]! && abs[1]! >= abs[2]!) best = 1
      else best = 2
      // Tilted > ~1° from cardinal axis -> use Rodrigues arbitrary-axis solver!
      const isArbitraryAxis = abs[best]! < 0.9998
      return { idx: best, sign: av[best]! < 0 ? -1 : 1, axisVec: av, isArbitraryAxis }
    }
  }
  const ax = jointMeta.axis
  if (typeof ax === 'string') {
    const clean = ax.trim().toUpperCase()
    const sign: 1 | -1 = clean.startsWith('-') ? -1 : 1
    const ch = clean.replace(/^[+-]/, '')
    if (ch === 'X') return { idx: 0, sign, axisVec: [sign, 0, 0], isArbitraryAxis: false }
    if (ch === 'Y') return { idx: 1, sign, axisVec: [0, sign, 0], isArbitraryAxis: false }
    if (ch === 'Z') return { idx: 2, sign, axisVec: [0, 0, sign], isArbitraryAxis: false }
  } else if (Array.isArray(ax) && ax.length >= 3) {
    const len = Math.hypot(ax[0]!, ax[1]!, ax[2]!)
    const av: Vec3 = len > 1e-6 ? [ax[0]! / len, ax[1]! / len, ax[2]! / len] : [1, 0, 0]
    const abs = [Math.abs(av[0]), Math.abs(av[1]), Math.abs(av[2])]
    let best: 0 | 1 | 2 = 2
    if (abs[0]! >= abs[1]! && abs[0]! >= abs[2]!) best = 0
    else if (abs[1]! >= abs[0]! && abs[1]! >= abs[2]!) best = 1
    else best = 2
    const isArbitraryAxis = abs[best]! < 0.9998
    return { idx: best, sign: av[best]! < 0 ? -1 : 1, axisVec: av, isArbitraryAxis }
  }
  return { idx: 0, sign: 1, axisVec: [1, 0, 0], isArbitraryAxis: false }
}

function findDescendantGrip(node: ParsedActorNode): ParsedActorNode | null {
  if (node.isAnchor && (node.role?.endsWith('.grip') || GRIP_RE.test(node.nodeName))) {
    return node
  }
  for (const c of node.children) {
    const hit = findDescendantGrip(c)
    if (hit) return hit
  }
  return null
}

/**
 * Discover a character's 2-bone Arm-IK chain (`shoulder -> elbow -> wrist -> grip`)
 * by walking up from an end-effector node (`kai_grip_l`, `man_hand_l`, etc.).
 * Role tags (`arm_l.shoulder`, `arm_l.elbow`, `arm_l.wrist`, `hand_l.grip`) take
 * precedence, with automatic canonical-name fallback for doll_v0/doll_v1_2 rigs.
 */
export function discoverArmChain(
  hierarchy: ParsedGlbHierarchy,
  endName: string,
): ArmIkChain | null {
  const rawNode = hierarchy.byName.get(endName) ?? hierarchy.nodeByJointName.get(endName)
  if (!rawNode) return null

  // If the user passed a hand/wrist node that contains an explicit grip anchor child, snap to the grip anchor!
  const endNode = rawNode.isAnchor ? rawNode : (findDescendantGrip(rawNode) ?? rawNode)
  const rootActor = hierarchy.byName.get(endNode.rootPath)
  if (!rootActor) return null

  // Build ancestor path from rootActor down to endNode
  const ancestors: ParsedActorNode[] = []
  let cur: ParsedActorNode | undefined = endNode
  while (cur) {
    ancestors.push(cur)
    cur = cur.parentPath ? hierarchy.byName.get(cur.parentPath) : undefined
  }
  ancestors.reverse()

  const shoulderDofs: GimbalDof[] = []
  const elbowDofs: GimbalDof[] = []
  const wristDofs: GimbalDof[] = []

  const classifyJoint = (j: CastJoint, node: ParsedActorNode): 'shoulder' | 'elbow' | 'wrist' | null => {
    const role = j.role?.toLowerCase() ?? ''
    if (role.includes('.shoulder')) return 'shoulder'
    if (role.includes('.elbow')) return 'elbow'
    if (role.includes('.wrist')) return 'wrist'
    if (SHOULDER_RE.test(j.name) || SHOULDER_RE.test(node.nodeName)) return 'shoulder'
    if (ELBOW_RE.test(j.name) || ELBOW_RE.test(node.nodeName)) return 'elbow'
    if (WRIST_RE.test(j.name) || WRIST_RE.test(node.nodeName)) return 'wrist'
    return null
  }

  for (const anc of ancestors) {
    const nodeJoints = hierarchy.joints.filter((j) => j.nodePath === anc.path)
    // On a single node with multiple joints, matRotateEulerDeg applies Rz * Ry * Rx (Z outermost -> X innermost).
    const sorted = nodeJoints
      .map((j) => {
        const ax = resolveAxisFromMeta(j)
        return {
          node: anc,
          jointMeta: j,
          idx: ax.idx,
          sign: ax.sign,
          axisVec: ax.axisVec,
          isArbitraryAxis: ax.isArbitraryAxis,
        }
      })
      .sort((a, b) => b.idx - a.idx)

    for (const dof of sorted) {
      const cls = classifyJoint(dof.jointMeta, anc)
      if (cls === 'shoulder') shoulderDofs.push(dof)
      else if (cls === 'elbow') elbowDofs.push(dof)
      else if (cls === 'wrist') wristDofs.push(dof)
    }
  }

  if (shoulderDofs.length === 0 || elbowDofs.length === 0) return null

  const elbowDof = elbowDofs[0]!
  const outermostShoulder = shoulderDofs[0]!
  const parentOfShoulderPath = outermostShoulder.node.parentPath

  const side =
    inferSideFromText(endNode.role ?? '') ??
    inferSideFromText(endNode.nodeName) ??
    inferSideFromText(outermostShoulder.jointMeta.role ?? '') ??
    inferSideFromText(outermostShoulder.jointMeta.name)

  const S0: Vec3 = [...outermostShoulder.jointMeta.positionMm]
  const E0: Vec3 = [...elbowDof.jointMeta.positionMm]
  const G0: Vec3 = endNode.isAnchor ? [...endNode.originMm] : [...endNode.centerMm]
  const W0: Vec3 = wristDofs.length > 0 ? [...wristDofs[0]!.jointMeta.positionMm] : [...G0]

  const u0 = vSub(E0, S0)
  const f0 = vSub(W0, E0)
  const L1 = vLen(u0)
  const L2 = vLen(f0)
  if (L1 < 5 || L2 < 5) return null

  const u0Hat = vNorm(u0, [0, 0, -1])
  const f0Hat = vNorm(f0, u0Hat)
  const h0Vec = vSub(G0, W0)
  const Lh = vLen(h0Vec)
  const h0Hat: Vec3 = Lh > 2 ? vNorm(h0Vec, f0Hat) : [f0Hat[0], f0Hat[1], f0Hat[2]]

  const handJoints = side ? resolveHandFingerJoints(hierarchy, rootActor, side) : { fingers: null, thumb: null }

  // Compute rest palm normal (points out of palm toward grasped partner hand / surface)
  let n0Hat: Vec3
  if (endNode.anchorNormal) {
    n0Hat = vNorm(endNode.anchorNormal, [0, 1, 0])
  } else if (handJoints.fingers) {
    const fAx = resolveAxisFromMeta(handJoints.fingers.jointMeta)
    const fAxisVec = axisUnitVec(fAx.idx, fAx.sign)
    const curlDir = vCross(fAxisVec, h0Hat)
    n0Hat = vLen(curlDir) > 1e-4 ? vNorm(curlDir) : [0, 1, 0]
  } else {
    // Check component of (G0 - W0) perpendicular to forearm
    const perpH = vSub(h0Vec, vScale(f0Hat, vDot(h0Vec, f0Hat)))
    n0Hat = vLen(perpH) > 2 ? vNorm(perpH) : [0, 1, 0]
  }

  // Elbow bend axis & dominant sign from joint range
  const eRawAxis = axisUnitVec(elbowDof.idx, elbowDof.sign)
  const eRange = elbowDof.jointMeta.range
  const elbowBendSign: 1 | -1 = eRange && Math.abs(eRange[0]) > Math.abs(eRange[1]) ? -1 : 1
  const elbowBendAxis0 = vNorm(vScale(eRawAxis, elbowBendSign), [1, 0, 0])
  const restElbowBendRad = Math.atan2(vDot(vCross(u0Hat, f0Hat), elbowBendAxis0), vDot(u0Hat, f0Hat))

  // Natural anatomical backward + outward elbow pole in rest pose
  const backDir = vNorm(vScale(vCross(elbowBendAxis0, u0Hat), -1), [0, -1, 0])
  const outXY: Vec3 = [S0[0] - rootActor.centerMm[0], S0[1] - rootActor.centerMm[1], 0]
  const outDir: Vec3 = vLen(outXY) > 10 ? vNorm(outXY) : [0, 0, 0]
  // Natural anatomical elbow-out abduction pole: outward + slight downward + backward
  const downDir: Vec3 = [0, 0, -1]
  const defaultPole0 = vNorm(
    vAdd(vAdd(vScale(backDir, 0.72), vScale(outDir, 0.52)), vScale(downDir, 0.28)),
    backDir,
  )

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
    defaultPole0,
  }
}

// ------------------------------------------------------------------ 2-Bone Arm-IK + Wrist Orientation Solver

export interface ArmIkPoseAccess {
  getWorldMatrix(nodePath: string | null): Mat4
  getAxisRotDeg(nodePath: string, idx: 0 | 1 | 2): number
  setAxisRotDeg(nodePath: string, pivotMm: Vec3, idx: 0 | 1 | 2, deg: number): void
  /** Optional rotated-rig arbitrary-axis getter/setter (writes axisRotations for tilted joints). */
  getJointAngleDeg?(dof: GimbalDof): number
  setJointAngleDeg?(dof: GimbalDof, deg: number): void
  propagateActor(rootActor: ParsedActorNode): void
}

export interface SolveSingleArmInput {
  chain: ArmIkChain
  targetGripMm: Vec3
  /** Optional desired world palm normal (for palm_to_palm / palm_to_target). */
  desiredPalmNormalWorld?: Vec3 | null
  /** Optional world-space elbow pole override. */
  poleOverrideWorld?: Vec3 | null
  /** Optional tabletop/surface clearance Z plane (mm): keeps wrist & elbow above this height. */
  clearancePlaneZ?: number | null
  /** Smooth blend weight in [0, 1] from FK pose toward IK pose. */
  weight: number
  /** Optional hand curl preset blended by `weight`. */
  handPose?: HandPresetName
}

export interface SolveSingleArmResult {
  clamped: boolean
  targetReachMm: number
  maxReachMm: number
  elbowWorld: Vec3
}

function solveArmGeometryPass(
  chain: ArmIkChain,
  parentMat: Mat4,
  targetWristMm: Vec3,
  poleWorld: Vec3,
  fkShoulderDegs: number[],
): {
  shoulderAxisDegs: number[]
  elbowAxisDeg: number
  forearmDirWorld: Vec3
  elbowWorld: Vec3
} {
  const R_parent = mat4ToMat3(parentMat)
  const R_parentT = mat3Transpose(R_parent)
  const S = mat4TransformPoint(parentMat, chain.S0)

  const D = vSub(targetWristMm, S)
  const rawDist = vLen(D)
  const minDist = Math.abs(chain.L1 - chain.L2) + 1e-2
  const maxDist = (chain.L1 + chain.L2) * 0.9995
  const d = clamp(rawDist, minDist, maxDist)
  const dir = rawDist > 1e-5 ? vScale(D, 1 / rawDist) : mat3MulVec(R_parent, chain.u0Hat)

  // Project pole perpendicular to dir
  const poleProj = vSub(poleWorld, vScale(dir, vDot(poleWorld, dir)))
  const bendPerp = vLen(poleProj) > 1e-5 ? vNorm(poleProj) : anyOrthogonal(dir)

  // Law of cosines for exact elbow world position
  const cosAlpha = clamp((chain.L1 * chain.L1 + d * d - chain.L2 * chain.L2) / (2 * chain.L1 * d), -1, 1)
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha))
  const cosBeta = clamp((chain.L1 * chain.L1 + chain.L2 * chain.L2 - d * d) / (2 * chain.L1 * chain.L2), -1, 1)
  const elbowFlexRad = Math.PI - Math.acos(cosBeta)

  const clampedTargetWrist = vAdd(S, vScale(dir, d))
  const elbowWorld = vAdd(
    S,
    vAdd(vScale(dir, chain.L1 * cosAlpha), vScale(bendPerp, chain.L1 * sinAlpha)),
  )
  const uDes = vNorm(vSub(elbowWorld, S), dir)
  const fDes = vNorm(vSub(clampedTargetWrist, elbowWorld), dir)

  // Exact world elbow hinge axis (bendPerp x dir stays well-defined even at full extension)
  const eDes =
    sinAlpha > 1e-4 ? vNorm(vCross(uDes, fDes), vCross(bendPerp, dir)) : vNorm(vCross(bendPerp, dir))

  // Compute exact 3x3 shoulder rotation in parent space
  const uLoc = mat3MulVec(R_parentT, uDes)
  const eLoc = mat3MulVec(R_parentT, eDes)
  const B0 = makeBasis(chain.u0Hat, chain.elbowBendAxis0)
  const Bdes = makeBasis(uLoc, eLoc)
  const R_sh_local = mat3Mul(Bdes, mat3Transpose(B0))

  const shoulderAxisDegs = solveGimbalForRotation(
    R_sh_local,
    chain.shoulderDofs,
    fkShoulderDegs,
    chain.u0Hat,
    uLoc,
    chain.elbowBendAxis0,
    eLoc,
  )

  const deltaElbowRad = elbowFlexRad - chain.restElbowBendRad
  const rawElbowJointDeg = deltaElbowRad * RAD2DEG * chain.elbowBendSign
  const eRange = chain.elbowDof.jointMeta.range
  const clampedJointDeg = eRange ? clamp(rawElbowJointDeg, eRange[0], eRange[1]) : rawElbowJointDeg
  const elbowAxisDeg = nz(clampedJointDeg * chain.elbowDof.sign)

  return { shoulderAxisDegs, elbowAxisDeg, forearmDirWorld: fDes, elbowWorld }
}

function buildDesiredHandWorldRot(
  chain: ArmIkChain,
  desiredPalmNormalWorld: Vec3,
  forearmDirWorld: Vec3,
): Mat3 {
  const nDes = vNorm(desiredPalmNormalWorld, [0, 1, 0])
  const hProj = vSub(forearmDirWorld, vScale(nDes, vDot(forearmDirWorld, nDes)))
  const hDes = vLen(hProj) > 1e-4 ? vNorm(hProj) : anyOrthogonal(nDes)
  const B0 = makeBasis(chain.n0Hat, chain.h0Hat)
  const Bdes = makeBasis(nDes, hDes)
  return mat3Mul(Bdes, mat3Transpose(B0))
}

/**
 * Solve 2-bone Arm-IK + optional 3-DOF wrist gimbal orientation lock + handPose curl
 * for one arm, smoothly blended by `weight` in [0, 1].
 */
export function solveSingleArmIK(access: ArmIkPoseAccess, input: SolveSingleArmInput): SolveSingleArmResult | null {
  const { chain, targetGripMm, desiredPalmNormalWorld, poleOverrideWorld, clearancePlaneZ, weight, handPose } = input
  const w = clamp(weight, 0, 1)
  if (w <= 1e-5) return null

  const getDofDeg = (dof: GimbalDof): number =>
    access.getJointAngleDeg ? access.getJointAngleDeg(dof) : access.getAxisRotDeg(dof.node.path, dof.idx)
  const setDofDeg = (dof: GimbalDof, deg: number): void => {
    if (access.setJointAngleDeg) {
      access.setJointAngleDeg(dof, deg)
    } else {
      access.setAxisRotDeg(dof.node.path, dof.jointMeta.positionMm, dof.idx, deg)
    }
  }

  // Snapshot FK base angles for blending & branch tie-breaking
  const fkShoulderDegs = chain.shoulderDofs.map(getDofDeg)
  const fkElbowDeg = getDofDeg(chain.elbowDof)
  const fkWristDegs = chain.wristDofs.map(getDofDeg)

  const parentMat = access.getWorldMatrix(chain.parentOfShoulderPath)
  const R_parent = mat4ToMat3(parentMat)
  const S = mat4TransformPoint(parentMat, chain.S0)
  let poleWorld = poleOverrideWorld
    ? vNorm(poleOverrideWorld)
    : vNorm(mat3MulVec(R_parent, chain.defaultPole0))

  // Compute exact wrist pivot target from desired grip point + wrist orientation
  let targetWristMm: Vec3 = [...targetGripMm]
  let desiredHandWorldRot: Mat3 | null = null

  if (chain.Lh > 1e-3) {
    if (desiredPalmNormalWorld) {
      const fInit = vNorm(vSub(targetGripMm, S), mat3MulVec(R_parent, chain.f0Hat))
      desiredHandWorldRot = buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, fInit)
      targetWristMm = vSub(targetGripMm, mat3MulVec(desiredHandWorldRot, chain.h0Vec))
      // Refine once with actual solved forearm direction for exact wrist-to-grip offset
      const pass1 = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs)
      desiredHandWorldRot = buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, pass1.forearmDirWorld)
      targetWristMm = vSub(targetGripMm, mat3MulVec(desiredHandWorldRot, chain.h0Vec))
    } else {
      // Position-only mode: offset grip back along solved forearm direction
      const fInit = vNorm(vSub(targetGripMm, S), mat3MulVec(R_parent, chain.f0Hat))
      targetWristMm = vSub(targetGripMm, vScale(fInit, chain.Lh))
      const pass1 = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs)
      targetWristMm = vSub(targetGripMm, vScale(pass1.forearmDirWorld, chain.Lh))
    }
  } else if (desiredPalmNormalWorld) {
    const fInit = vNorm(vSub(targetGripMm, S), mat3MulVec(R_parent, chain.f0Hat))
    desiredHandWorldRot = buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, fInit)
  }

  // Tabletop / surface clearance: keep wrist & elbow above `clearancePlaneZ`
  const hasClearance = typeof clearancePlaneZ === 'number' && Number.isFinite(clearancePlaneZ)
  if (hasClearance && targetWristMm[2] < clearancePlaneZ!) {
    targetWristMm = [targetWristMm[0], targetWristMm[1], nz(clearancePlaneZ!)]
  }

  let solved = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs)
  if (hasClearance && solved.elbowWorld[2] < clearancePlaneZ!) {
    for (let step = 1; step <= 3 && solved.elbowWorld[2] < clearancePlaneZ!; step++) {
      poleWorld = vNorm([poleWorld[0], poleWorld[1], poleWorld[2] + 0.75 * step], [0, 0, 1])
      solved = solveArmGeometryPass(chain, parentMat, targetWristMm, poleWorld, fkShoulderDegs)
    }
  }

  const maxReachMm = nz(chain.L1 + chain.L2)
  const targetReachMm = nz(vLen(vSub(targetWristMm, S)))
  const clamped = targetReachMm > maxReachMm * 0.9995

  // Write blended shoulder & elbow angles
  for (let i = 0; i < chain.shoulderDofs.length; i++) {
    const dof = chain.shoulderDofs[i]!
    const fk = fkShoulderDegs[i]!
    const ik = solved.shoulderAxisDegs[i]!
    setDofDeg(dof, nz(fk + (ik - fk) * w))
  }
  const elbowTargetDeg = chain.elbowDof.isArbitraryAxis
    ? nz(solved.elbowAxisDeg * chain.elbowDof.sign)
    : solved.elbowAxisDeg
  setDofDeg(chain.elbowDof, nz(fkElbowDeg + (elbowTargetDeg - fkElbowDeg) * w))

  // Re-propagate FK so we have the exact post-IK forearm world rotation for the 3-DOF wrist gimbal
  access.propagateActor(chain.rootActor)

  // Solve 3-DOF wrist orientation lock (wri_yaw / wri / wri_roll)
  if (chain.wristDofs.length > 0 && desiredPalmNormalWorld) {
    const forearmNodePath = chain.wristDofs[0]!.node.parentPath
    const R_forearm = mat4ToMat3(access.getWorldMatrix(forearmNodePath))
    const R_handDes =
      desiredHandWorldRot ?? buildDesiredHandWorldRot(chain, desiredPalmNormalWorld, solved.forearmDirWorld)
    const R_wri_local = mat3Mul(mat3Transpose(R_forearm), R_handDes)

    const nLoc = mat3MulVec(mat3Transpose(R_forearm), vNorm(desiredPalmNormalWorld))
    const hLoc = mat3MulVec(R_wri_local, chain.h0Hat)
    const ikWristDegs = solveGimbalForRotation(
      R_wri_local,
      chain.wristDofs,
      fkWristDegs,
      chain.n0Hat,
      nLoc,
      chain.h0Hat,
      hLoc,
    )
    for (let i = 0; i < chain.wristDofs.length; i++) {
      const dof = chain.wristDofs[i]!
      const fk = fkWristDegs[i]!
      const ik = ikWristDegs[i]!
      setDofDeg(dof, nz(fk + (ik - fk) * w))
    }

    // If wrist limits clamped the hand orientation away from R_handDes, compensate
    // shoulder+elbow once using the actual post-clamp hand offset so the grip still hits targetGripMm!
    if (chain.Lh > 1e-3 && w > 0.5) {
      access.propagateActor(chain.rootActor)
      const R_handActual = mat4ToMat3(access.getWorldMatrix(chain.endNode.path))
      const actualOff = mat3MulVec(R_handActual, chain.h0Vec)
      const desOff = mat3MulVec(R_handDes, chain.h0Vec)
      if (vLen(vSub(actualOff, desOff)) > 1.0) {
        const compWristTarget = vSub(targetGripMm, actualOff)
        const compSolved = solveArmGeometryPass(chain, parentMat, compWristTarget, poleWorld, fkShoulderDegs)
        for (let i = 0; i < chain.shoulderDofs.length; i++) {
          const dof = chain.shoulderDofs[i]!
          const fk = fkShoulderDegs[i]!
          const ik = compSolved.shoulderAxisDegs[i]!
          setDofDeg(dof, nz(fk + (ik - fk) * w))
        }
        const compElbowDeg = chain.elbowDof.isArbitraryAxis
          ? nz(compSolved.elbowAxisDeg * chain.elbowDof.sign)
          : compSolved.elbowAxisDeg
        setDofDeg(chain.elbowDof, nz(fkElbowDeg + (compElbowDeg - fkElbowDeg) * w))
      }
    }
  }

  // Smoothly blend semantic handPose curl onto fingers & thumb joints
  if (handPose && isHandPresetName(handPose)) {
    const preset = HAND_PRESETS[handPose]
    const blendFinger = (
      entry: { node: ParsedActorNode; jointMeta: CastJoint } | null,
      targetJointDeg: number,
    ) => {
      if (!entry) return
      const ax = resolveAxisFromMeta(entry.jointMeta)
      const dof: GimbalDof = {
        node: entry.node,
        jointMeta: entry.jointMeta,
        idx: ax.idx,
        sign: ax.sign,
        axisVec: ax.axisVec,
        isArbitraryAxis: ax.isArbitraryAxis,
      }
      const range = entry.jointMeta.range
      const clampedJoint = range ? clamp(targetJointDeg, range[0], range[1]) : targetJointDeg
      const targetDeg = dof.isArbitraryAxis ? clampedJoint : clampedJoint * ax.sign
      const fkDeg = getDofDeg(dof)
      setDofDeg(dof, nz(fkDeg + (targetDeg - fkDeg) * w))
    }
    blendFinger(chain.fingersJoint, preset.fingersCurlDeg)
    blendFinger(chain.thumbJoint, preset.thumbCurlDeg)
  }

  access.propagateActor(chain.rootActor)
  return {
    clamped,
    targetReachMm,
    maxReachMm,
    elbowWorld: solved.elbowWorld,
  }
}

/**
 * Project a candidate shared target `T` into the intersection of two reach spheres
 * `(S_A, maxR_A)` and `(S_B, maxR_B)` using alternating convex projections so partner
 * hands meet cleanly whenever shoulders are within combined arm span.
 */
function projectMutuallyReachable(
  T: Vec3,
  S_A: Vec3,
  maxR_A: number,
  S_B: Vec3,
  maxR_B: number,
): Vec3 {
  let p: Vec3 = [...T]
  const clampToBall = (pt: Vec3, center: Vec3, r: number): Vec3 => {
    const d = vSub(pt, center)
    const dist = vLen(d)
    if (dist <= r || dist < 1e-6) return pt
    return vAdd(center, vScale(d, r / dist))
  }
  for (let iter = 0; iter < 8; iter++) {
    p = clampToBall(p, S_A, maxR_A)
    p = clampToBall(p, S_B, maxR_B)
  }
  return p
}

export interface SolveHandLockInput {
  fromChain: ArmIkChain
  /** Non-null when `to` resolves to a second character's arm/grip chain. */
  toChain: ArmIkChain | null
  /** Target world grip point (when `to` is a non-arm node/prop/world Vec3). */
  toWorldPointMm: Vec3
  /** Target surface center (used to compute inward palm normal for palm_to_target). */
  toCenterMm: Vec3
  /** Optional world/midpoint offset in mm. */
  midpointOffsetMm?: Vec3
  mode: HandLockMode
  weight: number
  handPose?: HandPresetName
  partnerHandPose?: HandPresetName
  pole?: Vec3
  clearancePlaneZ?: number | null
}

/**
 * Execute one `hand_lock` (or active `handLink`) constraint:
 * - Partner-to-partner (`palm_to_palm` / `midpoint`): moves both grips to their
 *   mutually reachable midpoint and aligns both palm normals opposite each other.
 * - `follow` / hand-to-body / hand-to-prop (`palm_to_target` / `position`): moves
 *   `from`'s grip onto `to` (with optional offset) and aligns palm flat against `to`.
 */
export function solveHandLock(access: ArmIkPoseAccess, input: SolveHandLockInput): SolveSingleArmResult | null {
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
    clearancePlaneZ,
  } = input
  const w = clamp(weight, 0, 1)
  if (w <= 1e-5) return null

  const isDualPartner =
    toChain !== null &&
    (mode === 'palm_to_palm' || mode === 'midpoint') &&
    toChain.rootActor.path !== fromChain.rootActor.path

  if (isDualPartner && toChain) {
    const matA = access.getWorldMatrix(fromChain.endNode.path)
    const matB = access.getWorldMatrix(toChain.endNode.path)
    const G_fk_A = mat4TransformPoint(matA, fromChain.G0)
    const G_fk_B = mat4TransformPoint(matB, toChain.G0)

    const S_A = mat4TransformPoint(access.getWorldMatrix(fromChain.parentOfShoulderPath), fromChain.S0)
    const S_B = mat4TransformPoint(access.getWorldMatrix(toChain.parentOfShoulderPath), toChain.S0)
    const maxR_A = (fromChain.L1 + fromChain.L2) * 0.985 + fromChain.Lh * 0.85
    const maxR_B = (toChain.L1 + toChain.L2) * 0.985 + toChain.Lh * 0.85

    const off = midpointOffsetMm ?? [0, 0, 0]
    const rawMid: Vec3 = [
      nz((G_fk_A[0] + G_fk_B[0]) * 0.5 + off[0]),
      nz((G_fk_A[1] + G_fk_B[1]) * 0.5 + off[1]),
      nz((G_fk_A[2] + G_fk_B[2]) * 0.5 + off[2]),
    ]
    const targetMid = projectMutuallyReachable(rawMid, S_A, maxR_A, S_B, maxR_B)

    let nDesA: Vec3 | null = null
    let nDesB: Vec3 | null = null
    if (mode === 'palm_to_palm') {
      const nFkA = mat3MulVec(mat4ToMat3(matA), fromChain.n0Hat)
      const nFkB = mat3MulVec(mat4ToMat3(matB), toChain.n0Hat)
      const shoulderDir = vSub(S_B, S_A)
      const naturalAxis = vAdd(vSub(nFkA, nFkB), vScale(vNorm(shoulderDir, [0, 1, 0]), 0.5))
      nDesA = vLen(naturalAxis) > 1e-4 ? vNorm(naturalAxis) : vNorm(shoulderDir, [0, 1, 0])
      nDesB = vScale(nDesA, -1)
    }

    const resA = solveSingleArmIK(access, {
      chain: fromChain,
      targetGripMm: targetMid,
      desiredPalmNormalWorld: nDesA,
      poleOverrideWorld: pole ?? null,
      clearancePlaneZ,
      weight: w,
      handPose,
    })
    solveSingleArmIK(access, {
      chain: toChain,
      targetGripMm: targetMid,
      desiredPalmNormalWorld: nDesB,
      poleOverrideWorld: null,
      clearancePlaneZ,
      weight: w,
      handPose: partnerHandPose ?? handPose,
    })
    return resA
  }

  // Single-arm lock: `follow`, `palm_to_target`, `position`, or `palm_to_palm` targeting a non-arm node
  let desiredPalmNormal: Vec3 | null = null
  if (mode === 'palm_to_target') {
    const towardCenter = vSub(toCenterMm, toWorldPointMm)
    if (vLen(towardCenter) > 3) {
      desiredPalmNormal = vNorm(towardCenter)
    } else {
      // No surface offset: keep palm perpendicular to reach vector (natural prop/handle grasp)
      const parentMat = access.getWorldMatrix(fromChain.parentOfShoulderPath)
      const S_A = mat4TransformPoint(parentMat, fromChain.S0)
      const reachDir = vNorm(vSub(toWorldPointMm, S_A), [0, 1, 0])
      const naturalPalm = mat3MulVec(mat4ToMat3(parentMat), fromChain.n0Hat)
      const perp = vSub(naturalPalm, vScale(reachDir, vDot(naturalPalm, reachDir)))
      desiredPalmNormal = vLen(perp) > 1e-3 ? vNorm(perp) : anyOrthogonal(reachDir)
    }
  } else if (mode === 'palm_to_palm' && toChain) {
    // Follower's palm matches opposite of leader's current palm normal
    const matB = access.getWorldMatrix(toChain.endNode.path)
    const nB = mat3MulVec(mat4ToMat3(matB), toChain.n0Hat)
    desiredPalmNormal = vScale(vNorm(nB, [0, -1, 0]), -1)
  }

  return solveSingleArmIK(access, {
    chain: fromChain,
    targetGripMm: toWorldPointMm,
    desiredPalmNormalWorld: desiredPalmNormal,
    poleOverrideWorld: pole ?? null,
    clearancePlaneZ,
    weight: w,
    handPose,
  })
}

// ------------------------------------------------------------------ 2-Bone Analytical Leg-IK (`foot_lock`)

function classifyLegJoint(j: CastJoint, node: ParsedActorNode): 'hip' | 'knee' | 'ankle' | null {
  const r = j.role?.toLowerCase() ?? ''
  if (r.includes('.hip') || r.endsWith('_hip')) return 'hip'
  if (r.includes('.knee') || r.endsWith('_knee')) return 'knee'
  if (r.includes('.ankle') || r.endsWith('_ankle')) return 'ankle'
  const txt = `${j.name} ${node.nodeName}`.toLowerCase()
  if (/(?:^|[_/-])(hip|thigh)(?:$|[_/-])/.test(txt)) return 'hip'
  if (/(?:^|[_/-])(knee|shin|calf)(?:$|[_/-])/.test(txt)) return 'knee'
  if (/(?:^|[_/-])(ank|ankle|foot)(?:$|[_/-])/.test(txt)) return 'ankle'
  return null
}

/**
 * Discover a character's left or right 2-bone leg chain (`hip -> knee -> ankle -> sole`)
 * using `role` metadata first, falling back to canonical naming (`hip_l`, `knee_l`, `ank_l`, `sole_l`).
 * Reuses the exact `ArmChain` data structure so our proven analytical 2-bone solver drives legs 1:1.
 */
export function discoverLegChain(
  hierarchy: ParsedGlbHierarchy,
  actorNode: ParsedActorNode,
  side: 'l' | 'r',
): ArmIkChain | null {
  const rootActor = hierarchy.byName.get(actorNode.rootPath) ?? actorNode
  const prefix = `${rootActor.path}/`
  const sideRe = side === 'l' ? /(?:^|[_/-])(l|left)(?:$|[_/-])/i : /(?:^|[_/-])(r|right)(?:$|[_/-])/i
  const uniqueNodes = [...new Map([...hierarchy.byName.values()].map((n) => [n.path, n])).values()]

  // 1. Locate end effector: prefer role `foot_{l,r}.sole` or `sole_{l,r}` anchor, else foot/ankle leaf node
  let endNode: ParsedActorNode | null = null
  for (const n of uniqueNodes) {
    if (n.path !== rootActor.path && !n.path.startsWith(prefix)) continue
    const r = n.role?.toLowerCase() ?? ''
    if (r === `foot_${side}.sole` || r === `sole_${side}`) {
      endNode = n
      break
    }
  }
  if (!endNode) {
    for (const n of uniqueNodes) {
      if (n.path !== rootActor.path && !n.path.startsWith(prefix)) continue
      if (/(?:^|[_/-])sole(?:$|[_/-])/i.test(n.nodeName) && sideRe.test(n.nodeName)) {
        endNode = n
        break
      }
    }
  }
  if (!endNode) {
    for (const n of uniqueNodes) {
      if (n.path !== rootActor.path && !n.path.startsWith(prefix)) continue
      if (/(?:^|[_/-])(foot|boot|shoe|toe|ank|ankle)(?:$|[_/-])/i.test(n.nodeName) && sideRe.test(n.nodeName)) {
        endNode = n
        break
      }
    }
  }
  if (!endNode) return null

  const ancestors: ParsedActorNode[] = []
  let cur: ParsedActorNode | null = endNode
  while (cur) {
    ancestors.push(cur)
    if (cur.path === rootActor.path) break
    cur = cur.parentPath ? (hierarchy.byName.get(cur.parentPath) ?? null) : null
  }
  ancestors.reverse()

  const hipDofs: GimbalDof[] = []
  const kneeDofs: GimbalDof[] = []
  const ankleDofs: GimbalDof[] = []

  for (const anc of ancestors) {
    const jlist = hierarchy.joints.filter((j) => (j.nodePath ? j.nodePath === anc.path : j.node === anc.nodeName))
    const sorted = jlist
      .map((j) => {
        const ax = resolveAxisFromMeta(j)
        return {
          node: anc,
          jointMeta: j,
          idx: ax.idx,
          sign: ax.sign,
          axisVec: ax.axisVec,
          isArbitraryAxis: ax.isArbitraryAxis,
        }
      })
      .sort((a, b) => b.idx - a.idx)

    for (const dof of sorted) {
      const cls = classifyLegJoint(dof.jointMeta, anc)
      if (cls === 'hip') hipDofs.push(dof)
      else if (cls === 'knee') kneeDofs.push(dof)
      else if (cls === 'ankle') ankleDofs.push(dof)
    }
  }

  if (hipDofs.length === 0 || kneeDofs.length === 0) return null

  const kneeDof = kneeDofs[0]!
  const outermostHip = hipDofs[0]!
  const parentOfHipPath = outermostHip.node.parentPath

  const S0: Vec3 = [...outermostHip.jointMeta.positionMm]
  const E0: Vec3 = [...kneeDof.jointMeta.positionMm]
  const G0: Vec3 = endNode.isAnchor
    ? [...endNode.originMm]
    : [nz((endNode.bboxMm.min[0] + endNode.bboxMm.max[0]) * 0.5), nz((endNode.bboxMm.min[1] + endNode.bboxMm.max[1]) * 0.5), nz(endNode.bboxMm.min[2])]
  const W0: Vec3 = ankleDofs.length > 0 ? [...ankleDofs[0]!.jointMeta.positionMm] : [...G0]

  const u0 = vSub(E0, S0)
  const f0 = vSub(W0, E0)
  const L1 = vLen(u0)
  const L2 = vLen(f0)
  if (L1 < 5 || L2 < 5) return null

  const u0Hat = vNorm(u0, [0, 0, -1])
  const f0Hat = vNorm(f0, u0Hat)
  const h0Vec = vSub(G0, W0)
  const Lh = vLen(h0Vec)
  const h0Hat: Vec3 = Lh > 2 ? vNorm(h0Vec, [0, 0, -1]) : [0, 0, -1]
  // Sole normal points straight down (-Z) in Sand3D rest pose
  const n0Hat: Vec3 = [0, 0, -1]

  const kRawAxis = axisUnitVec(kneeDof.idx, kneeDof.sign)
  const kRange = kneeDof.jointMeta.range
  const kneeBendSign: 1 | -1 = kRange && Math.abs(kRange[0]) > Math.abs(kRange[1]) ? -1 : 1
  const kneeBendAxis0 = vNorm(vScale(kRawAxis, kneeBendSign), [1, 0, 0])
  const restKneeBendRad = Math.atan2(vDot(vCross(u0Hat, f0Hat), kneeBendAxis0), vDot(u0Hat, f0Hat))

  // Natural anatomical knee pole points forward (+Y in Sand3D)
  const fwdDir = vNorm(vCross(kneeBendAxis0, u0Hat), [0, 1, 0])
  const defaultPole0 = fwdDir[1] < 0 ? vScale(fwdDir, -1) : fwdDir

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
    defaultPole0,
  }
}

export interface FootLockSolveInput {
  hierarchy: ParsedGlbHierarchy
  actorNode: ParsedActorNode
  stance: 'both' | 'left' | 'right'
  groundZ: number
  footTargetL?: Vec3 | null
  footTargetR?: Vec3 | null
  flatFeet?: boolean
  weight: number
}

/**
 * Plant left, right, or both feet onto world floor targets using analytical 2-bone Leg-IK
 * + optional `flatFeet` ankle orientation lock so soles stay level with z = groundZ.
 */
export function solveFootLock(access: ArmIkPoseAccess, input: FootLockSolveInput): void {
  const { hierarchy, actorNode, stance, groundZ, footTargetL, footTargetR, flatFeet = true, weight } = input
  const w = Math.max(0, Math.min(1, weight))
  if (w <= 1e-5) return

  const sides: Array<'l' | 'r'> = stance === 'left' ? ['l'] : stance === 'right' ? ['r'] : ['l', 'r']
  for (const side of sides) {
    const chain = discoverLegChain(hierarchy, actorNode, side)
    if (!chain) continue
    const explicitTarget = side === 'l' ? footTargetL : footTargetR
    let targetSoleMm: Vec3
    if (explicitTarget) {
      targetSoleMm = [nz(explicitTarget[0]), nz(explicitTarget[1]), nz(explicitTarget[2])]
    } else {
      // Default planted spot: keep rest X/Y transformed by top-level root actor (not pelvis sway!) at z = groundZ
      const rootMat = access.getWorldMatrix(chain.rootActor.path)
      const planted = mat4TransformPoint(rootMat, chain.G0)
      targetSoleMm = [nz(planted[0]), nz(planted[1]), nz(groundZ)]
    }
    solveSingleArmIK(access, {
      chain,
      targetGripMm: targetSoleMm,
      desiredPalmNormalWorld: flatFeet ? [0, 0, -1] : null,
      poleOverrideWorld: null,
      weight: w,
    })
  }
}
