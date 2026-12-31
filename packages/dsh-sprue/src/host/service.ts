/**
 * dsh-sprue host service — orchestrates the pure core (store, sidecar, draft
 * provider) for agent tools and HTTP routes.
 *
 * Every I/O boundary is injectable (spawnFn, fetchImpl) so `node --test` can
 * mock the model AND the sidecar; production uses real spawn/fetch.
 *
 * MVP laws honored here:
 * - L33: the LLM is a pluggable `draft_provider` — never hardcoded; model
 *   identity lives only in SprueConfig.
 * - L75 (Fail-Open ≠ Fail-Silent): observer errors are recorded on an
 *   ObserverTracker and surfaced via health()/state().
 * - Storage: only under cfg.storeDir (sprue's own namespace).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analyzeGlbCompression,
  buildContextEditPrompt,
  buildDustHeader,
  buildPartLocationHints,
  BuildCache,
  compressGlbStaticMeshes,
  createHttpCompilerBackend,
  createLocalPythonBackend,
  evaluateCompressionAdvisory,
  generateDraft,
  listParts,
  parseGlbSummary,
  patchPartSource,
  PILOT_PART_MANIFEST_CAP,
  programKey,
  ProgramStore,
  requestPilotVerdict,
  resolvePartContext,
  spliceContextDraft,
  type Bbox,
  type CompilerBackend,
  type CompressionAdvisory,
  type DraftProviderConfig,
  type GlbJoint,
  type GlbLight,
  type GlbPart,
  lintRussianDollStructure,
  type PilotVerdict,
  type SpawnFn,
} from '../core/index.ts'
import { PLUGIN_NAME, PLUGIN_VERSION } from '../shared/types.ts'
import type { SprueConfig } from './config.ts'

export interface ObserverEntry {
  at: string
  where: string
  message: string
}

/** Fail-Open ≠ Fail-Silent: record observer errors, cap the ring at 50. */
export class ObserverTracker {
  private entries: ObserverEntry[] = []

  record(where: string, err: unknown): void {
    this.entries.push({
      at: new Date().toISOString(),
      where,
      message: err instanceof Error ? err.message : String(err),
    })
    if (this.entries.length > 50) this.entries = this.entries.slice(-50)
  }

  list(): ObserverEntry[] {
    return [...this.entries]
  }

  last(): ObserverEntry | null {
    return this.entries.length > 0 ? this.entries[this.entries.length - 1]! : null
  }
}

export interface SprueServiceDeps {
  /** Injectable compiler backend (ADR-001); defaults to HTTP when cfg.compiler is set, else local Python. */
  compiler?: CompilerBackend
  /** Injectable spawner (unit tests); defaults to child_process.spawn. */
  spawnFn?: SpawnFn
  /** Injectable fetch for the draft provider / pilot / HTTP compiler (unit tests). */
  fetchImpl?: typeof fetch
  /** Injectable GLB summary parser (unit tests count parse calls); defaults to the real parser. */
  parseGlbSummary?: typeof parseGlbSummary
  observer?: ObserverTracker
  /** Active design id (store key under storeDir). v0.1: single design. */
  modelId?: string
}

export interface BuildOutput {
  ok: boolean
  activeScene?: string
  error?: string
  /** Failure stage: guard | parse | exec | build | export | glb | timeout | spawn | draft | store | patch | upload | config | scene_mismatch */
  stage?: string
  /** 1-based line in program.py when a Python parse/exec/build error occurs (M7). */
  line?: number
  /** Enclosing def name in program.py when a Python runtime error occurs (M7). */
  def?: string
  rev?: number
  parts?: GlbPart[]
  totalBboxMm?: Bbox | null
  buildMs?: number
  /** Non-blocking Russian-Doll soft structural lint advisories (Pre-GNF Bridge). */
  warnings?: string[]
  /** Escalating draw-call compression advisory (never auto-triggers; silent when muted). */
  compressionAdvisory?: CompressionAdvisory
  /** Present when parallel Best-of-N drafting (shots > 1) ran. */
  shotsAttempted?: number
  shotsSucceeded?: number
}

export interface GenerateInput {
  prompt?: string
  /** Reference images as data: URLs (Dust vision input, ≤4). */
  images?: string[]
  largestDimension?: number
  bbox?: { min: [number, number, number]; max: [number, number, number] }
  maxTokens?: number
  /** Optional GLB node or def name to include as edit context for partial re-drafting. */
  contextPart?: string
  /** Optional targeted change instruction for `contextPart`. */
  editInstruction?: string
  /** Parallel Best-of-N draft shots (1 = single slot default; 2–4 = parallel race). */
  shots?: number
}

const GLB_MAGIC = 0x46546c67 // 'glTF' little-endian
const VIEW_NAMES = ['A', 'B', 'C', 'D'] as const
/** Max per-part entries returned directly to LLM tools to avoid 48–290 KB context bloat. */
export const TOOL_PARTS_CAP = 60

/** Compact parts/partHints for LLM tool outputs while preserving totals and bbox. */
export function compactBuildForTool<T extends Record<string, unknown>>(out: T): T {
  const parts = Array.isArray(out.parts) ? (out.parts as GlbPart[]) : null
  const preservedCount = typeof out.partCount === 'number' ? out.partCount : parts?.length
  if (!parts || parts.length <= TOOL_PARTS_CAP) {
    return parts ? ({ ...out, partCount: preservedCount } as T) : out
  }
  const kept = parts.slice(0, TOOL_PARTS_CAP)
  const keptNames = new Set(kept.map((p) => p.name))
  const rawHints =
    out.partHints && typeof out.partHints === 'object' && !Array.isArray(out.partHints)
      ? (out.partHints as Record<string, unknown>)
      : null
  const compactHints = rawHints
    ? Object.fromEntries(Object.entries(rawHints).filter(([k]) => keptNames.has(k)))
    : undefined
  return {
    ...out,
    partCount: preservedCount,
    partsTruncated: true,
    parts: kept,
    ...(compactHints !== undefined ? { partHints: compactHints } : {}),
  }
}

async function probeOpenAiEndpoint(
  baseUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ reachable: boolean; healthStatus: number | null; models: string[]; error?: string }> {
  const origin = baseUrl.replace(/\/v1\/?$/i, '').replace(/\/+$/, '')
  const v1 = baseUrl.replace(/\/+$/, '')
  const timeout = () => AbortSignal.timeout(3_000)
  let healthStatus: number | null = null
  const models: string[] = []
  try {
    const h = await fetchImpl(`${origin}/health`, { signal: timeout() })
    healthStatus = h.status
  } catch (err) {
    return { reachable: false, healthStatus: null, models: [], error: msg(err) }
  }
  try {
    const m = await fetchImpl(`${v1}/models`, { signal: timeout() })
    if (m.ok) {
      const data = (await m.json()) as { data?: Array<{ id?: string }> }
      for (const item of data.data ?? []) {
        if (typeof item?.id === 'string' && item.id) models.push(item.id)
      }
    }
  } catch {
    /* /models is advisory */
  }
  return { reachable: healthStatus !== null && healthStatus >= 200 && healthStatus < 500, healthStatus, models }
}

/** Valid sand3d.material() preset names (surfaced to prevent retry loops). */
export const SAND3D_MATERIAL_PRESETS =
  'oak, walnut, pine, birch, steel, brushed_steel, chrome, aluminium, brass, copper, painted_metal, plastic, glossy_plastic, rubber, glass, ceramic, fabric, velvet, leather, marble, concrete, bark, leaf, moss, grass, rock, soil, sand, water, snow, foam, smoke, fog, light'

/** Self-contained agent hint surfaced by sprue_inspect so any LLM drives sprue_* without reading workspace code. */
export const SPRUE_WORKFLOW_HINT =
  `Use studio tools only (never read workspace source or .dsh/sprue files). Primary loop: sprue_patch_part (omit part for full program, or pass part for surgical def edits — compact output by default; failed patches do not bump rev) → verify numeric world bboxes (z-up mm) & sprue_inspect(part=...) → sprue_preview (fast 2x2 native-vision contact sheet, 1 shot per rev) → kitbox_stash_current(part=...) / kitbox_fork → plinth_compose. Scene safety: sprue_scene(action="scratch") for safe probes; sprue_scene(save_as) snapshots and stays on the active scene by default; pass expectedScene on patches to guard against concurrent switches. Imports allowed: sand3d, numpy, math, random. Material presets: ${SAND3D_MATERIAL_PRESETS}.`

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export type BuildOrigin =
  | { origin: 'generated'; programSha256: string; builtAt: string }
  | { origin: 'imported'; importedAt: string; filename: string }

let serviceTmpSeq = 0

async function atomicWriteUtf8(path: string, content: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++serviceTmpSeq}.tmp`
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

async function writeBuildOrigin(store: ProgramStore, origin: BuildOrigin): Promise<void> {
  await store.writeBuildFile('origin.json', Buffer.from(JSON.stringify(origin, null, 2), 'utf8'))
}

function rewriteSkydomePaths(value: unknown, fromPrefix: string, toPrefix: string): unknown {
  if (typeof value === 'string') {
    if (value === fromPrefix || value.startsWith(`${fromPrefix}/`) || value.startsWith(`${fromPrefix}\\`)) {
      return toPrefix + value.slice(fromPrefix.length)
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewriteSkydomePaths(item, fromPrefix, toPrefix))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = rewriteSkydomePaths(v, fromPrefix, toPrefix)
    }
    return out
  }
  return value
}

export class SprueService {
  readonly cfg: SprueConfig
  modelId: string
  private readonly deps: SprueServiceDeps
  private activeLoadPromise: Promise<void> | null = null
  private store: ProgramStore | null = null
  /** Content-addressed build cache: sha256(source) → compiled result (in-memory LRU). */
  private readonly buildCache = new BuildCache()
  /** Hot cache for state(): the parsed asset.glb summary, keyed (mtimeMs:size). */
  private glbSummaryCache: { key: string; parts: GlbPart[]; lights: GlbLight[]; joints: GlbJoint[]; totalBboxMm: Bbox | null } | null = null
  /** Hot cache for state(): partHints + partsDefined, keyed by (programKey:glbKey). */
  private partHintsCache: { key: string; partsDefined: string[]; partHints: Record<string, unknown> } | null = null
  /** Live Browser WebGL 2x2 contact-sheet snapshot relay for sprue_preview (<250ms, 0 disk bytes). */
  private browserHeartbeatAt = 0
  private browserHeartbeatScene: string | null = null
  private snapshotSeq = 0
  private pendingSnapshot: {
    id: string
    scene: string
    size: number
    resolve: (dataUrl: string | null) => void
    timer: ReturnType<typeof setTimeout>
  } | null = null
  /** Mechanical 1-shot-per-(scene,rev,stamp) cap for sprue_preview. */
  private lastPreviewedKey: string | null = null
  /** Per-service promise-queue write mutex (M4): serializes store mutations. */
  private writeChain: Promise<void> = Promise.resolve()

  recordBrowserHeartbeat(scene?: string): void {
    this.browserHeartbeatAt = Date.now()
    if (scene && scene.trim()) this.browserHeartbeatScene = scene.trim()
  }

  pollPendingSnapshot(): { id: string; scene: string; size: number } | null {
    this.recordBrowserHeartbeat()
    if (!this.pendingSnapshot) return null
    return {
      id: this.pendingSnapshot.id,
      scene: this.pendingSnapshot.scene,
      size: this.pendingSnapshot.size,
    }
  }

  submitBrowserSnapshot(id: string, imageDataUrl: string | null): boolean {
    if (!this.pendingSnapshot || this.pendingSnapshot.id !== id) return false
    const pending = this.pendingSnapshot
    this.pendingSnapshot = null
    clearTimeout(pending.timer)
    pending.resolve(typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/') ? imageDataUrl : null)
    return true
  }

  private requestBrowserSnapshot(scene: string, size = 448, timeoutMs = 4_500): Promise<string | null> {
    if (this.pendingSnapshot) {
      clearTimeout(this.pendingSnapshot.timer)
      this.pendingSnapshot.resolve(null)
      this.pendingSnapshot = null
    }
    const id = `sprue-snap-${++this.snapshotSeq}-${Date.now()}`
    return new Promise<string | null>((resolveSnap) => {
      const timer = setTimeout(() => {
        if (this.pendingSnapshot?.id === id) {
          this.pendingSnapshot = null
          resolveSnap(null)
        }
      }, timeoutMs)
      this.pendingSnapshot = { id, scene, size, resolve: resolveSnap, timer }
    })
  }

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.writeChain
    let release!: () => void
    this.writeChain = new Promise<void>((resolve) => {
      release = resolve
    })
    return prev.then(fn).finally(release)
  }

  private readonly compiler: CompilerBackend

  constructor(cfg: SprueConfig, deps: SprueServiceDeps = {}) {
    this.cfg = cfg
    this.deps = deps
    this.modelId = deps.modelId ?? 'current'
    if (deps.modelId) this.activeLoadPromise = Promise.resolve()
    this.compiler =
      deps.compiler ??
      (cfg.compiler
        ? createHttpCompilerBackend({
            baseUrl: cfg.compiler.baseUrl,
            ...(cfg.compiler.apiKey !== undefined ? { apiKey: cfg.compiler.apiKey } : {}),
            timeoutMs: cfg.sidecarTimeoutMs,
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          })
        : createLocalPythonBackend({
            pythonBin: cfg.pythonBin,
            runnerPath: cfg.runnerPath,
            exportMeshPath: cfg.exportMeshPath,
            timeoutMs: cfg.sidecarTimeoutMs,
            renderDevice: cfg.renderDevice,
            ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
          }))
  }

  private activeSceneFile(): string {
    return join(this.cfg.storeDir, 'active-scene.json')
  }

  private async persistActiveScene(sceneId: string): Promise<void> {
    await mkdir(this.cfg.storeDir, { recursive: true })
    await atomicWriteUtf8(this.activeSceneFile(), JSON.stringify({ activeScene: sceneId }, null, 2))
  }

  private resetActiveCaches(): void {
    this.store = null
    this.glbSummaryCache = null
    this.partHintsCache = null
    this.pilotShots = { rev: -1, count: 0 }
  }

  private async ensure(): Promise<ProgramStore> {
    if (!this.activeLoadPromise) {
      this.activeLoadPromise = (async () => {
        try {
          const raw = await readFile(this.activeSceneFile(), 'utf8')
          const parsed = JSON.parse(raw) as { activeScene?: unknown }
          if (typeof parsed?.activeScene === 'string' && parsed.activeScene.trim().length > 0) {
            // Validate via ProgramStore constructor before adopting
            new ProgramStore(this.cfg.storeDir, parsed.activeScene.trim())
            this.modelId = parsed.activeScene.trim()
          }
        } catch {
          /* default to current */
        }
      })()
    }
    await this.activeLoadPromise
    if (!this.store) {
      const store = new ProgramStore(this.cfg.storeDir, this.modelId)
      await store.init()
      this.store = store
    }
    return this.store
  }

  // ---------------------------------------------------------------- health

  async health(opts?: { probeProviders?: boolean }): Promise<Record<string, unknown>> {
    let storeInfo: Record<string, unknown> = {
      dir: join(this.cfg.storeDir, this.modelId),
      rev: 0,
      hasBuild: false,
      updatedAt: null,
    }
    try {
      const store = await this.ensure()
      const meta = await store.meta()
      const hasBuild =
        (await store.hasBuildFile('asset.glb')) || (await store.hasBuildFile('asset.stl'))
      storeInfo = { dir: store.dir, rev: meta.rev, hasBuild, updatedAt: meta.updatedAt }
    } catch (err) {
      this.deps.observer?.record('health.store', err)
    }
    const fetchImpl = this.deps.fetchImpl ?? fetch
    let providerProbe: Record<string, unknown> | undefined
    let pilotProbe: Record<string, unknown> | undefined
    let localLlmProbe: Record<string, unknown> | undefined
    if (opts?.probeProviders) {
      if (this.cfg.provider?.baseUrl) {
        providerProbe = await probeOpenAiEndpoint(this.cfg.provider.baseUrl, fetchImpl)
      }
      if (this.cfg.pilot?.baseUrl) {
        pilotProbe = await probeOpenAiEndpoint(this.cfg.pilot.baseUrl, fetchImpl)
      }
      const localBaseUrl = process.env.SPRUE_LOCAL_LLM_URL?.trim() || 'http://127.0.0.1:8080/v1'
      const probe = await probeOpenAiEndpoint(localBaseUrl, fetchImpl)
      localLlmProbe = {
        baseUrl: localBaseUrl,
        reachable: probe.reachable,
        activeModel: probe.models[0] ?? null,
        models: probe.models,
        ...(probe.error ? { error: probe.error } : {}),
      }
    }
    const compilerHealth = await this.compiler.health({ probe: opts?.probeProviders })
    const storage = await this.storageStats().catch(() => null)
    return {
      ok: true,
      plugin: PLUGIN_NAME,
      version: PLUGIN_VERSION,
      activeScene: this.modelId,
      store: storeInfo,
      ...(storage ? { storage } : {}),
      compiler: compilerHealth,
      sidecar: {
        pythonBin: this.cfg.pythonBin,
        available: this.compiler.kind === 'http' ? compilerHealth.available : existsSync(this.cfg.pythonBin),
        runner: this.compiler.kind === 'http' ? true : existsSync(this.cfg.runnerPath),
      },
      provider: this.cfg.provider
        ? {
            baseUrl: this.cfg.provider.baseUrl,
            model: this.cfg.provider.model ?? '(server default)',
            ...(providerProbe !== undefined ? { live: providerProbe } : {}),
          }
        : null,
      pilot: this.cfg.pilot
        ? {
            baseUrl: this.cfg.pilot.baseUrl,
            model: this.cfg.pilot.model ?? '(server default)',
            ...(pilotProbe !== undefined ? { live: pilotProbe } : {}),
          }
        : null,
      ...(localLlmProbe !== undefined ? { localLlm: localLlmProbe } : {}),
      observerErrors: this.deps.observer?.list().length ?? 0,
      lastObserverError: this.deps.observer?.last() ?? null,
    }
  }

  // ----------------------------------------------------------------- state

  async state(): Promise<Record<string, unknown>> {
    const store = await this.ensure()
    const meta = await store.meta()
    const hasGlb = await store.hasBuildFile('asset.glb')
    const hasStl = !hasGlb && (await store.hasBuildFile('asset.stl'))
    let parts: GlbPart[] = []
    let lights: GlbLight[] = []
    let joints: GlbJoint[] = []
    let totalBboxMm: Bbox | null = null
    let glbKey: string | null = null
    if (hasGlb) {
      // Hot cache: the pane polls state() every 2s; re-reading + re-parsing the
      // GLB each time is wasteful. Key the parsed summary by (mtimeMs,size) so an
      // unchanged asset.glb is parsed exactly once.
      const statInfo = await store.statBuildFile('asset.glb')
      const cacheKey = statInfo ? `${statInfo.mtimeMs}:${statInfo.size}` : null
      glbKey = cacheKey
      if (cacheKey !== null && this.glbSummaryCache !== null && this.glbSummaryCache.key === cacheKey) {
        parts = this.glbSummaryCache.parts
        lights = this.glbSummaryCache.lights
        joints = this.glbSummaryCache.joints
        totalBboxMm = this.glbSummaryCache.totalBboxMm
      } else {
        const glb = await store.readBuildFile('asset.glb')
        if (glb) {
          try {
            const summary = (this.deps.parseGlbSummary ?? parseGlbSummary)(glb)
            parts = summary.parts
            lights = summary.lights ?? []
            joints = summary.joints ?? []
            totalBboxMm = summary.totalBboxMm
            if (cacheKey !== null) this.glbSummaryCache = { key: cacheKey, parts, lights, joints, totalBboxMm }
          } catch (err) {
            this.deps.observer?.record('state.glb', err)
          }
        }
      }
    } else {
      this.glbSummaryCache = null
    }
    const program = await store.loadProgram()
    let partsDefined: string[] = []
    let partHints: Record<string, unknown> = {}
    if (program) {
      const hintKey = `${programKey(program.source)}:${glbKey ?? 'none'}`
      if (this.partHintsCache && this.partHintsCache.key === hintKey) {
        partsDefined = this.partHintsCache.partsDefined
        partHints = this.partHintsCache.partHints
      } else {
        partsDefined = listParts(program.source)
        partHints = buildPartLocationHints(
          program.source,
          parts.length > 0 ? parts.map((p) => p.name) : undefined,
        )
        this.partHintsCache = { key: hintKey, partsDefined, partHints }
      }
    } else {
      this.partHintsCache = null
    }
    // H5 (review 2026-12-16): the pane keys its viewer reload on
    // `${rev}:${buildKind}` — but `sprue_import` rewrites asset.glb WITHOUT
    // bumping rev, so an imported GLB left the stale model on screen until a
    // hard reload. `buildStamp` = (mtimeMs:size) of the active build asset, so
    // any on-disk swap (import, external write) changes the stamp even when the
    // rev does not.
    const activeAsset = hasGlb ? 'asset.glb' : hasStl ? 'asset.stl' : null
    const activeStat = activeAsset ? await store.statBuildFile(activeAsset) : null
    const buildStamp = activeStat ? `${activeStat.mtimeMs}:${activeStat.size}` : null
    const compressionAdvisory = evaluateCompressionAdvisory(parts.length, {
      muted: meta.compressMuted,
      buildCounter: meta.compressBuildCounter ?? 1,
    })
    return {
      activeScene: this.modelId,
      rev: meta.rev,
      updatedAt: meta.updatedAt,
      hasBuild: hasGlb || hasStl,
      buildKind: hasGlb ? 'glb' : hasStl ? 'stl' : null,
      buildStamp,
      partCount: parts.length,
      parts,
      lights,
      joints,
      totalBboxMm,
      programChars: program?.source.length ?? 0,
      partsDefined,
      partHints,
      compressionAdvisory,
      compressMuted: Boolean(meta.compressMuted),
      lastCompression: meta.lastCompression ?? null,
      workflow: SPRUE_WORKFLOW_HINT,
      provider: this.cfg.provider
        ? {
            baseUrl: this.cfg.provider.baseUrl,
            model: this.cfg.provider.model ?? '(server default)',
          }
        : null,
    }
  }

  /** Targeted inspection filter for `sprue_inspect(part=...)` — cuts context noise ~90% and preserves pre-compression def/@part aliases. */
  async inspect(partFilter?: string): Promise<Record<string, unknown>> {
    const st = await this.state()
    const needle = partFilter?.trim()
    if (!needle) return st
    const cleanNeedle = needle.replace(/^@part:/i, '').trim()
    const low = cleanNeedle.toLowerCase()
    const allParts = (st.parts as GlbPart[]) ?? []
    const allJoints = (st.joints as GlbJoint[]) ?? []
    const allHints = (st.partHints as Record<string, { def?: string }>) ?? {}
    const matchedParts = allParts.filter((p) => {
      const hintDef = allHints[p.name]?.def?.toLowerCase()
      return p.name.toLowerCase() === low || p.name.toLowerCase().includes(low) || hintDef === low || hintDef?.includes(low)
    })
    const matchedJoints = allJoints.filter(
      (j) => j.name.toLowerCase().includes(low) || j.node.toLowerCase().includes(low),
    )
    const matchedHints = Object.fromEntries(
      Object.entries(allHints).filter(
        ([k, v]) => k.toLowerCase().includes(low) || (typeof v?.def === 'string' && v.def.toLowerCase().includes(low)),
      ),
    )
    // Pre-compression def/@part alias lookup so `@part:<name>` keeps resolving after `sprue_compress`.
    let aliasMatches: Array<{
      part: string
      def?: string
      lineStart?: number
      lineEnd?: number
      bboxMm?: Bbox
      mergedInto?: string
    }> = []
    try {
      const store = await this.ensure()
      const raw = await readFile(join(store.buildDir, 'aliases.json'), 'utf8')
      const table = JSON.parse(raw) as Record<
        string,
        { def?: string; lineStart?: number; lineEnd?: number; bboxMm?: Bbox; mergedInto?: string }
      >
      for (const [partName, entry] of Object.entries(table)) {
        const pn = partName.toLowerCase()
        const dn = (entry?.def ?? '').toLowerCase()
        if (pn === low || pn.includes(low) || dn === low || dn.includes(low)) {
          aliasMatches.push({ part: partName, ...entry })
        }
      }
      if (aliasMatches.length > 40) aliasMatches = aliasMatches.slice(0, 40)
    } catch {
      /* no compression alias table present */
    }
    return {
      activeScene: st.activeScene,
      rev: st.rev,
      hasBuild: st.hasBuild,
      buildKind: st.buildKind,
      partFilter: cleanNeedle,
      partCount: st.partCount,
      matchedPartCount: matchedParts.length,
      parts: matchedParts,
      joints: matchedJoints,
      totalBboxMm: st.totalBboxMm,
      partsDefined: st.partsDefined,
      partHints: matchedHints,
      ...(aliasMatches.length > 0 ? { preCompressionAliases: aliasMatches } : {}),
    }
  }

  // --------------------------------------------------------------- preview

  /**
   * Native-vision visual preview (`sprue_preview`):
   * - Fast path: live browser Three.js WebGL 2x2 contact sheet (<250 ms, 0 disk bytes, WYSIWYG lighting).
   * - Fallback: headless Blender canonical stills (stitched into 2x2 contact sheet or primary still).
   * Mechanically capped to 1 visual shot per unchanged (scene, rev, buildStamp) unless force=true.
   */
  async preview(opts?: { source?: 'auto' | 'browser' | 'blender'; size?: number; force?: boolean }): Promise<Record<string, unknown>> {
    const store = await this.ensure()
    const meta = await store.meta()
    const hasGlb = await store.hasBuildFile('asset.glb')
    const hasStl = !hasGlb && (await store.hasBuildFile('asset.stl'))
    if (!hasGlb && !hasStl) {
      return { ok: false, stage: 'store', error: 'no build yet — call sprue_patch_part first' }
    }
    const buildKind = hasGlb ? 'glb' : 'stl'
    const activeStat = await store.statBuildFile(`asset.${buildKind}`)
    const buildStamp = activeStat ? `${activeStat.mtimeMs}:${activeStat.size}` : 'none'
    const previewKey = `${this.modelId}:${meta.rev}:${buildStamp}`

    if (!opts?.force && this.lastPreviewedKey === previewKey) {
      return {
        ok: true,
        activeScene: this.modelId,
        rev: meta.rev,
        buildKind,
        skipped: true,
        visualAttached: false,
        note: `Already visually previewed rev ${meta.rev} — mutate the scene before previewing again (or pass force: true if explicitly asked).`,
      }
    }

    const st = hasGlb ? await this.state() : null
    const partCount = typeof st?.partCount === 'number' ? st.partCount : 0
    const totalBboxMm = (st?.totalBboxMm as Bbox | null) ?? null
    const sourcePref = opts?.source ?? 'auto'
    const tileSize = Math.max(256, Math.min(512, Math.trunc(opts?.size ?? 448)))
    const browserLive = Date.now() - this.browserHeartbeatAt < 6_000
    const canTryBrowser =
      sourcePref !== 'blender' &&
      (browserLive || sourcePref === 'browser')

    let imageDataUrl: string | null = null
    let sourceUsed: 'browser_webgl' | 'blender' = 'blender'
    let stills: string[] = []
    let diskBytesAdded = 0

    if (canTryBrowser) {
      const snapped = await this.requestBrowserSnapshot(this.modelId, tileSize, 4_500)
      if (snapped) {
        imageDataUrl = snapped
        sourceUsed = 'browser_webgl'
      } else if (sourcePref === 'browser') {
        return {
          ok: false,
          activeScene: this.modelId,
          rev: meta.rev,
          stage: 'browser_snapshot',
          error: 'no open browser SpruePane responded within 4.5s — open The Sprue pane or omit source for Blender fallback',
        }
      }
    }

    if (!imageDataUrl) {
      const inputPath = join(store.buildDir, `asset.${buildKind}`)
      const views = await this.compiler.renderViews(inputPath, store.stillsDir, {
        timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 180_000),
      })
      if (!views.ok) {
        return { ok: false, rev: meta.rev, stage: views.stage ?? 'render', error: views.error ?? 'preview render failed' }
      }
      stills = views.views ?? []
      sourceUsed = 'blender'
      const primaryStill = stills[0]
      if (primaryStill) {
        try {
          const data = await readFile(primaryStill)
          const mime = primaryStill.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
          imageDataUrl = `data:${mime};base64,${data.toString('base64')}`
        } catch {
          /* non-fatal */
        }
      }
      // Sweep temporary Blender stills immediately after loading bytes so previews never pile up on disk
      for (const fp of stills) {
        await rm(fp, { force: true }).catch(() => {})
      }
      diskBytesAdded = 0
    }

    this.lastPreviewedKey = previewKey
    return {
      ok: true,
      activeScene: this.modelId,
      rev: meta.rev,
      buildKind,
      source: sourceUsed,
      partCount,
      totalBboxMm,
      stills,
      diskBytesAdded,
      imageDataUrl,
      ephemeral: true,
    }
  }

  // ----------------------------------------------------------------- pilot

  /** Pilot shot bookkeeping: bounded per revision (maxShots); a new rev resets. */
  private pilotShots: { rev: number; count: number } = { rev: -1, count: 0 }

  /**
   * Pilot visual critique ([sprue · pilot]): render fresh canonical stills,
   * ask the configured pilotProvider (VLM) for a structured verdict, and
   * return it with shot bookkeeping. Bounded: at most `maxShots` verdicts
   * per revision — the model must change (generate/patch) to reset the
   * budget. The pilot gates geometry; the operator gates taste.
   */
  async pilot(opts?: { focus?: string }): Promise<Record<string, unknown>> {
    const pilotCfg = this.cfg.pilot
    if (!pilotCfg?.baseUrl) {
      return {
        ok: false,
        stage: 'config',
        error:
          'pilotProvider not configured — set pilotProvider.baseUrl (or SPRUE_PILOT_BASE_URL) to a vision LLM endpoint; the draft provider is a different model',
      }
    }
    const store = await this.ensure()
    const meta = await store.meta()
    const hasGlb = await store.hasBuildFile('asset.glb')
    const hasStl = !hasGlb && (await store.hasBuildFile('asset.stl'))
    if (!hasGlb && !hasStl) {
      return { ok: false, stage: 'store', error: 'no build yet — call sprue_generate first' }
    }
    const maxShots = pilotCfg.maxShots ?? 3
    if (this.pilotShots.rev === meta.rev && this.pilotShots.count >= maxShots) {
      return {
        ok: false,
        rev: meta.rev,
        stage: 'pilot',
        error: `pilot shot budget exhausted for rev ${meta.rev} (${maxShots} shots) — change the model (sprue_generate or sprue_patch_part) to reset the budget`,
      }
    }
    const buildKind = hasGlb ? 'glb' : 'stl'
    const inputPath = join(store.buildDir, `asset.${buildKind}`)
    const views = await this.compiler.renderViews(inputPath, store.stillsDir, {
      timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 180_000),
    })
    if (!views.ok) {
      return { ok: false, rev: meta.rev, stage: views.stage ?? 'render', error: views.error ?? 'pilot render failed' }
    }
    const images: string[] = []
    for (const p of views.views ?? []) {
      const data = await readFile(p)
      const mime = p.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
      images.push(`data:${mime};base64,${data.toString('base64')}`)
    }
    const st = await this.state()
    const stParts: GlbPart[] = Array.isArray(st.parts) ? st.parts : []
    const stLights: GlbLight[] = Array.isArray(st.lights) ? st.lights : []
    // H6 fix (1): hand the VLM the real part names + sizes (capped) and the
    // lights manifest, so contextPart is picked from a known set instead of
    // guessed. partCount stays the FULL count for context.
    const partsManifest = stParts.slice(0, PILOT_PART_MANIFEST_CAP).map((p) => {
      const b = p.bboxMm
      const sizeMm: [number, number, number] | undefined =
        b && b.min && b.max
          ? [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]
          : undefined
      return { name: p.name, ...(sizeMm ? { sizeMm } : {}) }
    })
    const lightsManifest = stLights.slice(0, 32).map((l) => ({
      name: l.name,
      type: l.type ?? null,
      powerLm: l.powerLm ?? null,
    }))
    let result: { verdict: PilotVerdict; usage?: unknown }
    try {
      result = await requestPilotVerdict(
        {
          baseUrl: pilotCfg.baseUrl,
          ...(pilotCfg.model !== undefined ? { model: pilotCfg.model } : {}),
          ...(pilotCfg.apiKey !== undefined ? { apiKey: pilotCfg.apiKey } : {}),
          maxTokens: pilotCfg.maxTokens,
        },
        {
          images,
          rev: meta.rev,
          partCount: stParts.length,
          parts: partsManifest,
          lights: lightsManifest,
          ...(opts?.focus !== undefined ? { focus: opts.focus } : {}),
        },
        this.deps.fetchImpl,
      )
    } catch (err) {
      this.deps.observer?.record('sprue_pilot', err)
      return { ok: false, rev: meta.rev, stage: 'pilot', error: err instanceof Error ? err.message : String(err) }
    }
    this.pilotShots =
      this.pilotShots.rev === meta.rev
        ? { rev: meta.rev, count: this.pilotShots.count + 1 }
        : { rev: meta.rev, count: 1 }
    // H6 fix (2): validate a returned contextPart against the Naming-Law
    // resolver. A hallucinated name is flagged (contextPartValid: false) and
    // the caller gets the legal set (validParts) instead of a dead target.
    const extras: Record<string, unknown> = {}
    if (result.verdict.contextPart) {
      const program = await store.loadProgram()
      const resolves = program ? resolvePartContext(program.source, result.verdict.contextPart) !== null : false
      extras.contextPartValid = resolves
      if (!resolves) {
        extras.validParts = stParts.map((p) => p.name)
        extras.note = `contextPart "${result.verdict.contextPart}" does not resolve to any part — re-issue with a name from validParts, or null.`
      }
    }
    return {
      ok: true,
      rev: meta.rev,
      buildKind,
      shotsUsed: this.pilotShots.count,
      maxShots,
      advisoryOnly: true,
      operatorGateHint:
        'Advisory visual observation only — numeric bboxes & the human operator in the live viewport are the primary gate. Present the live stage to the operator instead of looping on VLM calls.',
      ...result.verdict,
      ...extras,
      usage: result.usage,
    }
  }

  // -------------------------------------------------------------- generate

  async generate(input: GenerateInput): Promise<BuildOutput> {
    return this.withWriteLock(() => this.generateLocked(input))
  }

  private async generateLocked(input: GenerateInput): Promise<BuildOutput> {
    if (!this.cfg.provider?.baseUrl) {
      return {
        ok: false,
        activeScene: this.modelId,
        stage: 'config',
        error:
          'draftProvider is disabled by default — author Sand3D directly with sprue_patch_part (omit part for a full program), or configure draftProvider.baseUrl / SPRUE_DRAFT_BASE_URL to opt in to an external draft model',
      }
    }
    const store = await this.ensure()
    let currentSource: string | null = null
    let contextDefName: string | null = null
    let draftText = input.prompt

    if (input.contextPart) {
      const current = await store.loadProgram()
      if (!current) {
        return {
          ok: false,
          stage: 'draft',
          error: 'contextPart requires an existing program — call sprue_generate without contextPart first',
        }
      }
      const ctx = resolvePartContext(current.source, input.contextPart)
      if (!ctx) {
        const defined = listParts(current.source)
        return {
          ok: false,
          stage: 'draft',
          error: `contextPart "${input.contextPart}" not found in current program; defined defs: ${defined.join(', ') || '(none)'}`,
        }
      }
      currentSource = current.source
      contextDefName = ctx.defName
      draftText = buildContextEditPrompt({
        prompt: input.prompt,
        editInstruction: input.editInstruction,
        context: ctx,
      })
    } else if (input.editInstruction && input.editInstruction.trim().length > 0) {
      draftText = draftText && draftText.trim().length > 0
        ? `${draftText.trim()}\nInstruction: ${input.editInstruction.trim()}`
        : input.editInstruction.trim()
    }

    const shots = Math.max(1, Math.min(4, Math.trunc(input.shots ?? this.cfg.draftShots ?? 1)))
    const note = input.contextPart
      ? `context:${input.contextPart}`.slice(0, 60)
      : input.prompt
        ? input.prompt.slice(0, 60)
        : undefined

    const headerOpts = {
      ...(input.largestDimension !== undefined ? { largestDimension: input.largestDimension } : {}),
      ...(input.bbox !== undefined ? { bbox: input.bbox } : {}),
    }
    try {
      buildDustHeader(headerOpts) // validate early (mutual exclusion, integer mm)
    } catch (err) {
      this.deps.observer?.record('generate.draft', err)
      return { ok: false, stage: 'draft', error: msg(err) }
    }

    const providerCfg: DraftProviderConfig = {
      baseUrl: this.cfg.provider.baseUrl,
      ...(this.cfg.provider.model !== undefined ? { model: this.cfg.provider.model } : {}),
      ...(this.cfg.provider.apiKey !== undefined ? { apiKey: this.cfg.provider.apiKey } : {}),
      ...(this.cfg.provider.systemMessage !== undefined ? { systemMessage: this.cfg.provider.systemMessage } : {}),
    }
    const maxTokens = input.maxTokens ?? this.cfg.maxTokens
    const spliceIfContext = (rawProgram: string): string =>
      currentSource !== null && contextDefName !== null
        ? spliceContextDraft(currentSource, contextDefName, rawProgram)
        : rawProgram

    // Single-slot path (default: keeps 1 slot for Dust): retry once on empty
    // completion with a bumped temperature so greedy EOS never dead-ends a turn.
    if (shots === 1) {
      let program: string
      try {
        let draft
        try {
          draft = await generateDraft(
            providerCfg,
            {
              header: headerOpts,
              text: draftText,
              images: input.images,
              maxTokens,
              temperature: this.cfg.temperature,
            },
            this.deps.fetchImpl,
          )
        } catch (firstErr) {
          const isEmpty = firstErr instanceof Error && firstErr.message.includes('empty completion')
          if (!isEmpty) throw firstErr
          const retryTemp = Math.min(2, Math.max(this.cfg.temperature + 0.15, 0.7))
          draft = await generateDraft(
            providerCfg,
            {
              header: headerOpts,
              text: draftText,
              images: input.images,
              maxTokens,
              temperature: retryTemp,
            },
            this.deps.fetchImpl,
          )
        }
        program = spliceIfContext(draft.program)
      } catch (err) {
        this.deps.observer?.record('generate.draft', err)
        return { ok: false, stage: 'draft', error: msg(err) }
      }
      // Compile BEFORE saving (matches shots > 1 path): invalid/unparseable
      // drafts must never clobber an existing program.py or burn a broken rev.
      const key = programKey(program)
      const cached = this.buildCache.get(key)
      let glb: Uint8Array
      let parts: GlbPart[]
      let totalBboxMm: Bbox | null
      let buildMs: number
      if (cached) {
        glb = cached.glb
        parts = cached.parts
        totalBboxMm = cached.totalBboxMm
        buildMs = 0
      } else {
        const t0 = Date.now()
        const result = await this.compiler.compile(program)
        if (!result.receipt.ok || !result.glb) {
          return {
            ok: false,
            stage: result.receipt.stage,
            error: result.receipt.error,
            ...(result.receipt.line !== undefined ? { line: result.receipt.line } : {}),
            ...(result.receipt.def !== undefined ? { def: result.receipt.def } : {}),
            buildMs: result.receipt.ms?.total ?? Date.now() - t0,
          }
        }
        glb = result.glb
        parts = result.parts
        totalBboxMm = result.totalBboxMm
        buildMs = result.receipt.ms?.total ?? Date.now() - t0
        this.buildCache.set(key, { glb, parts, totalBboxMm })
      }
      const rev = await store.saveProgram(program, note)
      await store.writeBuildFile('asset.glb', glb)
      await writeBuildOrigin(store, {
        origin: 'generated',
        programSha256: key,
        builtAt: new Date().toISOString(),
      })
      await store.removeBuildFile('asset.stl')
      await store.removeBuildFile('aliases.json')
      return { ok: true, rev, parts, totalBboxMm, buildMs }
    }

    // Parallel Best-of-N path (shots = 2..4): race N drafts with temperature
    // spread, compile all valid drafts in parallel, and keep the best build.
    const baseTemp = Math.max(this.cfg.temperature, 0.5)
    const draftResults = await Promise.allSettled(
      Array.from({ length: shots }, (_, idx) => {
        const temp = Math.min(2, +(baseTemp + idx * 0.15).toFixed(2))
        return generateDraft(
          providerCfg,
          {
            header: headerOpts,
            text: draftText,
            images: input.images,
            maxTokens,
            temperature: temp,
          },
          this.deps.fetchImpl,
        )
      }),
    )

    const programs: string[] = []
    let lastDraftErr: unknown = null
    for (const r of draftResults) {
      if (r.status === 'fulfilled') programs.push(spliceIfContext(r.value.program))
      else lastDraftErr = r.reason
    }
    if (programs.length === 0) {
      this.deps.observer?.record('generate.draft', lastDraftErr)
      return {
        ok: false,
        stage: 'draft',
        error: msg(lastDraftErr ?? 'all parallel draft shots failed'),
        shotsAttempted: shots,
        shotsSucceeded: 0,
      }
    }

    const compiled = await Promise.all(
      programs.map(async (program) => {
        const t0 = Date.now()
        const result = await this.compiler.compile(program)
        return { program, result, buildMs: result.receipt.ms?.total ?? Date.now() - t0 }
      }),
    )

    const winners = compiled
      .filter((c) => c.result.receipt.ok && c.result.glb)
      .sort((a, b) => b.result.parts.length - a.result.parts.length || a.buildMs - b.buildMs)

    if (winners.length === 0) {
      const first = compiled[0]!
      return {
        ok: false,
        stage: first.result.receipt.stage,
        error: first.result.receipt.error,
        buildMs: first.buildMs,
        shotsAttempted: shots,
        shotsSucceeded: 0,
      }
    }

    const best = winners[0]!
    const bestKey = programKey(best.program)
    const rev = await store.saveProgram(best.program, note)
    this.buildCache.set(bestKey, {
      glb: best.result.glb!,
      parts: best.result.parts,
      totalBboxMm: best.result.totalBboxMm,
    })
    await store.writeBuildFile('asset.glb', best.result.glb!)
    await writeBuildOrigin(store, {
      origin: 'generated',
      programSha256: bestKey,
      builtAt: new Date().toISOString(),
    })
    await store.removeBuildFile('asset.stl')
    await store.removeBuildFile('aliases.json')
    return {
      ok: true,
      rev,
      parts: best.result.parts,
      totalBboxMm: best.result.totalBboxMm,
      buildMs: best.buildMs,
      shotsAttempted: shots,
      shotsSucceeded: winners.length,
    }
  }

  // ----------------------------------------------------------------- build

  /**
   * Headless Sand3D compile check for `dsh-kitbox` (`kitbox_save(source=...)`).
   * Compiles in an isolated temp dir (or remote HTTP compiler) WITHOUT acquiring
   * the stage write lock or touching `program.py`, `rev`, or `asset.glb`, so
   * parallel subagents can self-verify Sand3D syntax + real `bboxMm` concurrently.
   */
  async compileCheck(source: string): Promise<{
    ok: boolean
    stage?: string
    error?: string
    line?: number
    def?: string
    partCount?: number
    totalBboxMm?: Bbox | null
    buildMs: number
    warnings?: string[]
  }> {
    const key = programKey(source)
    const cached = this.buildCache.get(key)
    let parts: GlbPart[]
    let totalBboxMm: Bbox | null
    let buildMs: number
    if (cached) {
      parts = cached.parts
      totalBboxMm = cached.totalBboxMm
      buildMs = 0
    } else {
      const t0 = Date.now()
      const result = await this.compiler.compile(source)
      if (!result.receipt.ok) {
        return {
          ok: false,
          stage: result.receipt.stage,
          error: result.receipt.error,
          ...(result.receipt.line !== undefined ? { line: result.receipt.line } : {}),
          ...(result.receipt.def !== undefined ? { def: result.receipt.def } : {}),
          buildMs: result.receipt.ms?.total ?? Date.now() - t0,
        }
      }
      parts = result.parts
      totalBboxMm = result.totalBboxMm
      buildMs = result.receipt.ms?.total ?? Date.now() - t0
      if (result.glb) {
        this.buildCache.set(key, { glb: result.glb, parts, totalBboxMm })
      }
    }
    const warnings = lintRussianDollStructure(source, parts)
    return {
      ok: true,
      partCount: parts.length,
      totalBboxMm,
      buildMs,
      ...(warnings.length > 0 ? { warnings } : {}),
    }
  }

  async build(): Promise<BuildOutput> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const current = await store.loadProgram()
      if (!current) {
        return { ok: false, stage: 'store', error: 'no program yet — call sprue_generate first' }
      }
      return this.runBuild(store, current.rev)
    })
  }

  private async runBuild(store: ProgramStore, rev: number): Promise<BuildOutput> {
    const current = await store.loadProgram()
    if (!current) return { ok: false, rev, stage: 'store', error: 'program missing from store — call sprue_generate first' }
    // Content-addressed cache: the sidecar is deterministic, so a source we have
    // already built needs no round-trip. Undo / no-change rebuilds land here.
    const key = programKey(current.source)
    const cached = this.buildCache.get(key)
    let glb: Uint8Array
    let parts: GlbPart[]
    let totalBboxMm: Bbox | null
    let buildMs: number
    if (cached) {
      glb = cached.glb
      parts = cached.parts
      totalBboxMm = cached.totalBboxMm
      buildMs = 0 // cache hit — no compilation happened
    } else {
      const t0 = Date.now()
      const result = await this.compiler.compile(current.source)
      if (!result.receipt.ok) {
        return {
          ok: false,
          rev,
          stage: result.receipt.stage,
          error: result.receipt.error,
          ...(result.receipt.line !== undefined ? { line: result.receipt.line } : {}),
          ...(result.receipt.def !== undefined ? { def: result.receipt.def } : {}),
          buildMs: result.receipt.ms?.total ?? Date.now() - t0,
        }
      }
      glb = result.glb!
      parts = result.parts
      totalBboxMm = result.totalBboxMm
      buildMs = result.receipt.ms?.total ?? Date.now() - t0
      this.buildCache.set(key, { glb, parts, totalBboxMm })
    }
    await store.writeBuildFile('asset.glb', glb)
    await writeBuildOrigin(store, {
      origin: 'generated',
      programSha256: key,
      builtAt: new Date().toISOString(),
    })
    await store.removeBuildFile('asset.stl') // a glb build supersedes an imported stl
    await store.removeBuildFile('aliases.json')
    const warnings = lintRussianDollStructure(current.source, parts)
    const updatedMeta = await store.updateCompressionMeta({
      incrementBuildCounter: true,
      lastCompression: null,
    })
    const compressionAdvisory = evaluateCompressionAdvisory(parts.length, {
      muted: updatedMeta.compressMuted,
      buildCounter: updatedMeta.compressBuildCounter,
    })
    return {
      ok: true,
      activeScene: this.modelId,
      rev,
      parts,
      totalBboxMm,
      buildMs,
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(compressionAdvisory.shouldRemind ? { compressionAdvisory } : {}),
    }
  }

  /** Scan all `reels/*.json` in a scene directory so deterministic compression NEVER merges reel-animated targets. */
  private async collectReelProtectedNames(sceneDir: string): Promise<Set<string>> {
    const names = new Set<string>()
    const reelsDir = join(sceneDir, 'reels')
    if (!existsSync(reelsDir)) return names
    try {
      const files = await readdir(reelsDir)
      for (const f of files) {
        if (!f.endsWith('.json') || f === 'active.json') continue
        try {
          const raw = JSON.parse(await readFile(join(reelsDir, f), 'utf8')) as any
          const add = (v: unknown) => {
            if (typeof v === 'string' && v.trim() && v !== '__scene__') names.add(v.trim())
          }
          if (Array.isArray(raw?.cues)) {
            for (const c of raw.cues) {
              const verb = typeof c?.verb === 'string' ? c.verb : ''
              // text_card has no 3D nodes; light_cue only drives KHR_lights_punctual (already protected by hasLight)
              if (verb === 'text_card' || verb === 'light_cue') continue
              // pose with explicit joint only rotates that s3d_joint (already protected by hasJoint), not the whole parent set
              if (verb === 'pose' && typeof c?.joint === 'string' && c.joint.trim()) {
                const t = typeof c?.target === 'string' ? c.target.trim() : ''
                add(t ? `${t}/${c.joint.trim()}` : c.joint.trim())
                continue
              }
              // pose_frame only translates the root when groundClamp/footContact is active; otherwise s3d_joint protection suffices
              if (verb === 'pose_frame') {
                if (c?.groundClamp || c?.footContact) {
                  add(c?.actor)
                  add(c?.target)
                }
                continue
              }
              add(c?.target)
              add(c?.actor)
              add(c?.from)
              if (typeof c?.to === 'string') add(c.to)
              add(c?.around)
              add(c?.aimAt)
              add(c?.parent)
              add(c?.partner)
              add(c?.handLink?.from)
              add(c?.handLink?.to)
              if (Array.isArray(c?.targets)) {
                for (const t of c.targets) add(t)
              }
              if (Array.isArray(c?.variants)) {
                for (const v of c.variants) add(v)
              }
            }
          }
          if (Array.isArray(raw?.shots)) {
            for (const s of raw.shots) {
              add(s?.subject)
              add(s?.endSubject)
            }
          }
        } catch {
          /* ignore unreadable reel json */
        }
      }
    } catch {
      /* ignore missing reels dir */
    }
    return names
  }

  /**
   * Deterministic static-mesh GLB compression (`sprue_compress`):
   * - `analyze`: dry-run mesh reduction estimate (zero writes)
   * - `apply`: merges static non-jointed, non-reel-animated leaf meshes per material (<50 ms)
   * - `mute` / `unmute`: toggle per-scene slow-viewport compression reminders so user can finish sculpting slowly
   */
  async compress(input: {
    action: 'analyze' | 'apply' | 'mute' | 'unmute'
    keepNames?: string[]
    expectedScene?: string
  }): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const mismatch = this.checkExpectedScene(input.expectedScene)
      if (mismatch) return mismatch as unknown as Record<string, unknown>

      if (input.action === 'mute' || input.action === 'unmute') {
        const muted = input.action === 'mute'
        await store.updateCompressionMeta({ compressMuted: muted })
        return {
          ok: true,
          action: input.action,
          activeScene: this.modelId,
          compressMuted: muted,
          note: muted
            ? `Compression advisories muted for "${this.modelId}" — you can work slowly while finishing this scene.`
            : `Compression advisories re-enabled for "${this.modelId}".`,
        }
      }

      const glb = await store.readBuild()
      if (!glb) {
        return { ok: false, activeScene: this.modelId, stage: 'store', error: 'no compiled asset.glb to compress yet' }
      }
      const protectedNames = await this.collectReelProtectedNames(store.dir)
      if (Array.isArray(input.keepNames)) {
        for (const n of input.keepNames) {
          if (typeof n === 'string' && n.trim()) protectedNames.add(n.trim())
        }
      }
      const meta = await store.meta()

      if (input.action === 'analyze') {
        const report = analyzeGlbCompression(glb, { protectedNames })
        const advisory = evaluateCompressionAdvisory(report.totalMeshNodes, {
          muted: meta.compressMuted,
          buildCounter: meta.compressBuildCounter ?? 1,
        })
        return {
          ok: true,
          action: 'analyze',
          activeScene: this.modelId,
          ...report,
          protectedReelNames: [...protectedNames].slice(0, 40),
          compressMuted: Boolean(meta.compressMuted),
          advisory,
        }
      }

      // Capture pre-compression def/@part alias map before static meshes merge into __static_merged_* buckets
      let preAliases: Record<string, { def?: string; lineStart?: number; lineEnd?: number; bboxMm?: Bbox }> | null = null
      try {
        const preSummary = (this.deps.parseGlbSummary ?? parseGlbSummary)(glb)
        const prog = await store.loadProgram()
        const preHints = prog
          ? buildPartLocationHints(
              prog.source,
              preSummary.parts.map((p) => p.name),
            )
          : {}
        const map: Record<string, { def?: string; lineStart?: number; lineEnd?: number; bboxMm?: Bbox }> = {}
        for (const p of preSummary.parts) {
          if (p.name.startsWith('__static_merged_')) continue
          const hint = preHints[p.name]
          map[p.name] = {
            ...(hint?.defName ? { def: hint.defName } : {}),
            ...(typeof hint?.lineStart === 'number' ? { lineStart: hint.lineStart } : {}),
            ...(typeof hint?.lineEnd === 'number' ? { lineEnd: hint.lineEnd } : {}),
            bboxMm: p.bboxMm,
          }
        }
        if (Object.keys(map).length > 0) preAliases = map
      } catch {
        preAliases = null
      }

      const res = compressGlbStaticMeshes(glb, { protectedNames })
      if (res.changed) {
        await store.writeBuildFile('asset.glb', res.glb)
        if (preAliases) {
          await writeFile(join(store.buildDir, 'aliases.json'), JSON.stringify(preAliases), 'utf8').catch(() => undefined)
        }
        this.glbSummaryCache = null
        await store.updateCompressionMeta({
          lastCompression: {
            at: new Date().toISOString(),
            fromMeshes: res.totalMeshNodes,
            toMeshes: res.estimatedMeshNodesAfter,
            mergedBuckets: res.mergedBuckets,
          },
        })
      }
      return {
        ok: true,
        action: 'apply',
        activeScene: this.modelId,
        changed: res.changed,
        elapsedMs: res.elapsedMs,
        fromMeshes: res.totalMeshNodes,
        toMeshes: res.estimatedMeshNodesAfter,
        protectedMeshNodes: res.protectedMeshNodes,
        mergedBuckets: res.mergedBuckets,
        meshReduction: res.meshReduction,
        reductionPct: res.reductionPct,
        programUntouched: true,
      }
    })
  }

  // ----------------------------------------------------------- read / patch

  async readPart(part?: string): Promise<Record<string, unknown>> {
    const store = await this.ensure()
    const current = await store.loadProgram()
    if (!current) return { ok: false, activeScene: this.modelId, error: 'no program yet — call sprue_patch_part (whole program) or sprue_generate first' }
    const defined = listParts(current.source)
    if (!part) {
      return {
        ok: true,
        activeScene: this.modelId,
        rev: current.rev,
        source: current.source,
        parts: defined,
        partHints: buildPartLocationHints(current.source),
      }
    }
    const ctx = resolvePartContext(current.source, part)
    if (ctx === null) {
      return {
        ok: false,
        activeScene: this.modelId,
        rev: current.rev,
        error: `part "${part}" not found; defined: ${defined.join(', ') || '(none)'}`,
      }
    }
    return {
      ok: true,
      activeScene: this.modelId,
      rev: current.rev,
      part: ctx.partName,
      resolvedName: ctx.resolvedName,
      defName: ctx.defName,
      matchedBy: ctx.matchedBy,
      ...(ctx.verb ? { verb: ctx.verb } : {}),
      source: ctx.defSource,
      snippet: ctx.snippet,
      lineStart: ctx.lineStart,
      lineEnd: ctx.lineEnd,
      defLineStart: ctx.defLineStart,
      defLineEnd: ctx.defLineEnd,
      parts: defined,
    }
  }

  private checkExpectedScene(expectedScene?: string): BuildOutput | null {
    const exp = expectedScene?.trim()
    if (exp && exp !== this.modelId) {
      return {
        ok: false,
        activeScene: this.modelId,
        stage: 'scene_mismatch',
        error: `active scene is "${this.modelId}" (expected "${exp}") — re-inspect or call sprue_scene(action="switch", scene="${exp}") before mutating`,
      }
    }
    return null
  }

  async patch(input: {
    part?: string
    source: string
    note?: string
    expectedScene?: string
    replaceWhole?: boolean
    fullParts?: boolean
  }): Promise<BuildOutput> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const mismatch = this.checkExpectedScene(input.expectedScene)
      if (mismatch) return mismatch
      const current = await store.loadProgram()
      if (!current && input.part) {
        return {
          ok: false,
          activeScene: this.modelId,
          stage: 'store',
          error: 'no program yet — call sprue_patch_part with part omitted (whole program) first',
        }
      }
      // Overwrite guard: prevent accidental probe scripts from wiping out a multi-def non-scratch scene
      if (!input.part && !input.replaceWhole && current) {
        const isScratch = /^(?:scratch|probe)(?:$|[_-])/i.test(this.modelId)
        if (!isScratch) {
          const oldDefs = listParts(current.source)
          const newDefs = listParts(input.source)
          if (current.rev >= 2 && oldDefs.length >= 4 && newDefs.length < Math.ceil(oldDefs.length * 0.4)) {
            return {
              ok: false,
              activeScene: this.modelId,
              rev: current.rev,
              stage: 'overwrite_guard',
              error: `Refused to overwrite multi-def scene "${this.modelId}" (${oldDefs.length} defs -> ${newDefs.length} defs). Use sprue_scene(action="scratch") for probes, pass part="..." for surgical edits, or pass replaceWhole=true to overwrite intentionally.`,
            }
          }
        }
      }
      let next: string
      try {
        next = input.part
          ? patchPartSource(current!.source, input.part, input.source, { create: true })
          : input.source
      } catch (err) {
        return { ok: false, activeScene: this.modelId, rev: current?.rev ?? 0, stage: 'patch', error: msg(err) }
      }
      // Pre-compile before saving so failed patches NEVER bump rev or pollute revs/!
      const key = programKey(next)
      if (!this.buildCache.get(key)) {
        const t0 = Date.now()
        const pre = await this.compiler.compile(next)
        if (!pre.receipt.ok || !pre.glb) {
          return {
            ok: false,
            activeScene: this.modelId,
            rev: current?.rev ?? 0,
            stage: pre.receipt.stage ?? 'build',
            error: pre.receipt.error ?? 'build failed (revision unchanged)',
            ...(pre.receipt.line !== undefined ? { line: pre.receipt.line } : {}),
            ...(pre.receipt.def !== undefined ? { def: pre.receipt.def } : {}),
            buildMs: pre.receipt.ms?.total ?? Date.now() - t0,
          }
        }
        this.buildCache.set(key, { glb: pre.glb, parts: pre.parts, totalBboxMm: pre.totalBboxMm })
      }
      const rev = await store.saveProgram(next, input.note ?? (input.part ? `patch:${input.part}` : 'patch:full'))
      const out = await this.runBuild(store, rev)
      // Context diet (Glimmer #1): for surgical single-part patches, return only changed def's matching parts + totals
      if (out.ok && input.part && !input.fullParts && Array.isArray(out.parts) && out.parts.length > 8) {
        const low = input.part.trim().toLowerCase()
        const hints = buildPartLocationHints(next, out.parts.map((p) => p.name)) as Record<string, { def?: string }>
        const ctxResolved = resolvePartContext(next, input.part)
        const targetDef = ctxResolved?.defName?.toLowerCase() ?? low
        const matched = out.parts.filter((p) => {
          const hDef = hints[p.name]?.def?.toLowerCase()
          return hDef === targetDef || p.name.toLowerCase() === low || p.name.toLowerCase().includes(low)
        })
        if (matched.length > 0 && matched.length < out.parts.length) {
          return {
            ...out,
            partCount: out.parts.length,
            compactMode: true,
            patchedPart: ctxResolved?.defName ?? input.part,
            parts: matched,
          } as BuildOutput
        }
      }
      return out
    })
  }

  // ------------------------------------------------------------- undo/save

  async undo(): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const restored = await store.undo()
      if (restored === null) return { ok: false, error: 'nothing to undo (at revision 1)' }
      const result = await this.runBuild(store, restored)
      return {
        ok: result.ok,
        activeScene: this.modelId,
        rev: restored,
        ...(result.ok ? {} : { stage: result.stage, error: result.error }),
        result,
      }
    })
  }

  async redo(): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const restored = await store.redo()
      if (restored === null) return { ok: false, error: 'nothing to redo' }
      const result = await this.runBuild(store, restored)
      return {
        ok: result.ok,
        activeScene: this.modelId,
        rev: restored,
        ...(result.ok ? {} : { stage: result.stage, error: result.error }),
        result,
      }
    })
  }

  /** List revision history with per-rev defined defs and added/removed def diffs (F8 / 5c). */
  async listRevs(): Promise<Record<string, unknown>> {
    const store = await this.ensure()
    const meta = await store.meta()
    const revs: Array<{
      rev: number
      at: string | null
      note?: string
      defs: string[]
      addedDefs: string[]
      removedDefs: string[]
    }> = []
    let prevDefs = new Set<string>()
    for (const h of meta.history) {
      const src = await store.readRev(h.rev)
      const defs = src ? listParts(src) : []
      const curSet = new Set(defs)
      const addedDefs = defs.filter((d) => !prevDefs.has(d))
      const removedDefs = [...prevDefs].filter((d) => !curSet.has(d))
      revs.push({
        rev: h.rev,
        at: h.at ?? null,
        ...(h.note ? { note: h.note } : {}),
        defs,
        addedDefs,
        removedDefs,
      })
      prevDefs = curSet
    }
    return {
      ok: true,
      activeScene: this.modelId,
      currentRev: meta.rev,
      count: revs.length,
      revs,
    }
  }

  /** Restore a specific revision as a new monotonic rev and rebuild it (5c stepper backend). */
  async restoreRev(targetRev: number): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const revNum = Math.trunc(targetRev)
      if (!Number.isFinite(revNum) || revNum < 1) {
        return { ok: false, activeScene: this.modelId, stage: 'store', error: `invalid rev "${targetRev}"` }
      }
      const existing = await store.readRev(revNum)
      if (existing === null) {
        return { ok: false, activeScene: this.modelId, stage: 'store', error: `revision ${revNum} not found` }
      }
      const nextRev = await store.restoreRev(revNum)
      const result = await this.runBuild(store, nextRev)
      return { ok: result.ok, activeScene: this.modelId, restoredFrom: revNum, rev: nextRev, result }
    })
  }

  async save(note?: string): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const current = await store.loadProgram()
      if (!current) return { ok: false, error: 'no program yet — call sprue_generate first' }
      const rev = await store.saveProgram(current.source, note ?? 'checkpoint')
      return { ok: true, rev }
    })
  }

  async load(): Promise<Record<string, unknown>> {
    const store = await this.ensure()
    const current = await store.loadProgram()
    if (!current) return { ok: false, error: 'no program yet — call sprue_generate first' }
    return { ok: true, source: current.source, rev: current.rev }
  }

  /**
   * Delete a stored model (program, revision history, build, stills) under
   * storeDir. Destructive and irreversible. Removing the ACTIVE model also
   * drops the in-memory build/summary caches, so a regenerated design never
   * serves stale bytes. Ids are validated by ProgramStore (no traversal).
   */
  async remove(modelId?: string): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const id = modelId ?? this.modelId
      let store: ProgramStore
      try {
        store = new ProgramStore(this.cfg.storeDir, id)
      } catch (err) {
        return { ok: false, stage: 'store', error: msg(err) }
      }
      let isDir = false
      try {
        isDir = (await stat(store.dir)).isDirectory()
      } catch {
        isDir = false
      }
      if (!isDir) {
        return { ok: false, stage: 'store', error: `no model "${id}" in ${this.cfg.storeDir}` }
      }
      let rev = 0
      try {
        rev = (await store.meta()).rev
      } catch {
        /* meta unreadable — still remove the dir */
      }
      await rm(store.dir, { recursive: true, force: true })
      if (id === this.modelId) {
        this.store = null
        this.glbSummaryCache = null
        this.partHintsCache = null
        this.buildCache.clear()
        this.pilotShots = { rev: -1, count: 0 }
      }
      return { ok: true, modelId: id, dir: store.dir, rev }
    })
  }

  // ------------------------------------------------------ scene lifecycle

  /** List all named scenes under storeDir + which one is active. */
  async listScenes(): Promise<Record<string, unknown>> {
    await this.ensure()
    const scenes: Array<{ id: string; rev: number; hasBuild: boolean; reelCount: number; updatedAt: string | null }> = []
    try {
      const entries = await readdir(this.cfg.storeDir, { withFileTypes: true })
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name === 'runtime') continue
        let s: ProgramStore
        try {
          s = new ProgramStore(this.cfg.storeDir, ent.name)
        } catch {
          continue
        }
        try {
          const meta = await s.meta()
          const hasBuild = (await s.hasBuildFile('asset.glb')) || (await s.hasBuildFile('asset.stl'))
          let reelCount = 0
          const reelsDir = join(s.dir, 'reels')
          if (existsSync(reelsDir)) {
            try {
              const rEntries = await readdir(reelsDir, { withFileTypes: true })
              reelCount = rEntries.filter((e) => e.isFile() && e.name.endsWith('.json') && e.name !== 'active.json').length
            } catch {
              /* ignore */
            }
          }
          scenes.push({ id: ent.name, rev: meta.rev, hasBuild, reelCount, updatedAt: meta.updatedAt ?? null })
        } catch {
          scenes.push({ id: ent.name, rev: 0, hasBuild: false, reelCount: 0, updatedAt: null })
        }
      }
    } catch {
      /* empty storeDir */
    }
    if (!scenes.some((s) => s.id === this.modelId)) {
      scenes.push({ id: this.modelId, rev: 0, hasBuild: false, reelCount: 0, updatedAt: null })
    }
    scenes.sort((a, b) => a.id.localeCompare(b.id))
    return { ok: true, activeScene: this.modelId, count: scenes.length, scenes }
  }

  /** Switch the active scene to an existing or named scene slot. */
  async switchScene(sceneId: string): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const id = sceneId.trim()
      let target: ProgramStore
      try {
        target = new ProgramStore(this.cfg.storeDir, id)
      } catch (err) {
        return { ok: false, stage: 'store', error: msg(err) }
      }
      await target.init()
      this.modelId = id
      this.activeLoadPromise = Promise.resolve()
      this.resetActiveCaches()
      this.store = target
      await this.persistActiveScene(id)
      const meta = await target.meta()
      const hasBuild = (await target.hasBuildFile('asset.glb')) || (await target.hasBuildFile('asset.stl'))
      return { ok: true, activeScene: id, rev: meta.rev, hasBuild }
    })
  }

  /** Open or reuse a scratch scene (`scratch` or `scratch_<slug>`) for safe axis/geometry probes without risking live scenes. */
  async scratchScene(slug?: string): Promise<Record<string, unknown>> {
    const raw = slug?.trim()
    const id = raw
      ? (/^(?:scratch|probe)(?:$|[_-])/i.test(raw) ? raw : `scratch_${raw}`)
      : 'scratch'
    return this.switchScene(id)
  }

  /** Create a fresh empty scene and make it active (fails if non-empty scene already exists). */
  async newScene(sceneId: string): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const id = sceneId.trim()
      let target: ProgramStore
      try {
        target = new ProgramStore(this.cfg.storeDir, id)
      } catch (err) {
        return { ok: false, stage: 'store', error: msg(err) }
      }
      const existingProg = await target.loadProgram()
      const existingBuild = (await target.hasBuildFile('asset.glb')) || (await target.hasBuildFile('asset.stl'))
      if (existingProg || existingBuild) {
        return {
          ok: false,
          stage: 'store',
          error: `scene "${id}" already exists — use switch to open it or choose a different name`,
        }
      }
      await target.init()
      this.modelId = id
      this.activeLoadPromise = Promise.resolve()
      this.resetActiveCaches()
      this.store = target
      await this.persistActiveScene(id)
      return { ok: true, activeScene: id, rev: 0, hasBuild: false }
    })
  }

  /**
   * Snapshot the current scene under a target scene name.
   * Rejects an existing destination scene by default unless `overwrite: true`.
   * Stages into a sibling temp dir and atomically renames into place.
   * Defaults to snapshot-and-stay (`switchTo: false`) so subsequent patches
   * never silently overwrite the snapshot.
   */
  async saveSceneAs(
    sceneId: string,
    note?: string,
    opts?: { switchTo?: boolean; expectedScene?: string; overwrite?: boolean },
  ): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const curStore = await this.ensure()
      const mismatch = this.checkExpectedScene(opts?.expectedScene)
      if (mismatch) return mismatch as unknown as Record<string, unknown>
      const fromScene = this.modelId
      const id = sceneId.trim()
      let target: ProgramStore
      try {
        target = new ProgramStore(this.cfg.storeDir, id)
      } catch (err) {
        return { ok: false, activeScene: this.modelId, stage: 'store', error: msg(err) }
      }
      if (id === fromScene) {
        return {
          ok: false,
          activeScene: this.modelId,
          stage: 'store',
          error: `cannot save_as onto the active scene "${id}" itself — choose a different target name`,
        }
      }
      const dstExists = existsSync(target.dir)
      if (dstExists && opts?.overwrite !== true) {
        return {
          ok: false,
          activeScene: this.modelId,
          stage: 'store',
          error: `destination scene "${id}" already exists — choose a different name or pass overwrite: true to replace it`,
        }
      }
      const current = await curStore.loadProgram()
      const srcHasGlb = await curStore.hasBuildFile('asset.glb')
      const srcHasStl = !srcHasGlb && (await curStore.hasBuildFile('asset.stl'))
      if (!current && !srcHasGlb && !srcHasStl) {
        return { ok: false, activeScene: this.modelId, stage: 'store', error: 'no active program to save — craft or load a scene first' }
      }

      const rand = Math.random().toString(36).slice(2, 10)
      const stageDir = join(this.cfg.storeDir, `.tmp-saveas-${id}-${Date.now()}-${rand}`)
      let hasGlb = false
      let hasStl = false
      let reelsCopied = 0
      let skydomesCopied = 0
      const rev = current ? 1 : 0

      try {
        await mkdir(join(stageDir, 'revs'), { recursive: true })
        await mkdir(join(stageDir, 'build'), { recursive: true })
        await mkdir(join(stageDir, 'stills'), { recursive: true })

        const now = new Date().toISOString()
        const srcMeta = await curStore.meta().catch(() => null)
        if (current) {
          await writeFile(join(stageDir, 'program.py'), current.source, 'utf8')
          await writeFile(join(stageDir, 'revs', 'rev-001.py'), current.source, 'utf8')
          const snapMeta = {
            id,
            createdAt: now,
            updatedAt: now,
            rev: 1,
            head: 1,
            undoStack: [],
            redoStack: [],
            history: [{ rev: 1, at: now, note: note ?? `saved from ${fromScene}` }],
            ...(srcMeta?.compressMuted !== undefined ? { compressMuted: srcMeta.compressMuted } : {}),
            ...(srcMeta?.lastCompression !== undefined ? { lastCompression: srcMeta.lastCompression } : {}),
          }
          await writeFile(join(stageDir, 'meta.json'), JSON.stringify(snapMeta, null, 2), 'utf8')
        } else {
          const snapMeta = {
            id,
            createdAt: now,
            updatedAt: now,
            rev: 0,
            history: [],
          }
          await writeFile(join(stageDir, 'meta.json'), JSON.stringify(snapMeta, null, 2), 'utf8')
        }

        const linkOrCopyBuild = async (name: string): Promise<boolean> => {
          const src = join(curStore.buildDir, name)
          if (!existsSync(src)) return false
          const dst = join(stageDir, 'build', name)
          try {
            await link(src, dst)
            return true
          } catch {
            await copyFile(src, dst)
            return true
          }
        }
        hasGlb = await linkOrCopyBuild('asset.glb')
        hasStl = !hasGlb ? await linkOrCopyBuild('asset.stl') : false
        for (const metaBuildFile of ['origin.json', 'aliases.json']) {
          const src = join(curStore.buildDir, metaBuildFile)
          if (existsSync(src)) {
            await copyFile(src, join(stageDir, 'build', metaBuildFile))
          }
        }

        // Copy reels/*.json (preserving active.json & background.json, rewriting
        // scene-local skydomes/ paths) + reels/skydomes/. Never copy reels/exports/.
        const srcReelsDir = join(curStore.dir, 'reels')
        if (existsSync(srcReelsDir)) {
          const dstReelsDir = join(stageDir, 'reels')
          await mkdir(dstReelsDir, { recursive: true })
          const srcSkyPrefix = join(curStore.dir, 'reels', 'skydomes')
          const dstSkyPrefix = join(target.dir, 'reels', 'skydomes')

          if (existsSync(srcSkyPrefix)) {
            const skyEntries = await readdir(srcSkyPrefix, { withFileTypes: true })
            const skyFiles = skyEntries.filter((e) => e.isFile())
            if (skyFiles.length > 0) {
              const stageSkyDir = join(dstReelsDir, 'skydomes')
              await mkdir(stageSkyDir, { recursive: true })
              for (const sf of skyFiles) {
                await copyFile(join(srcSkyPrefix, sf.name), join(stageSkyDir, sf.name))
                skydomesCopied++
              }
            }
          }

          const entries = await readdir(srcReelsDir, { withFileTypes: true })
          for (const f of entries) {
            if (!f.isFile() || !f.name.endsWith('.json')) continue
            const raw = await readFile(join(srcReelsDir, f.name), 'utf8')
            let outText = raw
            try {
              const parsed = JSON.parse(raw) as unknown
              const rewritten = rewriteSkydomePaths(parsed, srcSkyPrefix, dstSkyPrefix)
              outText = JSON.stringify(rewritten, null, 2)
            } catch {
              outText = raw.split(srcSkyPrefix).join(dstSkyPrefix)
            }
            await writeFile(join(dstReelsDir, f.name), outText, 'utf8')
            if (f.name !== 'active.json' && f.name !== 'background.json') reelsCopied++
          }
        }

        // Atomic publish into target.dir
        if (dstExists) {
          const oldBackup = join(this.cfg.storeDir, `.tmp-saveas-old-${id}-${Date.now()}-${rand}`)
          await rename(target.dir, oldBackup)
          try {
            await rename(stageDir, target.dir)
          } catch (err) {
            await rename(oldBackup, target.dir).catch(() => undefined)
            throw err
          }
          await rm(oldBackup, { recursive: true, force: true }).catch(() => undefined)
        } else {
          await rename(stageDir, target.dir)
        }
      } catch (err) {
        await rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
        return { ok: false, activeScene: this.modelId, stage: 'store', error: msg(err) }
      }

      const switched = opts?.switchTo === true
      if (switched) {
        this.modelId = id
        this.activeLoadPromise = Promise.resolve()
        this.resetActiveCaches()
        this.store = target
        await this.persistActiveScene(id)
      }
      return {
        ok: true,
        fromScene,
        savedScene: id,
        activeScene: this.modelId,
        switched,
        rev,
        hasBuild: Boolean(hasGlb || hasStl),
        reelsCopied,
        skydomesCopied,
      }
    })
  }

  /**
   * Storage telemetry for `<storeDir>`: reports scene count, total bytes,
   * regenerable cache bytes (GLB/STL builds + PNG stills), source bytes
   * (`program.py` + `revs/`), and the 5 largest scenes.
   */
  async storageStats(): Promise<{
    sceneCount: number
    totalBytes: number
    buildBytes: number
    stillsBytes: number
    sourceBytes: number
    topScenes: Array<{ id: string; totalBytes: number; buildBytes: number }>
  }> {
    let entries
    try {
      entries = await readdir(this.cfg.storeDir, { withFileTypes: true })
    } catch {
      return { sceneCount: 0, totalBytes: 0, buildBytes: 0, stillsBytes: 0, sourceBytes: 0, topScenes: [] }
    }
    let sceneCount = 0
    let totalBytes = 0
    let buildBytes = 0
    let stillsBytes = 0
    let sourceBytes = 0
    const perScene: Array<{ id: string; totalBytes: number; buildBytes: number }> = []
    const sumDir = async (dir: string): Promise<number> => {
      let acc = 0
      try {
        const items = await readdir(dir, { withFileTypes: true })
        for (const it of items) {
          if (!it.isFile()) continue
          try {
            acc += (await stat(join(dir, it.name))).size
          } catch {
            /* skip vanished */
          }
        }
      } catch {
        /* dir missing */
      }
      return acc
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      sceneCount++
      const dir = join(this.cfg.storeDir, ent.name)
      const b = await sumDir(join(dir, 'build'))
      const s = await sumDir(join(dir, 'stills'))
      const r = await sumDir(join(dir, 'revs'))
      let rootSz = 0
      for (const f of ['program.py', 'meta.json']) {
        try {
          rootSz += (await stat(join(dir, f))).size
        } catch {
          /* optional */
        }
      }
      const tot = b + s + r + rootSz
      buildBytes += b
      stillsBytes += s
      sourceBytes += r + rootSz
      totalBytes += tot
      perScene.push({ id: ent.name, totalBytes: tot, buildBytes: b })
    }
    perScene.sort((a, b) => b.totalBytes - a.totalBytes)
    return {
      sceneCount,
      totalBytes,
      buildBytes,
      stillsBytes,
      sourceBytes,
      topScenes: perScene.slice(0, 5),
    }
  }

  /**
   * Proven-generated `.dsh` leaf cache hygiene (S1): removes regenerable
   * `build/*` and `stills/*` ONLY from INACTIVE scenes older than
   * `olderThanDays` (default 3) where `build/origin.json` proves
   * `origin === 'generated'` AND `program.py` exists. Imported or unverified
   * builds are NEVER deleted and are counted in `skippedImported`.
   */
  async sweepBuildCache(opts?: {
    olderThanDays?: number
    dryRun?: boolean
  }): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      await this.ensure()
      const olderThanDays =
        typeof opts?.olderThanDays === 'number' && Number.isFinite(opts.olderThanDays) && opts.olderThanDays >= 0
          ? opts.olderThanDays
          : 3
      const dryRun = opts?.dryRun === true
      const cutoffMs = Date.now() - olderThanDays * 86_400_000
      let entries
      try {
        entries = await readdir(this.cfg.storeDir, { withFileTypes: true })
      } catch {
        return {
          ok: true,
          activeScene: this.modelId,
          sweptScenes: 0,
          skippedImported: 0,
          freedBytes: 0,
          dryRun,
        }
      }
      let sweptScenes = 0
      let skippedImported = 0
      let freedBytes = 0
      const sweptIds: string[] = []
      const skippedIds: string[] = []
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name === this.modelId) continue
        const dir = join(this.cfg.storeDir, ent.name)
        let updatedMs = 0
        try {
          const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as { updatedAt?: string }
          const parsed = Date.parse(meta.updatedAt ?? '')
          updatedMs = Number.isFinite(parsed) ? parsed : (await stat(dir)).mtimeMs
        } catch {
          try {
            updatedMs = (await stat(dir)).mtimeMs
          } catch {
            continue
          }
        }
        if (olderThanDays > 0 && updatedMs > cutoffMs) continue

        // S1 guard: require BOTH build/origin.json proving origin === 'generated' AND existing program.py
        let isProvenGenerated = false
        try {
          const progStat = await stat(join(dir, 'program.py'))
          if (progStat.isFile() && progStat.size > 0) {
            const originRaw = await readFile(join(dir, 'build', 'origin.json'), 'utf8')
            const originParsed = JSON.parse(originRaw) as { origin?: unknown }
            if (originParsed?.origin === 'generated') {
              isProvenGenerated = true
            }
          }
        } catch {
          isProvenGenerated = false
        }

        if (!isProvenGenerated) {
          let hasBuildFiles = false
          try {
            const bFiles = await readdir(join(dir, 'build'), { withFileTypes: true })
            hasBuildFiles = bFiles.some((f) => f.isFile())
          } catch {
            hasBuildFiles = false
          }
          if (hasBuildFiles) {
            skippedImported++
            skippedIds.push(ent.name)
          }
          continue
        }

        let sceneFreed = 0
        for (const sub of ['build', 'stills']) {
          const subDir = join(dir, sub)
          let files
          try {
            files = await readdir(subDir, { withFileTypes: true })
          } catch {
            continue
          }
          for (const f of files) {
            if (!f.isFile()) continue
            const p = join(subDir, f.name)
            try {
              const sz = (await stat(p)).size
              if (!dryRun) await rm(p, { force: true })
              sceneFreed += sz
            } catch {
              /* skip vanished */
            }
          }
        }
        if (sceneFreed > 0) {
          sweptScenes++
          freedBytes += sceneFreed
          sweptIds.push(ent.name)
        }
      }
      return {
        ok: true,
        activeScene: this.modelId,
        olderThanDays,
        dryRun,
        sweptScenes,
        skippedImported,
        freedBytes,
        freedMb: +(freedBytes / (1024 * 1024)).toFixed(2),
        sweptIds: sweptIds.slice(0, 20),
        skippedIds: skippedIds.slice(0, 20),
      }
    })
  }

  /**
   * Clear the active scene stage by moving the existing scene directory into
   * recoverable `<storeDir>/.trash/<scene>-<timestamp>` (S1) and creating a
   * fresh empty scene directory while keeping the scene active.
   */
  async clearScene(opts?: { expectedScene?: string }): Promise<Record<string, unknown>> {
    return this.withWriteLock(async () => {
      const store = await this.ensure()
      const mismatch = this.checkExpectedScene(opts?.expectedScene)
      if (mismatch) return mismatch as unknown as Record<string, unknown>
      let trashedTo: string | null = null
      if (existsSync(store.dir)) {
        const trashRoot = join(this.cfg.storeDir, '.trash')
        await mkdir(trashRoot, { recursive: true })
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        trashedTo = join(trashRoot, `${this.modelId}-${stamp}-${++serviceTmpSeq}`)
        await rename(store.dir, trashedTo)
      }
      this.resetActiveCaches()
      const fresh = new ProgramStore(this.cfg.storeDir, this.modelId)
      await fresh.init()
      this.store = fresh
      return {
        ok: true,
        activeScene: this.modelId,
        rev: 0,
        hasBuild: false,
        ...(trashedTo ? { trashedTo } : {}),
      }
    })
  }

  // ------------------------------------------------------ import / export

  async importMesh(input: { name: string; data: Uint8Array }): Promise<Record<string, unknown>> {
    return this.withWriteLock(() => this.importMeshLocked(input))
  }

  private async importMeshLocked(input: { name: string; data: Uint8Array }): Promise<Record<string, unknown>> {
    const store = await this.ensure()
    const ext = (input.name.match(/\.(glb|stl)$/i)?.[1] ?? '').toLowerCase()
    if (!ext) return { ok: false, stage: 'upload', error: 'unsupported format — upload .glb or .stl' }
    if (input.data.byteLength === 0) return { ok: false, stage: 'upload', error: 'empty upload' }
    if (input.data.byteLength > this.cfg.maxUploadBytes) {
      return { ok: false, stage: 'upload', error: `upload exceeds ${this.cfg.maxUploadBytes} bytes` }
    }
    if (ext === 'glb') {
      const view = new DataView(input.data.buffer, input.data.byteOffset, Math.min(4, input.data.byteLength))
      if (input.data.byteLength < 12 || view.getUint32(0, true) !== GLB_MAGIC) {
        return { ok: false, stage: 'upload', error: 'not a GLB (bad magic)' }
      }
    }
    await store.writeBuildFile(`asset.${ext}`, input.data)
    await writeBuildOrigin(store, {
      origin: 'imported',
      importedAt: new Date().toISOString(),
      filename: input.name,
    })
    await store.removeBuildFile(ext === 'glb' ? 'asset.stl' : 'asset.glb')

    // Render the four canonical Dust views as reference stills (best effort —
    // a render failure never fails the import).
    let stills: string[] = []
    let renderError: string | undefined
    try {
      const views = await this.compiler.renderViews(join(store.buildDir, `asset.${ext}`), store.stillsDir, {
        timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 180_000),
      })
      if (views.ok) stills = views.views ?? []
      else renderError = views.error ?? `render failed (${views.stage})`
    } catch (err) {
      this.deps.observer?.record('import.render', err)
      renderError = msg(err)
    }

    let parts: GlbPart[] = []
    if (ext === 'glb') {
      try {
        parts = parseGlbSummary(input.data).parts
      } catch {
        /* parts are advisory for imports */
      }
    }
    return {
      ok: true,
      kind: ext,
      bytes: input.data.byteLength,
      parts,
      stills,
      ...(renderError !== undefined ? { renderError } : {}),
    }
  }

  async exportMesh(format: string, name = 'model'): Promise<Record<string, unknown>> {
    const store = await this.ensure()
    const safe = name.replace(/[^A-Za-z0-9._-]/g, '_') || 'model'
    mkdirSync(this.cfg.exportDir, { recursive: true })

    if (format === 'urdf') {
      return { ok: false, error: 'URDF export is not available in v0.1 (Dust contract uses joints=false)' }
    }
    const hasGlb = await store.hasBuildFile('asset.glb')
    const hasStl = await store.hasBuildFile('asset.stl')
    if (!hasGlb && !hasStl) return { ok: false, error: 'no build yet — call sprue_generate first' }
    const inputName = hasGlb ? 'asset.glb' : 'asset.stl'
    const inputPath = join(store.buildDir, inputName)

    if (format === 'glb') {
      const data = await store.readBuildFile('asset.glb')
      if (!data) return { ok: false, error: 'no GLB build yet' }
      const out = join(this.cfg.exportDir, `${safe}.glb`)
      writeFileSync(out, data)
      return { ok: true, format, path: out, bytes: data.byteLength }
    }
    if (format === 'stl' || format === 'obj') {
      const out = join(this.cfg.exportDir, `${safe}.${format}`)
      const receipt = await this.compiler.exportMesh(inputPath, out, format)
      if (!receipt.ok) return { ok: false, stage: receipt.stage, error: receipt.error ?? 'export failed' }
      return { ok: true, format, path: out, bytes: receipt.bytes ?? null }
    }
    if (format === 'png') {
      const views = await this.compiler.renderViews(inputPath, this.cfg.exportDir, {
        timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 180_000),
      })
      if (!views.ok) return { ok: false, stage: views.stage, error: views.error ?? 'render failed' }
      return { ok: true, format, paths: views.views ?? [] }
    }
    return { ok: false, error: `unknown format "${format}" (glb | stl | obj | png)` }
  }

  /**
   * M3 clean HTTP export: compile/render into an ephemeral temp dir and return
   * raw bytes so browser `Export…` clicks never pollute `<cwd>/sprue-exports/`.
   */
  async exportMeshBytes(
    format: string,
    name = 'model',
  ): Promise<
    | { ok: true; format: string; filename: string; contentType: string; data: Uint8Array }
    | { ok: false; stage?: string; error: string }
  > {
    const store = await this.ensure()
    const safe = name.replace(/[^A-Za-z0-9._-]/g, '_') || 'model'
    if (format === 'urdf') {
      return { ok: false, error: 'URDF export is not available in v0.1 (Dust contract uses joints=false)' }
    }
    const hasGlb = await store.hasBuildFile('asset.glb')
    const hasStl = await store.hasBuildFile('asset.stl')
    if (!hasGlb && !hasStl) return { ok: false, stage: 'store', error: 'no build yet — build a model first' }

    if (format === 'glb') {
      const data = await store.readBuildFile('asset.glb')
      if (!data) return { ok: false, stage: 'store', error: 'no GLB build yet' }
      return { ok: true, format, filename: `${safe}.glb`, contentType: 'model/gltf-binary', data }
    }

    const inputName = hasGlb ? 'asset.glb' : 'asset.stl'
    const inputPath = join(store.buildDir, inputName)
    const tmpDir = await mkdtemp(join(tmpdir(), 'sprue-http-export-'))
    try {
      if (format === 'stl' || format === 'obj') {
        const out = join(tmpDir, `${safe}.${format}`)
        const receipt = await this.compiler.exportMesh(inputPath, out, format)
        if (!receipt.ok) return { ok: false, stage: receipt.stage, error: receipt.error ?? 'export failed' }
        const data = new Uint8Array(await readFile(out))
        return {
          ok: true,
          format,
          filename: `${safe}.${format}`,
          contentType: format === 'stl' ? 'model/stl' : 'text/plain; charset=utf-8',
          data,
        }
      }
      if (format === 'png') {
        const views = await this.compiler.renderViews(inputPath, tmpDir, {
          timeoutMs: Math.max(this.cfg.sidecarTimeoutMs, 180_000),
        })
        if (!views.ok || !views.views?.[0]) {
          return { ok: false, stage: views.stage ?? 'render', error: views.error ?? 'render failed' }
        }
        const data = new Uint8Array(await readFile(views.views[0]))
        return { ok: true, format, filename: `${safe}-view-A.png`, contentType: 'image/png', data }
      }
      return { ok: false, error: `unknown format "${format}" (glb | stl | obj | png)` }
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** GLB bytes of the current build (client viewer); null when no glb build. */
  async glbBytes(): Promise<Uint8Array | null> {
    const store = await this.ensure()
    return store.readBuildFile('asset.glb')
  }

  /** Active build asset bytes (glb or stl) for /api/sprue/asset (M1: STL survives refresh). */
  async assetBytes(): Promise<{ kind: 'glb' | 'stl'; data: Uint8Array } | null> {
    const store = await this.ensure()
    const glb = await store.readBuildFile('asset.glb')
    if (glb) return { kind: 'glb', data: glb }
    const stl = await store.readBuildFile('asset.stl')
    if (stl) return { kind: 'stl', data: stl }
    return null
  }
}

export function createSprueService(cfg: SprueConfig, deps: SprueServiceDeps = {}): SprueService {
  return new SprueService(cfg, deps)
}