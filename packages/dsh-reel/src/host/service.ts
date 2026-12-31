/**
 * dsh-reel host service — bridges dsh-sprue's immutable asset.glb store with
 * per-scene named reels (`reels/<name>.json`), Cast Sheet caching, 10 ms FK
 * linting, reel cloning, and headless Blender contact-sheet + VLM preview.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildCastSheet,
  buildReelExportPlan,
  buildReelRenderPlan,
  buildTextCardSidecarJson,
  computeJointsRigFingerprint,
  formatTextCardsSrt,
  getReelApiRef,
  lintReel,
  parseGlbHierarchy,
  ReelStore,
  requestReelPilotVerdict,
  resolveBackgroundSpec,
  round1,
  type ActionClipData,
  type BackgroundPatchInput,
  type CameraPatchInput,
  type CastSheet,
  type CloneReelInput,
  type DirectPatchInput,
  type ParsedGlbHierarchy,
  type PreviewCameraOption,
  type ReelActivityStamp,
  type ReelApiRef,
  type ReelBackgroundSpec,
  type ReelCheckReport,
  type ReelExportJob,
  type ReelExportPreset,
  type ReelExportQuality,
  type ReelExportSidecars,
  type ReelPilotProviderConfig,
  type ReelPreviewLayout,
  type ReelPreviewReport,
  type ReelRenderDevice,
  type ReelRenderPlan,
  type ReelSafeFrameMode,
  type ReelSpec,
  type ReelStatePayload,
  type ReelSummary,
} from '../core/index.ts'
import { createFfmpegEncoder, type FfmpegHealth, type VideoEncoder } from './ffmpeg.ts'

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

export interface KitboxPeerLike {
  getAction?: (slug: string, clipSha256?: string) => Promise<ActionClipData | null> | ActionClipData | null
}

export interface ReelRenderReceipt {
  ok: boolean
  frames?: string[]
  frameCount?: number
  contactSheet?: string | null
  renderer?: string | null
  error?: string
  stage?: string
}

export interface SavedReelExport {
  scene: string
  filename: string
  bytes: number
  updatedAt: string
  downloadUrl: string
  jsonDownloadUrl?: string
  srtDownloadUrl?: string
}

/**
 * GPU-isolation environment for headless Blender (`render-reel.py`) so EEVEE/EGL
 * never allocates VRAM or stalls local LLMs running on NVIDIA/AMD GPUs.
 */
export const BLENDER_CPU_SAFE_ENV: Readonly<Record<string, string>> = Object.freeze({
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  GALLIUM_DRIVER: 'llvmpipe',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
})

/**
 * Build the child-process environment for headless Blender (`render-reel.py`).
 * - `'cpu'`: injects software Mesa/llvmpipe isolation so local LLM GPUs stay untouched.
 * - `'gpu'`: strips CPU-forcing vars and enables NVIDIA GLX/Prime offload when `/dev/nvidia0` is present
 *   so Blender EEVEE uses the discrete GPU instead of falling back to an integrated CPU iGPU.
 * - `'auto'`: inherits `baseEnv` unchanged.
 */
export function buildBlenderSpawnEnv(
  renderDevice: ReelRenderDevice = 'cpu',
  baseEnv: NodeJS.ProcessEnv = process.env,
  hasNvidiaDevice: boolean = existsSync('/dev/nvidia0'),
): NodeJS.ProcessEnv {
  if (renderDevice === 'cpu') {
    return { ...baseEnv, ...BLENDER_CPU_SAFE_ENV }
  }
  if (renderDevice === 'gpu') {
    const env: NodeJS.ProcessEnv = { ...baseEnv }
    delete env.LIBGL_ALWAYS_SOFTWARE
    delete env.GALLIUM_DRIVER
    if (env.CUDA_VISIBLE_DEVICES === '') delete env.CUDA_VISIBLE_DEVICES
    if (env.HIP_VISIBLE_DEVICES === '') delete env.HIP_VISIBLE_DEVICES
    if (env.__GLX_VENDOR_LIBRARY_NAME === 'mesa') delete env.__GLX_VENDOR_LIBRARY_NAME
    if (hasNvidiaDevice) {
      env.__NV_PRIME_RENDER_OFFLOAD = '1'
      env.__GLX_VENDOR_LIBRARY_NAME = 'nvidia'
    }
    return env
  }
  return { ...baseEnv }
}

export type ReelRenderFn = (args: {
  glbPath: string
  plan: ReelRenderPlan
  outDir: string
  pythonBin: string
  scriptPath: string
  timeoutMs: number
  renderDevice?: ReelRenderDevice
  signal?: AbortSignal
  onProgress?: (done: number, total: number, renderer?: string | null) => void
}) => Promise<ReelRenderReceipt>

export interface ExportReelInput {
  scene?: string
  reel?: string
  preset?: ReelExportPreset
  quality?: ReelExportQuality
  width?: number
  height?: number
  fps?: number
  camera?: PreviewCameraOption
  crf?: number
  /** Headless Blender render device: 'cpu' (default, GPU-safe), 'gpu' (hardware GPU, 20-50x faster), or 'auto'. */
  renderDevice?: ReelRenderDevice
}

export interface ReelServiceConfig {
  storeDir: string
  pythonBin?: string
  ffmpegBin?: string
  videoEncoder?: VideoEncoder
  pilot?: ReelPilotProviderConfig | null
  renderScriptPath?: string
  renderFramesFn?: ReelRenderFn
  /** Headless Blender render device default: 'cpu' (protects local LLM GPUs), 'gpu', or 'auto'. */
  renderDevice?: ReelRenderDevice
  fetchImpl?: typeof fetch
}

export interface PreviewInput {
  scene?: string
  reel?: string
  times?: number[]
  /** Contact-sheet grid layout: '2x2' (default 4 frames), '4x2' (8-frame filmstrip), or '3x3' (9-frame filmstrip). */
  layout?: ReelPreviewLayout
  camera?: PreviewCameraOption
  size?: number
  /** Optional dual-delivery safe-frame guide overlay ('9:16' | true | 'off'). Defaults to reel.safeFrame. */
  safeFrame?: ReelSafeFrameMode | boolean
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
  updatedAt?: string
  rev?: number
  plan: ReelRenderPlan
  createdAt: number
}

const SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function defaultRenderScriptPath(): string {
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  return join(pkgRoot, 'sidecar', 'render-reel.py')
}

/**
 * Stream a ReelRenderPlan to disk as a tiny `plan.json` header + line-delimited
 * `frames.jsonl` (one JSON frame per line) so large exports (hundreds/thousands of
 * frames × thousands of mesh nodes) never construct a single giant V8 string and
 * never hit `RangeError: Invalid string length` (~536 MB).
 */
export async function writeReelRenderPlanFiles(
  outDir: string,
  plan: ReelRenderPlan,
): Promise<{ planPath: string; framesPath: string; frameCount: number }> {
  await mkdir(outDir, { recursive: true })
  const planPath = join(outDir, 'plan.json')
  const framesFilename = 'frames.jsonl'
  const framesPath = join(outDir, framesFilename)
  const frames = Array.isArray(plan.frames) ? plan.frames : []

  const fh = await open(framesPath, 'w')
  try {
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i]!
      let line: string
      try {
        line = JSON.stringify(frame) + '\n'
      } catch (err) {
        const nodeCount = frame?.transforms ? Object.keys(frame.transforms).length : 0
        const reason = err instanceof Error ? err.message : String(err)
        throw new Error(
          `dsh-reel: failed to serialize export frame ${i}/${frames.length} (${nodeCount} transform entries): ${reason}. ` +
            'Run sprue_compress(action="apply") to merge static meshes before exporting.',
        )
      }
      await fh.write(line, null, 'utf8')
    }
  } finally {
    await fh.close()
  }

  const { frames: _omittedFrames, ...header } = plan
  await writeFile(
    planPath,
    JSON.stringify({
      ...header,
      frames: [],
      framesFile: framesFilename,
      frameCount: frames.length,
    }),
    'utf8',
  )
  return { planPath, framesPath, frameCount: frames.length }
}

async function runBlenderRenderScript(args: {
  glbPath: string
  plan: ReelRenderPlan
  outDir: string
  pythonBin: string
  scriptPath: string
  timeoutMs: number
  renderDevice?: ReelRenderDevice
  signal?: AbortSignal
  onProgress?: (done: number, total: number, renderer?: string | null) => void
}): Promise<ReelRenderReceipt> {
  if (args.signal?.aborted) {
    return { ok: false, stage: 'cancelled', error: 'render cancelled' }
  }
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

  const { planPath } = await writeReelRenderPlanFiles(args.outDir, args.plan)

  const renderDevice: ReelRenderDevice = args.renderDevice ?? 'cpu'
  const spawnEnv = buildBlenderSpawnEnv(renderDevice, process.env)

  return new Promise<ReelRenderReceipt>((resolveReceipt) => {
    const child = nodeSpawn(
      args.pythonBin,
      [args.scriptPath, args.glbPath, '--plan', planPath, '--out-dir', args.outDir],
      { stdio: ['ignore', 'pipe', 'pipe'], env: spawnEnv },
    )
    let stdout = ''
    let stderr = ''
    let stderrBuf = ''
    let settled = false
    let cancelled = false

    const onAbort = () => {
      cancelled = true
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 1500).unref()
    }
    if (args.signal) {
      if (args.signal.aborted) onAbort()
      else args.signal.addEventListener('abort', onAbort, { once: true })
    }

    const finish = (rec: ReelRenderReceipt) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      args.signal?.removeEventListener('abort', onAbort)
      resolveReceipt(rec)
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
      finish({ ok: false, stage: 'timeout', error: `reel render exceeded ${args.timeoutMs} ms` })
    }, args.timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > 524288) stdout = stdout.slice(-524288)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stderr += text
      if (stderr.length > 8192) stderr = stderr.slice(-8192)
      if (args.onProgress) {
        stderrBuf += text
        const lines = stderrBuf.split(/\r?\n/)
        stderrBuf = lines.pop() ?? ''
        for (const line of lines) {
          const t = line.trim()
          if (t.startsWith('{') && t.endsWith('}')) {
            try {
              const p = JSON.parse(t) as { progress?: boolean; done?: number; total?: number; renderer?: string }
              if (p.progress && typeof p.done === 'number' && typeof p.total === 'number') {
                args.onProgress(p.done, p.total, typeof p.renderer === 'string' ? p.renderer : undefined)
              }
            } catch {
              /* ignore non-progress stderr */
            }
          }
        }
      }
    })
    child.on('error', (err) => {
      finish({ ok: false, stage: 'spawn', error: err.message })
    })
    child.on('close', (code) => {
      if (cancelled) {
        finish({ ok: false, stage: 'cancelled', error: 'render cancelled' })
        return
      }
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
  private kitboxPeer: KitboxPeerLike | null = null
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
  private readonly encoder: VideoEncoder
  private exportJobs = new Map<string, { job: ReelExportJob; abort: AbortController; startedAtMs: number }>()
  private activeExportId: string | null = null
  private latestExportId: string | null = null

  constructor(cfg: ReelServiceConfig) {
    this.cfg = cfg
    this.storeDir = resolve(cfg.storeDir)
    this.encoder = cfg.videoEncoder ?? createFfmpegEncoder(cfg.ffmpegBin)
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

  private requestBrowserSnapshot(
    plan: ReelRenderPlan,
    timeoutMs = 4_500,
    meta?: { updatedAt?: string; rev?: number },
  ): Promise<string[] | null> {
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
      ...(meta?.updatedAt ? { updatedAt: meta.updatedAt } : {}),
      ...(typeof meta?.rev === 'number' ? { rev: meta.rev } : {}),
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

  attachKitboxPeer(peer: KitboxPeerLike | null): void {
    this.kitboxPeer = peer
  }

  private async resolveActionClipsDetailed(spec: ReelSpec): Promise<{
    clips: Record<string, ActionClipData>
    missing: string[]
  }> {
    const clips: Record<string, ActionClipData> = {}
    const missing: string[] = []
    const seenPins = new Map<string, ActionClipData | null>()
    for (const cue of spec.cues) {
      if (cue.muted || cue.verb !== 'action' || typeof cue.clip !== 'string' || !cue.clip.trim()) continue
      const slug = cue.clip.trim()
      const pin = typeof cue.clipSha256 === 'string' && cue.clipSha256.trim() ? cue.clipSha256.trim() : ''
      const cacheKey = `${slug}@${pin}`
      let clip: ActionClipData | null = null
      if (seenPins.has(cacheKey)) {
        clip = seenPins.get(cacheKey) ?? null
      } else if (this.kitboxPeer?.getAction) {
        try {
          const fetched = await this.kitboxPeer.getAction(slug, pin || undefined)
          if (fetched && fetched.schema === 'wk.action.v1') {
            if (!pin || fetched.clipSha256 === pin) {
              clip = fetched
            }
          }
        } catch {
          clip = null
        }
        seenPins.set(cacheKey, clip)
      }
      if (clip) {
        // Key by cue.id and pinned key so two cues on the same slug with different pins never shadow each other
        clips[`__cue__:${cue.id}`] = clip
        if (pin) clips[`${slug}@${pin}`] = clip
        if (!(slug in clips)) clips[slug] = clip
      } else {
        missing.push(pin ? `${cue.id} (${slug}@${pin.slice(0, 12)})` : `${cue.id} (${slug})`)
      }
    }
    return { clips, missing }
  }

  private async resolveActionClips(spec: ReelSpec): Promise<Record<string, ActionClipData>> {
    const { clips } = await this.resolveActionClipsDetailed(spec)
    return clips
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
    if (explicit !== undefined && explicit !== null && explicit.trim().length > 0) {
      const trimmed = explicit.trim()
      if (!SCENE_ID_RE.test(trimmed)) {
        throw new Error(`dsh-reel: invalid scene name ${JSON.stringify(explicit)}`)
      }
      return trimmed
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

  /**
   * Load an explicit reel or error loudly when it does not exist in `scene`,
   * listing existing reels in `scene` AND which other scenes contain that reel name.
   */
  private async loadReelOrThrowWithHints(scene: string, explicitReel?: string): Promise<ReelSpec> {
    const dir = this.sceneDir(scene)
    if (!explicitReel || !explicitReel.trim()) {
      return this.reels.load(dir)
    }
    const targetName = explicitReel.trim()
    try {
      return await this.reels.readExisting(dir, targetName)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!msg.includes('does not exist')) throw err
      // Default 'idle' reel is auto-created lazily when a scene has no reels yet
      if (targetName === 'idle') {
        return this.reels.load(dir, targetName)
      }
      const localReels = (await this.reels.list(dir)).map((r) => r.name)
      const foundInScenes: string[] = []
      try {
        const entries = await readdir(this.storeDir, { withFileTypes: true })
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.name === scene || ent.name.startsWith('.')) continue
          const otherReels = await this.reels.list(join(this.storeDir, ent.name))
          if (otherReels.some((r) => r.name === targetName)) {
            foundInScenes.push(ent.name)
          }
        }
      } catch {
        /* ignore storeDir scan errors */
      }
      const localHint = localReels.length > 0 ? `reels in "${scene}": [${localReels.join(', ')}]` : `scene "${scene}" has no saved reels yet`
      const otherHint =
        foundInScenes.length > 0
          ? `; reel "${targetName}" exists in scene(s): [${foundInScenes.join(', ')}]`
          : ''
      throw new Error(`dsh-reel: reel ${JSON.stringify(targetName)} does not exist in scene ${JSON.stringify(scene)} (${localHint}${otherHint})`)
    }
  }

  async check(
    explicitScene?: string,
    explicitReel?: string,
    sampleHz = 10,
    opts?: { probeTimes?: number[]; probeNodes?: string[] },
  ): Promise<ReelCheckReport> {
    const loaded = await this.loadHierarchy(explicitScene)
    const scene = loaded?.scene ?? (await this.resolveSceneName(explicitScene))
    const spec = await this.loadReelOrThrowWithHints(scene, explicitReel)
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
    const actionClips = await this.resolveActionClips(spec)
    const rigFingerprint = computeJointsRigFingerprint(loaded.hierarchy.joints)
    return lintReel(scene, spec, loaded.hierarchy, sampleHz, {
      actionClips,
      rigFingerprint,
      probeTimes: opts?.probeTimes,
      probeNodes: opts?.probeNodes,
    })
  }

  async preview(input: PreviewInput = {}): Promise<ReelPreviewReport> {
    const loaded = await this.loadHierarchy(input.scene)
    const scene = loaded?.scene ?? (await this.resolveSceneName(input.scene))
    const dir = this.sceneDir(scene)
    const spec = await this.loadReelOrThrowWithHints(scene, input.reel)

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

    const sceneBg = await this.reels.getSceneBackground(dir)
    const actionClips = await this.resolveActionClips(spec)
    const plan = buildReelRenderPlan(scene, spec, loaded.hierarchy, {
      times: input.times,
      layout: input.layout,
      camera: input.camera,
      size: input.size,
      safeFrame: input.safeFrame,
      background: sceneBg,
      actionClips,
    })
    const times = plan.frames.map((f) => f.tS)
    const sourcePref = input.source ?? 'auto'
    const bgStamp = plan.background ? `${plan.background.mode}:${plan.background.preset ?? ''}:${plan.background.showGrid ? 1 : 0}` : ''
    const sfStamp = plan.safeFrame ?? 'off'
    const previewKey = `${scene}:${spec.name}:${spec.updatedAt ?? ''}:${sourcePref}:${bgStamp}:${sfStamp}:${loaded.stamp}:${plan.layout ?? '2x2'}:${times.join(',')}`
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
      const specRev = (spec as ReelSpec & { rev?: number }).rev
      const snapped = await this.requestBrowserSnapshot(plan, 4_500, {
        updatedAt: spec.updatedAt,
        rev: specRev,
      })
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
        renderDevice: this.cfg.renderDevice ?? 'cpu',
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
        safeFrame: plan.safeFrame ?? 'off',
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
        safeFrame: plan.safeFrame ?? 'off',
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
        safeFrame: plan.safeFrame ?? 'off',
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

  async saveReel(
    spec: ReelSpec,
    explicitScene?: string,
    opts?: { expectedRev?: number },
  ): Promise<{ scene: string; spec: ReelSpec }> {
    const scene = await this.resolveSceneName(explicitScene)
    const dir = this.sceneDir(scene)
    const saved = await this.reels.saveAndActivate(dir, spec, opts)
    return { scene, spec: saved }
  }

  async deleteReel(reel: string, explicitScene?: string): Promise<{ scene: string; deleted: boolean; activeReel: string }> {
    const scene = await this.resolveSceneName(explicitScene)
    const res = await this.reels.delete(this.sceneDir(scene), reel)
    return { scene, ...res }
  }

  async setBackground(input: BackgroundPatchInput & { scene?: string }): Promise<{
    ok: true
    scene: string
    scope: 'reel' | 'scene'
    reel: ReelSpec
    sceneBackground: ReelBackgroundSpec | null
    effectiveBackground: ReelBackgroundSpec
  }> {
    const scene = await this.resolveSceneName(input.scene)
    const res = await this.reels.patchBackground(this.sceneDir(scene), input)
    const effectiveBackground = resolveBackgroundSpec(res.reel.background, res.sceneBackground)
    const label = effectiveBackground.preset ?? effectiveBackground.mode
    this.recordActivity(
      'background',
      scene,
      res.reel.name,
      `skydome ${label}${res.scope === 'scene' ? ' (all reels)' : ''}`,
    )
    return {
      ok: true,
      scene,
      scope: res.scope,
      reel: res.reel,
      sceneBackground: res.sceneBackground,
      effectiveBackground,
    }
  }

  async readBackgroundImage(
    explicitScene?: string,
    explicitReel?: string,
  ): Promise<{ buffer: Buffer; contentType: string; filename: string } | null> {
    const scene = await this.resolveSceneName(explicitScene)
    const dir = this.sceneDir(scene)
    const activeReel = explicitReel?.trim() || (await this.reels.getActive(dir))
    const [reel, sceneBg] = await Promise.all([
      this.reels.load(dir, activeReel),
      this.reels.getSceneBackground(dir),
    ])
    const eff = resolveBackgroundSpec(reel.background, sceneBg)
    if (eff.mode !== 'hdri' || !eff.hdriPath) return null
    const filePath = resolve(eff.hdriPath)
    if (!existsSync(filePath)) return null
    const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase()
    const mimeByExt: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.hdr': 'image/vnd.radiance',
      '.exr': 'image/x-exr',
    }
    const contentType = mimeByExt[ext]
    if (!contentType) return null
    const buffer = await readFile(filePath)
    const filename = filePath.slice(filePath.lastIndexOf('/') + 1)
    return { buffer, contentType, filename }
  }

  async uploadBackgroundImage(input: {
    scene?: string
    reel?: string
    scope?: 'reel' | 'scene'
    filename: string
    dataBase64: string
    rotationDeg?: number
    strength?: number
  }): Promise<{
    ok: true
    scene: string
    scope: 'reel' | 'scene'
    hdriPath: string
    reel: ReelSpec
    sceneBackground: ReelBackgroundSpec | null
    effectiveBackground: ReelBackgroundSpec
  }> {
    const scene = await this.resolveSceneName(input.scene)
    const rawName = (input.filename || 'skydome.png').replace(/[^A-Za-z0-9._-]/g, '_')
    const dot = rawName.lastIndexOf('.')
    const ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : ''
    if (!['.png', '.jpg', '.jpeg', '.webp', '.hdr'].includes(ext)) {
      throw new Error('unsupported 360° skydome format — use .png, .jpg, .webp, or .hdr')
    }
    const b64 = input.dataBase64.includes(',') ? input.dataBase64.slice(input.dataBase64.indexOf(',') + 1) : input.dataBase64
    const buf = Buffer.from(b64, 'base64')
    if (buf.length === 0) throw new Error('empty skydome image payload')
    if (buf.length > 32 * 1024 * 1024) throw new Error('skydome image exceeds 32 MB limit')
    const dir = join(this.sceneDir(scene), 'reels', 'skydomes')
    await mkdir(dir, { recursive: true })
    const safeFile = `${Date.now()}-${rawName}`
    const hdriPath = join(dir, safeFile)
    await writeFile(hdriPath, buf)
    const res = await this.setBackground({
      scene,
      reel: input.reel,
      scope: input.scope ?? 'scene',
      background: {
        mode: 'hdri',
        hdriPath,
        showGrid: false,
        ...(typeof input.rotationDeg === 'number' ? { rotationDeg: input.rotationDeg } : {}),
        ...(typeof input.strength === 'number' ? { strength: input.strength } : {}),
      },
    })
    return { ...res, hdriPath }
  }

  async state(explicitScene?: string, explicitReel?: string): Promise<ReelStatePayload> {
    const loaded = await this.loadHierarchy(explicitScene)
    const scene = loaded?.scene ?? (await this.resolveSceneName(explicitScene))
    const dir = this.sceneDir(scene)
    const activeReel = explicitReel?.trim() || (await this.reels.getActive(dir))
    const [reels, reel, sceneBackground] = await Promise.all([
      this.reels.list(dir),
      this.reels.load(dir, activeReel),
      this.reels.getSceneBackground(dir),
    ])
    const actionClips = await this.resolveActionClips(reel)
    const effectiveBackground = resolveBackgroundSpec(reel.background, sceneBackground)
    const cast = loaded ? buildCastSheet(scene, loaded.hierarchy) : null
    return {
      ok: true,
      scene,
      hasGlb: loaded !== null,
      buildStamp: loaded?.stamp ?? null,
      activeReel: reel.name,
      reels,
      reel,
      sceneBackground,
      effectiveBackground,
      ...(Object.keys(actionClips).length > 0 ? { actionClips } : {}),
      cast,
      lastActivity: this.lastActivity,
    }
  }

  async probeVideoEncoder(): Promise<FfmpegHealth> {
    return this.encoder.probe()
  }

  async startExport(input: ExportReelInput = {}): Promise<{ ok: boolean; job?: ReelExportJob; error?: string }> {
    if (this.activeExportId) {
      if (this.activeExportId === '__reserving__') {
        return {
          ok: false,
          error: 'another export job is currently starting — retry in a moment',
        }
      }
      const active = this.exportJobs.get(this.activeExportId)
      if (active && (active.job.status === 'queued' || active.job.status === 'rendering' || active.job.status === 'encoding')) {
        return {
          ok: false,
          job: { ...active.job, elapsedMs: Date.now() - active.startedAtMs },
          error: `another export job (${active.job.id}) is already running — check status or cancel it first`,
        }
      }
      this.activeExportId = null
    }

    // Reserve synchronously BEFORE the first await so concurrent Promise.all starts cannot both proceed (Astra E1)
    this.activeExportId = '__reserving__'
    let reservedJobId: string | null = null
    try {
      const loaded = await this.loadHierarchy(input.scene)
      const scene = loaded?.scene ?? (await this.resolveSceneName(input.scene))
      if (!loaded) {
        return { ok: false, error: `scene "${scene}" has no compiled asset.glb yet` }
      }

      const health = await this.encoder.probe()
      if (!health.available) {
        return {
          ok: false,
          error: `ffmpeg not available (${health.error ?? 'missing binary'}) — install ffmpeg or set FFMPEG_BIN`,
        }
      }

      const dir = this.sceneDir(scene)
      const [spec, sceneBg] = await Promise.all([
        this.reels.load(dir, input.reel),
        this.reels.getSceneBackground(dir),
      ])

      const { clips: actionClips, missing: missingClips } = await this.resolveActionClipsDetailed(spec)
      if (missingClips.length > 0) {
        return {
          ok: false,
          error: `cannot export: missing or unverified action clip(s): ${missingClips.join(', ')}`,
        }
      }

      const built = buildReelExportPlan(scene, spec, loaded.hierarchy, {
        preset: input.preset,
        quality: input.quality,
        width: input.width,
        height: input.height,
        fps: input.fps,
        camera: input.camera,
        background: sceneBg,
        actionClips,
      })

      const id = `exp-${randomUUID().slice(0, 8)}`
      const nowIso = new Date().toISOString()
      const startedAtMs = Date.now()
      const stamp = nowIso.replace(/[:.]/g, '-').slice(0, 19)
      const filename = `${scene}-${spec.name}-${built.preset}-${stamp}-${id.slice(-4)}.mp4`
      const exportsDir = join(dir, 'reels', 'exports')
      const outPath = join(exportsDir, filename)
      const tmpOutPath = join(exportsDir, `.tmp-${id}.mp4`)
      const tmpFramesDir = join(exportsDir, `.tmp-${id}`)

      const renderDevice: ReelRenderDevice =
        input.renderDevice === 'gpu' || input.renderDevice === 'cpu' || input.renderDevice === 'auto'
          ? input.renderDevice
          : (this.cfg.renderDevice ?? 'cpu')
      const job: ReelExportJob = {
        id,
        scene,
        reel: spec.name,
        status: 'queued',
        preset: built.preset,
        quality: built.quality,
        width: built.width,
        height: built.height,
        fps: built.fps,
        durationS: spec.durationS,
        totalFrames: built.plan.frames.length,
        framesRendered: 0,
        framesEncoded: 0,
        progressPct: 0,
        renderFps: 0,
        etaMs: null,
        renderDevice,
        renderer: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        elapsedMs: 0,
        filename,
        outPath,
        downloadUrl: `/api/reel/export/download?id=${encodeURIComponent(id)}`,
      }

      const abort = new AbortController()
      this.exportJobs.set(id, { job, abort, startedAtMs })
      this.activeExportId = id
      this.latestExportId = id
      reservedJobId = id

      // Cap stored job history to 16 entries
      if (this.exportJobs.size > 16) {
        const oldest = this.exportJobs.keys().next().value
        if (oldest && oldest !== this.activeExportId) this.exportJobs.delete(oldest)
      }

      this.recordActivity(
        'export',
        scene,
        spec.name,
        `exporting ${built.preset}/${built.quality} @ ${built.fps}fps (${renderDevice.toUpperCase()}, ${job.totalFrames}f)`,
      )

      // Run Blender frame render + FFmpeg H.264 mux asynchronously in the background
      void (async () => {
        try {
          await mkdir(exportsDir, { recursive: true })
          job.status = 'rendering'
          job.updatedAt = new Date().toISOString()

          const renderFn = this.cfg.renderFramesFn ?? runBlenderRenderScript
          const timeoutMs = Math.max(600_000, built.plan.frames.length * 10_000)
          const renderRes = await renderFn({
            glbPath: this.glbPath(scene),
            plan: built.plan,
            outDir: tmpFramesDir,
            pythonBin: this.effectivePythonBin(),
            scriptPath: this.cfg.renderScriptPath ?? defaultRenderScriptPath(),
            timeoutMs,
            renderDevice,
            signal: abort.signal,
            onProgress: (done, total, renderer) => {
              const elapsed = Math.max(1, Date.now() - startedAtMs)
              job.framesRendered = done
              if (renderer && !job.renderer) job.renderer = renderer
              // Frame rendering = 0..85%, FFmpeg encode = 85..100%
              job.progressPct = Math.min(85, Math.round((done / Math.max(1, total)) * 85))
              job.elapsedMs = elapsed
              if (done > 0) {
                const fpsMeasured = done / (elapsed / 1000)
                job.renderFps = round1(fpsMeasured)
                const remaining = Math.max(0, total - done)
                job.etaMs = fpsMeasured > 0 ? Math.round((remaining / fpsMeasured) * 1000) : null
              }
              job.updatedAt = new Date().toISOString()
            },
          })

          if (renderRes.renderer && !job.renderer) {
            job.renderer = renderRes.renderer
          }

          if (abort.signal.aborted || renderRes.stage === 'cancelled') {
            job.status = 'cancelled'
            job.error = 'export cancelled'
            return
          }
          if (!renderRes.ok) {
            job.status = 'error'
            job.error = renderRes.error ?? 'Blender frame render failed'
            return
          }

          job.framesRendered = job.totalFrames
          job.progressPct = 85
          job.status = 'encoding'
          job.updatedAt = new Date().toISOString()

          const encRes = await this.encoder.encodeFrames({
            framesDir: tmpFramesDir,
            framePattern: 'frame-%05d.png',
            fps: built.fps,
            outPath: tmpOutPath,
            crf: input.crf,
            totalFrames: job.totalFrames,
            signal: abort.signal,
            onProgress: ({ frame, totalFrames }) => {
              job.framesEncoded = frame
              const encRatio = totalFrames ? Math.min(1, frame / totalFrames) : 0.5
              job.progressPct = Math.min(99, 85 + Math.round(encRatio * 14))
              job.elapsedMs = Date.now() - startedAtMs
              job.updatedAt = new Date().toISOString()
            },
          })

          if (abort.signal.aborted || encRes.cancelled) {
            await rm(tmpOutPath, { force: true }).catch(() => undefined)
            job.status = 'cancelled'
            job.error = 'export cancelled'
            return
          }
          if (!encRes.ok) {
            await rm(tmpOutPath, { force: true }).catch(() => undefined)
            job.status = 'error'
            job.error = encRes.error ?? 'ffmpeg encode failed'
            return
          }

          await rename(tmpOutPath, outPath)
          await rm(tmpFramesDir, { recursive: true, force: true }).catch(() => undefined)

          // Export text-card timing sidecars (.json always, .srt whenever >= 1 card) alongside MP4
          const jsonFilename = filename.replace(/\.mp4$/i, '.json')
          const srtFilename = filename.replace(/\.mp4$/i, '.srt')
          const jsonPath = join(exportsDir, jsonFilename)
          const srtPath = join(exportsDir, srtFilename)
          const sidecarJson = buildTextCardSidecarJson(scene, spec, {
            fps: built.fps,
            width: built.width,
            height: built.height,
            mp4Filename: filename,
            srtFilename,
          })
          await writeFile(jsonPath, JSON.stringify(sidecarJson, null, 2), 'utf8')
          const sidecars: ReelExportSidecars = {
            cardCount: sidecarJson.cardCount,
            jsonFilename,
            jsonPath,
            jsonDownloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(jsonFilename)}`,
          }
          if (sidecarJson.cards.length > 0) {
            await writeFile(srtPath, formatTextCardsSrt(sidecarJson.cards), 'utf8')
            sidecars.srtFilename = srtFilename
            sidecars.srtPath = srtPath
            sidecars.srtDownloadUrl = `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(srtFilename)}`
          }

          job.status = 'done'
          job.framesEncoded = job.totalFrames
          job.progressPct = 100
          job.etaMs = 0
          job.bytes = encRes.bytes
          job.sidecars = sidecars
          job.elapsedMs = Date.now() - startedAtMs
          job.updatedAt = new Date().toISOString()
          this.recordActivity(
            'export',
            scene,
            spec.name,
            `exported ${filename} (${Math.round((encRes.bytes ?? 0) / 1024)} KB${sidecarJson.cardCount > 0 ? ` + ${sidecarJson.cardCount} cards` : ''})`,
          )
        } catch (err) {
          await rm(tmpOutPath, { force: true }).catch(() => undefined)
          job.status = abort.signal.aborted ? 'cancelled' : 'error'
          job.error = err instanceof Error ? err.message : String(err)
        } finally {
          job.elapsedMs = Date.now() - startedAtMs
          job.updatedAt = new Date().toISOString()
          if (this.activeExportId === id) this.activeExportId = null
          await rm(tmpFramesDir, { recursive: true, force: true }).catch(() => undefined)
        }
      })()

      return { ok: true, job: { ...job } }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      if (!reservedJobId && this.activeExportId === '__reserving__') {
        this.activeExportId = null
      }
    }
  }

  async getExportStatus(jobId?: string): Promise<{
    ok: boolean
    job: ReelExportJob | null
    ffmpeg: FfmpegHealth
    error?: string
  }> {
    const ffmpeg = await this.encoder.probe()
    const targetId = jobId?.trim() || this.activeExportId || this.latestExportId
    if (!targetId) {
      return { ok: true, job: null, ffmpeg }
    }
    const entry = this.exportJobs.get(targetId)
    if (!entry) {
      return { ok: false, job: null, ffmpeg, error: `export job "${targetId}" not found` }
    }
    const liveElapsed =
      entry.job.status === 'queued' || entry.job.status === 'rendering' || entry.job.status === 'encoding'
        ? Date.now() - entry.startedAtMs
        : entry.job.elapsedMs
    return { ok: true, job: { ...entry.job, elapsedMs: liveElapsed }, ffmpeg }
  }

  cancelExport(jobId?: string): { ok: boolean; job?: ReelExportJob; error?: string } {
    const targetId = jobId?.trim() || (this.activeExportId !== '__reserving__' ? this.activeExportId : null)
    if (!targetId) return { ok: false, error: 'no active export job to cancel' }
    const entry = this.exportJobs.get(targetId)
    if (!entry) return { ok: false, error: `export job "${targetId}" not found` }
    if (entry.job.status === 'done' || entry.job.status === 'error' || entry.job.status === 'cancelled') {
      return { ok: true, job: { ...entry.job } }
    }
    entry.abort.abort()
    entry.job.status = 'cancelled'
    entry.job.error = 'export cancelled'
    entry.job.updatedAt = new Date().toISOString()
    // Note: keep activeExportId reserved until the background worker finishes in finally() (Astra E1)
    return { ok: true, job: { ...entry.job } }
  }

  async readExportFile(jobId: string): Promise<{ filename: string; bytes: Uint8Array } | null> {
    const entry = this.exportJobs.get(jobId.trim())
    if (!entry || entry.job.status !== 'done' || !entry.job.outPath || !entry.job.filename) {
      return null
    }
    try {
      const bytes = await readFile(entry.job.outPath)
      return { filename: entry.job.filename, bytes }
    } catch {
      return null
    }
  }

  async listExports(explicitScene?: string): Promise<{ ok: true; scene: string; exports: SavedReelExport[] }> {
    const scene = await this.resolveSceneName(explicitScene)
    const exportsDir = join(this.sceneDir(scene), 'reels', 'exports')
    let entries: string[]
    try {
      entries = await readdir(exportsDir)
    } catch {
      return { ok: true, scene, exports: [] }
    }
    const entrySet = new Set(entries)
    const items: SavedReelExport[] = []
    for (const filename of entries) {
      if (!filename.endsWith('.mp4') && !filename.endsWith('.webm')) continue
      if (filename.startsWith('.')) continue
      try {
        const st = await stat(join(exportsDir, filename))
        if (!st.isFile() || st.size <= 0) continue
        const stem = filename.replace(/\.(mp4|webm)$/i, '')
        const jsonName = `${stem}.json`
        const srtName = `${stem}.srt`
        items.push({
          scene,
          filename,
          bytes: st.size,
          updatedAt: st.mtime.toISOString(),
          downloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(filename)}`,
          ...(entrySet.has(jsonName)
            ? { jsonDownloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(jsonName)}` }
            : {}),
          ...(entrySet.has(srtName)
            ? { srtDownloadUrl: `/api/reel/export/download?scene=${encodeURIComponent(scene)}&file=${encodeURIComponent(srtName)}` }
            : {}),
        })
      } catch {
        /* skip unreadable */
      }
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { ok: true, scene, exports: items }
  }

  async readExportFileByName(
    explicitScene: string | undefined,
    filename: string,
  ): Promise<{ filename: string; bytes: Uint8Array } | null> {
    const clean = filename.trim()
    if (!clean || clean.includes('/') || clean.includes('\\') || clean.startsWith('.')) return null
    if (!/\.(mp4|webm|srt|json)$/i.test(clean)) return null
    const scene = await this.resolveSceneName(explicitScene)
    const fullPath = join(this.sceneDir(scene), 'reels', 'exports', clean)
    try {
      const bytes = await readFile(fullPath)
      return { filename: clean, bytes }
    } catch {
      return null
    }
  }

  async getTextCardSidecar(
    explicitScene?: string,
    explicitReel?: string,
    format: 'srt' | 'json' = 'json',
    fps?: number,
  ): Promise<{
    scene: string
    reel: string
    filename: string
    contentType: string
    body: string
    cardCount: number
  }> {
    const scene = await this.resolveSceneName(explicitScene)
    const spec = await this.reels.load(this.sceneDir(scene), explicitReel)
    const srtFilename = `${scene}-${spec.name}.srt`
    const jsonFilename = `${scene}-${spec.name}.json`
    const data = buildTextCardSidecarJson(scene, spec, {
      ...(typeof fps === 'number' && Number.isFinite(fps) ? { fps } : {}),
      srtFilename,
    })
    if (format === 'srt') {
      return {
        scene,
        reel: spec.name,
        filename: srtFilename,
        contentType: 'application/x-subrip; charset=utf-8',
        body: formatTextCardsSrt(data.cards),
        cardCount: data.cardCount,
      }
    }
    return {
      scene,
      reel: spec.name,
      filename: jsonFilename,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify(data, null, 2),
      cardCount: data.cardCount,
    }
  }
}
