/**
 * dsh-kitbox pure core — named Musterstück asset vault (<root>/assets/<slug>.py + index.json).
 *
 * Allows an agent or operator to draft single objects cleanly on dsh-sprue,
 * stash winners into the Kitbox by slug, and later compose them onto dsh-plinth
 * without ever overwriting the live scene or writing ad-hoc splice scripts.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  importMotionTrack,
  type ActionClipEnvelope,
  type ActionClipSummary,
  type ImportActionReceipt,
  type ImportMotionTrackInput,
} from './action.ts'
import { BUILTIN_PATTERN_MAP, BUILTIN_PATTERNS } from './patterns.ts'
import { KitboxVaultDb, type VaultQueryInput, type VaultQueryResult } from './vault-db.ts'

export interface KitboxBboxMm {
  min: [number, number, number]
  max: [number, number, number]
}

export interface KitboxAssetMeta {
  slug: string
  entryDef: string
  defs: string[]
  tags: string[]
  notes?: string
  bboxMm?: KitboxBboxMm | null
  chars: number
  updatedAt: string
}

export interface KitboxIndex {
  version: 1
  assets: Record<string, KitboxAssetMeta>
}

const SLUG_RE = /^[a-z][a-z0-9_-]{0,63}$/
const DEF_SIG_RE = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/gm
const PREFERRED_ROOTS = new Set(['scene', 'main', 'root'])
const ALLOWED_IMPORTS = new Set(['sand3d', 'numpy', 'math', 'random'])
const BANNED_CALL_RE = /\b(eval|exec|open|__import__|compile|globals|locals)\s*\(/

/**
 * Fast lightweight Sand3D safety guard for `kitbox_save(source=...)` so parallel
 * subagents catch forbidden imports or bare exec calls before assets hit the vault.
 */
export function validateKitboxSource(slug: string, source: string): void {
  const lines = source.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const impM = /^(?:import\s+([A-Za-z_][\w.]*)|from\s+([A-Za-z_][\w.]*)\s+import\b)/.exec(trimmed)
    if (impM) {
      const mod = (impM[1] ?? impM[2] ?? '').split('.')[0]!
      if (!ALLOWED_IMPORTS.has(mod)) {
        throw new Error(
          `kitbox: asset "${slug}" line ${i + 1} imports forbidden module "${mod}" (only sand3d, numpy, math, and random are allowed)`,
        )
      }
    }
    const callM = BANNED_CALL_RE.exec(trimmed)
    if (callM && !trimmed.includes(`.${callM[1]}`)) {
      throw new Error(
        `kitbox: asset "${slug}" line ${i + 1} uses forbidden call "${callM[1]}(...)"`,
      )
    }
  }
}

let tmpSeq = 0

async function atomicWrite(path: string, content: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

export function normalizeSlug(raw: string): string {
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+/, '')
  if (!SLUG_RE.test(s)) {
    throw new Error(`kitbox: invalid asset slug ${JSON.stringify(raw)} (must start with a-z, allowed a-z0-9_-, max 64 chars)`)
  }
  return s
}

/**
 * Extract one top-level `def <partName>():` (plus module-level imports, constants,
 * and transitively called helper defs) from a multi-def Sand3D program so
 * `kitbox_stash_current(part=...)` stashes a hero doll cleanly without manual retyping.
 */
export function extractPartStandaloneSource(fullSource: string, partName: string): { source: string; defName: string; includedDefs: string[] } {
  const lines = fullSource.split(/\r?\n/)
  const blocks: Array<{ kind: 'preamble' | 'def'; name?: string; text: string }> = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const defM = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/.exec(line)
    if (defM) {
      const start = i
      i++
      while (i < lines.length) {
        const cur = lines[i]!
        if (cur.trim() === '' || /^\s/.test(cur)) {
          i++
        } else {
          break
        }
      }
      blocks.push({ kind: 'def', name: defM[1]!, text: lines.slice(start, i).join('\n').trimEnd() })
    } else {
      const start = i
      i++
      while (i < lines.length && !/^def\s+[A-Za-z_]\w*\s*\(/.test(lines[i]!)) {
        i++
      }
      const chunk = lines.slice(start, i).join('\n').trimEnd()
      if (chunk.trim()) blocks.push({ kind: 'preamble', text: chunk })
    }
  }

  const defMap = new Map<string, string>()
  const defOrder: string[] = []
  for (const b of blocks) {
    if (b.kind === 'def' && b.name) {
      defMap.set(b.name, b.text)
      defOrder.push(b.name)
    }
  }

  const needle = partName.trim()
  const exact = defOrder.find((d) => d === needle) ?? defOrder.find((d) => d.toLowerCase() === needle.toLowerCase()) ?? defOrder.find((d) => d.replace(/^_+/, '').toLowerCase() === needle.replace(/^_+/, '').toLowerCase())
  if (!exact) {
    throw new Error(`kitbox: def "${partName}" not found in active program (defined: ${defOrder.join(', ') || '(none)'})`)
  }

  // BFS transitive helper defs referenced inside the target def
  const needed = new Set<string>([exact])
  const queue = [exact]
  while (queue.length > 0) {
    const cur = queue.shift()!
    const body = defMap.get(cur) ?? ''
    for (const candidate of defOrder) {
      if (needed.has(candidate)) continue
      const re = new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
      if (re.test(body)) {
        needed.add(candidate)
        queue.push(candidate)
      }
    }
  }

  const preamble = blocks.filter((b) => b.kind === 'preamble').map((b) => b.text).join('\n\n')
  const includedDefs = defOrder.filter((d) => needed.has(d))
  const defsCode = includedDefs.map((d) => defMap.get(d)!).join('\n\n')
  const wrapper = needed.has('scene') ? '' : `\ndef scene():\n    return ${exact}()\n`
  const parts = [preamble, wrapper.trim(), defsCode].filter(Boolean)
  return {
    source: parts.join('\n\n') + '\n',
    defName: exact,
    includedDefs,
  }
}

/** True when a Python parameter list can be invoked with 0 positional arguments. */
function isCallableZeroArg(rawParams: string): boolean {
  const cleaned = rawParams.replace(/#[^\n]*/g, '').trim()
  if (!cleaned) return true
  for (const part of cleaned.split(',')) {
    const p = part.trim()
    if (!p || p === '/' || p === '*' || p.startsWith('*')) continue
    if (!p.includes('=')) return false
  }
  return true
}

export function extractTopLevelDefs(source: string): string[] {
  const defs: string[] = []
  DEF_SIG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = DEF_SIG_RE.exec(source)) !== null) {
    defs.push(m[1]!)
  }
  return defs
}

/**
 * Resolve the zero-arg root entry def of a Sand3D asset (mirrors runner.py):
 * prefer zero-arg `scene` / `main` / `root`, else first zero-arg top-level def
 * (never a parameterized helper like `def J(v):` or `def mat_porc(ob):`), else defs[0].
 */
export function resolveEntryDef(source: string): string | null {
  const all: Array<{ name: string; zeroArg: boolean }> = []
  DEF_SIG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = DEF_SIG_RE.exec(source)) !== null) {
    all.push({ name: m[1]!, zeroArg: isCallableZeroArg(m[2] ?? '') })
  }
  if (all.length === 0) return null
  const preferred = all.find((d) => d.zeroArg && PREFERRED_ROOTS.has(d.name))
  if (preferred) return preferred.name
  const zeroArg = all.find((d) => d.zeroArg)
  if (zeroArg) return zeroArg.name
  return all[0]!.name
}

export class KitboxStore {
  readonly rootDir: string
  readonly vault: KitboxVaultDb
  private writeChain: Promise<void> = Promise.resolve()

  constructor(rootDir: string) {
    this.rootDir = rootDir
    this.vault = new KitboxVaultDb(rootDir)
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.writeChain
    let release!: () => void
    this.writeChain = new Promise<void>((resolve) => {
      release = resolve
    })
    return prev.then(fn).finally(release)
  }

  private assetPath(slug: string): string {
    return join(this.rootDir, 'assets', `${slug}.py`)
  }

  async save(input: {
    slug: string
    source: string
    tags?: string[]
    notes?: string
    bboxMm?: KitboxBboxMm | null
  }): Promise<KitboxAssetMeta> {
    return this.withLock(async () => {
      const slug = normalizeSlug(input.slug)
      const source = input.source.trimEnd() + '\n'
      validateKitboxSource(slug, source)
      const defs = extractTopLevelDefs(source)
      if (defs.length === 0) {
        throw new Error(
          `kitbox: asset "${slug}" contains no top-level def blocks — wrap your Sand3D geometry in a zero-arg function like: import sand3d as s3d / def ${slug}(): return s3d.group("${slug}", ...)`,
        )
      }
      await mkdir(join(this.rootDir, 'assets'), { recursive: true })
      const dst = this.assetPath(slug)
      const tmp = `${dst}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
      const prevMeta = this.vault.getAsset(slug)
      await writeFile(tmp, source, 'utf8')
      const meta: KitboxAssetMeta = {
        slug,
        entryDef: resolveEntryDef(source) ?? defs[0]!,
        defs,
        tags: (input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
        ...(input.notes ? { notes: input.notes.trim() } : {}),
        ...(input.bboxMm !== undefined ? { bboxMm: input.bboxMm } : {}),
        chars: source.length,
        updatedAt: new Date().toISOString(),
      }
      try {
        this.vault.upsertAsset(meta)
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => undefined)
        throw err
      }
      try {
        await rename(tmp, dst)
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => undefined)
        if (prevMeta) this.vault.upsertAsset(prevMeta)
        else this.vault.deleteAsset(slug)
        throw err
      }
      return meta
    })
  }

  async list(tag?: string, opts?: { includePatterns?: boolean }): Promise<KitboxAssetMeta[]> {
    const cleanTag = tag?.trim().toLowerCase()
    const merged = new Map<string, KitboxAssetMeta>()
    const wantPatterns = cleanTag === 'pattern' || opts?.includePatterns === true
    if (wantPatterns) {
      for (const p of BUILTIN_PATTERNS) merged.set(p.meta.slug, p.meta)
    }
    for (const a of this.vault.listAssets()) merged.set(a.slug, a)
    return Array.from(merged.values())
      .filter((a) => (!cleanTag ? true : a.tags.includes(cleanTag)))
      .sort((a, b) => a.slug.localeCompare(b.slug))
  }

  async get(slugRaw: string): Promise<{ meta: KitboxAssetMeta; source: string } | null> {
    const slug = normalizeSlug(slugRaw)
    const meta = this.vault.getAsset(slug)
    if (meta) {
      try {
        const source = await readFile(this.assetPath(slug), 'utf8')
        return { meta, source }
      } catch {
        return null
      }
    }
    const builtin = BUILTIN_PATTERN_MAP.get(slug)
    return builtin ? { meta: builtin.meta, source: builtin.source } : null
  }

  async fork(input: {
    fromSlug: string
    toSlug: string
    replacements?: Array<{ find: string; replace: string }>
    tags?: string[]
    notes?: string
    bboxMm?: KitboxBboxMm | null
  }): Promise<{ meta: KitboxAssetMeta; source: string; replacementsApplied: number }> {
    return this.withLock(async () => {
      const fromSlug = normalizeSlug(input.fromSlug)
      const toSlug = normalizeSlug(input.toSlug)
      const dbMeta = this.vault.getAsset(fromSlug)
      const baseMeta = dbMeta ?? BUILTIN_PATTERN_MAP.get(fromSlug)?.meta
      if (!baseMeta) {
        throw new Error(`kitbox: source asset "${fromSlug}" not found`)
      }
      let source = dbMeta
        ? await readFile(this.assetPath(fromSlug), 'utf8')
        : BUILTIN_PATTERN_MAP.get(fromSlug)!.source
      let replacementsApplied = 0
      for (const rep of input.replacements ?? []) {
        if (!rep.find) continue
        if (!source.includes(rep.find)) {
          throw new Error(`kitbox: fork replacement target ${JSON.stringify(rep.find)} not found in "${fromSlug}"`)
        }
        source = source.replaceAll(rep.find, rep.replace)
        replacementsApplied += 1
      }
      source = source.trimEnd() + '\n'
      const defs = extractTopLevelDefs(source)
      if (defs.length === 0) {
        throw new Error(`kitbox: forked asset "${toSlug}" contains no top-level def blocks`)
      }
      await mkdir(join(this.rootDir, 'assets'), { recursive: true })
      const dst = this.assetPath(toSlug)
      const tmp = `${dst}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`
      const prevMeta = this.vault.getAsset(toSlug)
      await writeFile(tmp, source, 'utf8')
      const nextTags =
        input.tags !== undefined
          ? input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean)
          : [...baseMeta.tags]
      const nextNotes = input.notes !== undefined ? input.notes.trim() : baseMeta.notes
      const nextBbox = input.bboxMm !== undefined ? input.bboxMm : baseMeta.bboxMm
      const meta: KitboxAssetMeta = {
        slug: toSlug,
        entryDef: resolveEntryDef(source) ?? defs[0]!,
        defs,
        tags: nextTags,
        ...(nextNotes ? { notes: nextNotes } : {}),
        ...(nextBbox !== undefined ? { bboxMm: nextBbox } : {}),
        chars: source.length,
        updatedAt: new Date().toISOString(),
      }
      try {
        this.vault.upsertAsset(meta)
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => undefined)
        throw err
      }
      try {
        await rename(tmp, dst)
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => undefined)
        if (prevMeta) this.vault.upsertAsset(prevMeta)
        else this.vault.deleteAsset(toSlug)
        throw err
      }
      return { meta, source, replacementsApplied }
    })
  }

  async remove(slugRaw: string): Promise<boolean> {
    return this.withLock(async () => {
      const slug = normalizeSlug(slugRaw)
      const prevMeta = this.vault.getAsset(slug)
      if (!prevMeta) return false
      const removed = this.vault.deleteAsset(slug)
      if (!removed) return false
      try {
        await rm(this.assetPath(slug), { force: true })
      } catch (err) {
        this.vault.upsertAsset(prevMeta)
        throw err
      }
      return true
    })
  }

  // --------------------------------------------------- Sealed Motion Clips

  async importAction(
    input: ImportMotionTrackInput & { dryRun?: boolean },
  ): Promise<ImportActionReceipt & { saved: boolean }> {
    const receipt = importMotionTrack(input)
    if (!receipt.ok || !receipt.clip || input.dryRun) {
      return { ...receipt, saved: false }
    }
    try {
      const summary = await this.withLock(async () => this.vault.saveAction(receipt.clip!))
      return { ...receipt, summary, saved: true }
    } catch (err) {
      return {
        ok: false,
        stage: 'seal',
        warnings: receipt.warnings,
        errors: [err instanceof Error ? err.message : String(err)],
        saved: false,
      }
    }
  }

  getAction(slugOrHash: string, pinnedHash?: string): ActionClipEnvelope | null {
    return this.vault.getAction(slugOrHash, pinnedHash)
  }

  listActions(opts?: { rigFamily?: string; tag?: string }): ActionClipSummary[] {
    return this.vault.listActions(opts)
  }

  async deleteAction(slugRaw: string): Promise<boolean> {
    return this.withLock(async () => this.vault.deleteAction(normalizeSlug(slugRaw)))
  }

  queryVault(input?: VaultQueryInput): VaultQueryResult {
    return this.vault.query(input)
  }

  close(): void {
    this.vault.close()
  }
}
