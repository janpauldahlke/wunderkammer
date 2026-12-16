// src/host/index.ts
import { homedir } from "node:os";
import { join as join2, resolve } from "node:path";

// src/core/projects.ts
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
var SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/;
function slugifyProject(raw) {
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  if (!SLUG_RE.test(s)) {
    throw new Error(`wunderkammer: invalid project name ${JSON.stringify(raw)}`);
  }
  return s;
}
var ProjectStore = class {
  projectsRoot;
  constructor(projectsRoot) {
    this.projectsRoot = projectsRoot;
  }
  async ensureProject(input) {
    const title = input.title.trim() || "Untitled Diorama";
    const slug = slugifyProject(input.slug?.trim() || title);
    const dir = join(this.projectsRoot, slug);
    const metaPath = join(dir, ".wunderkammer-project.json");
    await mkdir(join(dir, "sprue-exports"), { recursive: true });
    try {
      const existing = JSON.parse(await readFile(metaPath, "utf8"));
      return { project: { ...existing, dir }, created: false };
    } catch {
      const rec = { slug, title, dir, createdAt: (/* @__PURE__ */ new Date()).toISOString() };
      await writeFile(metaPath, JSON.stringify(rec, null, 2), "utf8");
      return { project: rec, created: true };
    }
  }
  async listProjects() {
    await mkdir(this.projectsRoot, { recursive: true });
    const entries = await readdir(this.projectsRoot, { withFileTypes: true });
    const out = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
      const dir = join(this.projectsRoot, ent.name);
      try {
        const meta = JSON.parse(await readFile(join(dir, ".wunderkammer-project.json"), "utf8"));
        out.push({ ...meta, dir });
      } catch {
        out.push({ slug: ent.name, title: ent.name, dir, createdAt: "" });
      }
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  }
};

// src/host/index.ts
var name = "dsh-wunderkammer-shell";
var inject = [];
function renderJson(_args, value) {
  return [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("content-length", Buffer.byteLength(body));
  res.end(body);
}
function withOptionalService(ctx, key, isValid, fn) {
  const read = (c) => {
    try {
      const svc = c?.[key];
      return isValid(svc) ? svc : void 0;
    } catch {
      return void 0;
    }
  };
  if (typeof ctx.inject === "function") {
    ctx.inject([key], (innerCtx) => {
      const svc = read(innerCtx);
      if (svc) fn(innerCtx, svc);
    });
  } else {
    const svc = read(ctx);
    if (svc) fn(ctx, svc);
  }
}
function apply(ctx, rawConfig) {
  const projectsRoot = resolve(
    typeof rawConfig?.projectsRoot === "string" && rawConfig.projectsRoot.trim() ? rawConfig.projectsRoot.trim() : process.env.WUNDERKAMMER_PROJECTS_ROOT?.trim() || join2(homedir(), "Wunderkammer", "Projects")
  );
  const store = new ProjectStore(projectsRoot);
  const api = {
    getProjectsRoot: () => projectsRoot,
    listProjects: () => store.listProjects(),
    ensureProject: (input) => store.ensureProject(input)
  };
  if (typeof ctx.provide === "function") {
    try {
      ctx.provide("wunderkammerShell", api);
    } catch {
    }
  }
  withOptionalService(
    ctx,
    "workspaceRegistry",
    (v) => Boolean(v && typeof v === "object"),
    (_wCtx, registry) => {
      void (async () => {
        try {
          const existing = await store.listProjects();
          if (existing.length === 0) {
            await store.ensureProject({ title: "Workbench", slug: "workbench" });
          }
          const projects = await store.listProjects();
          if (typeof registry.register === "function") {
            for (const p of projects) {
              await registry.register({ path: p.dir, name: p.title }).catch(() => void 0);
            }
          }
        } catch {
        }
      })();
    }
  );
  withOptionalService(
    ctx,
    "tools",
    (v) => Boolean(v && typeof v.register === "function"),
    (toolCtx, tools) => {
      const dispose = tools.register({
        name: "studio_create_project",
        description: "[wunderkammer \xB7 shell] Create or open a named 3D diorama project folder under ~/Wunderkammer/Projects/{slug}/.",
        parameters: {
          type: "object",
          additionalProperties: false,
          properties: {
            title: { type: "string", description: 'Human-readable project title (e.g. "Alpine Harbor Town").' },
            slug: { type: "string", description: "Optional lowercase folder slug." }
          },
          required: ["title"]
        },
        output: { schema: { type: "object" }, render: renderJson },
        execute: async (args) => {
          try {
            const res = await store.ensureProject({
              title: String(args.title ?? "Untitled Diorama"),
              ...typeof args.slug === "string" ? { slug: args.slug } : {}
            });
            return { ok: true, ...res };
          } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
        }
      });
      toolCtx.effect(() => dispose, `${name}: tool studio_create_project`);
    }
  );
  withOptionalService(
    ctx,
    "webServer",
    (v) => Boolean(v && typeof v.register === "function"),
    (routeCtx, webServer) => {
      const d1 = webServer.register({
        kind: "exact",
        path: "/api/wunderkammer-shell/status",
        handler: async (_req, res) => {
          const projects = await store.listProjects();
          sendJson(res, 200, {
            ok: true,
            plugin: name,
            version: "0.1.0",
            projectsRoot,
            projectCount: projects.length
          });
        }
      });
      routeCtx.effect(() => d1, `${name}: route /api/wunderkammer-shell/status`);
      const d2 = webServer.register({
        kind: "exact",
        path: "/api/wunderkammer-shell/projects",
        handler: async (_req, res) => {
          sendJson(res, 200, { ok: true, projects: await store.listProjects() });
        }
      });
      routeCtx.effect(() => d2, `${name}: route /api/wunderkammer-shell/projects`);
    }
  );
}
export {
  ProjectStore,
  apply,
  inject,
  name
};
//# sourceMappingURL=index.js.map
