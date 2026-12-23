import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const core = await import(new URL('../lib/core.mjs', import.meta.url).href)
const { KitboxStore, normalizeSlug, resolveEntryDef } = core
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

test('resolveEntryDef skips parameterized helpers and prefers zero-arg scene()/root', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-root-'))
  dirs.push(dir)
  const store = new KitboxStore(dir)
  const src = [
    'import sand3d as s3d',
    '',
    'def J(v):',
    '    return v * 2',
    '',
    'def mat_porc(ob, color="#eee"):',
    '    return s3d.material(ob, "ceramic", color=color)',
    '',
    'def scene():',
    '    b = s3d.box("body", J(50), 100, 100)',
    '    mat_porc(b)',
    '    return s3d.group("fig", b)',
    '',
  ].join('\n')
  assert.equal(resolveEntryDef(src), 'scene')
  const saved = await store.save({ slug: 'human_v3_bigtoe', source: src })
  assert.equal(saved.entryDef, 'scene')
})

test('Sprint C: curated built-in meta-patterns are discoverable via tag="pattern", get, and fork', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-pat-'))
  dirs.push(dir)
  const store = new KitboxStore(dir)
  // Vault stays clean by default
  assert.equal((await store.list()).length, 0)
  // Curated starter patterns appear on tag="pattern"
  const pats = await store.list('pattern')
  assert.ok(pats.length >= 4)
  assert.ok(pats.some((p) => p.slug === 'pattern_terrain_ridged'))
  assert.ok(pats.some((p) => p.slug === 'pattern_water_surface'))
  assert.ok(pats.some((p) => p.slug === 'pattern_russian_doll_building'))
  assert.ok(pats.some((p) => p.slug === 'pattern_fk_figure_rig'))
  // Direct get + fork from built-in pattern works without polluting disk until forked
  const water = await store.get('pattern_water_surface')
  assert.ok(water && water.source.includes('w1(x, y, z)'))
  const forked = await store.fork({
    fromSlug: 'pattern_water_surface',
    toSlug: 'harbor_sea',
    replacements: [{ find: '#1b5e7a', replace: '#0d4a6b' }],
  })
  assert.equal(forked.meta.slug, 'harbor_sea')
  assert.ok(forked.source.includes('#0d4a6b'))
})

test('dsh-kitbox host registers 7 tools + 3 routes, stashes from sprue peer, forks variants, and loads back onto sprue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-host-'))
  dirs.push(dir)
  const tools = []
  const routes = []
  const provided = {}
  let patched = null
  const ctx = {
    provide: (k, v) => { provided[k] = v },
    effect: (fn) => fn(),
    tools: { register: (t) => { tools.push(t); return () => {} } },
    webServer: { register: (r) => { routes.push(r); return () => {} } },
    sprue: {
      load: async () => ({ ok: true, rev: 7, source: 'import sand3d as s3d\n\ndef bench():\n    return s3d.box("seat", 1500, 450, 450)\n' }),
      state: async () => ({ totalBboxMm: { min: [-750, -225, 0], max: [750, 225, 450] } }),
      patch: async (input) => {
        patched = input
        return { ok: true, rev: 8, parts: [{ name: 'seat' }], totalBboxMm: { min: [-900, -225, 0], max: [900, 225, 450] } }
      },
    },
  }
  hostMod.apply(ctx, { storeDir: dir })
  assert.ok(provided.kitbox)
  assert.equal(tools.length, 9)
  assert.equal(routes.length, 6)

  const stash = tools.find((t) => t.name === 'kitbox_stash_current')
  const res = await stash.execute({ slug: 'snow_bench', tags: ['plaza'] })
  assert.equal(res.ok, true)
  assert.equal(res.fromRev, 7)
  assert.equal(res.asset.entryDef, 'bench')

  // kitbox_save with omitted source also stashes from sprue
  const save = tools.find((t) => t.name === 'kitbox_save')
  const res2 = await save.execute({ slug: 'snow_bench_copy' })
  assert.equal(res2.ok, true)
  assert.equal(res2.fromRev, 7)

  // kitbox_fork clones with literal replacements and optionally loads onto sprue
  const fork = tools.find((t) => t.name === 'kitbox_fork')
  const resFork = await fork.execute({
    fromSlug: 'snow_bench',
    toSlug: 'long_bench',
    replacements: [{ find: '1500', replace: '1800' }],
    notes: 'wider variant',
    loadOnStage: true,
  })
  assert.equal(resFork.ok, true)
  assert.equal(resFork.forkedFrom, 'snow_bench')
  assert.equal(resFork.replacementsApplied, 1)
  assert.equal(resFork.stageLoaded, true)
  assert.ok(patched && patched.source.includes('1800'))

  // kitbox_load restores saved asset onto sprue workbench
  const load = tools.find((t) => t.name === 'kitbox_load')
  const res3 = await load.execute({ slug: 'snow_bench' })
  assert.equal(res3.ok, true)
  assert.equal(res3.loadedSlug, 'snow_bench')
  assert.ok(patched && patched.source.includes('def bench()'))

  // POST /api/kitbox/load loads asset onto sprue via HTTP for Studio UI shelf
  const loadRoute = routes.find((r) => r.path === '/api/kitbox/load')
  assert.ok(loadRoute)
  const chunks = [Buffer.from(JSON.stringify({ slug: 'long_bench' }))]
  const req = {
    method: 'POST',
    on(ev, cb) {
      if (ev === 'data') chunks.forEach(cb)
      if (ev === 'end') cb()
    },
  }
  let httpStatus = 0
  let httpBody = ''
  const resHttp = {
    setHeader() {},
    end(b) { httpBody = String(b) },
    set statusCode(s) { httpStatus = s },
    get statusCode() { return httpStatus },
  }
  await loadRoute.handler(req, resHttp)
  assert.equal(httpStatus, 200)
  const parsed = JSON.parse(httpBody)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.loadedSlug, 'long_bench')
})

test('kitbox_save rejects banned imports and gives actionable def <slug>(): contract on rootless scripts + raw GLB stash error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-guard-'))
  dirs.push(dir)
  const store = new KitboxStore(dir)

  await assert.rejects(
    () => store.save({ slug: 'bad_os', source: 'import os\ndef bad_os():\n    return None\n' }),
    /imports forbidden module "os"/,
  )
  await assert.rejects(
    () => store.save({ slug: 'bad_eval', source: 'import sand3d as s3d\ndef bad_eval():\n    return eval("1")\n' }),
    /uses forbidden call "eval/,
  )
  await assert.rejects(
    () => store.save({ slug: 'brass_lamp', source: 'import sand3d as s3d\ns3d.box("b", 100, 100, 100)\n' }),
    /def brass_lamp\(\):/,
  )

  // Raw imported GLB (hasBuild: true, no program.py) returns clear frozen-mesh guidance
  const tools = []
  hostMod.apply(
    {
      provide: () => {},
      effect: (fn) => fn(),
      tools: { register: (t) => { tools.push(t); return () => {} } },
      webServer: { register: () => () => {} },
      sprue: {
        load: async () => ({ ok: false, error: 'no program' }),
        state: async () => ({ hasBuild: true, buildKind: 'glb', totalBboxMm: null }),
      },
    },
    { storeDir: dir },
  )
  const stash = tools.find((t) => t.name === 'kitbox_stash_current')
  const rawRes = await stash.execute({ slug: 'imported_statue' })
  assert.equal(rawRes.ok, false)
  assert.match(rawRes.error, /frozen imported mesh/i)
})

test('kitbox_save(source=...) runs headless sprue.compileCheck gate before saving and stamps real bboxMm', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-compile-gate-'))
  dirs.push(dir)
  const tools = []
  let compileCalls = 0
  hostMod.apply(
    {
      provide: () => {},
      effect: (fn) => fn(),
      tools: { register: (t) => { tools.push(t); return () => {} } },
      webServer: { register: () => () => {} },
      sprue: {
        load: async () => ({ ok: false, error: 'empty' }),
        state: async () => ({ hasBuild: false, totalBboxMm: null }),
        compileCheck: async (src) => {
          compileCalls++
          if (src.includes('bad_kwarg')) {
            return { ok: false, stage: 'exec', error: 'TypeError: unexpected keyword argument bad_kwarg', line: 4, def: 'lantern', buildMs: 42 }
          }
          return {
            ok: true,
            partCount: 3,
            totalBboxMm: { min: [-120, -120, 0], max: [120, 120, 380] },
            buildMs: 55,
          }
        },
      },
    },
    { storeDir: dir },
  )

  const save = tools.find((t) => t.name === 'kitbox_save')
  const get = tools.find((t) => t.name === 'kitbox_get')

  // 1. Static guard short-circuits before compileCheck is called
  const bannedRes = await save.execute({
    slug: 'evil_lamp',
    source: 'import os\ndef evil_lamp():\n    return None\n',
  })
  assert.equal(bannedRes.ok, false)
  assert.match(bannedRes.error, /forbidden module "os"/)
  assert.equal(compileCalls, 0)

  // 2. Broken Sand3D fails compile gate and is NOT persisted to Kitbox
  const badRes = await save.execute({
    slug: 'lantern',
    source: 'import sand3d as s3d\ndef lantern():\n    return s3d.box("body", 240, 240, 380, bad_kwarg=1)\n',
  })
  assert.equal(badRes.ok, false)
  assert.equal(badRes.compiled, false)
  assert.equal(badRes.line, 4)
  assert.equal(badRes.def, 'lantern')
  assert.match(badRes.error, /bad_kwarg/)
  assert.equal(compileCalls, 1)
  const missing = await get.execute({ slug: 'lantern' })
  assert.equal(missing.ok, false)

  // 3. Valid Sand3D passes compile gate and persists real bboxMm
  const okRes = await save.execute({
    slug: 'lantern',
    source: 'import sand3d as s3d\ndef lantern():\n    return s3d.box("body", 240, 240, 380)\n',
    tags: ['street'],
  })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.compiled, true)
  assert.equal(okRes.partCount, 3)
  assert.deepEqual(okRes.asset.bboxMm, { min: [-120, -120, 0], max: [120, 120, 380] })
  assert.equal(compileCalls, 2)
})

test('kitbox_stash_current(part=...) extracts one def + transitive helpers + constants and compile-checks standalone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-stash-def-'))
  dirs.push(dir)
  const tools = []
  const multiScene = [
    'import sand3d as s3d',
    'BRASS_R = 0.44',
    'def _wing():',
    '    return s3d.box("wing", 20, 5, 1)',
    'def _moth():',
    '    return s3d.group("moth", _wing())',
    'def _table():',
    '    return s3d.box("table", 200, 100, 10)',
    'def scene():',
    '    return s3d.group("scene", _moth(), _table())',
  ].join('\n')

  let checkedSource = ''
  hostMod.apply(
    {
      provide: () => {},
      effect: (fn) => fn(),
      tools: { register: (t) => { tools.push(t); return () => {} } },
      webServer: { register: () => () => {} },
      sprue: {
        load: async () => ({ ok: true, rev: 7, source: multiScene }),
        state: async () => ({ hasBuild: true, totalBboxMm: { min: [-100, -50, 0], max: [100, 50, 10] } }),
        compileCheck: async (src) => {
          checkedSource = src
          return { ok: true, partCount: 1, totalBboxMm: { min: [-10, -2.5, 0], max: [10, 2.5, 1] }, buildMs: 12 }
        },
      },
    },
    { storeDir: dir },
  )

  const stash = tools.find((t) => t.name === 'kitbox_stash_current')
  const res = await stash.execute({ slug: 'hero_moth', part: '_moth', tags: ['insect'] })
  assert.equal(res.ok, true)
  assert.equal(res.extractedPart, '_moth')
  assert.deepEqual(res.includedDefs, ['_wing', '_moth'])
  assert.match(checkedSource, /BRASS_R = 0\.44/)
  assert.match(checkedSource, /def _wing\(\):/)
  assert.match(checkedSource, /def _moth\(\):/)
  assert.match(checkedSource, /def scene\(\):\n    return _moth\(\)/)
  assert.doesNotMatch(checkedSource, /def _table/)
  assert.deepEqual(res.asset.bboxMm, { min: [-10, -2.5, 0], max: [10, 2.5, 1] })
})

test('Wave 8: node:sqlite vault.db + sealed wk.action.v1 importer (idle trim, spike filter, RDP decimation, immutable versions, fail-safe errors & kitbox_query)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-vault-'))
  dirs.push(dir)
  const store = new KitboxStore(dir)

  // 1. Build a 10Hz CSV with 3s dead intro, a 110° single-frame spike, and smooth 45° bow stance
  const rows = ['t,hum_knee_L,hum_hip_L_pitch,extra_unmapped']
  for (let i = 0; i <= 60; i++) {
    const t = +(i * 0.1).toFixed(2)
    let knee = 0
    let hip = 0
    if (t >= 3.0 && t <= 5.0) {
      const u = (t - 3.0) / 2.0
      knee = +(u * 60).toFixed(2)
      hip = +(-u * 35).toFixed(2)
    } else if (t > 5.0) {
      knee = 60
      hip = -35
    }
    if (i === 40) knee = 175 // isolated single-frame clamp spike!
    rows.push(`${t},${knee},${hip},12.5`)
  }
  const csv = rows.join('\n')

  const rigFp = core.computeRigFingerprint([
    { name: 'hum_knee_L', parentPath: 'hum_human/thigh_L', axisVec: [1, 0, 0], range: [0, 145] },
    { name: 'hum_hip_L_pitch', parentPath: 'hum_human/pelvis', axisVec: [1, 0, 0], range: [-120, 45] },
  ])
  assert.equal(rigFp.length, 64)

  // Dry-run inspects without saving
  const dry = await store.importAction({
    slug: 'shaolin_bow',
    data: csv,
    rigFamily: 'puppenspiel_cast',
    rigFingerprint: rigFp,
    allowedJoints: ['hum_knee_L', 'hum_hip_L_pitch'],
    tags: ['shaolin', 'stance'],
    dryRun: true,
  })
  assert.equal(dry.ok, true)
  assert.equal(dry.saved, false)
  assert.ok(dry.stats.trimmedLeadingS >= 2.9, `expected >=2.9s idle trimmed, got ${dry.stats.trimmedLeadingS}`)
  assert.equal(dry.stats.spikesClamped, 1)
  assert.deepEqual(dry.stats.droppedChannels, ['extra_unmapped'])
  assert.ok(dry.stats.keptKeys < dry.stats.rawKeys * 0.35, `expected strong RDP compression: ${dry.stats.keptKeys}/${dry.stats.rawKeys}`)
  assert.equal(store.getAction('shaolin_bow'), null)

  // Commit to SQLite vault.db & verify seal
  const committed = await store.importAction({
    slug: 'shaolin_bow',
    data: csv,
    rigFamily: 'puppenspiel_cast',
    rigFingerprint: rigFp,
    allowedJoints: ['hum_knee_L', 'hum_hip_L_pitch'],
    tags: ['shaolin', 'stance'],
  })
  assert.equal(committed.ok, true)
  assert.equal(committed.saved, true)
  const v1Hash = committed.summary.clipSha256
  assert.equal(v1Hash.length, 64)
  const fetched = store.getAction('shaolin_bow')
  assert.ok(fetched)
  assert.equal(core.verifyClipSeal(fetched).ok, true)

  // Re-import under same slug with modified angles -> old pinned clipSha256 STILL resolves from immutable action_versions!
  const poseJson = JSON.stringify({
    frames: [
      { t: 0, joints: { hum_knee_L: 0, hum_hip_L_pitch: 0 } },
      { t: 1.5, joints: { hum_knee_L: 90, hum_hip_L_pitch: -40 } },
    ],
  })
  const v2 = await store.importAction({
    slug: 'shaolin_bow',
    data: poseJson,
    rigFamily: 'puppenspiel_cast',
    rigFingerprint: rigFp,
    tags: ['shaolin', 'v2'],
  })
  assert.equal(v2.ok, true)
  assert.notEqual(v2.summary.clipSha256, v1Hash)
  const pinnedOld = store.getAction('shaolin_bow', v1Hash)
  assert.ok(pinnedOld && pinnedOld.clipSha256 === v1Hash, 'immutable action_versions preserves pinned clipSha256')

  // Safe structured SQLite query
  const q = store.queryVault({ kind: 'actions', rigFamily: 'puppenspiel', joint: 'hum_knee_L', maxDurationS: 5 })
  assert.equal(q.actions.length, 1)
  assert.equal(q.actions[0].slug, 'shaolin_bow')
  assert.equal(q.totals.actionVersions, 2)

  // Fail-safe: garbage input NEVER throws
  const bad1 = await store.importAction({ slug: 'bad_csv', data: 'not,a,valid,csv\nx,y,z,w' })
  assert.equal(bad1.ok, false)
  assert.equal(bad1.saved, false)
  assert.ok(bad1.errors.length > 0)

  const bad2 = await store.importAction({ slug: 'bad_json', data: '{broken json' })
  assert.equal(bad2.ok, false)
  assert.equal(bad2.stage, 'parse')

  store.close()
})

test('S6: legacy index.json migrates once via vault_meta (no 1 -> 0 -> 1 resurrection) and save rolls back staged file on DB failure', async () => {
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'kitbox-s6-'))
  dirs.push(dir)

  // Seed legacy index.json + asset file
  mkdirSync(join(dir, 'assets'), { recursive: true })
  const srcV1 = 'import sand3d as s3d\n\ndef lamp():\n    return s3d.box("v1", 10, 10, 10)\n'
  writeFileSync(join(dir, 'assets', 'legacy_lamp.py'), srcV1, 'utf8')
  writeFileSync(
    join(dir, 'index.json'),
    JSON.stringify({
      version: 1,
      assets: {
        legacy_lamp: {
          slug: 'legacy_lamp',
          entryDef: 'lamp',
          defs: ['lamp'],
          tags: ['legacy'],
          chars: srcV1.length,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    }),
    'utf8',
  )

  // Open -> 1 asset migrated -> remove last asset -> 0 assets -> close -> reopen -> MUST stay 0!
  const store1 = new KitboxStore(dir)
  assert.equal((await store1.list()).length, 1)
  assert.equal(await store1.remove('legacy_lamp'), true)
  assert.equal((await store1.list()).length, 0)
  store1.close()

  const store2 = new KitboxStore(dir)
  assert.equal((await store2.list()).length, 0, 'deleted last asset must not resurrect from legacy index.json')

  // Save consistency: failed DB upsert must NOT overwrite existing assets/<slug>.py
  await store2.save({ slug: 'keep_me', source: srcV1 })
  const origUpsert = store2.vault.upsertAsset.bind(store2.vault)
  store2.vault.upsertAsset = () => {
    throw new Error('simulated sqlite failure')
  }
  const srcV2 = 'import sand3d as s3d\n\ndef lamp():\n    return s3d.box("v2", 99, 99, 99)\n'
  await assert.rejects(() => store2.save({ slug: 'keep_me', source: srcV2 }), /simulated sqlite failure/)
  store2.vault.upsertAsset = origUpsert
  assert.equal(
    readFileSync(join(dir, 'assets', 'keep_me.py'), 'utf8'),
    srcV1,
    'existing source file must remain untouched when DB upsert fails',
  )
  store2.close()
})
