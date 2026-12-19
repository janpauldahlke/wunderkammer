/**
 * dsh-reel host service — bridges dsh-sprue's immutable asset.glb store with
 * per-scene named reels (`reels/<name>.json`), Cast Sheet caching, and 10 ms linting.
 */
import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  buildCastSheet,
  lintReel,
  parseGlbHierarchy,
  ReelStore,
  type CameraPatchInput,
  type CastSheet,
  type DirectPatchInput,
  type ParsedGlbHierarchy,
  type ReelCheckReport,
  type ReelSpec,
  type ReelStatePayload,
  type ReelSummary,
} from '../core/index.ts'

export interface SpruePeerLike {
  modelId?: string
  cfg?: { storeDir?: string }
  state?: () => Promise<Record<string, unknown>>
}

export interface ReelServiceConfig {
  storeDir: string
}

const SCENE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export class ReelService {
  readonly storeDir: string
  readonly reels = new ReelStore()
  private spruePeer: SpruePeerLike | null = null
  private hierarchyCache: { key: string; hierarchy: ParsedGlbHierarchy } | null = null

  constructor(cfg: ReelServiceConfig) {
    this.storeDir = resolve(cfg.storeDir)
  }

  attachSpruePeer(peer: SpruePeerLike | null): void {
    this.spruePeer = peer
  }

  private effectiveStoreDir(): string {
    const peerDir = this.spruePeer?.cfg?.storeDir
    return typeof peerDir === 'string' && peerDir.trim() ? resolve(peerDir) : this.storeDir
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
      const parsed = JSON.parse(raw) as { active?: string }
      if (typeof parsed.active === 'string' && SCENE_ID_RE.test(parsed.active)) {
        return parsed.active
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
