/**
 * Named Reel Store — persists tiny declarative reel JSON files (~2-4 KB) per scene
 * under `<sceneDir>/reels/<name>.json` with atomic writes and an active-reel pointer.
 */
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  DEFAULT_DURATION_S,
  DEFAULT_REEL_NAME,
  type ReelBackgroundPreset,
  type ReelBackgroundSpec,
  type ReelCue,
  type ReelSafeFrameMode,
  type ReelShot,
  type ReelSpec,
  type ReelTextCard,
} from '../shared/types.ts'
import { normalizeBackgroundSpec } from './background.ts'
import { resolveShotWindow } from './camera.ts'
import { normalizeSafeFrameMode } from './safe-frame.ts'

const REEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const RESERVED_REEL_NAMES = new Set(['active', 'background'])
let tmpSeq = 0

async function atomicWriteFile(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
  try {
    await writeFile(tmp, data, 'utf8')
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

export function assertValidReelName(name: string): string {
  const trimmed = name.trim()
  if (!REEL_NAME_RE.test(trimmed)) {
    throw new Error(
      `dsh-reel: invalid reel name ${JSON.stringify(name)} (allowed: [A-Za-z0-9._-], 1–64 chars, alphanumeric start)`,
    )
  }
  if (RESERVED_REEL_NAMES.has(trimmed.toLowerCase())) {
    throw new Error(
      `dsh-reel: reserved reel name ${JSON.stringify(trimmed)} is not allowed (conflicts with store metadata)`,
    )
  }
  return trimmed
}

export function createEmptyReel(name = DEFAULT_REEL_NAME): ReelSpec {
  return {
    version: 1,
    name: assertValidReelName(name),
    durationS: DEFAULT_DURATION_S,
    loop: true,
    cues: [],
    shots: [],
    updatedAt: new Date().toISOString(),
  }
}

export interface ReelSummary {
  name: string
  durationS: number
  loop: boolean
  cueCount: number
  shotCount: number
  updatedAt: string
}

export interface DirectPatchInput {
  reel?: string
  /** Optional source reel name to clone cues/duration/clock from before applying patch. */
  cloneFrom?: string
  durationS?: number
  loop?: boolean
  stepFps?: number | null
  bpm?: number | null
  beatsPerBar?: number | null
  jitterMm?: number
  jitterDeg?: number
  background?: ReelBackgroundSpec | ReelBackgroundPreset | null
  safeFrame?: ReelSafeFrameMode | boolean | null
  textCards?: ReelTextCard[]
  removeTextCardIds?: string[]
  cues?: ReelCue[]
  removeIds?: string[]
  mode?: 'merge' | 'replace'
}

export interface CloneReelInput {
  from: string
  to: string
  /** Copy choreography cues (default true). */
  includeCues?: boolean
  /** Copy camera shots (default true). */
  includeShots?: boolean
  /** Optional loop override on target reel. */
  loop?: boolean
  /** Optional durationS override on target reel. */
  durationS?: number
  /** Overwrite existing target reel if present (default true). */
  overwrite?: boolean
}

export interface CameraPatchInput {
  reel?: string
  durationS?: number
  background?: ReelBackgroundSpec | ReelBackgroundPreset | null
  /** 'reel' (default) sets background on this reel only; 'scene' sets the default for all reels in the scene. */
  backgroundScope?: 'reel' | 'scene'
  safeFrame?: ReelSafeFrameMode | boolean | null
  shots?: ReelShot[]
  removeIds?: string[]
  mode?: 'merge' | 'replace'
}

export interface BackgroundPatchInput {
  reel?: string
  background: ReelBackgroundSpec | ReelBackgroundPreset | null
  scope?: 'reel' | 'scene'
}

export class ReelStore {
  /** Per-scene FIFO mutex preventing read-modify-write races during parallel tool bursts. */
  private readonly sceneLocks = new Map<string, Promise<void>>()

  private async withSceneLock<T>(sceneDir: string, fn: () => Promise<T>): Promise<T> {
    const key = resolve(sceneDir)
    const prev = this.sceneLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const tail = prev.then(() => gate, () => gate)
    this.sceneLocks.set(key, tail)
    await prev.catch(() => undefined)
    try {
      return await fn()
    } finally {
      release()
      if (this.sceneLocks.get(key) === tail) {
        this.sceneLocks.delete(key)
      }
    }
  }

  private reelsDir(sceneDir: string): string {
    return join(sceneDir, 'reels')
  }

  private reelPath(sceneDir: string, name: string): string {
    return join(this.reelsDir(sceneDir), `${assertValidReelName(name)}.json`)
  }

  private activeFile(sceneDir: string): string {
    return join(this.reelsDir(sceneDir), 'active.json')
  }

  private backgroundFile(sceneDir: string): string {
    return join(this.reelsDir(sceneDir), 'background.json')
  }

  async getSceneBackground(sceneDir: string): Promise<ReelBackgroundSpec | null> {
    try {
      const raw = await readFile(this.backgroundFile(sceneDir), 'utf8')
      const parsed = JSON.parse(raw) as unknown
      return normalizeBackgroundSpec(parsed as Record<string, unknown>) ?? null
    } catch {
      return null
    }
  }

  private async setSceneBackgroundUnlocked(
    sceneDir: string,
    bg: ReelBackgroundSpec | ReelBackgroundPreset | null,
  ): Promise<ReelBackgroundSpec | null> {
    const file = this.backgroundFile(sceneDir)
    if (bg === null) {
      await rm(file, { force: true }).catch(() => undefined)
      return null
    }
    const norm = normalizeBackgroundSpec(bg)
    if (!norm) {
      throw new Error(`dsh-reel: invalid background spec ${JSON.stringify(bg)}`)
    }
    await mkdir(this.reelsDir(sceneDir), { recursive: true })
    await atomicWriteFile(file, JSON.stringify(norm, null, 2))
    return norm
  }

  async setSceneBackground(
    sceneDir: string,
    bg: ReelBackgroundSpec | ReelBackgroundPreset | null,
  ): Promise<ReelBackgroundSpec | null> {
    return this.withSceneLock(sceneDir, () => this.setSceneBackgroundUnlocked(sceneDir, bg))
  }

  async patchBackground(
    sceneDir: string,
    input: BackgroundPatchInput,
  ): Promise<{ scope: 'reel' | 'scene'; reel: ReelSpec; sceneBackground: ReelBackgroundSpec | null }> {
    return this.withSceneLock(sceneDir, async () => {
      const scope = input.scope === 'scene' ? 'scene' : 'reel'
      const reelName = assertValidReelName(input.reel ?? (await this.getActive(sceneDir)))
      if (scope === 'scene') {
        const sceneBg = await this.setSceneBackgroundUnlocked(sceneDir, input.background)
        const current = await this.load(sceneDir, reelName)
        // Clear any stale per-reel override on the active reel so the scene-wide choice takes effect immediately
        if (current.background) {
          delete current.background
          const saved = await this.saveUnlocked(sceneDir, current)
          return { scope, reel: saved, sceneBackground: sceneBg }
        }
        return { scope, reel: current, sceneBackground: sceneBg }
      }
      const current = await this.load(sceneDir, reelName)
      if (input.background === null) {
        delete current.background
      } else {
        const norm = normalizeBackgroundSpec(input.background)
        if (!norm) {
          throw new Error(`dsh-reel: invalid background spec ${JSON.stringify(input.background)}`)
        }
        current.background = norm
      }
      const saved = await this.saveUnlocked(sceneDir, current)
      const sceneBg = await this.getSceneBackground(sceneDir)
      return { scope, reel: saved, sceneBackground: sceneBg }
    })
  }

  async getActive(sceneDir: string): Promise<string> {
    try {
      const raw = await readFile(this.activeFile(sceneDir), 'utf8')
      const parsed = JSON.parse(raw) as { active?: string }
      if (typeof parsed.active === 'string' && REEL_NAME_RE.test(parsed.active)) {
        return parsed.active
      }
    } catch {
      /* default below */
    }
    return DEFAULT_REEL_NAME
  }

  private async setActiveUnlocked(sceneDir: string, name: string): Promise<string> {
    const valid = assertValidReelName(name)
    await mkdir(this.reelsDir(sceneDir), { recursive: true })
    await atomicWriteFile(this.activeFile(sceneDir), JSON.stringify({ active: valid }, null, 2))
    return valid
  }

  async setActive(sceneDir: string, name: string): Promise<string> {
    return this.withSceneLock(sceneDir, () => this.setActiveUnlocked(sceneDir, name))
  }

  async list(sceneDir: string): Promise<ReelSummary[]> {
    const dir = this.reelsDir(sceneDir)
    let files: string[]
    try {
      files = await readdir(dir)
    } catch {
      return []
    }
    const summaries: ReelSummary[] = []
    for (const file of files) {
      if (!file.endsWith('.json') || file === 'active.json' || file === 'background.json') continue
      const name = file.slice(0, -5)
      if (!REEL_NAME_RE.test(name)) continue
      try {
        const raw = await readFile(join(dir, file), 'utf8')
        const parsed = JSON.parse(raw) as Partial<ReelSpec>
        summaries.push({
          name,
          durationS: typeof parsed.durationS === 'number' && parsed.durationS > 0 ? parsed.durationS : DEFAULT_DURATION_S,
          loop: typeof parsed.loop === 'boolean' ? parsed.loop : true,
          cueCount: Array.isArray(parsed.cues) ? parsed.cues.length : 0,
          shotCount: Array.isArray(parsed.shots) ? parsed.shots.length : 0,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        })
      } catch {
        /* skip malformed */
      }
    }
    summaries.sort((a, b) => a.name.localeCompare(b.name))
    return summaries
  }

  private parseReelJson(reelName: string, raw: string): ReelSpec {
    const parsed = JSON.parse(raw) as Partial<ReelSpec> & { rev?: number }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`dsh-reel: reel ${JSON.stringify(reelName)} is not a JSON object`)
    }
    const spec: ReelSpec & { rev?: number } = {
      version: 1,
      name: reelName,
      durationS: typeof parsed.durationS === 'number' && parsed.durationS > 0 ? parsed.durationS : DEFAULT_DURATION_S,
      loop: typeof parsed.loop === 'boolean' ? parsed.loop : true,
      ...(typeof parsed.stepFps === 'number' && parsed.stepFps > 0 ? { stepFps: parsed.stepFps } : {}),
      ...(typeof parsed.bpm === 'number' && parsed.bpm > 0 ? { bpm: parsed.bpm } : {}),
      ...(typeof parsed.beatsPerBar === 'number' && parsed.beatsPerBar > 0 ? { beatsPerBar: parsed.beatsPerBar } : {}),
      ...(typeof parsed.jitterMm === 'number' && parsed.jitterMm > 0 ? { jitterMm: parsed.jitterMm } : {}),
      ...(typeof parsed.jitterDeg === 'number' && parsed.jitterDeg > 0 ? { jitterDeg: parsed.jitterDeg } : {}),
      ...(normalizeBackgroundSpec(parsed.background) ? { background: normalizeBackgroundSpec(parsed.background)! } : {}),
      ...(normalizeSafeFrameMode(parsed.safeFrame) === '9:16' ? { safeFrame: '9:16' as const } : {}),
      ...(Array.isArray(parsed.textCards) && parsed.textCards.length > 0 ? { textCards: parsed.textCards } : {}),
      cues: Array.isArray(parsed.cues) ? parsed.cues : [],
      shots: Array.isArray(parsed.shots) ? parsed.shots : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    }
    if (typeof parsed.rev === 'number' && Number.isInteger(parsed.rev) && parsed.rev >= 0) {
      spec.rev = parsed.rev
    }
    return spec
  }

  async readExisting(sceneDir: string, name: string): Promise<ReelSpec> {
    const reelName = assertValidReelName(name)
    let raw: string
    try {
      raw = await readFile(this.reelPath(sceneDir, reelName), 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        throw new Error(`dsh-reel: reel ${JSON.stringify(reelName)} does not exist`)
      }
      throw new Error(`dsh-reel: failed to read reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`)
    }
    try {
      return this.parseReelJson(reelName, raw)
    } catch (err) {
      throw new Error(`dsh-reel: malformed JSON in reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async load(sceneDir: string, name?: string): Promise<ReelSpec> {
    const reelName = assertValidReelName(name ?? (await this.getActive(sceneDir)))
    let raw: string
    try {
      raw = await readFile(this.reelPath(sceneDir, reelName), 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        return createEmptyReel(reelName)
      }
      throw new Error(`dsh-reel: failed to read reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`)
    }
    try {
      return this.parseReelJson(reelName, raw)
    } catch (err) {
      throw new Error(`dsh-reel: malformed JSON in reel ${JSON.stringify(reelName)}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async saveUnlocked(
    sceneDir: string,
    spec: ReelSpec & { rev?: number },
    opts?: { expectedRev?: number },
  ): Promise<ReelSpec> {
    const validName = assertValidReelName(spec.name)
    const dir = this.reelsDir(sceneDir)
    await mkdir(dir, { recursive: true })
    let prevRev = 0
    try {
      const existingRaw = await readFile(this.reelPath(sceneDir, validName), 'utf8')
      const existing = this.parseReelJson(validName, existingRaw) as ReelSpec & { rev?: number }
      prevRev = typeof existing.rev === 'number' ? existing.rev : 0
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        // If existing file is malformed and expectedRev was supplied, refuse blind overwrite
        if (opts?.expectedRev !== undefined) throw err
      }
    }
    if (opts?.expectedRev !== undefined && opts.expectedRev !== prevRev) {
      throw new Error(
        `dsh-reel: revision conflict saving reel ${JSON.stringify(validName)} (expected rev ${opts.expectedRev}, current rev ${prevRev})`,
      )
    }
    const normalized: ReelSpec & { rev?: number } = {
      version: 1,
      name: validName,
      rev: prevRev + 1,
      durationS: Number.isFinite(spec.durationS) && spec.durationS > 0 ? spec.durationS : DEFAULT_DURATION_S,
      loop: typeof spec.loop === 'boolean' ? spec.loop : true,
      ...(typeof spec.stepFps === 'number' && Number.isFinite(spec.stepFps) && spec.stepFps > 0
        ? { stepFps: Math.max(1, Math.min(60, spec.stepFps)) }
        : {}),
      ...(typeof spec.bpm === 'number' && Number.isFinite(spec.bpm) && spec.bpm > 0
        ? { bpm: Math.max(20, Math.min(300, spec.bpm)) }
        : {}),
      ...(typeof spec.beatsPerBar === 'number' && Number.isFinite(spec.beatsPerBar) && spec.beatsPerBar > 0
        ? { beatsPerBar: Math.max(1, Math.min(16, Math.trunc(spec.beatsPerBar))) }
        : {}),
      ...(typeof spec.jitterMm === 'number' && Number.isFinite(spec.jitterMm) && spec.jitterMm > 0
        ? { jitterMm: Math.min(50, spec.jitterMm) }
        : {}),
      ...(typeof spec.jitterDeg === 'number' && Number.isFinite(spec.jitterDeg) && spec.jitterDeg > 0
        ? { jitterDeg: Math.min(15, spec.jitterDeg) }
        : {}),
      ...(normalizeBackgroundSpec(spec.background) ? { background: normalizeBackgroundSpec(spec.background)! } : {}),
      ...(normalizeSafeFrameMode(spec.safeFrame) === '9:16' ? { safeFrame: '9:16' as const } : {}),
      ...(Array.isArray(spec.textCards) && spec.textCards.length > 0 ? { textCards: spec.textCards } : {}),
      cues: Array.isArray(spec.cues) ? spec.cues : [],
      shots: Array.isArray(spec.shots) ? spec.shots : [],
      updatedAt: new Date().toISOString(),
    }
    await atomicWriteFile(this.reelPath(sceneDir, validName), JSON.stringify(normalized, null, 2))
    return normalized
  }

  async save(sceneDir: string, spec: ReelSpec, opts?: { expectedRev?: number }): Promise<ReelSpec> {
    return this.withSceneLock(sceneDir, () => this.saveUnlocked(sceneDir, spec, opts))
  }

  async saveAndActivate(sceneDir: string, spec: ReelSpec, opts?: { expectedRev?: number }): Promise<ReelSpec> {
    return this.withSceneLock(sceneDir, async () => {
      const saved = await this.saveUnlocked(sceneDir, spec, opts)
      await this.setActiveUnlocked(sceneDir, saved.name)
      return saved
    })
  }

  async patchDirect(sceneDir: string, input: DirectPatchInput): Promise<ReelSpec> {
    return this.withSceneLock(sceneDir, async () => {
      const reelName = assertValidReelName(input.reel ?? (await this.getActive(sceneDir)))
      let current = await this.load(sceneDir, reelName)
      if (input.cloneFrom && input.cloneFrom.trim()) {
        const srcName = assertValidReelName(input.cloneFrom)
        const src = await this.readExisting(sceneDir, srcName)
        current = {
          ...current,
          durationS: src.durationS,
          stepFps: src.stepFps,
          bpm: src.bpm,
          beatsPerBar: src.beatsPerBar,
          jitterMm: src.jitterMm,
          jitterDeg: src.jitterDeg,
          ...(src.safeFrame ? { safeFrame: src.safeFrame } : {}),
          ...(src.textCards && src.textCards.length > 0
            ? { textCards: src.textCards.map((tc) => structuredClone(tc)) }
            : {}),
          cues: src.cues.map((c) => structuredClone(c)),
        }
      }
      if (typeof input.durationS === 'number' && Number.isFinite(input.durationS) && input.durationS > 0) {
        current.durationS = input.durationS
      }
      if (typeof input.loop === 'boolean') {
        current.loop = input.loop
      }
      if (input.stepFps === null || input.stepFps === 0) {
        delete current.stepFps
      } else if (typeof input.stepFps === 'number' && Number.isFinite(input.stepFps) && input.stepFps > 0) {
        current.stepFps = input.stepFps
      }
      if (input.bpm === null || input.bpm === 0) {
        delete current.bpm
      } else if (typeof input.bpm === 'number' && Number.isFinite(input.bpm) && input.bpm > 0) {
        current.bpm = input.bpm
      }
      if (input.beatsPerBar === null || input.beatsPerBar === 0) {
        delete current.beatsPerBar
      } else if (typeof input.beatsPerBar === 'number' && Number.isFinite(input.beatsPerBar) && input.beatsPerBar > 0) {
        current.beatsPerBar = input.beatsPerBar
      }
      if (typeof input.jitterMm === 'number' && Number.isFinite(input.jitterMm)) {
        if (input.jitterMm <= 0) delete current.jitterMm
        else current.jitterMm = input.jitterMm
      }
      if (typeof input.jitterDeg === 'number' && Number.isFinite(input.jitterDeg)) {
        if (input.jitterDeg <= 0) delete current.jitterDeg
        else current.jitterDeg = input.jitterDeg
      }
      if (input.background === null) {
        delete current.background
      } else if (input.background !== undefined) {
        const normBg = normalizeBackgroundSpec(input.background)
        if (normBg) current.background = normBg
      }
      if (input.safeFrame === null) {
        delete current.safeFrame
      } else if (input.safeFrame !== undefined) {
        const sf = normalizeSafeFrameMode(input.safeFrame)
        if (sf === '9:16') current.safeFrame = '9:16'
        else if (sf === 'off') delete current.safeFrame
      }
      const mode = input.mode ?? 'merge'
      if (mode === 'replace') {
        if (Array.isArray(input.cues)) {
          current.cues = [...input.cues]
        } else if (!Array.isArray(input.textCards)) {
          current.cues = []
        }
        if (Array.isArray(input.textCards)) {
          current.textCards = [...input.textCards]
        }
      } else {
        const removeSet = new Set(input.removeIds ?? [])
        const next = current.cues.filter((c) => !removeSet.has(c.id))
        const byId = new Map(next.map((c, idx) => [c.id, idx]))
        for (const cue of input.cues ?? []) {
          const existingIdx = byId.get(cue.id)
          if (existingIdx !== undefined) {
            next[existingIdx] = cue
          } else {
            byId.set(cue.id, next.length)
            next.push(cue)
          }
        }
        current.cues = next

        if (Array.isArray(input.textCards) || Array.isArray(input.removeTextCardIds) || removeSet.size > 0) {
          const rmTc = new Set([...(input.removeTextCardIds ?? []), ...removeSet])
          const nextTc = (current.textCards ?? []).filter((tc) => !rmTc.has(tc.id))
          const tcById = new Map(nextTc.map((tc, idx) => [tc.id, idx]))
          for (const tc of input.textCards ?? []) {
            const idx = tcById.get(tc.id)
            if (idx !== undefined) nextTc[idx] = tc
            else {
              tcById.set(tc.id, nextTc.length)
              nextTc.push(tc)
            }
          }
          if (nextTc.length > 0) current.textCards = nextTc
          else delete current.textCards
        }
      }
      const saved = await this.saveUnlocked(sceneDir, current)
      await this.setActiveUnlocked(sceneDir, saved.name)
      return saved
    })
  }

  async clone(sceneDir: string, input: CloneReelInput): Promise<ReelSpec> {
    return this.withSceneLock(sceneDir, async () => {
      const fromName = assertValidReelName(input.from)
      const toName = assertValidReelName(input.to)
      const existingList = await this.list(sceneDir)
      if (!existingList.some((r) => r.name === fromName)) {
        throw new Error(`dsh-reel: source reel ${JSON.stringify(fromName)} does not exist`)
      }
      if (input.overwrite === false && existingList.some((r) => r.name === toName)) {
        throw new Error(`dsh-reel: target reel ${JSON.stringify(toName)} already exists (pass overwrite: true to replace)`)
      }
      const src = await this.load(sceneDir, fromName)
      const dstExisting = await this.load(sceneDir, toName)
      const includeCues = input.includeCues !== false
      const includeShots = input.includeShots !== false
      const next: ReelSpec = {
        version: 1,
        name: toName,
        durationS:
          typeof input.durationS === 'number' && Number.isFinite(input.durationS) && input.durationS > 0
            ? input.durationS
            : src.durationS,
        loop: typeof input.loop === 'boolean' ? input.loop : src.loop,
        ...(src.stepFps ? { stepFps: src.stepFps } : {}),
        ...(src.bpm ? { bpm: src.bpm } : {}),
        ...(src.beatsPerBar ? { beatsPerBar: src.beatsPerBar } : {}),
        ...(src.jitterMm ? { jitterMm: src.jitterMm } : {}),
        ...(src.jitterDeg ? { jitterDeg: src.jitterDeg } : {}),
        ...(src.background ? { background: structuredClone(src.background) } : {}),
        ...(src.safeFrame ? { safeFrame: src.safeFrame } : {}),
        ...(includeCues && src.textCards && src.textCards.length > 0
          ? { textCards: src.textCards.map((tc) => structuredClone(tc)) }
          : !includeCues && dstExisting.textCards && dstExisting.textCards.length > 0
            ? { textCards: dstExisting.textCards }
            : {}),
        cues: includeCues ? src.cues.map((c) => structuredClone(c)) : dstExisting.cues,
        shots: includeShots ? src.shots.map((s) => structuredClone(s)) : dstExisting.shots,
        updatedAt: new Date().toISOString(),
      }
      const saved = await this.saveUnlocked(sceneDir, next)
      await this.setActiveUnlocked(sceneDir, saved.name)
      return saved
    })
  }

  async patchCamera(sceneDir: string, input: CameraPatchInput): Promise<ReelSpec> {
    return this.withSceneLock(sceneDir, async () => {
      const reelName = assertValidReelName(input.reel ?? (await this.getActive(sceneDir)))
      const current = await this.load(sceneDir, reelName)
      if (typeof input.durationS === 'number' && Number.isFinite(input.durationS) && input.durationS > 0) {
        current.durationS = input.durationS
      }
      if (input.background !== undefined) {
        if (input.backgroundScope === 'scene') {
          await this.setSceneBackgroundUnlocked(sceneDir, input.background)
          delete current.background
        } else if (input.background === null) {
          delete current.background
        } else {
          const normBg = normalizeBackgroundSpec(input.background)
          if (normBg) current.background = normBg
        }
      }
      if (input.safeFrame === null) {
        delete current.safeFrame
      } else if (input.safeFrame !== undefined) {
        const sf = normalizeSafeFrameMode(input.safeFrame)
        if (sf === '9:16') current.safeFrame = '9:16'
        else if (sf === 'off') delete current.safeFrame
      }
      const mode = input.mode ?? 'merge'
      if (mode === 'replace') {
        current.shots = Array.isArray(input.shots) ? [...input.shots] : []
      } else {
        const removeSet = new Set(input.removeIds ?? [])
        const next = current.shots.filter((s) => !removeSet.has(s.id))
        const byId = new Map(next.map((s, idx) => [s.id, idx]))
        for (const shot of input.shots ?? []) {
          const existingIdx = byId.get(shot.id)
          if (existingIdx !== undefined) {
            next[existingIdx] = shot
          } else {
            byId.set(shot.id, next.length)
            next.push(shot)
          }
        }
        current.shots = next
      }
      // Keep shots chronologically ordered by resolved start time (handles both t and beats)
      current.shots.sort((a, b) => resolveShotWindow(a, current)[0] - resolveShotWindow(b, current)[0])
      const saved = await this.saveUnlocked(sceneDir, current)
      await this.setActiveUnlocked(sceneDir, saved.name)
      return saved
    })
  }

  async delete(sceneDir: string, name: string): Promise<{ deleted: boolean; activeReel: string }> {
    return this.withSceneLock(sceneDir, async () => {
      const valid = assertValidReelName(name)
      let deleted = false
      try {
        await rm(this.reelPath(sceneDir, valid))
        deleted = true
      } catch {
        deleted = false
      }
      const active = await this.getActive(sceneDir)
      let nextActive = active
      if (active === valid) {
        const remaining = await this.list(sceneDir)
        nextActive = remaining[0]?.name ?? DEFAULT_REEL_NAME
        await this.setActiveUnlocked(sceneDir, nextActive)
      }
      return { deleted, activeReel: nextActive }
    })
  }
}
