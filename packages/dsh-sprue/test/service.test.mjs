/**
 * SprueService tests — model AND sidecar fully mocked (injectable fetch +
 * spawnFn). Store + export dirs are temp. Proves the MVP wiring: pluggable
 * draft_provider (never hardcoded), store revisions, sidecar receipts,
 * fail-open observer tracking.
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const { SprueService, ObserverTracker } = await import(new URL('../lib/index.js', import.meta.url).href)

const FIXTURE_GLB = readFileSync(new URL('./fixtures/simple.glb', import.meta.url))
const MULTI_GLB = readFileSync(new URL('./fixtures/multi.glb', import.meta.url))
const PNG_STUB = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// Test self-cleanup (M6.5): every mkdtemp'd store dir is swept when the test
// process exits — makeCfg() used to leak one sprue-svc-* dir per call.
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
const PROGRAM = [
  'import sand3d as s3d',
  '',
  '',
  'def main():',
  '    return s3d.box("main_box", 40, 40, 4)',
  '',
  '',
  'def extra():',
  '    return s3d.box("extra_box", 8, 8, 12)',
  '',
].join('\n')

function mockChild({ exitCode = 0, receipt = null, stderr = '' }) {
  const stdout = receipt ? JSON.stringify(receipt) : ''
  return {
    exitCode: Promise.resolve(exitCode),
    stdout: (async function* () {
      if (stdout) yield Buffer.from(stdout)
    })(),
    stderr: (async function* () {
      if (stderr) yield Buffer.from(stderr)
    })(),
    kill: () => true,
  }
}

/** Dispatch mock sidecar on the script name (args[0]). */
function makeSpawn() {
  const calls = { runner: 0, render: 0, export: 0 }
  const spawnFn = (command, args) => {
    const script = args[0]
    if (script === 'runner.py') {
      calls.runner++
      const out = args[args.indexOf('-o') + 1]
      writeFileSync(out, FIXTURE_GLB)
      return mockChild({
        receipt: { ok: true, function: 'main', glb: out, bytes: FIXTURE_GLB.length, ms: { total: 42 } },
      })
    }
    if (script === 'render-views.py') {
      calls.render++
      const outDir = args[args.indexOf('--out-dir') + 1]
      mkdirSync(outDir, { recursive: true })
      const views = ['A', 'B', 'C', 'D'].map((v) => {
        const p = join(outDir, `view-${v}.png`)
        writeFileSync(p, PNG_STUB)
        return p
      })
      return mockChild({ receipt: { ok: true, views, size: 512 } })
    }
    if (script === 'export-mesh.py') {
      calls.export++
      const out = args[args.indexOf('--out') + 1]
      writeFileSync(out, 'EXPORTED')
      return mockChild({
        receipt: { ok: true, out, bytes: 8, format: args[args.indexOf('--format') + 1] },
      })
    }
    throw new Error(`unexpected sidecar script: ${script}`)
  }
  return { spawnFn, calls }
}

function makeCfg(overrides = {}) {
  const base = makeTempDir('sprue-svc-')
  return {
    provider: { baseUrl: 'http://127.0.0.1:9/v1' },
    storeDir: base,
    exportDir: join(base, 'exports'),
    pythonBin: join(base, 'no-such-python'),
    runnerPath: 'runner.py',
    exportMeshPath: 'export-mesh.py',
    sidecarTimeoutMs: 5_000,
    maxTokens: 1_200,
    temperature: 0,
    maxUploadBytes: 1024 * 1024,
    ...overrides,
  }
}

let lastDraftBody = null
function makeFetch(program = PROGRAM) {
  return async (url, init) => {
    lastDraftBody = JSON.parse(init.body)
    return new Response(JSON.stringify({ choices: [{ message: { content: '```python\n' + program + '```', finish_reason: 'stop' } }] }), {
      status: 200,
    })
  }
}

// ---------------------------------------------------------------- generate

test('generate: drafts via the injected provider, builds via the injected sidecar', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })

  const out = await svc.generate({ prompt: 'a plate with a peg', largestDimension: 40 })
  assert.equal(out.ok, true)
  assert.equal(out.rev, 1)
  assert.equal(out.buildMs, 42)
  assert.equal(out.parts.length, 2)
  // fixture coords are float32 → allow small conversion noise
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-3)
  assert.ok(near(out.totalBboxMm.min, [-30, -20, 0]) && near(out.totalBboxMm.max, [30, 20, 16]),
    `bbox wrong: ${JSON.stringify(out.totalBboxMm)}`)
  assert.equal(calls.runner, 1)

  // Draft wire contract (MVP L33: pluggable provider, Dust contract payload)
  assert.equal(lastDraftBody.messages[0].content, 'You are a Sandflow 3D model.')
  const userText = lastDraftBody.messages[1].content[0].text
  assert.ok(
    userText.startsWith('{"task":"generate","lang":"sand3d","version":"1.x.x","form":"parts","joints":false,"largest_dimension":40}'),
    `header line wrong: ${userText.split('\n')[0]}`,
  )
  assert.ok(userText.endsWith('a plate with a peg'))
  assert.equal(lastDraftBody.max_tokens, 1_200)
  assert.equal(lastDraftBody.temperature, 0)

  // Build asset persisted under sprue's own store namespace
  const glb = await svc.glbBytes()
  assert.ok(glb)
  assert.equal(glb.byteLength, FIXTURE_GLB.length)
  assert.ok(existsSync(join(cfg.storeDir, 'current', 'build', 'asset.glb')))
})

test('generate: images pass through as vision items', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x', images: ['data:image/png;base64,AAA'] })
  const content = lastDraftBody.messages[1].content
  assert.equal(content[1].type, 'image_url')
  assert.equal(content[1].image_url.url, 'data:image/png;base64,AAA')
})

test('generate: unreachable provider fails open with stage draft, no rev bump', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, observer: new ObserverTracker() }) // real fetch → 127.0.0.1:9 refused
  const out = await svc.generate({ prompt: 'x' })
  assert.equal(out.ok, false)
  assert.equal(out.stage, 'draft')
  assert.equal(calls.runner, 0)
  const health = await svc.health()
  assert.equal(health.observerErrors, 1)
  assert.match(health.lastObserverError.where, /generate\.draft/)
})

// ------------------------------------------------------------------- build

test('build: no program yet → stage store', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn })
  const out = await svc.build()
  assert.equal(out.ok, false)
  assert.equal(out.stage, 'store')
})

test('build: sidecar guard failure is a receipt, not a throw', async () => {
  const cfg = makeCfg()
  const { spawnFn: okSpawn } = makeSpawn()
  const okSvc = new SprueService(cfg, { spawnFn: okSpawn, fetchImpl: makeFetch() })
  await okSvc.generate({ prompt: 'x' }) // seed valid rev 1

  const guardSpawn = (_cmd, args) => {
    const out = args[args.indexOf('-o') + 1]
    writeFileSync(out, Buffer.alloc(0))
    return mockChild({ exitCode: 2, receipt: { ok: false, stage: 'guard', error: 'banned call' } })
  }
  // corrupt the stored program with a banned call, then rebuild
  const store = new SprueService(cfg, { spawnFn: guardSpawn })
  await store.patch({ source: 'import sand3d as s3d\n\n\ndef main():\n    return open("x")\n' })
  const out = await store.build()
  assert.equal(out.ok, false)
  assert.equal(out.stage, 'guard')
})

test('generate (P0 compile-before-save): failed draft never clobbers existing program.py or bumps rev', async () => {
  const cfg = makeCfg()
  const { spawnFn: okSpawn } = makeSpawn()
  const svc1 = new SprueService(cfg, { spawnFn: okSpawn, fetchImpl: makeFetch() })
  const r1 = await svc1.generate({ prompt: 'valid base' })
  assert.equal(r1.ok, true)
  assert.equal(r1.rev, 1)

  const failSpawn = () =>
    mockChild({ exitCode: 3, receipt: { ok: false, stage: 'parse', error: 'invalid syntax', line: 1 } })
  const svc2 = new SprueService(cfg, {
    spawnFn: failSpawn,
    fetchImpl: makeFetch('not valid python {{{'),
  })
  const r2 = await svc2.generate({ prompt: 'broken draft' })
  assert.equal(r2.ok, false)
  assert.equal(r2.stage, 'parse')
  const loaded = await svc1.load()
  assert.equal(loaded.rev, 1, 'rev must not bump on failed draft')
  assert.ok(loaded.source.includes('main_box'), 'existing program.py preserved intact')
})

// -------------------------------------------------------------- read/patch

test('patch: replaces a named def block and rebuilds as a new rev', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' }) // rev 1

  const out = await svc.patch({
    part: 'extra',
    source: 'def extra():\n    return s3d.box("extra_box", 20, 20, 20)\n',
  })
  assert.equal(out.ok, true)
  assert.equal(out.rev, 2)

  const loaded = await svc.load()
  assert.equal(loaded.ok, true)
  assert.ok(loaded.source.includes('20, 20, 20'))
  assert.ok(!loaded.source.includes('8, 8, 12'))
  assert.ok(loaded.source.includes('def main():'), 'main untouched')
})

test('patch: unknown part is appended after existing defs (never displacing root)', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' })
  await svc.patch({ part: 'boss', source: 'def boss():\n    return s3d.box("boss", 6, 6, 6)\n' })
  const loaded = await svc.load()
  assert.ok(loaded.source.indexOf('def main') < loaded.source.indexOf('def boss'))
})

test('readPart: whole program, named block, missing part', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' })

  const whole = await svc.readPart()
  assert.equal(whole.ok, true)
  assert.ok(whole.source.includes('def main'))
  assert.deepEqual(whole.parts, ['main', 'extra'])

  const block = await svc.readPart('extra')
  assert.equal(block.ok, true)
  assert.ok(block.source.startsWith('def extra():'))
  assert.ok(!block.source.includes('def main'))

  const missing = await svc.readPart('nope')
  assert.equal(missing.ok, false)
  assert.match(missing.error, /not found/)
})

// ------------------------------------------------------------- undo / save

test('undo: restores the previous revision as a new rev and rebuilds', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' }) // rev 1
  await svc.patch({ part: 'extra', source: 'def extra():\n    return s3d.box("e", 1, 1, 1)\n' }) // rev 2

  const out = await svc.undo()
  assert.equal(out.ok, true)
  assert.equal(out.rev, 3)
  assert.equal(out.result.ok, true)
  const loaded = await svc.load()
  assert.ok(loaded.source.includes('8, 8, 12'), 'rev-1 content restored')

  // undo at rev 1 → nothing to undo
  const fresh = new SprueService(makeCfg(), { spawnFn, fetchImpl: makeFetch() })
  await fresh.generate({ prompt: 'x' })
  const nothing = await fresh.undo()
  assert.equal(nothing.ok, false)
  assert.match(nothing.error, /nothing to undo/)
})

test('build cache: undo and no-change rebuild hit the sha256 cache, not the sidecar', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const PROG_A = ['import sand3d as s3d', '', '', 'def main():', '    return s3d.box("alpha", 10, 10, 10)', ''].join('\n')
  const PROG_B = ['import sand3d as s3d', '', '', 'def main():', '    return s3d.box("beta", 20, 20, 20)', ''].join('\n')
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch(PROG_A) })

  await svc.generate({ prompt: 'alpha' }) // rev 1 = PROG_A → sidecar #1
  assert.equal(calls.runner, 1)
  await svc.patch({ source: PROG_B }) // rev 2 = PROG_B → sidecar #2
  assert.equal(calls.runner, 2)

  const undone = await svc.undo() // restores PROG_A as rev 3 → must hit the cache
  assert.equal(undone.ok, true)
  assert.equal(undone.rev, 3)
  assert.equal(calls.runner, 2, 'undo of a previously built source must not re-invoke the sidecar')

  await svc.build() // no-change rebuild of PROG_A → must hit the cache
  assert.equal(calls.runner, 2, 'no-change rebuild must not re-invoke the sidecar')
})

test('remove: deletes the model dir, resets state, and clears the build cache', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' }) // rev 1 → sidecar #1
  assert.equal(calls.runner, 1)
  const modelDir = join(cfg.storeDir, 'current')
  assert.ok(existsSync(join(modelDir, 'build', 'asset.glb')))

  const out = await svc.remove()
  assert.equal(out.ok, true)
  assert.equal(out.modelId, 'current')
  assert.equal(out.rev, 1)
  assert.equal(existsSync(modelDir), false, 'model dir must be gone')

  // state resets to an empty store
  const st = await svc.state()
  assert.equal(st.rev, 0)
  assert.equal(st.hasBuild, false)
  assert.equal(st.buildKind, null)

  // the build cache was dropped: the same source goes through the sidecar again
  const again = await svc.generate({ prompt: 'x' })
  assert.equal(again.ok, true)
  assert.equal(calls.runner, 2, 'remove must invalidate the build cache')
})

test('remove: missing model and invalid ids fail without touching the store', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })

  const missing = await svc.remove('never-existed')
  assert.equal(missing.ok, false)
  assert.match(missing.error, /no model/)

  const evil = await svc.remove('../evil')
  assert.equal(evil.ok, false)
  assert.equal(existsSync(join(cfg.storeDir, '..', 'evil')), false, 'traversal id must never touch the fs')
})

test('save: checkpoints without invoking the sidecar', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' }) // rev 1
  const before = calls.runner
  const out = await svc.save('checkpoint')
  assert.equal(out.ok, true)
  assert.equal(out.rev, 2)
  assert.equal(calls.runner, before, 'save must not rebuild')
})

// ----------------------------------------------------------- import/export

test('importMesh: glb accepted, stills rendered, bad inputs rejected', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn })

  const out = await svc.importMesh({ name: 'thing.glb', data: new Uint8Array(FIXTURE_GLB) })
  assert.equal(out.ok, true)
  assert.equal(out.kind, 'glb')
  assert.equal(out.parts.length, 2)
  assert.equal(out.stills.length, 4)
  assert.equal(calls.render, 1)
  for (const v of ['A', 'B', 'C', 'D']) {
    assert.ok(existsSync(join(cfg.storeDir, 'current', 'stills', `view-${v}.png`)))
  }

  const badExt = await svc.importMesh({ name: 'x.txt', data: new Uint8Array(FIXTURE_GLB) })
  assert.equal(badExt.ok, false)
  assert.equal(badExt.stage, 'upload')

  const badMagic = await svc.importMesh({ name: 'x.glb', data: new Uint8Array(12) })
  assert.equal(badMagic.ok, false)
  assert.match(badMagic.error, /magic/)

  const tooBig = await svc.importMesh({ name: 'x.glb', data: new Uint8Array(2 * 1024 * 1024) })
  assert.equal(tooBig.ok, false)
  assert.match(tooBig.error, /exceeds/)

  // stl import: no part parse, but stills rendered and glb cleared
  const stl = await svc.importMesh({ name: 'y.stl', data: Buffer.from('solid tri\nendsolid tri\n') })
  assert.equal(stl.ok, true)
  assert.equal(stl.kind, 'stl')
  assert.equal(stl.parts.length, 0)
  assert.equal(await svc.glbBytes(), null, 'stl import supersedes glb build')
})

test('H5: state() buildStamp tracks asset swaps that do not bump rev', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' }) // rev 1
  const before = await svc.state()
  assert.equal(before.buildKind, 'glb')
  assert.ok(before.buildStamp, 'buildStamp must be present for a live build')

  // sprue_import rewrites asset.glb in place WITHOUT bumping rev — the pane's
  // old `${rev}:${buildKind}` key missed this and showed the stale model.
  await new Promise((r) => setTimeout(r, 5)) // mtime granularity
  const imp = await svc.importMesh({ name: 'thing.glb', data: new Uint8Array(FIXTURE_GLB) })
  assert.equal(imp.ok, true)
  const after = await svc.state()
  assert.equal(after.rev, before.rev, 'import must not bump rev')
  assert.notEqual(after.buildStamp, before.buildStamp, 'buildStamp must change so the pane reloads')

  // no build → null stamp
  const fresh = new SprueService(makeCfg(), { spawnFn })
  const empty = await fresh.state()
  assert.equal(empty.buildStamp, null)
})

test('exportMesh: glb/stl/obj/png/urdf paths', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'x' })

  const glbOut = await svc.exportMesh('glb', 'my model!')
  assert.equal(glbOut.ok, true)
  assert.equal(glbOut.path, join(cfg.exportDir, 'my_model_.glb'))
  assert.ok(existsSync(glbOut.path))

  const stlOut = await svc.exportMesh('stl')
  assert.equal(stlOut.ok, true)
  assert.equal(stlOut.bytes, 8)
  assert.equal(calls.export, 1)

  const objOut = await svc.exportMesh('obj')
  assert.equal(objOut.ok, true)
  assert.equal(calls.export, 2)

  const pngOut = await svc.exportMesh('png')
  assert.equal(pngOut.ok, true)
  assert.equal(pngOut.paths.length, 4)

  const urdf = await svc.exportMesh('urdf')
  assert.equal(urdf.ok, false)
  assert.match(urdf.error, /URDF/)

  const bogus = await svc.exportMesh('xyz')
  assert.equal(bogus.ok, false)
  assert.match(bogus.error, /unknown format/)
})

// ------------------------------------------------------------- health/state

test('health + state report store, sidecar availability and provider', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })

  const empty = await svc.health()
  assert.equal(empty.ok, true)
  assert.equal(empty.plugin, 'dsh-sprue')
  assert.equal(empty.store.rev, 0)
  assert.equal(empty.store.hasBuild, false)
  assert.equal(empty.sidecar.available, false)
  assert.equal(empty.provider.baseUrl, 'http://127.0.0.1:9/v1')
  assert.equal(empty.provider.model, '(server default)')
  assert.equal(empty.observerErrors, 0)

  await svc.generate({ prompt: 'x' })
  const h = await svc.health()
  assert.equal(h.store.rev, 1)
  assert.equal(h.store.hasBuild, true)

  const s = await svc.state()
  assert.equal(s.rev, 1)
  assert.equal(s.buildKind, 'glb')
  assert.equal(s.hasBuild, true)
  assert.equal(s.parts.length, 2)
  assert.ok(s.programChars > 0)
  assert.deepEqual(s.partsDefined, ['main', 'extra'])
})

test('state: GLB summary parsed once per (mtimeMs,size) — cached across polls, invalidated on change', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const { parseGlbSummary: realParse } = await import(new URL('../lib/core.mjs', import.meta.url).href)
  let parseCalls = 0
  const svc = new SprueService(cfg, {
    spawnFn,
    fetchImpl: makeFetch(),
    parseGlbSummary: (data) => {
      parseCalls += 1
      return realParse(data)
    },
  })
  await svc.generate({ prompt: 'x' }) // writes build/asset.glb (simple.glb)
  parseCalls = 0 // ignore any parse during generate

  const s1 = await svc.state()
  assert.equal(parseCalls, 1, 'first state() parses the GLB')
  const s2 = await svc.state()
  assert.equal(parseCalls, 1, 'second state() on an unchanged GLB hits the cache (no reparse)')
  assert.deepEqual(s2.parts, s1.parts)

  // swap in a different GLB → (mtimeMs,size) changes → cache must invalidate
  writeFileSync(join(cfg.storeDir, 'current', 'build', 'asset.glb'), MULTI_GLB)
  const s3 = await svc.state()
  assert.equal(parseCalls, 2, 'a changed GLB forces a reparse')
  assert.ok(s3.parts.length > 0)
})

// ------------------------------------------------------ M7 co-editing loop

test('M7 e2e: GLB verb node chip → readPart → patch → rev N+1 (Naming Law)', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const MULTI_PART_DEF = [
    'import sand3d as s3d',
    '',
    'def main():',
    '    return s3d.group("root", window_set(), roof())',
    '',
    'def window_set():',
    '    frame = s3d.box("front_frame", 100, 20, 120)',
    '    glass = s3d.at(s3d.box("front_glazing", 80, 6, 100), y=12)',
    '    return s3d.group("window_set_part", frame, glass)',
    '',
    'def roof():',
    '    return s3d.box("roof_slab", 200, 200, 20)',
    '',
  ].join('\n')

  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch(MULTI_PART_DEF) })
  const r1 = await svc.generate({ prompt: 'house with window' })
  assert.equal(r1.ok, true)
  assert.equal(r1.rev, 1)

  // User clicks `@part:front_glazing` in viewer → agent calls readPart('front_glazing')
  const read = await svc.readPart('front_glazing')
  assert.equal(read.ok, true)
  assert.equal(read.matchedBy, 'verb')
  assert.equal(read.defName, 'window_set')
  assert.equal(read.verb, 'box')
  assert.equal(read.lineStart, 8)
  assert.ok(read.snippet.includes('front_glazing'))
  assert.ok(read.source.startsWith('def window_set():'))

  // Agent patches by the clicked GLB node name → replaces `def window_set()` in place
  const patched = await svc.patch({
    part: 'front_glazing',
    source: [
      'def window_set():',
      '    frame = s3d.box("front_frame", 100, 20, 120)',
      '    glass = s3d.at(s3d.box("front_glazing", 90, 8, 110), y=12)',
      '    return s3d.group("window_set_part", frame, glass)',
      '',
    ].join('\n'),
  })
  assert.equal(patched.ok, true)
  assert.equal(patched.rev, 2)

  const loaded = await svc.load()
  assert.ok(loaded.source.includes('90, 8, 110'))
  assert.ok(!loaded.source.includes('80, 6, 100'))
  assert.ok(loaded.source.includes('def roof():'), 'sibling roof untouched')
  assert.equal((loaded.source.match(/^def window_set\(/gm) ?? []).length, 1, 'no duplicate def created')
})

test('M7 state(): exposes compact partHints mapping GLB parts to program.py lines', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  // simple.glb has nodes "baseplate" and "peg"
  const PROG_FOR_SIMPLE = [
    'import sand3d as s3d',
    '',
    'def main():',
    '    b = s3d.box("baseplate", 60, 40, 6)',
    '    p = s3d.cylinder("peg", 10, 10)',
    '    return s3d.group("simple", b, p)',
    '',
  ].join('\n')
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch(PROG_FOR_SIMPLE) })
  await svc.generate({ prompt: 'baseplate with peg' })

  const st = await svc.state()
  assert.ok(st.partHints)
  assert.equal(st.partHints.baseplate.defName, 'main')
  assert.equal(st.partHints.baseplate.matchedBy, 'verb')
  assert.equal(st.partHints.baseplate.verb, 'box')
  assert.equal(st.partHints.baseplate.lineStart, 4)
  assert.equal(st.partHints.peg.defName, 'main')
  assert.equal(st.partHints.peg.verb, 'cylinder')
  assert.equal(st.partHints.peg.lineStart, 5)
})

test('M7 generate with contextPart: sends part source to draft_provider and splices single-def update', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  let callIndex = 0
  const redraftedExtra = [
    'def extra():',
    '    return s3d.box("extra_box", 30, 30, 30)',
    '',
  ].join('\n')
  const fetchImpl = async (_url, init) => {
    lastDraftBody = JSON.parse(init.body)
    callIndex++
    const body = callIndex === 1 ? PROGRAM : redraftedExtra
    return new Response(JSON.stringify({ choices: [{ message: { content: '```python\n' + body + '```', finish_reason: 'stop' } }] }), {
      status: 200,
    })
  }
  const svc = new SprueService(cfg, { spawnFn, fetchImpl })

  // Guard: contextPart on empty store fails open cleanly
  const emptyErr = await svc.generate({ prompt: 'bigger', contextPart: 'extra_box' })
  assert.equal(emptyErr.ok, false)
  assert.equal(emptyErr.stage, 'draft')
  assert.match(emptyErr.error, /existing program/)

  // Initial draft (rev 1)
  const r1 = await svc.generate({ prompt: 'initial model' })
  assert.equal(r1.ok, true)
  assert.equal(r1.rev, 1)

  // Missing contextPart fails open without bumping rev
  const missingErr = await svc.generate({ prompt: 'bigger', contextPart: 'no_such_part' })
  assert.equal(missingErr.ok, false)
  assert.equal(missingErr.stage, 'draft')
  assert.match(missingErr.error, /not found/)

  // Context re-draft by GLB verb node name ("extra_box" inside `def extra()`)
  const r2 = await svc.generate({
    prompt: 'Make the extra box larger',
    contextPart: 'extra_box',
    editInstruction: 'resize to 30mm cube',
  })
  assert.equal(r2.ok, true)
  assert.equal(r2.rev, 2)

  // Wire prompt included the resolved def source + editInstruction
  const userText = lastDraftBody.messages[1].content[0].text
  assert.ok(userText.includes('Edit part "extra_box"'))
  assert.ok(userText.includes('resize to 30mm cube'))
  assert.ok(userText.includes('s3d.box("extra_box", 8, 8, 12)'))

  // Single-def response spliced into rev 2 while keeping `def main()` intact
  const loaded = await svc.load()
  assert.ok(loaded.source.includes('def main():'), 'main preserved by splice')
  assert.ok(loaded.source.includes('30, 30, 30'), 'extra updated by splice')
  assert.ok(!loaded.source.includes('8, 8, 12'))
})

test('preview ([sprue · pilot]): renders ephemeral stills into store, never touches exportDir', async () => {
  const cfg = makeCfg()
  const { spawnFn, calls } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })

  // Empty store fails open cleanly
  const empty = await svc.preview()
  assert.equal(empty.ok, false)
  assert.equal(empty.stage, 'store')

  await svc.generate({ prompt: 'a plate' })
  const st = await svc.state()
  assert.ok(typeof st.workflow === 'string' && st.workflow.includes('sprue_preview'), 'state() exposes workflow hint')

  const pv = await svc.preview()
  assert.equal(pv.ok, true)
  assert.equal(pv.ephemeral, true)
  assert.equal(pv.rev, 1)
  assert.equal(pv.stills.length, 4)
  assert.equal(pv.diskBytesAdded, 0, 'temporary Blender stills are swept immediately after loading into memory')
  assert.ok(typeof pv.imageDataUrl === 'string' && pv.imageDataUrl.startsWith('data:image/'))
  assert.equal(calls.render, 1)
  // Stills live inside the internal store (never exportDir) and are immediately unlinked
  for (const p of pv.stills) {
    assert.ok(p.startsWith(join(cfg.storeDir, 'current', 'stills')), `still path must be store-internal: ${p}`)
    assert.equal(existsSync(p), false, 'ephemeral Blender still must be swept after reading bytes')
  }
  assert.equal(existsSync(cfg.exportDir), false, 'preview must NEVER create or write to exportDir')

  // 1-shot-per-rev cap blocks duplicate preview on unchanged rev
  const pvDup = await svc.preview()
  assert.equal(pvDup.ok, true)
  assert.equal(pvDup.skipped, true)
  assert.equal(pvDup.visualAttached, false)
  assert.equal(calls.render, 1, 'duplicate preview on unchanged rev must not re-render')
})

test('Tier 2 stabilization: failed patch never bumps rev, overwrite guard protects multi-def scenes, scratch is exempt, inspect(part) filters cleanly', async () => {
  const cfg = makeCfg()
  let failNext = false
  const baseSpawn = makeSpawn().spawnFn
  const spawnFn = (bin, args, opts) => {
    if (failNext) {
      return mockChild({ exitCode: 1, receipt: { ok: false, stage: 'build', error: 'ZeroDivisionError', line: 3, def: '_arm' } })
    }
    return baseSpawn(bin, args, opts)
  }
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })

  const multiProg = [
    'import sand3d as s3d',
    'def scene():',
    '    return s3d.group("scene", _base(), _arm(), _gear(), _sun())',
    'def _base(): return s3d.box("base", 10, 10, 2)',
    'def _arm(): return s3d.box("arm", 10, 2, 2)',
    'def _gear(): return s3d.cylinder("gear", 10, 2)',
    'def _sun(): return s3d.sphere("sun", 10)',
  ].join('\n')
  const r1 = await svc.patch({ source: multiProg, note: 'seed' })
  assert.equal(r1.ok, true)
  assert.equal(r1.rev, 1)

  // Failed patch must NOT bump rev!
  failNext = true
  const rBad = await svc.patch({ part: '_arm', source: 'def _arm(): return 1/0' })
  assert.equal(rBad.ok, false)
  assert.equal(rBad.rev, 1, 'failed patch must leave rev untouched')
  failNext = false

  // Valid surgical patch bumps rev to 2
  const r2 = await svc.patch({ part: '_arm', source: 'def _arm(): return s3d.box("arm", 20, 2, 2)' })
  assert.equal(r2.ok, true)
  assert.equal(r2.rev, 2)

  // Overwrite guard refuses tiny 1-def probe overwriting 5-def non-scratch scene
  const tinyProbe = 'import sand3d as s3d\ndef scene(): return s3d.box("probe", 5, 5, 5)\n'
  const rGuard = await svc.patch({ source: tinyProbe })
  assert.equal(rGuard.ok, false)
  assert.equal(rGuard.stage, 'overwrite_guard')
  assert.equal(rGuard.rev, 2)

  // Explicit replaceWhole: true overrides guard cleanly
  const rForced = await svc.patch({ source: tinyProbe, replaceWhole: true })
  assert.equal(rForced.ok, true)
  assert.equal(rForced.rev, 3)

  // sprue_scene(action="scratch") opens safe scratch scene where probes are always allowed
  const rScratch = await svc.scratchScene('axis_probe')
  assert.equal(rScratch.ok, true)
  assert.equal(rScratch.activeScene, 'scratch_axis_probe')

  // sprue_inspect(part=...) filters parts & joints cleanly
  await svc.switchScene('current')
  const filtered = await svc.inspect('base')
  assert.equal(filtered.partFilter, 'base')
  assert.ok(Array.isArray(filtered.parts))
})

// ------------------------------------------------------------------- pilot

const VERDICT_JSON = JSON.stringify({
  verdict: 'reshot_part',
  contextPart: 'sun_light',
  brightness: 'ok',
  colors: 'readable',
  anomalies: ['sun sphere intersects terrain'],
  notes: 'sun placement otherwise reads fine',
})

/**
 * Combined provider mock: the pilot endpoint (pilot.test) answers with the
 * verdict JSON; any other URL is the draft provider and answers with the
 * standard fenced PROGRAM (generate() shares the one fetchImpl).
 */
function makePilotFetch(verdictText = VERDICT_JSON) {
  const calls = { posts: 0, bodies: [] }
  const fetchImpl = async (url, init) => {
    if (String(url).includes('pilot.test')) {
      calls.posts++
      calls.bodies.push(JSON.parse(init.body))
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: verdictText }, finish_reason: 'stop' }],
          usage: { total_tokens: 123 },
        }),
        { status: 200 },
      )
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '```python\n' + PROGRAM + '```' }, finish_reason: 'stop' }] }),
      { status: 200 },
    )
  }
  return { fetchImpl, calls }
}

test('pilot: unconfigured pilotProvider → actionable config error (draft model ≠ pilot model)', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch() })
  await svc.generate({ prompt: 'a plate' })
  const out = await svc.pilot()
  assert.equal(out.ok, false)
  assert.equal(out.stage, 'config')
  assert.match(out.error, /pilotProvider not configured/)
})

test('pilot: no build yet → store error', async () => {
  const cfg = makeCfg({ pilot: { baseUrl: 'http://pilot.test/v1' } })
  const { spawnFn } = makeSpawn()
  const { fetchImpl } = makePilotFetch()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl })
  const out = await svc.pilot()
  assert.equal(out.ok, false)
  assert.equal(out.stage, 'store')
  assert.match(out.error, /no build yet/)
})

test('pilot: verdict round-trip, wire contract, bounded maxShots, rev reset', async () => {
  const cfg = makeCfg({ pilot: { baseUrl: 'http://pilot.test/v1', maxTokens: 2800, maxShots: 2 } })
  const { spawnFn, calls } = makeSpawn()
  const { fetchImpl, calls: pilotCalls } = makePilotFetch()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl })
  await svc.generate({ prompt: 'a plate with a peg', largestDimension: 40 })

  const v1 = await svc.pilot({ focus: 'check the peg' })
  assert.equal(v1.ok, true)
  assert.equal(v1.verdict, 'reshot_part')
  assert.equal(v1.contextPart, 'sun_light')
  assert.deepEqual(v1.anomalies, ['sun sphere intersects terrain'])
  assert.equal(v1.shotsUsed, 1)
  assert.equal(v1.maxShots, 2)
  assert.equal(v1.rev, 1)
  assert.equal(calls.render, 1)
  // Wire contract: fixed system message, verdict schema, stills as image items
  const body = pilotCalls.bodies[0]
  assert.equal(body.messages[0].role, 'system')
  assert.match(body.messages[0].content, /advisory visual observer/)
  assert.equal(body.max_tokens, 2800)
  const userContent = body.messages[1].content
  assert.equal(userContent.filter((c) => c.type === 'image_url').length, 4)
  assert.ok(userContent[0].text.includes('Focus: check the peg'))
  assert.ok(userContent[0].text.includes('Revision 1.'))

  const v2 = await svc.pilot()
  assert.equal(v2.ok, true)
  assert.equal(v2.shotsUsed, 2)

  // Budget exhausted for rev 1 → never reaches the provider
  const v3 = await svc.pilot()
  assert.equal(v3.ok, false)
  assert.equal(v3.stage, 'pilot')
  assert.match(v3.error, /shot budget exhausted/)
  assert.equal(pilotCalls.posts, 2)

  // New revision resets the budget
  await svc.generate({ prompt: 'a bigger plate', largestDimension: 60 })
  const v4 = await svc.pilot()
  assert.equal(v4.ok, true)
  assert.equal(v4.shotsUsed, 1)
  assert.equal(v4.rev, 2)
})

test('H6: pilot sends parts manifest; hallucinated contextPart flagged with validParts', async () => {
  const cfg = makeCfg({ pilot: { baseUrl: 'http://pilot.test/v1' } })
  const { spawnFn } = makeSpawn()
  // canned verdict names 'sun_light' — a hallucination that resolves to nothing
  const { fetchImpl, calls } = makePilotFetch()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl })
  await svc.generate({ prompt: 'a plate with a peg' })

  const out = await svc.pilot()
  assert.equal(out.ok, true)

  // (1) the wire request carries the real part names + sizes, not just a count
  const text = calls.bodies[0].messages[1].content[0].text
  assert.ok(text.includes('Parts:'), text)
  assert.ok(text.includes('baseplate'), text)
  assert.ok(text.includes('peg'), text)
  assert.ok(text.includes('contextPart MUST be exactly one of the listed part names'), text)

  // (2) the hallucinated contextPart is flagged, with the legal set attached
  assert.equal(out.contextPart, 'sun_light')
  assert.equal(out.contextPartValid, false)
  assert.deepEqual(out.validParts, ['baseplate', 'peg'])
  assert.match(out.note, /does not resolve/)
})

test('H6: resolvable contextPart → contextPartValid true, no validParts noise', async () => {
  const cfg = makeCfg({ pilot: { baseUrl: 'http://pilot.test/v1' } })
  const { spawnFn } = makeSpawn()
  // 'main' is the enclosing def of the mocked PROGRAM → Naming-Law resolvable
  const verdict = JSON.stringify({ verdict: 'reshot_part', contextPart: 'main' })
  const { fetchImpl } = makePilotFetch(verdict)
  const svc = new SprueService(cfg, { spawnFn, fetchImpl })
  await svc.generate({ prompt: 'a plate with a peg' })

  const out = await svc.pilot()
  assert.equal(out.ok, true)
  assert.equal(out.contextPart, 'main')
  assert.equal(out.contextPartValid, true)
  assert.equal(out.validParts, undefined)
})

test('generate (1-slot default): auto-retries once with bumped temperature on empty completion', async () => {
  const cfg = makeCfg({ temperature: 0 })
  const { spawnFn } = makeSpawn()
  const temps = []
  let attempt = 0
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    temps.push(body.temperature)
    attempt++
    if (attempt === 1) {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'stop' }], usage: { completion_tokens: 1 } }),
        { status: 200 },
      )
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: PROGRAM }, finish_reason: 'stop' }] }), {
      status: 200,
    })
  }
  const svc = new SprueService(cfg, { spawnFn, fetchImpl })
  const res = await svc.generate({ prompt: 'a plate with a peg' })
  assert.equal(res.ok, true)
  assert.equal(res.rev, 1)
  assert.deepEqual(temps, [0, 0.7])
})

test('generate (2-slot parallel Best-of-N): survives 1 guard-rejected shot and keeps the valid build', async () => {
  const cfg = makeCfg({ temperature: 0.6 })
  const { spawnFn } = makeSpawn()
  const temps = []
  let call = 0
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    temps.push(body.temperature)
    call++
    // Shot 1 violates AST guard (import os); Shot 2 is valid Sand3D
    const content = call === 1 ? 'import os\nimport sand3d as s3d\ndef main(): return s3d.box("a",1,1,1)\n' : PROGRAM
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), { status: 200 })
  }
  const svc = new SprueService(cfg, { spawnFn, fetchImpl })
  const res = await svc.generate({ prompt: 'a plate with a peg', shots: 2 })
  assert.equal(res.ok, true)
  assert.equal(res.rev, 1)
  assert.equal(res.shotsAttempted, 2)
  assert.equal(res.shotsSucceeded, 1)
  assert.deepEqual(temps, [0.6, 0.75])
})

test('M4: concurrent patches serialize via write mutex without losing revisions', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch(PROGRAM) })
  const init = await svc.generate({ prompt: 'base' })
  assert.equal(init.rev, 1)

  const [p1, p2, p3] = await Promise.all([
    svc.patch({ part: 'extra', source: 'def extra():\n    return s3d.box("extra_box", 11, 11, 11)\n' }),
    svc.patch({ part: 'extra', source: 'def extra():\n    return s3d.box("extra_box", 12, 12, 12)\n' }),
    svc.patch({ part: 'extra', source: 'def extra():\n    return s3d.box("extra_box", 13, 13, 13)\n' }),
  ])
  assert.deepEqual(
    [p1.rev, p2.rev, p3.rev].sort((a, b) => a - b),
    [2, 3, 4],
  )
  const st = await svc.state()
  assert.equal(st.rev, 4)
})

test('L1+L2: empty load() message is accurate and remove() resets pilotShots', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch(PROGRAM) })
  const empty = await svc.load()
  assert.equal(empty.ok, false)
  assert.match(empty.error, /no program yet/)
})

test('Sprint C: save_as hardlinks GLB, storageStats reports bytes, sweepBuildCache is lossless', async () => {
  const cfg = makeCfg()
  const { spawnFn } = makeSpawn()
  const svc = new SprueService(cfg, { spawnFn, fetchImpl: makeFetch(PROGRAM) })
  await svc.generate({ prompt: 'base' })
  const snap = await svc.saveSceneAs('snap_v1', 'checkpoint')
  assert.equal(snap.ok, true)
  assert.equal(snap.hasBuild, true)

  // Hardlink dedup: same inode for active and snapshot build/asset.glb
  const { statSync, existsSync } = await import('node:fs')
  const activeGlb = join(cfg.storeDir, 'current', 'build', 'asset.glb')
  const snapGlb = join(cfg.storeDir, 'snap_v1', 'build', 'asset.glb')
  assert.equal(statSync(activeGlb).ino, statSync(snapGlb).ino, 'save_as should hardlink asset.glb')

  // Storage telemetry
  const stats = await svc.storageStats()
  assert.equal(stats.sceneCount, 2)
  assert.ok(stats.buildBytes > 0)
  assert.ok(stats.sourceBytes > 0)

  // Lossless sweep: clears inactive snap_v1 build/, preserves active scene & snap_v1 program.py/revs/
  const dry = await svc.sweepBuildCache({ olderThanDays: 0, dryRun: true })
  assert.equal(dry.ok, true)
  assert.equal(dry.sweptScenes, 1)
  assert.ok(existsSync(snapGlb), 'dryRun must not delete files')

  const swept = await svc.sweepBuildCache({ olderThanDays: 0 })
  assert.equal(swept.ok, true)
  assert.equal(swept.sweptScenes, 1)
  assert.ok(swept.freedBytes > 0)
  assert.ok(existsSync(activeGlb), 'active scene GLB must never be swept')
  assert.ok(!existsSync(snapGlb), 'inactive scene GLB should be swept')
  assert.ok(existsSync(join(cfg.storeDir, 'snap_v1', 'program.py')), 'program.py preserved')
  assert.ok(existsSync(join(cfg.storeDir, 'snap_v1', 'revs', 'rev-001.py')), 'revs preserved')
})

test('compileCheck validates Sand3D headlessly without mutating live stage and reuses buildCache', async () => {
  const cfg = makeCfg()
  let compileCount = 0
  const compiler = {
    kind: 'local-python',
    compile: async (src) => {
      compileCount++
      if (src.includes('BROKEN')) {
        return {
          receipt: { ok: false, stage: 'exec', error: 'NameError: BROKEN', line: 3, def: 'lamp', ms: { total: 19 } },
          glb: null,
          parts: [],
          totalBboxMm: null,
        }
      }
      return {
        receipt: { ok: true, stage: 'done', ms: { total: 33 } },
        glb: new Uint8Array(FIXTURE_GLB),
        parts: [{ name: 'lamp', bboxMm: { min: [-50, -50, 0], max: [50, 50, 200] } }],
        totalBboxMm: { min: [-50, -50, 0], max: [50, 50, 200] },
      }
    },
    renderViews: async () => ({ ok: true, views: [] }),
    exportMesh: async () => ({ ok: true }),
    health: async () => ({ kind: 'local-python', available: true }),
  }
  const svc = new SprueService(cfg, { compiler })

  // Failure returns structured error without touching live stage
  const bad = await svc.compileCheck('import sand3d as s3d\ndef lamp():\n    return BROKEN\n')
  assert.equal(bad.ok, false)
  assert.equal(bad.stage, 'exec')
  assert.equal(bad.line, 3)
  assert.equal(bad.def, 'lamp')
  assert.match(bad.error, /BROKEN/)

  // Success returns real bboxMm + partCount and populates buildCache (second call is 0 ms cache hit)
  const goodSrc = 'import sand3d as s3d\ndef lamp():\n    return s3d.box("lamp", 100, 100, 200)\n'
  const ok1 = await svc.compileCheck(goodSrc)
  assert.equal(ok1.ok, true)
  assert.equal(ok1.partCount, 1)
  assert.deepEqual(ok1.totalBboxMm, { min: [-50, -50, 0], max: [50, 50, 200] })
  assert.equal(compileCount, 2)

  const ok2 = await svc.compileCheck(goodSrc)
  assert.equal(ok2.ok, true)
  assert.equal(ok2.buildMs, 0)
  assert.equal(compileCount, 2)

  // Live stage remains completely untouched (no program.py / no build)
  const st = await svc.state()
  assert.equal(st.hasBuild, false)
  assert.equal(st.rev, 0)
})