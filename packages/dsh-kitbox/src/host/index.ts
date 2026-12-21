/**
 * dsh-kitbox host face — Spare-Parts Vault (Teilekiste) Cordis plugin.
 * Provides `ctx.provide('kitbox', store)` and 5 closed-schema tools so agents
 * stash single-object Sand3D drafts cleanly and compose them on dsh-plinth.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  KitboxStore,
  extractPartStandaloneSource,
  normalizeSlug,
  resolveEntryDef,
  validateKitboxSource,
  type KitboxBboxMm,
} from '../core/index.ts'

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

function readJsonBody(req: any, limit = 64 * 1024): Promise<Json> {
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

interface SprueCompileCheckResult {
  ok: boolean
  stage?: string
  error?: string
  line?: number
  def?: string
  partCount?: number
  totalBboxMm?: KitboxBboxMm | null
  buildMs?: number
  warnings?: string[]
}

interface SprueLike {
  load(): Promise<{ ok?: boolean; source?: string; rev?: number; error?: string }>
  state(): Promise<{ totalBboxMm?: KitboxBboxMm | null; hasBuild?: boolean; buildKind?: string | null }>
  patch?(input: { source: string; note?: string }): Promise<Record<string, unknown>>
  compileCheck?(source: string): Promise<SprueCompileCheckResult>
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
            const slug = normalizeSlug(String(args.slug ?? ''))
            // Fast static guard before invoking Sand3D compiler (<1 ms)
            validateKitboxSource(slug, explicitSource)
            if (!resolveEntryDef(explicitSource)) {
              throw new Error(
                `kitbox: asset "${slug}" has no top-level def — wrap the Sand3D geometry in a zero-arg \`def ${slug}():\` (or \`def scene():\`) returning \`s3d.group(...)\``,
              )
            }

            let compiled = false
            let bboxMm: KitboxBboxMm | null = null
            let partCount: number | undefined
            let buildMs: number | undefined
            let warnings: string[] | undefined

            if (spruePeer && typeof spruePeer.compileCheck === 'function') {
              const check = await spruePeer.compileCheck(explicitSource)
              if (!check?.ok) {
                return {
                  ok: false,
                  compiled: false,
                  stage: check?.stage ?? 'compile',
                  error: check?.error ?? 'Sand3D compile check failed — fix the script and retry kitbox_save',
                  ...(check?.line !== undefined ? { line: check.line } : {}),
                  ...(check?.def !== undefined ? { def: check.def } : {}),
                  ...(check?.buildMs !== undefined ? { buildMs: check.buildMs } : {}),
                }
              }
              compiled = true
              bboxMm = check.totalBboxMm ?? null
              partCount = check.partCount
              buildMs = check.buildMs
              warnings = check.warnings
            }

            return {
              ok: true,
              compiled,
              ...(partCount !== undefined ? { partCount } : {}),
              ...(buildMs !== undefined ? { buildMs } : {}),
              ...(warnings && warnings.length > 0 ? { warnings } : {}),
              asset: await store.save({
                slug,
                source: explicitSource,
                ...(compiled ? { bboxMm } : {}),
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
            const stCheck = await spruePeer.state().catch(() => null)
            if (stCheck?.hasBuild) {
              return {
                ok: false,
                error:
                  'Active sprue scene is a frozen imported mesh (no parametric program.py) — Kitbox only stores parametric Sand3D scripts. Re-draft it as a Sand3D def first, or pass explicit source to kitbox_save.',
              }
            }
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
        '[kitbox · vault] Stash the current active dsh-sprue scene (or a single named `def` via `part`) straight into the Kitbox vault by slug — extracts imports/constants/helper defs, compile-checks standalone, and captures measured bboxMm with zero manual copy-paste.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          slug: { type: 'string', description: 'Asset slug to save under (e.g. "gift_sled", "cafe_chair", "hero_moth").' },
          part: {
            type: 'string',
            description: 'Optional top-level def name to extract standalone from a multi-part scene (includes transitive helpers & constants).',
          },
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
            const stCheck = await spruePeer.state().catch(() => null)
            if (stCheck?.hasBuild) {
              return {
                ok: false,
                error:
                  'Active sprue scene is a frozen imported mesh (no parametric program.py) — Kitbox only stores parametric Sand3D scripts. Re-draft it as a Sand3D def first, or pass explicit source to kitbox_save.',
              }
            }
            return { ok: false, error: loaded?.error ?? 'no active sprue program to stash' }
          }
          const partName = typeof args.part === 'string' && args.part.trim() ? args.part.trim() : null
          let sourceToSave = loaded.source
          let bboxMm: KitboxBboxMm | null = null
          let extractedDefs: string[] | undefined
          if (partName) {
            const extracted = extractPartStandaloneSource(loaded.source, partName)
            sourceToSave = extracted.source
            extractedDefs = extracted.includedDefs
            if (typeof spruePeer.compileCheck === 'function') {
              const check = await spruePeer.compileCheck(sourceToSave)
              if (!check.ok) {
                return {
                  ok: false,
                  stage: check.stage ?? 'build',
                  error: `extracted def "${extracted.defName}" failed standalone compileCheck: ${check.error ?? 'build error'}`,
                  ...(check.line !== undefined ? { line: check.line } : {}),
                  ...(check.def !== undefined ? { def: check.def } : {}),
                }
              }
              bboxMm = check.totalBboxMm ?? null
            }
          } else {
            const st = await spruePeer.state().catch(() => ({ totalBboxMm: null }))
            bboxMm = st?.totalBboxMm ?? null
          }
          const asset = await store.save({
            slug: String(args.slug ?? ''),
            source: sourceToSave,
            bboxMm,
            ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
            ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
          })
          return {
            ok: true,
            fromRev: loaded.rev ?? null,
            ...(extractedDefs ? { extractedPart: partName, includedDefs: extractedDefs } : {}),
            asset,
          }
        }),
    },
    {
      name: 'kitbox_list',
      description:
        '[kitbox · vault] List all saved reusable Musterstück assets in the Kitbox (optionally filtered by tag). Pass tag="pattern" to list curated built-in starter meta-patterns (pattern_terrain_ridged, pattern_water_surface, pattern_russian_doll_building, pattern_fk_figure_rig).',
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
      name: 'kitbox_fork',
      description:
        '[kitbox · vault] Fork an existing Kitbox Musterstück asset under a new slug with optional literal parameter/color/pose replacements (eliminates rewriting large programs from memory for variants, poses, or cast members). Optionally load & compile on dsh-sprue.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fromSlug: { type: 'string', description: 'Existing source asset slug to clone.' },
          toSlug: { type: 'string', description: 'New variant asset slug (e.g. "cat_sit", "person_02").' },
          replacements: {
            type: 'array',
            description: 'Optional literal string replacements applied in order to the cloned Sand3D source.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                find: { type: 'string' },
                replace: { type: 'string' },
              },
              required: ['find', 'replace'],
            },
          },
          tags: { type: 'array', items: { type: 'string' }, description: 'Optional replacement tags (inherits source tags if omitted).' },
          notes: { type: 'string', description: 'Optional note for the forked variant.' },
          loadOnStage: {
            type: 'boolean',
            description: 'When true, immediately load and compile the forked variant on dsh-sprue (default false).',
          },
        },
        required: ['fromSlug', 'toSlug'],
      },
      output: { schema: { type: 'object' }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_fork', async () => {
          const replacements = Array.isArray(args.replacements)
            ? args.replacements
                .filter((r): r is { find: string; replace: string } => Boolean(r && typeof (r as any).find === 'string' && typeof (r as any).replace === 'string'))
                .map((r) => ({ find: r.find, replace: r.replace }))
            : undefined
          const forked = await store.fork({
            fromSlug: String(args.fromSlug ?? ''),
            toSlug: String(args.toSlug ?? ''),
            ...(replacements ? { replacements } : {}),
            ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
            ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
          })
          if (args.loadOnStage === true) {
            if (!spruePeer || typeof spruePeer.patch !== 'function') {
              return { ok: true, asset: forked.meta, replacementsApplied: forked.replacementsApplied, stageLoaded: false }
            }
            const buildRes = await spruePeer.patch({
              source: forked.source,
              note: `kitbox: forked ${String(args.fromSlug ?? '')} -> ${forked.meta.slug}`,
            })
            if (buildRes?.ok && buildRes.totalBboxMm !== undefined) {
              await store.save({
                slug: forked.meta.slug,
                source: forked.source,
                tags: forked.meta.tags,
                notes: forked.meta.notes,
                bboxMm: buildRes.totalBboxMm as KitboxBboxMm | null,
              })
            }
            return compactBuild({
              ...buildRes,
              forkedFrom: String(args.fromSlug ?? ''),
              asset: forked.meta,
              replacementsApplied: forked.replacementsApplied,
              stageLoaded: true,
            })
          }
          return {
            ok: true,
            forkedFrom: String(args.fromSlug ?? ''),
            asset: forked.meta,
            replacementsApplied: forked.replacementsApplied,
            stageLoaded: false,
          }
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
    {
      name: 'kitbox_import_action',
      description:
        '[kitbox · motion vault] Deterministically import, clean (idle trim, single-frame spike filter, error-bounded keyframe decimation), rig-bind, and SHA-256 seal a reusable motion clip (`wk.action.v1`) into the embedded SQLite vault (`vault.db`). Accepts CSV, pose_frame JSON, or wk.action.v1 JSON via inline `data` or local `filePath`. Never throws or crashes on bad data; pass `dryRun: true` to inspect cleanup stats before committing.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          slug: { type: 'string', description: 'Unique action clip slug (e.g. "shaolin_bow_stance", "wave_hello").' },
          data: { type: 'string', description: 'Inline UTF-8 CSV or JSON pose track (omit when using filePath).' },
          filePath: { type: 'string', description: 'Optional path to a local CSV/JSON pose track file (e.g. uploaded attachment path).' },
          format: { type: 'string', enum: ['auto', 'csv', 'json'], description: 'Input format hint (default "auto").' },
          rigFamily: { type: 'string', description: 'Target rig family label (e.g. "puppenspiel_cast", "doll_v0_human_31dof").' },
          rigFingerprint: { type: 'string', description: 'Optional canonical SHA-256 rig fingerprint binding.' },
          fps: { type: 'number', description: 'Fallback FPS when CSV uses a frame index column (default 10).' },
          trimIdle: { type: 'boolean', description: 'Trim leading/trailing flat idle spans like intro talking (default true).' },
          maxSpikeDeg: { type: 'number', description: 'Isolated single-frame jump spike filter threshold in deg (default 45; 0 disables).' },
          epsilonDeg: { type: 'number', description: 'Ramer-Douglas-Peucker decimation max error in deg (default 1.0; 0 keeps all keys).' },
          allowedJoints: { type: 'array', items: { type: 'string' }, description: 'Optional target rig joint allowlist.' },
          jointMap: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional source->target joint rename map.' },
          tags: { type: 'array', items: { type: 'string' }, description: 'Search tags (e.g. ["shaolin", "puppenspiel", "stance"]).' },
          notes: { type: 'string', description: 'Optional human notes.' },
          dryRun: { type: 'boolean', description: 'When true, run parse/filter/decimation and return stats without saving.' },
        },
        required: ['slug'],
      },
      output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_import_action', async () => {
          let payload = typeof args.data === 'string' ? args.data : ''
          if (!payload.trim() && typeof args.filePath === 'string' && args.filePath.trim()) {
            try {
              payload = await readFile(args.filePath.trim(), 'utf8')
            } catch (err) {
              return {
                ok: false,
                stage: 'parse',
                saved: false,
                warnings: [],
                errors: [`cannot read filePath "${args.filePath.trim()}": ${msg(err)}`],
              }
            }
          }
          const res = await store.importAction({
            slug: String(args.slug ?? ''),
            data: payload,
            format: args.format === 'csv' || args.format === 'json' ? args.format : 'auto',
            rigFamily: typeof args.rigFamily === 'string' ? args.rigFamily : undefined,
            rigFingerprint: typeof args.rigFingerprint === 'string' ? args.rigFingerprint : undefined,
            fps: typeof args.fps === 'number' && Number.isFinite(args.fps) ? args.fps : undefined,
            trimIdle: typeof args.trimIdle === 'boolean' ? args.trimIdle : undefined,
            maxSpikeDeg: typeof args.maxSpikeDeg === 'number' && Number.isFinite(args.maxSpikeDeg) ? args.maxSpikeDeg : undefined,
            epsilonDeg: typeof args.epsilonDeg === 'number' && Number.isFinite(args.epsilonDeg) ? args.epsilonDeg : undefined,
            allowedJoints: Array.isArray(args.allowedJoints) ? args.allowedJoints.map(String) : undefined,
            jointMap:
              args.jointMap && typeof args.jointMap === 'object' && !Array.isArray(args.jointMap)
                ? (args.jointMap as Record<string, string>)
                : undefined,
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
            notes: typeof args.notes === 'string' ? args.notes : undefined,
            dryRun: args.dryRun === true,
          })
          // Strip raw channels from tool output so LLM context stays tiny (~10 lines!)
          const { clip: _omit, ...compact } = res
          return compact
        }),
    },
    {
      name: 'kitbox_query',
      description:
        '[kitbox · sqlite vault] Safe read-only structured query over the embedded SQLite Kitbox vault (`vault.db`) across Sand3D Musterstück assets and sealed `wk.action.v1` motion clips. Filter by text, tag, rigFamily, rigFingerprint, joint name, or duration without dumping the whole vault into context.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['assets', 'actions', 'all'], description: 'What to search: "assets", "actions", or "all" (default).' },
          text: { type: 'string', description: 'Substring match across slug, notes, tags, defs, rigFamily, or segment labels.' },
          tag: { type: 'string', description: 'Exact tag filter.' },
          rigFamily: { type: 'string', description: 'Rig family substring filter for motion clips (e.g. "puppenspiel").' },
          rigFingerprint: { type: 'string', description: 'Rig fingerprint hex prefix filter.' },
          joint: { type: 'string', description: 'Joint channel substring filter for motion clips (e.g. "hum_knee_L").' },
          minDurationS: { type: 'number', description: 'Minimum clip duration in seconds.' },
          maxDurationS: { type: 'number', description: 'Maximum clip duration in seconds.' },
          limit: { type: 'integer', description: 'Max rows per kind (1..100, default 30).' },
        },
      },
      output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
      execute: (args: Json) =>
        guard('kitbox_query', async () => {
          const kind = args.kind === 'assets' || args.kind === 'actions' ? args.kind : 'all'
          const result = store.queryVault({
            kind,
            text: typeof args.text === 'string' ? args.text : undefined,
            tag: typeof args.tag === 'string' ? args.tag : undefined,
            rigFamily: typeof args.rigFamily === 'string' ? args.rigFamily : undefined,
            rigFingerprint: typeof args.rigFingerprint === 'string' ? args.rigFingerprint : undefined,
            joint: typeof args.joint === 'string' ? args.joint : undefined,
            minDurationS: typeof args.minDurationS === 'number' && Number.isFinite(args.minDurationS) ? args.minDurationS : undefined,
            maxDurationS: typeof args.maxDurationS === 'number' && Number.isFinite(args.maxDurationS) ? args.maxDurationS : undefined,
            limit: typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : undefined,
          })
          return { ok: true, ...result }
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
          const q = store.queryVault({ limit: 1 })
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: '0.2.0',
            storeDir,
            vaultDb: store.vault.dbPath,
            assetCount: q.totals.assets,
            actionCount: q.totals.actions,
            actionVersionCount: q.totals.actionVersions,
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

      const disposeLoad = webServer.register({
        kind: 'exact',
        path: '/api/kitbox/load',
        handler: async (req: any, res: any) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST required' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const slug = typeof body.slug === 'string' ? body.slug.trim() : ''
            if (!slug) {
              sendJson(res, 400, { ok: false, error: 'slug is required' })
              return
            }
            if (!spruePeer || typeof spruePeer.patch !== 'function') {
              sendJson(res, 503, { ok: false, error: 'dsh-sprue peer service unavailable' })
              return
            }
            const found = await store.get(slug)
            if (!found) {
              sendJson(res, 404, { ok: false, error: `kitbox asset "${slug}" not found` })
              return
            }
            const buildRes = await spruePeer.patch({
              source: found.source,
              note: `kitbox: loaded ${found.meta.slug}`,
            })
            sendJson(res, buildRes?.ok === false ? 422 : 200, compactBuild({ ...buildRes, loadedSlug: found.meta.slug }))
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) })
          }
        },
      })
      routeCtx.effect(() => disposeLoad, `${name}: route /api/kitbox/load`)

      const disposeActions = webServer.register({
        kind: 'exact',
        path: '/api/kitbox/actions',
        handler: async (req: any, res: any) => {
          try {
            const url = new URL(req.url || '/', 'http://127.0.0.1')
            const q = store.queryVault({
              kind: 'actions',
              text: url.searchParams.get('text') ?? undefined,
              tag: url.searchParams.get('tag') ?? undefined,
              rigFamily: url.searchParams.get('rigFamily') ?? undefined,
              joint: url.searchParams.get('joint') ?? undefined,
            })
            sendJson(res, 200, { ok: true, actions: q.actions, totals: q.totals })
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) })
          }
        },
      })
      routeCtx.effect(() => disposeActions, `${name}: route /api/kitbox/actions`)

      const disposeActionGet = webServer.register({
        kind: 'exact',
        path: '/api/kitbox/action',
        handler: async (req: any, res: any) => {
          try {
            const url = new URL(req.url || '/', 'http://127.0.0.1')
            const slug = url.searchParams.get('slug')?.trim() ?? ''
            const hash = url.searchParams.get('hash')?.trim() ?? undefined
            if (!slug && !hash) {
              sendJson(res, 400, { ok: false, error: 'slug or hash query param required' })
              return
            }
            const clip = store.getAction(slug, hash)
            if (!clip) {
              sendJson(res, 404, { ok: false, error: `action clip "${slug || hash}" not found` })
              return
            }
            sendJson(res, 200, { ok: true, clip })
          } catch (err) {
            sendJson(res, 400, { ok: false, error: msg(err) })
          }
        },
      })
      routeCtx.effect(() => disposeActionGet, `${name}: route /api/kitbox/action`)

      const disposeActionImport = webServer.register({
        kind: 'exact',
        path: '/api/kitbox/action/import',
        handler: async (req: any, res: any) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'POST required' })
            return
          }
          try {
            const body = await readJsonBody(req, 8 * 1024 * 1024)
            const receipt = await store.importAction({
              slug: typeof body.slug === 'string' ? body.slug : '',
              data: typeof body.data === 'string' ? body.data : '',
              format: body.format === 'csv' || body.format === 'json' ? body.format : 'auto',
              rigFamily: typeof body.rigFamily === 'string' ? body.rigFamily : undefined,
              rigFingerprint: typeof body.rigFingerprint === 'string' ? body.rigFingerprint : undefined,
              fps: typeof body.fps === 'number' ? body.fps : undefined,
              trimIdle: typeof body.trimIdle === 'boolean' ? body.trimIdle : undefined,
              maxSpikeDeg: typeof body.maxSpikeDeg === 'number' ? body.maxSpikeDeg : undefined,
              epsilonDeg: typeof body.epsilonDeg === 'number' ? body.epsilonDeg : undefined,
              allowedJoints: Array.isArray(body.allowedJoints) ? body.allowedJoints.map(String) : undefined,
              tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
              notes: typeof body.notes === 'string' ? body.notes : undefined,
              dryRun: body.dryRun === true,
            })
            const { clip: _omit, ...compact } = receipt
            sendJson(res, receipt.ok ? 200 : 422, compact)
          } catch (err) {
            sendJson(res, 400, { ok: false, stage: 'parse', saved: false, warnings: [], errors: [msg(err)] })
          }
        },
      })
      routeCtx.effect(() => disposeActionImport, `${name}: route /api/kitbox/action/import`)
    },
  )
}
