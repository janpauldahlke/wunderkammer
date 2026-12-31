/**
 * Animated Reel Contact-Sheet Planner & VLM Pilot Critique (`reel_preview`).
 *
 * Pure-Node core (no browser/Cordis deps, mockable fetch) that:
 * 1. Builds a deterministic per-timestamp FK frame plan (4x4 Sand3D world matrices,
 *    light intensity/color overrides, and camera poses) for `sidecar/render-reel.py`.
 * 2. Sends the rendered contact sheet / frames to the configured `pilotProvider` VLM
 *    for structured choreography critique (poses, hand contact, silhouette, framing).
 */
import {
  nz,
  round1,
  type ActionClipData,
  type ActorMaterialOverride,
  type BboxMm,
  type ReelBackgroundSpec,
  type ReelExportPreset,
  type ReelExportQuality,
  type ReelPilotVerdict,
  type ReelPreviewLayout,
  type ReelSafeFrameMode,
  type ReelSpec,
  type Vec3,
} from '../shared/types.ts'
import { resolveBackgroundSpec } from './background.ts'
import type { ParsedGlbHierarchy } from './cast.ts'
import { evaluateCameraAt, lensMmToFovDeg } from './camera.ts'
import { evaluateReelAt, type Mat4 } from './kinematics.ts'
import { computeSafeFramePreviewTileDims, normalizeSafeFrameMode } from './safe-frame.ts'

export interface PreviewCameraOverride {
  azimuthDeg?: number
  elevationDeg?: number
  subject?: string | Vec3
  lensMm?: number
  framingFactor?: number
}

export type PreviewCameraOption = 'director' | 'auto' | PreviewCameraOverride

export interface PlannedBboxCage {
  path: string
  bboxMm: BboxMm
  color: string
  opacity: number
  thicknessMm?: number
}

export interface PlannedFrame {
  index: number
  tS: number
  tickIndex: number | null
  label: string
  /** Map of actor/node path (and unique leaf nodeName) -> 4x4 column-major Sand3D mm delta matrix. */
  transforms: Record<string, Mat4>
  /** Paths / node names hidden at this frame by `swap` or `hide` cues. */
  hidden: string[]
  /** Per-actor material overrides (wireframe / bbox / wireframe_bbox / solid) for Blender + WebGL parity. */
  materials?: Record<string, ActorMaterialOverride | { mode: 'solid' }>
  /** Live world-space bbox cages for actors targeted with style: 'bbox' or 'wireframe_bbox'. */
  bboxCages?: PlannedBboxCage[]
  /** Map of light name -> { intensityScale, colorHex }. */
  lights: Record<string, { intensityScale: number; colorHex: string | null }>
  camera: {
    eyeMm: Vec3
    targetMm: Vec3
    lensMm: number
    fovDeg: number
    shotId: string | null
    dof?: { fStop: number; focusDistanceMm: number }
  }
}

export interface ReelRenderPlan {
  scene: string
  reel: string
  durationS: number
  size: number
  layout?: ReelPreviewLayout
  /** Optional 9:16 center-third dual-delivery safe-frame guide overlay for preview contact sheets. */
  safeFrame?: ReelSafeFrameMode
  width?: number
  height?: number
  zeroPad?: boolean
  skipContactSheet?: boolean
  samples?: number
  quality?: ReelExportQuality
  background?: ReelBackgroundSpec
  frames: PlannedFrame[]
}

export interface ReelPilotProviderConfig {
  baseUrl: string
  model?: string
  apiKey?: string
  /** Verdict completion cap (default 4096 so reasoning VLMs like gemma-4-12b never truncate). */
  maxTokens?: number
}

export interface ReelPilotRequest {
  images: string[]
  scene: string
  reel: string
  times: number[]
  actorNames: string[]
  focus?: string
  signal?: AbortSignal
}

export const REEL_PILOT_SYSTEM_MESSAGE =
  'You are an advisory visual observer for animated 3D scenes. Report concise, grounded observations on pose readability, hand contact, grounded feet, silhouette, and framing (the human operator in the live 60 FPS viewport is the final visual gate — never invent defects). Reply with ONE JSON object only.'

function unionBbox(a: BboxMm, b: BboxMm): BboxMm {
  return {
    min: [nz(Math.min(a.min[0], b.min[0])), nz(Math.min(a.min[1], b.min[1])), nz(Math.min(a.min[2], b.min[2]))],
    max: [nz(Math.max(a.max[0], b.max[0])), nz(Math.max(a.max[1], b.max[1])), nz(Math.max(a.max[2], b.max[2]))],
  }
}

function sphericalEye(target: Vec3, dist: number, azimuthDeg: number, elevationDeg: number): Vec3 {
  const az = (azimuthDeg * Math.PI) / 180
  const el = (elevationDeg * Math.PI) / 180
  const horiz = dist * Math.cos(el)
  return [
    nz(target[0] + horiz * Math.cos(az)),
    nz(target[1] + horiz * Math.sin(az)),
    nz(target[2] + dist * Math.sin(el)),
  ]
}

export function resolvePreviewTimes(
  durationS: number,
  times?: number[],
  layout: ReelPreviewLayout = '2x2',
): number[] {
  const dur = Math.max(0.1, durationS)
  const maxFrames = layout === '3x3' ? 9 : layout === '4x2' ? 8 : 6
  if (Array.isArray(times) && times.length > 0) {
    const valid = times
      .filter((t) => typeof t === 'number' && Number.isFinite(t))
      .map((t) => round1(Math.max(0, Math.min(dur, t))))
      .slice(0, maxFrames)
    if (valid.length > 0) return valid
  }
  const targetCount = layout === '3x3' ? 9 : layout === '4x2' ? 8 : 4
  if (targetCount === 4) {
    // Default 4 canonical timestamps spread cleanly across the reel
    return [0.1, 0.37, 0.65, 0.9].map((f) => round1(dur * f))
  }
  // Evenly spread motion filmstrip from 5%..95% of duration
  return Array.from({ length: targetCount }, (_, i) =>
    round1(dur * (0.05 + (0.9 * i) / Math.max(1, targetCount - 1))),
  )
}

export const MAX_EXPORT_FRAMES = 3600

/**
 * Authoritative single-frame planner shared by `buildReelRenderPlan` (preview) and
 * `buildReelExportPlan` (export) so both emit identical transforms, visibility, lights,
 * and camera poses at any shared timestamp.
 */
export function planFrame(
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  tS: number,
  opts?: {
    index?: number
    label?: string
    camera?: PreviewCameraOption
    actionClips?: Record<string, ActionClipData>
  },
): PlannedFrame {
  const index = opts?.index ?? 0
  const cameraMode = opts?.camera ?? (spec.shots.some((s) => !s.muted) ? 'director' : 'auto')
  const frame = evaluateReelAt(spec, hierarchy, tS, { actionClips: opts?.actionClips })

  const transforms: Record<string, Mat4> = {}
  const hiddenSet = new Set<string>()
  const materials: Record<string, ActorMaterialOverride | { mode: 'solid' }> = {}
  const bboxCages: PlannedBboxCage[] = []
  for (const [path, pose] of frame.actors) {
    const node = hierarchy.byName.get(path)
    if (!pose.visible) {
      hiddenSet.add(path)
      if (node) hiddenSet.add(node.nodeName)
    } else if (pose.ownMaterialState === 'solid') {
      // Explicit child `style: "solid"` override stops wireframe inheritance from a parent in Blender/WebGL
      materials[path] = { mode: 'solid' }
      if (node && !(node.nodeName in materials)) {
        materials[node.nodeName] = { mode: 'solid' }
      }
    } else if (pose.materialOverride) {
      materials[path] = { ...pose.materialOverride }
      if (node && !(node.nodeName in materials)) {
        materials[node.nodeName] = { ...pose.materialOverride }
      }
      if (
        pose.materialCageRoot &&
        (pose.materialOverride.mode === 'bbox' || pose.materialOverride.mode === 'wireframe_bbox')
      ) {
        bboxCages.push({
          path,
          bboxMm: {
            min: [...pose.worldBboxMm.min],
            max: [...pose.worldBboxMm.max],
          },
          color: pose.materialOverride.color,
          opacity: pose.materialOverride.opacity,
          ...(pose.materialOverride.thicknessMm !== undefined
            ? { thicknessMm: pose.materialOverride.thicknessMm }
            : {}),
        })
      }
    }
    if (!pose.moved) continue
    transforms[path] = pose.worldMatrix
    if (node && !(node.nodeName in transforms)) {
      transforms[node.nodeName] = pose.worldMatrix
    }
  }

  const lights: Record<string, { intensityScale: number; colorHex: string | null }> = {}
  for (const [name, lp] of frame.lights) {
    lights[name] = { intensityScale: lp.intensityScale, colorHex: lp.colorHex }
  }

  let cam: PlannedFrame['camera']
  if (cameraMode === 'director' && spec.shots.some((s) => !s.muted)) {
    const cp = evaluateCameraAt(spec, hierarchy, frame, tS)
    cam = {
      eyeMm: cp.eyeMm,
      targetMm: cp.targetMm,
      lensMm: cp.lensMm,
      fovDeg: cp.fovDeg,
      shotId: cp.shotId,
      ...(cp.dof ? { dof: { fStop: cp.dof.fStop, focusDistanceMm: cp.dof.focusDistanceMm } } : {}),
    }
  } else {
    const ov = typeof cameraMode === 'object' && cameraMode !== null ? cameraMode : {}
    // Frame the evaluated live bbox of moved actors (or subject override, else whole scene)
    let box: BboxMm | null = null
    if (typeof ov.subject === 'string' && ov.subject !== '__scene__') {
      const sn = hierarchy.byName.get(ov.subject)
      if (sn) {
        box = frame.actors.get(sn.path)?.worldBboxMm ?? sn.bboxMm
      }
    } else if (!Array.isArray(ov.subject)) {
      for (const top of hierarchy.topActors) {
        const p = frame.actors.get(top.path)
        const b = p ? p.worldBboxMm : top.bboxMm
        if (p?.moved) {
          box = box ? unionBbox(box, b) : b
        }
      }
    }
    if (!box) {
      for (const top of hierarchy.topActors) {
        const b = frame.actors.get(top.path)?.worldBboxMm ?? top.bboxMm
        box = box ? unionBbox(box, b) : b
      }
    }
    const fallbackBox: BboxMm = box ?? hierarchy.totalBboxMm ?? { min: [-500, -500, 0], max: [500, 500, 1000] }
    const targetMm: Vec3 =
      Array.isArray(ov.subject) && ov.subject.length === 3
        ? [nz(ov.subject[0]), nz(ov.subject[1]), nz(ov.subject[2])]
        : [
            nz((fallbackBox.min[0] + fallbackBox.max[0]) / 2),
            nz((fallbackBox.min[1] + fallbackBox.max[1]) / 2),
            nz((fallbackBox.min[2] + fallbackBox.max[2]) / 2),
          ]
    const diag = Math.max(
      100,
      Math.hypot(
        fallbackBox.max[0] - fallbackBox.min[0],
        fallbackBox.max[1] - fallbackBox.min[1],
        fallbackBox.max[2] - fallbackBox.min[2],
      ),
    )
    const lensMm = ov.lensMm ?? 38
    const fovDeg = lensMmToFovDeg(lensMm)
    const halfFov = (fovDeg * Math.PI) / 360
    const framingFactor = ov.framingFactor ?? 0.92
    const dist = (0.5 * diag * framingFactor) / Math.max(0.1, Math.sin(halfFov))
    const az = ov.azimuthDeg ?? 40
    const el = ov.elevationDeg ?? 20
    cam = {
      eyeMm: sphericalEye(targetMm, dist, az, el),
      targetMm,
      lensMm,
      fovDeg,
      shotId: null,
    }
  }

  return {
    index,
    tS: frame.tS,
    tickIndex: frame.tickIndex,
    label:
      opts?.label ??
      (frame.tickIndex !== null ? `f${frame.tickIndex} (t=${frame.tS.toFixed(2)}s)` : `t=${frame.tS.toFixed(1)}s`),
    transforms,
    hidden: [...hiddenSet],
    ...(Object.keys(materials).length > 0 ? { materials } : {}),
    ...(bboxCages.length > 0 ? { bboxCages } : {}),
    lights,
    camera: cam,
  }
}

/**
 * Compile a deterministic per-timestamp render plan for `sidecar/render-reel.py` & live WebGL relay.
 */
export function buildReelRenderPlan(
  scene: string,
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  opts?: {
    times?: number[]
    layout?: ReelPreviewLayout
    camera?: PreviewCameraOption
    size?: number
    safeFrame?: ReelSafeFrameMode | boolean
    background?: ReelBackgroundSpec | null
    actionClips?: Record<string, ActionClipData>
  },
): ReelRenderPlan {
  const layout: ReelPreviewLayout = opts?.layout === '3x3' || opts?.layout === '4x2' ? opts.layout : '2x2'
  const times = resolvePreviewTimes(spec.durationS, opts?.times, layout)
  const defaultTile = layout === '2x2' ? 512 : 320
  const size = Math.max(256, Math.min(1024, Math.trunc(opts?.size ?? defaultTile)))
  const cameraMode = opts?.camera ?? (spec.shots.some((s) => !s.muted) ? 'director' : 'auto')
  const safeFrame: ReelSafeFrameMode =
    normalizeSafeFrameMode(opts?.safeFrame) ?? normalizeSafeFrameMode(spec.safeFrame) ?? 'off'
  const tileDims = safeFrame === '9:16' ? computeSafeFramePreviewTileDims(size) : null

  const frames: PlannedFrame[] = times.map((tS, index) =>
    planFrame(spec, hierarchy, tS, {
      index,
      camera: cameraMode,
      actionClips: opts?.actionClips,
    }),
  )

  const background = resolveBackgroundSpec(spec.background, opts?.background)

  return {
    scene,
    reel: spec.name,
    durationS: spec.durationS,
    size,
    ...(tileDims ? { width: tileDims.width, height: tileDims.height } : {}),
    ...(safeFrame === '9:16' ? { safeFrame } : {}),
    layout,
    background,
    frames,
  }
}

export const REEL_EXPORT_PRESETS: Readonly<Record<ReelExportPreset, { width: number; height: number }>> = {
  '360p': { width: 640, height: 360 },
  '480p': { width: 854, height: 480 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  square: { width: 720, height: 720 },
}

export const REEL_EXPORT_QUALITIES: Readonly<
  Record<ReelExportQuality, { samples: number; defaultFps: number }>
> = {
  draft: { samples: 8, defaultFps: 12 },
  standard: { samples: 16, defaultFps: 24 },
  cinema: { samples: 48, defaultFps: 24 },
}

export interface BuildExportPlanOptions {
  preset?: ReelExportPreset
  quality?: ReelExportQuality
  width?: number
  height?: number
  fps?: number
  camera?: PreviewCameraOption
  background?: ReelBackgroundSpec | null
  actionClips?: Record<string, ActionClipData>
}

/**
 * Compile a full-sequence Director's Cut render plan for headless Blender + FFmpeg MP4 export.
 */
export function buildReelExportPlan(
  scene: string,
  spec: ReelSpec,
  hierarchy: ParsedGlbHierarchy,
  opts?: BuildExportPlanOptions,
): {
  plan: ReelRenderPlan
  fps: number
  width: number
  height: number
  preset: ReelExportPreset
  quality: ReelExportQuality
} {
  const preset: ReelExportPreset =
    opts?.preset === '360p' || opts?.preset === '480p' || opts?.preset === '1080p' || opts?.preset === 'square'
      ? opts.preset
      : '720p'
  const quality: ReelExportQuality =
    opts?.quality === 'draft' || opts?.quality === 'cinema' ? opts.quality : 'standard'
  const qualSpec = REEL_EXPORT_QUALITIES[quality]
  const baseDims = REEL_EXPORT_PRESETS[preset]
  const width = Math.max(256, Math.min(3840, Math.round((opts?.width ?? baseDims.width) / 2) * 2))
  const height = Math.max(256, Math.min(2160, Math.round((opts?.height ?? baseDims.height) / 2) * 2))
  const defaultFps =
    typeof spec.stepFps === 'number' && Number.isFinite(spec.stepFps) && spec.stepFps > 0
      ? spec.stepFps
      : qualSpec.defaultFps
  const fps = Math.max(6, Math.min(60, Math.round(opts?.fps ?? defaultFps)))
  const durationS = Math.max(0.1, spec.durationS)
  const requestedFrames = Math.ceil(durationS * fps)
  if (requestedFrames > MAX_EXPORT_FRAMES) {
    const maxFps = Math.max(1, Math.floor(MAX_EXPORT_FRAMES / durationS))
    const maxDurationS = round1(MAX_EXPORT_FRAMES / fps)
    throw new Error(
      `Export exceeds ${MAX_EXPORT_FRAMES}-frame limit (${requestedFrames} frames for ${durationS}s @ ${fps}fps); lower fps to <= ${maxFps} or shorten durationS to <= ${maxDurationS}s`,
    )
  }
  const totalFrames = Math.max(1, Math.round(durationS * fps))
  const cameraMode = opts?.camera ?? (spec.shots.some((s) => !s.muted) ? 'director' : 'auto')
  const background = resolveBackgroundSpec(spec.background, opts?.background)

  const frames: PlannedFrame[] = []
  for (let i = 0; i < totalFrames; i++) {
    const tS = Math.min(durationS, i / fps)
    frames.push(
      planFrame(spec, hierarchy, tS, {
        index: i,
        label: `f${i}`,
        camera: cameraMode,
        actionClips: opts?.actionClips,
      }),
    )
  }

  return {
    plan: {
      scene,
      reel: spec.name,
      durationS,
      size: Math.min(width, height),
      width,
      height,
      zeroPad: true,
      skipContactSheet: true,
      samples: qualSpec.samples,
      quality,
      background,
      frames,
    },
    fps,
    width,
    height,
    preset,
    quality,
  }
}

export function buildReelPilotMessages(req: ReelPilotRequest): Array<{ role: string; content: unknown }> {
  const timesStr = req.times.map((t, i) => `Frame ${i + 1}: t=${t.toFixed(1)}s`).join(', ')
  const actorsStr = req.actorNames.length > 0 ? `Actors: ${req.actorNames.slice(0, 40).join(', ')}.` : ''
  const focusStr = req.focus && req.focus.trim().length > 0 ? `Focus: ${req.focus.trim()}` : ''
  const text = [
    `Scene "${req.scene}", reel "${req.reel}". Timestamps: ${timesStr}.`,
    actorsStr,
    focusStr,
    'Report brief advisory observations on poses, hand contact, grounded feet, silhouette, and camera framing.',
    'Reply with ONE JSON object exactly of the form:',
    '{"advisory":"ok|note","verdict":"forward|revise|reset","poses":"natural|stiff|clipping","handContact":"ok|drifted|na","silhouette":"clear|occluded|cropped","framing":"ok|too_tight|too_wide|occluded","anomalies":[],"notes":null}',
    'Use advisory=ok and verdict=forward whenever frames read clearly; list only concrete, visually certain anomalies.',
  ]
    .filter(Boolean)
    .join('\n')

  const content: unknown[] = [{ type: 'text', text }]
  for (const url of req.images) {
    content.push({ type: 'image_url', image_url: { url } })
  }
  return [
    { role: 'system', content: REEL_PILOT_SYSTEM_MESSAGE },
    { role: 'user', content },
  ]
}

const VALID_REEL_VERDICTS = new Set(['forward', 'revise', 'reset'])

export function extractReelPilotVerdict(raw: string): ReelPilotVerdict {
  const text = raw.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) {
    throw new Error(`reel pilot returned no JSON object: ${text.slice(0, 160)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch (err) {
    throw new Error(
      `reel pilot returned unparseable JSON: ${err instanceof Error ? err.message : String(err)} — raw: ${text.slice(0, 160)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`reel pilot JSON is not an object`)
  }
  const obj = parsed as Record<string, unknown>
  const rawAdvisory = obj.advisory
  const verdict = typeof obj.verdict === 'string' && VALID_REEL_VERDICTS.has(obj.verdict)
    ? (obj.verdict as ReelPilotVerdict['verdict'])
    : obj.verdict === 'reshot_part'
      ? 'revise'
      : rawAdvisory === 'ok'
        ? 'forward'
        : rawAdvisory === 'note'
          ? 'revise'
          : null
  if (!verdict) {
    throw new Error(`reel pilot verdict must be forward|revise|reset, got ${JSON.stringify(obj.verdict)}`)
  }
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null)
  const anomalies = Array.isArray(obj.anomalies) ? obj.anomalies.filter((a): a is string => typeof a === 'string') : []
  const advisory: 'ok' | 'note' =
    rawAdvisory === 'ok' || rawAdvisory === 'note'
      ? rawAdvisory
      : verdict === 'forward' && anomalies.length === 0
        ? 'ok'
        : 'note'
  return {
    verdict,
    advisory,
    poses: strOrNull(obj.poses),
    handContact: strOrNull(obj.handContact),
    silhouette: strOrNull(obj.silhouette),
    framing: strOrNull(obj.framing),
    anomalies,
    notes: strOrNull(obj.notes),
  }
}

export async function requestReelPilotVerdict(
  cfg: ReelPilotProviderConfig,
  req: ReelPilotRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<{ verdict: ReelPilotVerdict; raw: string; usage?: unknown; finishReason?: string }> {
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`

  const body = {
    messages: buildReelPilotMessages(req),
    ...(cfg.model ? { model: cfg.model } : {}),
    max_tokens: cfg.maxTokens ?? 4_096,
    temperature: 0,
    stream: false,
  }

  let res: Response
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: req.signal,
    })
  } catch (err) {
    throw new Error(`reel pilot provider unreachable: ${err instanceof Error ? err.message : String(err)}`)
  }

  const text = await res.text()
  if (!res.ok) {
    throw new Error(`reel pilot provider HTTP ${res.status}: ${text.slice(0, 240)}`)
  }

  let json: {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
    usage?: unknown
  }
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`reel pilot provider returned non-JSON body: ${text.slice(0, 240)}`)
  }

  const choice = json.choices?.[0]
  const raw = choice?.message?.content
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error(
      'reel pilot returned an empty completion — reasoning model? raise pilotProvider.maxTokens',
    )
  }

  return {
    verdict: extractReelPilotVerdict(raw),
    raw,
    usage: json.usage,
    finishReason: choice?.finish_reason,
  }
}
