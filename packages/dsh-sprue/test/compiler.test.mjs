import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHttpCompilerBackend, createLocalPythonBackend } from '../lib/core.mjs'
import { resolveSprueConfig, SprueService } from '../lib/index.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const COMPILER_SERVER = join(REPO_ROOT, 'services', 'sand3d-compiler', 'server.py')
const SIMPLE_GLB = readFileSync(join(HERE, 'fixtures', 'simple.glb'))

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}

function makeTempDir(prefix = 'sprue-compiler-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('HttpCompilerBackend: compile, renderViews, exportMesh, and health probe work with zero local Python', async () => {
  const seen = []
  const fetchImpl = async (url, init = {}) => {
    const reqUrl = String(url)
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
    seen.push({ url: reqUrl, method: init.method ?? 'GET', headers: init.headers, body })
    if (reqUrl.endsWith('/compile')) {
      return new Response(
        JSON.stringify({
          ok: true,
          receipt: { ok: true, function: 'stand', ms: { total: 42 } },
          glbBase64: SIMPLE_GLB.toString('base64'),
        }),
        { status: 200 },
      )
    }
    if (reqUrl.endsWith('/render-views')) {
      return new Response(
        JSON.stringify({
          ok: true,
          views: [
            { name: 'view-A.png', pngBase64: Buffer.from('PNG-A').toString('base64') },
            { name: 'view-B.png', pngBase64: Buffer.from('PNG-B').toString('base64') },
          ],
        }),
        { status: 200 },
      )
    }
    if (reqUrl.endsWith('/export-mesh')) {
      return new Response(
        JSON.stringify({
          ok: true,
          meshBase64: Buffer.from('solid mesh\nendsolid mesh\n').toString('base64'),
        }),
        { status: 200 },
      )
    }
    if (reqUrl.endsWith('/health')) {
      return new Response(
        JSON.stringify({ ok: true, versions: { python: '3.11', sand3d: '1.0.0' } }),
        { status: 200 },
      )
    }
    return new Response('not found', { status: 404 })
  }

  const backend = createHttpCompilerBackend({
    baseUrl: 'http://127.0.0.1:8083/',
    apiKey: 'secret-token',
    timeoutMs: 5_000,
    fetchImpl,
  })
  assert.equal(backend.kind, 'http')

  // 1. compile with explicit seed -> parses real GLB parts in Node
  const compiled = await backend.compile('import sand3d as s3d\ndef stand(): return s3d.box("b",10,10,10)\n', { seed: 42 })
  assert.equal(compiled.receipt.ok, true)
  assert.ok(compiled.glb instanceof Uint8Array)
  assert.ok(compiled.parts.length >= 1)
  assert.equal(seen[0].body.seed, 42)
  assert.equal(seen[0].headers.authorization, 'Bearer secret-token')

  // 2. renderViews writes returned PNGs to outDir
  const dir = makeTempDir()
  const assetPath = join(dir, 'asset.glb')
  writeFileSync(assetPath, SIMPLE_GLB)
  const stillsDir = join(dir, 'stills')
  const views = await backend.renderViews(assetPath, stillsDir, { size: 256 })
  assert.equal(views.ok, true)
  assert.equal(views.views.length, 2)
  assert.equal(readFileSync(views.views[0], 'utf8'), 'PNG-A')

  // 3. exportMesh writes returned STL bytes
  const stlOut = join(dir, 'model.stl')
  const exp = await backend.exportMesh(assetPath, stlOut, 'stl')
  assert.equal(exp.ok, true)
  assert.equal(existsSync(stlOut), true)
  assert.match(readFileSync(stlOut, 'utf8'), /solid mesh/)

  // 4. health probe returns remote versions
  const h = await backend.health({ probe: true })
  assert.equal(h.kind, 'http')
  assert.equal(h.available, true)
  assert.equal(h.versions.sand3d, '1.0.0')
})

test('HttpCompilerBackend: structured failure and unreachable host return receipts without throwing', async () => {
  const errBackend = createHttpCompilerBackend({
    baseUrl: 'http://127.0.0.1:8083',
    timeoutMs: 5_000,
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: false, receipt: { ok: false, stage: 'guard', error: 'bad import', line: 1 } }), {
        status: 422,
      }),
  })
  const r = await errBackend.compile('import os\n')
  assert.equal(r.receipt.ok, false)
  assert.equal(r.receipt.stage, 'guard')
  assert.equal(r.receipt.line, 1)

  const downBackend = createHttpCompilerBackend({
    baseUrl: 'http://127.0.0.1:9',
    timeoutMs: 5_000,
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED')
    },
  })
  const h = await downBackend.health({ probe: true })
  assert.equal(h.available, false)
  assert.match(h.error, /ECONNREFUSED/)
})

test('LocalPythonBackend passes explicit --seed to runner.py', async () => {
  let capturedArgs = null
  const spawnFn = (_cmd, args) => {
    capturedArgs = args
    const outIdx = args.indexOf('-o')
    if (outIdx !== -1 && args[outIdx + 1]) {
      writeFileSync(args[outIdx + 1], SIMPLE_GLB)
    }
    return {
      exitCode: Promise.resolve(0),
      stdout: (async function* () {
        yield Buffer.from(JSON.stringify({ ok: true, function: 'stand', bytes: SIMPLE_GLB.byteLength }) + '\n')
      })(),
      stderr: (async function* () {})(),
      kill: () => true,
    }
  }
  const backend = createLocalPythonBackend({
    pythonBin: '/fake/python',
    runnerPath: '/fake/runner.py',
    exportMeshPath: '/fake/export-mesh.py',
    timeoutMs: 5_000,
    spawnFn,
  })
  const res = await backend.compile('import sand3d as s3d\ndef stand(): return s3d.box("b",10,10,10)\n', { seed: 7 })
  assert.equal(res.receipt.ok, true)
  const seedIdx = capturedArgs.indexOf('--seed')
  assert.notEqual(seedIdx, -1)
  assert.equal(capturedArgs[seedIdx + 1], '7')
})

test('resolveSprueConfig resolves compilerProvider and SPRUE_COMPILER_URL; SprueService uses HTTP backend', async () => {
  const fromEnv = resolveSprueConfig({}, { SPRUE_COMPILER_URL: 'http://127.0.0.1:8083', SPRUE_COMPILER_API_KEY: 'k1' })
  assert.deepEqual(fromEnv.compiler, { baseUrl: 'http://127.0.0.1:8083', apiKey: 'k1' })

  const fromRaw = resolveSprueConfig({ compilerProvider: { baseUrl: 'https://build.example/api' } }, {})
  assert.deepEqual(fromRaw.compiler, { baseUrl: 'https://build.example/api' })

  assert.throws(() => resolveSprueConfig({ compilerProvider: { baseUrl: 'ftp://bad' } }, {}), /http\(s\) URL/)
  assert.throws(() => resolveSprueConfig({ compilerProvider: { nope: 1 } }, {}), /unknown compilerProvider key/)

  // SprueService wired purely over HTTP compiler — zero local Python required
  const dir = makeTempDir('sprue-svc-http-')
  const cfg = resolveSprueConfig({
    storeDir: join(dir, 'store'),
    exportDir: join(dir, 'exports'),
    draftProvider: { baseUrl: 'http://127.0.0.1:9/v1' },
    compilerProvider: { baseUrl: 'http://127.0.0.1:8083' },
  }, {})
  const svc = new SprueService(cfg, {
    fetchImpl: async (url) => {
      if (String(url).endsWith('/compile')) {
        return new Response(
          JSON.stringify({ ok: true, receipt: { ok: true, ms: { total: 12 } }, glbBase64: SIMPLE_GLB.toString('base64') }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    },
  })
  const patched = await svc.patch({ source: 'import sand3d as s3d\ndef stand(): return s3d.box("b",10,10,10)\n' })
  assert.equal(patched.ok, true)
  assert.equal(patched.rev, 1)
  const h = await svc.health()
  assert.equal(h.compiler.kind, 'http')
  assert.equal(h.compiler.available, true)
})

test('live sand3d-compiler HTTP daemon integrates with HttpCompilerBackend (health, auth, guard)', async (t) => {
  if (!existsSync(COMPILER_SERVER)) {
    t.skip('services/sand3d-compiler/server.py not present')
    return
  }
  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const apiKey = 'wave3-integration-key'
  const proc = spawn('python3', [COMPILER_SERVER], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      COMPILER_API_KEY: apiKey,
      COMPILER_QUIET: '1',
      COMPILER_SANDBOX: 'subprocess',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    const backend = createHttpCompilerBackend({ baseUrl, apiKey, timeoutMs: 10_000 })
    // Wait until /health responds
    let health = null
    for (let i = 0; i < 40; i++) {
      health = await backend.health({ probe: true })
      if (health.available) break
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(health.available, true, `compiler daemon failed to start: ${health.error ?? ''}`)
    assert.ok(health.versions?.python)

    // Unauthenticated probe must be rejected (401)
    const unauth = createHttpCompilerBackend({ baseUrl, timeoutMs: 5_000 })
    const unauthHealth = await unauth.health({ probe: true })
    assert.equal(unauthHealth.available, false)

    // Real runner.py AST guard via HTTP /compile
    const guarded = await backend.compile('import os\ndef bad(): return os.getcwd()\n', { seed: 0 })
    assert.equal(guarded.receipt.ok, false)
    assert.equal(guarded.receipt.stage, 'guard')
    assert.match(guarded.receipt.error, /os/)
  } finally {
    proc.kill('SIGTERM')
    await new Promise((r) => proc.once('exit', r))
  }
})
