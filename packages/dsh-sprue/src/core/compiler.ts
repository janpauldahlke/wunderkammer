/**
 * CompilerBackend — decoupled Sand3D compile / render / export boundary (ADR-001).
 *
 * Mirrors `draftProvider` and `pilotProvider`: `SprueService` depends ONLY on
 * this interface — never directly on `child_process`, `pythonBin`, or local
 * `sidecar/` paths.
 *
 * Two built-in adapters:
 * - `createHttpCompilerBackend`: pure-JS HTTP client (`SPRUE_COMPILER_URL`),
 *   enabling standalone `wunderkammer` installs with zero local Python/Blender.
 * - `createLocalPythonBackend`: dev/single-box subprocess adapter wrapping
 *   `compileProgram`, `renderGlbViews`, and `runPythonScript`.
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { parseGlbSummary } from './glb.ts'
import {
  compileProgram,
  renderGlbViews,
  runPythonScript,
  type CompileResult,
  type RenderDeviceMode,
  type SidecarConfig,
  type SidecarReceipt,
  type SpawnFn,
  type ViewReceipt,
} from './sidecar.ts'

export interface CompilerHealth {
  kind: 'local-python' | 'http'
  available: boolean
  baseUrl?: string
  pythonBin?: string
  runner?: boolean
  versions?: Record<string, string>
  error?: string
}

export interface CompilerBackend {
  readonly kind: 'local-python' | 'http'
  compile(source: string, opts?: { seed?: number; timeoutMs?: number }): Promise<CompileResult>
  renderViews(inputPath: string, outDir: string, opts?: { size?: number; timeoutMs?: number }): Promise<ViewReceipt>
  exportMesh(inputPath: string, outPath: string, format: string, opts?: { timeoutMs?: number }): Promise<SidecarReceipt>
  health(opts?: { probe?: boolean }): Promise<CompilerHealth>
}

export interface LocalPythonBackendConfig {
  pythonBin: string
  runnerPath: string
  exportMeshPath: string
  timeoutMs: number
  renderDevice?: RenderDeviceMode
  spawnFn?: SpawnFn
}

export function createLocalPythonBackend(cfg: LocalPythonBackendConfig): CompilerBackend {
  const toSidecar = (timeoutMs?: number): SidecarConfig => ({
    pythonBin: cfg.pythonBin,
    runnerPath: cfg.runnerPath,
    timeoutMs: timeoutMs ?? cfg.timeoutMs,
    renderDevice: cfg.renderDevice ?? 'cpu',
    ...(cfg.spawnFn ? { spawnFn: cfg.spawnFn } : {}),
  })

  return {
    kind: 'local-python',
    compile(source, opts) {
      return compileProgram(source, { ...toSidecar(opts?.timeoutMs), ...(opts?.seed !== undefined ? { seed: opts.seed } : {}) })
    },
    renderViews(inputPath, outDir, opts) {
      return renderGlbViews(inputPath, outDir, {
        ...toSidecar(opts?.timeoutMs ?? Math.max(cfg.timeoutMs, 180_000)),
        ...(opts?.size !== undefined ? { size: opts.size } : {}),
      })
    },
    exportMesh(inputPath, outPath, format, opts) {
      return runPythonScript(cfg.exportMeshPath, [inputPath, '--format', format, '--out', outPath], toSidecar(opts?.timeoutMs))
    },
    async health() {
      const available = existsSync(cfg.pythonBin)
      const runner = existsSync(cfg.runnerPath)
      return {
        kind: 'local-python',
        available,
        pythonBin: cfg.pythonBin,
        runner,
      }
    },
  }
}

export interface HttpCompilerBackendConfig {
  baseUrl: string
  apiKey?: string
  timeoutMs: number
  fetchImpl?: typeof fetch
}

function authHeaders(apiKey?: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  }
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ status: number; ok: boolean; body: Record<string, unknown> | null; text: string }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { ...init, signal: ac.signal })
    const text = await res.text()
    let body: Record<string, unknown> | null = null
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>
      }
    } catch {
      body = null
    }
    return { status: res.status, ok: res.ok, body, text }
  } finally {
    clearTimeout(timer)
  }
}

export function createHttpCompilerBackend(cfg: HttpCompilerBackendConfig): CompilerBackend {
  const baseUrl = cfg.baseUrl.replace(/\/+$/, '')
  const fetchImpl = cfg.fetchImpl ?? fetch

  return {
    kind: 'http',

    async compile(source, opts) {
      const timeoutMs = opts?.timeoutMs ?? cfg.timeoutMs
      const seed = opts?.seed ?? 0
      try {
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/compile`,
          {
            method: 'POST',
            headers: authHeaders(cfg.apiKey),
            body: JSON.stringify({ source, seed }),
          },
          timeoutMs,
          fetchImpl,
        )
        const rec = (res.body?.receipt as Record<string, unknown> | undefined) ?? res.body ?? {}
        if (!res.ok || res.body?.ok === false || rec.ok === false) {
          return {
            receipt: {
              ok: false,
              stage: typeof rec.stage === 'string' ? rec.stage : 'compile',
              error:
                typeof rec.error === 'string'
                  ? rec.error
                  : typeof res.body?.error === 'string'
                    ? res.body.error
                    : `compiler HTTP ${res.status}: ${res.text.slice(0, 200)}`,
              ...(typeof rec.line === 'number' ? { line: rec.line } : {}),
              ...(typeof rec.def === 'string' ? { def: rec.def } : {}),
              exitCode: res.ok ? 0 : res.status,
            },
            parts: [],
            totalBboxMm: null,
          }
        }
        const glbB64 = typeof res.body?.glbBase64 === 'string' ? res.body.glbBase64 : null
        if (!glbB64) {
          return {
            receipt: {
              ok: false,
              stage: 'glb',
              error: 'compiler returned ok without glbBase64 payload',
              exitCode: 0,
            },
            parts: [],
            totalBboxMm: null,
          }
        }
        const glb = new Uint8Array(Buffer.from(glbB64, 'base64'))
        const summary = parseGlbSummary(glb)
        return {
          receipt: {
            ...(rec as Omit<SidecarReceipt, 'ok' | 'exitCode'>),
            ok: true,
            bytes: glb.byteLength,
            exitCode: 0,
          },
          parts: summary.parts,
          totalBboxMm: summary.totalBboxMm,
          glb,
        }
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError'
        return {
          receipt: {
            ok: false,
            stage: isAbort ? 'timeout' : 'http',
            error: isAbort ? `compiler exceeded ${timeoutMs} ms` : err instanceof Error ? err.message : String(err),
            exitCode: null,
          },
          parts: [],
          totalBboxMm: null,
        }
      }
    },

    async renderViews(inputPath, outDir, opts) {
      const timeoutMs = opts?.timeoutMs ?? Math.max(cfg.timeoutMs, 180_000)
      try {
        const raw = await readFile(inputPath)
        const kind = extname(inputPath).toLowerCase() === '.stl' ? 'stl' : 'glb'
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/render-views`,
          {
            method: 'POST',
            headers: authHeaders(cfg.apiKey),
            body: JSON.stringify({
              assetBase64: raw.toString('base64'),
              kind,
              size: opts?.size ?? 512,
            }),
          },
          timeoutMs,
          fetchImpl,
        )
        if (!res.ok || res.body?.ok === false) {
          return {
            ok: false,
            stage: typeof res.body?.stage === 'string' ? res.body.stage : 'render',
            error:
              typeof res.body?.error === 'string'
                ? res.body.error
                : `compiler render HTTP ${res.status}: ${res.text.slice(0, 200)}`,
            exitCode: res.ok ? 0 : res.status,
          }
        }
        const rawViews = Array.isArray(res.body?.views) ? (res.body.views as Array<{ name?: string; pngBase64?: string }>) : []
        await mkdir(outDir, { recursive: true })
        const written: string[] = []
        for (let i = 0; i < rawViews.length; i++) {
          const item = rawViews[i]
          if (!item || typeof item.pngBase64 !== 'string') continue
          const safeName = basename(typeof item.name === 'string' && item.name.trim() ? item.name : `view-${i}.png`)
          const dest = join(outDir, safeName)
          await writeFile(dest, Buffer.from(item.pngBase64, 'base64'))
          written.push(dest)
        }
        return { ok: true, views: written, exitCode: 0 }
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError'
        return {
          ok: false,
          stage: isAbort ? 'timeout' : 'render',
          error: isAbort ? `compiler render exceeded ${timeoutMs} ms` : err instanceof Error ? err.message : String(err),
          exitCode: null,
        }
      }
    },

    async exportMesh(inputPath, outPath, format, opts) {
      const timeoutMs = opts?.timeoutMs ?? cfg.timeoutMs
      try {
        const raw = await readFile(inputPath)
        const kind = extname(inputPath).toLowerCase() === '.stl' ? 'stl' : 'glb'
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/export-mesh`,
          {
            method: 'POST',
            headers: authHeaders(cfg.apiKey),
            body: JSON.stringify({
              assetBase64: raw.toString('base64'),
              kind,
              format,
            }),
          },
          timeoutMs,
          fetchImpl,
        )
        if (!res.ok || res.body?.ok === false) {
          return {
            ok: false,
            stage: typeof res.body?.stage === 'string' ? res.body.stage : 'export',
            error:
              typeof res.body?.error === 'string'
                ? res.body.error
                : `compiler export HTTP ${res.status}: ${res.text.slice(0, 200)}`,
            exitCode: res.ok ? 0 : res.status,
          }
        }
        const meshB64 = typeof res.body?.meshBase64 === 'string' ? res.body.meshBase64 : null
        if (!meshB64) {
          return { ok: false, stage: 'export', error: 'compiler returned ok without meshBase64 payload', exitCode: 0 }
        }
        const bytes = Buffer.from(meshB64, 'base64')
        await writeFile(outPath, bytes)
        return { ok: true, bytes: bytes.byteLength, exitCode: 0 }
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError'
        return {
          ok: false,
          stage: isAbort ? 'timeout' : 'export',
          error: isAbort ? `compiler export exceeded ${timeoutMs} ms` : err instanceof Error ? err.message : String(err),
          exitCode: null,
        }
      }
    },

    async health(opts) {
      if (!opts?.probe) {
        return { kind: 'http', available: true, baseUrl }
      }
      try {
        const res = await fetchJsonWithTimeout(
          `${baseUrl}/health`,
          { method: 'GET', headers: cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {} },
          Math.min(cfg.timeoutMs, 5_000),
          fetchImpl,
        )
        if (!res.ok || res.body?.ok === false) {
          return {
            kind: 'http',
            available: false,
            baseUrl,
            error: typeof res.body?.error === 'string' ? res.body.error : `HTTP ${res.status}`,
          }
        }
        const versions =
          res.body?.versions && typeof res.body.versions === 'object'
            ? (res.body.versions as Record<string, string>)
            : undefined
        return {
          kind: 'http',
          available: true,
          baseUrl,
          ...(versions ? { versions } : {}),
        }
      } catch (err) {
        return {
          kind: 'http',
          available: false,
          baseUrl,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  }
}
