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
  kind?: string
  type?: string
  axis?: number[] | string
  range?: number[]
  limits?: number[]
  follows?: string
  ratio?: number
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
  extras?: { s3d_joint?: GltfJointExtra | GltfJointExtra[] }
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
  /** Rest world bbox of THIS node's own mesh (null for pure group nodes). */
  directMeshBboxMm: BboxMm | null
  centerMm: Vec3
  sizeMm: Vec3
  originMm: Vec3
  joints: string[]
}

export interface ParsedGlbHierarchy {
  totalBboxMm: BboxMm | null
  totalMeshCount: number
  topActors: ParsedActorNode[]
  /** Lookup by full path AND by unique leaf nodeName. */
  byName: Map<string, ParsedActorNode>
  /** Lookup joint metadata by joint name. */
  jointByName: Map<string, CastJoint>
  /** Lookup actor node owning a given s3d_joint name. */
  nodeByJointName: Map<string, ParsedActorNode>
  lights: CastLight[]
  joints: CastJoint[]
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
    children: BuiltNode[]
  }

  const buildSubtree = (nodeIdx: number, parentWorld: Mat4): BuiltNode | null => {
    const node = nodes[nodeIdx]
    if (!node) return null
    const world = mul(parentWorld, nodeMatrix(node))
    const nodeName = (node.name && node.name.trim()) || `node_${nodeIdx}`
    const originMm = gltfPointToSand3dMm(transformPoint(world, [0, 0, 0]))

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
      const rangeRaw = j.range ?? j.limits
      const range: [number, number] | null =
        Array.isArray(rangeRaw) && rangeRaw.length >= 2
          ? [nz(Number(rangeRaw[0])), nz(Number(rangeRaw[1]))]
          : null
      const axis: Vec3 | string | null = Array.isArray(j.axis) && j.axis.length >= 3
        ? [nz(Number(j.axis[0])), nz(Number(j.axis[1])), nz(Number(j.axis[2]))]
        : typeof j.axis === 'string'
          ? j.axis
          : null
      nodeJointNames.push(jName)
      const cj: CastJoint = {
        name: jName,
        node: nodeName,
        kind: j.kind ?? j.type ?? null,
        axis,
        range,
        follows: typeof j.follows === 'string' ? j.follows : null,
        ratio: typeof j.ratio === 'number' ? nz(j.ratio) : null,
        positionMm: originMm,
      }
      ownJoints.push(cj)
      joints.push(cj)
    }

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
    for (const childIdx of node.children ?? []) {
      const built = buildSubtree(childIdx, world)
      if (built) {
        builtChildren.push(built)
        meshCount += built.meshCount
        if (built.bboxMm) bboxMm = bboxMm ? unionBbox(bboxMm, built.bboxMm) : built.bboxMm
        for (const jn of built.joints) {
          if (!nodeJointNames.includes(jn)) nodeJointNames.push(jn)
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
  const leafCounts = new Map<string, number>()

  const countLeaves = (bn: BuiltNode) => {
    if (bn.bboxMm) leafCounts.set(bn.nodeName, (leafCounts.get(bn.nodeName) ?? 0) + 1)
    for (const c of bn.children) countLeaves(c)
  }
  for (const r of builtRoots) countLeaves(r)

  const finalize = (
    bn: BuiltNode,
    parentPath: string | null,
    rootPath: string | null,
    depth: number,
  ): ParsedActorNode | null => {
    if (!bn.bboxMm) return null
    const path = parentPath ? `${parentPath}/${bn.nodeName}` : bn.nodeName
    const topRoot = rootPath ?? path
    const childActors: ParsedActorNode[] = []
    for (const c of bn.children) {
      const fin = finalize(c, path, topRoot, depth + 1)
      if (fin) childActors.push(fin)
    }
    const actor: ParsedActorNode = {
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
      joints: bn.joints,
    }
    byName.set(path, actor)
    if (!byName.has(bn.nodeName)) {
      byName.set(bn.nodeName, actor)
    }
    for (const cj of bn.ownJoints) {
      cj.nodePath = path
      jointByName.set(cj.name, cj)
      nodeByJointName.set(cj.name, actor)
    }
    return actor
  }

  const topActors: ParsedActorNode[] = []
  let totalBboxMm: BboxMm | null = null
  for (const r of builtRoots) {
    const fin = finalize(r, null, null, 0)
    if (fin) {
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

  return {
    scene,
    totalBboxMm: hierarchy.totalBboxMm,
    totalMeshCount: hierarchy.totalMeshCount,
    ...(expanded ? { expanded } : {}),
    actors: capped.map(toCastActor),
    lights: hierarchy.lights,
    joints: hierarchy.joints,
  }
}
