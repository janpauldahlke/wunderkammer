/**
 * Pure World / Skydome background presets & normalization for dsh-reel.
 *
 * Zero Node or DOM dependencies so the exact same preset definitions drive:
 * - Pure-Node ReelStore persistence & ReelRenderPlan compilation
 * - Headless Blender `scene.world` shader node trees (`sidecar/render-reel.py`)
 * - Live 60 FPS Three.js `ReelStage` (`THREE.Sky` / equirectangular dome + PMREM IBL)
 */
import type {
  ReelBackgroundMode,
  ReelBackgroundPreset,
  ReelBackgroundSpec,
  ReelHorizonSilhouette,
} from '../shared/types.ts'

export interface ReelBackgroundPresetMeta {
  id: ReelBackgroundPreset
  label: string
  shortLabel: string
  spec: ReelBackgroundSpec
}

export const REEL_BACKGROUND_PRESETS: Readonly<Record<ReelBackgroundPreset, ReelBackgroundSpec>> = {
  workshop_grid: {
    mode: 'grid',
    preset: 'workshop_grid',
    showGrid: true,
    topColor: '#14171c',
    strength: 1.0,
  },
  golden_hour: {
    mode: 'sky',
    preset: 'golden_hour',
    showGrid: false,
    sunElevationDeg: 10,
    sunAzimuthDeg: 235,
    turbidity: 4.5,
    clouds: 0.28,
    strength: 0.95,
  },
  daylight_sky: {
    mode: 'sky',
    preset: 'daylight_sky',
    showGrid: false,
    sunElevationDeg: 42,
    sunAzimuthDeg: 145,
    turbidity: 2.2,
    clouds: 0.38,
    strength: 1.0,
  },
  overcast_studio: {
    mode: 'gradient',
    preset: 'overcast_studio',
    showGrid: false,
    topColor: '#c4cdd8',
    horizonColor: '#e2e6ec',
    bottomColor: '#8d939c',
    strength: 0.78,
  },
  twilight: {
    mode: 'gradient',
    preset: 'twilight',
    showGrid: false,
    topColor: '#152042',
    horizonColor: '#d97b54',
    bottomColor: '#1a1824',
    stars: true,
    horizonSilhouette: 'mountains',
    strength: 0.82,
  },
  night_stars: {
    mode: 'gradient',
    preset: 'night_stars',
    showGrid: false,
    topColor: '#050814',
    horizonColor: '#131d36',
    bottomColor: '#07090f',
    stars: true,
    milkyWay: true,
    starDensity: 1.25,
    strength: 0.65,
  },
  void_dark: {
    mode: 'solid',
    preset: 'void_dark',
    showGrid: false,
    topColor: '#14171c',
    strength: 0.85,
  },
}

export const REEL_BACKGROUND_PRESET_LIST: readonly ReelBackgroundPresetMeta[] = [
  { id: 'workshop_grid', label: 'Workshop Grid', shortLabel: 'Grid', spec: REEL_BACKGROUND_PRESETS.workshop_grid },
  { id: 'golden_hour', label: 'Golden Hour Sky', shortLabel: 'Golden Hour', spec: REEL_BACKGROUND_PRESETS.golden_hour },
  { id: 'daylight_sky', label: 'Daylight Sky', shortLabel: 'Daylight', spec: REEL_BACKGROUND_PRESETS.daylight_sky },
  { id: 'overcast_studio', label: 'Overcast Studio', shortLabel: 'Overcast', spec: REEL_BACKGROUND_PRESETS.overcast_studio },
  { id: 'twilight', label: 'Twilight Dusk', shortLabel: 'Twilight', spec: REEL_BACKGROUND_PRESETS.twilight },
  { id: 'night_stars', label: 'Night Stars', shortLabel: 'Night', spec: REEL_BACKGROUND_PRESETS.night_stars },
  { id: 'void_dark', label: 'Dark Cinema Void', shortLabel: 'Void', spec: REEL_BACKGROUND_PRESETS.void_dark },
]

export const REEL_BACKGROUND_PRESET_NAMES = Object.keys(REEL_BACKGROUND_PRESETS) as ReelBackgroundPreset[]

const VALID_MODES = new Set<ReelBackgroundMode>(['grid', 'sky', 'gradient', 'solid', 'hdri'])
const VALID_SILHOUETTES = new Set<ReelHorizonSilhouette>(['none', 'mountains', 'hills', 'observatory'])
const HEX_COLOR_RE = /^#?[0-9a-fA-F]{6}$/

export function isBackgroundPreset(v: unknown): v is ReelBackgroundPreset {
  return typeof v === 'string' && v in REEL_BACKGROUND_PRESETS
}

function cleanHex(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (!HEX_COLOR_RE.test(s)) return undefined
  return s.startsWith('#') ? s.toLowerCase() : `#${s.toLowerCase()}`
}

function clampNum(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  return Math.max(min, Math.min(max, v))
}

/**
 * Normalize a preset name string or partial ReelBackgroundSpec into a clean,
 * validated ReelBackgroundSpec. Returns undefined when input is null/invalid.
 */
export function normalizeBackgroundSpec(
  raw: ReelBackgroundSpec | ReelBackgroundPreset | Record<string, unknown> | null | undefined,
): ReelBackgroundSpec | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw === 'string') {
    const key = raw.trim()
    if (isBackgroundPreset(key)) {
      return { ...REEL_BACKGROUND_PRESETS[key] }
    }
    if (VALID_MODES.has(key as ReelBackgroundMode)) {
      return normalizeBackgroundSpec({ mode: key as ReelBackgroundMode })
    }
    return undefined
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>

  const presetKey = isBackgroundPreset(obj.preset) ? obj.preset : undefined
  const base: Partial<ReelBackgroundSpec> = presetKey ? { ...REEL_BACKGROUND_PRESETS[presetKey] } : {}

  const rawMode = typeof obj.mode === 'string' && VALID_MODES.has(obj.mode as ReelBackgroundMode)
    ? (obj.mode as ReelBackgroundMode)
    : base.mode
  if (!rawMode) return undefined

  const mode: ReelBackgroundMode = rawMode
  const showGrid =
    typeof obj.showGrid === 'boolean'
      ? obj.showGrid
      : typeof base.showGrid === 'boolean'
        ? base.showGrid
        : mode === 'grid'

  const out: ReelBackgroundSpec = {
    mode,
    ...(presetKey ? { preset: presetKey } : {}),
    showGrid,
  }

  const strength = clampNum(obj.strength, 0.1, 4.0) ?? base.strength
  if (strength !== undefined) out.strength = Math.round(strength * 100) / 100

  const rawSil =
    typeof obj.horizonSilhouette === 'string' && VALID_SILHOUETTES.has(obj.horizonSilhouette as ReelHorizonSilhouette)
      ? (obj.horizonSilhouette as ReelHorizonSilhouette)
      : base.horizonSilhouette
  if (rawSil && rawSil !== 'none' && (mode === 'sky' || mode === 'gradient')) {
    out.horizonSilhouette = rawSil
  }

  if (mode === 'sky') {
    out.sunElevationDeg = clampNum(obj.sunElevationDeg, -5, 90) ?? base.sunElevationDeg ?? 28
    out.sunAzimuthDeg = clampNum(obj.sunAzimuthDeg, 0, 360) ?? base.sunAzimuthDeg ?? 210
    out.turbidity = clampNum(obj.turbidity, 1, 12) ?? base.turbidity ?? 3.0
    const clouds = clampNum(obj.clouds, 0, 1) ?? base.clouds
    if (clouds !== undefined && clouds > 0) out.clouds = Math.round(clouds * 100) / 100
    const rot = clampNum(obj.rotationDeg, -360, 360) ?? base.rotationDeg
    if (rot !== undefined) out.rotationDeg = rot
  } else if (mode === 'gradient') {
    out.topColor = cleanHex(obj.topColor) ?? base.topColor ?? '#1b2b4a'
    out.horizonColor = cleanHex(obj.horizonColor) ?? base.horizonColor ?? '#d49a6a'
    out.bottomColor = cleanHex(obj.bottomColor) ?? base.bottomColor ?? '#1a1c22'
    const stars = typeof obj.stars === 'boolean' ? obj.stars : base.stars
    if (stars) out.stars = true
    const milkyWay = typeof obj.milkyWay === 'boolean' ? obj.milkyWay : base.milkyWay
    if (milkyWay) out.milkyWay = true
    const starDensity = clampNum(obj.starDensity, 0.1, 3.0) ?? base.starDensity
    if (starDensity !== undefined && (stars || milkyWay)) out.starDensity = Math.round(starDensity * 100) / 100
    const clouds = clampNum(obj.clouds, 0, 1) ?? base.clouds
    if (clouds !== undefined && clouds > 0) out.clouds = Math.round(clouds * 100) / 100
    const rot = clampNum(obj.rotationDeg, -360, 360) ?? base.rotationDeg
    if (rot !== undefined) out.rotationDeg = rot
  } else if (mode === 'solid' || mode === 'grid') {
    const c = cleanHex(obj.topColor) ?? base.topColor
    if (c) out.topColor = c
  } else if (mode === 'hdri') {
    const hdriPath = typeof obj.hdriPath === 'string' && obj.hdriPath.trim() ? obj.hdriPath.trim() : base.hdriPath
    if (hdriPath) out.hdriPath = hdriPath
    const rot = clampNum(obj.rotationDeg, -360, 360) ?? base.rotationDeg
    if (rot !== undefined) out.rotationDeg = rot
  }

  return out
}

/**
 * Resolve the effective background for a reel (reel override -> scene default -> workshop_grid).
 */
export function resolveBackgroundSpec(
  reelBg?: ReelBackgroundSpec | null,
  sceneBg?: ReelBackgroundSpec | null,
): ReelBackgroundSpec {
  return (
    normalizeBackgroundSpec(reelBg) ??
    normalizeBackgroundSpec(sceneBg) ?? { ...REEL_BACKGROUND_PRESETS.workshop_grid }
  )
}
