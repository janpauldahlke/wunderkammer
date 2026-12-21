/**
 * Sidecar client — invokes the opaque sand3d Python runner as a subprocess
 * (timeout, no network), parses its stdout JSON receipt, and enriches the
 * result with deterministic GLB part/bbox data parsed in Node.
 *
 * Runner law (sidecar/RECEIPT.md):
 * - exit 0 ok · 2 guard · 3 parse/build · 4 export · 5 usage
 * - stdout: one JSON receipt; stderr: benign Blender noise (never judge by stderr)
 * - the program's FIRST FunctionDef (source order) must return the root
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatViolations, guardProgram } from './ast-guard.ts'
import { parseGlbSummary, type Bbox, type GlbPart } from './glb.ts'

/**
 * GPU-isolation environment for headless Blender sidecars so EEVEE/OpenGL EGL
 * never allocates VRAM or stalls local LLMs running on NVIDIA/AMD GPUs.
 */
export const BLENDER_CPU_SAFE_ENV: Readonly<Record<string, string>> = Object.freeze({
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  GALLIUM_DRIVER: 'llvmpipe',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
})

export type RenderDeviceMode = 'cpu' | 'gpu' | 'auto'

export interface SidecarConfig {
  /** Absolute path to the sidecar venv python (e.g. .../sidecar/venv/bin/python). */
  pythonBin: string
  /** Absolute path to sidecar/runner.py. */
  runnerPath: string
  /** Hard timeout for the build; default 30_000 ms. */
  timeoutMs?: number
  /** Explicit RNG seed passed to runner.py via --seed (default: omitted -> runner default 0). */
  seed?: number
  /** Headless Blender render isolation: 'cpu' (default, GPU-safe) or 'auto'. */
  renderDevice?: RenderDeviceMode
  env?: Record<string, string>
  /** Injectable spawner for unit tests; defaults to child_process.spawn. */
  spawnFn?: SpawnFn
}

export interface RawReceipt {
  ok: boolean
  stage?: string
  error?: string
  /** 1-based line in program.py where parse/exec/build failed (M7). */
  line?: number
  /** Enclosing def name in program.py where runtime error occurred (M7). */
  def?: string
  program?: string
  function?: string
  glb?: string
  bytes?: number
  versions?: Record<string, string>
  ms?: Record<string, number>
}

export interface SidecarReceipt extends RawReceipt {
  exitCode: number | null
}

export interface CompileResult {
  receipt: SidecarReceipt
  /** Named parts with world-space bbox in mm (empty unless receipt.ok). */
  parts: GlbPart[]
  totalBboxMm: Bbox | null
  /** GLB bytes when receipt.ok. */
  glb?: Uint8Array
}

export interface SpawnedChild {
  exitCode: Promise<number | null>
  stdout: AsyncIterable<Buffer>
  stderr: AsyncIterable<Buffer>
  kill(signal?: NodeJS.Signals | number): boolean
}

export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv },
) => SpawnedChild

function wrapNodeSpawn(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }): SpawnedChild {
  const child = nodeSpawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const exitCode = new Promise<number | null>((resolve) => {
    child.on('exit', (code) => resolve(code))
    child.on('error', () => resolve(-1))
  })
  return {
    exitCode,
    stdout: child.stdout as unknown as AsyncIterable<Buffer>,
    stderr: child.stderr as unknown as AsyncIterable<Buffer>,
    kill: (signal) => child.kill(signal),
  }
}

async function collectLastJsonLine(stream: AsyncIterable<Buffer>): Promise<string> {
  // Keep a bounded window of recent lines: the receipt is the last line that
  // parses as a JSON object — trailing sidecar noise (e.g. Blender's
  // "Timer ... took 0.5 ms") must not hide it.
  const RECENT = 64
  const recent: string[] = []
  let acc = ''
  const push = (line: string) => {
    if (line.trim().length === 0) return
    recent.push(line)
    if (recent.length > RECENT) recent.shift()
  }
  for await (const chunk of stream) {
    acc += chunk.toString('utf8')
    const lines = acc.split('\n')
    acc = lines.pop() ?? ''
    for (const line of lines) push(line)
  }
  if (acc.trim().length > 0) push(acc)
  for (let i = recent.length - 1; i >= 0; i--) {
    const line = recent[i].trim()
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        JSON.parse(line)
        return line
      } catch {
        /* keep scanning backwards */
      }
    }
  }
  return recent.length > 0 ? recent[recent.length - 1].trim() : ''
}

/** Drain a stream, keeping at most the last `cap` chars (stderr is benign noise, but a
 *  full pipe buffer would deadlock the child — always drain it). */
async function collectTail(stream: AsyncIterable<Buffer>, cap = 4096): Promise<string> {
  let text = ''
  for await (const chunk of stream) {
    text += chunk.toString('utf8')
    if (text.length > cap) text = text.slice(-cap)
  }
  return text
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout()
      reject(new Error(`timeout after ${ms} ms`))
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

/**
 * Run an arbitrary sidecar Python script under the runner.py law: stdout JSON
 * receipt, stderr always drained, SIGKILL on timeout, failures are receipts
 * (never throws for sidecar-level errors).
 */
export async function runPythonScript(
  scriptPath: string,
  scriptArgs: string[],
  cfg: SidecarConfig,
): Promise<SidecarReceipt> {
  const spawnFn = cfg.spawnFn ?? wrapNodeSpawn
  const timeoutMs = cfg.timeoutMs ?? 30_000
  const child = spawnFn(cfg.pythonBin, [scriptPath, ...scriptArgs], {
    env: cfg.env,
  })

  let timedOut = false
  const stderrDrain = collectTail(child.stderr).catch(() => '')
  try {
    const [exitCode, stdoutLine] = await withTimeout(
      Promise.all([child.exitCode, collectLastJsonLine(child.stdout)]),
      timeoutMs,
      () => {
        timedOut = true
        try {
          child.kill('SIGKILL')
        } catch {
          /* best effort */
        }
      },
    )
    if (timedOut) {
      return { ok: false, stage: 'timeout', error: `sidecar exceeded ${timeoutMs} ms`, exitCode: null }
    }

    let receipt: RawReceipt | null = null
    if (stdoutLine) {
      try {
        receipt = JSON.parse(stdoutLine) as RawReceipt
      } catch {
        receipt = null
      }
    }

    if (exitCode === 0 && receipt && receipt.ok === true) {
      return { ...receipt, exitCode }
    }
    if (receipt) {
      // the script reported a structured failure (guard/build/export/parse)
      return { ...receipt, ok: false, exitCode }
    }
    const tail = (await stderrDrain).trim()
    return {
      ok: false,
      stage: 'spawn',
      error: `sidecar exited ${exitCode} without a JSON receipt${tail ? `: ${tail.slice(-200)}` : ''}`,
      exitCode,
    }
  } catch (err) {
    if (timedOut) {
      return { ok: false, stage: 'timeout', error: `sidecar exceeded ${timeoutMs} ms`, exitCode: null }
    }
    return {
      ok: false,
      stage: 'spawn',
      error: err instanceof Error ? err.message : String(err),
      exitCode: null,
    }
  }
}

/**
 * Run runner.py on a program file and map the outcome to a receipt.
 * Never throws for sidecar failures — failures are receipts.
 */
export async function runRunner(
  programPath: string,
  outGlbPath: string,
  cfg: SidecarConfig,
): Promise<SidecarReceipt> {
  const args = [programPath, '-o', outGlbPath]
  if (cfg.seed !== undefined) args.push('--seed', String(Math.trunc(cfg.seed)))
  return runPythonScript(cfg.runnerPath, args, cfg)
}

/**
 * Guard → write temp program → run sidecar → parse GLB in Node.
 * The TS guard pre-filters; the runner's AST guard remains the authority.
 */
export async function compileProgram(
  source: string,
  cfg: SidecarConfig,
  workDir?: string,
): Promise<CompileResult> {
  const guard = guardProgram(source)
  if (!guard.ok) {
    return {
      receipt: {
        ok: false,
        stage: 'guard',
        error: formatViolations(guard),
        exitCode: 2,
      },
      parts: [],
      totalBboxMm: null,
    }
  }

  const dir = workDir ?? (await mkdtemp(join(tmpdir(), 'sprue-')))
  try {
    const programPath = join(dir, 'program.py')
    const outGlbPath = join(dir, 'asset.glb')
    await writeFile(programPath, source, 'utf8')

    const receipt = await runRunner(programPath, outGlbPath, cfg)
    if (!receipt.ok) {
      return { receipt, parts: [], totalBboxMm: null }
    }

    try {
      const glb = await readFile(outGlbPath)
      const summary = parseGlbSummary(glb)
      return {
        receipt,
        parts: summary.parts,
        totalBboxMm: summary.totalBboxMm,
        glb: new Uint8Array(glb),
      }
    } catch (err) {
      return {
        receipt: {
          ...receipt,
          ok: false,
          stage: 'glb',
          error: err instanceof Error ? err.message : String(err),
        },
        parts: [],
        totalBboxMm: null,
      }
    }
  } finally {
    // The auto-created temp dir is an implementation detail of compileProgram:
    // always reap it (success, GLB-read failure, and runner failure alike) so we
    // never leak /tmp/sprue-* dirs. A caller-supplied workDir belongs to the
    // caller, so it is never touched here.
    if (!workDir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export interface ViewReceipt extends RawReceipt {
  exitCode: number | null
  views?: string[]
}

/**
 * Render the four canonical Dust views (A/B/C/D) of an uploaded .glb/.stl
 * via sidecar/render-views.py. Canonical angles (research doc):
 * A: az 45° el +30° · B: az 225° el +30° · C: az 135° el +15° · D: az 315° el +60°
 */
export async function renderGlbViews(
  inputPath: string,
  outDir: string,
  cfg: SidecarConfig & { renderPath?: string; size?: number },
): Promise<ViewReceipt> {
  const renderPath = cfg.renderPath ?? join(cfg.runnerPath, '..', 'render-views.py')
  const renderDevice = cfg.renderDevice ?? 'cpu'
  const mergedEnv = renderDevice === 'cpu' ? { ...BLENDER_CPU_SAFE_ENV, ...cfg.env } : cfg.env
  const receipt = await runPythonScript(
    renderPath,
    [inputPath, '--out-dir', outDir, '--size', String(cfg.size ?? 512)],
    { ...cfg, env: mergedEnv, timeoutMs: cfg.timeoutMs ?? 60_000 },
  )
  return receipt as ViewReceipt
}