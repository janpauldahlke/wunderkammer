/**
 * dsh-reel host service — bridges dsh-sprue's immutable asset.glb store with
 * per-scene named reels (`reels/<name>.json`), Cast Sheet caching, 10 ms FK
 * linting, reel cloning, and headless Blender contact-sheet + VLM preview.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildCastSheet,
  buildReelRenderPlan,
  getReelApiRef,
  lintReel,
  parseGlbHierarchy,
  ReelStore,
  requestReelPilotVerdict,
  type CameraPatchInput,
  type CastSheet,
  type CloneReelInput,
  type DirectPatchInput,
  type ParsedGlbHierarchy,
  type PreviewCameraOption,
  type ReelActivityStamp,
  type ReelApiRef,
  type ReelCheckReport,
  type ReelPilotProviderConfig,
  type ReelPreviewReport,
  type ReelRenderPlan,
  type ReelSpec,
  type ReelStatePayload,
  type ReelSummary,
} from '../core/index.ts'

export interface SpruePeerLike {
  modelId?: string
  cfg?: {
    storeDir?: string
    pythonBin?: string
    sidecarTimeoutMs?: number
    pilot?: {
      baseUrl: string
      model?: string
      apiKey?: string
      maxTokens?: number
    } | null
  }
  state?: () => Promise<Record<string, unknown>>
}

export interface ReelRenderReceipt {
  ok: boolean
  frames?: string[]
  contactSheet?: string | null
  error?: string
  stage?: string
}

export type ReelRenderFn = (args: {
  glbPath: string
  plan: ReelRenderPlan
  outDir: string
  pythonBin: string
  scriptPath: string
  timeoutMs: number
}) => Promise<ReelRenderReceipt>

export interface ReelServiceConfig {
  storeDir: string
  pythonBin?: string
  pilot?: ReelPilotProviderConfig | null
  renderScriptPath?: string
  renderFramesFn?: ReelRenderFn
  fetchImpl?: typeof fetch
}

export interface PreviewInput {
  scene?: string
  reel?: string
  times?: number[]
  camera?: PreviewCameraOption
  size?: number
  pilot?: boolean
  focus?: string
  /** 'auto' (live browser WebGL canvas if open, else headless Blender) | 'browser' | 'blender'. */
  source?: 'auto' | 'browser' | 'blender'
  /** Bypass the 1-shot advisory budget on an unchanged reel (use sparingly). */
  force?: boolean
}

export interface PendingBrowserSnapshot {
  id: string
  scene: string
  reel: string
  plan: ReelRenderPlan
  createdAt: number
}

const SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function defaultRenderScriptPath(): string {
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  return join(pkgRoot, 'sidecar', 'render-reel.py')
}

async function runBlenderRenderScript(args: {
  glbPath: string
  plan: ReelRenderPlan
  outDir: string
  pythonBin: string
  scriptPath: string
  timeoutMs: number
}): Promise<ReelRenderReceipt> {
  if (!existsSync(args.pythonBin)) {
    return {
      ok: false,
      stage: 'config',
      error: `Blender sidecar python not found at "${args.pythonBin}" — configure dsh-sprue pythonBin or SPRUE_SIDECAR_PYTHON`,
    }
  }
  if (!existsSync(args.scriptPath)) {
    return {
      ok: false,
      stage: 'config',
      error: `render-reel.py script missing at "${args.scriptPath}"`,
    }
  }

  await mkdir(args.outDir, { recursive: true })
  const planPath = join(args.outDir, 'plan.json')
  await writeFile(planPath, JSON.stringify(args.plan), 'utf8')

  return new Promise<ReelRenderReceipt>((resolveReceipt) => {
    const child = nodeSpawn(
      args.pythonBin,
      [args.scriptPath, args.glbPath, '--plan', planPath, '--out-dir', args.outDir],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (rec: ReelRenderReceipt) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveReceipt(rec)
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
      finish({ ok: false, stage: 'timeout', error: `reel preview render exceeded ${args.timeoutMs} ms` })
    }, args.timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > 65536) stdout = stdout.slice(-65536)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 8192) stderr = stderr.slice(-8192)
    })
    child.on('error', (err) => {
      finish({ ok: false, stage: 'spawn', error: err.message })
    })
    child.on('exit', (code) => {
      const lines = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('{') && l.endsWith('}'))
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]!) as ReelRenderReceipt
          if (typeof parsed.ok === 'boolean') {
            finish(parsed)
            return
          }
        } catch {
          /* keep scanning */
        }
      }
      const tail = stderr.trim().slice(-240)
      finish({
        ok: false,
        stage: 'render',
        error: `render-reel.py exited ${code} without JSON receipt${tail ? `: ${tail}` : ''}`,
      })
    })
  })
}

export class ReelService {
  readonly storeDir: string
  readonly reels = new ReelStore()
  private readonly cfg: ReelServiceConfig
  private spruePeer: SpruePeerLike | null = null
  private hierarchyCache: { key: string; hierarchy: ParsedGlbHierarchy } | null = null
  /** Last live agent/UI mutation stamp for the Follow-Agent monitor. */
  private lastActivity: ReelActivityStamp | null = null
  /** Advisory 1-shot VLM budget: tracks last previewed signature ("scene:reel:updatedAt") to prevent blind loops. */
  private lastPreviewedKey: string | null = null
  /** Live browser WebGL snapshot relay (zero disk growth, <400ms, 1:1 viewport parity). */
  private browserHeartbeatAt = 0
  private browserHeartbeatScene: string | null = null
  private snapshotSeq = 0
  private pendingSnapshot: {
    req: PendingBrowserSnapshot
    resolve: (images: string[] | null) => void
    timer: ReturnType<typeof setTimeout>
  } | null = null

  constructor(cfg: ReelServiceConfig) {
    this.cfg = cfg
    this.storeDir = resolve(cfg.storeDir)
  }

  private recordActivity(kind: ReelActivityStamp['kind'], scene: string, reel: string, summary: string): void {
    this.lastActivity = { at: Date.now(), kind, scene, reel, summary }
  }

  /** Called by browser UI pollers (/api/reel/state, /api/reel/snapshot/pending) to advertise a live WebGL canvas. */
  markBrowserHeartbeat(scene?: string | null): void {
    this.browserHeartbeatAt = Date.now()
    if (scene && scene.trim()) this.browserHeartbeatScene = scene.trim()
  }

  getPendingSnapshot(): PendingBrowserSnapshot | null {
    this.markBrowserHeartbeat()
    return this.pendingSnapshot?.req ?? null
  }

  submitBrowserSnapshot(id: string, images: string[]): boolean {
    if (!this.pendingSnapshot || this.pendingSnapshot.req.id !== id) return false
    const valid = Array.isArray(images)
      ? images.filter((u): u is string => typeof u === 'string' && u.startsWith('data:image/'))
      : []
    const pending = this.pendingSnapshot
    this.pendingSnapshot = null
    clearTimeout(pending.timer)
    pending.resolve(valid.length > 0 ? valid : null)
    return true
  }

  private requestBrowserSnapshot(plan: ReelRenderPlan, timeoutMs = 4_500): Promise<string[] | null> {
    if (this.pendingSnapshot) {
      clearTimeout(this.pendingSnapshot.timer)
      this.pendingSnapshot.resolve(null)
      this.pendingSnapshot = null
    }
    const id = `snap-${++this.snapshotSeq}-${Date.now()}`
    const req: PendingBrowserSnapshot = {
      id,
      scene: plan.scene,
      reel: plan.reel,
      plan,
      createdAt: Date.now(),
    }
    return new Promise<string[] | null>((resolveSnap) => {
      const timer = setTimeout(() => {
        if (this.pendingSnapshot?.req.id === id) {
          this.pendingSnapshot = null
          resolveSnap(null)
        }
      }, timeoutMs)
      this.pendingSnapshot = { req, resolve: resolveSnap, timer }
    })
  }

  attachSpruePeer(peer: SpruePeerLike | null): void {
    this.spruePeer = peer
  }

  private effectiveStoreDir(): string {
    const peerDir = this.spruePeer?.cfg?.storeDir
    return typeof peerDir === 'string' && peerDir.trim() ? resolve(peerDir) : this.storeDir
  }

  private effectivePythonBin(): string {
    return (
      this.cfg.pythonBin ||
      this.spruePeer?.cfg?.pythonBin ||
      process.env.SPRUE_SIDECAR_PYTHON?.trim() ||
      ''
    )
  }

  private effectivePilotConfig(): ReelPilotProviderConfig | null {
    if (this.cfg.pilot?.baseUrl) return this.cfg.pilot
    const peerPilot = this.spruePeer?.cfg?.pilot
    if (peerPilot?.baseUrl) {
      return {
        baseUrl: peerPilot.baseUrl,
        ...(peerPilot.model ? { model: peerPilot.model } : {}),
        ...(peerPilot.apiKey ? { apiKey: peerPilot.apiKey } : {}),
        maxTokens: peerPilot.maxTokens ?? 1_536,
      }
    }
    const envBase = process.env.SPRUE_PILOT_BASE_URL?.trim()
    if (envBase) {
      return {
        baseUrl: envBase,
        ...(process.env.SPRUE_PILOT_MODEL?.trim() ? { model: process.env.SPRUE_PILOT_MODEL.trim() } : {}),
        ...(process.env.SPRUE_PILOT_API_KEY?.trim() ? { apiKey: process.env.SPRUE_PILOT_API_KEY.trim() } : {}),
        maxTokens: Number(process.env.SPRUE_PILOT_MAX_TOKENS) || 4_096,
      }
    }
    return null
  }

  api(topic?: string): ReelApiRef {
    return getReelApiRef(topic)
  }

  async resolveSceneName(explicit?: string): Promise<string> {
    if (explicit && SCENE_ID_RE.test(explicit.trim())) {
      return explicit.trim()
    }
    if (typeof this.spruePeer?.modelId === 'string' && SCENE_ID_RE.test(this.spruePeer.modelId)) {
      return this.spruePeer.modelId
    }
    try {
      const raw = await readFile(join(this.effectiveStoreDir(), 'active-scene.json'), 'utf8')
      const parsed = JSON.parse(raw) as { active?: string; activeScene?: string }
      const candidate = parsed.activeScene ?? parsed.active
      if (typeof candidate === 'string' && SCENE_ID_RE.test(candidate)) {
        return candidate
      }
    } catch {
      /* fallback */
    }
    return 'current'
  }

  sceneDir(scene: string): string {
    if (!SCENE_ID_RE.test(scene)) {
      throw new Error(`dsh-reel: invalid scene name ${JSON.stringify(scene)}`)
    }
    return join(this.effectiveStoreDir(), scene)
  }

  glbPath(scene: string): string {
    return join(this.sceneDir(scene), 'build', 'asset.glb')
  }

  async readGlb(explicitScene?: string): Promise<{ scene: string; bytes: Uint8Array; stamp: string } | null> {
    const scene = await this.resolveSceneName(explicitScene)
    const p = this.glbPath(scene)
    try {
      const st = await stat(p)
      const bytes = await readFile(p)
      return { scene, bytes, stamp: `${st.mtimeMs}:${st.size}` }
    } catch {
      return null
    }
  }

  async loadHierarchy(explicitScene?: string): Promise<{
    scene: string
    hierarchy: ParsedGlbHierarchy
    stamp: string
  } | null> {
    const scene = await this.resolveSceneName(explicitScene)
    const p = this.glbPath(scene)
    let st
    try {
      st = await stat(p)
    } catch {
      return null
    }
    const stamp = `${st.mtimeMs}:${st.size}`
    const cacheKey = `${scene}:${stamp}`
    if (this.hierarchyCache && this.hierarchyCache.key === cacheKey) {
      return { scene, hierarchy: this.hierarchyCache.hierarchy, stamp }
    }
    const bytes = await readFile(p)
    const hierarchy = parseGlbHierarchy(bytes)
    this.hierarchyCache = { key: cacheKey, hierarchy }
    return { scene, hierarchy, stamp }
  }

  async cast(explicitScene?: string, expand?: string, explicitReel?: string, includeCues = true): Promise<CastSheet> {
    const loaded = await this.loadHierarchy(explicitScene)
    const scene = loaded?.scene ?? (await this.resolveSceneName(explicitScene))
    const sheet: CastSheet = loaded
      ? buildCastSheet(loaded.scene, loaded.hierarchy, expand)
      : {
          scene,
          totalBboxMm: null,
          totalMeshCount: 0,
          actors: [],
          lights: [],
          joints: [],
        }
    if (includeCues) {
      try {
        const spec = await this.reels.load(this.sceneDir(scene), explicitReel)
        sheet.activeReel = spec.name
        sheet.cues = spec.cues.map((c) => {
          const parts: string[] = [c.verb]
          if (c.target) parts.push(`target=${c.target}`)
          if (c.joint && c.joint !== c.target) parts.push(`joint=${c.joint}`)
          if (c.axis !== undefined) parts.push(`axis=${Array.isArray(c.axis) ? `[${c.axis.join(',')}]` : c.axis}`)
          if (Array.isArray(c.keys)) parts.push(`keys=${c.keys.length}`)
          if (typeof c.rpm === 'number') parts.push(`rpm=${c.rpm}`)
          if (typeof c.deg === 'number') parts.push(`deg=${c.deg}`)
          if (c.wave) parts.push(`wave=${c.wave}`)
          if (c.muted) parts.push('muted')
          return {
            id: c.id,
            verb: c.verb,
            ...(c.target ? { target: c.target } : {}),
            ...(c.joint ? { joint: c.joint } : {}),
            ...(c.t !== undefined ? { t: c.t } : {}),
            summary: parts.join(' '),
          }
        })
      } catch {
        /* non-fatal if reel store is uninitialized */
      }
    }
    return sheet
  }

  async direct(input: DirectPatchInput & { scene?: string }): Promise<{
    ok: true
    scene: string
    reel: string
    durationS: number
    loop: boolean
    cueCount: number
    shotCount: number
    spec: ReelSpec
  }> {
    const scene = await this.resolveSceneName(input.scene)
    const spec = await this.reels.patchDirect(this.sceneDir(scene), input)
    this.recordActivity('direct', scene, spec.name, `${spec.cues.length} cues · ${spec.durationS}s`)
    return {
      ok: true,
      scene,
      reel: spec.name,
      durationS: spec.durationS,
      loop: spec.loop,
      cueCount: spec.cues.length,
      shotCount: spec.shots.length,
      spec,
    }
  }

  async clone(input: CloneReelInput & { scene?: string }): Promise<{
    ok: true
    scene: string
    from: string
    reel: string
    durationS: number
    loop: boolean
    cueCount: number
    shotCount: number
  }> {
    const scene = await this.resolveSceneName(input.scene)
    const spec = await this.reels.clone(this.sceneDir(scene), input)
    this.recordActivity('clone', scene, spec.name, `cloned from ${input.from} (${spec.cues.length} cues)`)
    return {
      ok: true,
      scene,
      from: input.from,
      reel: spec.name,
      durationS: spec.durationS,
      loop: spec.loop,
      cueCount: spec.cues.length,
      shotCount: spec.shots.length,
    }
  }

  async camera(input: CameraPatchInput & { scene?: string }): Promise<{
    ok: true
    scene: string
    reel: string
    durationS: number
    cueCount: number
    shotCount: number
    spec: ReelSpec
  }> {
    const scene = await this.resolveSceneName(input.scene)
    const spec = await this.reels.patchCamera(this.sceneDir(scene), input)
    this.recordActivity('camera', scene, spec.name, `${spec.shots.length} shots · ${spec.durationS}s`)
    return {
      ok: true,
      scene,
      reel: spec.name,
      durationS: spec.durationS,
      cueCount: spec.cues.length,
      shotCount: spec.shots.length,
      spec,
    }
  }

  async check(explicitScene?: string, explicitReel?: string, sampleHz = 10): Promise<ReelCheckReport> {
    const loaded = await this.loadHierarchy(explicitScene)
    const scene = loaded?.scene ?? (await this.resolveSceneName(explicitScene))
    const spec = await this.reels.load(this.sceneDir(scene), explicitReel)
    if (!loaded) {
      return {
        ok: false,
        scene,
        reel: spec.name,
        durationS: spec.durationS,
        sampleHz,
        samples: 0,
        elapsedMs: 0,
        errorCount: 1,
        warnCount: 0,
        findings: [
          {
            severity: 'error',
            kind: 'missing_target',
            id: scene,
            tS: 0,
            message: `scene "${scene}" has no compiled asset.glb yet`,
            fix: 'build a scene with sprue_patch_part or plinth_compose first',
          },
        ],
      }
    }
    return lintReel(scene, spec, loaded.hierarchy, sampleHz)
  }

  async preview(input: PreviewInput = {}): Promise<ReelPreviewReport> {
    const loaded = await this.loadHierarchy(input.scene)
    const scene = loaded?.scene ?? (await this.resolveSceneName(input.scene))
    const dir = this.sceneDir(scene)
    const spec = await this.reels.load(dir, input.reel)

    if (!loaded) {
      return {
        ok: false,
        scene,
        reel: spec.name,
        times: [],
        stage: 'store',
        error: `scene "${scene}" has no compiled asset.glb yet`,
      }
    }

    const plan = buildReelRenderPlan(scene, spec, loaded.hierarchy, {
      times: input.times,
      camera: input.camera,
      size: input.size,
    })
    const times = plan.frames.map((f) => f.tS)
    const previewKey = `${scene}:${spec.name}:${spec.updatedAt ?? ''}:${loaded.stamp}:${times.join(',')}`
    const operatorGateHint =
      'reel_check (10 ms) is the deterministic gate; this 2x2 contact sheet gives 1-shot visual confirmation per reel mutation.'

    // Mechanical 1-shot-per-reel-state cap (prevents duplicate image loops without prompt nudging)
    if (!input.force && this.lastPreviewedKey === previewKey) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        skipped: true,
        visualAttached: false,
        advisoryOnly: true,
        diskBytesAdded: 0,
        pilot: null,
        operatorGateHint:
          'Already visually previewed this unchanged reel — mutate cues/camera or present the live stage to the operator (pass force: true only if explicitly asked).',
      }
    }

    // Fast path: Live Browser WebGL 2x2 contact-sheet relay (<300ms, 1:1 visual parity, ZERO bytes written to disk!)
    const sourcePref = input.source ?? 'auto'
    const browserLive = Date.now() - this.browserHeartbeatAt < 6_000
    const canTryBrowser =
      !this.cfg.renderFramesFn &&
      sourcePref !== 'blender' &&
      (browserLive || sourcePref === 'browser')

    let images: string[] = []
    let frames: string[] = []
    let contactSheet: string | null = null
    let sourceUsed: 'browser_webgl' | 'blender' = 'blender'
    let diskBytesAdded = 0

    if (canTryBrowser) {
      const snapped = await this.requestBrowserSnapshot(plan, 4_500)
      if (snapped && snapped.length > 0) {
        images = snapped
        sourceUsed = 'browser_webgl'
        diskBytesAdded = 0
      } else if (sourcePref === 'browser') {
        return {
          ok: false,
          scene,
          reel: spec.name,
          times,
          stage: 'browser_snapshot',
          error: 'no open browser ReelStage responded within 4.5s — open The Reel pane or /api/reel/player, or omit source to allow Blender fallback',
        }
      }
    }

    if (images.length === 0) {
      const outDir = join(dir, 'reels', 'stills', spec.name)
      const renderFn = this.cfg.renderFramesFn ?? runBlenderRenderScript
      const timeoutMs = Math.max(this.spruePeer?.cfg?.sidecarTimeoutMs ?? 30_000, 180_000)

      const renderRes = await renderFn({
        glbPath: this.glbPath(scene),
        plan,
        outDir,
        pythonBin: this.effectivePythonBin(),
        scriptPath: this.cfg.renderScriptPath ?? defaultRenderScriptPath(),
        timeoutMs,
      })

      if (!renderRes.ok) {
        return {
          ok: false,
          scene,
          reel: spec.name,
          times,
          stage: renderRes.stage ?? 'render',
          error: renderRes.error ?? 'reel preview render failed',
        }
      }

      frames = renderRes.frames ?? []
      contactSheet = renderRes.contactSheet ?? null
      sourceUsed = 'blender'
      // Prefer the stitched 2x2 contact sheet as the single image for native vision,
      // then sweep temporary Blender stills immediately so previews never accumulate on disk.
      const primaryPaths = contactSheet ? [contactSheet] : frames
      for (const fp of primaryPaths) {
        const data = await readFile(fp)
        const mime = fp.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
        images.push(`data:${mime};base64,${data.toString('base64')}`)
      }
      if (!this.cfg.renderFramesFn) {
        const toClean = new Set<string>([...frames, ...(contactSheet ? [contactSheet] : [])])
        for (const fp of toClean) {
          await rm(fp, { force: true }).catch(() => {})
        }
        frames = []
        contactSheet = null
      }
      diskBytesAdded = 0
    }

    const imageDataUrl = images[0] ?? null
    this.lastPreviewedKey = previewKey

    // Legacy VLM pilot only runs when pilotProvider is explicitly configured (and pilot !== false).
    // On native-vision deployments (no pilotProvider configured), zero external VLM calls occur!
    const pilotCfg = input.pilot === false ? null : this.effectivePilotConfig()
    const wantPilot = input.pilot === true || Boolean(pilotCfg)
    if (!wantPilot || !pilotCfg) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        source: sourceUsed,
        advisoryOnly: true,
        diskBytesAdded,
        operatorGateHint,
        frames,
        contactSheet,
        imageDataUrl,
        pilot: null,
        ...(wantPilot && !pilotCfg
          ? {
              pilotError:
                'pilotProvider not configured — native vision returns the contact sheet directly without an external VLM',
            }
          : {}),
      }
    }

    try {
      const verdictRes = await requestReelPilotVerdict(
        pilotCfg,
        {
          images,
          scene,
          reel: spec.name,
          times,
          actorNames: loaded.hierarchy.topActors.map((a) => a.path),
          focus: input.focus,
        },
        this.cfg.fetchImpl,
      )
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        source: sourceUsed,
        advisoryOnly: true,
        diskBytesAdded,
        operatorGateHint,
        frames,
        contactSheet,
        imageDataUrl,
        pilot: verdictRes.verdict,
        usage: verdictRes.usage,
      }
    } catch (err) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        source: sourceUsed,
        advisoryOnly: true,
        diskBytesAdded,
        operatorGateHint,
        frames,
        contactSheet,
        imageDataUrl,
        pilot: null,
        pilotError: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async listReels(explicitScene?: string): Promise<{ scene: string; activeReel: string; reels: ReelSummary[] }> {
    const scene = await this.resolveSceneName(explicitScene)
    const dir = this.sceneDir(scene)
    const [activeReel, reels] = await Promise.all([this.reels.getActive(dir), this.reels.list(dir)])
    return { scene, activeReel, reels }
  }

  async setActiveReel(reel: string, explicitScene?: string): Promise<{ scene: string; activeReel: string }> {
    const scene = await this.resolveSceneName(explicitScene)
    const activeReel = await this.reels.setActive(this.sceneDir(scene), reel)
    return { scene, activeReel }
  }

  async saveReel(spec: ReelSpec, explicitScene?: string): Promise<{ scene: string; spec: ReelSpec }> {
    const scene = await this.resolveSceneName(explicitScene)
    const dir = this.sceneDir(scene)
    const saved = await this.reels.save(dir, spec)
    await this.reels.setActive(dir, saved.name)
    return { scene, spec: saved }
  }

  async deleteReel(reel: string, explicitScene?: string): Promise<{ scene: string; deleted: boolean; activeReel: string }> {
    const scene = await this.resolveSceneName(explicitScene)
    const res = await this.reels.delete(this.sceneDir(scene), reel)
    return { scene, ...res }
  }

  async state(explicitScene?: string, explicitReel?: string): Promise<ReelStatePayload> {
    const loaded = await this.loadHierarchy(explicitScene)
    const scene = loaded?.scene ?? (await this.resolveSceneName(explicitScene))
    const dir = this.sceneDir(scene)
    const activeReel = explicitReel?.trim() || (await this.reels.getActive(dir))
    const [reels, reel] = await Promise.all([this.reels.list(dir), this.reels.load(dir, activeReel)])
    const cast = loaded ? buildCastSheet(scene, loaded.hierarchy) : null
    return {
      ok: true,
      scene,
      hasGlb: loaded !== null,
      buildStamp: loaded?.stamp ?? null,
      activeReel: reel.name,
      reels,
      reel,
      cast,
      lastActivity: this.lastActivity,
    }
  }
}
