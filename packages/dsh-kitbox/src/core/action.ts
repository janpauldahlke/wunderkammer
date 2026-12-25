/**
 * Sealed Motion Clip Contract (`wk.action.v1`) & Fail-Safe Deterministic Importer.
 *
 * Design laws:
 * - Zero LLM token cost: external pose tracks (CSV / pose_frame JSON / wk.action.v1)
 *   are cleaned, decimated, rig-bound, and sealed deterministically on the host.
 * - Three orthogonal SHA-256 hashes prevent silent drift & shadow staleness:
 *     1. `sourceSha256`: raw input provenance + deduplication.
 *     2. `rigFingerprint`: canonical hash of target rig's joint topology + axes + limits.
 *     3. `clipSha256`: immutable seal over normalized channels + schema + rigFingerprint.
 * - Fail-safe boundary: `importMotionTrack()` NEVER throws; every parse/filter/bind/seal
 *   issue returns a structured receipt so bad uploads never crash the studio host.
 */
import { createHash } from 'node:crypto'

export const ACTION_SCHEMA_VERSION = 'wk.action.v1' as const

export type ActionChannelKey = [number, number]

export interface ActionSegment {
  label: string
  startS: number
  endS: number
}

export interface ActionClipEnvelope {
  schema: typeof ACTION_SCHEMA_VERSION
  slug: string
  rigFamily: string
  rigFingerprint: string | null
  sourceSha256: string
  clipSha256: string
  durationS: number
  sampleHz: number | null
  channelCount: number
  keyframeCount: number
  channels: Record<string, ActionChannelKey[]>
  roles?: Record<string, string>
  segments?: ActionSegment[]
  tags: string[]
  notes?: string
  createdAt: string
  updatedAt: string
}

export interface ActionClipSummary {
  slug: string
  schema: typeof ACTION_SCHEMA_VERSION
  rigFamily: string
  rigFingerprint: string | null
  sourceSha256: string
  clipSha256: string
  durationS: number
  sampleHz: number | null
  channelCount: number
  keyframeCount: number
  channelNames: string[]
  segments?: ActionSegment[]
  tags: string[]
  notes?: string
  createdAt: string
  updatedAt: string
}

export interface RigJointSignature {
  name: string
  parentPath?: string | null
  axisVec?: [number, number, number] | null
  range?: [number, number] | null
}

export interface ImportActionStats {
  format: 'csv' | 'wk.action.v1' | 'pose_frame'
  rawRows: number
  rawDurationS: number
  trimmedLeadingS: number
  trimmedTrailingS: number
  spikesClamped: number
  rawKeys: number
  keptKeys: number
  compressionPct: number
  mappedChannels: number
  droppedChannels: string[]
}

export interface ImportActionReceipt {
  ok: boolean
  stage: 'parse' | 'filter' | 'rig_bind' | 'seal'
  clip?: ActionClipEnvelope
  summary?: ActionClipSummary
  stats?: ImportActionStats
  warnings: string[]
  errors: string[]
}

export interface ImportMotionTrackInput {
  slug: string
  /** Raw UTF-8 CSV or JSON payload. */
  data: string
  /** Format hint ('auto' detects JSON vs CSV cleanly). */
  format?: 'auto' | 'csv' | 'json'
  /** Rig family label, e.g. 'puppenspiel_cast' or 'doll_v0_human_31dof'. */
  rigFamily?: string
  /** Optional canonical rig fingerprint hash (from computeRigFingerprint). */
  rigFingerprint?: string | null
  /** Optional fallback FPS when CSV has a `frame` column instead of `t`/`time_s`. */
  fps?: number
  /** Trim dead leading/trailing flat spans (default true). */
  trimIdle?: boolean
  /** Deg threshold below which a frame is considered flat/idle for leading/trailing trim (default 0.5°). */
  idleEpsDeg?: number
  /** Single-frame jump spike filter threshold in deg (default 45°; 0 disables). */
  maxSpikeDeg?: number
  /** Ramer-Douglas-Peucker decimation tolerance in deg (default 1.0°; 0 keeps all keys). */
  epsilonDeg?: number
  /** Optional explicit joint rename map (`sourceColumn -> targetJointName`). */
  jointMap?: Record<string, string>
  /** Optional allowlist of target rig joint names; unmapped columns are reported in droppedChannels. */
  allowedJoints?: string[]
  /** Optional semantic joint roles (`jointName -> role`). */
  roles?: Record<string, string>
  /** Optional named stance/phase segments. */
  segments?: ActionSegment[]
  tags?: string[]
  notes?: string
}

const SLUG_RE = /^[a-z][a-z0-9_-]{0,63}$/
const MAX_IMPORT_BYTES = 25 * 1024 * 1024
const MAX_IMPORT_ROWS = 120_000
const MAX_CHANNELS = 256

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function roundMs(tS: number): number {
  const v = Math.round(tS * 1000) / 1000
  return v === 0 ? 0 : v
}

function roundDeg(deg: number): number {
  const v = Math.round(deg * 10) / 10
  return v === 0 ? 0 : v
}

function quantizeAxis(v?: [number, number, number] | null): [number, number, number] | null {
  if (!v || v.length !== 3) return null
  const len = Math.hypot(v[0], v[1], v[2])
  if (!Number.isFinite(len) || len < 1e-6) return null
  return [
    Math.round((v[0] / len) * 100) / 100,
    Math.round((v[1] / len) * 100) / 100,
    Math.round((v[2] / len) * 100) / 100,
  ]
}

/**
 * Deterministic SHA-256 rig fingerprint over sorted joint topology + quantized axes + limits.
 * Identical rigs across scenes/revs produce the exact same fingerprint.
 */
export function computeRigFingerprint(joints: RigJointSignature[]): string {
  const canonical = [...joints]
    .filter((j) => typeof j.name === 'string' && j.name.trim().length > 0)
    .map((j) => ({
      name: j.name.trim(),
      parent: j.parentPath ? j.parentPath.trim() : null,
      axis: quantizeAxis(j.axisVec),
      range:
        j.range && j.range.length === 2 && Number.isFinite(j.range[0]) && Number.isFinite(j.range[1])
          ? [roundDeg(j.range[0]), roundDeg(j.range[1])]
          : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return sha256Hex(JSON.stringify(canonical))
}

/** Canonicalize channels (sorted keys, rounded [ms, 0.1°]) for deterministic sealing. */
export function canonicalizeChannels(
  channels: Record<string, ActionChannelKey[]>,
): Record<string, ActionChannelKey[]> {
  const out: Record<string, ActionChannelKey[]> = {}
  for (const name of Object.keys(channels).sort()) {
    const keys = channels[name]
    if (!Array.isArray(keys) || keys.length === 0) continue
    const clean: ActionChannelKey[] = []
    for (const pair of keys) {
      if (!Array.isArray(pair) || pair.length < 2) continue
      const t = Number(pair[0])
      const d = Number(pair[1])
      if (!Number.isFinite(t) || !Number.isFinite(d)) continue
      clean.push([roundMs(Math.max(0, t)), roundDeg(d)])
    }
    clean.sort((a, b) => a[0] - b[0])
    // Deduplicate identical timestamps (keep latest value)
    const deduped: ActionChannelKey[] = []
    for (const k of clean) {
      if (deduped.length > 0 && deduped[deduped.length - 1]![0] === k[0]) {
        deduped[deduped.length - 1] = k
      } else {
        deduped.push(k)
      }
    }
    if (deduped.length > 0) out[name] = deduped
  }
  return out
}

/** Compute canonical duration (s) directly from canonicalized channel keyframes. */
export function computeCanonicalDurationS(channels: Record<string, ActionChannelKey[]>): number {
  let maxT = 0
  for (const keys of Object.values(channels)) {
    if (keys.length > 0) {
      const lastT = keys[keys.length - 1]![0]
      if (lastT > maxT) maxT = lastT
    }
  }
  return roundMs(Math.max(0.1, maxT))
}

/** Compute the immutable `clipSha256` seal over the canonical clip payload (including `durationS`). */
export function computeClipSeal(payload: {
  schema: typeof ACTION_SCHEMA_VERSION
  rigFamily: string
  rigFingerprint: string | null
  channels: Record<string, ActionChannelKey[]>
  durationS?: number
  roles?: Record<string, string>
}): string {
  const sortedRoles = payload.roles
    ? Object.fromEntries(
        Object.entries(payload.roles)
          .filter(([k, v]) => k.trim() && typeof v === 'string' && v.trim())
          .sort(([a], [b]) => a.localeCompare(b)),
      )
    : undefined
  const canonicalChannels = canonicalizeChannels(payload.channels)
  const durationS =
    typeof payload.durationS === 'number' && Number.isFinite(payload.durationS)
      ? roundMs(payload.durationS)
      : computeCanonicalDurationS(canonicalChannels)
  const body = {
    schema: payload.schema,
    rigFamily: payload.rigFamily.trim() || 'generic',
    rigFingerprint: payload.rigFingerprint ? payload.rigFingerprint.trim().toLowerCase() : null,
    durationS,
    channels: canonicalChannels,
    ...(sortedRoles && Object.keys(sortedRoles).length > 0 ? { roles: sortedRoles } : {}),
  }
  return sha256Hex(JSON.stringify(body))
}

/** Verify a sealed clip envelope's integrity and canonical duration consistency in <1 ms. */
export function verifyClipSeal(clip: ActionClipEnvelope): { ok: boolean; expected: string; actual: string } {
  const canonicalChannels = canonicalizeChannels(clip.channels)
  const canonicalDurationS = computeCanonicalDurationS(canonicalChannels)
  const expected = computeClipSeal({
    schema: clip.schema,
    rigFamily: clip.rigFamily,
    rigFingerprint: clip.rigFingerprint,
    durationS: canonicalDurationS,
    channels: canonicalChannels,
    roles: clip.roles,
  })
  const actual = typeof clip.clipSha256 === 'string' ? clip.clipSha256.trim().toLowerCase() : ''
  const durationOk =
    typeof clip.durationS === 'number' &&
    Number.isFinite(clip.durationS) &&
    Math.abs(roundMs(clip.durationS) - canonicalDurationS) <= 1e-3
  return { ok: durationOk && expected === actual, expected, actual }
}

export function summarizeActionClip(clip: ActionClipEnvelope): ActionClipSummary {
  const channelNames = Object.keys(clip.channels).sort()
  return {
    slug: clip.slug,
    schema: clip.schema,
    rigFamily: clip.rigFamily,
    rigFingerprint: clip.rigFingerprint,
    sourceSha256: clip.sourceSha256,
    clipSha256: clip.clipSha256,
    durationS: clip.durationS,
    sampleHz: clip.sampleHz,
    channelCount: channelNames.length,
    keyframeCount: clip.keyframeCount,
    channelNames,
    ...(clip.segments && clip.segments.length > 0 ? { segments: clip.segments } : {}),
    tags: clip.tags,
    ...(clip.notes ? { notes: clip.notes } : {}),
    createdAt: clip.createdAt,
    updatedAt: clip.updatedAt,
  }
}

/** Remove isolated single-frame spikes where a sample jumps wildly away from both neighbors. */
function clampIsolatedSpikes(
  keys: ActionChannelKey[],
  maxSpikeDeg: number,
): { keys: ActionChannelKey[]; clamped: number } {
  if (keys.length < 3 || maxSpikeDeg <= 0) return { keys, clamped: 0 }
  const out: ActionChannelKey[] = keys.map((k) => [k[0], k[1]])
  let clamped = 0
  for (let i = 1; i < out.length - 1; i++) {
    const prev = out[i - 1]![1]
    const cur = out[i]![1]
    const next = out[i + 1]![1]
    const dPrev = Math.abs(cur - prev)
    const dNext = Math.abs(cur - next)
    const dNeighbors = Math.abs(next - prev)
    if (dPrev > maxSpikeDeg && dNext > maxSpikeDeg && dNeighbors < maxSpikeDeg * 0.65) {
      out[i]![1] = roundDeg((prev + next) / 2)
      clamped++
    }
  }
  return { keys: out, clamped }
}

/** Ramer-Douglas-Peucker piecewise-linear keyframe decimation bounded by `epsilonDeg`. */
function decimateChannelRdp(keys: ActionChannelKey[], epsilonDeg: number): ActionChannelKey[] {
  if (keys.length <= 2 || epsilonDeg <= 0) return keys
  const keep = new Uint8Array(keys.length)
  keep[0] = 1
  keep[keys.length - 1] = 1

  const stack: Array<[number, number]> = [[0, keys.length - 1]]
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!
    if (hi - lo <= 1) continue
    const t0 = keys[lo]![0]
    const v0 = keys[lo]![1]
    const t1 = keys[hi]![0]
    const v1 = keys[hi]![1]
    const dt = Math.max(1e-9, t1 - t0)

    let maxErr = -1
    let maxIdx = -1
    for (let i = lo + 1; i < hi; i++) {
      const u = (keys[i]![0] - t0) / dt
      const interp = v0 + (v1 - v0) * u
      const err = Math.abs(keys[i]![1] - interp)
      if (err > maxErr) {
        maxErr = err
        maxIdx = i
      }
    }
    if (maxErr > epsilonDeg && maxIdx > lo && maxIdx < hi) {
      keep[maxIdx] = 1
      stack.push([lo, maxIdx], [maxIdx, hi])
    }
  }

  const out: ActionChannelKey[] = []
  for (let i = 0; i < keys.length; i++) {
    if (keep[i]) out.push(keys[i]!)
  }
  // Collapse completely constant channels to 1 or 2 keys cleanly
  if (out.length === 2 && Math.abs(out[0]![1] - out[1]![1]) <= 0.05) {
    return [out[0]!, out[1]!]
  }
  return out
}

interface ParsedRawTrack {
  format: 'csv' | 'wk.action.v1' | 'pose_frame'
  channels: Record<string, ActionChannelKey[]>
  rawRows: number
  sampleHz: number | null
  rigFamily?: string
  rigFingerprint?: string | null
  roles?: Record<string, string>
  segments?: ActionSegment[]
  warnings: string[]
}

function parseCsvTrack(raw: string, fallbackFps: number): { ok: true; track: ParsedRawTrack } | { ok: false; error: string } {
  const lines = raw.split(/\r?\n/)
  let headerLine = ''
  let headerIdx = -1
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    headerLine = trimmed
    headerIdx = i
    break
  }
  if (!headerLine || headerIdx < 0) {
    return { ok: false, error: 'CSV payload has no header row' }
  }

  const sep = headerLine.includes(';') && !headerLine.includes(',') ? ';' : headerLine.includes('\t') && !headerLine.includes(',') ? '\t' : ','
  const cols = headerLine.split(sep).map((c) => c.trim().replace(/^["']|["']$/g, ''))
  const timeIdx = cols.findIndex((c) => /^(t|t_s|time|time_s|sec|seconds|timestamp|frame|frame_idx)$/i.test(c))
  if (timeIdx < 0) {
    return {
      ok: false,
      error: `CSV header missing time column (expected t, time, time_s, seconds, or frame; got: ${cols.slice(0, 8).join(', ')})`,
    }
  }
  const isFrameCol = /^frame(_idx)?$/i.test(cols[timeIdx]!)
  const jointCols: Array<{ idx: number; name: string }> = []
  const seenCols = new Set<string>()
  for (let i = 0; i < cols.length; i++) {
    if (i === timeIdx) continue
    const name = cols[i]!
    if (!name || /^(confidence|conf|score|visibility|vis|label|segment|notes?)$/i.test(name)) continue
    if (seenCols.has(name)) {
      return { ok: false, error: `CSV header contains duplicate joint column "${name}"` }
    }
    seenCols.add(name)
    jointCols.push({ idx: i, name })
  }
  if (jointCols.length === 0) {
    return { ok: false, error: 'CSV header contains no joint angle columns' }
  }
  if (jointCols.length > MAX_CHANNELS) {
    return { ok: false, error: `CSV has ${jointCols.length} joint columns (max ${MAX_CHANNELS})` }
  }

  const channels: Record<string, ActionChannelKey[]> = {}
  for (const jc of jointCols) channels[jc.name] = []

  const warnings: string[] = []
  let rawRows = 0
  let badCells = 0
  const times: number[] = []

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    rawRows++
    if (rawRows > MAX_IMPORT_ROWS) {
      return { ok: false, error: `CSV exceeds max ${MAX_IMPORT_ROWS} rows — downsample or split the clip first` }
    }
    const cells = trimmed.split(sep)
    const rawTStr = (cells[timeIdx] ?? '').trim()
    if (!rawTStr) {
      return { ok: false, error: `CSV row ${i + 1} has blank timestamp` }
    }
    const rawT = Number(rawTStr)
    if (!Number.isFinite(rawT)) {
      return { ok: false, error: `CSV row ${i + 1} has non-finite timestamp ${JSON.stringify(rawTStr)}` }
    }
    const tS = isFrameCol ? rawT / Math.max(1, fallbackFps) : rawT
    if (tS < 0) {
      return { ok: false, error: `CSV row ${i + 1} has negative timestamp ${rawTStr}` }
    }
    times.push(tS)
    for (const jc of jointCols) {
      const rawV = (cells[jc.idx] ?? '').trim()
      if (!rawV) continue
      const v = Number(rawV)
      if (!Number.isFinite(v)) {
        badCells++
        continue
      }
      channels[jc.name]!.push([tS, v])
    }
  }

  if (rawRows === 0 || times.length === 0) {
    return { ok: false, error: 'CSV contains no valid numeric pose rows' }
  }
  if (badCells > 0) {
    warnings.push(`Skipped ${badCells} non-numeric/NaN CSV cell(s) cleanly`)
  }

  let sampleHz: number | null = null
  if (times.length >= 2) {
    const dt = (times[times.length - 1]! - times[0]!) / (times.length - 1)
    if (dt > 1e-4) sampleHz = Math.round((1 / dt) * 10) / 10
  }

  return {
    ok: true,
    track: { format: 'csv', channels, rawRows, sampleHz, warnings },
  }
}

function parseJsonTrack(raw: string): { ok: true; track: ParsedRawTrack } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { ok: false, error: `invalid JSON: ${err instanceof Error ? err.message : String(err)}` }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'JSON motion track must be an object or array of frames' }
  }
  const obj = parsed as Record<string, unknown>

  // Case 1: Native wk.action.v1 envelope
  if (obj.schema === ACTION_SCHEMA_VERSION && obj.channels && typeof obj.channels === 'object') {
    const rawCh = obj.channels as Record<string, unknown>
    const channels: Record<string, ActionChannelKey[]> = {}
    let rawRows = 0
    for (const [k, v] of Object.entries(rawCh)) {
      if (!Array.isArray(v)) continue
      const keys: ActionChannelKey[] = []
      for (const pair of v) {
        if (Array.isArray(pair) && pair.length >= 2) {
          const t = Number(pair[0])
          const d = Number(pair[1])
          if (Number.isFinite(t) && Number.isFinite(d)) keys.push([t, d])
        }
      }
      if (keys.length > 0) {
        channels[k] = keys
        rawRows = Math.max(rawRows, keys.length)
      }
    }
    if (Object.keys(channels).length === 0) {
      return { ok: false, error: 'wk.action.v1 envelope has no valid numeric channels' }
    }
    const warnings: string[] = []
    if (typeof obj.clipSha256 === 'string' && obj.clipSha256.trim()) {
      const check = verifyClipSeal(obj as unknown as ActionClipEnvelope)
      if (!check.ok) {
        warnings.push(`Incoming wk.action.v1 clipSha256 mismatch (re-sealing normalized clip)`)
      }
    }
    return {
      ok: true,
      track: {
        format: 'wk.action.v1',
        channels,
        rawRows,
        sampleHz: typeof obj.sampleHz === 'number' && Number.isFinite(obj.sampleHz) ? obj.sampleHz : null,
        rigFamily: typeof obj.rigFamily === 'string' ? obj.rigFamily : undefined,
        rigFingerprint: typeof obj.rigFingerprint === 'string' ? obj.rigFingerprint : null,
        roles: obj.roles && typeof obj.roles === 'object' ? (obj.roles as Record<string, string>) : undefined,
        segments: Array.isArray(obj.segments) ? (obj.segments as ActionSegment[]) : undefined,
        warnings,
      },
    }
  }

  // Case 2: pose_frame JSON ({ frames: [{ t, joints: {...} }] } OR { cues: [{ frames: [...] }] } OR bare array)
  let frameList: unknown[] | null = null
  if (Array.isArray(parsed)) {
    frameList = parsed
  } else if (Array.isArray(obj.frames)) {
    frameList = obj.frames
  } else if (Array.isArray(obj.cues)) {
    const firstWithFrames = (obj.cues as Array<Record<string, unknown>>).find((c) => Array.isArray(c?.frames))
    if (firstWithFrames && Array.isArray(firstWithFrames.frames)) {
      frameList = firstWithFrames.frames
    }
  }

  if (!frameList || frameList.length === 0) {
    return {
      ok: false,
      error: 'Unrecognized JSON motion format (expected wk.action.v1 {schema, channels}, {frames: [{t, joints}]}, or {cues: [{frames}]})',
    }
  }
  if (frameList.length > MAX_IMPORT_ROWS) {
    return { ok: false, error: `JSON track has ${frameList.length} frames (max ${MAX_IMPORT_ROWS})` }
  }

  const channels: Record<string, ActionChannelKey[]> = {}
  const warnings: string[] = []
  const times: number[] = []
  let skippedFrames = 0

  for (const item of frameList) {
    if (!item || typeof item !== 'object') {
      skippedFrames++
      continue
    }
    const f = item as Record<string, unknown>
    const t = Number(f.t ?? f.time ?? f.time_s)
    const joints = f.joints && typeof f.joints === 'object' ? (f.joints as Record<string, unknown>) : null
    if (!Number.isFinite(t) || t < 0 || !joints) {
      skippedFrames++
      continue
    }
    times.push(t)
    for (const [jName, rawVal] of Object.entries(joints)) {
      const deg = Number(rawVal)
      if (!Number.isFinite(deg)) continue
      if (!channels[jName]) channels[jName] = []
      channels[jName]!.push([t, deg])
    }
  }

  if (Object.keys(channels).length === 0) {
    return { ok: false, error: 'pose_frame JSON contained no valid numeric joint keyframes' }
  }
  if (skippedFrames > 0) warnings.push(`Skipped ${skippedFrames} malformed frame(s)`)

  let sampleHz: number | null = null
  if (times.length >= 2) {
    const dt = (times[times.length - 1]! - times[0]!) / (times.length - 1)
    if (dt > 1e-4) sampleHz = Math.round((1 / dt) * 10) / 10
  }

  return {
    ok: true,
    track: {
      format: 'pose_frame',
      channels,
      rawRows: frameList.length,
      sampleHz,
      warnings,
    },
  }
}

/**
 * Deterministic, fail-safe motion track importer.
 * Never throws — returns a structured `ImportActionReceipt` with full cleanup stats & seal.
 */
export function importMotionTrack(input: ImportMotionTrackInput): ImportActionReceipt {
  const warnings: string[] = []
  const errors: string[] = []

  try {
    const rawSlug = String(input.slug ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+/, '')
    if (!SLUG_RE.test(rawSlug)) {
      return {
        ok: false,
        stage: 'parse',
        warnings,
        errors: [`invalid action slug ${JSON.stringify(input.slug)} (must match [a-z][a-z0-9_-]{0,63})`],
      }
    }

    if (typeof input.data !== 'string' || input.data.trim().length === 0) {
      return { ok: false, stage: 'parse', warnings, errors: ['empty motion data payload'] }
    }
    const byteLen = Buffer.byteLength(input.data, 'utf8')
    if (byteLen > MAX_IMPORT_BYTES) {
      return {
        ok: false,
        stage: 'parse',
        warnings,
        errors: [`motion payload (${Math.round(byteLen / 1024)} KB) exceeds ${MAX_IMPORT_BYTES / (1024 * 1024)} MB safety cap`],
      }
    }

    const sourceSha256 = sha256Hex(input.data)
    const trimmed = input.data.trimStart()
    const fmt =
      input.format === 'csv' || input.format === 'json'
        ? input.format
        : trimmed.startsWith('{') || trimmed.startsWith('[')
          ? 'json'
          : 'csv'

    const parsed = fmt === 'json' ? parseJsonTrack(input.data) : parseCsvTrack(input.data, input.fps ?? 10)
    if (!parsed.ok) {
      return { ok: false, stage: 'parse', warnings, errors: [parsed.error] }
    }
    const track = parsed.track
    warnings.push(...track.warnings)

    // 1. Optional joint rename & rig-binding filter
    const jointMap = input.jointMap ?? {}
    const allowSet = Array.isArray(input.allowedJoints) && input.allowedJoints.length > 0 ? new Set(input.allowedJoints) : null
    const boundChannels: Record<string, ActionChannelKey[]> = {}
    const droppedChannels: string[] = []

    for (const [srcName, keys] of Object.entries(track.channels)) {
      const dstName = (jointMap[srcName] ?? srcName).trim()
      if (!dstName) continue
      if (allowSet && !allowSet.has(dstName)) {
        droppedChannels.push(srcName)
        continue
      }
      if (dstName in boundChannels) {
        return {
          ok: false,
          stage: 'rig_bind',
          warnings,
          errors: [`duplicate destination joint "${dstName}" (mapped from "${srcName}")`],
        }
      }
      boundChannels[dstName] = keys
    }

    if (Object.keys(boundChannels).length === 0) {
      return {
        ok: false,
        stage: 'rig_bind',
        warnings,
        errors: [
          allowSet
            ? `0 of ${Object.keys(track.channels).length} channels matched target rig joints`
            : 'no joint channels survived binding',
        ],
      }
    }
    if (droppedChannels.length > 0) {
      warnings.push(`Dropped ${droppedChannels.length} unmapped channel(s): ${droppedChannels.slice(0, 8).join(', ')}`)
    }

    // Normalize ordering & deduplicate timestamps per channel
    const normalized = canonicalizeChannels(boundChannels)
    if (Object.keys(normalized).length === 0 || Object.values(normalized).some((ks) => ks.length === 0)) {
      return {
        ok: false,
        stage: 'parse',
        warnings,
        errors: ['no valid numeric keyframes survived normalization'],
      }
    }
    let rawMinT = Infinity
    let rawMaxT = 0
    let rawKeys = 0
    for (const keys of Object.values(normalized)) {
      rawKeys += keys.length
      if (keys.length > 0) {
        rawMinT = Math.min(rawMinT, keys[0]![0])
        rawMaxT = Math.max(rawMaxT, keys[keys.length - 1]![0])
      }
    }
    if (!Number.isFinite(rawMinT)) rawMinT = 0
    const rawDurationS = roundMs(Math.max(0, rawMaxT - rawMinT))

    // 2. Single-frame spike filter
    const maxSpikeDeg = input.maxSpikeDeg === undefined ? 45 : Math.max(0, input.maxSpikeDeg)
    let spikesClamped = 0
    const despiked: Record<string, ActionChannelKey[]> = {}
    for (const [jName, keys] of Object.entries(normalized)) {
      const res = clampIsolatedSpikes(keys, maxSpikeDeg)
      despiked[jName] = res.keys
      spikesClamped += res.clamped
    }
    if (spikesClamped > 0) {
      warnings.push(`Smoothed ${spikesClamped} isolated single-frame spike(s) (>${maxSpikeDeg}°)`)
    }

    // 3. Leading / trailing dead-idle trim (change against start/end baseline, retaining one bracketing rest key at each end)
    const trimIdle = input.trimIdle !== false
    const idleEpsDeg = Math.max(0, input.idleEpsDeg ?? 0.5)
    let activeStartT = rawMinT
    let activeEndT = rawMaxT
    if (trimIdle && rawMaxT > rawMinT) {
      let firstBracketT = Infinity
      let lastBracketT = -Infinity
      for (const keys of Object.values(despiked)) {
        if (keys.length < 2) continue
        const startBase = keys[0]![1]
        const endBase = keys[keys.length - 1]![1]
        let firstActiveIdx = -1
        for (let i = 1; i < keys.length; i++) {
          if (Math.abs(keys[i]![1] - startBase) > idleEpsDeg) {
            firstActiveIdx = i
            break
          }
        }
        let lastActiveIdx = -1
        for (let i = keys.length - 2; i >= 0; i--) {
          if (Math.abs(keys[i]![1] - endBase) > idleEpsDeg) {
            lastActiveIdx = i
            break
          }
        }
        if (firstActiveIdx >= 0) {
          const bracketStartIdx = Math.max(0, firstActiveIdx - 1)
          const tStart = keys[bracketStartIdx]![0]
          if (tStart < firstBracketT) firstBracketT = tStart
        }
        if (lastActiveIdx >= 0) {
          const bracketEndIdx = Math.min(keys.length - 1, lastActiveIdx + 1)
          const tEnd = keys[bracketEndIdx]![0]
          if (tEnd > lastBracketT) lastBracketT = tEnd
        }
      }
      if (Number.isFinite(firstBracketT) && Number.isFinite(lastBracketT) && lastBracketT > firstBracketT) {
        activeStartT = firstBracketT
        activeEndT = lastBracketT
      }
    }
    const trimmedLeadingS = roundMs(Math.max(0, activeStartT - rawMinT))
    const trimmedTrailingS = roundMs(Math.max(0, rawMaxT - activeEndT))

    const sampleChannelLinear = (keys: ActionChannelKey[], tQuery: number): number => {
      if (keys.length === 0) return 0
      if (tQuery <= keys[0]![0]) return keys[0]![1]
      if (tQuery >= keys[keys.length - 1]![0]) return keys[keys.length - 1]![1]
      for (let i = 0; i < keys.length - 1; i++) {
        const k0 = keys[i]!
        const k1 = keys[i + 1]!
        if (tQuery >= k0[0] && tQuery <= k1[0]) {
          const dt = Math.max(1e-9, k1[0] - k0[0])
          const u = (tQuery - k0[0]) / dt
          return roundDeg(k0[1] + (k1[1] - k0[1]) * u)
        }
      }
      return keys[keys.length - 1]![1]
    }

    // Shift timestamps so activeStartT -> 0.0s & apply RDP keyframe decimation
    const epsilonDeg = input.epsilonDeg === undefined ? 1.0 : Math.max(0, input.epsilonDeg)
    const finalChannels: Record<string, ActionChannelKey[]> = {}
    let keptKeys = 0

    for (const [jName, keys] of Object.entries(despiked)) {
      const sliced: ActionChannelKey[] = []
      for (const [t, v] of keys) {
        if (t < activeStartT - 1e-6 || t > activeEndT + 1e-6) continue
        sliced.push([roundMs(Math.max(0, t - activeStartT)), roundDeg(v)])
      }
      // Interpolate sparse channels at trim boundaries when keys straddle the cut
      if (keys.length > 0 && (sliced.length === 0 || sliced[0]![0] > 1e-4) && keys[0]![0] < activeStartT - 1e-6) {
        sliced.unshift([0, sampleChannelLinear(keys, activeStartT)])
      }
      const trimmedSpan = roundMs(Math.max(0, activeEndT - activeStartT))
      if (
        keys.length > 0 &&
        trimmedSpan > 1e-4 &&
        (sliced.length === 0 || sliced[sliced.length - 1]![0] < trimmedSpan - 1e-4) &&
        keys[keys.length - 1]![0] > activeEndT + 1e-6
      ) {
        sliced.push([trimmedSpan, sampleChannelLinear(keys, activeEndT)])
      }
      if (sliced.length === 0 && keys.length > 0) {
        sliced.push([0, keys[0]![1]])
      }
      const decimated = decimateChannelRdp(sliced, epsilonDeg)
      if (decimated.length > 0) {
        finalChannels[jName] = decimated
        keptKeys += decimated.length
      }
    }

    const canonicalFinal = canonicalizeChannels(finalChannels)
    if (Object.keys(canonicalFinal).length === 0 || Object.values(canonicalFinal).some((ks) => ks.length === 0)) {
      return {
        ok: false,
        stage: 'filter',
        warnings,
        errors: ['no valid numeric keyframes survived filtering'],
      }
    }
    const durationS = computeCanonicalDurationS(canonicalFinal)
    const rigFamily = (input.rigFamily ?? track.rigFamily ?? 'generic').trim() || 'generic'
    const rigFingerprint =
      input.rigFingerprint !== undefined
        ? input.rigFingerprint
          ? input.rigFingerprint.trim().toLowerCase()
          : null
        : track.rigFingerprint ?? null
    const roles = input.roles ?? track.roles
    const rawSegments = (input.segments ?? track.segments)?.filter(
      (s) => s && typeof s.label === 'string' && s.label.trim() && Number.isFinite(s.startS) && Number.isFinite(s.endS),
    )
    const segments = rawSegments
      ?.map((s) => {
        const shiftedStart = roundMs(s.startS - activeStartT)
        const shiftedEnd = roundMs(s.endS - activeStartT)
        const startS = Math.max(0, Math.min(durationS, shiftedStart))
        const endS = Math.max(0, Math.min(durationS, shiftedEnd))
        return { label: s.label.trim(), startS, endS, isMarker: s.startS === s.endS && shiftedStart >= 0 && shiftedStart <= durationS }
      })
      .filter((s) => s.endS > s.startS || s.isMarker)
      .map(({ label, startS, endS }) => ({ label, startS, endS }))

    // 4. Seal
    const clipSha256 = computeClipSeal({
      schema: ACTION_SCHEMA_VERSION,
      rigFamily,
      rigFingerprint,
      durationS,
      channels: canonicalFinal,
      roles,
    })
    const nowIso = new Date().toISOString()
    const clip: ActionClipEnvelope = {
      schema: ACTION_SCHEMA_VERSION,
      slug: rawSlug,
      rigFamily,
      rigFingerprint,
      sourceSha256,
      clipSha256,
      durationS,
      sampleHz: track.sampleHz,
      channelCount: Object.keys(canonicalFinal).length,
      keyframeCount: keptKeys,
      channels: canonicalFinal,
      ...(roles && Object.keys(roles).length > 0 ? { roles } : {}),
      ...(segments && segments.length > 0 ? { segments } : {}),
      tags: (input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    }

    const compressionPct = rawKeys > 0 ? Math.max(0, Math.round((1 - keptKeys / rawKeys) * 100)) : 0
    return {
      ok: true,
      stage: 'seal',
      clip,
      summary: summarizeActionClip(clip),
      stats: {
        format: track.format,
        rawRows: track.rawRows,
        rawDurationS,
        trimmedLeadingS,
        trimmedTrailingS,
        spikesClamped,
        rawKeys,
        keptKeys,
        compressionPct,
        mappedChannels: clip.channelCount,
        droppedChannels,
      },
      warnings,
      errors,
    }
  } catch (err) {
    return {
      ok: false,
      stage: 'parse',
      warnings,
      errors: [err instanceof Error ? err.message : String(err)],
    }
  }
}
