/**
 * Named Reel Store — persists tiny declarative reel JSON files (~2-4 KB) per scene
 * under `<sceneDir>/reels/<name>.json` with atomic writes and an active-reel pointer.
 */
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_DURATION_S,
  DEFAULT_REEL_NAME,
  type ReelCue,
  type ReelShot,
  type ReelSpec,
} from '../shared/types.ts'

const REEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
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
  /** Optional source reel name to clone cues/duration from before applying patch. */
  cloneFrom?: string
  durationS?: number
  loop?: boolean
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
  shots?: ReelShot[]
  removeIds?: string[]
  mode?: 'merge' | 'replace'
}

export class ReelStore {
  private reelsDir(sceneDir: string): string {
    return join(sceneDir, 'reels')
  }

  private reelPath(sceneDir: string, name: string): string {
    return join(this.reelsDir(sceneDir), `${assertValidReelName(name)}.json`)
  }

  private activeFile(sceneDir: string): string {
    return join(this.reelsDir(sceneDir), 'active.json')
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

  async setActive(sceneDir: string, name: string): Promise<string> {
    const valid = assertValidReelName(name)
    await mkdir(this.reelsDir(sceneDir), { recursive: true })
    await atomicWriteFile(this.activeFile(sceneDir), JSON.stringify({ active: valid }, null, 2))
    return valid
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
      if (!file.endsWith('.json') || file === 'active.json') continue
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

  async load(sceneDir: string, name?: string): Promise<ReelSpec> {
    const reelName = assertValidReelName(name ?? (await this.getActive(sceneDir)))
    try {
      const raw = await readFile(this.reelPath(sceneDir, reelName), 'utf8')
      const parsed = JSON.parse(raw) as Partial<ReelSpec>
      return {
        version: 1,
        name: reelName,
        durationS: typeof parsed.durationS === 'number' && parsed.durationS > 0 ? parsed.durationS : DEFAULT_DURATION_S,
        loop: typeof parsed.loop === 'boolean' ? parsed.loop : true,
        cues: Array.isArray(parsed.cues) ? parsed.cues : [],
        shots: Array.isArray(parsed.shots) ? parsed.shots : [],
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      }
    } catch {
      return createEmptyReel(reelName)
    }
  }

  async save(sceneDir: string, spec: ReelSpec): Promise<ReelSpec> {
    const validName = assertValidReelName(spec.name)
    const dir = this.reelsDir(sceneDir)
    await mkdir(dir, { recursive: true })
    const normalized: ReelSpec = {
      version: 1,
      name: validName,
      durationS: Number.isFinite(spec.durationS) && spec.durationS > 0 ? spec.durationS : DEFAULT_DURATION_S,
      loop: typeof spec.loop === 'boolean' ? spec.loop : true,
      cues: Array.isArray(spec.cues) ? spec.cues : [],
      shots: Array.isArray(spec.shots) ? spec.shots : [],
      updatedAt: new Date().toISOString(),
    }
    await atomicWriteFile(this.reelPath(sceneDir, validName), JSON.stringify(normalized, null, 2))
    return normalized
  }

  async patchDirect(sceneDir: string, input: DirectPatchInput): Promise<ReelSpec> {
    const reelName = assertValidReelName(input.reel ?? (await this.getActive(sceneDir)))
    let current = await this.load(sceneDir, reelName)
    if (input.cloneFrom && input.cloneFrom.trim()) {
      const srcName = assertValidReelName(input.cloneFrom)
      const src = await this.load(sceneDir, srcName)
      current = {
        ...current,
        durationS: src.durationS,
        cues: src.cues.map((c) => structuredClone(c)),
      }
    }
    if (typeof input.durationS === 'number' && Number.isFinite(input.durationS) && input.durationS > 0) {
      current.durationS = input.durationS
    }
    if (typeof input.loop === 'boolean') {
      current.loop = input.loop
    }
    const mode = input.mode ?? 'merge'
    if (mode === 'replace') {
      current.cues = Array.isArray(input.cues) ? [...input.cues] : []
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
    }
    const saved = await this.save(sceneDir, current)
    await this.setActive(sceneDir, saved.name)
    return saved
  }

  async clone(sceneDir: string, input: CloneReelInput): Promise<ReelSpec> {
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
      cues: includeCues ? src.cues.map((c) => structuredClone(c)) : dstExisting.cues,
      shots: includeShots ? src.shots.map((s) => structuredClone(s)) : dstExisting.shots,
      updatedAt: new Date().toISOString(),
    }
    const saved = await this.save(sceneDir, next)
    await this.setActive(sceneDir, saved.name)
    return saved
  }

  async patchCamera(sceneDir: string, input: CameraPatchInput): Promise<ReelSpec> {
    const reelName = assertValidReelName(input.reel ?? (await this.getActive(sceneDir)))
    const current = await this.load(sceneDir, reelName)
    if (typeof input.durationS === 'number' && Number.isFinite(input.durationS) && input.durationS > 0) {
      current.durationS = input.durationS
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
    // Keep shots chronologically ordered by start time
    current.shots.sort((a, b) => (a.t?.[0] ?? 0) - (b.t?.[0] ?? 0))
    const saved = await this.save(sceneDir, current)
    await this.setActive(sceneDir, saved.name)
    return saved
  }

  async delete(sceneDir: string, name: string): Promise<{ deleted: boolean; activeReel: string }> {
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
      await this.setActive(sceneDir, nextActive)
    }
    return { deleted, activeReel: nextActive }
  }
}
