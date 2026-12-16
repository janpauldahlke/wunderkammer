/**
 * dsh-wunderkammer-shell pure core — Project workspace store (~/Wunderkammer/Projects/{slug}/).
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface ProjectRecord {
  slug: string
  title: string
  dir: string
  createdAt: string
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/

export function slugifyProject(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!SLUG_RE.test(s)) {
    throw new Error(`wunderkammer: invalid project name ${JSON.stringify(raw)}`)
  }
  return s
}

export class ProjectStore {
  readonly projectsRoot: string

  constructor(projectsRoot: string) {
    this.projectsRoot = projectsRoot
  }

  async ensureProject(input: { title: string; slug?: string }): Promise<{ project: ProjectRecord; created: boolean }> {
    const title = input.title.trim() || 'Untitled Diorama'
    const slug = slugifyProject(input.slug?.trim() || title)
    const dir = join(this.projectsRoot, slug)
    const metaPath = join(dir, '.wunderkammer-project.json')
    await mkdir(join(dir, 'sprue-exports'), { recursive: true })
    try {
      const existing = JSON.parse(await readFile(metaPath, 'utf8')) as ProjectRecord
      return { project: { ...existing, dir }, created: false }
    } catch {
      const rec: ProjectRecord = { slug, title, dir, createdAt: new Date().toISOString() }
      await writeFile(metaPath, JSON.stringify(rec, null, 2), 'utf8')
      return { project: rec, created: true }
    }
  }

  async listProjects(): Promise<ProjectRecord[]> {
    await mkdir(this.projectsRoot, { recursive: true })
    const entries = await readdir(this.projectsRoot, { withFileTypes: true })
    const out: ProjectRecord[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const dir = join(this.projectsRoot, ent.name)
      try {
        const meta = JSON.parse(await readFile(join(dir, '.wunderkammer-project.json'), 'utf8')) as ProjectRecord
        out.push({ ...meta, dir })
      } catch {
        out.push({ slug: ent.name, title: ent.name, dir, createdAt: '' })
      }
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug))
  }
}
