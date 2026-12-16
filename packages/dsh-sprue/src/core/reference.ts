/**
 * Click-to-Reference formatting — pure, testable, zero I/O.
 *
 * The viewer stage is glTF (y-up); programs and sand3d are z-up mm. The
 * AXIS LAW (glTF(x,y,z) ↔ sand3d(x, −z, y)) applies here too: a click
 * reference must be reported in SAND3D convention so the agent can paste it
 * straight into program.py coordinates.
 *
 * MVP (handover L37): click a part/face in the viewer → compact geometric
 * reference like `@part:base @face:+Z(z=20mm)` lands in the chat composer.
 */

export type AxisLabel = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z'

export interface PartReferenceClick {
  partName: string | null
  /** World-space hit point, glTF convention (y-up). */
  pointGltf: [number, number, number]
  /** Face normal at the hit, glTF convention (y-up). */
  normalGltf: [number, number, number]
}

export interface BboxMm {
  min: [number, number, number]
  max: [number, number, number]
}

/** glTF (y-up) → sand3d (z-up): identical mapping to gltfBoxToSand3dMm. */
export function toSand3d(v: [number, number, number]): [number, number, number] {
  // `v[2] === 0 ? 0 : -v[2]` normalizes −0 so readouts stay clean.
  return [v[0], v[2] === 0 ? 0 : -v[2], v[1]]
}

/** Dominant axis of a normal; ties resolve toward +X, then +Y, then +Z. */
export function faceAxisLabel(normal: [number, number, number]): AxisLabel {
  const [x, y, z] = normal
  const ax = Math.abs(x)
  const ay = Math.abs(y)
  const az = Math.abs(z)
  if (ax >= ay && ax >= az) return x >= 0 ? '+X' : '-X'
  if (ay >= az) return y >= 0 ? '+Y' : '-Y'
  return z >= 0 ? '+Z' : '-Z'
}

const AXIS_INDEX: Record<AxisLabel, number> = {
  '+X': 0,
  '-X': 0,
  '+Y': 1,
  '-Y': 1,
  '+Z': 2,
  '-Z': 2,
}

/**
 * Compact co-editing reference for the composer, e.g.
 * `@part:base @face:+Z(z=20mm)` — integer mm, sand3d (z-up) convention.
 * Returns null when there is no named part to reference.
 */
export function formatPartReference(click: PartReferenceClick): string | null {
  if (!click.partName) return null
  const p = toSand3d(click.pointGltf)
  const n = toSand3d(click.normalGltf)
  const label = faceAxisLabel(n)
  const coord = Math.round(p[AXIS_INDEX[label]])
  return `@part:${click.partName} @face:${label}(${label[1].toLowerCase()}=${coord}mm)`
}

// NOTE (review H2, 2026-12-16): `scaleGltfPointToMm` was removed here. The
// viewer stage is now uniformly millimetres — `loadGlb()` normalises the
// metric GLB with `scale.setScalar(MM_PER_M)` (see core/stage.ts), so
// raycast hit points are already mm for both GLB and STL and no per-kind
// rescaling is needed (or safe: a leftover call would double-scale).

/**
 * Pure M8a helper: collect the crease-bounded face cluster containing
 * `seedTri` via BFS over vertex-adjacent triangles, clamped by step dihedral
 * angle (`maxAngleDeg`, default 50° — matching sand3d's `smooth(angle=...)`).
 *
 * Uses quantized vertex positions so it works identically on both indexed and
 * split-vertex (non-indexed) glTF meshes exported by Blender.
 */
export function collectCoplanarFaceTriangles(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  seedTri: number,
  opts?: { maxAngleDeg?: number; maxTriangles?: number },
): number[] {
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9)
  if (triCount <= 0 || seedTri < 0 || seedTri >= triCount) return []

  const maxAngleDeg = opts?.maxAngleDeg ?? 50
  const maxTriangles = opts?.maxTriangles ?? 2000
  const cosLimit = Math.cos((maxAngleDeg * Math.PI) / 180)

  const vIdx = (tri: number, corner: number): number =>
    indices ? Number(indices[tri * 3 + corner]!) : tri * 3 + corner

  // Per-triangle unit normals (nx, ny, nz) + quantized vertex adjacency map.
  const normals = new Float32Array(triCount * 3)
  const vertToTris = new Map<string, number[]>()

  const q = (v: number): number => Math.round(v * 1e4)

  for (let t = 0; t < triCount; t++) {
    const i0 = vIdx(t, 0) * 3
    const i1 = vIdx(t, 1) * 3
    const i2 = vIdx(t, 2) * 3
    const ax = Number(positions[i0]!), ay = Number(positions[i0 + 1]!), az = Number(positions[i0 + 2]!)
    const bx = Number(positions[i1]!), by = Number(positions[i1 + 1]!), bz = Number(positions[i1 + 2]!)
    const cx = Number(positions[i2]!), cy = Number(positions[i2 + 1]!), cz = Number(positions[i2 + 2]!)

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    let nx = e1y * e2z - e1z * e2y
    let ny = e1z * e2x - e1x * e2z
    let nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz)
    if (len > 1e-12) {
      nx /= len
      ny /= len
      nz /= len
    }
    normals[t * 3] = nx
    normals[t * 3 + 1] = ny
    normals[t * 3 + 2] = nz

    for (const [vx, vy, vz] of [
      [ax, ay, az],
      [bx, by, bz],
      [cx, cy, cz],
    ] as const) {
      const key = `${q(vx)},${q(vy)},${q(vz)}`
      let list = vertToTris.get(key)
      if (!list) {
        list = []
        vertToTris.set(key, list)
      }
      list.push(t)
    }
  }

  const visited = new Uint8Array(triCount)
  const queue: number[] = [seedTri]
  visited[seedTri] = 1
  const out: number[] = []

  for (let head = 0; head < queue.length && out.length < maxTriangles; head++) {
    const curr = queue[head]!
    out.push(curr)
    const cnx = normals[curr * 3]!
    const cny = normals[curr * 3 + 1]!
    const cnz = normals[curr * 3 + 2]!

    for (let corner = 0; corner < 3; corner++) {
      const vi = vIdx(curr, corner) * 3
      const key = `${q(Number(positions[vi]!))},${q(Number(positions[vi + 1]!))},${q(Number(positions[vi + 2]!))}`
      const neighbors = vertToTris.get(key)
      if (!neighbors) continue
      for (const nb of neighbors) {
        if (visited[nb]) continue
        const dot = cnx * normals[nb * 3]! + cny * normals[nb * 3 + 1]! + cnz * normals[nb * 3 + 2]!
        if (dot >= cosLimit) {
          visited[nb] = 1
          queue.push(nb)
        }
      }
    }
  }

  return out
}

function fmtMm(v: number): string {
  const r = Math.round(v * 10) / 10
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

/** `60 × 40 × 16 mm` readout from a sand3d (z-up) bbox; null when absent. */
export function bboxReadout(totalBboxMm?: BboxMm | null): string | null {
  if (!totalBboxMm) return null
  const { min, max } = totalBboxMm
  const w = max[0] - min[0]
  const d = max[1] - min[1]
  const h = max[2] - min[2]
  return `${fmtMm(w)} × ${fmtMm(d)} × ${fmtMm(h)} mm`
}