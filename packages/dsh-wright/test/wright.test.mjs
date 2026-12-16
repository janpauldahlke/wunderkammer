import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { WrightStore, checkStoreShield, renderCompass } = await import(new URL('../lib/core.mjs', import.meta.url).href)
const hostMod = await import(new URL('../lib/index.js', import.meta.url).href)

const dirs = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('store shield blocks direct writes into .dsh/{sprue,kitbox,plinth,wright}', () => {
  assert.ok(checkStoreShield('write', { file_path: '/home/u/.dsh/sprue/current/program.py' }))
  assert.ok(checkStoreShield('edit', { path: '.dsh/kitbox/index.json' }))
  assert.equal(checkStoreShield('write', { file_path: '/tmp/notes.md' }), null)
  assert.equal(checkStoreShield('read', { file_path: '.dsh/sprue/current/program.py' }), null)
})

test('WrightStore persists SceneBrief, enforces human lock, and keeps compass <= 560 chars', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wright-'))
  dirs.push(dir)
  const store = new WrightStore(dir)

  const b1 = await store.update({ goal: 'Build alpine harbor town', zones: ['pier', 'lighthouse'] }, 'auto')
  assert.equal(b1.rev, 1)
  assert.ok(renderCompass(b1).includes('Build alpine harbor town'))
  assert.ok(renderCompass(b1).length <= 560)

  await store.update({ mode: 'review', lockedBy: 'human' }, 'human')
  await assert.rejects(() => store.update({ mode: 'build' }, 'auto'), /pinned to "review"/)
})

test('dsh-wright host registers tools, routes, and store shield guard', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wright-host-'))
  dirs.push(dir)
  const tools = []
  let guardFn = null
  const ctx = {
    provide: () => {},
    effect: (fn) => fn(),
    tools: {
      register: (t) => { tools.push(t); return () => {} },
      guard: (fn) => { guardFn = fn; return () => {} },
    },
    webServer: { register: () => () => {} },
  }
  hostMod.apply(ctx, { storeDir: dir })
  assert.equal(tools.length, 2)
  assert.ok(guardFn)
  assert.equal(guardFn({ name: 'write', args: { file_path: '.dsh/sprue/current/program.py' } }).allow, false)
  assert.equal(guardFn({ name: 'write', args: { file_path: 'README.md' } }).allow, true)
})
