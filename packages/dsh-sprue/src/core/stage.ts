/**
 * dsh-sprue stage units — the viewer's mm contract (review H2, 2026-12-16).
 *
 * Unit laws:
 * - `program.py` authors in MILLIMETRES (sand3d units).
 * - glTF/GLB files are METRES by spec — sand3d writes `asset.glb` metric.
 * - STL/OBJ exports are MILLIMETRES (slicer convention; see H1 in
 *   sidecar/export-mesh.py — the GLB→STL/OBJ path scales ×MM_PER_M).
 * - The Three.js stage is MILLIMETRES everywhere: `loadGlb()` normalises the
 *   parsed GLB with `scale.setScalar(MM_PER_M)` so framing, the floor grid,
 *   the Slice-B dolly clamps and pick reporting all agree on one unit.
 *
 * These helpers are the pure half of that contract (no three.js), exported so
 * the client stays thin and the maths is testable headlessly.
 */

/** glTF metres → stage millimetres. */
export const MM_PER_M = 1000

export interface StageFrame {
  /** Largest model dimension, mm (floored — see below). */
  maxDim: number
  /** Framing distance, mm: fits maxDim in the vertical FOV with 1.7× margin. */
  distance: number
  /** Dolly floor, mm: never closer than 3% of the model, never below 10 mm. */
  minDistance: number
  /** Dolly ceiling, mm: 12× the framing distance (Slice B). */
  maxDistance: number
  /** Camera near plane, mm. */
  near: number
  /** Camera far plane, mm. */
  far: number
}

/**
 * Pure camera-framing maths for a MILLIMETRE-sized stage bbox.
 *
 * H2 regression guard: the 10 floor is 10 MILLIMETRES. Before the fix the
 * stage held metre-valued GLBs, so a 0.06 m bracket hit the floor as if it
 * were 10 metres tall — framed ~20.5 m away with zoom locked beyond 10 m.
 * With `loadGlb()` normalising to mm, real scenes (60 mm plate → 12 m
 * forest) all frame honestly; tiny parts clamp at 10 mm, not 10 m.
 */
export function stageFrameMetrics(size: [number, number, number], fovDeg: number): StageFrame {
  const maxDim = Math.max(size[0], size[1], size[2], 10)
  const distance = (maxDim / (2 * Math.tan((fovDeg * Math.PI) / 360))) * 1.7
  return {
    maxDim,
    distance,
    minDistance: Math.max(maxDim * 0.03, 10),
    maxDistance: distance * 12,
    near: Math.max(distance / 100, 0.1),
    far: distance * 20,
  }
}

export interface StageGrid {
  /** Overall grid extent, mm (rounded up to whole 5×cell blocks, min 10×cell). */
  size: number
  /** GridHelper divisions — always bounded in [10, 100] across all scales. */
  divisions: number
  /** Adaptive power-of-10 decade cell size, mm (10, 100, 1000, 10000, ...). */
  cell: number
}

/**
 * Pure floor-grid maths for a MILLIMETRE-sized stage bbox: adaptive power-of-10
 * decade cells (`10`, `100`, `1000`, `10000`, `100000`, `1000000` mm, …) so
 * `divisions` stays bounded in `[10, 100]` from tiny parts (60 mm → 10 mm cells)
 * through rooms (10 m → 1 m cells) to km-scale terrains (10 km → 1 km cells),
 * preventing multi-million-vertex WebGL GridHelper allocations.
 */
export function stageGridMetrics(size: [number, number, number]): StageGrid {
  const maxDim = Math.max(size[0], size[2], 10)
  const target = maxDim * 1.6
  let cell = 10
  while (Math.ceil(target / (cell * 5)) * 5 > 100) {
    cell *= 10
  }
  const block = cell * 5
  const extent = Math.max(Math.ceil(target / block) * block, cell * 10)
  const divisions = Math.round(extent / cell)
  return { size: extent, divisions, cell }
}

/**
 * Normalize glTF KHR_lights_punctual DirectionalLight intensity (authored in
 * raw `lux` by sand3d) into Three.js ACESFilmicToneMapping viewer space.
 * Studio-range values (<= 6) pass through gently; raw physical noon lux
 * (e.g. 70 or 100_000) is logarithmically compressed into [3.0, 5.0] so
 * surfaces never clip to flat white.
 */
export function normalizeGltfDirectionalIntensity(rawLux: number): number {
  if (!Number.isFinite(rawLux) || rawLux <= 0) return 0
  if (rawLux <= 6) return Math.min(rawLux, 4.5)
  return Math.min(5.0, 3.0 + Math.log10(rawLux / 6 + 1) * 0.6)
}

/**
 * Rescale glTF PointLight / SpotLight candela intensity for the mm stage:
 * `loadGlb()` scales the metric glTF scene by `MM_PER_M` (1000×), so inverse-
 * square (`decay = 2`) attenuation drops by `MM_PER_M²` (1e6×) unless
 * intensity is scaled by the same factor.
 */
export function normalizeGltfPointIntensityForMmStage(rawCandela: number): number {
  if (!Number.isFinite(rawCandela) || rawCandela <= 0) return 0
  return rawCandela * MM_PER_M * MM_PER_M
}

export interface StageShadowFrustum {
  halfExtent: number
  near: number
  far: number
  bias: number
  normalBias: number
}

/**
 * Pure orthographic shadow-camera frustum metrics for a MILLIMETRE-sized stage
 * bbox. Keeps shadow resolution tight around the model and scales normalBias
 * with scene diagonal so 60 mm parts and 100 m dioramas both stay acne-free.
 */
export function stageShadowFrustum(size: [number, number, number]): StageShadowFrustum {
  const diag = Math.max(Math.hypot(size[0], size[1], size[2]), 10)
  return {
    halfExtent: Math.max(diag * 0.65, 25),
    near: Math.max(diag * 0.05, 1),
    far: Math.max(diag * 4.5, 200),
    bias: -0.0003,
    normalBias: Math.max(diag * 0.0015, 0.2),
  }
}