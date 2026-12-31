/**
 * dsh-reel host face — Cordis plugin providing:
 * - `ctx.provide('reel', service)`
 * - 7 closed-schema agent tools (reel_api, reel_cast, reel_direct, reel_camera, reel_check, reel_clone, reel_preview)
 * - HTTP API + zero-chrome standalone cinema player at `/api/reel/player`
 */
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  normalizeSafeFrameMode,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  REEL_API_TOPICS,
  REEL_BACKGROUND_PRESET_NAMES,
  type PreviewCameraOption,
  type ReelBackgroundPreset,
  type ReelBackgroundSpec,
  type ReelCue,
  type ReelExportPreset,
  type ReelExportQuality,
  type ReelRenderDevice,
  type ReelSafeFrameMode,
  type ReelShot,
  type ReelSpec,
  type ReelTextCard,
} from '../core/index.ts'
import { ReelService, type KitboxPeerLike, type ReelServiceConfig, type SpruePeerLike } from './service.ts'

export { BLENDER_CPU_SAFE_ENV, buildBlenderSpawnEnv, ReelService, writeReelRenderPlanFiles } from './service.ts'
export { createFfmpegEncoder, encodeFrameSequence, probeFfmpeg, resolveFfmpegBin } from './ffmpeg.ts'
export type { EncodeFramesInput, EncodeFramesResult, FfmpegHealth, VideoEncoder } from './ffmpeg.ts'
export type { ExportReelInput, KitboxPeerLike, ReelRenderFn, ReelRenderReceipt, ReelServiceConfig, SpruePeerLike } from './service.ts'
export const name = PLUGIN_NAME
export const inject: string[] = []

type Json = Record<string, unknown>

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function renderJson(_args: unknown, value: unknown) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

const DEFAULT_VISION_PROVIDERS = ['llama-local', 'akqui-litellm'] as const
const DEFAULT_MAX_VISUAL_PER_TURN = 4

interface VisionGateResult {
  allowed: boolean
  reason?: string
  attachments?: any
  turnKey?: string
}

function parseDataUrl(dataUrl: string): { mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; bytes: Uint8Array } | null {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/i.exec(dataUrl.trim())
  if (!m) return null
  const mediaType = m[1]!.toLowerCase() as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  return { mediaType, bytes: Uint8Array.from(Buffer.from(m[2]!, 'base64')) }
}

function getOptionalCtxService(ctx: any, key: string): any {
  try {
    if (typeof ctx?.get === 'function') return ctx.get(key)
  } catch {
    /* Cordis proxy may throw when unmounted */
  }
  try {
    return ctx?.[key]
  } catch {
    return undefined
  }
}

function attachSessionTurnTracker(ctx: any, sessionTurns: Map<string, number>): void {
  if (typeof ctx?.on !== 'function') return
  try {
    const dispose = ctx.on(
      'session/event',
      (arg1: unknown, arg2?: unknown) => {
        try {
          const hasTwo = arg2 !== undefined && arg2 !== null && typeof arg2 === 'object'
          const meta = (hasTwo ? arg1 : null) as { id?: string; sessionId?: string } | null
          const ev = (hasTwo ? arg2 : arg1) as { type?: string; sessionId?: string; data?: { sessionId?: string } } | null
          if (!ev || ev.type !== 'user/message') return
          const sid = meta?.id ?? meta?.sessionId ?? ev.sessionId ?? ev.data?.sessionId ?? 'default'
          sessionTurns.set(sid, (sessionTurns.get(sid) ?? 0) + 1)
          if (sessionTurns.size > 128) {
            const first = sessionTurns.keys().next().value
            if (first) sessionTurns.delete(first)
          }
        } catch {
          /* non-fatal observer */
        }
      },
      { global: true },
    )
    if (typeof dispose === 'function' && typeof ctx?.effect === 'function') {
      ctx.effect(() => dispose)
    }
  } catch {
    /* ignore in mock contexts */
  }
}

async function resolveNativeVisionGate(
  ctx: any,
  exec: any,
  allowedProviders: readonly string[],
  turnCounts: Map<string, number>,
  maxPerTurn: number,
  sessionTurns?: Map<string, number>,
  allowedModels: readonly string[] = [],
): Promise<VisionGateResult> {
  const attachments = getOptionalCtxService(ctx, 'attachments')
  if (!attachments || typeof attachments.saveImage !== 'function') {
    return { allowed: false, reason: 'attachment service not mounted' }
  }
  const routed = exec?.agent?.session?.requestHeader?.()?.config
  const provider: string | undefined = routed?.provider ?? exec?.agent?.options?.provider
  const model: string | undefined = routed?.model ?? exec?.agent?.options?.model
  const modelAllowed =
    Boolean(model) &&
    allowedModels.some((entry) => {
      const e = entry.trim().toLowerCase()
      const m = model!.trim().toLowerCase()
      const pm = provider ? `${provider.trim().toLowerCase()}/${m}` : m
      return e === m || e === pm
    })
  if (provider && !allowedProviders.includes(provider) && !modelAllowed) {
    return {
      allowed: false,
      reason: `native vision disabled for provider "${provider}" (allowed: ${allowedProviders.join(', ')})`,
    }
  }
  const llm = getOptionalCtxService(ctx, 'llm')
  if (provider && model && llm && typeof llm.resolveModelInfo === 'function') {
    try {
      const info = await llm.resolveModelInfo(provider, model, exec?.signal)
      if (!Array.isArray(info?.inputModalities) || !info.inputModalities.includes('image')) {
        return {
          allowed: false,
          reason: `model "${model}" does not declare image input`,
        }
      }
    } catch {
      return { allowed: false, reason: `could not verify image capability for "${provider}/${model}"` }
    }
  }
  const sessionId = exec?.agent?.session?.id ?? 'default'
  const turnNum =
    exec?.turnIndex ??
    exec?.agent?.session?.turn ??
    exec?.turn ??
    sessionTurns?.get(sessionId) ??
    0
  const turnKey = `${sessionId}:t${turnNum}`
  const used = turnCounts.get(turnKey) ?? 0
  if (used >= maxPerTurn) {
    return {
      allowed: false,
      reason: `per-turn visual preview cap reached (${maxPerTurn}/${maxPerTurn}) — mutate or ask the operator before inspecting again`,
    }
  }
  return { allowed: true, attachments, turnKey }
}

function renderPreviewOutput(_args: unknown, value: any) {
  if (!value || typeof value !== 'object') return renderJson(_args, value)
  const { image, imageDataUrl: _drop, ...rest } = value
  const blocks: any[] = [{ type: 'text', text: JSON.stringify(rest) }]
  if (image && typeof image === 'object' && typeof image.attachmentId === 'string') {
    blocks.push({ type: 'image', attachment: image })
  }
  return blocks
}

function sendJson(res: any, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function readJsonBody(req: any, limit = 512 * 1024): Promise<Json> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error(`body exceeds ${limit} bytes`))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolveBody({})
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolveBody(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Json) : {})
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function queryParams(req: any): URLSearchParams {
  const raw = typeof req?.url === 'string' ? req.url : ''
  const idx = raw.indexOf('?')
  return new URLSearchParams(idx >= 0 ? raw.slice(idx + 1) : '')
}

function strOpt(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined
}

function numOpt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function numArrayOpt(v: unknown): number[] | undefined {
  if (!Array.isArray(v)) return undefined
  const nums = v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  return nums.length > 0 ? nums : undefined
}

function cameraOpt(v: unknown): PreviewCameraOption | undefined {
  if (v === 'director' || v === 'auto') return v
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return v as PreviewCameraOption
  }
  return undefined
}

function withOptionalService<T>(
  ctx: any,
  key: 'tools' | 'webServer' | 'sprue' | 'kitbox',
  isValid: (v: unknown) => v is T,
  fn: (innerCtx: any, svc: T) => void,
): void {
  const read = (c: any): T | undefined => {
    try {
      const svc = c?.[key]
      return isValid(svc) ? svc : undefined
    } catch {
      return undefined
    }
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject([key], (innerCtx: any) => {
      const svc = read(innerCtx)
      if (svc) fn(innerCtx, svc)
    })
  } else {
    const svc = read(ctx)
    if (svc) fn(ctx, svc)
  }
}

const STANDALONE_PLAYER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Wunderkammer — The Reel</title>
  <style>
    * { box-sizing: border-box; }
    html, body, #app { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #14171c; color: #e8e2d5; font-family: system-ui, -apple-system, sans-serif; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script src="/api/reel/player.js"></script>
</body>
</html>
`

function buildToolDefs(
  service: ReelService,
  ctx: any,
  visionProviders: readonly string[],
  maxVisualPerTurn: number,
  visionModels: readonly string[] = [],
) {
  const wrap = async (run: () => Promise<unknown>) => {
    try {
      return await run()
    } catch (err) {
      return { ok: false, error: msg(err) }
    }
  }
  const visualTurnCounts = new Map<string, number>()
  const sessionTurns = new Map<string, number>()
  attachSessionTurnTracker(ctx, sessionTurns)

  return [
    {
      name: 'reel_api',
      description:
        'Read-only dsh-reel API reference (mirroring sprue_api). Call BEFORE authoring cues to get exact verb schemas, Sand3D z-up mm units, additive vs. absolute waypoints semantics, pose keys/waves, whole-body pose_frame presets, couple_orbit partner frames, reel_camera conventions, reel_clone, and reel_preview.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          topic: {
            type: 'string',
            enum: [...REEL_API_TOPICS],
            description: 'Optional topic filter (default "all").',
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderJson,
      },
      execute: (args: Json) => wrap(async () => service.api(strOpt(args.topic))),
    },
    {
      name: 'reel_cast',
      description:
        'Return the compact Director\'s Cast Sheet (<600 tokens) for the active (or named) scene\'s asset.glb: top-level actors, world bboxes (z-up mm), pivots, resolved Sand3D z-up s3d_joint tree (parent, pivot, axisVec, axisLabel, frameTiltDeg, range), IK/contact anchors, lights, and active reel cues summary. Pass `expand` to inspect sub-dolls inside one hero actor.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scene: { type: 'string', description: 'Optional scene name (defaults to active scene).' },
          reel: { type: 'string', description: 'Optional reel name whose cues summary to include (defaults to active reel).' },
          expand: {
            type: 'string',
            description: 'Optional actor name/path to expand into its direct sub-dolls (e.g. "orr_celestial_orrery_2").',
          },
          includeCues: {
            type: 'boolean',
            description: 'Include compact summary of current cues on the active/named reel (default true).',
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderJson,
      },
      execute: (args: Json) =>
        wrap(async () => {
          const sheet = await service.cast(
            strOpt(args.scene),
            strOpt(args.expand),
            strOpt(args.reel),
            args.includeCues !== false,
          )
          return { ok: true, ...sheet }
        }),
    },
    {
      name: 'reel_direct',
      description:
        'Choreograph actors, lights, material overrides, and timed text cards on a named reel (default "idle"; e.g. "idle" for ambient loops, "trailer" for directed cuts) without rebuilding CAD. Call reel_api() for exact schemas. Supports: move (additive by/to OR absolute waypoints [[t,x,y,z,rz?],...] + footContact), spin, bob, orbit, scale, action, pose (keys [[t,deg],...] & wave sine/cosine/triangle), pose_frame (whole-body keyframes + handL/handR presets), hand_lock (2-bone Arm-IK + 3-DOF wrist lock), couple_orbit (coupled partner frame + active/passive handLink), swap, hide (unshow/show actors or parts whole-reel, by window t, targets[], or visKeys), material/wireframe (per-actor wireframe / bbox-cage material toggle with style, color, opacity, matKeys), text_card (or textCards[] for .srt/.json sidecar export), look_at, light_cue, attach. Pass cloneFrom to copy cues from another reel first.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scene: { type: 'string', description: 'Optional scene name (defaults to active scene).' },
          reel: { type: 'string', description: 'Named reel (defaults to active reel, e.g. "idle" or "trailer").' },
          cloneFrom: { type: 'string', description: 'Optional source reel to clone cues & duration from before patching.' },
          durationS: { type: 'number', description: 'Reel duration in seconds (default 12).' },
          loop: { type: 'boolean', description: 'Loop playback continuously (default true).' },
          stepFps: { type: 'number', description: 'Master stop-motion tick rate in fps (e.g. 12 = "on twos", 8, 6; 0 = smooth 60 FPS).' },
          bpm: { type: 'number', description: 'Optional musical tempo (beats per minute) for beat-locked timing (beats / periodBeats / stepBeats).' },
          beatsPerBar: { type: 'integer', description: 'Optional beats per bar (default 4; e.g. 3 for 3/4 waltz).' },
          jitterMm: { type: 'number', description: 'Optional deterministic per-tick stop-motion puppet position tremor in mm (e.g. 1.2).' },
          jitterDeg: { type: 'number', description: 'Optional deterministic per-tick stop-motion puppet angle tremor in deg (e.g. 0.4).' },
          safeFrame: {
            description: 'Optional dual-delivery safe-frame guide overlay ("9:16" shows center-third vertical Short crop in viewport & reel_preview; "off" or null disables).',
            oneOf: [
              { type: 'string', enum: ['9:16', 'off'] },
              { type: 'boolean' },
              { type: 'null' },
            ],
          },
          mode: { type: 'string', enum: ['merge', 'replace'], description: 'Merge cues by id (default) or replace all cues.' },
          removeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional cue (or textCard) ids to remove when mode="merge".',
          },
          removeTextCardIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional textCard ids to remove when mode="merge".',
          },
          textCards: {
            type: 'array',
            description: 'Timed text cards ({ id, t?: [startS, endS], beats?: [b0, b1], text, role?, speaker?, position?, style? }) exported as .srt + .json sidecars alongside MP4.',
            items: { type: 'object', additionalProperties: true },
          },
          cues: {
            type: 'array',
            description: 'Array of choreography cues (each needs id, target, verb). Call reel_api() for exact fields.',
            items: { type: 'object', additionalProperties: true },
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderJson,
      },
      execute: (args: Json) =>
        wrap(() =>
          service.direct({
            scene: strOpt(args.scene),
            reel: strOpt(args.reel),
            cloneFrom: strOpt(args.cloneFrom),
            durationS: numOpt(args.durationS),
            loop: typeof args.loop === 'boolean' ? args.loop : undefined,
            stepFps: args.stepFps === null ? null : numOpt(args.stepFps),
            bpm: args.bpm === null ? null : numOpt(args.bpm),
            beatsPerBar: args.beatsPerBar === null ? null : numOpt(args.beatsPerBar),
            jitterMm: numOpt(args.jitterMm),
            jitterDeg: numOpt(args.jitterDeg),
            safeFrame: args.safeFrame === null ? null : normalizeSafeFrameMode(args.safeFrame),
            mode: args.mode === 'replace' ? 'replace' : 'merge',
            removeIds: Array.isArray(args.removeIds) ? (args.removeIds as string[]) : undefined,
            removeTextCardIds: Array.isArray(args.removeTextCardIds) ? (args.removeTextCardIds as string[]) : undefined,
            textCards: Array.isArray(args.textCards) ? (args.textCards as ReelTextCard[]) : undefined,
            cues: Array.isArray(args.cues) ? (args.cues as ReelCue[]) : undefined,
          }),
        ),
    },
    {
      name: 'reel_camera',
      description:
        'Author subject-relative camera shots and optional World Skydome background for Director Cut mode on a named reel. Specify subject (actor name, "__scene__", or [x,y,z] mm), move, framing, angle, azimuthDeg, elevationDeg, lensMm, and optional background preset/spec (pure World skydome in Three.js & Blender — never scene geometry).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scene: { type: 'string', description: 'Optional scene name (defaults to active scene).' },
          reel: { type: 'string', description: 'Named reel (defaults to active reel, e.g. "trailer").' },
          durationS: { type: 'number', description: 'Optional reel duration override in seconds.' },
          mode: { type: 'string', enum: ['merge', 'replace'], description: 'Merge shots by id (default) or replace all shots.' },
          removeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional shot ids to remove when mode="merge".',
          },
          background: {
            description:
              'Optional World Skydome backdrop: preset string ("workshop_grid"|"golden_hour"|"daylight_sky"|"overcast_studio"|"twilight"|"night_stars"|"void_dark"), full { mode, showGrid?, sunElevationDeg?, sunAzimuthDeg?, turbidity?, topColor?, horizonColor?, bottomColor?, stars?, milkyWay?, starDensity?, clouds?, horizonSilhouette?, hdriPath?, rotationDeg?, strength? }, or null to clear override.',
            oneOf: [
              { type: 'string', enum: [...REEL_BACKGROUND_PRESET_NAMES] },
              { type: 'object', additionalProperties: true },
              { type: 'null' },
            ],
          },
          backgroundScope: {
            type: 'string',
            enum: ['reel', 'scene'],
            description: '"reel" (default) sets skydome on this reel only; "scene" sets the default skydome for all reels in the scene.',
          },
          safeFrame: {
            description: 'Optional dual-delivery safe-frame guide overlay ("9:16" shows center-third vertical Short crop in viewport & reel_preview; "off" or null disables).',
            oneOf: [
              { type: 'string', enum: ['9:16', 'off'] },
              { type: 'boolean' },
              { type: 'null' },
            ],
          },
          shots: {
            type: 'array',
            description: 'Array of camera shots (each needs id, t: [startS, endS], move, subject).',
            items: { type: 'object', additionalProperties: true },
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderJson,
      },
      execute: (args: Json) =>
        wrap(() =>
          service.camera({
            scene: strOpt(args.scene),
            reel: strOpt(args.reel),
            durationS: numOpt(args.durationS),
            background:
              args.background === null
                ? null
                : typeof args.background === 'string' || (args.background && typeof args.background === 'object')
                  ? (args.background as ReelBackgroundSpec | ReelBackgroundPreset)
                  : undefined,
            backgroundScope: args.backgroundScope === 'scene' ? 'scene' : 'reel',
            safeFrame: args.safeFrame === null ? null : normalizeSafeFrameMode(args.safeFrame),
            mode: args.mode === 'replace' ? 'replace' : 'merge',
            removeIds: Array.isArray(args.removeIds) ? (args.removeIds as string[]) : undefined,
            shots: Array.isArray(args.shots) ? (args.shots as ReelShot[]) : undefined,
          }),
        ),
    },
    {
      name: 'reel_check',
      description:
        'Deterministic ~10 ms FK-aware kinematic linter (10 Hz). Propagates parent transforms down s3d_joint skeletons, skips intra-character sibling-joint collisions, and checks missing targets, groundClamp drops, foot_contact float, hand_drift on couple_orbit, inter-character/static collisions, camera occlusions, and framing coverage.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scene: { type: 'string', description: 'Optional scene name (defaults to active scene).' },
          reel: { type: 'string', description: 'Optional reel name (defaults to active reel).' },
          sampleHz: { type: 'number', description: 'Sampling rate in Hz (default 10, range 2..20).' },
          probeTimes: {
            type: 'array',
            items: { type: 'number' },
            description: 'Optional timestamps (s) for exact post-FK/IK numeric motion probe (<15 ms).',
          },
          probeNodes: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional actor/joint/anchor names to probe (returns worldOriginMm, worldCenterMm, motionDeltaMm & pairwise distances).',
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderJson,
      },
      execute: (args: Json) =>
        wrap(() =>
          service.check(strOpt(args.scene), strOpt(args.reel), numOpt(args.sampleHz) ?? 10, {
            probeTimes: Array.isArray(args.probeTimes)
              ? (args.probeTimes.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)))
              : undefined,
            probeNodes: Array.isArray(args.probeNodes)
              ? (args.probeNodes.filter((v): v is string => typeof v === 'string' && v.trim().length > 0))
              : undefined,
          }),
        ),
    },
    {
      name: 'reel_clone',
      description:
        'Clone choreography cues (and optionally camera shots) from one named reel to another in a single call (e.g. copy "trailer" choreography onto "idle" with includeShots: false and loop: true without resending cues).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scene: { type: 'string', description: 'Optional scene name (defaults to active scene).' },
          from: { type: 'string', description: 'Source reel name (e.g. "trailer").' },
          to: { type: 'string', description: 'Target reel name (e.g. "idle").' },
          includeCues: { type: 'boolean', description: 'Copy cues from source reel (default true).' },
          includeShots: { type: 'boolean', description: 'Copy camera shots from source reel (default true).' },
          loop: { type: 'boolean', description: 'Optional loop override on the cloned reel.' },
          durationS: { type: 'number', description: 'Optional duration override on the cloned reel.' },
          overwrite: { type: 'boolean', description: 'Overwrite target reel if it already exists (default true).' },
        },
        required: ['from', 'to'],
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderJson,
      },
      execute: (args: Json) =>
        wrap(() =>
          service.clone({
            scene: strOpt(args.scene),
            from: strOpt(args.from) ?? '',
            to: strOpt(args.to) ?? '',
            includeCues: typeof args.includeCues === 'boolean' ? args.includeCues : undefined,
            includeShots: typeof args.includeShots === 'boolean' ? args.includeShots : undefined,
            loop: typeof args.loop === 'boolean' ? args.loop : undefined,
            durationS: numOpt(args.durationS),
            overwrite: typeof args.overwrite === 'boolean' ? args.overwrite : undefined,
          }),
        ),
    },
    {
      name: 'reel_preview',
      description:
        'Render a 2x2 animated contact sheet (up to 4 timestamps) via the live browser WebGL stage (<300 ms, 0 bytes disk growth, 1:1 viewport parity) or headless Blender fallback. On vision-capable local models, attaches the 2x2 sheet natively so you can visually verify poses, framing, and motion directly (capped to 1 shot per unchanged reel state).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scene: { type: 'string', description: 'Optional scene name (defaults to active scene).' },
          reel: { type: 'string', description: 'Optional reel name (defaults to active reel).' },
          times: {
            type: 'array',
            items: { type: 'number' },
            description: 'Up to 4 timestamps in seconds to render into the 2x2 sheet (default: 4 evenly spread timestamps).',
          },
          camera: {
            description: 'Camera mode: "director" (default when shots exist), "auto" (studio 3/4 framing), or { azimuthDeg, elevationDeg, subject?, lensMm? }.',
            oneOf: [
              { type: 'string', enum: ['director', 'auto'] },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  azimuthDeg: { type: 'number' },
                  elevationDeg: { type: 'number' },
                  subject: { type: 'string' },
                  lensMm: { type: 'number' },
                  framingFactor: { type: 'number' },
                },
              },
            ],
          },
          size: { type: 'integer', description: 'Per-tile render resolution in px (256..512, default 448 for 2x2 or 320 for 3x3/4x2).' },
          layout: {
            type: 'string',
            enum: ['2x2', '3x3', '4x2'],
            description: 'Contact-sheet grid layout: "2x2" (default 4 frames), "4x2" (8-frame motion filmstrip), or "3x3" (9-frame motion filmstrip).',
          },
          safeFrame: {
            description: 'Overlay 9:16 center-third dual-delivery safe-frame guide lines on 16:9 preview tiles ("9:16" / true, or "off" / false; defaults to reel.safeFrame).',
            oneOf: [
              { type: 'string', enum: ['9:16', 'off'] },
              { type: 'boolean' },
            ],
          },
          pilot: { type: 'boolean', description: 'Optional legacy external VLM critique (default false — native vision attaches the image directly).' },
          focus: { type: 'string', description: 'Optional focus hint when pilot: true.' },
          source: {
            type: 'string',
            enum: ['auto', 'browser', 'blender'],
            description: 'Snapshot source: "auto" (default: live browser WebGL canvas if open, else Blender), "browser", or "blender".',
          },
          force: { type: 'boolean', description: 'Bypass 1-shot-per-reel cap on an unchanged reel.' },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderPreviewOutput,
      },
      execute: (args: Json, exec?: any) =>
        wrap(async () => {
          const wantPilot = args.pilot === true
          const preGate = await resolveNativeVisionGate(
            ctx,
            exec,
            visionProviders,
            visualTurnCounts,
            maxVisualPerTurn,
            sessionTurns,
            visionModels,
          )
          if (!wantPilot && (!preGate.allowed || !preGate.attachments)) {
            return {
              ok: true,
              skipped: true,
              visualAttached: false,
              visionBlockedReason: preGate.reason ?? 'native vision unavailable',
            }
          }
          const report = await service.preview({
            scene: strOpt(args.scene),
            reel: strOpt(args.reel),
            times: numArrayOpt(args.times),
            layout:
              args.layout === '2x2' || args.layout === '3x3' || args.layout === '4x2'
                ? args.layout
                : undefined,
            camera: cameraOpt(args.camera),
            size: numOpt(args.size),
            safeFrame: normalizeSafeFrameMode(args.safeFrame),
            pilot: typeof args.pilot === 'boolean' ? args.pilot : undefined,
            focus: strOpt(args.focus),
            source:
              args.source === 'browser' || args.source === 'blender' || args.source === 'auto'
                ? args.source
                : undefined,
            force: typeof args.force === 'boolean' ? args.force : undefined,
          })
          const { imageDataUrl, ...clean } = report
          if (!report.ok || report.skipped || !imageDataUrl) {
            return { ...clean, visualAttached: false }
          }
          const gate = preGate
          if (!gate.allowed || !gate.attachments) {
            return {
              ...clean,
              visualAttached: false,
              visionBlockedReason: gate.reason ?? 'native vision unavailable',
            }
          }
          const parsed = parseDataUrl(imageDataUrl)
          if (!parsed) {
            return { ...clean, visualAttached: false, visionBlockedReason: 'invalid snapshot image encoding' }
          }
          try {
            const ref = await gate.attachments.saveImage({
              data: parsed.bytes,
              mediaType: parsed.mediaType,
              name: `${report.scene}-${report.reel}-preview.${parsed.mediaType === 'image/png' ? 'png' : 'jpg'}`,
            })
            if (gate.turnKey) {
              visualTurnCounts.set(gate.turnKey, (visualTurnCounts.get(gate.turnKey) ?? 0) + 1)
            }
            return {
              ...clean,
              visualAttached: true,
              image: {
                attachmentId: ref.attachmentId,
                mediaType: ref.mediaType,
                bytes: ref.bytes,
                width: ref.width,
                height: ref.height,
                ...(ref.name !== undefined ? { name: ref.name } : {}),
                ...(ref.originalDimensions !== undefined ? { originalDimensions: { ...ref.originalDimensions } } : {}),
              },
            }
          } catch (err) {
            return {
              ...clean,
              visualAttached: false,
              visionBlockedReason: `attachment save failed: ${msg(err)}`,
            }
          }
        }),
    },
    {
      name: 'reel_export',
      description:
        'Export a Director Cut MP4 video of a named reel via headless Blender EEVEE (including World Skydome & per-actor wireframe/bbox-cage overrides) + FFmpeg H.264, automatically writing text-card timing sidecars (.json wk.textcards.v1 + .srt when textCards / verb:"text_card" cues exist) alongside the MP4. Runs asynchronously: call with action="start" (default) to launch, action="status" to poll progress & get outPath/downloadUrl/sidecars, or action="cancel" to stop.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['start', 'status', 'cancel'],
            description: 'Export lifecycle action: "start" (default), "status", or "cancel".',
          },
          jobId: { type: 'string', description: 'Export job id for action="status" or action="cancel" (defaults to active/latest job).' },
          scene: { type: 'string', description: 'Optional scene name (defaults to active scene).' },
          reel: { type: 'string', description: 'Optional reel name (defaults to active reel).' },
          preset: {
            type: 'string',
            enum: ['360p', '480p', '720p', '1080p', 'square'],
            description: 'Resolution preset: "360p" (640x360), "480p" (854x480, fast CPU dailies), "720p" (1280x720, default), "1080p" (1920x1080), or "square" (720x720).',
          },
          quality: {
            type: 'string',
            enum: ['draft', 'standard', 'cinema'],
            description:
              'Render speed/quality: "draft" (8 EEVEE samples, 12fps default, fastest), "standard" (16 samples, raytracing off, default), or "cinema" (48 samples, full EEVEE).',
          },
          fps: { type: 'integer', description: 'Frames per second (6..60; defaults to reel.stepFps or 24; 15 for draft).' },
          camera: {
            type: 'string',
            enum: ['director', 'auto'],
            description: 'Camera mode: "director" (default when shots exist) or "auto".',
          },
          crf: { type: 'integer', description: 'H.264 CRF quality (14..32, lower=sharper, default 18).' },
          renderDevice: {
            type: 'string',
            enum: ['cpu', 'gpu', 'auto'],
            description:
              'Blender render device: "cpu" (default, GPU-safe when local LLMs use VRAM), "gpu" (hardware GPU, 20-50x faster for 720p/1080p/cinema when VRAM is free, e.g. with remote models), or "auto" (inherit host env).',
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: renderJson,
      },
      execute: (args: Json) =>
        wrap(async () => {
          const action = args.action === 'status' || args.action === 'cancel' ? args.action : 'start'
          if (action === 'status') {
            return service.getExportStatus(strOpt(args.jobId))
          }
          if (action === 'cancel') {
            return service.cancelExport(strOpt(args.jobId))
          }
          const preset: ReelExportPreset =
            args.preset === '360p' || args.preset === '480p' || args.preset === '1080p' || args.preset === 'square'
              ? (args.preset as ReelExportPreset)
              : '720p'
          const quality: ReelExportQuality =
            args.quality === 'draft' || args.quality === 'cinema' ? (args.quality as ReelExportQuality) : 'standard'
          const renderDevice: ReelRenderDevice | undefined =
            args.renderDevice === 'cpu' || args.renderDevice === 'gpu' || args.renderDevice === 'auto'
              ? (args.renderDevice as ReelRenderDevice)
              : undefined
          return service.startExport({
            scene: strOpt(args.scene),
            reel: strOpt(args.reel),
            preset,
            quality,
            fps: numOpt(args.fps),
            camera: cameraOpt(args.camera),
            crf: numOpt(args.crf),
            renderDevice,
          })
        }),
    },
  ]
}

export function apply(ctx: any, rawConfig?: Record<string, unknown>): void {
  const storeDir = resolve(
    typeof rawConfig?.storeDir === 'string' && rawConfig.storeDir.trim()
      ? rawConfig.storeDir.trim()
      : process.env.SPRUE_STORE_DIR?.trim() || join(process.cwd(), '.dsh', 'sprue'),
  )
  const svcCfg: ReelServiceConfig = {
    storeDir,
    ...(typeof rawConfig?.pythonBin === 'string' && rawConfig.pythonBin.trim()
      ? { pythonBin: rawConfig.pythonBin.trim() }
      : {}),
    ...(typeof rawConfig?.ffmpegBin === 'string' && rawConfig.ffmpegBin.trim()
      ? { ffmpegBin: rawConfig.ffmpegBin.trim() }
      : {}),
    ...(rawConfig?.videoEncoder && typeof rawConfig.videoEncoder === 'object'
      ? { videoEncoder: rawConfig.videoEncoder as ReelServiceConfig['videoEncoder'] }
      : {}),
    ...(typeof rawConfig?.renderScriptPath === 'string' && rawConfig.renderScriptPath.trim()
      ? { renderScriptPath: rawConfig.renderScriptPath.trim() }
      : {}),
    renderDevice: (() => {
      const raw = rawConfig?.renderDevice ?? process.env.REEL_RENDER_DEVICE ?? process.env.SPRUE_RENDER_DEVICE
      return raw === 'gpu' || raw === 'auto' ? raw : 'cpu'
    })(),
    ...(rawConfig?.pilot && typeof rawConfig.pilot === 'object'
      ? { pilot: rawConfig.pilot as ReelServiceConfig['pilot'] }
      : {}),
    ...(typeof rawConfig?.renderFramesFn === 'function'
      ? { renderFramesFn: rawConfig.renderFramesFn as ReelServiceConfig['renderFramesFn'] }
      : {}),
    ...(typeof rawConfig?.fetchImpl === 'function'
      ? { fetchImpl: rawConfig.fetchImpl as typeof fetch }
      : {}),
  }
  const service = new ReelService(svcCfg)

  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('reel', service)
    } catch {
      /* ignore duplicate provide in test harnesses */
    }
  }

  // Attach dsh-sprue peer when present so activeScene, storeDir, pythonBin & pilot stay 100% synced
  withOptionalService<SpruePeerLike>(
    ctx,
    'sprue',
    (v): v is SpruePeerLike => Boolean(v && typeof v === 'object'),
    (innerCtx, sprueSvc) => {
      service.attachSpruePeer(sprueSvc)
      if (typeof innerCtx.effect === 'function') {
        innerCtx.effect(() => () => service.attachSpruePeer(null))
      }
    },
  )

  // Attach dsh-kitbox peer when present so verb:"action" hydrates sealed wk.action.v1 clips from vault.db
  withOptionalService<KitboxPeerLike>(
    ctx,
    'kitbox',
    (v): v is KitboxPeerLike => Boolean(v && typeof v === 'object'),
    (innerCtx, kitboxSvc) => {
      service.attachKitboxPeer(kitboxSvc)
      if (typeof innerCtx.effect === 'function') {
        innerCtx.effect(() => () => service.attachKitboxPeer(null))
      }
    },
  )

  const visionProviders: string[] = Array.isArray(rawConfig?.visionProviders)
    ? (rawConfig.visionProviders as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [...DEFAULT_VISION_PROVIDERS]
  const visionModels: string[] = Array.isArray(rawConfig?.visionModels)
    ? (rawConfig.visionModels as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : []
  const maxVisualPerTurn =
    typeof rawConfig?.maxVisualPerTurn === 'number' && Number.isFinite(rawConfig.maxVisualPerTurn) && rawConfig.maxVisualPerTurn >= 1
      ? Math.trunc(rawConfig.maxVisualPerTurn)
      : DEFAULT_MAX_VISUAL_PER_TURN

  // Register 7 closed-schema agent tools
  withOptionalService<{ register: (def: any) => () => void }>(
    ctx,
    'tools',
    (v): v is { register: (def: any) => () => void } => Boolean(v && typeof (v as any).register === 'function'),
    (innerCtx, tools) => {
      const defs = buildToolDefs(service, innerCtx, visionProviders, maxVisualPerTurn, visionModels)
      const disposers = defs.map((def) => tools.register(def))
      if (typeof innerCtx.effect === 'function') {
        innerCtx.effect(() => () => {
          for (const d of disposers) {
            try {
              d()
            } catch {
              /* ignore */
            }
          }
        })
      }
    },
  )

  // Register HTTP routes + standalone pop-out player
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const playerJsPath = join(pkgRoot, 'lib', 'player.js')

  withOptionalService<{ register: (route: any) => () => void }>(
    ctx,
    'webServer',
    (v): v is { register: (route: any) => () => void } => Boolean(v && typeof (v as any).register === 'function'),
    (innerCtx, webServer) => {
      const routes: Array<{ path: string; handler: (req: any, res: any) => Promise<void> }> = [
        {
          path: '/api/reel/health',
          handler: async (_req, res) => {
            sendJson(res, 200, { ok: true, plugin: PLUGIN_NAME, version: PLUGIN_VERSION })
          },
        },
        {
          path: '/api/reel/api',
          handler: async (req, res) => {
            const q = queryParams(req)
            sendJson(res, 200, service.api(q.get('topic') ?? undefined))
          },
        },
        {
          path: '/api/reel/state',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              if (q.get('client') === 'live') {
                service.markBrowserHeartbeat(q.get('scene'))
              }
              const payload = await service.state(q.get('scene') ?? undefined, q.get('reel') ?? undefined)
              sendJson(res, 200, payload)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/snapshot/pending',
          handler: async (_req, res) => {
            const pending = service.getPendingSnapshot()
            sendJson(res, 200, { ok: true, pending })
          },
        },
        {
          path: '/api/reel/snapshot/submit',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req, 6 * 1024 * 1024)
              const id = strOpt(body.id)
              const images = Array.isArray(body.images) ? (body.images as string[]) : []
              if (!id) return sendJson(res, 400, { ok: false, error: 'missing snapshot id' })
              const accepted = service.submitBrowserSnapshot(id, images)
              sendJson(res, 200, { ok: true, accepted })
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/list',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const payload = await service.listReels(q.get('scene') ?? undefined)
              sendJson(res, 200, { ok: true, ...payload })
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/active',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const reel = strOpt(body.reel)
              if (!reel) return sendJson(res, 400, { ok: false, error: 'missing reel name' })
              const out = await service.setActiveReel(reel, strOpt(body.scene))
              sendJson(res, 200, { ok: true, ...out })
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/save',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const spec = body.spec as ReelSpec | undefined
              if (!spec || typeof spec !== 'object') {
                return sendJson(res, 400, { ok: false, error: 'missing spec' })
              }
              const out = await service.saveReel(spec, strOpt(body.scene))
              sendJson(res, 200, { ok: true, ...out })
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/direct',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const out = await service.direct({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                cloneFrom: strOpt(body.cloneFrom),
                durationS: numOpt(body.durationS),
                loop: typeof body.loop === 'boolean' ? body.loop : undefined,
                stepFps: body.stepFps === null ? null : numOpt(body.stepFps),
                bpm: body.bpm === null ? null : numOpt(body.bpm),
                beatsPerBar: body.beatsPerBar === null ? null : numOpt(body.beatsPerBar),
                jitterMm: numOpt(body.jitterMm),
                jitterDeg: numOpt(body.jitterDeg),
                safeFrame: body.safeFrame === null ? null : normalizeSafeFrameMode(body.safeFrame),
                mode: body.mode === 'replace' ? 'replace' : 'merge',
                removeIds: Array.isArray(body.removeIds) ? (body.removeIds as string[]) : undefined,
                removeTextCardIds: Array.isArray(body.removeTextCardIds) ? (body.removeTextCardIds as string[]) : undefined,
                textCards: Array.isArray(body.textCards) ? (body.textCards as ReelTextCard[]) : undefined,
                cues: Array.isArray(body.cues) ? (body.cues as ReelCue[]) : undefined,
              })
              sendJson(res, 200, out)
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/clone',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const from = strOpt(body.from)
              const to = strOpt(body.to)
              if (!from || !to) return sendJson(res, 400, { ok: false, error: 'missing from or to reel name' })
              const out = await service.clone({
                scene: strOpt(body.scene),
                from,
                to,
                includeCues: typeof body.includeCues === 'boolean' ? body.includeCues : undefined,
                includeShots: typeof body.includeShots === 'boolean' ? body.includeShots : undefined,
                loop: typeof body.loop === 'boolean' ? body.loop : undefined,
                durationS: numOpt(body.durationS),
                overwrite: typeof body.overwrite === 'boolean' ? body.overwrite : undefined,
              })
              sendJson(res, 200, out)
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/camera',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const out = await service.camera({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                durationS: numOpt(body.durationS),
                background:
                  body.background === null
                    ? null
                    : typeof body.background === 'string' || (body.background && typeof body.background === 'object')
                      ? (body.background as ReelBackgroundSpec | ReelBackgroundPreset)
                      : undefined,
                backgroundScope: body.backgroundScope === 'scene' ? 'scene' : 'reel',
                safeFrame: body.safeFrame === null ? null : normalizeSafeFrameMode(body.safeFrame),
                mode: body.mode === 'replace' ? 'replace' : 'merge',
                removeIds: Array.isArray(body.removeIds) ? (body.removeIds as string[]) : undefined,
                shots: Array.isArray(body.shots) ? (body.shots as ReelShot[]) : undefined,
              })
              sendJson(res, 200, out)
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/background',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const rawBg =
                body.background === null
                  ? null
                  : typeof body.background === 'string' || (body.background && typeof body.background === 'object')
                    ? (body.background as ReelBackgroundSpec | ReelBackgroundPreset)
                    : undefined
              if (rawBg === undefined) {
                return sendJson(res, 400, { ok: false, error: 'missing background preset or spec' })
              }
              const out = await service.setBackground({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                background: rawBg,
                scope: body.scope === 'scene' ? 'scene' : 'reel',
              })
              sendJson(res, 200, out)
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/background/image',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const img = await service.readBackgroundImage(q.get('scene') ?? undefined, q.get('reel') ?? undefined)
              if (!img) {
                return sendJson(res, 404, { ok: false, error: 'no 360° skydome image configured for this scene/reel' })
              }
              res.statusCode = 200
              res.setHeader('cache-control', 'no-store')
              res.setHeader('content-type', img.contentType)
              res.setHeader('content-length', img.buffer.length)
              res.end(img.buffer)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/background/upload',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req, 48 * 1024 * 1024)
              const filename = strOpt(body.filename) ?? 'skydome.png'
              const dataBase64 = strOpt(body.dataBase64)
              if (!dataBase64) return sendJson(res, 400, { ok: false, error: 'missing dataBase64' })
              const out = await service.uploadBackgroundImage({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                scope: body.scope === 'reel' ? 'reel' : 'scene',
                filename,
                dataBase64,
                rotationDeg: numOpt(body.rotationDeg),
                strength: numOpt(body.strength),
              })
              sendJson(res, 200, out)
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/delete',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const reel = strOpt(body.reel)
              if (!reel) return sendJson(res, 400, { ok: false, error: 'missing reel name' })
              const out = await service.deleteReel(reel, strOpt(body.scene))
              sendJson(res, 200, { ok: true, ...out })
            } catch (err) {
              sendJson(res, 400, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/check',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const hzRaw = q.get('sampleHz')
              const hz = hzRaw ? Number(hzRaw) : 10
              const report = await service.check(
                q.get('scene') ?? undefined,
                q.get('reel') ?? undefined,
                Number.isFinite(hz) ? hz : 10,
              )
              sendJson(res, 200, report)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/preview',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const out = await service.preview({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                times: numArrayOpt(body.times),
                camera: cameraOpt(body.camera),
                size: numOpt(body.size),
                safeFrame: normalizeSafeFrameMode(body.safeFrame),
                pilot: typeof body.pilot === 'boolean' ? body.pilot : undefined,
                focus: strOpt(body.focus),
              })
              sendJson(res, out.ok ? 200 : 400, out)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/export',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const preset: ReelExportPreset =
                body.preset === '360p' ||
                body.preset === '480p' ||
                body.preset === '1080p' ||
                body.preset === 'square'
                  ? (body.preset as ReelExportPreset)
                  : '720p'
              const quality: ReelExportQuality =
                body.quality === 'draft' || body.quality === 'cinema' ? (body.quality as ReelExportQuality) : 'standard'
              const renderDevice: ReelRenderDevice | undefined =
                body.renderDevice === 'cpu' || body.renderDevice === 'gpu' || body.renderDevice === 'auto'
                  ? (body.renderDevice as ReelRenderDevice)
                  : undefined
              const out = await service.startExport({
                scene: strOpt(body.scene),
                reel: strOpt(body.reel),
                preset,
                quality,
                width: numOpt(body.width),
                height: numOpt(body.height),
                fps: numOpt(body.fps),
                camera: cameraOpt(body.camera),
                crf: numOpt(body.crf),
                renderDevice,
              })
              sendJson(res, out.ok ? 202 : 400, out)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/export/status',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const out = await service.getExportStatus(q.get('id') ?? undefined)
              sendJson(res, out.ok ? 200 : 404, out)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/export/cancel',
          handler: async (req, res) => {
            try {
              const body = await readJsonBody(req)
              const out = service.cancelExport(strOpt(body.id))
              sendJson(res, out.ok ? 200 : 400, out)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/exports',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const out = await service.listExports(q.get('scene') ?? undefined)
              sendJson(res, 200, out)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/export/download',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const id = q.get('id')?.trim()
              const filenameParam = q.get('file')?.trim()
              let file: { filename: string; bytes: Uint8Array } | null = null
              if (id) {
                file = await service.readExportFile(id)
              } else if (filenameParam) {
                file = await service.readExportFileByName(q.get('scene') ?? undefined, filenameParam)
              } else {
                return sendJson(res, 400, { ok: false, error: 'missing export job id or file parameter' })
              }
              if (!file) return sendJson(res, 404, { ok: false, error: 'export file not found or not finished yet' })
              const total = file.bytes.byteLength
              const inline = q.get('inline') === '1'
              const disp = inline ? 'inline' : `attachment; filename="${file.filename.replace(/"/g, '')}"`
              const contentType = file.filename.endsWith('.webm')
                ? 'video/webm'
                : file.filename.endsWith('.srt')
                  ? 'application/x-subrip; charset=utf-8'
                  : file.filename.endsWith('.json')
                    ? 'application/json; charset=utf-8'
                    : 'video/mp4'
              res.setHeader('cache-control', 'no-store')
              res.setHeader('content-type', contentType)
              res.setHeader('accept-ranges', 'bytes')
              res.setHeader('content-disposition', disp)
              const rangeHdr = typeof req.headers?.range === 'string' ? req.headers.range : ''
              const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHdr.trim())
              if (m) {
                const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2] || 0))
                const end = m[2] && m[1] ? Math.min(total - 1, Number(m[2])) : total - 1
                if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
                  res.statusCode = 416
                  res.setHeader('content-range', `bytes */${total}`)
                  res.end()
                  return
                }
                const slice = file.bytes.subarray(start, end + 1)
                res.statusCode = 206
                res.setHeader('content-range', `bytes ${start}-${end}/${total}`)
                res.setHeader('content-length', slice.byteLength)
                res.end(slice)
                return
              }
              res.statusCode = 200
              res.setHeader('content-length', total)
              res.end(file.bytes)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/sidecar',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const fmt = q.get('format')?.toLowerCase() === 'srt' ? 'srt' : 'json'
              const fpsRaw = q.get('fps')
              const fps = fpsRaw ? Number(fpsRaw) : undefined
              const out = await service.getTextCardSidecar(
                q.get('scene') ?? undefined,
                q.get('reel') ?? undefined,
                fmt,
                typeof fps === 'number' && Number.isFinite(fps) ? fps : undefined,
              )
              const buf = Buffer.from(out.body, 'utf8')
              res.statusCode = 200
              res.setHeader('cache-control', 'no-store')
              res.setHeader('content-type', out.contentType)
              if (q.get('download') === '1') {
                res.setHeader('content-disposition', `attachment; filename="${out.filename.replace(/"/g, '')}"`)
              }
              res.setHeader('content-length', buf.byteLength)
              res.end(buf)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/glb',
          handler: async (req, res) => {
            try {
              const q = queryParams(req)
              const glb = await service.readGlb(q.get('scene') ?? undefined)
              if (!glb) return sendJson(res, 404, { ok: false, error: 'no compiled asset.glb for scene' })
              res.statusCode = 200
              res.setHeader('cache-control', 'no-store')
              res.setHeader('content-type', 'model/gltf-binary')
              res.setHeader('content-length', glb.bytes.byteLength)
              res.end(glb.bytes)
            } catch (err) {
              sendJson(res, 500, { ok: false, error: msg(err) })
            }
          },
        },
        {
          path: '/api/reel/player',
          handler: async (_req, res) => {
            res.statusCode = 200
            res.setHeader('cache-control', 'no-store')
            res.setHeader('content-type', 'text/html; charset=utf-8')
            res.setHeader('content-length', Buffer.byteLength(STANDALONE_PLAYER_HTML))
            res.end(STANDALONE_PLAYER_HTML)
          },
        },
        {
          path: '/api/reel/player.js',
          handler: async (_req, res) => {
            try {
              const js = await readFile(playerJsPath)
              res.statusCode = 200
              res.setHeader('cache-control', 'no-store')
              res.setHeader('content-type', 'application/javascript; charset=utf-8')
              res.setHeader('content-length', js.byteLength)
              res.end(js)
            } catch (err) {
              sendJson(res, 404, { ok: false, error: `player bundle missing: ${msg(err)}` })
            }
          },
        },
      ]

      const disposers = routes.map((r) => webServer.register({ kind: 'exact', path: r.path, handler: r.handler }))
      if (typeof innerCtx.effect === 'function') {
        innerCtx.effect(() => () => {
          for (const d of disposers) {
            try {
              d()
            } catch {
              /* ignore */
            }
          }
        })
      }
    },
  )
}
