/**
 * Clean decoupled FFmpeg video encoder API (pure Node, zero external deps).
 *
 * Designed behind a minimal `VideoEncoder` contract so it can be lifted verbatim
 * into a shared workspace package (e.g. `packages/dsh-media`) when another
 * Wunderkammer organ (such as `dsh-sprue` turntables) needs video encoding.
 *
 * TODO(tech-debt): Currently relies on system `ffmpeg` on PATH (or `FFMPEG_BIN`).
 * Add an explicit install/preflight script (e.g. `scripts/setup-ffmpeg.mjs`) or
 * optional bundled binary dependency (`ffmpeg-static` / managed Electron runtime)
 * before public shipping so fresh machines don't need manual ffmpeg installation.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { cpus } from 'node:os'
import { join } from 'node:path'

export interface FfmpegHealth {
  available: boolean
  bin: string
  version: string | null
  error?: string
}

export interface EncodeFramesInput {
  /** Directory containing rendered PNG frames. */
  framesDir: string
  /** printf-style frame filename pattern inside framesDir (default 'frame-%05d.png'). */
  framePattern?: string
  /** Output frame rate (fps). */
  fps: number
  /** Destination .mp4 file path. */
  outPath: string
  /** H.264 CRF quality (14..32, lower = sharper; default 18). */
  crf?: number
  /** libx264 preset (default 'medium'). */
  preset?: 'ultrafast' | 'superfast' | 'veryfast' | 'faster' | 'fast' | 'medium' | 'slow'
  /** Max FFmpeg worker threads (capped politely by default so background tasks aren't starved). */
  threads?: number
  /** Optional total frame count for percentage calculation. */
  totalFrames?: number
  /** Optional cancellation signal. */
  signal?: AbortSignal
  /** Optional live progress callback. */
  onProgress?: (info: { frame: number; totalFrames: number | null; pct: number | null }) => void
}

export interface EncodeFramesResult {
  ok: boolean
  outPath?: string
  bytes?: number
  elapsedMs: number
  cancelled?: boolean
  error?: string
}

export interface VideoEncoder {
  probe(): Promise<FfmpegHealth>
  encodeFrames(input: EncodeFramesInput): Promise<EncodeFramesResult>
}

export function resolveFfmpegBin(explicit?: string): string {
  return explicit?.trim() || process.env.FFMPEG_BIN?.trim() || 'ffmpeg'
}

export async function probeFfmpeg(explicitBin?: string): Promise<FfmpegHealth> {
  const bin = resolveFfmpegBin(explicitBin)
  return new Promise<FfmpegHealth>((resolveProbe) => {
    const child = nodeSpawn(bin, ['-version'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let settled = false
    const finish = (res: FfmpegHealth) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveProbe(res)
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
      finish({ available: false, bin, version: null, error: 'ffmpeg -version timed out' })
    }, 5_000)
    child.stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8')
      if (out.length > 4096) out = out.slice(0, 4096)
    })
    child.on('error', (err) => {
      finish({ available: false, bin, version: null, error: err.message })
    })
    child.on('exit', (code) => {
      if (code === 0) {
        const firstLine = out.split(/\r?\n/)[0]?.trim() || 'ffmpeg'
        finish({ available: true, bin, version: firstLine })
      } else {
        finish({ available: false, bin, version: null, error: `ffmpeg exited ${code}` })
      }
    })
  })
}

export async function encodeFrameSequence(
  input: EncodeFramesInput,
  explicitBin?: string,
): Promise<EncodeFramesResult> {
  const started = Date.now()
  const bin = resolveFfmpegBin(explicitBin)
  if (input.signal?.aborted) {
    return { ok: false, cancelled: true, elapsedMs: 0, error: 'export cancelled' }
  }

  const fps = Math.max(1, Math.min(60, Math.round(input.fps)))
  const crf = Math.max(14, Math.min(32, Math.round(input.crf ?? 18)))
  const preset = input.preset ?? 'medium'
  const defaultThreads = Math.max(1, Math.min(4, Math.floor((cpus().length || 2) / 2)))
  const threads = Math.max(1, Math.min(8, Math.round(input.threads ?? defaultThreads)))
  const pattern = join(input.framesDir, input.framePattern ?? 'frame-%05d.png')
  const totalFrames = typeof input.totalFrames === 'number' && input.totalFrames > 0 ? input.totalFrames : null

  // Scale filter ensures even dimensions required by yuv420p / H.264
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostats',
    '-progress',
    'pipe:1',
    '-framerate',
    String(fps),
    '-i',
    pattern,
    '-vf',
    'pad=ceil(iw/2)*2:ceil(ih/2)*2',
    '-c:v',
    'libx264',
    '-profile:v',
    'main',
    '-level',
    '3.1',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-color_range',
    'tv',
    '-movflags',
    '+faststart',
    '-threads',
    String(threads),
    input.outPath,
  ]

  return new Promise<EncodeFramesResult>((resolveEncode) => {
    const child = nodeSpawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    let progressBuf = ''
    let settled = false
    let cancelled = false

    const onAbort = () => {
      cancelled = true
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 1500).unref()
    }

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort()
      } else {
        input.signal.addEventListener('abort', onAbort, { once: true })
      }
    }

    const finish = (res: EncodeFramesResult) => {
      if (settled) return
      settled = true
      input.signal?.removeEventListener('abort', onAbort)
      resolveEncode(res)
    }

    child.stdout.on('data', (chunk: Buffer) => {
      progressBuf += chunk.toString('utf8')
      const lines = progressBuf.split(/\r?\n/)
      progressBuf = lines.pop() ?? ''
      for (const line of lines) {
        const m = /^frame=(\d+)/.exec(line.trim())
        if (m) {
          const frame = Number(m[1])
          if (Number.isFinite(frame)) {
            const pct = totalFrames ? Math.min(100, Math.round((frame / totalFrames) * 100)) : null
            input.onProgress?.({ frame, totalFrames, pct })
          }
        }
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 8192) stderr = stderr.slice(-8192)
    })

    child.on('error', (err) => {
      finish({ ok: false, elapsedMs: Date.now() - started, error: `ffmpeg spawn failed: ${err.message}` })
    })

    child.on('exit', async (code) => {
      const elapsedMs = Date.now() - started
      if (cancelled) {
        finish({ ok: false, cancelled: true, elapsedMs, error: 'export cancelled' })
        return
      }
      if (code !== 0) {
        const tail = stderr.trim().slice(-320)
        finish({
          ok: false,
          elapsedMs,
          error: `ffmpeg exited ${code}${tail ? `: ${tail}` : ''}`,
        })
        return
      }
      try {
        const st = await stat(input.outPath)
        finish({ ok: true, outPath: input.outPath, bytes: st.size, elapsedMs })
      } catch (err) {
        finish({
          ok: false,
          elapsedMs,
          error: `ffmpeg finished but output missing: ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    })
  })
}

export function createFfmpegEncoder(explicitBin?: string): VideoEncoder {
  return {
    probe: () => probeFfmpeg(explicitBin),
    encodeFrames: (input) => encodeFrameSequence(input, explicitBin),
  }
}
