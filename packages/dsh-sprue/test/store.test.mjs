import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProgramStore } from '../lib/core.mjs'

const P1 = 'import sand3d as s3d\n\n\ndef stand():\n    return s3d.box("a", 1, 1, 1)\n'
const P2 = 'import sand3d as s3d\n\n\ndef stand():\n    return s3d.box("b", 2, 2, 2)\n'

async function tempRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'sprue-store-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('store lifecycle: save → load → revs → restore → undo', async (t) => {
  const store = new ProgramStore(await tempRoot(t), 'test-model')
  await store.init()

  assert.equal(await store.saveProgram(P1), 1)
  assert.equal(await store.saveProgram(P2, 'second'), 2)

  const loaded = await store.loadProgram()
  assert.equal(loaded.source, P2)
  assert.equal(loaded.rev, 2)
  assert.deepEqual(await store.listRevs(), [1, 2])

  // restore rev 1 as a NEW revision (append-only undo)
  const restored = await store.restoreRev(1)
  assert.equal(restored, 3)
  assert.equal((await store.loadProgram()).source, P1)

  // undo = restore the previous revision
  const undone = await store.undo()
  assert.equal(undone, 4)
  assert.equal((await store.loadProgram()).source, P2)

  const meta = await store.meta()
  assert.equal(meta.rev, 4)
  assert.equal(meta.history.length, 4)
  assert.equal(meta.history[2].note, 'restored rev-1')
  assert.equal(meta.history[3].note, 'restored rev-2')
})

test('undo returns null at the first revision', async (t) => {
  const store = new ProgramStore(await tempRoot(t), 'fresh')
  await store.saveProgram(P1)
  assert.equal(await store.undo(), null)
})

test('undo walks the stack linearly — no ping-pong (H7)', async (t) => {
  const store = new ProgramStore(await tempRoot(t), 'h7')
  await store.saveProgram(P1) // rev 1
  await store.saveProgram(P2) // rev 2
  await store.saveProgram(P1, 'third') // rev 3

  // undo → rev 4 = P2
  assert.equal(await store.undo(), 4)
  assert.equal((await store.loadProgram()).source, P2)
  // undo again → rev 5 = P1. The old `rev - 1` file arithmetic restored rev 4
  // (the state we just undid) and ping-ponged forever between the last two.
  assert.equal(await store.undo(), 5)
  assert.equal((await store.loadProgram()).source, P1)
  // stack exhausted
  assert.equal(await store.undo(), null)

  // redo retraces the branch: P2 then P1 (the two states we undid through)
  assert.equal(await store.redo(), 6)
  assert.equal((await store.loadProgram()).source, P2)
  assert.equal(await store.redo(), 7)
  assert.equal((await store.loadProgram()).source, P1)
  assert.equal(await store.redo(), null)

  // a fresh save diverges and clears the redo branch
  await store.saveProgram(P2, 'diverge')
  assert.equal(await store.redo(), null)
})

test('legacy meta without stacks migrates to linear undo (H7)', async (t) => {
  const root = await tempRoot(t)
  const store = new ProgramStore(root, 'legacy')
  await store.init()
  await store.saveProgram(P1)
  await store.saveProgram(P2)
  // simulate a pre-H7 meta.json (no head/undoStack/redoStack fields)
  const metaPath = join(store.dir, 'meta.json')
  const meta = JSON.parse(await readFile(metaPath, 'utf8'))
  delete meta.head
  delete meta.undoStack
  delete meta.redoStack
  await writeFile(metaPath, JSON.stringify(meta))

  const undone = await store.undo() // → rev 3 = P1
  assert.equal(undone, 3)
  assert.equal((await store.loadProgram()).source, P1)
  // linear migration: nothing before P1, and no ping-pong back to P2
  assert.equal(await store.undo(), null)
  // but P2 is redoable (the state we left)
  assert.equal(await store.redo(), 4)
  assert.equal((await store.loadProgram()).source, P2)
})

test('loadProgram returns null for an empty store', async (t) => {
  const store = new ProgramStore(await tempRoot(t), 'never-used')
  assert.equal(await store.loadProgram(), null)
  assert.deepEqual(await store.listRevs(), [])
})

test('build + stills roundtrip', async (t) => {
  const store = new ProgramStore(await tempRoot(t), 'builds')
  await store.init()
  assert.equal(await store.hasBuild(), false)

  const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3])
  const path = await store.writeBuild(glb)
  assert.ok(path.endsWith('asset.glb'))
  assert.equal(await store.hasBuild(), true)
  const back = await store.readBuild()
  assert.deepEqual([...back], [...glb])

  const stillPath = await store.writeStill('front view', new Uint8Array([137, 80, 110, 103]))
  assert.ok(stillPath.includes('front_view.png'))
  const png = await readFile(stillPath)
  assert.deepEqual([...png], [137, 80, 110, 103])
})

test('invalid ids are rejected at construction', () => {
  assert.throws(() => new ProgramStore('/tmp/x', '../evil'))
  assert.throws(() => new ProgramStore('/tmp/x', ''))
  assert.throws(() => new ProgramStore('/tmp/x', 'has space'))
  assert.doesNotThrow(() => new ProgramStore('/tmp/x', 'model.v2-beta'))
})