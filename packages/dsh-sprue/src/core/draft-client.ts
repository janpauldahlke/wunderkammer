/**
 * Pluggable OpenAI-compatible draft client — Dust 4B first, never hardcoded
 * to one model. Fully mockable in `node --test` via the injected fetch.
 *
 * Dust input contract (model card):
 * - system message: "You are a Sandflow 3D model." (fixed)
 * - user message: JSON header line, blank line, then text / vision items
 */
import { buildDustHeader, stripCodeFences } from './header.ts'
import type { DustHeaderOptions } from '../shared/types.ts'

export interface DraftProviderConfig {
  /** OpenAI-compatible base, e.g. http://127.0.0.1:8080/v1 */
  baseUrl: string
  /** Optional model id; the server default applies when omitted. */
  model?: string
  apiKey?: string
  /** Fixed Dust system message; override only for experiments. */
  systemMessage?: string
}

export interface DraftRequest {
  header?: DustHeaderOptions
  /** Text description (may be empty when images carry the intent). */
  text?: string
  /** Image data URLs (already fitted to white background, ≤512², %32 sides). */
  images?: string[]
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
}

export interface DraftResult {
  /** Fenced-stripped Sand3D program body. */
  program: string
  /** Raw completion text. */
  raw: string
  usage?: unknown
  finishReason?: string
}

export class DraftError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
    readonly finishReason?: string,
    readonly completionTokens?: number,
  ) {
    super(message)
    this.name = 'DraftError'
  }
}

export const DEFAULT_SYSTEM_MESSAGE = 'You are a Sandflow 3D model.'
/** Default sampling temperature (>0 avoids Dust greedy-decoding immediate EOS). */
export const DEFAULT_DRAFT_TEMPERATURE = 0.6

/** Build the wire messages for a draft request (exported for tests). */
export function buildDraftMessages(
  cfg: DraftProviderConfig,
  req: DraftRequest,
): Array<{ role: string; content: unknown }> {
  const header = buildDustHeader(req.header)
  const textBlock = req.text && req.text.trim().length > 0 ? `${header}\n\n${req.text}` : header
  const content: unknown[] = [{ type: 'text', text: textBlock }]
  for (const url of req.images ?? []) {
    content.push({ type: 'image_url', image_url: { url } })
  }
  return [
    { role: 'system', content: cfg.systemMessage ?? DEFAULT_SYSTEM_MESSAGE },
    { role: 'user', content },
  ]
}

/**
 * Generate one Sand3D draft. Throws DraftError on transport/HTTP/shape
 * failures; never returns an empty program silently.
 */
export async function generateDraft(
  cfg: DraftProviderConfig,
  req: DraftRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<DraftResult> {
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`

  const temperature = req.temperature ?? DEFAULT_DRAFT_TEMPERATURE
  const body = {
    messages: buildDraftMessages(cfg, req),
    ...(cfg.model ? { model: cfg.model } : {}),
    max_tokens: req.maxTokens ?? 1200,
    temperature,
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
    throw new DraftError(`draft provider unreachable: ${err instanceof Error ? err.message : String(err)}`)
  }

  const text = await res.text()
  if (!res.ok) {
    throw new DraftError(`draft provider HTTP ${res.status}`, res.status, text.slice(0, 300))
  }

  let json: {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
    usage?: { completion_tokens?: number; prompt_tokens?: number; total_tokens?: number }
  }
  try {
    json = JSON.parse(text)
  } catch {
    throw new DraftError('draft provider returned non-JSON body', res.status, text.slice(0, 300))
  }

  const choice = json.choices?.[0]
  const raw = choice?.message?.content
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    const finishReason = choice?.finish_reason
    const completionTokens = typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : undefined
    const diag = [
      finishReason !== undefined ? `finish_reason=${finishReason}` : null,
      completionTokens !== undefined ? `completion_tokens=${completionTokens}` : null,
      `temperature=${temperature}`,
    ]
      .filter(Boolean)
      .join(', ')
    throw new DraftError(
      `draft provider returned an empty completion (${diag})`,
      res.status,
      undefined,
      finishReason,
      completionTokens,
    )
  }

  return {
    program: stripCodeFences(raw),
    raw,
    usage: json.usage,
    finishReason: choice?.finish_reason,
  }
}