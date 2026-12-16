/**
 * Content-addressed build cache — an in-memory LRU keyed by sha256(program
 * source).
 *
 * The sidecar is deterministic: the same Sand3D source always compiles to the
 * same GLB. So undo (restore-as-new-rev), no-change rebuilds, and future M10
 * variant switches can skip the ~400ms sidecar round-trip entirely when the
 * current source was already built. Bounded (default 50 entries) so a long
 * session cannot grow without limit.
 *
 * In-memory only by design: a server restart clears it. An on-disk cache under
 * $DSH_HOME/sprue-cache/<sha>/ is a deferred follow-up (handover §6).
 */
import { createHash } from 'node:crypto'
import type { Bbox, GlbPart } from './glb.ts'

/** sha256 hex digest of a program source — the cache key. */
export function programKey(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex')
}

/** What a successful compile produces, minus the receipt (build-time provenance). */
export interface CachedBuild {
  glb: Uint8Array
  parts: GlbPart[]
  totalBboxMm: Bbox | null
}

/**
 * Insertion-ordered LRU. `get` refreshes recency (delete + re-insert moves the
 * key to the end); `set` evicts the oldest entry once capacity is exceeded.
 * Map preserves insertion order, so the first key is always the LRU.
 */
export class BuildCache {
  private readonly map = new Map<string, CachedBuild>()
  private readonly cap: number

  constructor(cap = 50) {
    this.cap = cap
  }

  get(key: string): CachedBuild | undefined {
    const hit = this.map.get(key)
    if (hit !== undefined) {
      // refresh recency: re-insert at the end (most-recently-used)
      this.map.delete(key)
      this.map.set(key, hit)
    }
    return hit
  }

  set(key: string, value: CachedBuild): void {
    if (this.map.has(key)) this.map.delete(key)
    this.map.set(key, value)
    while (this.map.size > this.cap) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }

  get size(): number {
    return this.map.size
  }

  clear(): void {
    this.map.clear()
  }
}