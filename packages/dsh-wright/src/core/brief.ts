/**
 * dsh-wright pure core — compaction-proof SceneBrief + hard .dsh/* store shield.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'

export type StudioMode = 'plan' | 'build' | 'review'
export type LockAuthority = 'auto' | 'human'

export interface SceneBrief {
  rev: number
  mode: StudioMode
  lockedBy: LockAuthority
  goal: string
  scale: string
  craftMode?: string
  hierarchy?: string[]
  zones: string[]
  palette: string[]
  constraints: string[]
  pinnedAssets: string[]
  updatedAt: string
}

const PROTECTED_RE = /(?:^|[/\\])\.dsh(?:[/\\](?:sprue|kitbox|plinth|wright)(?:[/\\]|$)|$)/i
const MUTATING_FS_TOOLS = new Set(['write', 'edit', 'apply_patch'])
const MUTATING_STUDIO_TOOLS = new Set([
  'sprue_patch_part',
  'sprue_generate',
  'sprue_import',
  'sprue_remove',
  'plinth_compose',
  'kitbox_save',
  'kitbox_stash_current',
  'kitbox_fork',
  'kitbox_load',
  'kitbox_remove',
])
const MUTATING_SCENE_ACTIONS = new Set(['new', 'clear', 'save_as'])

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

export function isProtectedStorePath(rawPath: unknown): boolean {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false
  const norm = normalize(rawPath.trim())
  return PROTECTED_RE.test(norm)
}

export function checkStoreShield(toolName: string, args: Record<string, unknown> | null | undefined): string | null {
  if (!MUTATING_FS_TOOLS.has(toolName)) return null
  const candidate = args?.file_path ?? args?.path ?? args?.target
  if (isProtectedStorePath(candidate)) {
    return `dsh-wright store shield: direct ${toolName} on protected Wunderkammer store (${String(candidate)}) is forbidden — use sprue_*, kitbox_*, plinth_*, or wright_* tools instead`
  }
  return null
}

/**
 * Regisseur-pattern human posture lock: when the human pins Plan or Review
 * (`lockedBy === 'human'`), deterministically block mutating 3D Studio tools
 * until the human switches back to Build or unlocks.
 */
export function checkPostureLock(
  brief: SceneBrief | null | undefined,
  toolName: string,
  args: Record<string, unknown> | null | undefined,
): string | null {
  if (!brief || brief.lockedBy !== 'human') return null
  if (brief.mode !== 'plan' && brief.mode !== 'review') return null
  const isMutatingScene =
    toolName === 'sprue_scene' &&
    typeof args?.action === 'string' &&
    MUTATING_SCENE_ACTIONS.has(args.action)
  if (MUTATING_STUDIO_TOOLS.has(toolName) || isMutatingScene) {
    return `dsh-wright posture lock: Studio is pinned to "${brief.mode}" by human — mutating tool "${toolName}" is blocked until unlocked or switched to "build"`
  }
  return null
}

export function createDefaultBrief(): SceneBrief {
  return {
    rev: 0,
    mode: 'build',
    lockedBy: 'auto',
    goal: '',
    scale: 'z-up mm',
    craftMode: '',
    hierarchy: [],
    zones: [],
    palette: [],
    constraints: [],
    pinnedAssets: [],
    updatedAt: new Date().toISOString(),
  }
}

/** Render compact <= 560-char KV-cache-safe SceneBrief compass. */
export function renderCompass(brief: SceneBrief, activeScene?: string | null): string {
  const parts = [
    `[WUNDERKAMMER · ${brief.mode.toUpperCase()}${brief.lockedBy === 'human' ? ' (PINNED)' : ''}]`,
    activeScene ? `Scene: ${activeScene}` : null,
    brief.craftMode ? `Craft: ${brief.craftMode}` : null,
    brief.goal ? `Goal: ${brief.goal}` : null,
    brief.scale ? `Scale: ${brief.scale}` : null,
    brief.hierarchy && brief.hierarchy.length > 0 ? `Tree: ${brief.hierarchy.slice(0, 6).join('; ')}` : null,
    brief.zones.length > 0 ? `Zones: ${brief.zones.join(', ')}` : null,
    brief.palette.length > 0 ? `Palette: ${brief.palette.join(', ')}` : null,
    brief.pinnedAssets.length > 0 ? `Kitbox: ${brief.pinnedAssets.slice(0, 12).join(', ')}` : null,
    brief.constraints.length > 0 ? `Rules: ${brief.constraints.join('; ')}` : null,
  ].filter(Boolean)
  const text = parts.join(' | ')
  return text.length > 560 ? `${text.slice(0, 557)}...` : text
}

export class WrightStore {
  readonly rootDir: string
  private writeChain: Promise<void> = Promise.resolve()
  private cached: SceneBrief | null = null

  constructor(rootDir: string) {
    this.rootDir = rootDir
  }

  /** Last known SceneBrief in memory (sync accessor for systemPrompt.context). */
  getCached(): SceneBrief | null {
    return this.cached
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.writeChain
    let release!: () => void
    this.writeChain = new Promise<void>((resolve) => {
      release = resolve
    })
    return prev.then(fn).finally(release)
  }

  private statePath(): string {
    return join(this.rootDir, 'state.json')
  }

  async read(): Promise<SceneBrief> {
    try {
      const raw = await readFile(this.statePath(), 'utf8')
      const parsed = JSON.parse(raw) as Partial<SceneBrief>
      const brief = { ...createDefaultBrief(), ...parsed }
      this.cached = brief
      return brief
    } catch {
      const brief = createDefaultBrief()
      this.cached = brief
      return brief
    }
  }

  async update(patch: Partial<Omit<SceneBrief, 'rev' | 'updatedAt'>>, actor: LockAuthority = 'auto'): Promise<SceneBrief> {
    return this.withLock(async () => {
      const cur = await this.read()
      if (patch.mode && patch.mode !== cur.mode && cur.lockedBy === 'human' && actor === 'auto') {
        throw new Error(`dsh-wright: mode is pinned to "${cur.mode}" by human — cannot shift to "${patch.mode}" automatically`)
      }
      const next: SceneBrief = {
        ...cur,
        ...patch,
        rev: cur.rev + 1,
        updatedAt: new Date().toISOString(),
      }
      await mkdir(this.rootDir, { recursive: true })
      await atomicWrite(this.statePath(), JSON.stringify(next, null, 2))
      this.cached = next
      return next
    })
  }
}
