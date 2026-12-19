/**
 * Pilot visual-critique loop — a pluggable OpenAI-compatible VLM ("pilot")
 * that judges the canonical stills of the current build and returns a
 * structured verdict. Never hardcoded to one model (MVP law L33); fully
 * mockable in `node --test` via the injected fetch.
 *
 * Gating split (operator decision, 2026-12-16): the pilot gates geometry
 * (shape, anomalies, blown lighting); the operator gates taste. The verdict
 * schema mirrors agent/vision-relay.md (single source of truth).
 */

export interface PilotProviderConfig {
  /** OpenAI-compatible VLM base, e.g. http://127.0.0.1:8080/v1. */
  baseUrl: string
  /** Optional model id; the server default applies when omitted. */
  model?: string
  apiKey?: string
  /** Verdict completion cap — reasoning models need headroom (default 4096). */
  maxTokens?: number
  /** Max verdict shots per revision before the model must change (default 3). */
  maxShots?: number
}

export type PilotVerdictKind = 'forward' | 'reset' | 'reshot_part'

export interface PilotVerdict {
  verdict: PilotVerdictKind
  /** Non-blocking advisory signal ('ok' | 'note'): human operator in the live viewport is the visual gate. */
  advisory?: 'ok' | 'note'
  /** GLB node / def name to inspect when advisory === 'note'. */
  contextPart?: string | null
  brightness?: string | null
  colors?: string | null
  anomalies?: string[]
  notes?: string | null
}

export interface PilotRequest {
  /** Canonical still data URLs (view-A..D). */
  images: string[]
  /** Active revision, for context. */
  rev?: number
  /** Number of named parts in the build, for context. */
  partCount?: number
  /**
   * Compact parts manifest (name + mm size) — H6 fix: without it the VLM has
   * to guess `contextPart` and hallucinates names (especially small 7B–12B
   * models). Capped upstream so huge scenes stay cheap on prompt tokens.
   */
  parts?: PilotPartRef[]
  /** Lights manifest (name + type + lumens), same hallucination-proofing. */
  lights?: PilotLightRef[]
  /** Optional focus hint from the calling agent. */
  focus?: string
  signal?: AbortSignal
}

export interface PilotPartRef {
  name: string
  /** World bbox size in mm (advisory). */
  sizeMm?: [number, number, number]
}

export interface PilotLightRef {
  name: string
  type?: string | null
  powerLm?: number | null
}

/** Max parts listed verbatim in the pilot prompt; the rest collapse to a count. */
export const PILOT_PART_MANIFEST_CAP = 150

export class PilotError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
  ) {
    super(message)
    this.name = 'PilotError'
  }
}

/** Fixed advisory contract — overriding it would break parsing. */
export const PILOT_SYSTEM_MESSAGE =
  'You are an advisory visual observer for parametric CAD renders. Report concise, grounded observations about geometry, lighting, and anomalies (the human operator in the live 3D viewport is the final gate). Reply with ONE JSON object only.'

const VERDICT_KINDS = new Set<string>(['forward', 'reset', 'reshot_part'])

/**
 * H6 fix: give the VLM the actual part names (and sizes) so `contextPart` is
 * chosen from a known set instead of guessed. Huge scenes (3000-part forests)
 * list the first `PILOT_PART_MANIFEST_CAP` and collapse the rest to a count —
 * collapsed parts are explicitly not targetable.
 */
function manifestLines(req: PilotRequest): string[] {
  const lines: string[] = []
  if (req.parts && req.parts.length > 0) {
    const shown = req.parts.slice(0, PILOT_PART_MANIFEST_CAP)
    const fmt = (p: PilotPartRef): string =>
      p.sizeMm ? `${p.name} (${p.sizeMm.map((v) => Math.round(v)).join('×')} mm)` : p.name
    lines.push(`Parts: ${shown.map(fmt).join(', ')}.`)
    const rest = req.partCount ?? req.parts.length
    if (rest > shown.length) {
      lines.push(`…and ${rest - shown.length} more parts NOT listed — never target them with contextPart.`)
    }
    lines.push('contextPart MUST be exactly one of the listed part names, or null.')
  }
  if (req.lights && req.lights.length > 0) {
    const fmt = (l: PilotLightRef): string =>
      [l.name, l.type ?? null, l.powerLm !== null && l.powerLm !== undefined ? `${Math.round(l.powerLm)} lm` : null]
        .filter((v) => v !== null && v !== undefined)
        .join(' ')
    lines.push(`Lights: ${req.lights.map(fmt).join(', ')}.`)
  }
  return lines
}

/** Build the wire messages for a pilot verdict request (exported for tests). */
export function buildPilotMessages(req: PilotRequest): Array<{ role: string; content: unknown }> {
  const ctx = [
    req.rev !== undefined ? `Revision ${req.rev}.` : undefined,
    req.partCount !== undefined ? `${req.partCount} named parts.` : undefined,
    req.focus && req.focus.trim().length > 0 ? `Focus: ${req.focus.trim()}` : undefined,
  ]
    .filter(Boolean)
    .join(' ')
  const text = [
    ctx || 'Judge this build.',
    ...manifestLines(req),
    'Reply with JSON exactly of the form:',
    '{"advisory":"ok|note","verdict":"forward|reset|reshot_part","contextPart":null,"brightness":"ok|blown|dark","colors":"readable|washed|off","anomalies":[],"notes":null}',
    'Use advisory=ok and verdict=forward whenever the geometry is readable; only list concrete, visually verified anomalies (never invent defects).',
  ].join('\n')
  const content: unknown[] = [{ type: 'text', text }]
  for (const url of req.images) {
    content.push({ type: 'image_url', image_url: { url } })
  }
  return [
    { role: 'system', content: PILOT_SYSTEM_MESSAGE },
    { role: 'user', content },
  ]
}

/**
 * Extract + validate the verdict JSON from a completion. Tolerates code
 * fences and surrounding prose (reasoning models love both). Throws
 * PilotError with a raw snippet when no valid verdict object is found.
 */
export function extractVerdictJson(raw: string): PilotVerdict {
  const text = raw.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) {
    throw new PilotError(`pilot returned no JSON object: ${text.slice(0, 160)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch (err) {
    throw new PilotError(
      `pilot returned unparseable JSON: ${err instanceof Error ? err.message : String(err)} — raw: ${text.slice(0, 160)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PilotError(`pilot JSON is not an object: ${text.slice(0, 160)}`)
  }
  const obj = parsed as Record<string, unknown>
  const rawVerdict = obj.verdict
  const rawAdvisory = obj.advisory
  let verdict: PilotVerdictKind
  if (typeof rawVerdict === 'string' && VERDICT_KINDS.has(rawVerdict)) {
    verdict = rawVerdict as PilotVerdictKind
  } else if (rawAdvisory === 'ok') {
    verdict = 'forward'
  } else if (rawAdvisory === 'note') {
    verdict = 'reshot_part'
  } else {
    throw new PilotError(`pilot verdict must be one of forward|reset|reshot_part, got ${JSON.stringify(rawVerdict)}`)
  }
  const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v : null)
  const anomalies = Array.isArray(obj.anomalies) ? obj.anomalies.filter((a): a is string => typeof a === 'string') : []
  const advisory: 'ok' | 'note' =
    rawAdvisory === 'ok' || rawAdvisory === 'note'
      ? rawAdvisory
      : verdict === 'forward' && anomalies.length === 0
        ? 'ok'
        : 'note'
  return {
    verdict,
    advisory,
    contextPart: strOrNull(obj.contextPart),
    brightness: strOrNull(obj.brightness),
    colors: strOrNull(obj.colors),
    anomalies,
    notes: strOrNull(obj.notes),
  }
}

/**
 * Request one pilot verdict. Throws PilotError on transport/HTTP/shape
 * failures; never returns a verdict silently.
 */
export async function requestPilotVerdict(
  cfg: PilotProviderConfig,
  req: PilotRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<{ verdict: PilotVerdict; raw: string; usage?: unknown; finishReason?: string }> {
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`

  const body = {
    messages: buildPilotMessages(req),
    ...(cfg.model ? { model: cfg.model } : {}),
    max_tokens: cfg.maxTokens ?? 4_096,
    temperature: 0,
    stream: false,
  }

  let res: Response
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: req.signal,
    })
  } catch (err) {
    throw new PilotError(`pilot provider unreachable: ${err instanceof Error ? err.message : String(err)}`)
  }

  const text = await res.text()
  if (!res.ok) {
    throw new PilotError(`pilot provider HTTP ${res.status}`, res.status, text.slice(0, 300))
  }

  let json: {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
    usage?: unknown
  }
  try {
    json = JSON.parse(text)
  } catch {
    throw new PilotError('pilot provider returned non-JSON body', res.status, text.slice(0, 300))
  }

  const choice = json.choices?.[0]
  const raw = choice?.message?.content
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new PilotError(
      'pilot returned an empty completion — reasoning model? raise pilotProvider.maxTokens',
      res.status,
    )
  }

  return { verdict: extractVerdictJson(raw), raw, usage: json.usage, finishReason: choice?.finish_reason }
}