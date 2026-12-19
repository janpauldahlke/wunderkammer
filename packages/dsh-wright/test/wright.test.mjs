import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { WrightStore, checkPostureLock, checkStoreShield, renderCompass } = await import(new URL('../lib/core.mjs', import.meta.url).href)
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

  // Regisseur-pattern posture lock blocks mutating Studio tools while allowing inspect/read
  const lockedBrief = await store.read()
  assert.ok(checkPostureLock(lockedBrief, 'sprue_patch_part', {}))
  assert.ok(checkPostureLock(lockedBrief, 'plinth_compose', {}))
  assert.ok(checkPostureLock(lockedBrief, 'sprue_scene', { action: 'clear' }))
  assert.equal(checkPostureLock(lockedBrief, 'sprue_scene', { action: 'list' }), null)
  assert.equal(checkPostureLock(lockedBrief, 'sprue_inspect', {}), null)
  assert.ok(renderCompass(lockedBrief, 'cat_sit').includes('Scene: cat_sit'))
})

test('dsh-wright host registers tools, routes, DSH-compliant store shield guard, and systemPrompt context', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wright-host-'))
  dirs.push(dir)
  const tools = []
  let guardFn = null
  let promptCtxEntry = null
  const ctx = {
    provide: () => {},
    effect: (fn) => fn(),
    tools: {
      register: (t) => { tools.push(t); return () => {} },
      guard: (fn) => { guardFn = fn; return () => {} },
    },
    systemPrompt: {
      context: (entry) => { promptCtxEntry = entry; return () => {} },
    },
    webServer: { register: () => () => {} },
  }
  hostMod.apply(ctx, { storeDir: dir })
  assert.equal(tools.length, 2)
  assert.ok(guardFn)

  // DSH ToolGuard contract: undefined = allow, { reason: string } = deny, reads `arguments`.
  const denial = guardFn({ name: 'write', arguments: { file_path: '.dsh/sprue/current/program.py' } })
  assert.ok(denial && typeof denial.reason === 'string' && denial.reason.includes('store shield'))
  assert.equal(guardFn({ name: 'write', arguments: { file_path: 'README.md' } }), undefined)
  assert.equal(guardFn({ name: 'working_directory', arguments: {} }), undefined)

  // Compaction-proof SceneBrief compass registered on systemPrompt.context
  assert.ok(promptCtxEntry && promptCtxEntry.required === true && promptCtxEntry.interpolate === false)
  const briefTool = tools.find((t) => t.name === 'wright_brief')
  await briefTool.execute({ goal: '15-asset gardening diorama', zones: ['potting', 'wildlife'] })
  const rendered = promptCtxEntry.text()
  assert.ok(rendered.includes('15-asset gardening diorama'))
  assert.ok(rendered.length <= 560)

  // Sprint C: hierarchy + craftMode survive inside compact <= 560-char compass
  await briefTool.execute({
    craftMode: 'russian-doll',
    hierarchy: ['scene -> observatory -> dome, orrery', 'scene -> jetty -> skiff'],
  })
  const withTree = promptCtxEntry.text()
  assert.ok(withTree.includes('Craft: russian-doll'))
  assert.ok(withTree.includes('Tree: scene -> observatory -> dome, orrery'))
  assert.ok(withTree.length <= 560)
})
