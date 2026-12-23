import { test } from 'node:test'
import assert from 'node:assert/strict'

const { generateScatter, composeSceneProgram, namespaceAssetSource } = await import(
  new URL('../lib/core.mjs', import.meta.url).href
)
const hostMod = await import(new URL('../lib/index.js', import.meta.url).href)

test('generateScatter: deterministic vogel-spiral & poisson respect exclusion and spacing', () => {
  const s1 = generateScatter({ pattern: 'vogel-spiral', count: 12, radiusMm: 5000, excludeCenterRadiusMm: 1000, seed: 7 })
  const s2 = generateScatter({ pattern: 'vogel-spiral', count: 12, radiusMm: 5000, excludeCenterRadiusMm: 1000, seed: 7 })
  assert.deepEqual(s1, s2, 'identical seed yields byte-identical scatter')
  assert.equal(s1.length, 12)
  for (const p of s1) {
    assert.ok(Math.hypot(p.x, p.y) >= 999, 'center exclusion respected')
  }

  const pts = generateScatter({ pattern: 'poisson', count: 15, radiusMm: 8000, minSpacingMm: 1500, seed: 99 })
  assert.ok(pts.length >= 10)
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      assert.ok(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= 1499)
    }
  }
})

test('composeSceneProgram namespaces colliding defs cleanly (replaces splice_merge.py)', () => {
  const assetA = {
    slug: 'gate_wreath',
    entryDef: 'wreath',
    source: 'import sand3d as s3d\n\ndef ring():\n    return s3d.torus("wreath", 400, 60)\n\ndef wreath():\n    return ring()\n',
  }
  const assetB = {
    slug: 'door_wreath',
    entryDef: 'wreath',
    source: 'import sand3d as s3d\n\ndef ring():\n    return s3d.torus("wreath", 250, 40)\n\ndef wreath():\n    return ring()\n',
  }
  const nsA = namespaceAssetSource(assetA.slug, assetA.source)
  assert.ok(nsA.body.includes('def kb_gate_wreath__wreath():'))
  assert.ok(nsA.body.includes('return kb_gate_wreath__ring()'))
  assert.ok(nsA.body.includes('"wreath"'), 'string literal part name preserved untouched')

  const composed = composeSceneProgram({
    assets: [assetA, assetB],
    placements: [
      { asset: 'gate_wreath', x: -2000, y: 0, z: 100 },
      { asset: 'door_wreath', x: 2000, y: 0, z: 100, rz: 90 },
    ],
    ground: { widthMm: 20000, depthMm: 20000, color: '#e8eef2' },
    sun: { lm: 200000 },
  })
  assert.equal(composed.assetCount, 2)
  assert.equal(composed.placementCount, 2)
  assert.ok(composed.source.includes('def scene():'))
  assert.ok(composed.source.includes('import math'))
  assert.ok(composed.source.includes('import random'))
  assert.ok(composed.source.includes('"concrete"'), 'default ground material uses valid concrete preset')
  assert.ok(composed.source.includes('s3d.group("gate_wreath_0"'))
  assert.ok(composed.source.includes('kb_gate_wreath__wreath()'))
  assert.ok(composed.source.includes('kb_door_wreath__wreath()'))
  assert.ok(!composed.source.includes('def wreath('), 'no colliding bare def wreath left')
})

test('composeSceneProgram hoists safe extra imports and normalizes conflicting facets(smooth=...)', () => {
  const assetA = {
    slug: 'beacon',
    entryDef: 'beacon',
    source: 'import sand3d as s3d\nimport math\nfrom math import sin, cos\n\ndef beacon():\n    s3d.facets(16, smooth=True)\n    return s3d.cylinder("b", int(100 + sin(1)), 500)\n',
  }
  const assetB = {
    slug: 'bollard',
    entryDef: 'bollard',
    source: 'import sand3d as s3d\n\ndef bollard():\n    s3d.facets(smooth=False)\n    return s3d.cylinder("p", 80, 400)\n',
  }
  const composed = composeSceneProgram({
    assets: [assetA, assetB],
    placements: [
      { asset: 'beacon', x: 0, y: 0 },
      { asset: 'bollard', x: 1000, y: 0 },
    ],
  })
  assert.ok(composed.source.includes('import math'))
  assert.ok(composed.source.includes('from math import sin, cos'))
  assert.ok(composed.source.includes('s3d.facets(16)'))
  assert.ok(!composed.source.includes('smooth=True'))
  assert.ok(!composed.source.includes('smooth=False'))
})

test('Sprint B: composeSceneProgram namespaces colliding module-level constants across forked assets', () => {
  const catGold = {
    slug: 'cat_gold',
    entryDef: 'cat',
    source: [
      'import sand3d as s3d',
      'CLAY = "#d4a24c"',
      'color = "#111111"',
      '',
      'def cat():',
      '    b = s3d.sphere("body", 120)',
      '    s3d.material(b, "ceramic", color=CLAY)',
      '    return s3d.group("cat", b)',
      '',
    ].join('\n'),
  }
  const catJade = {
    slug: 'cat_jade',
    entryDef: 'cat',
    source: [
      'import sand3d as s3d',
      'CLAY = "#3a7d5c"',
      '',
      'def cat():',
      '    b = s3d.sphere("body", 120)',
      '    s3d.material(b, "ceramic", color=CLAY)',
      '    return s3d.group("cat", b)',
      '',
    ].join('\n'),
  }

  const composed = composeSceneProgram({
    assets: [catGold, catJade],
    placements: [
      { asset: 'cat_gold', x: -200, y: 0 },
      { asset: 'cat_jade', x: 200, y: 0 },
    ],
  })
  assert.ok(composed.source.includes('kb_cat_gold__CLAY = "#d4a24c"'))
  assert.ok(composed.source.includes('kb_cat_jade__CLAY = "#3a7d5c"'))
  assert.ok(composed.source.includes('color=kb_cat_gold__CLAY'), 'kwarg key `color=` preserved while value is namespaced')
  assert.ok(composed.source.includes('color=kb_cat_jade__CLAY'))
  assert.ok(!composed.source.includes('\nCLAY = '), 'no un-namespaced module-level CLAY left')
})

test('Sprint C: composeSceneProgram heals legacy Kitbox entryDef pointing at parameterized helper', () => {
  const legacyAsset = {
    slug: 'human_v3_bigtoe',
    entryDef: 'J', // legacy buggy entryDef captured from defs[0]
    source: [
      'import sand3d as s3d',
      '',
      'def J(v):',
      '    return v * 2',
      '',
      'def scene():',
      '    return s3d.box("body", J(50), 100, 100)',
      '',
    ].join('\n'),
  }
  const composed = composeSceneProgram({
    assets: [legacyAsset],
    placements: [{ asset: 'human_v3_bigtoe', x: 0, y: 0 }],
  })
  assert.ok(composed.source.includes('kb_human_v3_bigtoe__scene()'))
  assert.ok(!composed.source.includes('kb_human_v3_bigtoe__J()'))
})

test('dsh-plinth host wires kitbox -> compose -> sprue.patch', async () => {
  const tools = []
  let patchedSource = ''
  const ctx = {
    provide: () => {},
    effect: (fn) => fn(),
    tools: { register: (t) => { tools.push(t); return () => {} } },
    webServer: { register: () => () => {} },
    kitbox: {
      get: async (slug) => ({
        meta: { slug, entryDef: 'lamp' },
        source: 'import sand3d as s3d\n\ndef lamp():\n    return s3d.cylinder("lamp_post", 100, 3000)\n',
      }),
    },
    sprue: {
      patch: async ({ source }) => {
        patchedSource = source
        return {
          ok: true,
          rev: 5,
          parts: [
            ...Array.from({ length: 80 }, (_, i) => ({ name: `street_lamp_${i}`, bboxMm: { min: [0, 0, 0], max: [1, 1, 1] } })),
            ...Array.from({ length: 5 }, (_, i) => ({ name: `ground_${i}`, bboxMm: { min: [0, 0, 0], max: [1, 1, 1] } })),
          ],
        }
      },
    },
  }
  hostMod.apply(ctx)
  const compose = tools.find((t) => t.name === 'plinth_compose')
  const res = await compose.execute({
    placements: [{ asset: 'street_lamp', x: 1000, y: 2000, z: 0 }],
    ground: { widthMm: 10000, depthMm: 10000 },
  })
  assert.equal(res.ok, true)
  assert.equal(res.rev, 5)
  assert.equal(res.partCount, 85)
  assert.equal(res.partsTruncated, true)
  assert.equal(res.parts.length, 60)
  assert.deepEqual(res.assetSummary, [{ slug: 'street_lamp', placements: 1, partCount: 80 }])
  assert.ok(patchedSource.includes('kb_street_lamp__lamp()'))
})

test('A1: injective slug escaping prevents a-b, a_b, and a_db collisions in composeSceneProgram', () => {
  const mk = (slug, size) => ({
    slug,
    entryDef: 'scene',
    source: `import sand3d as s3d\n\ndef scene():\n    return s3d.box("${slug}", ${size}, ${size}, ${size})\n`,
  })
  const composed = composeSceneProgram({
    assets: [mk('a-b', 100), mk('a_b', 200), mk('a_db', 300), mk('a-b_c', 400), mk('a_b-c', 500)],
    placements: [
      { asset: 'a-b', x: 0, y: 0 },
      { asset: 'a_b', x: 500, y: 0 },
      { asset: 'a_db', x: 1000, y: 0 },
      { asset: 'a-b_c', x: 1500, y: 0 },
      { asset: 'a_b-c', x: 2000, y: 0 },
    ],
  })
  const prefixes = ['a-b', 'a_b', 'a_db', 'a-b_c', 'a_b-c'].map(
    (s) => namespaceAssetSource(s, mk(s, 10).source).prefix,
  )
  assert.equal(new Set(prefixes).size, 5, `expected 5 distinct prefixes, got: ${prefixes.join(', ')}`)
  for (const p of prefixes) {
    assert.match(p, /^[A-Za-z_][A-Za-z0-9_]*$/, `prefix ${p} must be a valid Python identifier`)
    assert.ok(composed.source.includes(`def ${p}__scene():`), `expected def ${p}__scene()`)
    assert.ok(composed.source.includes(`${p}__scene()`), `expected call ${p}__scene()`)
  }
})
