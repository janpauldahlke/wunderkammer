/**
 * Hierarchical GLB Cast Sheet parser — extracts a compact director's Cast Sheet
 * (<600 tokens) from an immutable compiled asset.glb without exposing 1,200 leaf meshes.
 *
 * Axis law: glTF is y-up metres; Sand3D is z-up millimetres:
 *   sand3d(x, y, z) = glTF(x * 1000, -z * 1000, y * 1000).
 */
import {
  nz,
  round1,
  type BboxMm,
  type CastActor,
  type CastAnchor,
  type CastJoint,
  type CastLight,
  type CastSheet,
  type Vec3,
} from '../shared/types.ts'

type Mat4 = number[]

interface GltfAccessor {
  min?: number[]
  max?: number[]
}

interface GltfMesh {
  name?: string
  primitives?: Array<{ attributes?: { POSITION?: number } }>
}

interface GltfJointExtra {
  name?: string
  role?: string
  kind?: string
  type?: string
  axis?: number[] | string
  range?: number[]
  limits?: number[]
  lower?: number
  upper?: number
  follows?: string
  ratio?: number
  mimic?: {
    joint?: string
    multiplier?: number
  }
}

interface GltfAnchorExtra {
  name?: string
  role?: string
  normal?: number[] | string
}

interface GltfNode {
  name?: string
  mesh?: number
  children?: number[]
  matrix?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
  extensions?: { KHR_lights_punctual?: { light?: number } }
  extras?: {
    s3d_joint?: GltfJointExtra | GltfJointExtra[]
    s3d_anchor?: GltfAnchorExtra | GltfAnchorExtra[]
    role?: string
  }
}

interface GltfLightDef {
  name?: string
  type?: string
  intensity?: number
  color?: number[]
  extras?: {
    s3d_light?: {
      kind?: string
      power?: number
      color?: string
      shadow?: boolean
    }
  }
}

interface GltfJson {
  accessors?: GltfAccessor[]
  meshes?: GltfMesh[]
  nodes?: GltfNode[]
  scenes?: Array<{ nodes?: number[] }>
  scene?: number
  lights?: GltfLightDef[]
  extensions?: { KHR_lights_punctual?: { lights?: GltfLightDef[] } }
}

export interface ParsedActorNode {
  /** Hierarchical path (e.g. 'orr_celestial_orrery_2/oc_gear_main'). */
  path: string
  /** Top-level root actor path (e.g. 'orr_celestial_orrery_2' for all descendants). */
  rootPath: string
  /** Raw glTF node name. */
  nodeName: string
  /** Parent path (null for top-level actors). */
  parentPath: string | null
  depth: number
  meshCount: number
  children: ParsedActorNode[]
  /** Unioned rest world bbox in Sand3D mm (self + all descendants). */
  bboxMm: BboxMm
  /** Rest world bbox of THIS node's own mesh (null for pure group/anchor nodes). */
  directMeshBboxMm: BboxMm | null
  centerMm: Vec3
  sizeMm: Vec3
  originMm: Vec3
  joints: string[]
  /** Optional semantic IK/contact role (from s3d_anchor.role, extras.role, or inferred). */
  role?: string | null
  /** True for explicit IK/contact anchor nodes (e.g. grip_l/r, sole_l/r, s3d_anchor). */
  isAnchor?: boolean
  /** Optional rest contact/palm normal in Sand3D z-up coordinates (from s3d_anchor.normal). */
  anchorNormal?: Vec3 | null
  /** Rest local rotation angle (deg) from identity on this glTF node (for double-rotation linting). */
  localTiltDeg?: number
}

export interface ParsedGlbHierarchy {
  totalBboxMm: BboxMm | null
  totalMeshCount: number
  topActors: ParsedActorNode[]
  /** Lookup by full path AND by unique leaf nodeName / anchor name. */
  byName: Map<string, ParsedActorNode>
  /** Lookup joint metadata by joint name. */
  jointByName: Map<string, CastJoint>
  /** Lookup actor node owning a given s3d_joint name. */
  nodeByJointName: Map<string, ParsedActorNode>
  /** Explicit IK/contact anchor metadata (e.g. grip_l/r, sole_l/r, s3d_anchor). */
  anchors: CastAnchor[]
  lights: CastLight[]
  joints: CastJoint[]
}

const ANCHOR_NODE_NAME_RE = /(?:^|[_/-])(grip|sole|anchor|socket|palm_anchor)(?:$|[_/-]|[lr0-9])/i
const EXPLICIT_RIG_ANCHOR_RE = /(?:^|[_/-])(grip|sole)_[lr]$/i

function round4(v: number): number {
  const r = Math.round(v * 10_000) / 10_000
  return r === 0 ? 0 : r
}

/**
 * Convert a node-local glTF y-up direction vector (e.g. extras.s3d_joint.axis from sand3d/urdf.py)
 * into a normalized world-space Sand3D z-up unit vector:
 *   worldGltf = normalize(R_world * localAxisGltf)
 *   worldSand3d = [worldGltf.x, -worldGltf.z, worldGltf.y]
 */
function gltfLocalAxisToSand3dWorld(world: Mat4, localAxis: Vec3): Vec3 {
  const [lx, ly, lz] = localAxis
  const wx = world[0]! * lx + world[4]! * ly + world[8]! * lz
  const wy = world[1]! * lx + world[5]! * ly + world[9]! * lz
  const wz = world[2]! * lx + world[6]! * ly + world[10]! * lz
  const len = Math.hypot(wx, wy, wz)
  if (!Number.isFinite(len) || len < 1e-8) return [0, 0, 1]
  return [round4(wx / len), round4(-wz / len), round4(wy / len)]
}

function axisStringToVec3(s: string): Vec3 {
  const clean = s.trim().toUpperCase()
  const sign = clean.startsWith('-') ? -1 : 1
  const ch = clean.replace(/^[+-]/, '')
  if (ch === 'X') return [sign, 0, 0]
  if (ch === 'Y') return [0, sign, 0]
  return [0, 0, sign]
}

function formatAxisLabel(axis: Vec3 | string | null, axisVec: Vec3): string | null {
  if (typeof axis === 'string') {
    const clean = axis.trim().toUpperCase()
    if (!clean) return null
    return /^[+-]/.test(clean) ? clean : `+${clean}`
  }
  const [x, y, z] = axisVec
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  const az = Math.abs(z)
  const best = ax >= ay && ax >= az ? 0 : ay >= ax && ay >= az ? 1 : 2
  const dom = best === 0 ? x : best === 1 ? y : z
  const name = best === 0 ? 'X' : best === 1 ? 'Y' : 'Z'
  const sign = dom < 0 ? '-' : '+'
  const tiltDeg = round1((Math.acos(Math.min(1, Math.abs(dom))) * 180) / Math.PI)
  return tiltDeg <= 0.2 ? `${sign}${name}` : `${tiltDeg}° from ${sign}${name}`
}

function nodeLocalTiltDeg(node: GltfNode): number {
  const r = node.rotation
  if (Array.isArray(r) && r.length >= 4) {
    const qw = Math.min(1, Math.abs(Number(r[3]) || 1))
    const deg = (2 * Math.acos(qw) * 180) / Math.PI
    return deg >= 0.5 ? round1(deg) : 0
  }
  return 0
}

function parseNormalVec3(raw: number[] | string | undefined): Vec3 | null {
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0])
    const y = Number(raw[1])
    const z = Number(raw[2])
    const len = Math.hypot(x, y, z)
    if (Number.isFinite(len) && len > 1e-6) {
      return [nz(x / len), nz(y / len), nz(z / len)]
    }
  }
  if (typeof raw === 'string') {
    const clean = raw.trim().toUpperCase()
    const sign = clean.startsWith('-') ? -1 : 1
    const ch = clean.replace(/^[+-]/, '')
    if (ch === 'X') return [sign, 0, 0]
    if (ch === 'Y') return [0, sign, 0]
    if (ch === 'Z') return [0, 0, sign]
  }
  return null
}

function inferAnchorRoleFromName(nodeName: string): string | null {
  const mGrip = nodeName.match(/(?:^|[_/-])grip_([lr])$/i)
  if (mGrip) return `hand_${mGrip[1]!.toLowerCase()}.grip`
  const mSole = nodeName.match(/(?:^|[_/-])sole_([lr])$/i)
  if (mSole) return `foot_${mSole[1]!.toLowerCase()}.sole`
  return null
}

const MAX_CAST_ACTORS = 40

function identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

function mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r]! * b[c * 4 + k]!
      out[c * 4 + r] = sum
    }
  }
  return out
}

function fromTRS(
  t: number[] | undefined,
  q: number[] | undefined,
  s: number[] | undefined,
): Mat4 {
  const tx = t?.[0] ?? 0
  const ty = t?.[1] ?? 0
  const tz = t?.[2] ?? 0
  const sx = s?.[0] ?? 1
  const sy = s?.[1] ?? 1
  const sz = s?.[2] ?? 1
  const [qx = 0, qy = 0, qz = 0, qw = 1] = q ?? []
  const x2 = qx + qx
  const y2 = qy + qy
  const z2 = qz + qz
  const wx = qw * x2
  const wy = qw * y2
  const wz = qw * z2
  const xx = qx * x2
  const xy = qx * y2
  const xz = qx * z2
  const yy = qy * y2
  const yz = qy * z2
  const zz = qz * z2
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ]
}

function nodeMatrix(node: GltfNode): Mat4 {
  if (node.matrix && node.matrix.length === 16) return node.matrix.slice()
  return fromTRS(node.translation, node.rotation, node.scale)
}

function transformPoint(m: Mat4, p: Vec3): Vec3 {
  const [x, y, z] = p
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ]
}

function unionBbox(a: BboxMm, b: BboxMm): BboxMm {
  return {
    min: [
      Math.min(a.min[0], b.min[0]),
      Math.min(a.min[1], b.min[1]),
      Math.min(a.min[2], b.min[2]),
    ],
    max: [
      Math.max(a.max[0], b.max[0]),
      Math.max(a.max[1], b.max[1]),
      Math.max(a.max[2], b.max[2]),
    ],
  }
}

function gltfPointToSand3dMm(p: Vec3): Vec3 {
  return [round1(p[0] * 1000), round1(-p[2] * 1000), round1(p[1] * 1000)]
}

function gltfBoxToSand3dMm(box: BboxMm): BboxMm {
  return {
    min: [round1(box.min[0] * 1000), round1(-box.max[2] * 1000), round1(box.min[1] * 1000)],
    max: [round1(box.max[0] * 1000), round1(-box.min[2] * 1000), round1(box.max[1] * 1000)],
  }
}

function bboxCenter(b: BboxMm): Vec3 {
  return [
    round1((b.min[0] + b.max[0]) / 2),
    round1((b.min[1] + b.max[1]) / 2),
    round1((b.min[2] + b.max[2]) / 2),
  ]
}

function bboxSize(b: BboxMm): Vec3 {
  return [
    round1(b.max[0] - b.min[0]),
    round1(b.max[1] - b.min[1]),
    round1(b.max[2] - b.min[2]),
  ]
}

function pointInsideBox(p: Vec3, b: BboxMm): boolean {
  const eps = 1e-3
  return (
    p[0] > b.min[0] + eps && p[0] < b.max[0] - eps &&
    p[1] > b.min[1] + eps && p[1] < b.max[1] - eps &&
    p[2] > b.min[2] + eps && p[2] < b.max[2] - eps
  )
}

function meshWorldBboxGltf(json: GltfJson, meshIndex: number, world: Mat4): BboxMm | null {
  const mesh = json.meshes?.[meshIndex]
  if (!mesh?.primitives?.length) return null
  let acc: BboxMm | null = null
  for (const prim of mesh.primitives) {
    const posIdx = prim.attributes?.POSITION
    if (posIdx === undefined) continue
    const accessor = json.accessors?.[posIdx]
    if (!accessor?.min || !accessor?.max || accessor.min.length < 3 || accessor.max.length < 3) continue
    const xs = [accessor.min[0]!, accessor.max[0]!]
    const ys = [accessor.min[1]!, accessor.max[1]!]
    const zs = [accessor.min[2]!, accessor.max[2]!]
    for (const x of xs) {
      for (const y of ys) {
        for (const z of zs) {
          const tp = transformPoint(world, [x, y, z])
          const ptBox: BboxMm = { min: tp, max: tp }
          acc = acc ? unionBbox(acc, ptBox) : ptBox
        }
      }
    }
  }
  return acc
}

function parseGltfJsonFromGlb(input: Uint8Array | ArrayBuffer): GltfJson {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (buf.length < 12) throw new Error('glb: buffer shorter than 12-byte header')
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('glb: bad magic (not glTF)')
  const version = dv.getUint32(4, true)
  if (version !== 2) throw new Error(`glb: unsupported version ${version}`)
  const totalLength = dv.getUint32(8, true)
  if (totalLength > buf.length) throw new Error('glb: declared length exceeds buffer')

  let offset = 12
  while (offset + 8 <= totalLength) {
    const chunkLength = dv.getUint32(offset, true)
    const chunkType = dv.getUint32(offset + 4, true)
    const dataStart = offset + 8
    if (dataStart + chunkLength > buf.length) throw new Error('glb: chunk exceeds buffer')
    if (chunkType === 0x4e4f534a) {
      const raw = new TextDecoder().decode(buf.subarray(dataStart, dataStart + chunkLength))
      return JSON.parse(raw) as GltfJson
    }
    offset = dataStart + chunkLength
  }
  throw new Error('glb: missing JSON chunk')
}

function rgbToHex(rgb: number[] | undefined): string | null {
  if (!rgb || rgb.length < 3) return null
  const ch = (v: number) =>
    Math.max(0, Math.min(255, Math.round(Math.pow(Math.max(0, v), 1 / 2.2) * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${ch(rgb[0]!)}${ch(rgb[1]!)}${ch(rgb[2]!)}`
}

/**
 * Parse a GLB buffer into a hierarchical actor tree, lights list, and joints list
 * in Sand3D z-up millimetres.
 */
export function parseGlbHierarchy(input: Uint8Array | ArrayBuffer): ParsedGlbHierarchy {
  const json = parseGltfJsonFromGlb(input)
  const nodes = json.nodes ?? []
  const sceneIdx = json.scene ?? 0
  let rootIndices = json.scenes?.[sceneIdx]?.nodes ?? []

  // Unwrap a single anonymous/generic root group (e.g. 'scene', 'Scene', 'root')
  // so top-level actors are the actual movable dolls.
  while (rootIndices.length === 1) {
    const only = nodes[rootIndices[0]!]
    if (!only || only.mesh !== undefined || !only.children?.length) break
    const lname = (only.name ?? '').toLowerCase()
    const isGeneric = !lname || lname === 'scene' || lname === 'root' || lname === 'world' || lname === 'stage'
    if (!isGeneric && only.children.length <= 1) break
    if (isGeneric || only.children.length >= 2) {
      // Only unwrap if the wrapper has identity transform (or we carry its transform down).
      break
    }
  }

  const lightDefs = json.extensions?.KHR_lights_punctual?.lights ?? json.lights ?? []
  const lights: CastLight[] = []
  const joints: CastJoint[] = []
  const meshPartsForOcclusion: Array<{ name: string; bboxMm: BboxMm }> = []
  let totalMeshCount = 0

  interface BuiltNode {
    nodeIdx: number
    nodeName: string
    world: Mat4
    originMm: Vec3
    meshCount: number
    bboxMm: BboxMm | null
    directMeshBboxMm: BboxMm | null
    joints: string[]
    ownJoints: CastJoint[]
    role: string | null
    isAnchor: boolean
    anchorName: string | null
    anchorNormal: Vec3 | null
    localTiltDeg: number
    hasStructuralDescendant: boolean
    children: BuiltNode[]
  }

  const buildSubtree = (nodeIdx: number, parentWorld: Mat4): BuiltNode | null => {
    const node = nodes[nodeIdx]
    if (!node) return null
    const world = mul(parentWorld, nodeMatrix(node))
    const nodeName = (node.name && node.name.trim()) || `node_${nodeIdx}`
    const originMm = gltfPointToSand3dMm(transformPoint(world, [0, 0, 0]))
    const tiltDeg = nodeLocalTiltDeg(node)

    // Lights
    const lightIdx = node.extensions?.KHR_lights_punctual?.light
    if (typeof lightIdx === 'number') {
      const def = lightDefs[lightIdx]
      if (def) {
        const meta = def.extras?.s3d_light
        const intensityCd = typeof def.intensity === 'number' ? round1(def.intensity) : null
        const powerLm =
          typeof meta?.power === 'number'
            ? round1(meta.power)
            : intensityCd !== null
              ? round1(intensityCd * 4 * Math.PI)
              : null
        lights.push({
          name: def.name?.trim() || nodeName,
          type: def.type ?? meta?.kind ?? null,
          powerLm,
          intensityCd,
          colorHex: meta?.color ?? rgbToHex(def.color),
          positionMm: originMm,
          occludedBy: null,
        })
      }
    }

    // Joints
    const nodeJointNames: string[] = []
    const ownJoints: CastJoint[] = []
    const rawJoints = node.extras?.s3d_joint
    const jointArr = Array.isArray(rawJoints) ? rawJoints : rawJoints ? [rawJoints] : []
    for (const j of jointArr) {
      const jName = (j.name && j.name.trim()) || `${nodeName}_joint`
      const kind = j.kind ?? j.type ?? null
      const rangeRaw = j.range ?? j.limits
      let range: [number, number] | null =
        Array.isArray(rangeRaw) && rangeRaw.length >= 2
          ? [nz(Number(rangeRaw[0])), nz(Number(rangeRaw[1]))]
          : null
      if (range === null && typeof j.lower === 'number' && typeof j.upper === 'number' && Number.isFinite(j.lower) && Number.isFinite(j.upper)) {
        const scale = kind === 'prismatic' ? 1000 : 180 / Math.PI
        range = [round1(j.lower * scale), round1(j.upper * scale)]
      }
      const axis: Vec3 | string | null = Array.isArray(j.axis) && j.axis.length >= 3
        ? gltfLocalAxisToSand3dWorld(world, [Number(j.axis[0]), Number(j.axis[1]), Number(j.axis[2])])
        : typeof j.axis === 'string'
          ? j.axis
          : null
      const axisVec: Vec3 = Array.isArray(axis)
        ? axis
        : typeof axis === 'string'
          ? axisStringToVec3(axis)
          : [0, 0, 1]
      const axisLabel = formatAxisLabel(axis, axisVec)
      const role = typeof j.role === 'string' && j.role.trim() ? j.role.trim() : null
      const follows =
        typeof j.follows === 'string'
          ? j.follows
          : typeof j.mimic?.joint === 'string'
            ? j.mimic.joint
            : null
      const ratio =
        typeof j.ratio === 'number' && Number.isFinite(j.ratio)
          ? nz(j.ratio)
          : typeof j.mimic?.multiplier === 'number' && Number.isFinite(j.mimic.multiplier)
            ? nz(j.mimic.multiplier)
            : null
      nodeJointNames.push(jName)
      const cj: CastJoint = {
        name: jName,
        node: nodeName,
        ...(role ? { role } : {}),
        kind,
        axis,
        axisVec,
        ...(axisLabel ? { axisLabel } : {}),
        ...(tiltDeg >= 0.5 ? { frameTiltDeg: tiltDeg } : {}),
        range,
        follows,
        ratio,
        positionMm: originMm,
      }
      ownJoints.push(cj)
      joints.push(cj)
    }

    // Anchors & roles (s3d.anchor(..., role="hand_l.grip") or explicit grip_l/sole_l nodes)
    const rawAnchor = node.extras?.s3d_anchor
    const firstAnchor = Array.isArray(rawAnchor) ? rawAnchor[0] : rawAnchor
    const extraRole =
      (typeof firstAnchor?.role === 'string' && firstAnchor.role.trim()) ||
      (typeof node.extras?.role === 'string' && node.extras.role.trim()) ||
      null
    const anchorName =
      typeof firstAnchor?.name === 'string' && firstAnchor.name.trim() ? firstAnchor.name.trim() : null
    const anchorNormal = parseNormalVec3(firstAnchor?.normal)

    let bboxMm: BboxMm | null = null
    let directMeshBboxMm: BboxMm | null = null
    let meshCount = 0
    if (typeof node.mesh === 'number') {
      const gltfBox = meshWorldBboxGltf(json, node.mesh, world)
      if (gltfBox) {
        const s3dBox = gltfBoxToSand3dMm(gltfBox)
        bboxMm = s3dBox
        directMeshBboxMm = s3dBox
        meshCount = 1
        totalMeshCount += 1
        meshPartsForOcclusion.push({ name: nodeName, bboxMm: s3dBox })
      }
    }

    const builtChildren: BuiltNode[] = []
    let hasStructuralDescendant = false
    for (const childIdx of node.children ?? []) {
      const built = buildSubtree(childIdx, world)
      if (built) {
        builtChildren.push(built)
        meshCount += built.meshCount
        if (built.bboxMm) bboxMm = bboxMm ? unionBbox(bboxMm, built.bboxMm) : built.bboxMm
        if (built.isAnchor || built.ownJoints.length > 0 || built.hasStructuralDescendant) {
          hasStructuralDescendant = true
        }
        for (const jn of built.joints) {
          if (!nodeJointNames.includes(jn)) nodeJointNames.push(jn)
        }
      }
    }

    const isTinyHelperMesh =
      directMeshBboxMm !== null &&
      Math.max(
        directMeshBboxMm.max[0] - directMeshBboxMm.min[0],
        directMeshBboxMm.max[1] - directMeshBboxMm.min[1],
        directMeshBboxMm.max[2] - directMeshBboxMm.min[2],
      ) <= 18
    const isAnchor =
      Boolean(firstAnchor) ||
      (bboxMm === null && (extraRole !== null || ANCHOR_NODE_NAME_RE.test(nodeName))) ||
      (EXPLICIT_RIG_ANCHOR_RE.test(nodeName) && (bboxMm === null || isTinyHelperMesh))
    const role = extraRole ?? (isAnchor ? inferAnchorRoleFromName(nodeName) : null)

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
      children: builtChildren,
    }
  }

  let builtRoots: BuiltNode[] = []
  for (const idx of rootIndices) {
    const b = buildSubtree(idx, identity())
    if (b) builtRoots.push(b)
  }

  // Unwrap single generic root container (e.g. Sand3D `def scene():` group) if it has ≥2 mesh-bearing children
  while (builtRoots.length === 1) {
    const only = builtRoots[0]!
    const meshChildren = only.children.filter((c) => c.bboxMm !== null)
    const lname = only.nodeName.toLowerCase()
    const isGeneric = lname === 'scene' || lname === 'root' || lname === 'world' || lname === 'stage' || lname.startsWith('node_')
    if (only.children.length >= 2 && meshChildren.length >= 2 && (isGeneric || !only.nodeName)) {
      builtRoots = meshChildren
    } else {
      break
    }
  }

  // Light occlusion check (point/spot strictly inside any mesh bbox)
  for (const light of lights) {
    if (light.type === 'directional') continue
    for (const part of meshPartsForOcclusion) {
      if (pointInsideBox(light.positionMm, part.bboxMm)) {
        light.occludedBy = part.name
        break
      }
    }
  }

  const byName = new Map<string, ParsedActorNode>()
  const jointByName = new Map<string, CastJoint>()
  const nodeByJointName = new Map<string, ParsedActorNode>()
  const anchors: CastAnchor[] = []
  const leafCounts = new Map<string, number>()

  const countLeaves = (bn: BuiltNode) => {
    if (bn.bboxMm || bn.isAnchor || bn.ownJoints.length > 0 || bn.hasStructuralDescendant) {
      leafCounts.set(bn.nodeName, (leafCounts.get(bn.nodeName) ?? 0) + 1)
    }
    for (const c of bn.children) countLeaves(c)
  }
  for (const r of builtRoots) countLeaves(r)

  const finalize = (
    bn: BuiltNode,
    parentPath: string | null,
    rootPath: string | null,
    depth: number,
  ): ParsedActorNode | null => {
    if (!bn.bboxMm && !bn.isAnchor && bn.ownJoints.length === 0 && !bn.hasStructuralDescendant) return null
    const path = parentPath ? `${parentPath}/${bn.nodeName}` : bn.nodeName
    const topRoot = rootPath ?? path
    const childActors: ParsedActorNode[] = []
    for (const c of bn.children) {
      const fin = finalize(c, path, topRoot, depth + 1)
      if (fin) childActors.push(fin)
    }
    const effectiveBbox: BboxMm = bn.bboxMm ?? { min: [...bn.originMm], max: [...bn.originMm] }
    const actor: ParsedActorNode = {
      path,
      rootPath: topRoot,
      nodeName: bn.nodeName,
      parentPath,
      depth,
      meshCount: bn.meshCount,
      children: childActors,
      bboxMm: effectiveBbox,
      directMeshBboxMm: bn.isAnchor ? null : bn.directMeshBboxMm,
      centerMm: bn.isAnchor ? [...bn.originMm] : bboxCenter(effectiveBbox),
      sizeMm: bn.isAnchor ? [0, 0, 0] : bboxSize(effectiveBbox),
      originMm: bn.originMm,
      joints: bn.joints,
      ...(bn.role ? { role: bn.role } : {}),
      ...(bn.isAnchor ? { isAnchor: true } : {}),
      ...(bn.anchorNormal ? { anchorNormal: bn.anchorNormal } : {}),
      ...(bn.localTiltDeg >= 0.5 ? { localTiltDeg: bn.localTiltDeg } : {}),
    }
    byName.set(path, actor)
    if (!byName.has(bn.nodeName)) {
      byName.set(bn.nodeName, actor)
    }
    if (bn.anchorName && !byName.has(bn.anchorName)) {
      byName.set(bn.anchorName, actor)
    }
    for (const cj of bn.ownJoints) {
      cj.nodePath = path
      cj.parentPath = parentPath
      jointByName.set(cj.name, cj)
      nodeByJointName.set(cj.name, actor)
    }
    if (bn.isAnchor) {
      anchors.push({
        name: bn.anchorName ?? bn.nodeName,
        nodePath: path,
        rootPath: topRoot,
        role: bn.role,
        positionMm: bn.originMm,
        ...(bn.anchorNormal ? { normal: bn.anchorNormal } : {}),
      })
    }
    return actor
  }

  const topActors: ParsedActorNode[] = []
  let totalBboxMm: BboxMm | null = null
  for (const r of builtRoots) {
    const fin = finalize(r, null, null, 0)
    if (fin && fin.meshCount > 0) {
      topActors.push(fin)
      totalBboxMm = totalBboxMm ? unionBbox(totalBboxMm, fin.bboxMm) : fin.bboxMm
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
    joints,
  }
}

function toCastActor(node: ParsedActorNode): CastActor {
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
  }
}

/**
 * Build a compact Director's Cast Sheet (<600 tokens) from a parsed GLB hierarchy.
 * Pass `expand` to inspect the direct sub-dolls of one hero actor.
 */
export function buildCastSheet(
  scene: string,
  hierarchy: ParsedGlbHierarchy,
  expand?: string,
): CastSheet {
  let list: ParsedActorNode[]
  let expanded: string | undefined

  if (expand && expand.trim()) {
    const needle = expand.trim()
    const target = hierarchy.byName.get(needle)
    if (!target) {
      throw new Error(`reel_cast: actor ${JSON.stringify(needle)} not found in scene ${JSON.stringify(scene)}`)
    }
    expanded = target.path
    list = target.children.length > 0 ? target.children : [target]
  } else {
    list = hierarchy.topActors
  }

  // Keep cast sheet compact: cap at MAX_CAST_ACTORS sorted by bounding volume desc
  const volume = (a: ParsedActorNode) =>
    Math.max(1, a.sizeMm[0]) * Math.max(1, a.sizeMm[1]) * Math.max(1, a.sizeMm[2])
  const capped =
    list.length <= MAX_CAST_ACTORS
      ? list
      : [...list].sort((a, b) => volume(b) - volume(a)).slice(0, MAX_CAST_ACTORS)

  const jointTree = hierarchy.joints.map((j) => {
    const parent = j.parentPath ?? '(root)'
    const pos = `[${j.positionMm.map((v) => round1(v)).join(', ')}]`
    const axStr = j.axisLabel ?? (Array.isArray(j.axis) ? `[${j.axis.join(', ')}]` : String(j.axis ?? '+Z'))
    const vecStr = j.axisVec ? ` [${j.axisVec.join(', ')}]` : ''
    const tiltStr = j.frameTiltDeg ? ` frameTilt=${j.frameTiltDeg}°` : ''
    const rangeStr = j.range ? ` range=[${j.range[0]}°, ${j.range[1]}°]` : ` ${j.kind ?? 'continuous'}`
    return `${j.name} (parent: ${parent}) @ ${pos}mm · axis=${axStr}${vecStr}${tiltStr} ·${rangeStr}`
  })

  return {
    scene,
    totalBboxMm: hierarchy.totalBboxMm,
    totalMeshCount: hierarchy.totalMeshCount,
    ...(expanded ? { expanded } : {}),
    actors: capped.map(toCastActor),
    lights: hierarchy.lights,
    joints: hierarchy.joints,
    ...(jointTree.length > 0 ? { jointTree } : {}),
    ...(hierarchy.anchors.length > 0 ? { anchors: hierarchy.anchors } : {}),
  }
}
