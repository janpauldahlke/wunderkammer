/**
 * dsh-plinth pure deterministic scatter engine (z-up mm).
 * Zero randomness leakage: Mulberry32 seeded PRNG yields identical coordinates
 * across runs for content-addressed build-cache hits.
 */

export type ScatterPattern = 'grid' | 'ring' | 'vogel-spiral' | 'poisson' | 'line'

export interface ScatterPlacement {
  x: number
  y: number
  z: number
  rz: number
  scale: number
}

export interface ScatterRequest {
  pattern: ScatterPattern
  count: number
  centerX?: number
  centerY?: number
  z?: number
  /** Outer radius in mm (ring / vogel-spiral / poisson) or span width in mm (grid / line). */
  radiusMm?: number
  /** Secondary span depth in mm (grid); defaults to radiusMm * 2. */
  depthMm?: number
  /** Minimum distance between placements in mm (poisson). */
  minSpacingMm?: number
  /** Optional exclusion radius around center (e.g. plaza clearance). */
  excludeCenterRadiusMm?: number
  /** Seed for deterministic jitter / rotation / scale. */
  seed?: number
  /** Randomize yaw rotation (0..360 deg). */
  randomYaw?: boolean
  /** Scale range [min, max]; defaults to [1, 1]. */
  scaleRange?: [number, number]
}

const GOLDEN_ANGLE_RAD = (137.50776405003785 * Math.PI) / 180

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function round1(n: number): number {
  const v = Math.round(n * 10) / 10
  return v === 0 ? 0 : v
}

export function generateScatter(req: ScatterRequest): ScatterPlacement[] {
  const count = Math.max(1, Math.min(500, Math.trunc(req.count)))
  const cx = req.centerX ?? 0
  const cy = req.centerY ?? 0
  const z = req.z ?? 0
  const radius = Math.max(100, req.radiusMm ?? 10_000)
  const excludeR = Math.max(0, req.excludeCenterRadiusMm ?? 0)
  const rng = mulberry32(req.seed ?? 42)
  const [sMin, sMax] = req.scaleRange ?? [1, 1]

  const makeItem = (x: number, y: number, defaultYaw = 0): ScatterPlacement => {
    const yaw = req.randomYaw ? round1(rng() * 360) : round1(defaultYaw)
    const sc = sMin === sMax ? sMin : Math.round((sMin + rng() * (sMax - sMin)) * 1000) / 1000
    return { x: round1(x), y: round1(y), z: round1(z), rz: yaw, scale: sc }
  }

  const out: ScatterPlacement[] = []

  if (req.pattern === 'line') {
    const step = count > 1 ? (radius * 2) / (count - 1) : 0
    for (let i = 0; i < count; i++) {
      out.push(makeItem(cx - radius + i * step, cy, 0))
    }
    return out
  }

  if (req.pattern === 'ring') {
    for (let i = 0; i < count; i++) {
      const ang = (2 * Math.PI * i) / count
      const x = cx + Math.cos(ang) * radius
      const y = cy + Math.sin(ang) * radius
      // Face inward toward center by default
      const yawDeg = ((ang * 180) / Math.PI + 180) % 360
      out.push(makeItem(x, y, yawDeg))
    }
    return out
  }

  if (req.pattern === 'grid') {
    const cols = Math.ceil(Math.sqrt(count))
    const rows = Math.ceil(count / cols)
    const spanX = radius * 2
    const spanY = req.depthMm ?? spanX
    const dx = cols > 1 ? spanX / (cols - 1) : 0
    const dy = rows > 1 ? spanY / (rows - 1) : 0
    for (let i = 0; i < count; i++) {
      const c = i % cols
      const r = Math.floor(i / cols)
      const x = cx - spanX / 2 + c * dx
      const y = cy - spanY / 2 + r * dy
      if (excludeR > 0 && Math.hypot(x - cx, y - cy) < excludeR) continue
      out.push(makeItem(x, y, 0))
    }
    return out
  }

  if (req.pattern === 'vogel-spiral') {
    // Phyllotaxis: theta_n = n * 137.508 deg, r_n = c * sqrt(n)
    const c = radius / Math.sqrt(count)
    for (let n = 1; n <= count * 2 && out.length < count; n++) {
      const r = c * Math.sqrt(n)
      if (r < excludeR || r > radius) continue
      const theta = n * GOLDEN_ANGLE_RAD
      out.push(makeItem(cx + Math.cos(theta) * r, cy + Math.sin(theta) * r, (theta * 180) / Math.PI))
    }
    return out
  }

  // poisson: seeded minimum-spacing dart throwing
  const minSpacing = Math.max(100, req.minSpacingMm ?? Math.round(radius / Math.sqrt(count) * 0.85))
  const minSq = minSpacing * minSpacing
  const maxAttempts = count * 40
  for (let attempt = 0; attempt < maxAttempts && out.length < count; attempt++) {
    const a = rng() * Math.PI * 2
    const r = Math.sqrt(rng()) * radius
    if (r < excludeR) continue
    const x = cx + Math.cos(a) * r
    const y = cy + Math.sin(a) * r
    let ok = true
    for (const prev of out) {
      const dx = x - prev.x
      const dy = y - prev.y
      if (dx * dx + dy * dy < minSq) {
        ok = false
        break
      }
    }
    if (ok) out.push(makeItem(x, y, 0))
  }
  return out
}
