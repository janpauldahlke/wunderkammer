/**
 * dsh-sprue host face — Cordis plugin (Node ESM, @deepseek-ai/* external).
 * M3: agent tools (sprue_*) + HTTP routes (/api/sprue/*) over the pure core.
 *
 * MVP laws honored here:
 * - L33: the LLM is a pluggable OpenAI-compatible `draft_provider` (resolved
 *   in ./config.ts) — never hardcoded to one model.
 * - L75 Fail-Open ≠ Fail-Silent: every observer error is recorded on the
 *   tracker and surfaced via /api/sprue/health (observerErrors/lastObserverError).
 * - Storage: sprue writes only under cfg.storeDir / cfg.exportDir (its own
 *   namespace) — never another plugin's directory.
 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { PLUGIN_NAME } from '../shared/types.ts'
import { getSprueApiRef, SPRUE_API_TOPICS } from '../core/api-ref.ts'
import { resolveSprueConfig, type SprueConfig } from './config.ts'
import { compactBuildForTool, ObserverTracker, SprueService, type GenerateInput } from './service.ts'

export { resolveSprueConfig } from './config.ts'
export type { SprueConfig, SprueProviderConfig } from './config.ts'
export { compactBuildForTool, ObserverTracker, SprueService, createSprueService, TOOL_PARTS_CAP } from './service.ts'
export type { SprueServiceDeps, BuildOutput, GenerateInput, ObserverEntry } from './service.ts'

export const name = PLUGIN_NAME
export const inject: string[] = []

// ------------------------------------------------------------------ helpers

type Json = Record<string, unknown>

function renderJson(_args: unknown, value: unknown) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

const DEFAULT_VISION_PROVIDERS = ['llama-local', 'akqui-litellm'] as const
const DEFAULT_MAX_VISUAL_PER_TURN = 2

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
): Promise<{ allowed: boolean; reason?: string; attachments?: any; turnKey?: string }> {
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
        return { allowed: false, reason: `model "${model}" does not declare image input` }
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

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function sendJson(res: any, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function readBody(req: any, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error(`body exceeds ${limit} bytes`))
        try {
          req.destroy()
        } catch {
          /* noop */
        }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJsonBody(req: any, limit = 1024 * 1024): Promise<Json> {
  const buf = await readBody(req, limit)
  if (buf.length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(buf.toString('utf8'))
  } catch {
    const err = new Error('invalid JSON body') as Error & { status?: number }
    err.status = 400
    throw err
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Json) : {}
}

const CONTENT_TYPES: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.stl': 'model/stl',
  '.obj': 'text/plain; charset=utf-8',
  '.png': 'image/png',
}

async function sendFile(res: any, filePath: string): Promise<void> {
  const data = await readFile(filePath)
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase()
  res.statusCode = 200
  res.setHeader('content-type', CONTENT_TYPES[ext] ?? 'application/octet-stream')
  res.setHeader('content-disposition', `attachment; filename="${basename(filePath)}"`)
  res.setHeader('content-length', data.byteLength)
  res.end(data)
}

// -------------------------------------------------------------------- tools

/**
 * Linguistic tool taxonomy under the single `sprue_*` top-level namespace:
 * - `draft`  — Draft & Edit: generate, build, inspect, read/patch one Sand3D program
 * - `store`  — Store & IO: checkpoint, load, import, export, remove models on disk
 * - `pilot`  — Pilot control loop: ephemeral stills (sprue_preview) + VLM verdict (sprue_pilot)
 */
export const SPRUE_TOOL_CATALOGS = {
  draft: ['sprue_api', 'sprue_generate', 'sprue_build', 'sprue_inspect', 'sprue_read_part', 'sprue_patch_part', 'sprue_compress'] as const,
  store: ['sprue_scene', 'sprue_save', 'sprue_load', 'sprue_import', 'sprue_export', 'sprue_remove'] as const,
  pilot: ['sprue_preview', 'sprue_pilot', 'sprue_health'] as const,
} as const

/** Tools hidden when cfg.studioMode === true (superseded by sprue_scene + dsh-kitbox). */
const STUDIO_MODE_HIDDEN_TOOLS = new Set(['sprue_save', 'sprue_load', 'sprue_remove'])

interface ToolDef {
  name: string
  description: string
  parameters: Json
  output: { schema: Json; render: (args: unknown, value: unknown) => unknown }
  execute: (args: Json, exec?: any) => Promise<unknown>
}

const EMPTY_OBJECT_SCHEMA: Json = { type: 'object', additionalProperties: false, properties: {} }

function strOpt(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v : undefined
}

function intOpt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : undefined
}

function buildToolDefs(
  service: SprueService,
  observer: ObserverTracker,
  ctx?: any,
  visionProviders: readonly string[] = DEFAULT_VISION_PROVIDERS,
  maxVisualPerTurn = DEFAULT_MAX_VISUAL_PER_TURN,
  visionModels: readonly string[] = [],
): ToolDef[] {
  const guard = async (where: string, run: () => Promise<unknown>): Promise<unknown> => {
    try {
      return await run()
    } catch (err) {
      observer.record(where, err)
      return { ok: false, error: msg(err) }
    }
  }
  const visualTurnCounts = new Map<string, number>()
  const sessionTurns = new Map<string, number>()
  attachSessionTurnTracker(ctx, sessionTurns)

  return [
    // ── Catalog 1: [sprue · draft] — Draft & Edit (single-model program lifecycle) ──
    {
      name: 'sprue_api',
      description:
        '[sprue · draft] Read-only Sand3D 1.7.0 API quick-reference (exact signatures, diameter conventions, material presets, light lux/lm rules, face names, displace/waves meta-patterns, and common gotchas). Call before guessing any Sand3D verb or kwarg.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          topic: {
            type: 'string',
            enum: [...SPRUE_API_TOPICS],
            description:
              'Reference topic to return (default "all"). Use a specific topic for compact output: primitives, placement, materials, lights, joints, terrain, water, gotchas.',
          },
        },
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) => guard('sprue_api', async () => getSprueApiRef(strOpt(args.topic))),
    },
    {
      name: 'sprue_generate',
      description:
        '[sprue · draft] Draft or context-redraft a parametric 3D model via the pluggable draft_provider → sand3d program.py → sidecar build. Use sprue_* tools only (never read workspace source or .dsh/sprue files). Pass contextPart (+ optional editInstruction) to re-draft one named sub-assembly while keeping the rest of program.py intact. Returns revision, named parts, and world bbox in mm (z-up).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          prompt: { type: 'string', description: 'Text description of the model or change to draft.' },
          images: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional reference images as data: URLs (vision input, max 4).',
          },
          largestDimension: {
            type: 'integer',
            description: 'Optional size constraint in mm (mutually exclusive with bbox).',
          },
          bbox: {
            type: 'object',
            description: 'Optional bounding box in mm (mutually exclusive with largestDimension).',
            additionalProperties: false,
            properties: {
              min: { type: 'array', items: { type: 'integer' } },
              max: { type: 'array', items: { type: 'integer' } },
            },
          },
          maxTokens: { type: 'integer', description: 'Draft completion cap (default from config).' },
          contextPart: {
            type: 'string',
            description:
              'Optional GLB node name (from @part:...) or def name to send as current-source context for targeted sub-assembly re-drafting.',
          },
          editInstruction: {
            type: 'string',
            description: 'Optional targeted edit instruction applied alongside contextPart (e.g. from @face:/@patch chips).',
          },
          shots: {
            type: 'integer',
            description: 'Optional parallel Best-of-N draft shots (1 = default single slot; 2–4 = parallel race when server runs -np N).',
          },
        },
        required: ['prompt'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) =>
        guard('sprue_generate', async () =>
          compactBuildForTool(
            (await service.generate({
              prompt: strOpt(args.prompt),
              ...(Array.isArray(args.images) ? { images: args.images.map(String) } : {}),
              ...(intOpt(args.largestDimension) !== undefined ? { largestDimension: intOpt(args.largestDimension) } : {}),
              ...(args.bbox !== null && typeof args.bbox === 'object' ? { bbox: args.bbox as GenerateInput['bbox'] } : {}),
              ...(intOpt(args.maxTokens) !== undefined ? { maxTokens: intOpt(args.maxTokens) } : {}),
              ...(strOpt(args.contextPart) !== undefined ? { contextPart: strOpt(args.contextPart) } : {}),
              ...(strOpt(args.editInstruction) !== undefined ? { editInstruction: strOpt(args.editInstruction) } : {}),
              ...(intOpt(args.shots) !== undefined ? { shots: intOpt(args.shots) } : {}),
            })) as unknown as Record<string, unknown>,
          ),
        ),
    },
    {
      name: 'sprue_build',
      description:
        '[sprue · draft] Rebuild the current sand3d program via the sidecar (after edits or to refresh the mesh). Returns revision, named parts, and world bbox in mm (z-up).',
      parameters: EMPTY_OBJECT_SCHEMA,
      output: { schema: { type: 'object' }, render: renderJson },
      execute: () =>
        guard('sprue_build', async () =>
          compactBuildForTool((await service.build()) as unknown as Record<string, unknown>),
        ),
    },
    {
      name: 'sprue_inspect',
      description:
        '[sprue · draft] Inspect the active design in one call (no filesystem reads needed): revision, build kind, named GLB parts with world bboxes (mm, z-up), resolved Sand3D z-up joints, total bbox, defined defs, and partHints. Pass optional `part` to filter to one part/def cleanly (~90% smaller output).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          part: {
            type: 'string',
            description: 'Optional part or def name filter (returns matching parts, joints, and partHints only).',
          },
        },
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) => guard('sprue_inspect', async () => compactBuildForTool(await service.inspect(strOpt(args.part)))),
    },
    {
      name: 'sprue_read_part',
      description:
        '[sprue · draft] Read full program.py or resolve one part by GLB node name (from @part:...) or def name via the Naming Law: returns the enclosing def source, exact verb snippet, and 1-based line range ready for sprue_patch_part.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          part: {
            type: 'string',
            description: 'Part name (GLB node name from @part:... or top-level def name); omit for the whole program.',
          },
        },
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) => guard('sprue_read_part', () => service.readPart(strOpt(args.part))),
    },
    {
      name: 'sprue_patch_part',
      description:
        '[sprue · draft] Primary Sand3D authoring & surgical edit tool: replace/seed the whole program (omit `part`) or patch one part’s enclosing `def` block (addressed by def name or GLB node name from @part:...), then auto-rebuild and return world bboxes in mm (z-up). Failed patches do NOT bump rev. Surgical single-part patches return compact affected-part bboxes by default (pass fullParts=true for all parts). Multi-def non-scratch scenes guard against accidental full-program overwrites (pass replaceWhole=true to force). Allowed imports: sand3d, numpy, math, random.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          part: {
            type: 'string',
            description: 'Def name or GLB node name to replace (resolves to its enclosing def); omit to replace the whole program.',
          },
          source: { type: 'string', description: 'Replacement source (a full `def <name>():` block, or whole program).' },
          note: { type: 'string', description: 'Optional revision note.' },
          expectedScene: {
            type: 'string',
            description: 'Optional active-scene guard; refuses the patch if the active scene differs.',
          },
          replaceWhole: {
            type: 'boolean',
            description: 'Required to intentionally replace a multi-def non-scratch scene with a much smaller full program.',
          },
          fullParts: {
            type: 'boolean',
            description: 'For surgical single-part edits, return the full scene parts list instead of compact changed-part bboxes.',
          },
        },
        required: ['source'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) =>
        guard('sprue_patch_part', async () =>
          compactBuildForTool(
            (await service.patch({
              part: strOpt(args.part),
              source: String(args.source ?? ''),
              note: strOpt(args.note),
              expectedScene: strOpt(args.expectedScene),
              replaceWhole: args.replaceWhole === true,
              fullParts: args.fullParts === true,
            })) as unknown as Record<string, unknown>,
          ),
        ),
    },

    // ── Catalog 2: [sprue · store] — Store & IO (scene lifecycle, persistence & disk exchange) ──
    {
      name: 'sprue_scene',
      description:
        '[sprue · store] Manage named workbench scenes: list all scenes/snapshots with rev & reelCount (list), create a fresh empty scene (new), open/reuse a safe scratch scene for probes (scratch), switch to another scene (switch), snapshot the current scene under a new name (save_as — snapshots and STAYS on the active scene by default; set switchTo=true to switch), clear the active stage (clear), or sweep regenerable build/stills caches from inactive scenes (sweep_cache).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'new', 'scratch', 'switch', 'save_as', 'clear', 'sweep_cache'],
            description: 'Scene operation to perform.',
          },
          scene: {
            type: 'string',
            description: 'Scene slug (required for new, switch, save_as; optional suffix for scratch).',
          },
          note: {
            type: 'string',
            description: 'Optional note when saving a scene snapshot (save_as).',
          },
          switchTo: {
            type: 'boolean',
            description: 'For save_as: whether to switch active scene to the saved snapshot (default false — snapshot and stay).',
          },
          expectedScene: {
            type: 'string',
            description: 'Optional active-scene guard for clear/save_as; refuses if active scene changed.',
          },
          olderThanDays: {
            type: 'number',
            description: 'For sweep_cache: prune inactive scene build/stills older than N days (default 3; 0 = all inactive scenes).',
          },
          dryRun: {
            type: 'boolean',
            description: 'For sweep_cache: preview bytes to be freed without deleting.',
          },
        },
        required: ['action'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) =>
        guard('sprue_scene', async () => {
          const action = String(args.action ?? '')
          const scene = strOpt(args.scene)
          const expectedScene = strOpt(args.expectedScene)
          if (action === 'list') return service.listScenes()
          if (action === 'scratch') return service.scratchScene(scene)
          if (action === 'clear') return service.clearScene({ expectedScene })
          if (action === 'sweep_cache') {
            return service.sweepBuildCache({
              olderThanDays: typeof args.olderThanDays === 'number' ? args.olderThanDays : undefined,
              dryRun: args.dryRun === true,
            })
          }
          if (!scene) return { ok: false, stage: 'store', error: `scene slug is required for action "${action}"` }
          if (action === 'new') return service.newScene(scene)
          if (action === 'switch') return service.switchScene(scene)
          if (action === 'save_as') {
            return service.saveSceneAs(scene, strOpt(args.note), {
              switchTo: args.switchTo === true,
              expectedScene,
            })
          }
          return { ok: false, stage: 'store', error: `unknown scene action "${action}"` }
        }),
    },
    {
      name: 'sprue_compress',
      description:
        '[sprue · draft] Deterministic static-mesh GLB compression (<50 ms) that merges un-animated static background meshes by material while keeping every s3d_joint/anchor rig, light, and reel-animated actor untouched (program.py & revs/ stay 100% intact). Never run silently — offer when compressionAdvisory fires, or call action="mute" when the user wants to finish sculpting slowly without reminders.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['analyze', 'apply', 'mute', 'unmute'],
            description: 'analyze = dry-run draw-call estimate; apply = merge static meshes in asset.glb; mute/unmute = silence or restore compression reminders on this scene.',
          },
          keepNames: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional extra node names to keep unmerged alongside auto-protected joints, lights, and reel actors.',
          },
          expectedScene: {
            type: 'string',
            description: 'Optional active-scene guard; refuses if active scene changed.',
          },
        },
        required: ['action'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) =>
        guard('sprue_compress', () => {
          const action = String(args.action ?? 'analyze')
          if (action !== 'analyze' && action !== 'apply' && action !== 'mute' && action !== 'unmute') {
            return Promise.resolve({ ok: false, stage: 'compress', error: `unknown action "${action}"` })
          }
          const keepNames = Array.isArray(args.keepNames)
            ? args.keepNames.filter((x): x is string => typeof x === 'string')
            : undefined
          return service.compress({ action, keepNames, expectedScene: strOpt(args.expectedScene) })
        }),
    },
    {
      name: 'sprue_save',
      description: '[sprue · store] Checkpoint the current program as a new revision in the store (no rebuild).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { note: { type: 'string', description: 'Optional revision note.' } },
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) => guard('sprue_save', () => service.save(strOpt(args.note))),
    },
    {
      name: 'sprue_load',
      description: '[sprue · store] Load the current program.py source and revision number from the store.',
      parameters: EMPTY_OBJECT_SCHEMA,
      output: { schema: { type: 'object' }, render: renderJson },
      execute: () => guard('sprue_load', () => service.load()),
    },
    {
      name: 'sprue_import',
      description:
        '[sprue · store] Import an existing .glb/.stl mesh file from disk as the active build (replaces the generated model; canonical 4-view stills are rendered for reference).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: 'Absolute path to a .glb or .stl file.' },
        },
        required: ['path'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) =>
        guard('sprue_import', async () => {
          const path = strOpt(args.path)
          if (!path) return { ok: false, stage: 'upload', error: 'path is required' }
          const data = await readFile(path)
          return service.importMesh({ name: basename(path), data: new Uint8Array(data) })
        }),
    },
    {
      name: 'sprue_export',
      description:
        '[sprue · store] Export the current build to <cwd>/sprue-exports/ as .glb, .stl, .obj, or four canonical .png views. ONLY call when the user explicitly asks to export/download files to disk — NEVER call just to preview or check your own render (use sprue_preview instead). URDF is not available in v0.1.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          format: { type: 'string', enum: ['glb', 'stl', 'obj', 'png'], description: 'Export format.' },
          name: { type: 'string', description: 'Output file base name (default "model").' },
        },
        required: ['format'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) =>
        guard('sprue_export', () =>
          service.exportMesh(String(args.format ?? ''), strOpt(args.name) ?? 'model'),
        ),
    },
    {
      name: 'sprue_remove',
      description:
        '[sprue · store] Delete a stored model (program, revision history, build, and stills) from the sprue store. Destructive and irreversible — export first if you may want it back.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          modelId: {
            type: 'string',
            description: 'Model id to delete — the store subdirectory name (e.g. "current"). Must be explicit.',
          },
        },
        required: ['modelId'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) => guard('sprue_remove', () => service.remove(strOpt(args.modelId))),
    },
    // ── Catalog 3: [sprue · pilot] — Pilot control loop (ephemeral visual checks & fast-shot decisions) ──
    {
      name: 'sprue_preview',
      description:
        '[sprue · pilot] Render a 2x2 4-angle contact sheet (3/4 Front, 3/4 Back, Side, Top) via the live browser Three.js stage (<250 ms, 0 disk bytes, WYSIWYG lighting) or headless Blender fallback. On vision-capable local models, attaches the 2x2 sheet natively so you can visually inspect silhouette, proportions, and lighting directly (capped to 1 visual shot per unchanged revision).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          source: {
            type: 'string',
            enum: ['auto', 'browser', 'blender'],
            description: 'Snapshot source: "auto" (live browser WebGL if open, else Blender), "browser", or "blender".',
          },
          size: {
            type: 'integer',
            description: 'Per-tile resolution in px (256..512, default 448).',
          },
          force: {
            type: 'boolean',
            description: 'Bypass 1-shot-per-revision cap on an unchanged revision.',
          },
        },
      },
      output: { schema: { type: 'object' }, render: renderPreviewOutput },
      execute: (args, exec) =>
        guard('sprue_preview', async () => {
          const gate = await resolveNativeVisionGate(
            ctx,
            exec,
            visionProviders,
            visualTurnCounts,
            maxVisualPerTurn,
            sessionTurns,
            visionModels,
          )
          if (!gate.allowed || !gate.attachments) {
            return {
              ok: true,
              skipped: true,
              visualAttached: false,
              visionBlockedReason: gate.reason ?? 'native vision unavailable',
            }
          }
          const report = await service.preview({
            source:
              args.source === 'browser' || args.source === 'blender' || args.source === 'auto'
                ? args.source
                : undefined,
            size: intOpt(args.size),
            force: args.force === true,
          })
          const { imageDataUrl, ...clean } = report
          if (!report.ok || report.skipped || typeof imageDataUrl !== 'string' || !imageDataUrl) {
            return { ...clean, visualAttached: false }
          }
          const parsed = parseDataUrl(imageDataUrl)
          if (!parsed) {
            return { ...clean, visualAttached: false, visionBlockedReason: 'invalid snapshot image encoding' }
          }
          try {
            const ref = await gate.attachments.saveImage({
              data: parsed.bytes,
              mediaType: parsed.mediaType,
              name: `${String(report.activeScene ?? 'scene')}-r${String(report.rev ?? 0)}-preview.${parsed.mediaType === 'image/png' ? 'png' : 'jpg'}`,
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
      name: 'sprue_pilot',
      description:
        '[sprue · pilot] Ask the configured pilotProvider (vision LLM, distinct from the draft provider) to judge the current build from fresh canonical stills. The parts+lights manifest is sent with the request so contextPart is chosen from real names. Returns a structured verdict {verdict: forward|reset|reshot_part, contextPart, brightness, colors, anomalies, notes} plus shot bookkeeping; a hallucinated contextPart comes back with contextPartValid: false and the legal set in validParts. Bounded: maxShots verdicts per revision (default 3) — change the model (generate/patch) to reset. The pilot gates geometry; the operator gates taste.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          focus: {
            type: 'string',
            description: 'Optional focus hint for the pilot (e.g. "check sun position and shadow side").',
          },
        },
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args) =>
        guard('sprue_pilot', () =>
          service.pilot({
            ...(strOpt(args.focus) !== undefined ? { focus: strOpt(args.focus) } : {}),
          }),
        ),
    },
    {
      name: 'sprue_health',
      description:
        '[sprue · pilot] Probe sprue store status, sidecar availability, observer errors, and live HTTP reachability/models of draftProvider and pilotProvider. Use this instead of bash/curl whenever diagnosing provider or build issues.',
      parameters: EMPTY_OBJECT_SCHEMA,
      output: { schema: { type: 'object' }, render: renderJson },
      execute: () => guard('sprue_health', () => service.health({ probeProviders: true })),
    },
  ]
}

interface ToolsLike {
  register(tool: ToolDef): () => void
}

function registerSprueTools(
  ctx: Context,
  tools: ToolsLike,
  service: SprueService,
  observer: ObserverTracker,
  visionProviders: readonly string[] = DEFAULT_VISION_PROVIDERS,
  maxVisualPerTurn = DEFAULT_MAX_VISUAL_PER_TURN,
  visionModels: readonly string[] = [],
): void {
  const studioMode = service.cfg.studioMode === true
  const draftEnabled = service.cfg.provider !== null
  const pilotEnabled = service.cfg.pilot !== null
  for (const def of buildToolDefs(service, observer, ctx, visionProviders, maxVisualPerTurn, visionModels)) {
    if (studioMode && STUDIO_MODE_HIDDEN_TOOLS.has(def.name)) continue
    if (studioMode && !draftEnabled && def.name === 'sprue_generate') continue
    if (studioMode && !pilotEnabled && def.name === 'sprue_pilot') continue
    try {
      const dispose = tools.register(def)
      ctx.effect(() => dispose, `${PLUGIN_NAME}: tool ${def.name}`)
    } catch (err) {
      observer.record(`tool:${def.name}`, err)
      ctx.logger?.(PLUGIN_NAME)?.warn?.('tool registration failed: %s', msg(err))
    }
  }
}

// ------------------------------------------------------------------- routes

type RouteHandler = (req: any, res: any) => Promise<void>

function buildRouteDefs(service: SprueService, cfg: SprueConfig, observer: ObserverTracker): Array<{ path: string; run: RouteHandler }> {
  const requireMethod = (req: any, method: string) => {
    if (req.method !== method) {
      const err = new Error(`${method} required`) as Error & { status?: number }
      err.status = 405
      throw err
    }
  }

  return [
    {
      path: '/api/sprue/health',
      run: async (_req, res) => {
        sendJson(res, 200, await service.health())
      },
    },
    {
      path: '/api/sprue/state',
      run: async (req, res) => {
        requireMethod(req, 'GET')
        service.recordBrowserHeartbeat()
        const st = await service.state()
        const etag = `"${st.activeScene ?? 'current'}:${st.rev ?? 0}:${st.buildKind ?? 'none'}:${st.buildStamp ?? ''}:${st.programChars ?? 0}"`
        res.setHeader('etag', etag)
        const inm = req.headers?.['if-none-match']
        if (typeof inm === 'string' && inm.trim() === etag) {
          res.statusCode = 304
          res.setHeader('cache-control', 'no-store')
          res.end()
          return
        }
        sendJson(res, 200, st)
      },
    },
    {
      path: '/api/sprue/snapshot/pending',
      run: async (req, res) => {
        requireMethod(req, 'GET')
        const pending = service.pollPendingSnapshot()
        sendJson(res, 200, { ok: true, pending })
      },
    },
    {
      path: '/api/sprue/snapshot/submit',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        const body = await readJsonBody(req, 8 * 1024 * 1024)
        const id = typeof body.id === 'string' ? body.id : ''
        const image = typeof body.image === 'string' ? body.image : null
        if (!id) {
          sendJson(res, 400, { ok: false, error: 'missing snapshot id' })
          return
        }
        const accepted = service.submitBrowserSnapshot(id, image)
        sendJson(res, 200, { ok: true, accepted })
      },
    },
    {
      path: '/api/sprue/glb',
      run: async (req, res) => {
        requireMethod(req, 'GET')
        const data = await service.glbBytes()
        if (!data) {
          sendJson(res, 404, { ok: false, error: 'no build yet' })
          return
        }
        res.statusCode = 200
        res.setHeader('cache-control', 'no-store')
        res.setHeader('content-type', 'model/gltf-binary')
        res.setHeader('content-length', data.byteLength)
        res.end(Buffer.from(data))
      },
    },
    {
      path: '/api/sprue/asset',
      run: async (req, res) => {
        requireMethod(req, 'GET')
        const asset = await service.assetBytes()
        if (!asset) {
          sendJson(res, 404, { ok: false, error: 'no build yet' })
          return
        }
        res.statusCode = 200
        res.setHeader('cache-control', 'no-store')
        res.setHeader('content-type', asset.kind === 'stl' ? 'model/stl' : 'model/gltf-binary')
        res.setHeader('x-sprue-build-kind', asset.kind)
        res.setHeader('content-length', asset.data.byteLength)
        res.end(Buffer.from(asset.data))
      },
    },
    {
      path: '/api/sprue/generate',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        const body = await readJsonBody(req)
        sendJson(res, 200, await service.generate(body as unknown as GenerateInput))
      },
    },
    {
      path: '/api/sprue/build',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        sendJson(res, 200, await service.build())
      },
    },
    {
      path: '/api/sprue/undo',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        sendJson(res, 200, await service.undo())
      },
    },
    {
      path: '/api/sprue/upload',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        // L5: reject oversized Content-Length before buffering into RAM.
        const rawLen = req.headers?.['content-length']
        const declaredLen = typeof rawLen === 'string' ? Number(rawLen) : Number.NaN
        if (Number.isFinite(declaredLen) && declaredLen > cfg.maxUploadBytes) {
          sendJson(res, 413, { ok: false, stage: 'upload', error: `upload exceeds ${cfg.maxUploadBytes} bytes` })
          return
        }
        const url = new URL(req.url ?? '/', 'http://localhost')
        const name = strOpt(url.searchParams.get('name')) ?? 'upload.glb'
        const data = await readBody(req, cfg.maxUploadBytes)
        sendJson(res, 200, await service.importMesh({ name, data: new Uint8Array(data) }))
      },
    },
    {
      path: '/api/sprue/export',
      run: async (req, res) => {
        requireMethod(req, 'GET')
        const url = new URL(req.url ?? '/', 'http://localhost')
        const format = strOpt(url.searchParams.get('format')) ?? 'glb'
        const name = strOpt(url.searchParams.get('name')) ?? 'model'
        const out = await service.exportMeshBytes(format, name)
        if (!out.ok) {
          sendJson(res, 422, out)
          return
        }
        res.statusCode = 200
        res.setHeader('cache-control', 'no-store')
        res.setHeader('content-type', out.contentType)
        res.setHeader('content-disposition', `attachment; filename="${out.filename}"`)
        res.setHeader('content-length', out.data.byteLength)
        res.end(Buffer.from(out.data))
      },
    },
    {
      path: '/api/sprue/revs',
      run: async (req, res) => {
        requireMethod(req, 'GET')
        sendJson(res, 200, await service.listRevs())
      },
    },
    {
      path: '/api/sprue/restore',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        const body = await readJsonBody(req)
        const rev = intOpt(body.rev)
        if (rev === undefined) {
          sendJson(res, 400, { ok: false, stage: 'store', error: 'integer rev is required' })
          return
        }
        const out = await service.restoreRev(rev)
        sendJson(res, out.ok ? 200 : 422, out)
      },
    },
    {
      path: '/api/sprue/scenes',
      run: async (req, res) => {
        requireMethod(req, 'GET')
        sendJson(res, 200, await service.listScenes())
      },
    },
    {
      path: '/api/sprue/scene',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        const body = await readJsonBody(req)
        const action = strOpt(body.action)
        const scene = strOpt(body.scene)
        const note = strOpt(body.note)
        const expectedScene = strOpt(body.expectedScene)
        const switchTo = body.switchTo === true
        let out: Record<string, unknown>
        if (action === 'clear') {
          out = await service.clearScene({ expectedScene })
        } else if (action === 'sweep_cache') {
          out = await service.sweepBuildCache({
            olderThanDays: typeof body.olderThanDays === 'number' ? body.olderThanDays : undefined,
            dryRun: body.dryRun === true,
          })
        } else if (!scene) {
          out = { ok: false, stage: 'store', error: 'scene slug is required' }
        } else if (action === 'new') {
          out = await service.newScene(scene)
        } else if (action === 'switch') {
          out = await service.switchScene(scene)
        } else if (action === 'save_as') {
          out = await service.saveSceneAs(scene, note, { switchTo, expectedScene })
        } else {
          out = { ok: false, stage: 'store', error: `unknown scene action "${action ?? ''}"` }
        }
        sendJson(res, out.ok ? 200 : 422, out)
      },
    },
    {
      path: '/api/sprue/compress',
      run: async (req, res) => {
        requireMethod(req, 'POST')
        const body = await readJsonBody(req)
        const rawAction = strOpt(body.action) ?? 'analyze'
        const action =
          rawAction === 'apply' || rawAction === 'mute' || rawAction === 'unmute' ? rawAction : 'analyze'
        const keepNames = Array.isArray(body.keepNames)
          ? body.keepNames.filter((x): x is string => typeof x === 'string')
          : undefined
        const out = await service.compress({ action, keepNames, expectedScene: strOpt(body.expectedScene) })
        sendJson(res, out.ok ? 200 : 422, out)
      },
    },
    {
      path: '/api/sprue/model',
      run: async (req, res) => {
        requireMethod(req, 'DELETE')
        const url = new URL(req.url ?? '/', 'http://localhost')
        const modelId = strOpt(url.searchParams.get('modelId'))
        const out = await service.remove(modelId)
        sendJson(res, out.ok ? 200 : 422, out)
      },
    },
  ]
}

interface WebServerLike {
  register(route: { kind: 'exact'; path: string; handler: RouteHandler }): () => void
}

function registerSprueRoutes(
  ctx: Context,
  webServer: WebServerLike,
  service: SprueService,
  cfg: SprueConfig,
  observer: ObserverTracker,
): void {
  for (const def of buildRouteDefs(service, cfg, observer)) {
    const dispose = webServer.register({
      kind: 'exact',
      path: def.path,
      handler: async (req: any, res: any) => {
        try {
          await def.run(req, res)
        } catch (err) {
          observer.record(`route:${def.path}`, err)
          const status =
            typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : 500
          if (!res.headersSent) {
            sendJson(res, status, { ok: false, error: msg(err) })
          } else {
            try {
              res.end()
            } catch {
              /* noop */
            }
          }
        }
      },
    })
    ctx.effect(() => dispose, `${PLUGIN_NAME}: route ${def.path}`)
  }
}

// -------------------------------------------------------------------- apply

/**
 * Optional-service access without a hard `inject` declaration (fundus/galley
 * pattern). Real Cordis 5 throws `cannot get property "<key>" without inject`
 * on un-injected service reads, so every optional peer (`tools`, `webServer`)
 * MUST be resolved through `ctx.inject([key], …)` when `ctx.inject` exists.
 */
function withOptionalService<T>(
  ctx: Context,
  key: 'tools' | 'webServer',
  isValid: (v: unknown) => v is T,
  fn: (innerCtx: Context, svc: T) => void,
): void {
  const read = (c: Context): T | undefined => {
    try {
      const svc = (c as unknown as Record<string, unknown>)[key]
      return isValid(svc) ? svc : undefined
    } catch {
      return undefined
    }
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject([key], (innerCtx: Context) => {
      const svc = read(innerCtx)
      if (svc) fn(innerCtx, svc)
    })
  } else {
    const svc = read(ctx)
    if (svc) fn(ctx, svc)
  }
}

export function apply(ctx: Context, rawConfig?: Record<string, unknown>): void {
  let cfg: SprueConfig
  try {
    cfg = resolveSprueConfig(rawConfig)
  } catch (err) {
    ctx.logger?.(PLUGIN_NAME)?.error?.('config resolution failed — plugin inactive: %s', msg(err))
    return
  }
  const observer = new ObserverTracker()
  const service = new SprueService(cfg, { observer })

  if (typeof (ctx as unknown as { provide?: unknown }).provide === 'function') {
    try {
      ;(ctx as unknown as { provide: (k: string, v: unknown) => void }).provide('sprue', service)
    } catch (err) {
      observer.record('provide:sprue', err)
    }
  }

  const visionProviders = cfg.visionProviders
  const visionModels = cfg.visionModels
  const maxVisualPerTurn = cfg.maxVisualPerTurn

  withOptionalService<ToolsLike>(
    ctx,
    'tools',
    (v): v is ToolsLike => Boolean(v && typeof (v as ToolsLike).register === 'function'),
    (toolCtx, tools) => {
      try {
        registerSprueTools(toolCtx, tools, service, observer, visionProviders, maxVisualPerTurn, visionModels)
      } catch (err) {
        observer.record('tools', err)
        toolCtx.logger?.(PLUGIN_NAME)?.warn?.('tool registration failed: %s', msg(err))
      }
    },
  )

  withOptionalService<WebServerLike>(
    ctx,
    'webServer',
    (v): v is WebServerLike => Boolean(v && typeof (v as WebServerLike).register === 'function'),
    (routeCtx, webServer) => {
      try {
        registerSprueRoutes(routeCtx, webServer, service, cfg, observer)
      } catch (err) {
        observer.record('routes', err)
        routeCtx.logger?.(PLUGIN_NAME)?.error?.('route registration failed: %s', msg(err))
      }
    },
  )
}