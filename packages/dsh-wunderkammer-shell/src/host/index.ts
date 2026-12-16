/**
 * dsh-wunderkammer-shell host face — manages ~/Wunderkammer/Projects/{slug}/,
 * seeds a default "workbench" project on cold start, syncs workspaces into
 * ctx.workspaceRegistry, and exposes /api/wunderkammer-shell/*.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { ProjectStore } from '../core/index.ts'

export { ProjectStore } from '../core/index.ts'

export const name = 'dsh-wunderkammer-shell'
export const inject: string[] = []

function renderJson(_args: unknown, value: unknown) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
}

function sendJson(res: any, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('cache-control', 'no-store')
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-length', Buffer.byteLength(body))
  res.end(body)
}

function withOptionalService<T>(
  ctx: any,
  key: 'tools' | 'webServer' | 'workspaceRegistry',
  isValid: (v: unknown) => v is T,
  fn: (innerCtx: any, svc: T) => void,
): void {
  const read = (c: any): T | undefined => {
    try {
      const svc = c?.[key]
      return isValid(svc) ? svc : undefined
    } catch {
      return undefined
    }
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject([key], (innerCtx: any) => {
      const svc = read(innerCtx)
      if (svc) fn(innerCtx, svc)
    })
  } else {
    const svc = read(ctx)
    if (svc) fn(ctx, svc)
  }
}

export function apply(ctx: any, rawConfig?: Record<string, unknown>): void {
  const projectsRoot = resolve(
    typeof rawConfig?.projectsRoot === 'string' && rawConfig.projectsRoot.trim()
      ? rawConfig.projectsRoot.trim()
      : process.env.WUNDERKAMMER_PROJECTS_ROOT?.trim() || join(homedir(), 'Wunderkammer', 'Projects'),
  )
  const store = new ProjectStore(projectsRoot)

  const api = {
    getProjectsRoot: () => projectsRoot,
    listProjects: () => store.listProjects(),
    ensureProject: (input: { title: string; slug?: string }) => store.ensureProject(input),
  }
  if (typeof ctx.provide === 'function') {
    try {
      ctx.provide('wunderkammerShell', api)
    } catch {
      /* fail-open */
    }
  }

  // Seed default "workbench" project & sync into workspaceRegistry
  withOptionalService<{ register?: (w: any) => Promise<any>; list?: () => any }>(
    ctx,
    'workspaceRegistry',
    (v): v is { register?: (w: any) => Promise<any>; list?: () => any } => Boolean(v && typeof v === 'object'),
    (_wCtx, registry) => {
      void (async () => {
        try {
          const existing = await store.listProjects()
          if (existing.length === 0) {
            await store.ensureProject({ title: 'Workbench', slug: 'workbench' })
          }
          const projects = await store.listProjects()
          if (typeof registry.register === 'function') {
            for (const p of projects) {
              await registry.register({ path: p.dir, name: p.title }).catch(() => undefined)
            }
          }
        } catch {
          /* fail-open on cold start */
        }
      })()
    },
  )

  withOptionalService<{ register(t: any): () => void }>(
    ctx,
    'tools',
    (v): v is { register(t: any): () => void } => Boolean(v && typeof (v as any).register === 'function'),
    (toolCtx, tools) => {
      const dispose = tools.register({
        name: 'studio_create_project',
        description:
          '[wunderkammer · shell] Create or open a named 3D diorama project folder under ~/Wunderkammer/Projects/{slug}/.',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', description: 'Human-readable project title (e.g. "Alpine Harbor Town").' },
            slug: { type: 'string', description: 'Optional lowercase folder slug.' },
          },
          required: ['title'],
        },
        output: { schema: { type: 'object' }, render: renderJson },
        execute: async (args: Record<string, unknown>) => {
          try {
            const res = await store.ensureProject({
              title: String(args.title ?? 'Untitled Diorama'),
              ...(typeof args.slug === 'string' ? { slug: args.slug } : {}),
            })
            return { ok: true, ...res }
          } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) }
          }
        },
      })
      toolCtx.effect(() => dispose, `${name}: tool studio_create_project`)
    },
  )

  withOptionalService<{ register(r: any): () => void }>(
    ctx,
    'webServer',
    (v): v is { register(r: any): () => void } => Boolean(v && typeof (v as any).register === 'function'),
    (routeCtx, webServer) => {
      const d1 = webServer.register({
        kind: 'exact',
        path: '/api/wunderkammer-shell/status',
        handler: async (_req: any, res: any) => {
          const projects = await store.listProjects()
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: '0.1.0',
            projectsRoot,
            projectCount: projects.length,
          })
        },
      })
      routeCtx.effect(() => d1, `${name}: route /api/wunderkammer-shell/status`)

      const d2 = webServer.register({
        kind: 'exact',
        path: '/api/wunderkammer-shell/projects',
        handler: async (_req: any, res: any) => {
          sendJson(res, 200, { ok: true, projects: await store.listProjects() })
        },
      })
      routeCtx.effect(() => d2, `${name}: route /api/wunderkammer-shell/projects`)
    },
  )
}
