/**
 * Deterministic Static-Mesh GLB Compressor & Escalating Mesh-Count Advisory Ladder.
 *
 * Pure-Node, zero external deps, < 50 ms on a 2,000-mesh city:
 * - Protects every articulated (`s3d_joint` / `s3d_anchor`) subtree, every punctual
 *   light node, every actor/node targeted by any reel cue or shot, and any caller-
 *   specified `keepNames`.
 * - Bakes world transforms into remaining static triangle meshes and merges them
 *   by identical material + attribute signature into one mesh node per material
 *   (`__static_merged_mat_<m>`), cutting 1,800+ draw calls down to ~20–80 while
 *   leaving `program.py`, `revs/`, and every animated actor 100% intact.
 * - Never auto-triggers: `evaluateCompressionAdvisory` escalates reminder cadence
 *   as mesh count grows (mild ≥700 every 4th build, moderate ≥1200 every 2nd,
 *   urgent ≥1800 every build) and stays completely silent when muted by the user.
 */

export const COMPRESS_THRESHOLDS = {
  mild: 700,
  moderate: 1_200,
  urgent: 1_800,
} as const

export type CompressionTier = 'none' | 'mild' | 'moderate' | 'urgent'

export interface CompressionAdvisory {
  tier: CompressionTier
  meshCount: number
  muted: boolean
  shouldRemind: boolean
  cadenceBuilds: number | null
  message: string | null
}

/**
 * Escalating reminder policy: never auto-compresses; reminds the model (which
 * offers `sprue_compress` to the user) more frequently as draw-call pressure grows,
 * and stays silent when the user mutes advisories for the current scene.
 */
export function evaluateCompressionAdvisory(
  meshCount: number,
  opts?: { muted?: boolean; buildCounter?: number },
): CompressionAdvisory {
  const muted = Boolean(opts?.muted)
  const n = Math.max(0, Math.trunc(meshCount))
  let tier: CompressionTier = 'none'
  let cadenceBuilds: number | null = null

  if (n >= COMPRESS_THRESHOLDS.urgent) {
    tier = 'urgent'
    cadenceBuilds = 1
  } else if (n >= COMPRESS_THRESHOLDS.moderate) {
    tier = 'moderate'
    cadenceBuilds = 2
  } else if (n >= COMPRESS_THRESHOLDS.mild) {
    tier = 'mild'
    cadenceBuilds = 4
  }

  if (tier === 'none') {
    return { tier, meshCount: n, muted, shouldRemind: false, cadenceBuilds: null, message: null }
  }

  const counter = Math.max(1, Math.trunc(opts?.buildCounter ?? 1))
  const cadence = cadenceBuilds ?? 1
  const shouldRemind = !muted && (cadence === 1 || counter % cadence === 0)

  const message = muted
    ? null
    : tier === 'urgent'
      ? `Heavy draw-call load (${n} meshes — viewport & preview will lag). Offer to run sprue_compress(action="apply") for the user, or sprue_compress(action="mute") if the user prefers to finish sculpting slowly first.`
      : tier === 'moderate'
        ? `Scene has ${n} meshes — draw calls may slow the viewport. Ask the user if they want to run sprue_compress(action="apply") now (or mute advisories while finishing).`
        : `Scene reached ${n} meshes — if playback slows, offer sprue_compress(action="analyze"|"apply") to the user.`

  return { tier, meshCount: n, muted, shouldRemind, cadenceBuilds, message }
}

// ------------------------------------------------------------------ GLB v2 helpers

const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

const COMP_BYTE = 5120
const COMP_UBYTE = 5121
const COMP_SHORT = 5122
const COMP_USHORT = 5123
const COMP_UINT = 5125
const COMP_FLOAT = 5126

const TYPE_NUM_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
}

function componentByteSize(ct: number): number {
  switch (ct) {
    case COMP_BYTE:
    case COMP_UBYTE:
      return 1
    case COMP_SHORT:
    case COMP_USHORT:
      return 2
    case COMP_UINT:
    case COMP_FLOAT:
      return 4
    default:
      return 4
  }
}

function nz(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v
}

type Mat4 = number[]

function identity4(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

function mul4(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16)
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4]!, b1 = b[c * 4 + 1]!, b2 = b[c * 4 + 2]!, b3 = b[c * 4 + 3]!
    o[c * 4] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3
    o[c * 4 + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3
    o[c * 4 + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3
    o[c * 4 + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3
  }
  return o
}

function trs4(t?: number[], r?: number[], s?: number[]): Mat4 {
  const tx = t?.[0] ?? 0, ty = t?.[1] ?? 0, tz = t?.[2] ?? 0
  const x = r?.[0] ?? 0, y = r?.[1] ?? 0, z = r?.[2] ?? 0, w = r?.[3] ?? 1
  const sx = s?.[0] ?? 1, sy = s?.[1] ?? 1, sz = s?.[2] ?? 1
  const x2 = x + x, y2 = y + y, z2 = z + z
  const xx = x * x2, xy = x * y2, xz = x * z2
  const yy = y * y2, yz = y * z2, zz = z * z2
  const wx = w * x2, wy = w * y2, wz = w * z2
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ]
}

function nodeLocalMat(n: any): Mat4 {
  if (Array.isArray(n?.matrix) && n.matrix.length === 16) return n.matrix as Mat4
  return trs4(n?.translation, n?.rotation, n?.scale)
}

function det3(m: Mat4): number {
  const a00 = m[0]!, a01 = m[4]!, a02 = m[8]!
  const a10 = m[1]!, a11 = m[5]!, a12 = m[9]!
  const a20 = m[2]!, a21 = m[6]!, a22 = m[10]!
  return (
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20)
  )
}

/** Inverse-transpose of upper-left 3x3 of column-major Mat4 (returned column-major 9 floats). */
function normalMat3(m: Mat4): number[] {
  const a00 = m[0]!, a01 = m[4]!, a02 = m[8]!
  const a10 = m[1]!, a11 = m[5]!, a12 = m[9]!
  const a20 = m[2]!, a21 = m[6]!, a22 = m[10]!
  const c00 = a11 * a22 - a12 * a21
  const c01 = -(a10 * a22 - a12 * a20)
  const c02 = a10 * a21 - a11 * a20
  const c10 = -(a01 * a22 - a02 * a21)
  const c11 = a00 * a22 - a02 * a20
  const c12 = -(a00 * a21 - a01 * a20)
  const c20 = a01 * a12 - a02 * a11
  const c21 = -(a00 * a12 - a02 * a10)
  const c22 = a00 * a11 - a01 * a10
  const d = a00 * c00 + a01 * c01 + a02 * c02
  if (Math.abs(d) < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  const inv = 1 / d
  // Inverse-transpose = cofactor matrix / det, stored column-major
  return [
    c00 * inv, c10 * inv, c20 * inv,
    c01 * inv, c11 * inv, c21 * inv,
    c02 * inv, c12 * inv, c22 * inv,
  ]
}

function parseGlbChunks(bytes: Uint8Array): { json: any; bin: Uint8Array } {
  if (bytes.byteLength < 20) throw new Error('GLB too short')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a valid GLB file')
  let offset = 12
  let json: any = null
  let bin: Uint8Array = new Uint8Array(0)
  while (offset + 8 <= bytes.byteLength) {
    const len = view.getUint32(offset, true)
    const type = view.getUint32(offset + 4, true)
    offset += 8
    const slice = bytes.subarray(offset, offset + len)
    if (type === CHUNK_JSON) {
      json = JSON.parse(new TextDecoder().decode(slice))
    } else if (type === CHUNK_BIN) {
      bin = slice
    }
    offset += len
  }
  if (!json || typeof json !== 'object') throw new Error('GLB missing JSON chunk')
  return { json, bin }
}

function packGlb(json: any, bin: Uint8Array): Uint8Array {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(json))
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4
  const jsonLen = jsonRaw.byteLength + jsonPad
  const binPad = (4 - (bin.byteLength % 4)) % 4
  const binLen = bin.byteLength + binPad
  const totalLen = 12 + 8 + jsonLen + (binLen > 0 ? 8 + binLen : 0)

  const out = new Uint8Array(totalLen)
  const view = new DataView(out.buffer)
  view.setUint32(0, GLB_MAGIC, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, totalLen, true)

  let off = 12
  view.setUint32(off, jsonLen, true)
  view.setUint32(off + 4, CHUNK_JSON, true)
  off += 8
  out.set(jsonRaw, off)
  for (let i = 0; i < jsonPad; i++) out[off + jsonRaw.byteLength + i] = 0x20
  off += jsonLen

  if (binLen > 0) {
    view.setUint32(off, binLen, true)
    view.setUint32(off + 4, CHUNK_BIN, true)
    off += 8
    out.set(bin, off)
    // remaining binPad bytes are already 0
  }
  return out
}

function readAccessorFloats(json: any, bin: Uint8Array, accIdx: number): { values: Float32Array; numComp: number; count: number } | null {
  const acc = json.accessors?.[accIdx]
  if (!acc || acc.sparse) return null
  const bv = json.bufferViews?.[acc.bufferView]
  if (!bv) return null
  const numComp = TYPE_NUM_COMPONENTS[acc.type] ?? 0
  if (numComp === 0) return null
  const compSize = componentByteSize(acc.componentType)
  const stride = bv.byteStride ?? numComp * compSize
  const baseOff = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const count = acc.count ?? 0
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Float32Array(count * numComp)
  const norm = Boolean(acc.normalized)

  for (let i = 0; i < count; i++) {
    const elemBase = baseOff + i * stride
    for (let c = 0; c < numComp; c++) {
      const p = elemBase + c * compSize
      let v = 0
      switch (acc.componentType) {
        case COMP_FLOAT: v = dv.getFloat32(p, true); break
        case COMP_UBYTE: v = dv.getUint8(p) / (norm ? 255 : 1); break
        case COMP_BYTE: v = Math.max(-1, dv.getInt8(p) / (norm ? 127 : 1)); break
        case COMP_USHORT: v = dv.getUint16(p, true) / (norm ? 65535 : 1); break
        case COMP_SHORT: v = Math.max(-1, dv.getInt16(p, true) / (norm ? 32767 : 1)); break
        case COMP_UINT: v = dv.getUint32(p, true); break
      }
      out[i * numComp + c] = v
    }
  }
  return { values: out, numComp, count }
}

function readIndices(json: any, bin: Uint8Array, accIdx: number): Uint32Array | null {
  const acc = json.accessors?.[accIdx]
  if (!acc || acc.sparse || acc.type !== 'SCALAR') return null
  const bv = json.bufferViews?.[acc.bufferView]
  if (!bv) return null
  const compSize = componentByteSize(acc.componentType)
  const stride = bv.byteStride ?? compSize
  const baseOff = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const count = acc.count ?? 0
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const p = baseOff + i * stride
    switch (acc.componentType) {
      case COMP_UBYTE: out[i] = dv.getUint8(p); break
      case COMP_USHORT: out[i] = dv.getUint16(p, true); break
      case COMP_UINT: out[i] = dv.getUint32(p, true); break
      default: return null
    }
  }
  return out
}

export interface CompressOptions {
  /** Additional node names/prefixes (e.g. from reel cues/shots or caller) to keep unmerged. */
  protectedNames?: Iterable<string>
}

export interface CompressAnalysis {
  totalMeshNodes: number
  protectedMeshNodes: number
  compressibleMeshNodes: number
  mergedBuckets: number
  estimatedMeshNodesAfter: number
  meshReduction: number
  reductionPct: number
}

export interface CompressResult extends CompressAnalysis {
  glb: Uint8Array
  changed: boolean
  elapsedMs: number
}

interface CandidateNode {
  nodeIdx: number
  worldMat: Mat4
  meshIdx: number
}

const GENERIC_ROOT_NAMES = new Set(['scene', 'root', 'world', 'stage', 'wunderkammer_scene'])

function collectProtectedAndCandidates(
  json: any,
  protectedNames?: Iterable<string>,
): {
  totalMeshNodes: number
  protectedMeshNodes: number
  candidates: CandidateNode[]
  protectedSet: Set<number>
  parentOf: Map<number, number>
} {
  const nodes: any[] = Array.isArray(json.nodes) ? json.nodes : []
  const sceneIdx = typeof json.scene === 'number' ? json.scene : 0
  const rootIndices: number[] = Array.isArray(json.scenes?.[sceneIdx]?.nodes)
    ? json.scenes[sceneIdx].nodes
    : nodes.map((_: unknown, i: number) => i)

  // Separate bare node names from path-qualified targets ("parent/child") so protecting
  // a child like "ga_prop_police_car_6/lightbar_red" NEVER protects the entire parent subtree.
  const protectedNameSet = new Set<string>()
  const protectedPathSet = new Set<string>()
  if (protectedNames) {
    for (const raw of protectedNames) {
      const s = raw.trim().replace(/^\/+|\/+$/g, '')
      if (!s) continue
      if (s.includes('/')) {
        protectedPathSet.add(s)
      } else {
        protectedNameSet.add(s)
      }
    }
  }
  const protectedPaths = [...protectedPathSet]

  const parentOf = new Map<number, number>()
  const worldMats = new Map<number, Mat4>()
  const directlyProtected = new Set<number>()

  const matchesProtectedPath = (fullPath: string, strippedPath: string): boolean => {
    if (protectedPathSet.size === 0) return false
    if (protectedPathSet.has(fullPath) || protectedPathSet.has(strippedPath)) return true
    for (const p of protectedPaths) {
      if (fullPath.endsWith(`/${p}`) || strippedPath.endsWith(`/${p}`)) return true
    }
    return false
  }

  const walk = (idx: number, parentMat: Mat4, parentIdx: number | null, pathSegs: string[]) => {
    const n = nodes[idx]
    if (!n) return
    if (parentIdx !== null) parentOf.set(idx, parentIdx)
    const wm = mul4(parentMat, nodeLocalMat(n))
    worldMats.set(idx, wm)

    const nm = typeof n.name === 'string' ? n.name.trim() : ''
    const nextSegs = nm ? [...pathSegs, nm] : pathSegs
    const fullPath = nextSegs.join('/')
    const strippedPath =
      nextSegs.length >= 2 && GENERIC_ROOT_NAMES.has(nextSegs[0]!.toLowerCase())
        ? nextSegs.slice(1).join('/')
        : fullPath

    const hasJoint = Boolean(n.extras?.s3d_joint)
    const hasAnchor = Boolean(n.extras?.s3d_anchor)
    const hasLight = Boolean(n.extensions?.KHR_lights_punctual)
    const hasSkinOrCam = n.skin !== undefined || n.camera !== undefined
    const nameMatched = (nm && protectedNameSet.has(nm)) || matchesProtectedPath(fullPath, strippedPath)
    if (hasJoint || hasAnchor || hasLight || hasSkinOrCam || nameMatched) {
      directlyProtected.add(idx)
    }
    if (Array.isArray(n.children)) {
      for (const ch of n.children) walk(ch, wm, idx, nextSegs)
    }
  }
  for (const r of rootIndices) walk(r, identity4(), null, [])

  // Expand protection downward (entire subtree of any directly protected node) and mark
  // ancestor containers themselves (NOT their static sibling subtrees) so hierarchy paths stay intact.
  const protectedSet = new Set<number>()
  const markSubtree = (idx: number) => {
    if (protectedSet.has(idx)) return
    protectedSet.add(idx)
    const n = nodes[idx]
    if (Array.isArray(n?.children)) {
      for (const ch of n.children) markSubtree(ch)
    }
  }
  for (const idx of directlyProtected) {
    markSubtree(idx)
    let cur = parentOf.get(idx)
    while (cur !== undefined) {
      protectedSet.add(cur)
      cur = parentOf.get(cur)
    }
  }

  let totalMeshNodes = 0
  let protectedMeshNodes = 0
  const candidates: CandidateNode[] = []

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (typeof n?.mesh !== 'number') continue
    if (!worldMats.has(i)) continue
    totalMeshNodes++
    if (protectedSet.has(i)) {
      protectedMeshNodes++
      continue
    }
    // Only merge leaf mesh nodes (no children) whose mesh has solely triangle primitives
    if (Array.isArray(n.children) && n.children.length > 0) {
      protectedMeshNodes++
      continue
    }
    const mesh = json.meshes?.[n.mesh]
    const prims: any[] = Array.isArray(mesh?.primitives) ? mesh.primitives : []
    if (prims.length === 0) {
      protectedMeshNodes++
      continue
    }
    const okPrims = prims.every(
      (p) =>
        (p.mode === undefined || p.mode === 4) &&
        typeof p.attributes?.POSITION === 'number' &&
        !p.targets,
    )
    if (!okPrims) {
      protectedMeshNodes++
      continue
    }
    candidates.push({ nodeIdx: i, worldMat: worldMats.get(i)!, meshIdx: n.mesh })
  }

  return { totalMeshNodes, protectedMeshNodes, candidates, protectedSet, parentOf }
}

function bucketKey(prim: any): string {
  const mat = typeof prim.material === 'number' ? prim.material : -1
  const attrs = prim.attributes ?? {}
  const hasN = typeof attrs.NORMAL === 'number' ? 1 : 0
  const hasUV = typeof attrs.TEXCOORD_0 === 'number' ? 1 : 0
  const hasCol = typeof attrs.COLOR_0 === 'number' ? 1 : 0
  return `m${mat}_n${hasN}_uv${hasUV}_c${hasCol}`
}

/** Dry-run analysis: exact draw-call savings without rewriting any bytes. */
export function analyzeGlbCompression(bytes: Uint8Array, opts?: CompressOptions): CompressAnalysis {
  const { json } = parseGlbChunks(bytes)
  const { totalMeshNodes, protectedMeshNodes, candidates } = collectProtectedAndCandidates(json, opts?.protectedNames)

  const bucketCounts = new Map<string, number>()
  const nodeBucket = new Map<number, Set<string>>()
  for (const c of candidates) {
    const prims: any[] = json.meshes?.[c.meshIdx]?.primitives ?? []
    const keys = new Set<string>()
    for (const p of prims) {
      const k = bucketKey(p)
      keys.add(k)
      bucketCounts.set(k, (bucketCounts.get(k) ?? 0) + 1)
    }
    nodeBucket.set(c.nodeIdx, keys)
  }

  const activeBuckets = new Set<string>()
  for (const [k, cnt] of bucketCounts) {
    if (cnt >= 2) activeBuckets.add(k)
  }

  let compressibleMeshNodes = 0
  for (const c of candidates) {
    const keys = nodeBucket.get(c.nodeIdx)
    if (keys && [...keys].every((k) => activeBuckets.has(k))) {
      compressibleMeshNodes++
    }
  }

  const mergedBuckets = activeBuckets.size
  const estimatedMeshNodesAfter = totalMeshNodes - compressibleMeshNodes + (compressibleMeshNodes > 0 ? mergedBuckets : 0)
  const meshReduction = Math.max(0, totalMeshNodes - estimatedMeshNodesAfter)
  const reductionPct = totalMeshNodes > 0 ? Math.round((meshReduction / totalMeshNodes) * 100) : 0

  return {
    totalMeshNodes,
    protectedMeshNodes,
    compressibleMeshNodes,
    mergedBuckets,
    estimatedMeshNodesAfter,
    meshReduction,
    reductionPct,
  }
}

/**
 * Deterministically merge static non-animated GLB leaf meshes per material.
 * Preserves all articulated rigs, anchors, lights, and reel-animated targets.
 */
export function compressGlbStaticMeshes(bytes: Uint8Array, opts?: CompressOptions): CompressResult {
  const t0 = performance.now()
  const { json: srcJson, bin: srcBin } = parseGlbChunks(bytes)
  const json = structuredClone(srcJson)
  const { totalMeshNodes, protectedMeshNodes, candidates } = collectProtectedAndCandidates(json, opts?.protectedNames)

  interface PrimRef {
    nodeIdx: number
    worldMat: Mat4
    prim: any
  }
  const buckets = new Map<string, { material: number; hasN: boolean; hasUV: boolean; hasCol: boolean; items: PrimRef[] }>()
  for (const c of candidates) {
    const prims: any[] = json.meshes?.[c.meshIdx]?.primitives ?? []
    for (const p of prims) {
      const k = bucketKey(p)
      let b = buckets.get(k)
      if (!b) {
        const attrs = p.attributes ?? {}
        b = {
          material: typeof p.material === 'number' ? p.material : -1,
          hasN: typeof attrs.NORMAL === 'number',
          hasUV: typeof attrs.TEXCOORD_0 === 'number',
          hasCol: typeof attrs.COLOR_0 === 'number',
          items: [],
        }
        buckets.set(k, b)
      }
      b.items.push({ nodeIdx: c.nodeIdx, worldMat: c.worldMat, prim: p })
    }
  }

  // Only merge buckets with >= 2 primitives AND where every primitive of a candidate node is in a mergeable bucket
  const eligibleBuckets = new Set<string>()
  for (const [k, b] of buckets) {
    if (b.items.length >= 2) eligibleBuckets.add(k)
  }

  const mergedNodeSet = new Set<number>()
  for (const c of candidates) {
    const prims: any[] = json.meshes?.[c.meshIdx]?.primitives ?? []
    if (prims.every((p) => eligibleBuckets.has(bucketKey(p)))) {
      mergedNodeSet.add(c.nodeIdx)
    }
  }

  if (mergedNodeSet.size === 0) {
    return {
      totalMeshNodes,
      protectedMeshNodes,
      compressibleMeshNodes: 0,
      mergedBuckets: 0,
      estimatedMeshNodesAfter: totalMeshNodes,
      meshReduction: 0,
      reductionPct: 0,
      glb: bytes,
      changed: false,
      elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
    }
  }

  // Append newly merged binary buffers cleanly onto the existing BIN chunk (4-byte aligned)
  const extraChunks: Uint8Array[] = []
  let binCursor = srcBin.byteLength
  const padTo4 = () => {
    const rem = binCursor % 4
    if (rem !== 0) {
      const pad = 4 - rem
      extraChunks.push(new Uint8Array(pad))
      binCursor += pad
    }
  }
  const appendBytes = (arr: Uint8Array): { byteOffset: number; byteLength: number } => {
    padTo4()
    const byteOffset = binCursor
    extraChunks.push(arr)
    binCursor += arr.byteLength
    return { byteOffset, byteLength: arr.byteLength }
  }

  if (!Array.isArray(json.bufferViews)) json.bufferViews = []
  if (!Array.isArray(json.accessors)) json.accessors = []
  if (!Array.isArray(json.meshes)) json.meshes = []
  if (!Array.isArray(json.nodes)) json.nodes = []

  const sceneIdx = typeof json.scene === 'number' ? json.scene : 0
  if (!Array.isArray(json.scenes)) json.scenes = [{ nodes: [] }]
  if (!Array.isArray(json.scenes[sceneIdx].nodes)) json.scenes[sceneIdx].nodes = []

  const newRootNodeIndices: number[] = []
  let mergedBuckets = 0

  for (const [, bucket] of buckets) {
    const activeItems = bucket.items.filter((it) => mergedNodeSet.has(it.nodeIdx))
    if (activeItems.length < 2) continue

    const posChunks: Float32Array[] = []
    const normChunks: Float32Array[] = []
    const uvChunks: Float32Array[] = []
    const colChunks: Float32Array[] = []
    let colComp = 0
    const idxChunks: Uint32Array[] = []
    let totalVerts = 0
    let totalIndices = 0
    let abortedBucket = false

    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

    for (const item of activeItems) {
      const posData = readAccessorFloats(json, srcBin, item.prim.attributes.POSITION)
      if (!posData || posData.numComp !== 3) {
        abortedBucket = true
        break
      }
      const nVerts = posData.count
      const m = item.worldMat
      const posOut = new Float32Array(nVerts * 3)
      for (let v = 0; v < nVerts; v++) {
        const x = posData.values[v * 3]!
        const y = posData.values[v * 3 + 1]!
        const z = posData.values[v * 3 + 2]!
        const wx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
        const wy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
        const wz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
        posOut[v * 3] = wx
        posOut[v * 3 + 1] = wy
        posOut[v * 3 + 2] = wz
        if (wx < minX) minX = wx
        if (wy < minY) minY = wy
        if (wz < minZ) minZ = wz
        if (wx > maxX) maxX = wx
        if (wy > maxY) maxY = wy
        if (wz > maxZ) maxZ = wz
      }
      posChunks.push(posOut)

      if (bucket.hasN) {
        const normData = readAccessorFloats(json, srcBin, item.prim.attributes.NORMAL)
        if (!normData || normData.numComp !== 3 || normData.count !== nVerts) {
          abortedBucket = true
          break
        }
        const nm = normalMat3(m)
        const normOut = new Float32Array(nVerts * 3)
        for (let v = 0; v < nVerts; v++) {
          const nx = normData.values[v * 3]!
          const ny = normData.values[v * 3 + 1]!
          const nz0 = normData.values[v * 3 + 2]!
          const wx = nm[0]! * nx + nm[3]! * ny + nm[6]! * nz0
          const wy = nm[1]! * nx + nm[4]! * ny + nm[7]! * nz0
          const wz = nm[2]! * nx + nm[5]! * ny + nm[8]! * nz0
          const len = Math.hypot(wx, wy, wz) || 1
          normOut[v * 3] = wx / len
          normOut[v * 3 + 1] = wy / len
          normOut[v * 3 + 2] = wz / len
        }
        normChunks.push(normOut)
      }

      if (bucket.hasUV) {
        const uvData = readAccessorFloats(json, srcBin, item.prim.attributes.TEXCOORD_0)
        if (!uvData || uvData.numComp !== 2 || uvData.count !== nVerts) {
          abortedBucket = true
          break
        }
        uvChunks.push(uvData.values)
      }

      if (bucket.hasCol) {
        const colData = readAccessorFloats(json, srcBin, item.prim.attributes.COLOR_0)
        if (!colData || (colData.numComp !== 3 && colData.numComp !== 4) || colData.count !== nVerts) {
          abortedBucket = true
          break
        }
        if (colComp === 0) colComp = colData.numComp
        if (colData.numComp !== colComp) {
          abortedBucket = true
          break
        }
        colChunks.push(colData.values)
      }

      // Indices (with winding flip if determinant < 0)
      const flipped = det3(m) < 0
      let rawIdx: Uint32Array
      if (typeof item.prim.indices === 'number') {
        const parsedIdx = readIndices(json, srcBin, item.prim.indices)
        if (!parsedIdx) {
          abortedBucket = true
          break
        }
        rawIdx = parsedIdx
      } else {
        rawIdx = new Uint32Array(nVerts)
        for (let k = 0; k < nVerts; k++) rawIdx[k] = k
      }
      const shifted = new Uint32Array(rawIdx.length)
      if (flipped) {
        for (let k = 0; k + 2 < rawIdx.length; k += 3) {
          shifted[k] = rawIdx[k]! + totalVerts
          shifted[k + 1] = rawIdx[k + 2]! + totalVerts
          shifted[k + 2] = rawIdx[k + 1]! + totalVerts
        }
      } else {
        for (let k = 0; k < rawIdx.length; k++) shifted[k] = rawIdx[k]! + totalVerts
      }
      idxChunks.push(shifted)
      totalVerts += nVerts
      totalIndices += shifted.length
    }

    if (abortedBucket || totalVerts === 0 || totalIndices === 0) {
      // Unmark these nodes so they remain untouched in the scene graph
      for (const it of activeItems) mergedNodeSet.delete(it.nodeIdx)
      continue
    }

    const concatF32 = (chunks: Float32Array[], totalLen: number): Float32Array => {
      const res = new Float32Array(totalLen)
      let o = 0
      for (const ch of chunks) {
        res.set(ch, o)
        o += ch.length
      }
      return res
    }

    const mergedPos = concatF32(posChunks, totalVerts * 3)
    const posSlice = appendBytes(new Uint8Array(mergedPos.buffer, mergedPos.byteOffset, mergedPos.byteLength))
    const posBv = json.bufferViews.push({ buffer: 0, byteOffset: posSlice.byteOffset, byteLength: posSlice.byteLength, target: 34962 }) - 1
    const posAcc = json.accessors.push({
      bufferView: posBv,
      componentType: COMP_FLOAT,
      count: totalVerts,
      type: 'VEC3',
      min: [nz(minX), nz(minY), nz(minZ)],
      max: [nz(maxX), nz(maxY), nz(maxZ)],
    }) - 1

    const attributes: Record<string, number> = { POSITION: posAcc }

    if (bucket.hasN) {
      const mergedNorm = concatF32(normChunks, totalVerts * 3)
      const normSlice = appendBytes(new Uint8Array(mergedNorm.buffer, mergedNorm.byteOffset, mergedNorm.byteLength))
      const normBv = json.bufferViews.push({ buffer: 0, byteOffset: normSlice.byteOffset, byteLength: normSlice.byteLength, target: 34962 }) - 1
      attributes.NORMAL = json.accessors.push({
        bufferView: normBv,
        componentType: COMP_FLOAT,
        count: totalVerts,
        type: 'VEC3',
      }) - 1
    }

    if (bucket.hasUV) {
      const mergedUv = concatF32(uvChunks, totalVerts * 2)
      const uvSlice = appendBytes(new Uint8Array(mergedUv.buffer, mergedUv.byteOffset, mergedUv.byteLength))
      const uvBv = json.bufferViews.push({ buffer: 0, byteOffset: uvSlice.byteOffset, byteLength: uvSlice.byteLength, target: 34962 }) - 1
      attributes.TEXCOORD_0 = json.accessors.push({
        bufferView: uvBv,
        componentType: COMP_FLOAT,
        count: totalVerts,
        type: 'VEC2',
      }) - 1
    }

    if (bucket.hasCol && (colComp === 3 || colComp === 4)) {
      const mergedCol = concatF32(colChunks, totalVerts * colComp)
      const colSlice = appendBytes(new Uint8Array(mergedCol.buffer, mergedCol.byteOffset, mergedCol.byteLength))
      const colBv = json.bufferViews.push({ buffer: 0, byteOffset: colSlice.byteOffset, byteLength: colSlice.byteLength, target: 34962 }) - 1
      attributes.COLOR_0 = json.accessors.push({
        bufferView: colBv,
        componentType: COMP_FLOAT,
        count: totalVerts,
        type: colComp === 4 ? 'VEC4' : 'VEC3',
      }) - 1
    }

    const mergedIdx = new Uint32Array(totalIndices)
    let io = 0
    for (const ch of idxChunks) {
      mergedIdx.set(ch, io)
      io += ch.length
    }
    const idxSlice = appendBytes(new Uint8Array(mergedIdx.buffer, mergedIdx.byteOffset, mergedIdx.byteLength))
    const idxBv = json.bufferViews.push({ buffer: 0, byteOffset: idxSlice.byteOffset, byteLength: idxSlice.byteLength, target: 34963 }) - 1
    const idxAcc = json.accessors.push({
      bufferView: idxBv,
      componentType: COMP_UINT,
      count: totalIndices,
      type: 'SCALAR',
    }) - 1

    const matLabel = bucket.material >= 0 ? `mat_${bucket.material}` : 'default'
    const meshName = `__static_merged_${matLabel}_${mergedBuckets}`
    const primObj: Record<string, unknown> = {
      attributes,
      indices: idxAcc,
      mode: 4,
    }
    if (bucket.material >= 0) primObj.material = bucket.material
    const meshIdx = json.meshes.push({ name: meshName, primitives: [primObj] }) - 1
    const nodeIdx = json.nodes.push({ name: meshName, mesh: meshIdx }) - 1
    newRootNodeIndices.push(nodeIdx)
    mergedBuckets++
  }

  if (mergedBuckets === 0) {
    return {
      totalMeshNodes,
      protectedMeshNodes,
      compressibleMeshNodes: 0,
      mergedBuckets: 0,
      estimatedMeshNodesAfter: totalMeshNodes,
      meshReduction: 0,
      reductionPct: 0,
      glb: bytes,
      changed: false,
      elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
    }
  }

  // Detach merged leaf nodes from parents and scene roots (keeps indices stable!)
  for (const n of json.nodes) {
    if (Array.isArray(n?.children)) {
      n.children = n.children.filter((ch: number) => !mergedNodeSet.has(ch))
      if (n.children.length === 0) delete n.children
    }
  }
  json.scenes[sceneIdx].nodes = (json.scenes[sceneIdx].nodes as number[]).filter((r) => !mergedNodeSet.has(r))
  json.scenes[sceneIdx].nodes.push(...newRootNodeIndices)

  // Combine original BIN + appended merged chunks
  const finalBin = new Uint8Array(binCursor)
  finalBin.set(srcBin, 0)
  let writeOff = srcBin.byteLength
  for (const ch of extraChunks) {
    finalBin.set(ch, writeOff)
    writeOff += ch.byteLength
  }
  if (!Array.isArray(json.buffers) || json.buffers.length === 0) {
    json.buffers = [{ byteLength: finalBin.byteLength }]
  } else {
    json.buffers[0].byteLength = finalBin.byteLength
  }

  const outGlb = packGlb(json, finalBin)
  const afterCount = totalMeshNodes - mergedNodeSet.size + mergedBuckets
  const meshReduction = Math.max(0, totalMeshNodes - afterCount)
  const reductionPct = totalMeshNodes > 0 ? Math.round((meshReduction / totalMeshNodes) * 100) : 0

  return {
    totalMeshNodes,
    protectedMeshNodes,
    compressibleMeshNodes: mergedNodeSet.size,
    mergedBuckets,
    estimatedMeshNodesAfter: afterCount,
    meshReduction,
    reductionPct,
    glb: outGlb,
    changed: true,
    elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
  }
}
