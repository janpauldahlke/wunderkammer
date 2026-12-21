/**
 * dsh-wright host face — Cache-safe 3D Studio conductor (Baumeister).
 * Provides `ctx.provide('wright', store)`, registers `wright_brief`,
 * `wright_posture`, and `wright_horizon` (Chat-Owned Production Horizon +
 * Scene Resume Pointer + `[auto]`/`[dailies]` human-gate beats), enforces the
 * hard `.dsh/*` store shield, injects per-chat KV-cache-safe horizon deltas on
 * `agent/pre-step`, and exposes `/api/wright/{health,state,mode,horizon/approve,horizon/resume}`.
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  HorizonStore,
  WrightStore,
  checkPostureLock,
  checkStoreShield,
  isHorizonEmpty,
  renderCompass,
  renderHorizonDelta,
  type BeatGate,
  type LockAuthority,
  type StudioMode,
} from '../core/index.ts'

export {
  HorizonStore,
  WrightStore,
  checkPostureLock,
  checkStoreShield,
  renderCompass,
  renderHorizonDelta,
} from '../core/index.ts'

export const name = 'dsh-wright'
export const inject: string[] = []

type Json = Record<string, unknown>

interface SpruePeerLike {
  modelId?: string
  state?: () => Promise<Record<string, unknown>>
}

interface ReelPeerLike {
  state?: (scene?: string, reel?: string) => Promise<Record<string, unknown>>
}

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

function extractSessionId(source: any): string | null {
  const raw =
    source?.agent?.sessionId ??
    source?.agent?.session?.id ??
    source?.agent?.session?.header?.id ??
    source?.sessionId ??
    source?.session?.id ??
    source?.session?.header?.id
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

function buildHorizonTipMessage(text: string, sessionId: string, rev: number) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user' as const,
    timestamp: Date.now(),
    content: Object.freeze([Object.freeze({ type: 'text' as const, text })]),
    source: Object.freeze({
      kind: 'dsh-wright-horizon' as const,
      sessionId,
      rev,
    }),
  })
}

function withOptionalService<T>(
  ctx: any,
  key: 'tools' | 'webServer' | 'systemPrompt' | 'sprue' | 'reel',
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
  const horizonStore = new HorizonStore(storeDir)
  let spruePeer: SpruePeerLike | null = null
  let reelPeer: ReelPeerLike | null = null
  let lastActiveSessionId: string | null = null
  const lastDeltaBySession = new Map<string, string>()
  let shieldDenials = 0
  let postureDenials = 0
  const errors: Array<{ at: string; where: string; message: string }> = []
  const recordErr = (where: string, err: unknown) => {
    errors.push({ at: new Date().toISOString(), where, message: msg(err) })
    if (errors.length > 50) errors.splice(0, errors.length - 50)
  }

  const getActiveScene = (): string | null =>
    typeof spruePeer?.modelId === 'string' && spruePeer.modelId.trim() ? spruePeer.modelId.trim() : null

  const buildHostReceipt = async (): Promise<string | undefined> => {
    const tokens: string[] = []
    try {
      if (spruePeer && typeof spruePeer.state === 'function') {
        const st = await spruePeer.state()
        const scene = typeof st?.activeScene === 'string' ? st.activeScene : getActiveScene()
        const rev = typeof st?.rev === 'number' ? st.rev : null
        const parts = Array.isArray(st?.parts) ? st.parts.length : null
        if (scene) tokens.push(`scene=${scene}`)
        if (rev !== null) tokens.push(`rev=${rev}`)
        if (parts !== null) tokens.push(`parts=${parts}`)
      } else {
        const scene = getActiveScene()
        if (scene) tokens.push(`scene=${scene}`)
      }
    } catch {
      /* fail-open */
    }
    try {
      if (reelPeer && typeof reelPeer.state === 'function') {
        const rst = await reelPeer.state()
        const reelObj = rst?.reel as { name?: unknown } | undefined
        const reelName =
          typeof reelObj?.name === 'string'
            ? reelObj.name
            : typeof rst?.activeReel === 'string'
              ? rst.activeReel
              : null
        const lintObj = rst?.lint as { issues?: unknown[] } | undefined
        if (reelName) {
          if (Array.isArray(lintObj?.issues)) {
            const errs = lintObj.issues.filter((i: any) => i?.severity === 'error').length
            tokens.push(`reel=${reelName} lintErr=${errs}`)
          } else {
            tokens.push(`reel=${reelName}`)
          }
        }
      }
    } catch {
      /* fail-open */
    }
    return tokens.length > 0 ? tokens.join(' ') : undefined
  }

  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('wright', store)
    } catch (err) {
      recordErr('provide:wright', err)
    }
  }

  withOptionalService<SpruePeerLike>(
    ctx,
    'sprue',
    (v): v is SpruePeerLike => Boolean(v && typeof v === 'object'),
    (_c, svc) => {
      spruePeer = svc
    },
  )

  withOptionalService<ReelPeerLike>(
    ctx,
    'reel',
    (v): v is ReelPeerLike => Boolean(v && typeof v === 'object'),
    (_c, svc) => {
      reelPeer = svc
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
      execute: (args: Json, exec?: any) =>
        guard('wright_brief', async () => {
          const sid = extractSessionId(exec)
          if (sid) lastActiveSessionId = sid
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
          return { ok: true, brief, compass: renderCompass(brief, getActiveScene()) }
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
      execute: (args: Json, exec?: any) =>
        guard('wright_posture', async () => {
          const sid = extractSessionId(exec)
          if (sid) lastActiveSessionId = sid
          const brief = await store.update({ mode: String(args.mode) as StudioMode }, 'auto')
          return { ok: true, mode: brief.mode, lockedBy: brief.lockedBy, compass: renderCompass(brief, getActiveScene()) }
        }),
    },
    {
      name: 'wright_horizon',
      description:
        '[wright · horizon] Chat-owned long-horizon production board (1 inFlight, <=3 next beats tagged [auto] or [dailies], host-verified Clear-Station receipts, and scene resume). Use op="plan" to set phase/next, op="start" to begin a beat (auto-pops next[0] when summary omitted), op="done" to stamp a receipt (pauses at [dailies] human gate), op="approve" after human eyes-on approval, op="resume" to adopt an unfinished scene horizon into this chat, op="block"/"unblock", op="get", or op="clear".',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          op: {
            type: 'string',
            enum: ['get', 'plan', 'start', 'done', 'approve', 'block', 'unblock', 'resume', 'clear'],
            description: 'Horizon state-machine operation.',
          },
          phase: { type: 'string', description: 'For op="plan": short production phase label (e.g. "blockout", "hero-craft", "choreography").' },
          next: {
            type: 'array',
            items: { type: 'string' },
            description: 'For op="plan": 0-3 upcoming beats; prefix with "[dailies]" for human eyes-on pause gates or "[auto]" (default).',
          },
          summary: { type: 'string', description: 'For op="start" / op="done": concise beat summary (optional on start to pop next[0], optional on done to finish inFlight).' },
          gate: {
            type: 'string',
            enum: ['auto', 'dailies'],
            description: 'Optional explicit gate tag ("auto" or "dailies") for op="start" / op="done".',
          },
          verify: { type: 'string', description: 'For op="done": short deterministic check summary (host also auto-stamps scene/rev/parts/reel receipt).' },
          note: { type: 'string', description: 'For op="approve": optional human review note.' },
          reason: { type: 'string', description: 'For op="block": concrete blocking reason.' },
          scene: { type: 'string', description: 'Optional scene id override for op="resume" (defaults to active Sprue scene).' },
          humanApproved: { type: 'boolean', description: 'For op="start": set true only after the human approved a [dailies] gate in chat.' },
        },
        required: ['op'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json, exec?: any) =>
        guard('wright_horizon', async () => {
          const sessionId = extractSessionId(exec) ?? lastActiveSessionId ?? 'default'
          lastActiveSessionId = sessionId
          const activeScene = getActiveScene()
          const op = String(args.op ?? 'get')
          const gate: BeatGate | undefined =
            args.gate === 'dailies' || args.gate === 'auto' ? args.gate : undefined

          if (op === 'get') {
            const horizon = await horizonStore.read(sessionId)
            const sceneResume = isHorizonEmpty(horizon)
              ? await horizonStore.readSceneResume(activeScene, sessionId)
              : null
            return {
              ok: true,
              horizon,
              activeScene,
              sceneResume,
              delta: renderHorizonDelta(horizon, activeScene),
            }
          }

          if (op === 'plan') {
            const horizon = await horizonStore.plan(sessionId, {
              phase: typeof args.phase === 'string' ? args.phase : undefined,
              next: Array.isArray(args.next) ? args.next.map(String) : undefined,
              sceneId: activeScene,
            })
            return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) }
          }

          if (op === 'start') {
            const horizon = await horizonStore.start(sessionId, {
              summary: typeof args.summary === 'string' ? args.summary : undefined,
              gate,
              sceneId: activeScene,
              humanApproved: args.humanApproved === true,
            })
            return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) }
          }

          if (op === 'done') {
            const receipt = await buildHostReceipt()
            const { horizon, item, handoffRequired } = await horizonStore.done(sessionId, {
              summary: typeof args.summary === 'string' ? args.summary : undefined,
              gate,
              verify: typeof args.verify === 'string' ? args.verify : undefined,
              receipt,
              sceneId: activeScene,
            })
            return {
              ok: true,
              item,
              handoffRequired,
              ...(handoffRequired
                ? {
                    guidance:
                      'Dailies beat complete — hand the live 60 FPS stage to the human operator and ask for their eyes-on feedback before starting the next beat.',
                  }
                : {}),
              horizon,
              delta: renderHorizonDelta(horizon, activeScene),
            }
          }

          if (op === 'approve') {
            const horizon = await horizonStore.approveDailies(sessionId, {
              note: typeof args.note === 'string' ? args.note : undefined,
              sceneId: activeScene,
            })
            return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) }
          }

          if (op === 'block') {
            const horizon = await horizonStore.block(sessionId, String(args.reason ?? ''), activeScene)
            return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) }
          }

          if (op === 'unblock') {
            const horizon = await horizonStore.unblock(sessionId, activeScene)
            return { ok: true, horizon, delta: renderHorizonDelta(horizon, activeScene) }
          }

          if (op === 'resume') {
            const targetScene =
              typeof args.scene === 'string' && args.scene.trim() ? args.scene.trim() : activeScene
            if (!targetScene) {
              return { ok: false, error: 'no active scene to resume from' }
            }
            const resumed = await horizonStore.resumeFromScene(sessionId, targetScene)
            if (!resumed) {
              return { ok: false, error: `no unfinished horizon found for scene "${targetScene}"` }
            }
            return {
              ok: true,
              resumedFromSessionId: resumed.resumedFromSessionId,
              horizon: resumed.horizon,
              delta: renderHorizonDelta(resumed.horizon, activeScene),
            }
          }

          if (op === 'clear') {
            const horizon = await horizonStore.clear(sessionId, activeScene)
            lastDeltaBySession.delete(sessionId)
            return { ok: true, horizon, delta: '' }
          }

          return { ok: false, error: `unknown wright_horizon op: ${op}` }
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
          const activeScene = getActiveScene()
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

  // Per-chat KV-cache-safe tail-delta injector for Production Horizon (0 tokens on steady-state turns)
  if (typeof ctx.on === 'function') {
    const disposePreStep = ctx.on(
      'agent/pre-step',
      async (payload: any, next: () => Promise<any>): Promise<any> => {
        const decision = await next()
        if (!decision || decision.kind !== 'enter') return decision
        try {
          const sessionId = extractSessionId(payload)
          if (!sessionId) return decision
          lastActiveSessionId = sessionId

          const horizon = await horizonStore.read(sessionId)
          const delta = renderHorizonDelta(horizon, getActiveScene())
          if (!delta) return decision

          const prevDelta = lastDeltaBySession.get(sessionId) ?? ''
          if (prevDelta === delta) return decision
          lastDeltaBySession.set(sessionId, delta)
          if (lastDeltaBySession.size > 128) {
            const oldest = lastDeltaBySession.keys().next().value
            if (oldest !== undefined) lastDeltaBySession.delete(oldest)
          }

          const baseMessages = Array.isArray(decision.messages)
            ? decision.messages
            : Array.isArray(payload?.messages)
              ? payload.messages
              : []
          return {
            ...decision,
            messages: [...baseMessages, buildHorizonTipMessage(delta, sessionId, horizon.rev)],
          }
        } catch (err) {
          recordErr('agent/pre-step:horizon', err)
          return decision
        }
      },
      { global: true },
    )
    if (typeof disposePreStep === 'function') {
      ctx.effect(() => disposePreStep, `${name}: agent/pre-step horizon delta`)
    }
  }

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
            version: '0.2.0',
            mode: brief.mode,
            lockedBy: brief.lockedBy,
            briefRev: brief.rev,
            activeSessionId: lastActiveSessionId,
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
        handler: async (req: any, res: any) => {
          const brief = await store.read()
          const activeScene = getActiveScene()
          const parsedUrl = new URL(req?.url ?? '/api/wright/state', 'http://127.0.0.1')
          const requestedSid = parsedUrl.searchParams.get('sessionId')?.trim() || null
          const resolvedSid = requestedSid ?? lastActiveSessionId
          const horizon = resolvedSid ? await horizonStore.read(resolvedSid) : null
          const sceneResume =
            !horizon || isHorizonEmpty(horizon)
              ? await horizonStore.readSceneResume(activeScene, resolvedSid ?? undefined)
              : null
          sendJson(res, 200, {
            ok: true,
            brief,
            activeScene,
            activeSessionId: resolvedSid,
            compass: renderCompass(brief, activeScene),
            horizon: horizon && !isHorizonEmpty(horizon) ? horizon : null,
            sceneResume,
          })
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
            const activeScene = getActiveScene()
            sendJson(res, 200, { ok: true, brief, activeScene, compass: renderCompass(brief, activeScene) })
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) })
          }
        },
      })
      routeCtx.effect(() => d3, `${name}: route /api/wright/mode`)

      const d4 = webServer.register({
        kind: 'exact',
        path: '/api/wright/horizon/approve',
        handler: async (req: any, res: any) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST required' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const sid =
              (typeof body.sessionId === 'string' && body.sessionId.trim()) ||
              lastActiveSessionId ||
              'default'
            const note = typeof body.note === 'string' ? body.note : undefined
            const horizon = await horizonStore.approveDailies(sid, { note, sceneId: getActiveScene() })
            sendJson(res, 200, { ok: true, horizon })
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) })
          }
        },
      })
      routeCtx.effect(() => d4, `${name}: route /api/wright/horizon/approve`)

      const d5 = webServer.register({
        kind: 'exact',
        path: '/api/wright/horizon/resume',
        handler: async (req: any, res: any) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST required' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const sid =
              (typeof body.sessionId === 'string' && body.sessionId.trim()) ||
              lastActiveSessionId ||
              'default'
            const scene =
              (typeof body.scene === 'string' && body.scene.trim()) || getActiveScene()
            if (!scene) {
              sendJson(res, 400, { ok: false, error: 'no active scene to resume from' })
              return
            }
            const resumed = await horizonStore.resumeFromScene(sid, scene)
            if (!resumed) {
              sendJson(res, 404, { ok: false, error: `no unfinished horizon found for scene "${scene}"` })
              return
            }
            sendJson(res, 200, {
              ok: true,
              resumedFromSessionId: resumed.resumedFromSessionId,
              horizon: resumed.horizon,
            })
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) })
          }
        },
      })
      routeCtx.effect(() => d5, `${name}: route /api/wright/horizon/resume`)
    },
  )
}
