/**
 * dsh-plinth host face — Diorama Display Base (Dioramasockel) Cordis plugin.
 * Exposes plinth_scatter (deterministic layout math) and plinth_compose
 * (collision-free multi-asset composition from dsh-kitbox straight into dsh-sprue).
 */
import { composeSceneProgram, generateScatter, type ComposableAsset, type ScatterPattern, type ScenePlacement } from '../core/index.ts'

export { composeSceneProgram, generateScatter } from '../core/index.ts'

export const name = 'dsh-plinth'
export const inject: string[] = []

type Json = Record<string, unknown>

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function renderJson(_args: unknown, value: unknown) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

const PLINTH_PARTS_CAP = 60

function buildAssetSummary(
  placements: readonly ScenePlacement[],
  parts: readonly { name?: string }[] | null,
  partHints: Record<string, { def?: string }> | null,
): Array<{ slug: string; placements: number; partCount: number }> {
  const counts = new Map<string, { placements: number; partCount: number }>()
  for (const p of placements) {
    const slug = String(p.asset ?? '').trim()
    if (!slug) continue
    const cur = counts.get(slug) ?? { placements: 0, partCount: 0 }
    cur.placements += 1
    counts.set(slug, cur)
  }
  if (parts && counts.size > 0) {
    const slugs = Array.from(counts.keys())
    for (const part of parts) {
      const pname = typeof part?.name === 'string' ? part.name : ''
      if (!pname) continue
      const defName = typeof partHints?.[pname]?.def === 'string' ? partHints[pname]!.def! : ''
      let matched: string | null = null
      if (defName.startsWith('kb_')) {
        for (const s of slugs) {
          if (defName.startsWith(`kb_${s}__`)) {
            matched = s
            break
          }
        }
      }
      if (!matched) {
        for (const s of slugs) {
          if (pname === s || pname.startsWith(`${s}_`) || pname.startsWith(`${s}/`)) {
            matched = s
            break
          }
        }
      }
      if (matched) counts.get(matched)!.partCount += 1
    }
  }
  return Array.from(counts.entries()).map(([slug, v]) => ({ slug, ...v }))
}

function compactBuild(
  out: Record<string, unknown>,
  placements?: readonly ScenePlacement[],
): Record<string, unknown> {
  const parts = Array.isArray(out.parts) ? (out.parts as Array<{ name?: string }>) : null
  const rawHints =
    out.partHints && typeof out.partHints === 'object' && !Array.isArray(out.partHints)
      ? (out.partHints as Record<string, { def?: string }>)
      : null
  const assetSummary =
    placements && placements.length > 0 ? buildAssetSummary(placements, parts, rawHints) : undefined
  if (!parts || parts.length <= PLINTH_PARTS_CAP) {
    return {
      ...out,
      ...(parts ? { partCount: parts.length } : {}),
      ...(assetSummary ? { assetSummary } : {}),
    }
  }
  const kept = parts.slice(0, PLINTH_PARTS_CAP)
  const keptNames = new Set(kept.map((p) => p?.name).filter((n): n is string => typeof n === 'string'))
  const compactHints = rawHints
    ? Object.fromEntries(Object.entries(rawHints).filter(([k]) => keptNames.has(k)))
    : undefined
  return {
    ...out,
    partCount: parts.length,
    partsTruncated: true,
    parts: kept,
    ...(assetSummary ? { assetSummary } : {}),
    ...(compactHints !== undefined ? { partHints: compactHints } : {}),
  }
}

function sendJson(res: any, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

interface KitboxPeer {
  get(slug: string): Promise<{ meta: { slug: string; entryDef: string }; source: string } | null>
}

interface SpruePeer {
  patch(input: { part?: string; source: string; note?: string; expectedScene?: string }): Promise<Record<string, unknown>>
}

function withOptionalService<T>(
  ctx: any,
  key: 'tools' | 'webServer' | 'kitbox' | 'sprue',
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

export function apply(ctx: any): void {
  let kitboxPeer: KitboxPeer | null = null
  let spruePeer: SpruePeer | null = null
  const errors: Array<{ at: string; where: string; message: string }> = []
  const recordErr = (where: string, err: unknown) => {
    errors.push({ at: new Date().toISOString(), where, message: msg(err) })
    if (errors.length > 50) errors.splice(0, errors.length - 50)
  }

  const serviceApi = { generateScatter, composeSceneProgram }
  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('plinth', serviceApi)
    } catch (err) {
      recordErr('provide:plinth', err)
    }
  }

  withOptionalService<KitboxPeer>(
    ctx,
    'kitbox',
    (v): v is KitboxPeer => Boolean(v && typeof (v as KitboxPeer).get === 'function'),
    (_c, svc) => {
      kitboxPeer = svc
    },
  )

  withOptionalService<SpruePeer>(
    ctx,
    'sprue',
    (v): v is SpruePeer => Boolean(v && typeof (v as SpruePeer).patch === 'function'),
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
      name: 'plinth_scatter',
      description:
        '[plinth · scene] Generate deterministic seeded 3D placements in z-up mm (grid, ring, vogel-spiral, poisson, line) ready to pass into plinth_compose. Eliminates manual coordinate overlap math.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          pattern: { type: 'string', enum: ['grid', 'ring', 'vogel-spiral', 'poisson', 'line'], description: 'Layout algorithm.' },
          count: { type: 'integer', description: 'Number of placements (1..500).' },
          centerX: { type: 'number', description: 'Center X in mm (default 0).' },
          centerY: { type: 'number', description: 'Center Y in mm (default 0).' },
          z: { type: 'number', description: 'Base Z in mm (default 0).' },
          radiusMm: { type: 'number', description: 'Radius or half-span in mm (default 10000).' },
          depthMm: { type: 'number', description: 'Grid depth in mm (optional).' },
          minSpacingMm: { type: 'number', description: 'Minimum spacing in mm for poisson scatter.' },
          excludeCenterRadiusMm: { type: 'number', description: 'Clearance radius around center in mm.' },
          seed: { type: 'integer', description: 'Deterministic seed (default 42).' },
          randomYaw: { type: 'boolean', description: 'Randomize yaw rz (default false).' },
          scaleMin: { type: 'number', description: 'Minimum scale factor (default 1).' },
          scaleMax: { type: 'number', description: 'Maximum scale factor (default 1).' },
        },
        required: ['pattern', 'count'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('plinth_scatter', async () => {
          const placements = generateScatter({
            pattern: String(args.pattern) as ScatterPattern,
            count: Number(args.count),
            ...(typeof args.centerX === 'number' ? { centerX: args.centerX } : {}),
            ...(typeof args.centerY === 'number' ? { centerY: args.centerY } : {}),
            ...(typeof args.z === 'number' ? { z: args.z } : {}),
            ...(typeof args.radiusMm === 'number' ? { radiusMm: args.radiusMm } : {}),
            ...(typeof args.depthMm === 'number' ? { depthMm: args.depthMm } : {}),
            ...(typeof args.minSpacingMm === 'number' ? { minSpacingMm: args.minSpacingMm } : {}),
            ...(typeof args.excludeCenterRadiusMm === 'number' ? { excludeCenterRadiusMm: args.excludeCenterRadiusMm } : {}),
            ...(typeof args.seed === 'number' ? { seed: args.seed } : {}),
            ...(typeof args.randomYaw === 'boolean' ? { randomYaw: args.randomYaw } : {}),
            ...(typeof args.scaleMin === 'number' || typeof args.scaleMax === 'number'
              ? { scaleRange: [Number(args.scaleMin ?? 1), Number(args.scaleMax ?? 1)] }
              : {}),
          })
          return { ok: true, count: placements.length, placements }
        }),
    },
    {
      name: 'plinth_compose',
      description:
        '[plinth · scene] Compose a collision-free multi-asset Sand3D scene from saved dsh-kitbox assets + placements + optional ground slab & sun light, and immediately compile it on dsh-sprue (no manual splicing or python scripts needed).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          placements: {
            type: 'array',
            description: 'Array of { asset: kitbox slug, x, y, z?, rz?, scale? } in mm.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                asset: { type: 'string' },
                x: { type: 'number' },
                y: { type: 'number' },
                z: { type: 'number' },
                rz: { type: 'number' },
                scale: { type: 'number' },
              },
              required: ['asset', 'x', 'y'],
            },
          },
          ground: {
            type: 'object',
            additionalProperties: false,
            description: 'Optional base plinth slab (top surface at z=0).',
            properties: {
              widthMm: { type: 'number' },
              depthMm: { type: 'number' },
              thicknessMm: { type: 'number' },
              color: { type: 'string' },
              material: { type: 'string' },
            },
            required: ['widthMm', 'depthMm'],
          },
          sun: {
            type: 'object',
            additionalProperties: false,
            description: 'Optional scene sun light.',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              z: { type: 'number' },
              lm: { type: 'number' },
              color: { type: 'string' },
              shadow: { type: 'boolean' },
            },
          },
          note: { type: 'string', description: 'Revision note for the composed scene.' },
          expectedScene: {
            type: 'string',
            description: 'Optional active-scene guard; refuses to overwrite if the active scene changed.',
          },
        },
        required: ['placements'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('plinth_compose', async () => {
          if (!kitboxPeer) return { ok: false, error: 'dsh-kitbox peer service unavailable' }
          if (!spruePeer) return { ok: false, error: 'dsh-sprue peer service unavailable' }
          const rawPlacements = Array.isArray(args.placements) ? (args.placements as ScenePlacement[]) : []
          const slugs = [...new Set(rawPlacements.map((p) => p.asset))]
          const assets: ComposableAsset[] = []
          for (const slug of slugs) {
            const loaded = await kitboxPeer.get(slug)
            if (!loaded) return { ok: false, error: `kitbox asset "${slug}" not found — stash it first` }
            assets.push({ slug: loaded.meta.slug, entryDef: loaded.meta.entryDef, source: loaded.source })
          }
          const composed = composeSceneProgram({
            assets,
            placements: rawPlacements,
            ...(args.ground && typeof args.ground === 'object' ? { ground: args.ground as any } : {}),
            ...(args.sun && typeof args.sun === 'object' ? { sun: args.sun as any } : {}),
          })
          const expectedScene = typeof args.expectedScene === 'string' && args.expectedScene.trim() ? args.expectedScene.trim() : undefined
          const buildRes = await spruePeer.patch({
            source: composed.source,
            note: typeof args.note === 'string' && args.note.trim() ? args.note.trim() : `plinth: ${composed.assetCount} assets, ${composed.placementCount} placements`,
            ...(expectedScene ? { expectedScene } : {}),
          })
          return compactBuild(
            {
              ...buildRes,
              composedAssets: composed.assetCount,
              composedPlacements: composed.placementCount,
              programChars: composed.source.length,
            },
            rawPlacements,
          )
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
        path: '/api/plinth/health',
        handler: async (_req: any, res: any) => {
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: '0.1.0',
            kitboxConnected: kitboxPeer !== null,
            sprueConnected: spruePeer !== null,
            observerErrors: errors.length,
            lastObserverError: errors[errors.length - 1] ?? null,
          })
        },
      })
      routeCtx.effect(() => disposeHealth, `${name}: route /api/plinth/health`)
    },
  )
}
