/**
 * Program store — local persistence under a root dir (host passes
 * `.dsh/sprue/<id>/`): program.py, meta.json, revs/rev-NNN.py,
 * build/asset.glb, stills/*.png. Append-only revision history.
 *
 * Undo/redo (H7 fix, 2026-12-16): logical position is tracked with explicit
 * `undoStack`/`redoStack`/`head` in meta.json, while `meta.rev` stays
 * monotonic (`+= 1` per materialized state). Undo/redo each materialize the
 * target's content as a NEW rev (append-only history preserved) and move the
 * pointer via the stacks — never via `rev - 1` file arithmetic, which
 * ping-ponged between the last two states on repeated undo.
 */
import { link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

let tmpSeq = 0

/** Atomic file write via same-dir temp file + rename (prevents partial reads). */
async function atomicWriteFile(path: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
  try {
    if (typeof data === 'string') await writeFile(tmp, data, 'utf8')
    else await writeFile(tmp, data)
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

export interface StoreMeta {
  id: string
  createdAt: string
  updatedAt: string
  rev: number
  history: Array<{ rev: number; at: string; note?: string }>
  /** Logical head: rev whose content program.py holds (legacy meta: falls back to rev). */
  head?: number
  /** Revs undo may step back to (LIFO, popped from the end). */
  undoStack?: number[]
  /** Revs redo may step forward to (LIFO, popped from the end). */
  redoStack?: number[]
  /** When true, user muted mesh-count compression advisories for this scene to finish sculpting slowly. */
  compressMuted?: boolean
  /** Monotonic build counter used for escalating compression reminder cadence. */
  compressBuildCounter?: number
  /** Last deterministic compression summary (cleared automatically on next CAD rebuild). */
  lastCompression?: { at: string; fromMeshes: number; toMeshes: number; mergedBuckets: number } | null
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export class ProgramStore {
  readonly dir: string
  private readonly rootDir: string
  private readonly id: string

  constructor(rootDir: string, id: string) {
    if (!ID_RE.test(id)) {
      throw new Error(`ProgramStore: invalid id ${JSON.stringify(id)} (allowed: [A-Za-z0-9._-], first char alphanumeric)`)
    }
    this.rootDir = rootDir
    this.id = id
    this.dir = join(rootDir, id)
  }

  private revPath(rev: number): string {
    return join(this.dir, 'revs', `rev-${String(rev).padStart(3, '0')}.py`)
  }

  private async readMeta(): Promise<StoreMeta> {
    const metaPath = join(this.dir, 'meta.json')
    let raw: string
    try {
      raw = await readFile(metaPath, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        const existingRevs = await this.listRevs()
        const maxRev = existingRevs.length > 0 ? existingRevs[existingRevs.length - 1]! : 0
        const now = new Date().toISOString()
        return {
          id: this.id,
          createdAt: now,
          updatedAt: now,
          rev: maxRev,
          history: existingRevs.map((r) => ({ rev: r, at: now, note: 'reconstructed' })),
        }
      }
      throw err
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error(
        `ProgramStore(${this.id}): corrupt meta.json (invalid JSON) — refusing to overwrite; repair meta.json or reconstruct from revs/`,
      )
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as StoreMeta).rev !== 'number' ||
      !Number.isInteger((parsed as StoreMeta).rev) ||
      (parsed as StoreMeta).rev < 0 ||
      !Array.isArray((parsed as StoreMeta).history)
    ) {
      throw new Error(
        `ProgramStore(${this.id}): corrupt meta.json (invalid schema) — refusing to overwrite; repair meta.json or reconstruct from revs/`,
      )
    }
    return parsed as StoreMeta
  }

  private async writeMeta(meta: StoreMeta): Promise<void> {
    await atomicWriteFile(join(this.dir, 'meta.json'), JSON.stringify(meta, null, 2))
  }

  async init(): Promise<void> {
    await mkdir(join(this.dir, 'revs'), { recursive: true })
    await mkdir(join(this.dir, 'build'), { recursive: true })
    await mkdir(join(this.dir, 'stills'), { recursive: true })
    const metaPath = join(this.dir, 'meta.json')
    try {
      await stat(metaPath)
      // Validate existing meta.json without rewriting it on read
      await this.readMeta()
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        const meta = await this.readMeta()
        await this.writeMeta(meta)
      } else {
        throw err
      }
    }
  }

  /**
   * Logical undo/redo position. Legacy metas (no stacks) migrate to a linear
   * fallback: every rev before the head is undoable, nothing is redoable.
   */
  private positions(meta: StoreMeta): { head: number; undoStack: number[]; redoStack: number[] } {
    const head = meta.head ?? meta.rev
    const undoStack = meta.undoStack ?? Array.from({ length: Math.max(head - 1, 0) }, (_, i) => i + 1)
    return { head, undoStack: [...undoStack], redoStack: [...(meta.redoStack ?? [])] }
  }

  /**
   * Materialize `source` as the next monotonic rev and move the logical head
   * there. The stacks are supplied by the caller (save/undo/redo) so all three
   * paths share one write shape and `meta.rev` never goes backwards.
   */
  private async appendRev(
    source: string,
    note: string | undefined,
    stacks: { undoStack: number[]; redoStack: number[] },
  ): Promise<number> {
    await this.init()
    const meta = await this.readMeta()
    const existingRevs = await this.listRevs()
    const maxExisting = existingRevs.length > 0 ? existingRevs[existingRevs.length - 1]! : 0
    const rev = Math.max(meta.rev, maxExisting) + 1
    // Write immutable rev file exclusively first so existing rev numbers can never be reused
    await writeFile(this.revPath(rev), source, { encoding: 'utf8', flag: 'wx' })
    await atomicWriteFile(join(this.dir, 'program.py'), source)
    const at = new Date().toISOString()
    meta.rev = rev
    meta.head = rev
    meta.undoStack = stacks.undoStack
    meta.redoStack = stacks.redoStack
    meta.updatedAt = at
    meta.history.push({ rev, at, ...(note ? { note } : {}) })
    await this.writeMeta(meta)
    return rev
  }

  /**
   * Save program.py as the next revision; returns the new rev number.
   * Any fresh save extends the forward timeline and clears the redo branch.
   */
  async saveProgram(source: string, note?: string): Promise<number> {
    const meta = await this.readMeta()
    const { head, undoStack } = this.positions(meta)
    if (head >= 1) undoStack.push(head)
    return this.appendRev(source, note, { undoStack, redoStack: [] })
  }

  async loadProgram(): Promise<{ source: string; rev: number } | null> {
    let source: string
    try {
      source = await readFile(join(this.dir, 'program.py'), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw err
    }
    const meta = await this.readMeta()
    return { source, rev: meta.rev }
  }

  async listRevs(): Promise<number[]> {
    try {
      const entries = await readdir(join(this.dir, 'revs'))
      return entries
        .map((name) => name.match(/^rev-(\d+)\.py$/))
        .filter((m): m is RegExpMatchArray => m !== null)
        .map((m) => Number.parseInt(m[1]!, 10))
        .sort((a, b) => a - b)
    } catch {
      return []
    }
  }

  async readRev(rev: number): Promise<string | null> {
    try {
      return await readFile(this.revPath(rev), 'utf8')
    } catch {
      return null
    }
  }

  /** Restore an old revision's content as a NEW revision (append-only). */
  async restoreRev(rev: number): Promise<number> {
    const source = await readFile(this.revPath(rev), 'utf8')
    return this.saveProgram(source, `restored rev-${rev}`)
  }

  /**
   * Undo = step the logical head one state back (H7: stack-driven, never
   * `rev - 1` file arithmetic — that ping-ponged between the last two states).
   * The target's content is materialized as a new monotonic rev; the state we
   * left becomes redoable. Returns null when nothing to undo.
   */
  async undo(): Promise<number | null> {
    const meta = await this.readMeta()
    const { head, undoStack, redoStack } = this.positions(meta)
    if (undoStack.length === 0) return null
    const target = undoStack.pop()!
    const source = await readFile(this.revPath(target), 'utf8')
    if (head >= 1) redoStack.push(head)
    return this.appendRev(source, `restored rev-${target}`, { undoStack, redoStack })
  }

  /**
   * Redo = step the logical head one state forward along the redo branch
   * (materialized as a new monotonic rev, mirroring undo). Returns null when
   * nothing to redo — e.g. after a fresh save cleared the branch.
   */
  async redo(): Promise<number | null> {
    const meta = await this.readMeta()
    const { head, undoStack, redoStack } = this.positions(meta)
    if (redoStack.length === 0) return null
    const target = redoStack.pop()!
    const source = await readFile(this.revPath(target), 'utf8')
    if (head >= 1) undoStack.push(head)
    return this.appendRev(source, `redid rev-${target}`, { undoStack, redoStack })
  }

  async writeBuild(glb: Uint8Array): Promise<string> {
    return this.writeBuildFile('asset.glb', glb)
  }

  /** Write an arbitrary build asset (asset.glb | asset.stl) under build/ atomically. */
  async writeBuildFile(name: string, data: Uint8Array): Promise<string> {
    await mkdir(join(this.dir, 'build'), { recursive: true })
    const path = join(this.dir, 'build', name)
    await atomicWriteFile(path, data)
    return path
  }

  /**
   * Hardlink a build asset from another scene store (zero extra disk bytes on
   * `save_as` snapshots); falls back to copy if cross-device. Returns true when
   * the asset existed and was linked/copied.
   */
  async linkBuildFileFrom(sourceStore: ProgramStore, name: string): Promise<boolean> {
    const src = join(sourceStore.dir, 'build', name)
    try {
      await stat(src)
    } catch {
      return false
    }
    await mkdir(join(this.dir, 'build'), { recursive: true })
    const dst = join(this.dir, 'build', name)
    const tmp = `${dst}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
    try {
      await link(src, tmp)
      await rename(tmp, dst)
      return true
    } catch {
      await rm(tmp, { force: true }).catch(() => undefined)
      const data = await sourceStore.readBuildFile(name)
      if (!data) return false
      await this.writeBuildFile(name, data)
      return true
    }
  }

  async readBuild(): Promise<Uint8Array | null> {
    return this.readBuildFile('asset.glb')
  }

  async readBuildFile(name: string): Promise<Uint8Array | null> {
    try {
      return await readFile(join(this.dir, 'build', name))
    } catch {
      return null
    }
  }

  /** stat of a build asset — (mtimeMs, size) keys the state() parse cache. null if absent. */
  async statBuildFile(name: string): Promise<{ mtimeMs: number; size: number } | null> {
    try {
      const s = await stat(join(this.dir, 'build', name))
      return { mtimeMs: s.mtimeMs, size: s.size }
    } catch {
      return null
    }
  }

  async removeBuildFile(name: string): Promise<void> {
    await rm(join(this.dir, 'build', name), { force: true }).catch(() => undefined)
  }

  get buildDir(): string {
    return join(this.dir, 'build')
  }

  get stillsDir(): string {
    return join(this.dir, 'stills')
  }

  async writeStill(name: string, png: Uint8Array): Promise<string> {
    const safe = name.replace(/[^A-Za-z0-9._-]/g, '_')
    await mkdir(join(this.dir, 'stills'), { recursive: true })
    const path = join(this.dir, 'stills', `${safe}.png`)
    await writeFile(path, png)
    return path
  }

  async meta(): Promise<StoreMeta> {
    return this.readMeta()
  }

  async updateCompressionMeta(patch: {
    compressMuted?: boolean
    incrementBuildCounter?: boolean
    lastCompression?: StoreMeta['lastCompression']
  }): Promise<StoreMeta> {
    const meta = await this.readMeta()
    if (typeof patch.compressMuted === 'boolean') meta.compressMuted = patch.compressMuted
    if (patch.incrementBuildCounter) meta.compressBuildCounter = (meta.compressBuildCounter ?? 0) + 1
    if (patch.lastCompression !== undefined) meta.lastCompression = patch.lastCompression
    meta.updatedAt = new Date().toISOString()
    await this.writeMeta(meta)
    return meta
  }

  async hasBuild(): Promise<boolean> {
    return this.hasBuildFile('asset.glb')
  }

  async hasBuildFile(name: string): Promise<boolean> {
    try {
      const s = await stat(join(this.dir, 'build', name))
      return s.size > 0
    } catch {
      return false
    }
  }
}