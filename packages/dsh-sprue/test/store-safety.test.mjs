/**
 * Wave 8 Store Safety regression tests (S1, S4, S5):
 * - S1: build/origin.json stamping, proven-generated sweep guard, recoverable .trash/ clearScene
 * - S4: shared activeLoadPromise cold init, corrupt meta.json refusal, no rev reuse, undo/redo result.ok propagation
 * - S5: saveSceneAs reject-existing by default, overwrite: true, staging + atomic rename,
 *       aliases/origin/reels/skydomes copy & path rewrite, reels/exports exclusion
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProgramStore } from '../lib/core.mjs'
import { SprueService } from '../lib/index.js'

const FIXTURE_GLB = readFileSync(new URL('./fixtures/simple.glb', import.meta.url))
const PROG_A = 'import sand3d as s3d\n\ndef stand():\n    return s3d.box("a", 10, 10, 10)\n'
const PROG_B = 'import sand3d as s3d\n\ndef stand():\n    return s3d.box("b", 20, 20, 20)\n'

async function makeTempDir(t, prefix = 'sprue-safety-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function makeCfg(root) {
  return {
    storeDir: join(root, 'store'),
    exportDir: join(root, 'exports'),
    pythonBin: '/usr/bin/python3',
    runnerPath: '/tmp/runner.py',
    exportMeshPath: '/tmp/export_mesh.py',
    sidecarTimeoutMs: 5_000,
    maxUploadBytes: 1024 * 1024,
    temperature: 0.2,
    maxTokens: 2048,
    provider: null,
    pilot: null,
    compiler: null,
  }
}

function makeCompiler({ failOn } = {}) {
  return {
    kind: 'local-python',
    health: async () => ({ ok: true, kind: 'local-python', available: true }),
    compile: async (source) => {
      if (failOn && failOn(source)) {
        return {
          receipt: { ok: false, stage: 'exec', error: 'simulated compile failure', ms: { total: 5 } },
          glb: null,
          parts: [],
          totalBboxMm: null,
        }
      }
      return {
        receipt: { ok: true, stage: 'done', ms: { total: 5 } },
        glb: new Uint8Array(FIXTURE_GLB),
        parts: [{ name: 'stand', bboxMm: { min: [-5, -5, 0], max: [5, 5, 10] } }],
        totalBboxMm: { min: [-5, -5, 0], max: [5, 5, 10] },
      }
    },
    renderViews: async () => ({ ok: true, views: [] }),
    exportMesh: async () => ({ ok: true, bytes: 0 }),
  }
}

test('S1: origin.json stamping + sweepBuildCache skips imported/unverified scenes and only sweeps proven-generated', async (t) => {
  const root = await makeTempDir(t)
  const cfg = makeCfg(root)
  const svc = new SprueService(cfg, { compiler: makeCompiler() })

  // 1. Generated scene -> origin: 'generated'
  await svc.switchScene('gen_scene')
  const patchRes = await svc.patch({ source: PROG_A })
  assert.equal(patchRes.ok, true)
  const genOrigin = JSON.parse(readFileSync(join(cfg.storeDir, 'gen_scene', 'build', 'origin.json'), 'utf8'))
  assert.equal(genOrigin.origin, 'generated')
  assert.equal(typeof genOrigin.programSha256, 'string')
  assert.equal(genOrigin.programSha256.length, 64)

  // 2. Import-only scene -> origin: 'imported'
  await svc.switchScene('import_only')
  const imp1 = await svc.importMesh({ name: 'hero.glb', data: new Uint8Array(FIXTURE_GLB) })
  assert.equal(imp1.ok, true)
  const impOrigin = JSON.parse(readFileSync(join(cfg.storeDir, 'import_only', 'build', 'origin.json'), 'utf8'))
  assert.equal(impOrigin.origin, 'imported')
  assert.equal(impOrigin.filename, 'hero.glb')

  // 3. Import-over-program scene -> origin becomes 'imported' even though program.py exists!
  await svc.switchScene('import_over_prog')
  await svc.patch({ source: PROG_A })
  await svc.importMesh({ name: 'sculpt.glb', data: new Uint8Array(FIXTURE_GLB) })
  const overOrigin = JSON.parse(readFileSync(join(cfg.storeDir, 'import_over_prog', 'build', 'origin.json'), 'utf8'))
  assert.equal(overOrigin.origin, 'imported')

  // 4. Legacy unverified scene (has program.py + asset.glb, NO origin.json)
  await svc.switchScene('legacy_unverified')
  await svc.patch({ source: PROG_A })
  await rm(join(cfg.storeDir, 'legacy_unverified', 'build', 'origin.json'))

  // Switch away to an active scene so all 4 are inactive
  await svc.switchScene('active_work')

  const swept = await svc.sweepBuildCache({ olderThanDays: 0 })
  assert.equal(swept.ok, true)
  assert.equal(swept.sweptScenes, 1, 'only proven-generated scene should be swept')
  assert.deepEqual(swept.sweptIds, ['gen_scene'])
  assert.equal(swept.skippedImported, 3, 'import_only, import_over_prog, and legacy_unverified must be skipped')
  assert.ok(!existsSync(join(cfg.storeDir, 'gen_scene', 'build', 'asset.glb')), 'generated build swept')
  assert.ok(existsSync(join(cfg.storeDir, 'gen_scene', 'program.py')), 'generated program.py preserved')
  assert.ok(existsSync(join(cfg.storeDir, 'import_only', 'build', 'asset.glb')), 'import_only GLB preserved')
  assert.ok(existsSync(join(cfg.storeDir, 'import_over_prog', 'build', 'asset.glb')), 'import_over_prog GLB preserved')
  assert.ok(existsSync(join(cfg.storeDir, 'legacy_unverified', 'build', 'asset.glb')), 'legacy_unverified GLB preserved')
})

test('S1: clearScene moves scene (including reels and skydomes) to recoverable .trash/ instead of rm -rf', async (t) => {
  const root = await makeTempDir(t)
  const cfg = makeCfg(root)
  const svc = new SprueService(cfg, { compiler: makeCompiler() })

  await svc.switchScene('stage_a')
  await svc.patch({ source: PROG_A })
  const skyDir = join(cfg.storeDir, 'stage_a', 'reels', 'skydomes')
  mkdirSync(skyDir, { recursive: true })
  writeFileSync(join(cfg.storeDir, 'stage_a', 'reels', 'trailer.json'), '{"name":"trailer","cues":[]}')
  writeFileSync(join(skyDir, 'dawn.hdr'), 'FAKEHDR')

  const cleared = await svc.clearScene()
  assert.equal(cleared.ok, true)
  assert.equal(cleared.rev, 0)
  assert.equal(cleared.hasBuild, false)
  assert.equal(typeof cleared.trashedTo, 'string')
  assert.ok(cleared.trashedTo.includes(join(cfg.storeDir, '.trash')))
  assert.ok(existsSync(join(cleared.trashedTo, 'program.py')), 'program.py recoverable in trash')
  assert.ok(existsSync(join(cleared.trashedTo, 'reels', 'trailer.json')), 'reel recoverable in trash')
  assert.ok(existsSync(join(cleared.trashedTo, 'reels', 'skydomes', 'dawn.hdr')), 'skydome recoverable in trash')
  assert.ok(!existsSync(join(cfg.storeDir, 'stage_a', 'program.py')), 'fresh active scene is empty')
})

test('S4: shared activeLoadPromise prevents cold concurrent reader race', async (t) => {
  const root = await makeTempDir(t)
  const cfg = makeCfg(root)
  mkdirSync(cfg.storeDir, { recursive: true })
  writeFileSync(join(cfg.storeDir, 'active-scene.json'), JSON.stringify({ activeScene: 'lantern_bench' }))

  const svc = new SprueService(cfg, { compiler: makeCompiler() })
  const [s1, s2, s3] = await Promise.all([svc.state(), svc.state(), svc.listScenes()])
  assert.equal(s1.activeScene, 'lantern_bench')
  assert.equal(s2.activeScene, 'lantern_bench')
  assert.equal(s3.activeScene, 'lantern_bench')
  assert.equal(existsSync(join(cfg.storeDir, 'current')), false, 'must not initialize stale current dir')
})

test('S4: corrupt meta.json is never silently overwritten; missing meta reconstructs max rev without reuse', async (t) => {
  const root = await makeTempDir(t)
  const store = new ProgramStore(root, 'corrupt_scene')
  await store.saveProgram(PROG_A, 'r1')
  await store.saveProgram(PROG_B, 'r2')

  // Corrupt meta.json
  const metaPath = join(store.dir, 'meta.json')
  await writeFile(metaPath, '{not valid json!!!', 'utf8')
  await assert.rejects(() => store.init(), /corrupt meta\.json/)
  await assert.rejects(() => store.meta(), /corrupt meta\.json/)
  await assert.rejects(() => store.loadProgram(), /corrupt meta\.json/)
  assert.equal(await readFile(metaPath, 'utf8'), '{not valid json!!!', 'corrupt meta.json must remain untouched')

  // Missing meta.json with existing revs/ reconstructs max rev and never reuses rev-001/rev-002
  await rm(metaPath)
  const rev3 = await store.saveProgram(PROG_A, 'r3')
  assert.equal(rev3, 3)
  assert.deepEqual(await store.listRevs(), [1, 2, 3])
})

test('S4: undo and redo propagate inner build failure via outer ok: false', async (t) => {
  const root = await makeTempDir(t)
  const cfg = makeCfg(root)
  let shouldFail = false
  const svc = new SprueService(cfg, {
    compiler: makeCompiler({ failOn: () => shouldFail }),
  })

  await svc.patch({ source: PROG_A })
  await svc.patch({ source: PROG_B })

  // Clear in-memory cache by creating a fresh service instance on the same storeDir
  shouldFail = true
  const svc2 = new SprueService(cfg, {
    compiler: makeCompiler({ failOn: () => shouldFail }),
  })
  const undone = await svc2.undo()
  assert.equal(undone.ok, false, 'undo must propagate result.ok === false when rebuild fails')
  assert.equal(undone.result.ok, false)
  assert.match(String(undone.error), /simulated compile failure/)

  const redone = await svc2.redo()
  assert.equal(redone.ok, false, 'redo must propagate result.ok === false when rebuild fails')
  assert.equal(redone.result.ok, false)
})

test('S5: saveSceneAs rejects existing destination by default, stages atomically, rewrites skydomes, skips exports', async (t) => {
  const root = await makeTempDir(t)
  const cfg = makeCfg(root)
  const svc = new SprueService(cfg, { compiler: makeCompiler() })

  await svc.switchScene('orig_scene')
  await svc.patch({ source: PROG_A })
  const origDir = join(cfg.storeDir, 'orig_scene')
  writeFileSync(join(origDir, 'build', 'aliases.json'), JSON.stringify({ leg: { def: 'stand' } }))

  const skyDir = join(origDir, 'reels', 'skydomes')
  const expDir = join(origDir, 'reels', 'exports')
  mkdirSync(skyDir, { recursive: true })
  mkdirSync(expDir, { recursive: true })
  const origSkyPath = join(skyDir, 'studio.hdr')
  writeFileSync(origSkyPath, 'HDRDATA')
  writeFileSync(join(expDir, 'movie.mp4'), 'MP4DATA')
  writeFileSync(join(origDir, 'reels', 'active.json'), JSON.stringify({ active: 'walk' }))
  writeFileSync(
    join(origDir, 'reels', 'background.json'),
    JSON.stringify({ mode: 'hdri', hdriPath: origSkyPath }),
  )
  writeFileSync(
    join(origDir, 'reels', 'walk.json'),
    JSON.stringify({ name: 'walk', background: { mode: 'hdri', hdriPath: origSkyPath }, cues: [] }),
  )

  const snap = await svc.saveSceneAs('snap_a', 'v1')
  assert.equal(snap.ok, true)
  assert.equal(snap.reelsCopied, 1, 'background.json and active.json must not count as reels')
  assert.equal(snap.skydomesCopied, 1)

  const snapDir = join(cfg.storeDir, 'snap_a')
  assert.ok(existsSync(join(snapDir, 'build', 'origin.json')), 'origin.json copied')
  assert.ok(existsSync(join(snapDir, 'build', 'aliases.json')), 'aliases.json copied')
  assert.ok(existsSync(join(snapDir, 'reels', 'skydomes', 'studio.hdr')), 'skydome copied')
  assert.ok(!existsSync(join(snapDir, 'reels', 'exports', 'movie.mp4')), 'exports/ movies must not be copied')

  const dstBg = JSON.parse(readFileSync(join(snapDir, 'reels', 'background.json'), 'utf8'))
  const expectedDstSky = join(snapDir, 'reels', 'skydomes', 'studio.hdr')
  assert.equal(dstBg.hdriPath, expectedDstSky, 'background.json skydome path rewritten to destination')
  const dstReel = JSON.parse(readFileSync(join(snapDir, 'reels', 'walk.json'), 'utf8'))
  assert.equal(dstReel.background.hdriPath, expectedDstSky, 'reel JSON skydome path rewritten to destination')

  // No leftover staging directories
  const leftoverTmp = readdirSync(cfg.storeDir).filter((n) => n.startsWith('.tmp-saveas-'))
  assert.deepEqual(leftoverTmp, [])

  // Second saveSceneAs to same destination rejects by default
  const dup = await svc.saveSceneAs('snap_a', 'v2')
  assert.equal(dup.ok, false)
  assert.match(String(dup.error), /already exists/)

  // Explicit overwrite: true succeeds
  const forced = await svc.saveSceneAs('snap_a', 'v2', { overwrite: true })
  assert.equal(forced.ok, true)
})
