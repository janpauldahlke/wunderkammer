/**
 * dsh-reel host service — bridges dsh-sprue's immutable asset.glb store with
 * per-scene named reels (`reels/<name>.json`), Cast Sheet caching, 10 ms FK
 * linting, reel cloning, and headless Blender contact-sheet + VLM preview.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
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

  constructor(cfg: ReelServiceConfig) {
    this.cfg = cfg
    this.storeDir = resolve(cfg.storeDir)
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
        maxTokens: Math.max(peerPilot.maxTokens ?? 4_096, 4_096),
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

  async cast(explicitScene?: string, expand?: string): Promise<CastSheet> {
    const loaded = await this.loadHierarchy(explicitScene)
    if (!loaded) {
      const scene = await this.resolveSceneName(explicitScene)
      return {
        scene,
        totalBboxMm: null,
        totalMeshCount: 0,
        actors: [],
        lights: [],
        joints: [],
      }
    }
    return buildCastSheet(loaded.scene, loaded.hierarchy, expand)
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

    const frames = renderRes.frames ?? []
    const contactSheet = renderRes.contactSheet ?? null

    // Optionally feed rendered frames (or contact sheet) to the configured VLM pilot
    const wantPilot = input.pilot !== false
    const pilotCfg = wantPilot ? this.effectivePilotConfig() : null
    if (!wantPilot || !pilotCfg) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        frames,
        contactSheet,
        pilot: null,
        ...(wantPilot && !pilotCfg
          ? {
              pilotError:
                'pilotProvider not configured — set pilotProvider.baseUrl (or SPRUE_PILOT_BASE_URL) to enable VLM critique',
            }
          : {}),
      }
    }

    const imagePaths = frames.length > 0 ? frames : contactSheet ? [contactSheet] : []
    const images: string[] = []
    for (const fp of imagePaths) {
      const data = await readFile(fp)
      const mime = fp.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
      images.push(`data:${mime};base64,${data.toString('base64')}`)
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
        frames,
        contactSheet,
        pilot: verdictRes.verdict,
        usage: verdictRes.usage,
      }
    } catch (err) {
      return {
        ok: true,
        scene,
        reel: spec.name,
        times,
        frames,
        contactSheet,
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
    }
  }
}
