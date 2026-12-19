/**
 * dsh-wright host face — Cache-safe 3D Studio conductor (Baumeister).
 * Provides `ctx.provide('wright', store)`, registers `wright_brief` &
 * `wright_posture`, enforces the hard `.dsh/*` store shield, and exposes
 * `/api/wright/{health,state,mode}`.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  checkPostureLock,
  checkStoreShield,
  renderCompass,
  WrightStore,
  type LockAuthority,
  type StudioMode,
} from '../core/index.ts'

export { WrightStore, checkPostureLock, checkStoreShield, renderCompass } from '../core/index.ts'

export const name = 'dsh-wright'
export const inject: string[] = []

type Json = Record<string, unknown>

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function renderJson(_args: unknown, value: unknown) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

function sendJson(res: any, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function readJsonBody(req: any, limit = 64 * 1024): Promise<Json> {
  return new Promise((resolve, reject) => {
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
      if (chunks.length === 0) return resolve({})
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Json) : {})
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function withOptionalService<T>(
  ctx: any,
  key: 'tools' | 'webServer' | 'systemPrompt' | 'sprue',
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

export function apply(ctx: any, rawConfig?: Record<string, unknown>): void {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh-wunderkammer')
  const storeDir = resolve(
    typeof rawConfig?.storeDir === 'string' && rawConfig.storeDir.trim()
      ? rawConfig.storeDir.trim()
      : process.env.WRIGHT_STORE_DIR?.trim() || join(dshHome, 'wright'),
  )
  const store = new WrightStore(storeDir)
  let spruePeer: { modelId?: string } | null = null
  let shieldDenials = 0
  let postureDenials = 0
  const errors: Array<{ at: string; where: string; message: string }> = []
  const recordErr = (where: string, err: unknown) => {
    errors.push({ at: new Date().toISOString(), where, message: msg(err) })
    if (errors.length > 50) errors.splice(0, errors.length - 50)
  }

  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('wright', store)
    } catch (err) {
      recordErr('provide:wright', err)
    }
  }

  withOptionalService<{ modelId?: string }>(
    ctx,
    'sprue',
    (v): v is { modelId?: string } => Boolean(v && typeof v === 'object'),
    (_c, svc) => {
      spruePeer = svc
    },
  )

  const guard = async (where: string, run: () => Promise<unknown>): Promise<unknown> => {
    try {
      return await run()
    } catch (err) {
      recordErr(where, err)
      return { ok: false, error: msg(err) }
    }
  }

  const toolDefs = [
    {
      name: 'wright_brief',
      description:
        '[wright · control] Read or update the compaction-proof Wunderkammer SceneBrief (goal, scale, zones, palette, constraints, pinned Kitbox assets). Call with empty args to read; pass fields to update.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          goal: { type: 'string', description: 'Concise scene/model objective.' },
          scale: { type: 'string', description: 'Scale convention (e.g. "z-up mm, 60m village radius").' },
          craftMode: { type: 'string', description: 'Craft discipline label (e.g. "russian-doll", "kitbox-asset", "plinth-diorama").' },
          hierarchy: {
            type: 'array',
            items: { type: 'string' },
            description: 'Compact Russian-Doll group hierarchy lines (e.g. "scene -> observatory -> dome, orrery").',
          },
          zones: { type: 'array', items: { type: 'string' }, description: 'Named scene zones.' },
          palette: { type: 'array', items: { type: 'string' }, description: 'Color/material palette hints.' },
          constraints: { type: 'array', items: { type: 'string' }, description: 'Hard design or geometry constraints.' },
          pinnedAssets: { type: 'array', items: { type: 'string' }, description: 'Key Kitbox asset slugs for this scene.' },
        },
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('wright_brief', async () => {
          const patch: Record<string, unknown> = {}
          if (typeof args.goal === 'string') patch.goal = args.goal.trim()
          if (typeof args.scale === 'string') patch.scale = args.scale.trim()
          if (typeof args.craftMode === 'string') patch.craftMode = args.craftMode.trim()
          if (Array.isArray(args.hierarchy)) patch.hierarchy = args.hierarchy.map(String)
          if (Array.isArray(args.zones)) patch.zones = args.zones.map(String)
          if (Array.isArray(args.palette)) patch.palette = args.palette.map(String)
          if (Array.isArray(args.constraints)) patch.constraints = args.constraints.map(String)
          if (Array.isArray(args.pinnedAssets)) patch.pinnedAssets = args.pinnedAssets.map(String)
          const brief = Object.keys(patch).length > 0 ? await store.update(patch, 'auto') : await store.read()
          return { ok: true, brief, compass: renderCompass(brief) }
        }),
    },
    {
      name: 'wright_posture',
      description:
        '[wright · control] Shift Wunderkammer studio posture (plan | build | review) unless locked by human.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['plan', 'build', 'review'], description: 'Target posture.' },
        },
        required: ['mode'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('wright_posture', async () => {
          const brief = await store.update({ mode: String(args.mode) as StudioMode }, 'auto')
          return { ok: true, mode: brief.mode, lockedBy: brief.lockedBy, compass: renderCompass(brief) }
        }),
    },
  ]

  withOptionalService<{ register(t: any): () => void; guard?: (fn: any) => () => void }>(
    ctx,
    'tools',
    (v): v is { register(t: any): () => void; guard?: (fn: any) => () => void } =>
      Boolean(v && typeof (v as any).register === 'function'),
    (toolCtx, tools) => {
      for (const def of toolDefs) {
        const dispose = tools.register(def)
        toolCtx.effect(() => dispose, `${name}: tool ${def.name}`)
      }
      if (typeof tools.guard === 'function') {
        // DSH ToolGuard contract: return undefined to allow, or string / { reason } to deny.
        // ToolExecution carries parsed arguments on `exec.arguments` (not `exec.args`).
        const disposeShield = tools.guard(
          (exec: { name?: string; arguments?: unknown; args?: Record<string, unknown> }) => {
            const rawArgs = exec?.arguments !== undefined ? exec.arguments : exec?.args
            const argsObj =
              rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
                ? (rawArgs as Record<string, unknown>)
                : undefined
            const toolName = String(exec?.name ?? '')
            const denied = checkStoreShield(toolName, argsObj)
            if (denied) {
              shieldDenials += 1
              return { reason: denied }
            }
            const locked = checkPostureLock(store.getCached(), toolName, argsObj)
            if (locked) {
              postureDenials += 1
              return { reason: locked }
            }
            return undefined
          },
        )
        toolCtx.effect(() => disposeShield, `${name}: store shield & posture lock`)
      }
    },
  )

  // Warm the in-memory SceneBrief cache for synchronous systemPrompt.context() reads.
  void store.read().catch((err) => recordErr('warm:brief', err))

  withOptionalService<{ context(c: any): () => void }>(
    ctx,
    'systemPrompt',
    (v): v is { context(c: any): () => void } => Boolean(v && typeof (v as any).context === 'function'),
    (promptCtx, systemPrompt) => {
      const disposeContext = systemPrompt.context({
        name: `${name}:scene-brief`,
        order: 500,
        interpolate: false,
        required: true,
        text: () => {
          const brief = store.getCached()
          if (!brief) return ''
          const activeScene = typeof spruePeer?.modelId === 'string' ? spruePeer.modelId : null
          const hasContent =
            Boolean(activeScene) ||
            brief.goal.length > 0 ||
            brief.zones.length > 0 ||
            brief.palette.length > 0 ||
            brief.constraints.length > 0 ||
            brief.pinnedAssets.length > 0 ||
            brief.lockedBy === 'human'
          return hasContent ? renderCompass(brief, activeScene) : ''
        },
      })
      promptCtx.effect(() => disposeContext, `${name}: systemPrompt scene-brief context`)
    },
  )

  withOptionalService<{ register(r: any): () => void }>(
    ctx,
    'webServer',
    (v): v is { register(r: any): () => void } => Boolean(v && typeof (v as any).register === 'function'),
    (routeCtx, webServer) => {
      const d1 = webServer.register({
        kind: 'exact',
        path: '/api/wright/health',
        handler: async (_req: any, res: any) => {
          const brief = await store.read()
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: '0.1.0',
            mode: brief.mode,
            lockedBy: brief.lockedBy,
            briefRev: brief.rev,
            shieldDenials,
            postureDenials,
            observerErrors: errors.length,
          })
        },
      })
      routeCtx.effect(() => d1, `${name}: route /api/wright/health`)

      const d2 = webServer.register({
        kind: 'exact',
        path: '/api/wright/state',
        handler: async (_req: any, res: any) => {
          const brief = await store.read()
          const activeScene = typeof spruePeer?.modelId === 'string' ? spruePeer.modelId : null
          sendJson(res, 200, { ok: true, brief, activeScene, compass: renderCompass(brief, activeScene) })
        },
      })
      routeCtx.effect(() => d2, `${name}: route /api/wright/state`)

      const d3 = webServer.register({
        kind: 'exact',
        path: '/api/wright/mode',
        handler: async (req: any, res: any) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST required' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const mode = typeof body.mode === 'string' ? body.mode : ''
            if (mode !== 'plan' && mode !== 'build' && mode !== 'review') {
              sendJson(res, 400, { ok: false, error: 'mode must be plan | build | review' })
              return
            }
            const lockedBy: LockAuthority = body.lockedBy === 'auto' ? 'auto' : 'human'
            const brief = await store.update({ mode: mode as StudioMode, lockedBy }, 'human')
            const activeScene = typeof spruePeer?.modelId === 'string' ? spruePeer.modelId : null
            sendJson(res, 200, { ok: true, brief, activeScene, compass: renderCompass(brief, activeScene) })
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) })
          }
        },
      })
      routeCtx.effect(() => d3, `${name}: route /api/wright/mode`)
    },
  )
}
