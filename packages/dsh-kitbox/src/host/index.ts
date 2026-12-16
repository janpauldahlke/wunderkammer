/**
 * dsh-kitbox host face — Spare-Parts Vault (Teilekiste) Cordis plugin.
 * Provides `ctx.provide('kitbox', store)` and 5 closed-schema tools so agents
 * stash single-object Sand3D drafts cleanly and compose them on dsh-plinth.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { KitboxStore, type KitboxBboxMm } from '../core/index.ts'

export { KitboxStore } from '../core/index.ts'

export const name = 'dsh-kitbox'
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

interface SprueLike {
  load(): Promise<{ ok?: boolean; source?: string; rev?: number; error?: string }>
  state(): Promise<{ totalBboxMm?: KitboxBboxMm | null }>
  patch?(input: { source: string; note?: string }): Promise<Record<string, unknown>>
}

const KITBOX_PARTS_CAP = 60

function compactBuild(out: Record<string, unknown>): Record<string, unknown> {
  const parts = Array.isArray(out.parts) ? (out.parts as Array<{ name?: string }>) : null
  if (!parts || parts.length <= KITBOX_PARTS_CAP) {
    return parts ? { ...out, partCount: parts.length } : out
  }
  return { ...out, partCount: parts.length, partsTruncated: true, parts: parts.slice(0, KITBOX_PARTS_CAP) }
}

function withOptionalService<T>(
  ctx: any,
  key: 'tools' | 'webServer' | 'sprue',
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
      : process.env.KITBOX_STORE_DIR?.trim() || join(dshHome, 'kitbox'),
  )
  const store = new KitboxStore(storeDir)
  let spruePeer: SprueLike | null = null
  const errors: Array<{ at: string; where: string; message: string }> = []
  const recordErr = (where: string, err: unknown) => {
    errors.push({ at: new Date().toISOString(), where, message: msg(err) })
    if (errors.length > 50) errors.splice(0, errors.length - 50)
  }

  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('kitbox', store)
    } catch (err) {
      recordErr('provide:kitbox', err)
    }
  }

  withOptionalService<SprueLike>(
    ctx,
    'sprue',
    (v): v is SprueLike => Boolean(v && typeof (v as SprueLike).load === 'function'),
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
      name: 'kitbox_save',
      description:
        '[kitbox · vault] Save a named reusable Sand3D Musterstück asset into the Kitbox vault for later composition on dsh-plinth. Pass explicit `source` Python, or omit `source` to stash the current active dsh-sprue draft directly.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          slug: { type: 'string', description: 'Unique asset slug (lowercase a-z0-9_-, e.g. "lamppost", "pine_tree").' },
          source: { type: 'string', description: 'Optional complete Sand3D Python source; omit to stash the active dsh-sprue program.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional theme/zone tags (e.g. ["winter", "street"]).' },
          notes: { type: 'string', description: 'Optional brief note about scale or anchor convention.' },
        },
        required: ['slug'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_save', async () => {
          const explicitSource = typeof args.source === 'string' && args.source.trim().length > 0 ? args.source : null
          if (explicitSource) {
            return {
              ok: true,
              asset: await store.save({
                slug: String(args.slug ?? ''),
                source: explicitSource,
                ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
                ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
              }),
            }
          }
          if (!spruePeer) {
            return { ok: false, error: 'dsh-sprue peer service unavailable — pass explicit source to kitbox_save' }
          }
          const loaded = await spruePeer.load()
          if (!loaded?.ok || typeof loaded.source !== 'string') {
            return { ok: false, error: loaded?.error ?? 'no active sprue program to stash' }
          }
          const st = await spruePeer.state().catch(() => ({ totalBboxMm: null }))
          const asset = await store.save({
            slug: String(args.slug ?? ''),
            source: loaded.source,
            bboxMm: st?.totalBboxMm ?? null,
            ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
            ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
          })
          return { ok: true, fromRev: loaded.rev ?? null, asset }
        }),
    },
    {
      name: 'kitbox_stash_current',
      description:
        '[kitbox · vault] Stash the current active dsh-sprue single-object draft straight into the Kitbox vault by slug (captures program.py + measured bboxMm with zero manual copy-paste).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          slug: { type: 'string', description: 'Asset slug to save under (e.g. "gift_sled", "cafe_chair").' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional theme/zone tags.' },
          notes: { type: 'string', description: 'Optional note.' },
        },
        required: ['slug'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_stash_current', async () => {
          if (!spruePeer) {
            return { ok: false, error: 'dsh-sprue peer service unavailable — pass source to kitbox_save instead' }
          }
          const loaded = await spruePeer.load()
          if (!loaded?.ok || typeof loaded.source !== 'string') {
            return { ok: false, error: loaded?.error ?? 'no active sprue program to stash' }
          }
          const st = await spruePeer.state().catch(() => ({ totalBboxMm: null }))
          const asset = await store.save({
            slug: String(args.slug ?? ''),
            source: loaded.source,
            bboxMm: st?.totalBboxMm ?? null,
            ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
            ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
          })
          return { ok: true, fromRev: loaded.rev ?? null, asset }
        }),
    },
    {
      name: 'kitbox_list',
      description: '[kitbox · vault] List all saved reusable Musterstück assets in the Kitbox (optionally filtered by tag).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tag: { type: 'string', description: 'Optional tag filter.' },
        },
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_list', async () => {
          const assets = await store.list(typeof args.tag === 'string' ? args.tag : undefined)
          return { ok: true, count: assets.length, assets }
        }),
    },
    {
      name: 'kitbox_get',
      description: '[kitbox · vault] Read one Kitbox asset metadata and Sand3D source by slug.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          slug: { type: 'string', description: 'Asset slug to retrieve.' },
        },
        required: ['slug'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_get', async () => {
          const found = await store.get(String(args.slug ?? ''))
          if (!found) return { ok: false, error: `kitbox asset "${String(args.slug ?? '')}" not found` }
          return { ok: true, ...found }
        }),
    },
    {
      name: 'kitbox_load',
      description:
        '[kitbox · vault] Load a saved Kitbox Musterstück asset back onto the active dsh-sprue workbench and build it so you can inspect, patch, or re-draft it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          slug: { type: 'string', description: 'Asset slug to load onto dsh-sprue.' },
        },
        required: ['slug'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_load', async () => {
          if (!spruePeer || typeof spruePeer.patch !== 'function') {
            return { ok: false, error: 'dsh-sprue peer service unavailable — use kitbox_get instead' }
          }
          const slug = String(args.slug ?? '')
          const found = await store.get(slug)
          if (!found) return { ok: false, error: `kitbox asset "${slug}" not found` }
          const buildRes = await spruePeer.patch({
            source: found.source,
            note: `kitbox: loaded ${found.meta.slug}`,
          })
          return compactBuild({ ...buildRes, loadedSlug: found.meta.slug })
        }),
    },
    {
      name: 'kitbox_remove',
      description: '[kitbox · vault] Remove an asset from the Kitbox vault by slug.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          slug: { type: 'string', description: 'Asset slug to delete.' },
        },
        required: ['slug'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_remove', async () => {
          const removed = await store.remove(String(args.slug ?? ''))
          return { ok: removed, slug: String(args.slug ?? '') }
        }),
    },
  ]

  withOptionalService<{ register(t: any): () => void }>(
    ctx,
    'tools',
    (v): v is { register(t: any): () => void } => Boolean(v && typeof (v as any).register === 'function'),
    (toolCtx, tools) => {
      for (const def of toolDefs) {
        const dispose = tools.register(def)
        toolCtx.effect(() => dispose, `${name}: tool ${def.name}`)
      }
    },
  )

  withOptionalService<{ register(r: any): () => void }>(
    ctx,
    'webServer',
    (v): v is { register(r: any): () => void } => Boolean(v && typeof (v as any).register === 'function'),
    (routeCtx, webServer) => {
      const disposeHealth = webServer.register({
        kind: 'exact',
        path: '/api/kitbox/health',
        handler: async (_req: any, res: any) => {
          const assets = await store.list()
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: '0.1.0',
            storeDir,
            assetCount: assets.length,
            sprueConnected: spruePeer !== null,
            observerErrors: errors.length,
            lastObserverError: errors[errors.length - 1] ?? null,
          })
        },
      })
      routeCtx.effect(() => disposeHealth, `${name}: route /api/kitbox/health`)

      const disposeList = webServer.register({
        kind: 'exact',
        path: '/api/kitbox/assets',
        handler: async (_req: any, res: any) => {
          sendJson(res, 200, { ok: true, assets: await store.list() })
        },
      })
      routeCtx.effect(() => disposeList, `${name}: route /api/kitbox/assets`)
    },
  )
}
