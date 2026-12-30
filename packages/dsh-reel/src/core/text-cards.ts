/**
 * Text-Card Timing Sidecar Generator (P3: .srt + wk.textcards.v1 .json alongside MP4).
 *
 * Pure-Node module that resolves timed text cards from BOTH `spec.textCards[]` AND
 * `verb: "text_card"` cues, computes beat-locked timestamps, exact frame indices,
 * SubRip `.srt` timecodes, and a structured Flimmerkiste-ready JSON manifest.
 */
import {
  nz,
  round3,
  type ReelShot,
  type ReelSpec,
  type ReelTextCard,
} from '../shared/types.ts'
import { resolveShotWindow } from './camera.ts'
import { beatToSeconds } from './kinematics.ts'

export interface ResolvedTextCard {
  index: number
  id: string
  startS: number
  endS: number
  durationS: number
  startFrame: number
  endFrame: number
  startTimecode: string
  endTimecode: string
  text: string
  role: string | null
  speaker: string | null
  position: ReelTextCard['position'] | null
  style: string | null
  note: string | null
}

export interface TextCardShotTiming {
  id: string
  move: ReelShot['move']
  subject: ReelShot['subject']
  startS: number
  endS: number
  startFrame: number
  endFrame: number
  lensMm: ReelShot['lensMm'] | null
  note: string | null
}

export interface TextCardSidecarJson {
  schema: 'wk.textcards.v1'
  scene: string
  reel: string
  mp4: string | null
  srt: string | null
  fps: number
  width: number | null
  height: number | null
  durationS: number
  bpm: number | null
  safeFrame: '9:16' | 'off'
  exportedAt: string
  cardCount: number
  cards: ResolvedTextCard[]
  shots: TextCardShotTiming[]
}

/**
 * Format seconds into strict SubRip (.srt) timestamp `HH:MM:SS,mmm`.
 */
export function formatSrtTimecode(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const totalMs = Math.round(clamped * 1000)
  const ms = totalMs % 1000
  const totalS = Math.floor(totalMs / 1000)
  const sec = totalS % 60
  const totalM = Math.floor(totalS / 60)
  const min = totalM % 60
  const hr = Math.floor(totalM / 60)
  return (
    `${String(hr).padStart(2, '0')}:` +
    `${String(min).padStart(2, '0')}:` +
    `${String(sec).padStart(2, '0')},` +
    `${String(ms).padStart(3, '0')}`
  )
}

export function resolveTextCardWindow(
  card: Pick<ReelTextCard, 't' | 'beats'>,
  spec: Pick<ReelSpec, 'durationS' | 'bpm'>,
): [number, number] {
  const dur = Math.max(0.1, spec.durationS || 12)
  if (Array.isArray(card.t) && card.t.length >= 2) {
    const t0 = Number.isFinite(card.t[0]) ? Math.max(0, Math.min(dur, card.t[0])) : 0
    const t1 = Number.isFinite(card.t[1]) ? Math.max(t0, Math.min(dur, card.t[1])) : dur
    return [nz(t0), nz(t1)]
  }
  if (
    Array.isArray(card.beats) &&
    card.beats.length >= 2 &&
    typeof spec.bpm === 'number' &&
    Number.isFinite(spec.bpm) &&
    spec.bpm > 0
  ) {
    const b0 = Number.isFinite(card.beats[0]) ? Math.max(0, beatToSeconds(card.beats[0], spec.bpm)) : 0
    const b1 = Number.isFinite(card.beats[1]) ? Math.max(b0, beatToSeconds(card.beats[1], spec.bpm)) : dur
    return [nz(Math.min(dur, b0)), nz(Math.min(dur, b1))]
  }
  return [0, nz(dur)]
}

/**
 * Collect, normalize, and chronologically sort all active text cards from BOTH
 * `spec.textCards[]` and `verb: "text_card"` cues (deduplicated by id; explicit textCards win on clash).
 */
export function resolveReelTextCards(
  spec: ReelSpec,
  opts?: { fps?: number },
): ResolvedTextCard[] {
  const fps = Math.max(1, Math.min(120, Math.round(opts?.fps ?? (spec.stepFps && spec.stepFps > 0 ? spec.stepFps : 24))))
  const rawMap = new Map<string, ReelTextCard>()

  // 1. Gather verb: "text_card" cues
  for (const cue of spec.cues ?? []) {
    if (cue.muted || cue.verb !== 'text_card') continue
    const text = typeof cue.text === 'string' ? cue.text.trim() : ''
    if (!text) continue
    const tWin: [number, number] | undefined = Array.isArray(cue.t) && cue.t.length >= 2 ? [cue.t[0], cue.t[1]] : undefined
    const bWin: [number, number] | undefined =
      Array.isArray(cue.beats) && cue.beats.length >= 2 ? [cue.beats[0], cue.beats[1]] : undefined
    rawMap.set(cue.id, {
      id: cue.id,
      ...(tWin ? { t: tWin } : {}),
      ...(bWin ? { beats: bWin } : {}),
      text,
      ...(typeof cue.role === 'string' && cue.role.trim() ? { role: cue.role.trim() } : {}),
      ...(typeof cue.speaker === 'string' && cue.speaker.trim() ? { speaker: cue.speaker.trim() } : {}),
      ...(cue.position ? { position: cue.position } : {}),
      ...(typeof cue.style === 'string' && cue.style.trim() ? { style: cue.style.trim() } : {}),
      ...(typeof cue.note === 'string' && cue.note.trim() ? { note: cue.note.trim() } : {}),
    })
  }

  // 2. Gather top-level spec.textCards[] (overrides cue on matching id)
  for (const card of spec.textCards ?? []) {
    if (!card || card.muted) continue
    const text = typeof card.text === 'string' ? card.text.trim() : ''
    if (!text) continue
    rawMap.set(card.id, { ...card, text })
  }

  const resolved: Array<Omit<ResolvedTextCard, 'index'>> = []
  for (const card of rawMap.values()) {
    const [rawStart, rawEnd] = resolveTextCardWindow(card, spec)
    const startS = round3(rawStart)
    const endS = round3(Math.max(rawStart, rawEnd))
    if (endS <= startS + 1e-4) continue
    const startFrame = Math.max(0, Math.round(startS * fps))
    const endFrame = Math.max(startFrame + 1, Math.round(endS * fps))
    resolved.push({
      id: card.id,
      startS,
      endS,
      durationS: round3(endS - startS),
      startFrame,
      endFrame,
      startTimecode: formatSrtTimecode(startS),
      endTimecode: formatSrtTimecode(endS),
      text: card.text.replace(/\r\n/g, '\n'),
      role: typeof card.role === 'string' && card.role.trim() ? card.role.trim() : null,
      speaker: typeof card.speaker === 'string' && card.speaker.trim() ? card.speaker.trim() : null,
      position: card.position ?? null,
      style: typeof card.style === 'string' && card.style.trim() ? card.style.trim() : null,
      note: typeof card.note === 'string' && card.note.trim() ? card.note.trim() : null,
    })
  }

  resolved.sort((a, b) => a.startS - b.startS || a.endS - b.endS || a.id.localeCompare(b.id))
  return resolved.map((c, i) => ({ index: i + 1, ...c }))
}

/**
 * Format resolved text cards into a valid SubRip (`.srt`) UTF-8 string.
 */
export function formatTextCardsSrt(cards: readonly ResolvedTextCard[]): string {
  if (cards.length === 0) return ''
  return (
    cards
      .map(
        (c, i) =>
          `${i + 1}\n${c.startTimecode} --> ${c.endTimecode}\n${c.text}`,
      )
      .join('\n\n') + '\n'
  )
}

/**
 * Build the complete `wk.textcards.v1` JSON timing sidecar (cards + shot table + export metadata)
 * for direct zero-manual-sync handoff from Wunderkammer to Flimmerkiste.
 */
export function buildTextCardSidecarJson(
  scene: string,
  spec: ReelSpec,
  opts?: {
    fps?: number
    width?: number | null
    height?: number | null
    mp4Filename?: string | null
    srtFilename?: string | null
    exportedAt?: string
  },
): TextCardSidecarJson {
  const fps = Math.max(1, Math.min(120, Math.round(opts?.fps ?? (spec.stepFps && spec.stepFps > 0 ? spec.stepFps : 24))))
  const cards = resolveReelTextCards(spec, { fps })
  const shots: TextCardShotTiming[] = (spec.shots ?? [])
    .filter((sh) => !sh.muted)
    .map((sh) => {
      const [s0, s1] = resolveShotWindow(sh, spec)
      const startS = round3(s0)
      const endS = round3(Math.max(s0, s1))
      return {
        id: sh.id,
        move: sh.move,
        subject: sh.subject,
        startS,
        endS,
        startFrame: Math.max(0, Math.round(startS * fps)),
        endFrame: Math.max(0, Math.round(endS * fps)),
        lensMm: sh.lensMm ?? null,
        note: typeof sh.note === 'string' && sh.note.trim() ? sh.note.trim() : null,
      }
    })
    .sort((a, b) => a.startS - b.startS || a.id.localeCompare(b.id))

  return {
    schema: 'wk.textcards.v1',
    scene,
    reel: spec.name,
    mp4: opts?.mp4Filename ?? null,
    srt: cards.length > 0 ? (opts?.srtFilename ?? null) : null,
    fps,
    width: typeof opts?.width === 'number' ? opts.width : null,
    height: typeof opts?.height === 'number' ? opts.height : null,
    durationS: round3(Math.max(0.1, spec.durationS || 12)),
    bpm: typeof spec.bpm === 'number' && spec.bpm > 0 ? spec.bpm : null,
    safeFrame: spec.safeFrame === '9:16' ? '9:16' : 'off',
    exportedAt: opts?.exportedAt ?? new Date().toISOString(),
    cardCount: cards.length,
    cards,
    shots,
  }
}

/** Return active text cards at playback timestamp `tS` (for live viewport caption preview). */
export function getActiveTextCardsAt(spec: ReelSpec, tS: number): ResolvedTextCard[] {
  const cards = resolveReelTextCards(spec)
  return cards.filter((c) => tS + 1e-4 >= c.startS && tS < c.endS - 1e-4)
}
