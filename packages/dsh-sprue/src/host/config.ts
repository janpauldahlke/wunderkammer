/**
 * dsh-sprue host config — pure resolution (testable, zero I/O beyond env).
 *
 * MVP law (handover L33): the LLM is a pluggable OpenAI-compatible
 * `draft_provider` — never hardcoded. Model identity lives only here, in
 * config; defaults point at the local Dust 4B endpoint but every value is
 * overridable via plugin config or SPRUE_* env.
 *
 * Storage law: sprue writes only under its own namespace —
 * store `$DSH_HOME/sprue/<model-id>/`, exports `<cwd>/sprue-exports/`
 * (both overridable). Never any other plugin's directory.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface SprueProviderConfig {
  /** OpenAI-compatible base URL, e.g. http://127.0.0.1:8080/v1. */
  baseUrl: string
  /** Optional model id; the server default applies when omitted. */
  model?: string
  apiKey?: string
  /** Override the fixed Sandflow system message only for experiments. */
  systemMessage?: string
}

export interface SpruePilotConfig {
  /** OpenAI-compatible VLM base URL, e.g. http://127.0.0.1:8080/v1. */
  baseUrl: string
  /** Optional model id; the server default applies when omitted. */
  model?: string
  apiKey?: string
  /** Verdict completion cap (reasoning models need headroom). */
  maxTokens: number
  /** Max verdict shots per revision before the model must change. */
  maxShots: number
}

export interface SprueCompilerConfig {
  /** Standalone Sand3D HTTP compiler base URL (e.g. http://127.0.0.1:8083). */
  baseUrl: string
  apiKey?: string
}

export interface SprueConfig {
  /** Optional external draft LLM provider (e.g. Dust); null when disabled by default. */
  provider: SprueProviderConfig | null
  /** Pilot (visual QA VLM); null when unconfigured. Distinct model from provider. */
  pilot?: SpruePilotConfig | null
  /** Optional external HTTP compiler backend (ADR-001); null uses local Python sidecar. */
  compiler?: SprueCompilerConfig | null
  /** Program store root (per-design dirs live underneath). */
  storeDir: string
  /** Export destination for sprue_export / the client Export menu. */
  exportDir: string
  pythonBin: string
  runnerPath: string
  exportMeshPath: string
  sidecarTimeoutMs: number
  maxTokens: number
  temperature: number
  /** Default parallel Best-of-N draft shots (1 = single slot; 2–4 = parallel race). */
  draftShots?: number
  maxUploadBytes: number
  /** When true (Wunderkammer Studio), hide low-level sprue_save/load/remove superseded by kitbox_* & sprue_scene. */
  studioMode?: boolean
  /** Provider IDs allowed to receive native tool-result images from sprue_preview (OpenRouter stays blocked). */
  visionProviders: string[]
  /** Explicit per-model vision allowlist (e.g. "openrouter/deepseek/deepseek-v4.1-flash-1017") without unlocking the whole provider. */
  visionModels: string[]
  /** Hard mechanical cap on attached visual previews per agent turn. */
  maxVisualPerTurn: number
  /** Headless Blender render isolation: 'cpu' (default, protects local LLM GPUs), 'gpu', or 'auto'. */
  renderDevice: 'cpu' | 'gpu' | 'auto'
}

const DEFAULT_VISION_PROVIDERS = ['llama-local', 'akqui-litellm'] as const
const DEFAULT_MAX_VISUAL_PER_TURN = 4

const KNOWN_KEYS = new Set([
  'draftProvider',
  'draft_provider',
  'provider',
  'pilotProvider',
  'pilot_provider',
  'pilot',
  'compilerProvider',
  'compiler_provider',
  'compiler',
  'storeDir',
  'exportDir',
  'pythonBin',
  'runnerPath',
  'exportMeshPath',
  'sidecarTimeoutMs',
  'maxTokens',
  'temperature',
  'draftShots',
  'maxUploadBytes',
  'studioMode',
  'visionProviders',
  'visionModels',
  'maxVisualPerTurn',
  'renderDevice',
])

const PROVIDER_KEYS = new Set(['baseUrl', 'model', 'apiKey', 'systemMessage'])

const PILOT_KEYS = new Set(['baseUrl', 'model', 'apiKey', 'maxTokens', 'maxShots'])

const COMPILER_KEYS = new Set(['baseUrl', 'apiKey'])

/** Plugin root = parent of lib/ (the host bundle is lib/index.js). */
export function pluginRoot(): string {
  return dirname(dirname(fileURLToPath(import.meta.url)))
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number(v)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

function intInRange(v: number, min: number, max: number, label: string): number {
  const n = Math.trunc(v)
  if (n < min || n > max) throw new Error(`sprue config: ${label} must be an integer in [${min}, ${max}], got ${v}`)
  return n
}

export function resolveSprueConfig(
  raw?: Record<string, unknown> | null,
  env: NodeJS.ProcessEnv = process.env,
): SprueConfig {
  const src = raw ?? {}
  for (const key of Object.keys(src)) {
    if (!KNOWN_KEYS.has(key)) throw new Error(`sprue config: unknown key "${key}"`)
  }
  const rawProvider = (src.draftProvider ?? src.draft_provider ?? src.provider ?? {}) as Record<string, unknown>
  if (rawProvider === null || typeof rawProvider !== 'object') {
    throw new Error('sprue config: draftProvider must be an object')
  }
  for (const key of Object.keys(rawProvider)) {
    if (!PROVIDER_KEYS.has(key)) throw new Error(`sprue config: unknown draftProvider key "${key}"`)
  }

  // Pilot (visual QA VLM) — optional, and a distinct model from the draft
  // provider (e.g. Dust drafts, Qwen4 pilots). No default baseUrl: when
  // absent, sprue_pilot reports an actionable config error instead of
  // silently judging with the drafting model.
  const rawPilot = (src.pilotProvider ?? src.pilot_provider ?? src.pilot ?? {}) as Record<string, unknown>
  if (rawPilot === null || typeof rawPilot !== 'object') {
    throw new Error('sprue config: pilotProvider must be an object')
  }
  for (const key of Object.keys(rawPilot)) {
    if (!PILOT_KEYS.has(key)) throw new Error(`sprue config: unknown pilotProvider key "${key}"`)
  }
  let pilot: SpruePilotConfig | null = null
  const pilotBaseUrl = str(rawPilot.baseUrl) ?? str(env.SPRUE_PILOT_BASE_URL)
  if (pilotBaseUrl !== undefined) {
    if (!/^https?:\/\//i.test(pilotBaseUrl)) {
      throw new Error(`sprue config: pilotProvider.baseUrl must be an http(s) URL, got "${pilotBaseUrl}"`)
    }
    const pilotModel = str(rawPilot.model) ?? str(env.SPRUE_PILOT_MODEL)
    const pilotApiKey = str(rawPilot.apiKey) ?? str(env.SPRUE_PILOT_API_KEY)
    pilot = {
      baseUrl: pilotBaseUrl,
      ...(pilotModel !== undefined ? { model: pilotModel } : {}),
      ...(pilotApiKey !== undefined ? { apiKey: pilotApiKey } : {}),
      maxTokens: intInRange(
        num(rawPilot.maxTokens) ?? num(env.SPRUE_PILOT_MAX_TOKENS) ?? 4_096,
        256,
        16_384,
        'pilotProvider.maxTokens',
      ),
      maxShots: intInRange(
        num(rawPilot.maxShots) ?? num(env.SPRUE_PILOT_MAX_SHOTS) ?? 3,
        1,
        20,
        'pilotProvider.maxShots',
      ),
    }
  }

  const rawCompiler = (src.compilerProvider ?? src.compiler_provider ?? src.compiler ?? {}) as Record<string, unknown>
  if (rawCompiler === null || typeof rawCompiler !== 'object') {
    throw new Error('sprue config: compilerProvider must be an object')
  }
  for (const key of Object.keys(rawCompiler)) {
    if (!COMPILER_KEYS.has(key)) throw new Error(`sprue config: unknown compilerProvider key "${key}"`)
  }
  let compiler: SprueCompilerConfig | null = null
  const compilerBaseUrl = str(rawCompiler.baseUrl) ?? str(env.SPRUE_COMPILER_URL)
  if (compilerBaseUrl !== undefined) {
    if (!/^https?:\/\//i.test(compilerBaseUrl)) {
      throw new Error(`sprue config: compilerProvider.baseUrl must be an http(s) URL, got "${compilerBaseUrl}"`)
    }
    const compilerApiKey = str(rawCompiler.apiKey) ?? str(env.SPRUE_COMPILER_API_KEY)
    compiler = {
      baseUrl: compilerBaseUrl,
      ...(compilerApiKey !== undefined ? { apiKey: compilerApiKey } : {}),
    }
  }

  // Draft provider (e.g. Dust) — disabled by default (opt-in via
  // draftProvider.baseUrl or SPRUE_DRAFT_BASE_URL). Main Studio models author
  // Sand3D directly via sprue_patch_part with >90% first-shot compile success.
  let provider: SprueProviderConfig | null = null
  const baseUrl = str(rawProvider.baseUrl) ?? str(env.SPRUE_DRAFT_BASE_URL)
  if (baseUrl !== undefined) {
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new Error(`sprue config: draftProvider.baseUrl must be an http(s) URL, got "${baseUrl}"`)
    }
    const model = str(rawProvider.model) ?? str(env.SPRUE_DRAFT_MODEL)
    const apiKey = str(rawProvider.apiKey) ?? str(env.SPRUE_DRAFT_API_KEY)
    const systemMessage = str(rawProvider.systemMessage)
    provider = {
      baseUrl,
      ...(model !== undefined ? { model } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(systemMessage !== undefined ? { systemMessage } : {}),
    }
  }

  const dshHome = str(env.DSH_HOME) ?? join(homedir(), '.dsh')
  const storeDirRaw = str(src.storeDir) ?? str(env.SPRUE_STORE_DIR) ?? join(dshHome, 'sprue')
  const storeDir = resolve(storeDirRaw)
  if (!isAbsolute(storeDir)) throw new Error('sprue config: storeDir must resolve to an absolute path')

  const exportDir = resolve(str(src.exportDir) ?? str(env.SPRUE_EXPORT_DIR) ?? join(process.cwd(), 'sprue-exports'))
  const root = pluginRoot()

  return {
    provider,
    pilot,
    compiler,
    storeDir,
    exportDir,
    pythonBin: (() => {
      const explicit = str(src.pythonBin) ?? str(env.SPRUE_SIDECAR_PYTHON)
      if (explicit) return explicit
      const managed = join(dshHome, 'sprue', 'runtime', 'bin', 'python')
      if (existsSync(managed)) return managed
      return join(root, 'sidecar', 'venv', 'bin', 'python')
    })(),
    runnerPath: str(src.runnerPath) ?? join(root, 'sidecar', 'runner.py'),
    exportMeshPath: str(src.exportMeshPath) ?? join(root, 'sidecar', 'export-mesh.py'),
    sidecarTimeoutMs: intInRange(num(src.sidecarTimeoutMs) ?? num(env.SPRUE_SIDECAR_TIMEOUT_MS) ?? 30_000, 1_000, 600_000, 'sidecarTimeoutMs'),
    maxTokens: intInRange(num(src.maxTokens) ?? 1_200, 1, 8_192, 'maxTokens'),
    temperature: (() => {
      const t = num(src.temperature) ?? num(env.SPRUE_DRAFT_TEMPERATURE) ?? 0.6
      if (t < 0 || t > 2) throw new Error(`sprue config: temperature must be in [0, 2], got ${t}`)
      return t
    })(),
    draftShots: intInRange(num(src.draftShots) ?? num(env.SPRUE_DRAFT_SHOTS) ?? 1, 1, 4, 'draftShots'),
    maxUploadBytes: intInRange(num(src.maxUploadBytes) ?? 64 * 1024 * 1024, 1, 512 * 1024 * 1024, 'maxUploadBytes'),
    studioMode: src.studioMode === true || env.SPRUE_STUDIO_MODE === '1',
    visionProviders: (() => {
      if (src.visionProviders === undefined) return [...DEFAULT_VISION_PROVIDERS]
      if (!Array.isArray(src.visionProviders)) {
        throw new Error('sprue config: visionProviders must be an array of provider ids')
      }
      return src.visionProviders
        .map((x) => {
          if (typeof x !== 'string' || x.trim().length === 0) {
            throw new Error('sprue config: visionProviders entries must be non-empty strings')
          }
          return x.trim()
        })
    })(),
    visionModels: (() => {
      if (src.visionModels === undefined) return []
      if (!Array.isArray(src.visionModels)) {
        throw new Error('sprue config: visionModels must be an array of model ids')
      }
      return src.visionModels.map((x) => {
        if (typeof x !== 'string' || x.trim().length === 0) {
          throw new Error('sprue config: visionModels entries must be non-empty strings')
        }
        return x.trim()
      })
    })(),
    maxVisualPerTurn: intInRange(
      num(src.maxVisualPerTurn) ?? DEFAULT_MAX_VISUAL_PER_TURN,
      1,
      10,
      'maxVisualPerTurn',
    ),
    renderDevice: (() => {
      const rawDev = str(src.renderDevice) ?? str(env.SPRUE_RENDER_DEVICE) ?? 'cpu'
      if (rawDev !== 'cpu' && rawDev !== 'gpu' && rawDev !== 'auto') {
        throw new Error(`sprue config: renderDevice must be "cpu", "gpu", or "auto", got "${rawDev}"`)
      }
      return rawDev
    })(),
  }
}