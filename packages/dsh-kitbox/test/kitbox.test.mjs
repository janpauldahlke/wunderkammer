import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { KitboxStore, normalizeSlug } = await import(new URL('../lib/core.mjs', import.meta.url).href)
const hostMod = await import(new URL('../lib/index.js', import.meta.url).href)

const dirs = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

test('KitboxStore save/list/get/remove lifecycle and slug validation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-'))
  dirs.push(dir)
  const store = new KitboxStore(dir)

  const src = 'import sand3d as s3d\n\ndef lamppost():\n    return s3d.cylinder("post", 120, 3200)\n'
  const saved = await store.save({ slug: 'Lamp Post!', source: src, tags: ['Winter', 'Street'] })
  assert.equal(saved.slug, 'lamp_post_')
  assert.equal(saved.entryDef, 'lamppost')
  assert.deepEqual(saved.tags, ['winter', 'street'])

  const listed = await store.list('winter')
  assert.equal(listed.length, 1)
  assert.equal(listed[0].slug, 'lamp_post_')

  const got = await store.get('lamp_post_')
  assert.ok(got && got.source.includes('s3d.cylinder("post"'))

  assert.equal(await store.remove('lamp_post_'), true)
  assert.equal((await store.list()).length, 0)
  assert.throws(() => normalizeSlug('123bad'), /invalid asset slug/)
})

test('dsh-kitbox host registers 5 tools + 2 routes and stashes from sprue peer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-host-'))
  dirs.push(dir)
  const tools = []
  const routes = []
  const provided = {}
  const ctx = {
    provide: (k, v) => { provided[k] = v },
    effect: (fn) => fn(),
    tools: { register: (t) => { tools.push(t); return () => {} } },
    webServer: { register: (r) => { routes.push(r); return () => {} } },
    sprue: {
      load: async () => ({ ok: true, rev: 7, source: 'import sand3d as s3d\n\ndef bench():\n    return s3d.box("seat", 1500, 450, 450)\n' }),
      state: async () => ({ totalBboxMm: { min: [-750, -225, 0], max: [750, 225, 450] } }),
    },
  }
  hostMod.apply(ctx, { storeDir: dir })
  assert.ok(provided.kitbox)
  assert.equal(tools.length, 5)
  assert.equal(routes.length, 2)

  const stash = tools.find((t) => t.name === 'kitbox_stash_current')
  const res = await stash.execute({ slug: 'snow_bench', tags: ['plaza'] })
  assert.equal(res.ok, true)
  assert.equal(res.fromRev, 7)
  assert.equal(res.asset.entryDef, 'bench')
})
