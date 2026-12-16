/**
 * Dust/Sand3D input contract — pure functions, zero I/O.
 *
 * The Dust model expects (model card law):
 * - fixed system message: "You are a Sandflow 3D model."
 * - user message: one-line JSON header (exact key order, no spaces, integer mm, z-up),
 *   blank line, then vision tokens / text description.
 * - images fitted: flattened onto white, w*h <= 512*512, both sides multiples of 32.
 */
import type { DustHeaderOptions } from '../shared/types.ts'

/** Build the Dust generation header: one-line JSON, exact key order, no spaces. */
export function buildDustHeader(options: DustHeaderOptions = {}): string {
  const task = options.task ?? 'generate'
  const lang = options.lang ?? 'sand3d'
  const version = options.version ?? '1.x.x'
  const form = options.form ?? 'parts'
  const joints = options.joints ?? false

  if (options.bbox !== undefined && options.largestDimension !== undefined) {
    throw new Error('dust header: bbox and largestDimension are mutually exclusive')
  }
  if (options.bbox !== undefined) {
    const { min, max } = options.bbox
    for (const v of [...min, ...max]) {
      if (!Number.isInteger(v)) throw new Error('dust header: bbox values must be integer mm')
    }
  }
  if (options.largestDimension !== undefined && !Number.isInteger(options.largestDimension)) {
    throw new Error('dust header: largestDimension must be integer mm')
  }

  const parts: string[] = [
    `"task":${JSON.stringify(task)}`,
    `"lang":${JSON.stringify(lang)}`,
    `"version":${JSON.stringify(version)}`,
    `"form":${JSON.stringify(form)}`,
    `"joints":${joints ? 'true' : 'false'}`,
  ]
  if (options.bbox !== undefined) {
    const { min, max } = options.bbox
    parts.push(`"bbox":{"min":[${min.join(',')}],"max":[${max.join(',')}]}`)
  }
  if (options.largestDimension !== undefined) {
    parts.push(`"largest_dimension":${options.largestDimension}`)
  }
  return `{${parts.join(',')}}`
}

/**
 * Extract a bare Sand3D program from model output: strip markdown code fences
 * and surrounding prose noise, keeping the Python body.
 */
export function stripCodeFences(text: string): string {
  const fenced = text.match(/```(?:python|py)?\s*\n([\s\S]*?)```/)
  const body = fenced ? fenced[1] : text
  return body.replace(/\s+$/, '') + '\n'
}

/** True when the program text looks like a Sand3D program (imports sand3d, defines >=1 def). */
export function looksLikeSand3d(program: string): boolean {
  return /import\s+sand3d|from\s+sand3d/.test(program) && /(^|\n)\s*def\s+\w+\s*\(/.test(program)
}

export interface FitResult {
  width: number
  height: number
}

/**
 * Dust image `fit` dimension calculator (pure):
 * - area capped at 512*512 px,
 * - both sides multiples of 32,
 * - never upscales except to reach the 32px floor.
 *
 * The host flattens transparency onto white before calling this (pixel work,
 * not dimension math).
 */
export function fitImageDimensions(width: number, height: number): FitResult {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('fitImageDimensions: width and height must be positive integers')
  }
  const MAX_AREA = 512 * 512
  const snap32 = (v: number): number => Math.max(32, Math.floor(v / 32) * 32)

  if (width * height <= MAX_AREA && width % 32 === 0 && height % 32 === 0) {
    return { width, height }
  }
  // scale down only (never upscale beyond the 32px floor)
  const scale = Math.min(1, Math.sqrt(MAX_AREA / (width * height)))
  return { width: snap32(width * scale), height: snap32(height * scale) }
}