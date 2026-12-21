/**
 * Host face tests — apply() against a mock Cordis ctx (no real dsh host).
 * Proves: 10 tools + 9 routes registered with closed schemas and disposers,
 * health/generate routes answer, method enforcement, fail-open observer.
 * The store dir is temp — no writes to the real ~/.dsh.
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const hostPath = new URL('../lib/index.js', import.meta.url)
const mod = await import(hostPath.href)

// Test self-cleanup (M6.5): every mkdtemp'd store dir is swept at process exit.
const tempStoreDirs = new Set()
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempStoreDirs.add(dir)
  return dir
}
after(() => {
  for (const dir of tempStoreDirs) rmSync(dir, { recursive: true, force: true })
  tempStoreDirs.clear()
})

function mockRes() {
  const res = {
    headersSent: false,
    _status: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v
    },
    end(chunk) {
      this.body = chunk
      this.headersSent = true
    },
  }
  Object.defineProperty(res, 'statusCode', {
    get() {
      return this._status
    },
    set(v) {
      this._status = v
    },
  })
  return res
}

function mockReq({ method = 'GET', url = '/', body = '' } = {}) {
  const listeners = {}
  const req = {
    method,
    url,
    on(ev, fn) {
      (listeners[ev] ??= []).push(fn)
      if (ev === 'end') {
        queueMicrotask(() => {
          for (const f of listeners.data ?? []) f(Buffer.from(body))
          for (const f of listeners.end) f()
        })
      }
    },
    destroy() {},
  }
  return req
}

function makeCtx() {
  const routes = []
  const tools = []
  const disposers = []
  const ctx = {
    config: {},
    logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
    effect(fn, _label) {
      const d = fn()
      assert.equal(typeof d, 'function', 'effect fn must return a disposer')
      disposers.push(d)
      return d
    },
    tools: {
      register(tool) {
        tools.push(tool)
        return () => {}
      },
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
  }
  return { ctx, routes, tools, disposers }
}

test('live-state routes are cache-busted: Cache-Control no-store (stale-pane fix)', async () => {
  const storeDir = makeTempDir('sprue-cache-')
  const { ctx, routes } = makeCtx()
  mod.apply(ctx, {
    storeDir,
    exportDir: join(storeDir, 'exports'),
    draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' },
    pythonBin: join(storeDir, 'no-such-python'),
  })

  // state: the pane polls every 2 s; a cached state JSON freezes rev → viewer never reloads
  const stateRoute = routes.find((r) => r.path === '/api/sprue/state')
  const res1 = mockRes()
  await stateRoute.handler(mockReq(), res1)
  assert.equal(res1.statusCode, 200)
  assert.equal(res1.headers['cache-control'], 'no-store', 'state poll must never be served stale')
  assert.ok(res1.headers.etag, 'state poll returns ETag for 304 short-circuit')

  // If-None-Match matching ETag returns 304 Not Modified
  const res304 = mockRes()
  const req304 = mockReq()
  req304.headers = { 'if-none-match': res1.headers.etag }
  await stateRoute.handler(req304, res304)
  assert.equal(res304.statusCode, 304)

  // glb: no build yet → 404 via sendJson, still no-store (the 200 path sets the same header)
  const glbRoute = routes.find((r) => r.path === '/api/sprue/glb')
  const res2 = mockRes()
  await glbRoute.handler(mockReq(), res2)
  assert.equal(res2.statusCode, 404)
  assert.equal(res2.headers['cache-control'], 'no-store')
})

test('module exports the dsh plugin surface', () => {
  assert.equal(typeof mod.apply, 'function')
  assert.equal(mod.name, 'dsh-sprue')
  assert.ok(Array.isArray(mod.inject))
})

test('apply registers 16 tools + 17 routes with disposers', async () => {
  const storeDir = makeTempDir('sprue-host-')
  const { ctx, routes, tools, disposers } = makeCtx()

  mod.apply(ctx, {
    storeDir,
    exportDir: join(storeDir, 'exports'),
    draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' },
    pythonBin: join(storeDir, 'no-such-python'),
  })

  // routes: 17 exact paths (including live WebGL snapshot relay)
  const paths = routes.map((r) => r.path).sort()
  assert.deepEqual(paths, [
    '/api/sprue/asset',
    '/api/sprue/build',
    '/api/sprue/compress',
    '/api/sprue/export',
    '/api/sprue/generate',
    '/api/sprue/glb',
    '/api/sprue/health',
    '/api/sprue/model',
    '/api/sprue/restore',
    '/api/sprue/revs',
    '/api/sprue/scene',
    '/api/sprue/scenes',
    '/api/sprue/snapshot/pending',
    '/api/sprue/snapshot/submit',
    '/api/sprue/state',
    '/api/sprue/undo',
    '/api/sprue/upload',
  ])
  for (const r of routes) {
    assert.equal(r.kind, 'exact')
    assert.equal(typeof r.handler, 'function')
  }

  // tools: 16 sprue_* tools, closed schemas, 3-category catalog prefix, render + execute present
  const toolNames = tools.map((t) => t.name).sort()
  assert.deepEqual(toolNames, [
    'sprue_api',
    'sprue_build',
    'sprue_compress',
    'sprue_export',
    'sprue_generate',
    'sprue_health',
    'sprue_import',
    'sprue_inspect',
    'sprue_load',
    'sprue_patch_part',
    'sprue_pilot',
    'sprue_preview',
    'sprue_read_part',
    'sprue_remove',
    'sprue_save',
    'sprue_scene',
  ])
  // 3-category linguistic catalog convention below `sprue_*` top-level
  assert.ok(mod.SPRUE_TOOL_CATALOGS, 'SPRUE_TOOL_CATALOGS exported')
  assert.deepEqual(Object.keys(mod.SPRUE_TOOL_CATALOGS).sort(), ['draft', 'pilot', 'store'])
  const draftSet = new Set(mod.SPRUE_TOOL_CATALOGS.draft)
  const storeSet = new Set(mod.SPRUE_TOOL_CATALOGS.store)
  const pilotSet = new Set(mod.SPRUE_TOOL_CATALOGS.pilot)
  for (const t of tools) {
    assert.ok(t.description.length > 20, `${t.name} has a real description`)
    if (draftSet.has(t.name)) {
      assert.ok(t.description.startsWith('[sprue · draft]'), `${t.name} carries [sprue · draft] catalog tag`)
    } else if (storeSet.has(t.name)) {
      assert.ok(t.description.startsWith('[sprue · store]'), `${t.name} carries [sprue · store] catalog tag`)
    } else if (pilotSet.has(t.name)) {
      assert.ok(t.description.startsWith('[sprue · pilot]'), `${t.name} carries [sprue · pilot] catalog tag`)
    } else {
      assert.fail(`${t.name} missing from SPRUE_TOOL_CATALOGS`)
    }
    assert.equal(t.parameters.type, 'object')
    assert.equal(t.parameters.additionalProperties, false, `${t.name} schema is closed`)
    for (const required of t.parameters.required ?? []) {
      assert.ok(t.parameters.properties?.[required], `${t.name}: required "${required}" missing from properties`)
    }
    assert.equal(t.output.schema.type, 'object')
    assert.equal(typeof t.output.render, 'function')
    assert.equal(typeof t.execute, 'function')
  }
  // M7: sprue_generate exposes contextPart + editInstruction on its closed schema
  const genTool = tools.find((t) => t.name === 'sprue_generate')
  assert.ok(genTool.parameters.properties.contextPart, 'sprue_generate has contextPart')
  assert.ok(genTool.parameters.properties.editInstruction, 'sprue_generate has editInstruction')
  // P0 guardrail: sprue_export warns never to use it for previewing
  const expTool = tools.find((t) => t.name === 'sprue_export')
  assert.match(expTool.description, /sprue_preview/)

  // disposers: 16 tools + 17 routes, all callable
  assert.equal(disposers.length, 33)
  for (const d of disposers) assert.equal(typeof d, 'function')

  // sprue_api: read-only reference tool returns verified sand3d 1.7.0 docs by topic
  const apiTool = tools.find((t) => t.name === 'sprue_api')
  const apiAll = await apiTool.execute({})
  assert.equal(apiAll.ok, true)
  assert.equal(apiAll.sand3dVersion, '1.7.0')
  assert.equal(apiAll.topic, 'all')
  assert.match(apiAll.reference, /cylinder\(name, d, h\)/)
  assert.match(apiAll.reference, /opacity=/)
  const apiWater = await apiTool.execute({ topic: 'water' })
  assert.equal(apiWater.ok, true)
  assert.equal(apiWater.topic, 'water')
  assert.match(apiWater.reference, /s3d\.waves/)
  assert.ok(apiWater.reference.length < apiAll.reference.length, 'scoped topic is more compact than all')

  // health route → 200 with store/provider/observer shape
  const healthRoute = routes.find((r) => r.path === '/api/sprue/health')
  const res = mockRes()
  await healthRoute.handler(mockReq(), res)
  assert.equal(res.statusCode, 200)
  const health = JSON.parse(res.body)
  assert.equal(health.ok, true)
  assert.equal(health.plugin, 'dsh-sprue')
  assert.equal(health.store.rev, 0)
  assert.equal(health.sidecar.available, false)
  assert.equal(health.provider.baseUrl, 'http://127.0.0.1:9/v1')
  assert.equal(health.observerErrors, 0)

  // generate route with unreachable provider → fail-open 200, stage draft
  const genRoute = routes.find((r) => r.path === '/api/sprue/generate')
  const res2 = mockRes()
  await genRoute.handler(mockReq({ method: 'POST', url: '/api/sprue/generate', body: '{"prompt":"x"}' }), res2)
  assert.equal(res2.statusCode, 200)
  const gen = JSON.parse(res2.body)
  assert.equal(gen.ok, false)
  assert.equal(gen.stage, 'draft')

  // …and the observer recorded it (fail-open ≠ fail-silent)
  const res3 = mockRes()
  await healthRoute.handler(mockReq(), res3)
  const health2 = JSON.parse(res3.body)
  assert.equal(health2.observerErrors, 1)
  assert.equal(health2.lastObserverError.where, 'generate.draft')

  // state route: GET ok, other methods 405
  const stateRoute = routes.find((r) => r.path === '/api/sprue/state')
  const res4 = mockRes()
  await stateRoute.handler(mockReq({ method: 'GET', url: '/api/sprue/state' }), res4)
  assert.equal(res4.statusCode, 200)
  assert.equal(JSON.parse(res4.body).rev, 0)
  const res5 = mockRes()
  await stateRoute.handler(mockReq({ method: 'POST', url: '/api/sprue/state' }), res5)
  assert.equal(res5.statusCode, 405)

  // glb route with no build → 404 JSON
  const glbRoute = routes.find((r) => r.path === '/api/sprue/glb')
  const res6 = mockRes()
  await glbRoute.handler(mockReq({ method: 'GET', url: '/api/sprue/glb' }), res6)
  assert.equal(res6.statusCode, 404)
  assert.equal(JSON.parse(res6.body).ok, false)

  // tool execute: inspect on empty store
  const inspect = tools.find((t) => t.name === 'sprue_inspect')
  const st = await inspect.execute({})
  assert.equal(st.rev, 0)
  assert.equal(st.hasBuild, false)

  // tool execute: urdf export → clean v0.1 error, no throw
  const exportTool = tools.find((t) => t.name === 'sprue_export')
  const ex = await exportTool.execute({ format: 'urdf' })
  assert.equal(ex.ok, false)
  assert.match(ex.error, /URDF/)

  // tool execute: import with missing path → fail-open error object
  const importTool = tools.find((t) => t.name === 'sprue_import')
  const imp = await importTool.execute({})
  assert.equal(imp.ok, false)
  assert.match(imp.error, /path is required/)

  // teardown clean
  for (const d of disposers.reverse()) await d()
})

test('apply fails open on invalid config (no throw, nothing registered)', () => {
  const { ctx, routes, tools } = makeCtx()
  mod.apply(ctx, { bogus: true })
  assert.equal(routes.length, 0)
  assert.equal(tools.length, 0)
})

test('apply works without a tools service (routes still register)', () => {
  const storeDir = makeTempDir('sprue-host2-')
  const { ctx, routes } = makeCtx()
  delete ctx.tools
  mod.apply(ctx, { storeDir, draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' } })
  assert.equal(routes.length, 17)
})

test('DELETE /api/sprue/model removes the active model; method + missing-model guards', async () => {
  const storeDir = makeTempDir('sprue-host3-')
  const { ctx, routes, tools } = makeCtx()
  mod.apply(ctx, {
    storeDir,
    exportDir: join(storeDir, 'exports'),
    draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' },
  })

  // seed an active model with history
  const modelDir = join(storeDir, 'current')
  mkdirSync(join(modelDir, 'revs'), { recursive: true })
  writeFileSync(
    join(modelDir, 'meta.json'),
    JSON.stringify({
      id: 'current',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      rev: 2,
      history: [],
    }),
  )

  const route = routes.find((r) => r.path === '/api/sprue/model')
  assert.ok(route, 'model route must be registered')

  // sprue_remove tool: explicit modelId, fail-open on missing model first…
  const removeTool = tools.find((t) => t.name === 'sprue_remove')
  assert.ok(removeTool, 'sprue_remove must be registered')
  assert.deepEqual(removeTool.parameters.required, ['modelId'])
  const missingTool = await removeTool.execute({ modelId: 'never-existed' })
  assert.equal(missingTool.ok, false)

  // …then DELETE the seeded model via the tool → 200-equivalent ok body
  const removed = await removeTool.execute({ modelId: 'current' })
  assert.equal(removed.ok, true)
  assert.equal(removed.rev, 2)
  assert.equal(existsSync(modelDir), false, 'model dir must be deleted by the tool')

  // route DELETE on an already-empty store → 422 fail-open error body
  const res = mockRes()
  await route.handler(mockReq({ method: 'DELETE', url: '/api/sprue/model' }), res)
  assert.equal(res.statusCode, 422)
  assert.equal(JSON.parse(res.body).ok, false)

  // wrong method → 405
  const res2 = mockRes()
  await route.handler(mockReq({ method: 'GET', url: '/api/sprue/model' }), res2)
  assert.equal(res2.statusCode, 405)
})

test('Cordis 5 strict Proxy: tools and webServer both register via ctx.inject without throwing', async () => {
  const storeDir = makeTempDir('sprue-host-cordis5-')
  const routes = []
  const tools = []
  const disposers = []

  const makeStrictCtx = (injected = new Set()) =>
    new Proxy(
      {
        config: {},
        logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
        effect(fn) {
          const d = fn()
          disposers.push(d)
          return d
        },
        inject(deps, cb) {
          cb(makeStrictCtx(new Set([...injected, ...deps])))
          return () => {}
        },
      },
      {
        get(target, prop) {
          if (prop === 'tools' || prop === 'webServer') {
            if (!injected.has(prop)) {
              throw new Error(`cannot get property "${String(prop)}" without inject`)
            }
            return prop === 'tools'
              ? { register(t) { tools.push(t); return () => {} } }
              : { register(r) { routes.push(r); return () => {} } }
          }
          return target[prop]
        },
      },
    )

  mod.apply(makeStrictCtx(), {
    storeDir,
    exportDir: join(storeDir, 'exports'),
    draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' },
  })

  assert.equal(tools.length, 16, 'all 16 sprue_* tools must register under strict Cordis 5 inject proxy')
  assert.equal(routes.length, 17, 'all 17 /api/sprue/* routes must register under strict Cordis 5 inject proxy')

  // health must report 0 observer errors
  const healthRoute = routes.find((r) => r.path === '/api/sprue/health')
  const res = mockRes()
  await healthRoute.handler(mockReq(), res)
  const health = JSON.parse(res.body)
  assert.equal(health.observerErrors, 0)
  assert.equal(health.lastObserverError, null)

  for (const d of disposers.reverse()) await d()
})

test('M1+L5: /api/sprue/asset serves uploaded STL across refresh and upload pre-checks Content-Length', async () => {
  const storeDir = makeTempDir('sprue-host-stl-')
  const { ctx, routes } = makeCtx()
  mod.apply(ctx, {
    storeDir,
    exportDir: join(storeDir, 'exports'),
    draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' },
    maxUploadBytes: 128,
  })

  // L5: oversized Content-Length rejected up front with 413
  const uploadRoute = routes.find((r) => r.path === '/api/sprue/upload')
  const res413 = mockRes()
  await uploadRoute.handler(
    { method: 'POST', url: '/api/sprue/upload?name=big.stl', headers: { 'content-length': '9999' }, async *[Symbol.asyncIterator]() {} },
    res413,
  )
  assert.equal(res413.statusCode, 413)

  // M1: seed an STL build and verify /api/sprue/asset serves it with model/stl + no-store
  const buildDir = join(storeDir, 'current', 'build')
  mkdirSync(buildDir, { recursive: true })
  const stlBytes = Buffer.from('solid test\nendsolid test\n', 'utf8')
  writeFileSync(join(buildDir, 'asset.stl'), stlBytes)
  const assetRoute = routes.find((r) => r.path === '/api/sprue/asset')
  const resAsset = mockRes()
  await assetRoute.handler(mockReq({ method: 'GET', url: '/api/sprue/asset' }), resAsset)
  assert.equal(resAsset.statusCode, 200)
  assert.equal(resAsset.headers['content-type'], 'model/stl')
  assert.equal(resAsset.headers['x-sprue-build-kind'], 'stl')
  assert.equal(resAsset.headers['cache-control'], 'no-store')
  assert.equal(resAsset.body.toString('utf8'), stlBytes.toString('utf8'))
})

test('P2+P3: studioMode trims redundant store tools and sprue_scene + /api/sprue/scene manage scene lifecycle', async () => {
  const storeDir = makeTempDir('sprue-scenes-')
  const { ctx, routes, tools } = makeCtx()
  mod.apply(ctx, {
    storeDir,
    exportDir: join(storeDir, 'exports'),
    draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' },
    studioMode: true,
  })

  // studioMode hides sprue_save/load/remove + unconfigured sprue_pilot (16 - 4 = 12 tools)
  const names = new Set(tools.map((t) => t.name))
  assert.equal(tools.length, 12)
  assert.equal(names.has('sprue_api'), true)
  assert.equal(names.has('sprue_compress'), true)
  assert.equal(names.has('sprue_scene'), true)
  assert.equal(names.has('sprue_save'), false)
  assert.equal(names.has('sprue_load'), false)
  assert.equal(names.has('sprue_remove'), false)
  assert.equal(names.has('sprue_pilot'), false)

  const sceneTool = tools.find((t) => t.name === 'sprue_scene')
  // Create new scene via tool
  const rNew = await sceneTool.execute({ action: 'new', scene: 'garden_set' })
  assert.equal(rNew.ok, true)
  assert.equal(rNew.activeScene, 'garden_set')

  // Seed a program in garden_set, then save_as -> garden_backup (defaults to snapshot-and-stay!)
  writeFileSync(join(storeDir, 'garden_set', 'program.py'), 'import sand3d as s3d\ndef pot():\n    return s3d.box("p", 10, 10, 10)\n')
  const rSaveAs = await sceneTool.execute({ action: 'save_as', scene: 'garden_backup', note: 'v1' })
  assert.equal(rSaveAs.ok, true)
  assert.equal(rSaveAs.savedScene, 'garden_backup')
  assert.equal(rSaveAs.activeScene, 'garden_set', 'save_as snapshots and stays on active scene by default')
  assert.equal(rSaveAs.switched, false)
  assert.equal(rSaveAs.fromScene, 'garden_set')

  // Explicit switchTo: true switches active scene to the snapshot
  const rSaveAsSwitch = await sceneTool.execute({ action: 'save_as', scene: 'garden_backup_2', note: 'v2', switchTo: true })
  assert.equal(rSaveAsSwitch.ok, true)
  assert.equal(rSaveAsSwitch.activeScene, 'garden_backup_2')
  assert.equal(rSaveAsSwitch.switched, true)

  // Target-scoped mutation guard: expectedScene mismatch refuses cleanly without mutating
  const patchTool = tools.find((t) => t.name === 'sprue_patch_part')
  const rMismatch = await patchTool.execute({
    source: 'import sand3d as s3d\ndef x():\n    return s3d.box("x", 10, 10, 10)\n',
    expectedScene: 'garden_set',
  })
  assert.equal(rMismatch.ok, false)
  assert.equal(rMismatch.stage, 'scene_mismatch')
  assert.equal(rMismatch.activeScene, 'garden_backup_2')

  // List scenes via HTTP GET /api/sprue/scenes
  const listRoute = routes.find((r) => r.path === '/api/sprue/scenes')
  const resList = mockRes()
  await listRoute.handler(mockReq({ method: 'GET', url: '/api/sprue/scenes' }), resList)
  const listed = JSON.parse(resList.body)
  assert.equal(listed.ok, true)
  assert.equal(listed.activeScene, 'garden_backup_2')
  assert.ok(listed.scenes.some((s) => s.id === 'garden_set'))
  assert.ok(listed.scenes.some((s) => s.id === 'garden_backup'))

  // Switch back to garden_set via HTTP POST /api/sprue/scene
  const sceneRoute = routes.find((r) => r.path === '/api/sprue/scene')
  const resSwitch = mockRes()
  await sceneRoute.handler(
    mockReq({ method: 'POST', url: '/api/sprue/scene', body: JSON.stringify({ action: 'switch', scene: 'garden_set' }) }),
    resSwitch,
  )
  assert.equal(resSwitch.statusCode, 200)
  assert.equal(JSON.parse(resSwitch.body).activeScene, 'garden_set')

  // Clear active scene via tool
  const rClear = await sceneTool.execute({ action: 'clear' })
  assert.equal(rClear.ok, true)
  assert.equal(rClear.activeScene, 'garden_set')
  assert.equal(rClear.rev, 0)
  assert.equal(rClear.hasBuild, false)

  // W1-01: on an empty/cleared stage, part-level patch rejects with stage=store,
  // while full-program patch (used by kitbox_load & plinth_compose) seeds rev 1.
  const partRes = await patchTool.execute({
    part: 'rim',
    source: 'def rim():\n    return s3d.box("r", 10, 10, 10)\n',
  })
  assert.equal(partRes.ok, false)
  assert.equal(partRes.stage, 'store')

  const fullRes = await patchTool.execute({
    source: 'import sand3d as s3d\ndef pot():\n    return s3d.box("p", 10, 10, 10)\n',
    note: 'kitbox: loaded pot',
  })
  // No blender venv in unit test, so build stage fails at spawn/sidecar (NOT stage=store)
  // and failed patches MUST NOT burn rev 1 or write broken program.py!
  assert.notEqual(fullRes.stage, 'store')
  assert.equal(fullRes.rev, 0)
  assert.equal(existsSync(join(storeDir, 'garden_set', 'program.py')), false)
})

test('Sprint A: Dust draftProvider is disabled by default in studioMode (opt-in endpoint preserved)', async () => {
  const storeDir = makeTempDir('sprue-no-dust-')
  const { ctx, tools, routes } = makeCtx()
  mod.apply(ctx, {
    storeDir,
    exportDir: join(storeDir, 'exports'),
    studioMode: true,
  })
  const names = new Set(tools.map((t) => t.name))
  assert.equal(names.has('sprue_generate'), false, 'sprue_generate hidden in studioMode when draftProvider is unset')
  assert.equal(names.has('sprue_patch_part'), true)

  const genRoute = routes.find((r) => r.path === '/api/sprue/generate')
  const res = mockRes()
  await genRoute.handler(
    mockReq({ method: 'POST', url: '/api/sprue/generate', body: JSON.stringify({ prompt: 'a cube' }) }),
    res,
  )
  const body = JSON.parse(res.body)
  assert.equal(body.ok, false)
  assert.equal(body.stage, 'config')
  assert.match(body.error, /disabled by default/i)

  // M3 clean HTTP export: GET /api/sprue/export streams GLB without creating exportDir on disk
  const exportDir = join(storeDir, 'exports')
  const buildDir = join(storeDir, 'current', 'build')
  mkdirSync(buildDir, { recursive: true })
  writeFileSync(join(buildDir, 'asset.glb'), Buffer.from('glTF\x02\x00\x00\x00\x0c\x00\x00\x00'))
  const expRoute = routes.find((r) => r.path === '/api/sprue/export')
  const resExp = mockRes()
  await expRoute.handler(mockReq({ method: 'GET', url: '/api/sprue/export?format=glb&name=clean_test' }), resExp)
  assert.equal(resExp.statusCode, 200)
  assert.equal(resExp.headers['content-type'], 'model/gltf-binary')
  assert.equal(existsSync(exportDir), false, 'HTTP export must never write into exportDir')

  // F8 / 5c backend: GET /api/sprue/revs lists revisions + def diffs
  const revsRoute = routes.find((r) => r.path === '/api/sprue/revs')
  const resRevs = mockRes()
  await revsRoute.handler(mockReq({ method: 'GET', url: '/api/sprue/revs' }), resRevs)
  const revsBody = JSON.parse(resRevs.body)
  assert.equal(revsBody.ok, true)
  assert.equal(Array.isArray(revsBody.revs), true)
})