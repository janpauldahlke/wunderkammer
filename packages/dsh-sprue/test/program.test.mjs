import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const corePath = resolve(import.meta.dirname, '..', 'lib', 'core.mjs')
const {
  listParts,
  extractPartSource,
  patchPartSource,
  partSpans,
  resolvePartContext,
  buildPartLocationHints,
  buildContextEditPrompt,
  spliceContextDraft,
} = await import(pathToFileURL(corePath).href)

const SYNTHETIC = [
  'import sand3d as s3d',
  '',
  '',
  'def main():',
  '    return plate()',
  '',
  '',
  'def plate():',
  '    return s3d.box("plate", 40, 40, 4)',
  '',
  '',
  'def peg():',
  '    return s3d.box("peg", 8, 8, 12)',
  '',
].join('\n')

test('listParts returns top-level defs in source order', () => {
  assert.deepEqual(listParts(SYNTHETIC), ['main', 'plate', 'peg'])
})

test('partSpans boundaries exclude the following def and trailing whitespace', () => {
  const spans = partSpans(SYNTHETIC)
  assert.equal(spans.length, 3)
  for (const s of spans) {
    const block = SYNTHETIC.slice(s.start, s.end)
    assert.ok(block.startsWith(`def ${s.name}(`), `${s.name} block starts at its def`)
    assert.ok(!block.includes('\ndef '), `${s.name} block does not swallow the next def`)
    assert.ok(!/\s$/.test(block), `${s.name} block has no trailing whitespace`)
  }
})

test('extractPartSource returns the exact block or null', () => {
  const plate = extractPartSource(SYNTHETIC, 'plate')
  assert.ok(plate?.startsWith('def plate():'))
  assert.ok(plate?.includes('s3d.box("plate", 40, 40, 4)'))
  assert.ok(!plate?.includes('def peg'))
  assert.equal(extractPartSource(SYNTHETIC, 'nope'), null)
})

test('patchPartSource replaces a block in place, leaving siblings intact', () => {
  const next = patchPartSource(SYNTHETIC, 'plate', 'def plate():\n    return s3d.box("plate", 50, 50, 5)\n')
  assert.deepEqual(listParts(next), ['main', 'plate', 'peg'])
  const plate = extractPartSource(next, 'plate')
  assert.ok(plate.includes('50, 50, 5'))
  assert.ok(!plate.includes('40, 40, 4'))
  assert.ok(extractPartSource(next, 'main')?.includes('return plate()'))
  assert.ok(extractPartSource(next, 'peg')?.includes('s3d.box("peg"'))
})

test('patchPartSource creates an undefined part AFTER existing defs (never displacing root)', () => {
  const next = patchPartSource(SYNTHETIC, 'boss', 'def boss():\n    return s3d.box("boss", 6, 6, 6)\n', {
    create: true,
  })
  assert.deepEqual(listParts(next), ['main', 'plate', 'peg', 'boss'])
  assert.ok(next.indexOf('def main') < next.indexOf('def boss'))
})

test('Sprint B: patchPartSource deduplicates shadowed duplicate defs when replacing', () => {
  const withDups = [
    'import sand3d as s3d',
    '',
    'def scene():',
    '    return peg()',
    '',
    'def peg():',
    '    return s3d.box("peg", 8, 8, 10)',
    '',
    'def plate():',
    '    return s3d.box("plate", 40, 40, 4)',
    '',
    'def peg():',
    '    return s3d.box("peg", 99, 99, 99)',
    '',
  ].join('\n')
  const patched = patchPartSource(withDups, 'peg', 'def peg():\n    return s3d.box("peg", 12, 12, 20)\n')
  assert.deepEqual(listParts(patched), ['scene', 'peg', 'plate'])
  assert.ok(patched.includes('12, 12, 20'))
  assert.ok(!patched.includes('8, 8, 10'))
  assert.ok(!patched.includes('99, 99, 99'))
})

test('patchPartSource throws for a missing part without create', () => {
  assert.throws(() => patchPartSource(SYNTHETIC, 'nope', 'x = 1'), /part "nope" is not defined/)
})

test('works on the real multi.py sidecar fixture', () => {
  const src = readFileSync(resolve(import.meta.dirname, '..', 'sidecar', 'tests', 'multi.py'), 'utf8')
  const names = listParts(src)
  assert.ok(names.includes('main'))
  assert.ok(names.length >= 2)
  for (const n of names) {
    const block = extractPartSource(src, n)
    assert.ok(block?.startsWith(`def ${n}`), `${n} block starts at its def`)
    const next = patchPartSource(src, n, block)
    assert.equal(next, src, 're-patching a block with itself is a no-op')
  }
})

// ------------------------------------------------ M7 Naming-Law resolver tests

const DUST_HOUSE_STYLE = [
  'import sand3d as s3d',
  '',
  'def house():',
  '    return s3d.assembly("house", window_set(), lamp_tower(), moss_patches())',
  '',
  'def window_set(w=170, h=230, depth=40):',
  '    # comment mentioning "fake_part" should be ignored',
  '    frame = s3d.box(\'front_window_frame\', w + 30, depth, h + 30)',
  '    s3d.material(frame, \'painted_metal\', color=\'#d9a78d\')',
  '    glass = s3d.at(s3d.box(\'front_glazing\', w - 15, 8, h - 25), y=depth / 2 + 3, z=15)',
  '    back = s3d.box(width=40, depth=10, height=80, name="back_panel")',
  '    return s3d.group(\'window_set_part\', frame, glass, back)',
  '',
  'def lamp_tower(d=210, h=700):',
  '    cap = s3d.at(s3d.cone(\'lamp_cap\', 260, 80, d2=130), z=h * 0.82)',
  '    return s3d.group(\'lamp_tower_part\', cap)',
  '',
  'def moss_patches(h=8):',
  '    ob = s3d.extrude(\'moss_patch\', s3d.polygon(5, 100), h)',
  '    return s3d.group(\'moss_part\', ob)',
  '',
].join('\n')

test('resolvePartContext: exact def match uses fast path with 1-based line numbers', () => {
  const ctx = resolvePartContext(DUST_HOUSE_STYLE, 'lamp_tower')
  assert.ok(ctx)
  assert.equal(ctx.matchedBy, 'def')
  assert.equal(ctx.defName, 'lamp_tower')
  assert.equal(ctx.partName, 'lamp_tower')
  assert.equal(ctx.resolvedName, 'lamp_tower')
  assert.equal(ctx.defLineStart, 14)
  assert.equal(ctx.defLineEnd, 16)
  assert.equal(ctx.lineStart, 14)
  assert.equal(ctx.lineEnd, 16)
  assert.ok(ctx.defSource.startsWith('def lamp_tower('))
})

test('resolvePartContext: resolves positional verb arg, nested call, and keyword name= arg', () => {
  // Nested s3d.at(s3d.box('front_glazing', ...)) → attributes to verb "box"
  const glass = resolvePartContext(DUST_HOUSE_STYLE, 'front_glazing')
  assert.ok(glass)
  assert.equal(glass.matchedBy, 'verb')
  assert.equal(glass.defName, 'window_set')
  assert.equal(glass.verb, 'box')
  assert.equal(glass.lineStart, 10)
  assert.equal(glass.lineEnd, 10)
  assert.ok(glass.snippet.includes("s3d.box('front_glazing'"))
  assert.ok(glass.defSource.startsWith('def window_set('))

  // Keyword name="back_panel"
  const back = resolvePartContext(DUST_HOUSE_STYLE, 'back_panel')
  assert.ok(back)
  assert.equal(back.matchedBy, 'verb')
  assert.equal(back.defName, 'window_set')
  assert.equal(back.verb, 'box')
  assert.equal(back.lineStart, 11)

  // Nested s3d.at(s3d.cone('lamp_cap', ...)) → attributes to verb "cone", not "at"
  const cap = resolvePartContext(DUST_HOUSE_STYLE, 'lamp_cap')
  assert.ok(cap)
  assert.equal(cap.matchedBy, 'verb')
  assert.equal(cap.defName, 'lamp_tower')
  assert.equal(cap.verb, 'cone')
  assert.equal(cap.lineStart, 15)

  // Ignores comments and s3d.material(...)
  assert.equal(resolvePartContext(DUST_HOUSE_STYLE, 'fake_part'), null)
  assert.equal(resolvePartContext(DUST_HOUSE_STYLE, 'painted_metal'), null)
})

test('resolvePartContext: strips Blender .NNN duplicate node suffix as fallback', () => {
  const dup = resolvePartContext(DUST_HOUSE_STYLE, 'moss_patch.002')
  assert.ok(dup)
  assert.equal(dup.partName, 'moss_patch.002')
  assert.equal(dup.resolvedName, 'moss_patch')
  assert.equal(dup.defName, 'moss_patches')
  assert.equal(dup.matchedBy, 'verb')
  assert.equal(dup.verb, 'extrude')
  assert.equal(dup.lineStart, 19)
})

test('resolvePartContext + patchPartSource work on multi.py GLB node names (plate/boss/pin)', () => {
  const src = readFileSync(resolve(import.meta.dirname, '..', 'sidecar', 'tests', 'multi.py'), 'utf8')
  const boss = resolvePartContext(src, 'boss')
  assert.ok(boss)
  assert.equal(boss.matchedBy, 'verb')
  assert.equal(boss.defName, 'part_boss')
  assert.equal(boss.verb, 'cylinder')

  // Patching by GLB node name ("boss") replaces `def part_boss():` in place
  const updated = patchPartSource(
    src,
    'boss',
    'def part_boss():\n    boss = s3d.cylinder("boss", 18, 12)\n    s3d.at(boss, x=12, y=8, z=4)\n    return boss\n',
  )
  assert.deepEqual(listParts(updated), ['main', 'part_plate', 'part_boss', 'part_pin'])
  assert.ok(updated.includes('s3d.cylinder("boss", 18, 12)'))
  assert.ok(!updated.includes('s3d.cylinder("boss", 12, 8)'))
})

test('buildPartLocationHints maps GLB node names to def + line hints', () => {
  const hints = buildPartLocationHints(DUST_HOUSE_STYLE, ['front_glazing', 'lamp_cap', 'moss_patch.001'])
  assert.equal(hints.front_glazing.defName, 'window_set')
  assert.equal(hints.front_glazing.lineStart, 10)
  assert.equal(hints.lamp_cap.defName, 'lamp_tower')
  assert.equal(hints.lamp_cap.verb, 'cone')
  assert.equal(hints['moss_patch.001'].defName, 'moss_patches')
})

test('buildContextEditPrompt + spliceContextDraft: single-def splice preserves siblings; full rewrite replaces all', () => {
  const ctx = resolvePartContext(DUST_HOUSE_STYLE, 'lamp_cap')
  const prompt = buildContextEditPrompt({
    prompt: 'Make the lamp cap taller',
    editInstruction: 'increase cone height from 80 to 120',
    context: ctx,
  })
  assert.ok(prompt.includes('Edit part "lamp_cap"'))
  assert.ok(prompt.includes('def lamp_tower'))
  assert.ok(prompt.includes('increase cone height from 80 to 120'))
  assert.ok(prompt.includes("s3d.cone('lamp_cap'"))

  // Single-def draft (even with import line) splices cleanly without clobbering siblings
  const singleDefDraft = [
    'import sand3d as s3d',
    '',
    'def lamp_tower(d=210, h=700):',
    '    cap = s3d.at(s3d.cone(\'lamp_cap\', 260, 120, d2=130), z=h * 0.82)',
    '    return s3d.group(\'lamp_tower_part\', cap)',
    '',
  ].join('\n')
  const spliced = spliceContextDraft(DUST_HOUSE_STYLE, 'lamp_tower', singleDefDraft)
  assert.deepEqual(listParts(spliced), ['house', 'window_set', 'lamp_tower', 'moss_patches'])
  assert.ok(spliced.includes("s3d.cone('lamp_cap', 260, 120"))
  assert.ok(spliced.includes("s3d.box('front_glazing'"), 'sibling window_set preserved')

  // Full multi-def rewrite replaces the whole program
  const fullRewrite = 'import sand3d as s3d\n\ndef main():\n    return a()\n\ndef a():\n    return s3d.box("a", 1, 1, 1)\n'
  assert.equal(spliceContextDraft(DUST_HOUSE_STYLE, 'lamp_tower', fullRewrite), fullRewrite)

  // P0 guard: 0-def garbage (e.g. SEARCH/REPLACE diff) throws instead of wiping scene
  assert.throws(
    () => spliceContextDraft(DUST_HOUSE_STYLE, 'lamp_tower', '<<<<<<< SEARCH\nfoo\n=======\nbar\n>>>>>>> REPLACE'),
    /contains no top-level def blocks/,
  )
})

test('P0 perf: buildPartLocationHints on 100 defs + 1,000 GLB parts completes in < 100 ms', () => {
  const defs = ['import sand3d as s3d', '']
  const glbNames = []
  for (let i = 0; i < 100; i++) {
    defs.push(`def asset_${i}(seed=0):`)
    for (let j = 0; j < 10; j++) {
      defs.push(`    p${j} = s3d.box("part_${i}_${j}", 100, 100, 100)`)
      glbNames.push(`part_${i}_${j}${j % 3 === 0 ? '.001' : ''}`)
    }
    defs.push(`    return s3d.group("asset_${i}", p0)`)
    defs.push('')
  }
  const src = defs.join('\n')
  const t0 = performance.now()
  const hints = buildPartLocationHints(src, glbNames)
  const dt = performance.now() - t0
  assert.equal(Object.keys(hints).length, 1000)
  assert.equal(hints['part_42_0.001'].defName, 'asset_42')
  assert.ok(dt < 100, `buildPartLocationHints took ${dt.toFixed(1)} ms (expected < 100 ms)`)
})

test('L4: partSpans excludes trailing module-level code from the last def', () => {
  const src = [
    'import sand3d as s3d',
    '',
    'def main():',
    '    return s3d.box("b", 10, 10, 10)',
    '',
    'SCALE = 1.0',
    'if __name__ == "__main__":',
    '    main()',
    '',
  ].join('\n')
  const patched = patchPartSource(src, 'main', 'def main():\n    return s3d.box("b", 20, 20, 20)\n')
  assert.ok(patched.includes('SCALE = 1.0'), 'trailing module-level constant preserved')
  assert.ok(patched.includes('if __name__ == "__main__":'), 'trailing main guard preserved')
})

test('Sprint C: lintRussianDollStructure flags duplicate defs, flat monoliths, and .00N spam', async () => {
  const { lintRussianDollStructure } = await import(new URL('../lib/core.mjs', import.meta.url).href)
  const clean = 'import sand3d as s3d\n\ndef scene():\n    return doll()\n\ndef doll():\n    return s3d.box("a", 10, 10, 10)\n'
  assert.deepEqual(lintRussianDollStructure(clean, [{ name: 'a' }]), [])

  const dupAndMonolith = 'def scene():\n    pass\n\ndef scene():\n    pass\n'
  const w1 = lintRussianDollStructure(dupAndMonolith, [{ name: 'p' }])
  assert.ok(w1.some((m) => m.includes('duplicate top-level def')))

  const flat = 'def scene():\n    pass\n'
  const manyParts = Array.from({ length: 45 }, (_, i) => ({ name: i < 8 ? `leaf.${String(i + 1).padStart(3, '0')}` : `part_${i}` }))
  const w2 = lintRussianDollStructure(flat, manyParts)
  assert.ok(w2.some((m) => m.includes('flat monolith')))
  assert.ok(w2.some((m) => m.includes('auto-suffixed duplicate node names')))

  // Wave 9 Slice A: warn when s3d.at() wraps a group/def containing s3d.joint()
  const atJointInline = 'import sand3d as s3d\n\ndef scene():\n    return s3d.at(s3d.group("door", s3d.joint("hinge", s3d.box("leaf", 10, 10, 10))), x=500)\n'
  const w3 = lintRussianDollStructure(atJointInline)
  assert.ok(w3.some((m) => m.includes('s3d.at(...) wraps a group/def containing s3d.joint')))

  const atJointDef = 'import sand3d as s3d\n\ndef vault_door():\n    return s3d.joint("hinge", s3d.box("leaf", 10, 10, 10))\n\ndef scene():\n    return s3d.at(vault_door(), x=500)\n'
  const w4 = lintRussianDollStructure(atJointDef)
  assert.ok(w4.some((m) => m.includes('s3d.at(...) wraps a group/def containing s3d.joint')))
})