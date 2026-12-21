/**
 * Deterministic GLB inspection — parse the JSON chunk, walk the node tree with
 * TRS composition, and report per-part world-space bounding boxes.
 *
 * Cost Law: part names, bbox_mm and build receipts are verified in Node —
 * never by looking at rendered images.
 *
 * Axis law (M2 fixture probe): sand3d is z-up, glTF is y-up. sand3d's export
 * maps glTF(x, y, z) ↔ sand3d(x, -z, y) — verified against simple/medium/multi
 * fixtures. GLB is metric (mm scaled to metres on export); this parser reports
 * bounding boxes in SAND3D convention: millimetres, z-up.
 *
 * Node-name law (M0 receipt): GLB node names come exclusively from the
 * sand3d verb's `name` argument — `def <part>():` names do NOT survive.
 * Note: GLB scene order is NOT program source order — sort by name when it matters.
 */

export interface Bbox {
  min: [number, number, number]
  max: [number, number, number]
}

export interface GlbPart {
  name: string
  bboxMm: Bbox
}

export interface GlbLight {
  name: string
  /** 'point' | 'spot' | 'directional' (KHR_lights_punctual type, else s3d kind). */
  type: string | null
  /** Source lumens — extras.s3d_light.power, else intensity · 4π fallback. */
  powerLm: number | null
  /** glTF candela intensity. */
  intensityCd: number | null
  /** sRGB hex from extras.s3d_light.color, else null (unknown). */
  colorHex: string | null
  /** extras.s3d_light.shadow, else null (unknown). */
  shadow: boolean | null
  /** World position, sand3d convention (mm, z-up). */
  positionMm: [number, number, number]
  /** Non-null when a point/spot light lies strictly inside a part's world bbox (F2 occlusion warning). */
  occludedBy?: string | null
}

export interface GlbJoint {
  name: string
  node: string
  role?: string | null
  kind: string | null
  /** Resolved axis in Sand3D z-up coordinates (unit vector or cardinal string). */
  axis: [number, number, number] | string | null
  /** Human-readable axis summary in Sand3D z-up (e.g. "+Z" or "15.0° from +Z"). */
  axisLabel?: string | null
  range: [number, number] | null
  follows: string | null
  ratio: number | null
  /** World anchor position, sand3d convention (mm, z-up). */
  positionMm: [number, number, number]
}

export interface GlbAnchor {
  name: string
  node: string
  role: string | null
  positionMm: [number, number, number]
}

export interface GlbSummary {
  parts: GlbPart[]
  lights: GlbLight[]
  joints: GlbJoint[]
  anchors?: GlbAnchor[]
  totalBboxMm: Bbox | null
}

/** glTF-style column-major 4x4 matrix. */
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
      size?: number
    }
  }
}

interface GltfJson {
  accessors?: GltfAccessor[]
  meshes?: GltfMesh[]
  nodes?: GltfNode[]
  scenes?: Array<{ nodes?: number[] }>
  scene?: number
  /** Spec placement for punctual-light defs (root-level). */
  lights?: GltfLightDef[]
  /** sand3d placement (also where three.js GLTFLoader._loadLight reads): extensions.KHR_lights_punctual.lights. */
  extensions?: { KHR_lights_punctual?: { lights?: GltfLightDef[] } }
}

function identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

/** Column-major mat4 multiply: out = a · b. */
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

/** Compose translation · rotation(quaternion xyzw) · scale, column-major. */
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

  // column-major: te[c*4+r]; rotation rows follow the standard R.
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

function transformPoint(m: Mat4, p: [number, number, number]): [number, number, number] {
  const [x, y, z] = p
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ]
}

function unionBbox(a: Bbox, b: Bbox): Bbox {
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

/** Normalize -0 → +0: the harness walkJsonValue rejects -0 ("value is not
 *  lossless JSON") and blanks the entire tool response. Extents touching an
 *  axis plane (a part sitting exactly on z=0) produce -0 through the negation
 *  below; every reported number passes through this gate. */
function nz(v: number): number {
  return v === 0 ? 0 : v
}

/**
 * Convert a glTF (y-up, metres) bbox to sand3d convention (z-up, millimetres):
 * sand3d(x, y, z) = glTF(x, -z, y) — see axis law in the module docblock.
 */
function gltfBoxToSand3dMm(box: Bbox): Bbox {
  return {
    min: [nz(box.min[0] * 1000), nz(-box.max[2] * 1000), nz(box.min[1] * 1000)],
    max: [nz(box.max[0] * 1000), nz(-box.min[2] * 1000), nz(box.max[1] * 1000)],
  }
}

function round4(v: number): number {
  const r = Math.round(v * 10_000) / 10_000
  return r === 0 ? 0 : r
}

/**
 * Transform a node-local glTF y-up direction vector (e.g. extras.s3d_joint.axis)
 * into a normalized world-space Sand3D z-up unit vector.
 * Sand3D's exporter (`sand3d/urdf.py`) writes `axis` in node-local glTF y-up:
 *   worldGltf = normalize(R_world * localAxisGltf)
 *   worldSand3d = [worldGltf.x, -worldGltf.z, worldGltf.y]
 */
function gltfLocalAxisToSand3dWorld(world: Mat4, localAxis: [number, number, number]): [number, number, number] {
  const [lx, ly, lz] = localAxis
  const wx = world[0]! * lx + world[4]! * ly + world[8]! * lz
  const wy = world[1]! * lx + world[5]! * ly + world[9]! * lz
  const wz = world[2]! * lx + world[6]! * ly + world[10]! * lz
  const len = Math.hypot(wx, wy, wz)
  if (!Number.isFinite(len) || len < 1e-8) return [0, 0, 1]
  return [round4(wx / len), round4(-wz / len), round4(wy / len)]
}

function formatAxisLabel(axis: [number, number, number] | string | null): string | null {
  if (typeof axis === 'string') return axis.trim().toUpperCase() || null
  if (!Array.isArray(axis) || axis.length < 3) return null
  const [x, y, z] = axis
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  const az = Math.abs(z)
  const best = ax >= ay && ax >= az ? 0 : ay >= ax && ay >= az ? 1 : 2
  const dom = best === 0 ? x : best === 1 ? y : z
  const name = best === 0 ? 'X' : best === 1 ? 'Y' : 'Z'
  const sign = dom < 0 ? '-' : '+'
  const absDom = Math.min(1, Math.abs(dom))
  const tiltDeg = Math.round(((Math.acos(absDom) * 180) / Math.PI) * 10) / 10
  return tiltDeg <= 0.2 ? `${sign}${name}` : `${tiltDeg}° from ${sign}${name}`
}

/**
 * Parse a GLB buffer and summarize named mesh parts with world-space
 * bounding boxes in millimetres. Throws on malformed input.
 */
export function parseGlbSummary(input: Uint8Array | ArrayBuffer): GlbSummary {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (buf.length < 12) throw new Error('glb: buffer shorter than 12-byte header')
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('glb: bad magic (not glTF)')
  const version = dv.getUint32(4, true)
  if (version !== 2) throw new Error(`glb: unsupported version ${version}`)
  const totalLength = dv.getUint32(8, true)
  if (totalLength > buf.length) throw new Error('glb: declared length exceeds buffer')

  let json: GltfJson | null = null
  let offset = 12
  while (offset + 8 <= totalLength) {
    const chunkLength = dv.getUint32(offset, true)
    const chunkType = dv.getUint32(offset + 4, true)
    const dataStart = offset + 8
    if (dataStart + chunkLength > buf.length) throw new Error('glb: chunk exceeds buffer')
    if (chunkType === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder().decode(buf.subarray(dataStart, dataStart + chunkLength))) as GltfJson
    }
    offset = dataStart + chunkLength + ((4 - (chunkLength % 4)) % 4)
  }
  if (!json) throw new Error('glb: no JSON chunk found')

  const accessors = json.accessors ?? []
  const meshes = json.meshes ?? []
  const nodes = json.nodes ?? []

  // Punctual lights: sand3d writes defs under extensions.KHR_lights_punctual.lights
  // (the same place three.js GLTFLoader._loadLight reads them); the glTF spec
  // location is a root-level `lights` — accept both placements.
  const lightDefs: GltfLightDef[] =
    json.extensions?.KHR_lights_punctual?.lights ?? json.lights ?? []
  const lights: GlbLight[] = []
  const joints: GlbJoint[] = []
  const anchors: GlbAnchor[] = []

  // per-mesh local bbox (metres) from POSITION accessor min/max, unioned over primitives
  const meshLocal: Array<Bbox | null> = meshes.map((mesh) => {
    let box: Bbox | null = null
    for (const prim of mesh.primitives ?? []) {
      const posIndex = prim.attributes?.POSITION
      if (posIndex === undefined) continue
      const acc = accessors[posIndex]
      if (!acc?.min || !acc?.max || acc.min.length < 3 || acc.max.length < 3) continue
      const primBox: Bbox = {
        min: [acc.min[0]!, acc.min[1]!, acc.min[2]!],
        max: [acc.max[0]!, acc.max[1]!, acc.max[2]!],
      }
      box = box ? unionBbox(box, primBox) : primBox
    }
    return box
  })

  const parts: GlbPart[] = []
  const sceneIndex = json.scene ?? 0
  const sceneRoots = json.scenes?.[sceneIndex]?.nodes ?? []

  const visit = (nodeIndex: number, parentMatrix: Mat4): void => {
    if (nodeIndex < 0 || nodeIndex >= nodes.length) return
    const node = nodes[nodeIndex]!
    const world = mul(parentMatrix, nodeMatrix(node))
    if (node.mesh !== undefined && node.mesh < meshes.length) {
      const local = meshLocal[node.mesh]
      if (local) {
        // transform the 8 local-bbox corners into world space
        const corners: Array<[number, number, number]> = []
        for (const cx of [local.min[0], local.max[0]]) {
          for (const cy of [local.min[1], local.max[1]]) {
            for (const cz of [local.min[2], local.max[2]]) {
              corners.push([cx, cy, cz])
            }
          }
        }
        let worldBox: Bbox | null = null
        for (const corner of corners) {
          const p = transformPoint(world, corner)
          worldBox = worldBox
            ? {
                min: [
                  Math.min(worldBox.min[0], p[0]),
                  Math.min(worldBox.min[1], p[1]),
                  Math.min(worldBox.min[2], p[2]),
                ],
                max: [
                  Math.max(worldBox.max[0], p[0]),
                  Math.max(worldBox.max[1], p[1]),
                  Math.max(worldBox.max[2], p[2]),
                ],
              }
            : { min: p, max: p }
        }
        parts.push({
          // naming law: node names come from the verb's `name` arg — node.name is authoritative
          name: node.name || meshes[node.mesh]!.name || `mesh_${node.mesh}`,
          bboxMm: gltfBoxToSand3dMm(worldBox!),
        })
      }
    }
    const lightIdx = node.extensions?.KHR_lights_punctual?.light
    if (lightIdx !== undefined && lightDefs[lightIdx] !== undefined) {
      const def = lightDefs[lightIdx]!
      const p = transformPoint(world, [0, 0, 0])
      const s3d = def.extras?.s3d_light
      lights.push({
        name: node.name || def.name || `light_${lightIdx}`,
        type: def.type ?? s3d?.kind ?? null,
        powerLm: s3d?.power ?? (def.intensity !== undefined ? def.intensity * 4 * Math.PI : null),
        intensityCd: def.intensity ?? null,
        colorHex: s3d?.color ?? null,
        shadow: s3d?.shadow ?? null,
        positionMm: [nz(p[0] * 1000), nz(-p[2] * 1000), nz(p[1] * 1000)],
      })
    }
    if (node.extras?.s3d_joint) {
      const rawJoints = Array.isArray(node.extras.s3d_joint)
        ? node.extras.s3d_joint
        : [node.extras.s3d_joint]
      const p = transformPoint(world, [0, 0, 0])
      const posMm: [number, number, number] = [nz(p[0] * 1000), nz(-p[2] * 1000), nz(p[1] * 1000)]
      const nodeName = node.name || `node_${nodeIndex}`
      for (const j of rawJoints) {
        if (!j || typeof j !== 'object') continue
        const kind = j.kind ?? j.type ?? null
        const r = j.range ?? j.limits
        let range: [number, number] | null =
          Array.isArray(r) && r.length >= 2 && Number.isFinite(r[0]) && Number.isFinite(r[1])
            ? [nz(r[0]!), nz(r[1]!)]
            : null
        if (range === null && typeof j.lower === 'number' && typeof j.upper === 'number' && Number.isFinite(j.lower) && Number.isFinite(j.upper)) {
          // Sand3D urdf.py exports revolute lower/upper in SI radians and prismatic in metres
          const scale = kind === 'prismatic' ? 1000 : 180 / Math.PI
          range = [round4(j.lower * scale), round4(j.upper * scale)]
        }
        const axis: [number, number, number] | string | null =
          typeof j.axis === 'string'
            ? j.axis
            : Array.isArray(j.axis) && j.axis.length >= 3
              ? gltfLocalAxisToSand3dWorld(world, [Number(j.axis[0]), Number(j.axis[1]), Number(j.axis[2])])
              : null
        const axisLabel = formatAxisLabel(axis)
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
        joints.push({
          name: typeof j.name === 'string' && j.name ? j.name : nodeName,
          node: nodeName,
          ...(role ? { role } : {}),
          kind,
          axis,
          ...(axisLabel ? { axisLabel } : {}),
          range,
          follows,
          ratio,
          positionMm: posMm,
        })
      }
    }
    if (node.extras?.s3d_anchor || (node.mesh === undefined && typeof node.extras?.role === 'string')) {
      const rawAnchors = node.extras.s3d_anchor
        ? Array.isArray(node.extras.s3d_anchor)
          ? node.extras.s3d_anchor
          : [node.extras.s3d_anchor]
        : [{ name: node.name, role: node.extras.role }]
      const p = transformPoint(world, [0, 0, 0])
      const posMm: [number, number, number] = [nz(p[0] * 1000), nz(-p[2] * 1000), nz(p[1] * 1000)]
      const nodeName = node.name || `node_${nodeIndex}`
      for (const a of rawAnchors) {
        if (!a || typeof a !== 'object') continue
        anchors.push({
          name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : nodeName,
          node: nodeName,
          role: typeof a.role === 'string' && a.role.trim() ? a.role.trim() : null,
          positionMm: posMm,
        })
      }
    }
    for (const child of node.children ?? []) visit(child, world)
  }

  for (const root of sceneRoots) visit(root, identity())

  let total: Bbox | null = null
  for (const part of parts) total = total ? unionBbox(total, part.bboxMm) : part.bboxMm

  // F2 occluded-light containment check: flag point/spot lights trapped strictly inside a mesh bbox
  const EPS = 1.0
  for (const light of lights) {
    if (light.type === 'directional') continue
    const [lx, ly, lz] = light.positionMm
    let occluder: string | null = null
    let bestVol = Infinity
    for (const part of parts) {
      const { min, max } = part.bboxMm
      if (
        lx > min[0] + EPS && lx < max[0] - EPS &&
        ly > min[1] + EPS && ly < max[1] - EPS &&
        lz > min[2] + EPS && lz < max[2] - EPS
      ) {
        const vol = (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2])
        if (vol < bestVol) {
          bestVol = vol
          occluder = part.name
        }
      }
    }
    if (occluder) light.occludedBy = occluder
  }

  return { parts, lights, joints, ...(anchors.length > 0 ? { anchors } : {}), totalBboxMm: total }
}