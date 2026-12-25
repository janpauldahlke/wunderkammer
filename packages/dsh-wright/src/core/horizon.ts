/**
 * dsh-wright Production Horizon — Chat-Owned 1-inFlight / <=3-Next / Clear-Station
 * state machine with Scene Resume Pointers and `[auto]` vs `[dailies]` human-gate beats.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type BeatGate = 'auto' | 'dailies'

export interface HorizonBeat {
  id: string
  summary: string
  gate: BeatGate
}

export interface HorizonInFlight extends HorizonBeat {
  since: string
}

export interface HorizonDoneItem {
  id: string
  summary: string
  gate: BeatGate
  verify?: string
  receipt?: string
  note?: string
  at: string
}

export interface HorizonAwaitingHuman {
  beatId: string
  summary: string
  receipt?: string
  since: string
}

export interface HorizonBlocked {
  reason: string
  since: string
}

export interface ProductionHorizon {
  sessionId: string
  rev: number
  phase: string
  linkedScene: string | null
  inFlight: HorizonInFlight | null
  next: HorizonBeat[]
  done: HorizonDoneItem[]
  awaitingHuman: HorizonAwaitingHuman | null
  blocked: HorizonBlocked | null
  updatedAt: string
}

export interface SceneResumePointer {
  sceneId: string
  lastSessionId: string
  sourceRev?: number
  phase: string
  inFlightSummary: string | null
  nextCount: number
  pendingCount: number
  awaitingHuman: boolean
  updatedAt: string
}

export const MAX_HORIZON_NEXT = 3
export const MAX_HORIZON_DONE = 12
const MAX_SUMMARY_CHARS = 160
const MAX_DELTA_CHARS = 280

let tmpSeq = 0

async function atomicWrite(path: string, content: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

export function sanitizeKey(raw: string, fallback = 'default'): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96)
  return cleaned || fallback
}

function makeBeatId(summary: string, salt = ''): string {
  return `b-${createHash('sha256').update(`${summary}|${salt}`).digest('hex').slice(0, 8)}`
}

/**
 * Parse optional `[dailies]` or `[auto]` prefix from a beat string.
 * Defaults to `'auto'` when no explicit gate tag is present.
 */
export function parseBeatInput(raw: string, explicitGate?: BeatGate): HorizonBeat {
  const trimmed = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!trimmed) {
    throw new Error('dsh-wright horizon: beat summary must be non-empty')
  }
  let gate: BeatGate = explicitGate === 'dailies' || explicitGate === 'auto' ? explicitGate : 'auto'
  let summary = trimmed
  const m = /^\[(dailies|auto)\]\s*(.+)$/i.exec(trimmed)
  if (m) {
    if (!explicitGate) {
      gate = m[1].toLowerCase() === 'dailies' ? 'dailies' : 'auto'
    }
    summary = m[2].trim()
  }
  if (!summary) {
    throw new Error('dsh-wright horizon: beat summary must be non-empty after gate tag')
  }
  if (summary.length > MAX_SUMMARY_CHARS) {
    summary = `${summary.slice(0, MAX_SUMMARY_CHARS - 1)}…`
  }
  return {
    id: makeBeatId(summary, gate),
    summary,
    gate,
  }
}

export function createEmptyHorizon(sessionId: string, linkedScene: string | null = null): ProductionHorizon {
  return {
    sessionId,
    rev: 0,
    phase: '',
    linkedScene,
    inFlight: null,
    next: [],
    done: [],
    awaitingHuman: null,
    blocked: null,
    updatedAt: new Date().toISOString(),
  }
}

export function isHorizonEmpty(h: ProductionHorizon): boolean {
  return (
    !h.phase &&
    !h.inFlight &&
    h.next.length === 0 &&
    h.done.length === 0 &&
    !h.awaitingHuman &&
    !h.blocked
  )
}

export function hasPendingWork(h: ProductionHorizon): boolean {
  return Boolean(h.inFlight || h.next.length > 0 || h.awaitingHuman)
}

/**
 * Render compact <= 280-char (~60 tok) KV-cache-safe tail-delta line for `agent/pre-step`.
 * Returns `''` when the chat has no active horizon (zero prompt tokens on clean-slate chats).
 */
export function renderHorizonDelta(h: ProductionHorizon, activeScene?: string | null): string {
  if (isHorizonEmpty(h)) return ''
  const parts: string[] = ['[WRIGHT · HORIZON]']
  if (h.phase) parts.push(`Phase: ${h.phase}`)
  if (h.linkedScene && activeScene && h.linkedScene !== activeScene) {
    parts.push(`Scene: ${h.linkedScene} (stage=${activeScene})`)
  } else if (h.linkedScene) {
    parts.push(`Scene: ${h.linkedScene}`)
  }
  if (h.awaitingHuman) {
    parts.push(`DAILIES GATE: awaiting human review on "${h.awaitingHuman.summary}"`)
  } else if (h.inFlight) {
    parts.push(`InFlight[${h.inFlight.gate}]: ${h.inFlight.summary}`)
  }
  if (h.next.length > 0) {
    const nextStr = h.next.map((b, i) => `${i + 1}.[${b.gate}] ${b.summary}`).join(' ')
    parts.push(`Next: ${nextStr}`)
  }
  if (h.blocked) {
    parts.push(`BLOCKED: ${h.blocked.reason}`)
  }
  const line = parts.join(' | ')
  return line.length > MAX_DELTA_CHARS ? `${line.slice(0, MAX_DELTA_CHARS - 1)}…` : line
}

export class HorizonStore {
  readonly rootDir: string
  private writeChain: Promise<void> = Promise.resolve()
  private cache = new Map<string, ProductionHorizon>()

  constructor(rootDir: string) {
    this.rootDir = rootDir
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.writeChain
    let release!: () => void
    this.writeChain = new Promise<void>((resolve) => {
      release = resolve
    })
    return prev.then(fn).finally(release)
  }

  private horizonDir(): string {
    return join(this.rootDir, 'horizons')
  }

  private sceneDir(): string {
    return join(this.rootDir, 'scenes')
  }

  private horizonPath(sessionId: string): string {
    return join(this.horizonDir(), `${sanitizeKey(sessionId, 'default')}.json`)
  }

  private scenePath(sceneId: string): string {
    return join(this.sceneDir(), `${sanitizeKey(sceneId, 'current')}.json`)
  }

  getCached(sessionId: string): ProductionHorizon | null {
    return this.cache.get(sanitizeKey(sessionId, 'default')) ?? null
  }

  async read(sessionId: string): Promise<ProductionHorizon> {
    const key = sanitizeKey(sessionId, 'default')
    try {
      const raw = await readFile(this.horizonPath(key), 'utf8')
      const parsed = JSON.parse(raw) as Partial<ProductionHorizon>
      const h: ProductionHorizon = {
        ...createEmptyHorizon(sessionId),
        ...parsed,
        sessionId: parsed.sessionId || sessionId,
        next: Array.isArray(parsed.next) ? parsed.next.slice(0, MAX_HORIZON_NEXT) : [],
        done: Array.isArray(parsed.done) ? parsed.done.slice(0, MAX_HORIZON_DONE) : [],
      }
      this.cache.set(key, h)
      return h
    } catch {
      const empty = createEmptyHorizon(sessionId)
      this.cache.set(key, empty)
      return empty
    }
  }

  async readSceneResume(sceneId: string | null | undefined, currentSessionId?: string): Promise<SceneResumePointer | null> {
    if (!sceneId || !sceneId.trim()) return null
    try {
      const raw = await readFile(this.scenePath(sceneId), 'utf8')
      const ptr = JSON.parse(raw) as SceneResumePointer
      if (!ptr || typeof ptr.lastSessionId !== 'string') return null
      if (ptr.pendingCount <= 0 && !ptr.awaitingHuman) return null
      if (currentSessionId && sanitizeKey(ptr.lastSessionId) === sanitizeKey(currentSessionId)) {
        return null
      }
      // Verify the referenced session is still linked to this scene and has pending work
      const source = await this.read(ptr.lastSessionId)
      if (source.linkedScene !== sceneId || !hasPendingWork(source)) {
        return null
      }
      return ptr
    } catch {
      return null
    }
  }

  private async clearScenePointerIfOwned(sceneId: string, ownerKey: string, maxRev?: number): Promise<void> {
    try {
      const raw = await readFile(this.scenePath(sceneId), 'utf8')
      const existing = JSON.parse(raw) as SceneResumePointer
      const sameOwner = sanitizeKey(existing?.lastSessionId) === ownerKey
      const revOk =
        maxRev === undefined ||
        typeof existing?.sourceRev !== 'number' ||
        existing.sourceRev <= maxRev
      if (sameOwner && revOk) {
        await rm(this.scenePath(sceneId), { force: true })
      }
    } catch {
      /* no existing pointer */
    }
  }

  private async persist(h: ProductionHorizon, prevLinkedScene?: string | null): Promise<ProductionHorizon> {
    const key = sanitizeKey(h.sessionId, 'default')
    await mkdir(this.horizonDir(), { recursive: true })
    await atomicWrite(this.horizonPath(key), JSON.stringify(h, null, 2))
    this.cache.set(key, h)

    // If this session moved away from a previous scene, release the old pointer only if still owned by us
    if (prevLinkedScene && prevLinkedScene !== h.linkedScene) {
      await this.clearScenePointerIfOwned(prevLinkedScene, key, h.rev)
    }

    if (h.linkedScene) {
      await mkdir(this.sceneDir(), { recursive: true })
      const pendingCount = (h.inFlight ? 1 : 0) + h.next.length
      if (pendingCount > 0 || h.awaitingHuman) {
        const ptr: SceneResumePointer = {
          sceneId: h.linkedScene,
          lastSessionId: h.sessionId,
          sourceRev: h.rev,
          phase: h.phase,
          inFlightSummary: h.inFlight?.summary ?? null,
          nextCount: h.next.length,
          pendingCount,
          awaitingHuman: Boolean(h.awaitingHuman),
          updatedAt: h.updatedAt,
        }
        await atomicWrite(this.scenePath(h.linkedScene), JSON.stringify(ptr, null, 2))
      } else {
        await this.clearScenePointerIfOwned(h.linkedScene, key, h.rev)
      }
    }
    return h
  }

  async plan(
    sessionId: string,
    opts: { phase?: string; next?: string[]; sceneId?: string | null },
  ): Promise<ProductionHorizon> {
    return this.withLock(async () => {
      const cur = await this.read(sessionId)
      let nextBeats = cur.next
      if (opts.next !== undefined) {
        if (!Array.isArray(opts.next)) {
          throw new Error('dsh-wright horizon: next must be an array of 0-3 beat strings')
        }
        if (opts.next.length > MAX_HORIZON_NEXT) {
          throw new Error(
            `dsh-wright horizon: next is capped at ${MAX_HORIZON_NEXT} beats (got ${opts.next.length}) — keep plans tight and rotating`,
          )
        }
        nextBeats = opts.next.map((raw) => parseBeatInput(raw))
      }
      const phase = typeof opts.phase === 'string' ? opts.phase.trim().slice(0, 48) : cur.phase
      const updated: ProductionHorizon = {
        ...cur,
        rev: cur.rev + 1,
        phase,
        linkedScene: opts.sceneId !== undefined ? opts.sceneId : cur.linkedScene,
        next: nextBeats,
        updatedAt: new Date().toISOString(),
      }
      return this.persist(updated, cur.linkedScene)
    })
  }

  async start(
    sessionId: string,
    opts: { summary?: string; gate?: BeatGate; sceneId?: string | null; humanApproved?: boolean },
  ): Promise<ProductionHorizon> {
    return this.withLock(async () => {
      const cur = await this.read(sessionId)
      if (cur.awaitingHuman && !opts.humanApproved) {
        throw new Error(
          `dsh-wright horizon: dailies gate is active on "${cur.awaitingHuman.summary}" — present the live 60 FPS stage to the human for eyes-on feedback first, or pass humanApproved=true after they approve`,
        )
      }
      let beat: HorizonBeat
      let remainingNext = [...cur.next]
      const rawSummary = typeof opts.summary === 'string' ? opts.summary.trim() : ''
      if (rawSummary) {
        beat = parseBeatInput(rawSummary, opts.gate)
        if (remainingNext.length > 0) {
          const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
          const targetNorm = norm(beat.summary)
          const targetWords = new Set(targetNorm.split(' ').filter((w) => w.length >= 3))
          // Exact match anywhere in next[] first
          const exactIdx = remainingNext.findIndex((b) => norm(b.summary) === targetNorm)
          if (exactIdx >= 0) {
            remainingNext.splice(exactIdx, 1)
          } else {
            // Prefix or high word-overlap match against next[0] (avoids stale next[0] when agent expands a queued beat)
            const headNorm = norm(remainingNext[0]!.summary)
            const headWords = headNorm.split(' ').filter((w) => w.length >= 3)
            const overlap =
              headWords.length > 0
                ? headWords.filter((w) => targetWords.has(w)).length / headWords.length
                : 0
            if (
              (headNorm.length >= 8 && (targetNorm.startsWith(headNorm) || headNorm.startsWith(targetNorm))) ||
              overlap >= 0.65
            ) {
              remainingNext = remainingNext.slice(1)
            }
          }
        }
      } else if (remainingNext.length > 0) {
        beat = remainingNext.shift()!
        if (opts.gate) beat = { ...beat, gate: opts.gate }
      } else {
        throw new Error('dsh-wright horizon: provide a non-empty summary or queue beats via op="plan" first')
      }

      const now = new Date().toISOString()
      const updated: ProductionHorizon = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: opts.sceneId !== undefined ? opts.sceneId : cur.linkedScene,
        inFlight: { ...beat, since: now },
        next: remainingNext,
        awaitingHuman: null,
        blocked: null,
        updatedAt: now,
      }
      return this.persist(updated, cur.linkedScene)
    })
  }

  async done(
    sessionId: string,
    opts: { summary?: string; gate?: BeatGate; verify?: string; receipt?: string; sceneId?: string | null },
  ): Promise<{ horizon: ProductionHorizon; item: HorizonDoneItem; handoffRequired: boolean }> {
    return this.withLock(async () => {
      const cur = await this.read(sessionId)
      const now = new Date().toISOString()
      let beat: HorizonBeat
      if (typeof opts.summary === 'string' && opts.summary.trim()) {
        beat = parseBeatInput(opts.summary, opts.gate ?? cur.inFlight?.gate)
      } else if (cur.inFlight) {
        beat = {
          id: cur.inFlight.id,
          summary: cur.inFlight.summary,
          gate: opts.gate ?? cur.inFlight.gate,
        }
      } else {
        throw new Error('dsh-wright horizon: no in-flight beat to complete (pass summary or call op="start" first)')
      }

      const item: HorizonDoneItem = {
        id: beat.id,
        summary: beat.summary,
        gate: beat.gate,
        ...(typeof opts.verify === 'string' && opts.verify.trim() ? { verify: opts.verify.trim().slice(0, 200) } : {}),
        ...(typeof opts.receipt === 'string' && opts.receipt.trim() ? { receipt: opts.receipt.trim().slice(0, 200) } : {}),
        at: now,
      }

      const handoffRequired = beat.gate === 'dailies'
      const updated: ProductionHorizon = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: opts.sceneId !== undefined ? opts.sceneId : cur.linkedScene,
        inFlight: null,
        done: [item, ...cur.done].slice(0, MAX_HORIZON_DONE),
        awaitingHuman: handoffRequired
          ? {
              beatId: item.id,
              summary: item.summary,
              ...(item.receipt ? { receipt: item.receipt } : {}),
              since: now,
            }
          : cur.awaitingHuman,
        updatedAt: now,
      }
      const saved = await this.persist(updated, cur.linkedScene)
      return { horizon: saved, item, handoffRequired }
    })
  }

  async approveDailies(
    sessionId: string,
    opts: { note?: string; sceneId?: string | null } = {},
  ): Promise<ProductionHorizon> {
    return this.withLock(async () => {
      const cur = await this.read(sessionId)
      const now = new Date().toISOString()
      const done = [...cur.done]
      const trimmedNote = typeof opts.note === 'string' ? opts.note.trim().slice(0, 200) : ''
      if (trimmedNote && done.length > 0) {
        done[0] = { ...done[0], note: trimmedNote }
      }
      const updated: ProductionHorizon = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: opts.sceneId !== undefined ? opts.sceneId : cur.linkedScene,
        done,
        awaitingHuman: null,
        updatedAt: now,
      }
      return this.persist(updated, cur.linkedScene)
    })
  }

  async block(sessionId: string, reason: string, sceneId?: string | null): Promise<ProductionHorizon> {
    const clean = String(reason ?? '').trim().slice(0, 200)
    if (!clean) throw new Error('dsh-wright horizon: block reason must be non-empty')
    return this.withLock(async () => {
      const cur = await this.read(sessionId)
      const now = new Date().toISOString()
      const updated: ProductionHorizon = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: sceneId !== undefined ? sceneId : cur.linkedScene,
        blocked: { reason: clean, since: now },
        updatedAt: now,
      }
      return this.persist(updated, cur.linkedScene)
    })
  }

  async unblock(sessionId: string, sceneId?: string | null): Promise<ProductionHorizon> {
    return this.withLock(async () => {
      const cur = await this.read(sessionId)
      const updated: ProductionHorizon = {
        ...cur,
        rev: cur.rev + 1,
        linkedScene: sceneId !== undefined ? sceneId : cur.linkedScene,
        blocked: null,
        updatedAt: new Date().toISOString(),
      }
      return this.persist(updated, cur.linkedScene)
    })
  }

  /**
   * Adopt unfinished beats from the scene's last active chat into `targetSessionId`.
   * Verifies `source.linkedScene === sceneId` and refuses to overwrite a non-empty
   * target horizon unless `opts.force === true`.
   */
  async resumeFromScene(
    targetSessionId: string,
    sceneId: string,
    opts?: { force?: boolean },
  ): Promise<{ horizon: ProductionHorizon; resumedFromSessionId: string } | null> {
    return this.withLock(async () => {
      if (!sceneId || !sceneId.trim()) return null
      let ptr: SceneResumePointer | null = null
      try {
        const raw = await readFile(this.scenePath(sceneId), 'utf8')
        ptr = JSON.parse(raw) as SceneResumePointer
      } catch {
        return null
      }
      if (!ptr || typeof ptr.lastSessionId !== 'string') return null
      if (ptr.pendingCount <= 0 && !ptr.awaitingHuman) return null
      if (sanitizeKey(ptr.lastSessionId) === sanitizeKey(targetSessionId)) return null

      const source = await this.read(ptr.lastSessionId)
      if (source.linkedScene !== sceneId) {
        throw new Error(
          `dsh-wright horizon: scene "${sceneId}" pointer references session "${ptr.lastSessionId}", which is now linked to "${source.linkedScene ?? '(none)'}" — refusing mismatched resume`,
        )
      }
      if (!hasPendingWork(source)) return null

      const cur = await this.read(targetSessionId)
      if (!isHorizonEmpty(cur) && opts?.force !== true) {
        throw new Error(
          `dsh-wright horizon: target session "${targetSessionId}" already has an active horizon — clear it or pass force: true to overwrite`,
        )
      }

      const now = new Date().toISOString()
      const adopted: ProductionHorizon = {
        sessionId: targetSessionId,
        rev: cur.rev + 1,
        phase: source.phase || cur.phase,
        linkedScene: sceneId,
        inFlight: source.inFlight,
        next: source.next.slice(0, MAX_HORIZON_NEXT),
        done: source.done.slice(0, 5),
        awaitingHuman: source.awaitingHuman,
        blocked: source.blocked,
        updatedAt: now,
      }
      const saved = await this.persist(adopted, cur.linkedScene)
      return { horizon: saved, resumedFromSessionId: ptr.lastSessionId }
    })
  }

  async clear(sessionId: string, sceneId?: string | null): Promise<ProductionHorizon> {
    return this.withLock(async () => {
      const cur = await this.read(sessionId)
      const empty: ProductionHorizon = {
        ...createEmptyHorizon(sessionId, sceneId !== undefined ? sceneId : cur.linkedScene),
        rev: cur.rev + 1,
        updatedAt: new Date().toISOString(),
      }
      return this.persist(empty, cur.linkedScene)
    })
  }
}
