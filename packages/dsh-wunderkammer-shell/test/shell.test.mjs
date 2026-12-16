import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'

const { ProjectStore, slugifyProject } = await import(new URL('../lib/core.mjs', import.meta.url).href)
const hostMod = await import(new URL('../lib/index.js', import.meta.url).href)

const dirs = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('ProjectStore scaffolds and lists Wunderkammer projects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wk-proj-'))
  dirs.push(dir)
  const store = new ProjectStore(dir)

  assert.equal(slugifyProject('Alpine City!'), 'alpine-city')
  const c1 = await store.ensureProject({ title: 'Alpine City' })
  assert.equal(c1.created, true)
  assert.equal(c1.project.slug, 'alpine-city')

  const c2 = await store.ensureProject({ title: 'Alpine City' })
  assert.equal(c2.created, false)

  const list = await store.listProjects()
  assert.equal(list.length, 1)
  assert.equal(list[0].slug, 'alpine-city')
})

test('dsh-wunderkammer-shell client bundle loads cleanly under ModuleLoader VM', () => {
  const clientCode = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  let loaded = null
  vm.runInNewContext(clientCode, {
    window: { __ModuleLoader__: { load: (e) => { loaded = e } } },
    console,
  })
  assert.equal(loaded.id, 'dsh-wunderkammer-shell')
  const exports = loaded.factory(() => new Proxy(() => null, { get: () => () => null }))
  assert.equal(typeof exports.apply, 'function')
})

test('dsh-wunderkammer-shell host provides service and registers project tool + routes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wk-host-'))
  dirs.push(dir)
  const tools = []
  const routes = []
  const provided = {}
  hostMod.apply(
    {
      provide: (k, v) => { provided[k] = v },
      effect: (fn) => fn(),
      tools: { register: (t) => { tools.push(t); return () => {} } },
      webServer: { register: (r) => { routes.push(r); return () => {} } },
    },
    { projectsRoot: dir },
  )
  assert.ok(provided.wunderkammerShell)
  assert.equal(tools.length, 1)
  assert.equal(routes.length, 2)
})
