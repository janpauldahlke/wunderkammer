import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDustHeader, stripCodeFences, looksLikeSand3d } from '../lib/core.mjs'

test('buildDustHeader: default exact key order, no spaces', () => {
  assert.equal(
    buildDustHeader(),
    '{"task":"generate","lang":"sand3d","version":"1.x.x","form":"parts","joints":false}',
  )
})

test('buildDustHeader: bbox integer mm, exact shape', () => {
  assert.equal(
    buildDustHeader({ bbox: { min: [-30, -30, 0], max: [30, 30, 80] } }),
    '{"task":"generate","lang":"sand3d","version":"1.x.x","form":"parts","joints":false,"bbox":{"min":[-30,-30,0],"max":[30,30,80]}}',
  )
})

test('buildDustHeader: largestDimension alternative', () => {
  assert.equal(
    buildDustHeader({ largestDimension: 120 }),
    '{"task":"generate","lang":"sand3d","version":"1.x.x","form":"parts","joints":false,"largest_dimension":120}',
  )
})

test('buildDustHeader: bbox and largestDimension are mutually exclusive', () => {
  assert.throws(
    () => buildDustHeader({ bbox: { min: [0, 0, 0], max: [1, 1, 1] }, largestDimension: 5 }),
    /mutually exclusive/,
  )
})

test('buildDustHeader: non-integer mm rejected', () => {
  assert.throws(() => buildDustHeader({ bbox: { min: [0.5, 0, 0], max: [1, 1, 1] } }), /integer mm/)
  assert.throws(() => buildDustHeader({ largestDimension: 12.5 }), /integer mm/)
})

test('buildDustHeader: form flat + joints true', () => {
  assert.equal(
    buildDustHeader({ form: 'flat', joints: true }),
    '{"task":"generate","lang":"sand3d","version":"1.x.x","form":"flat","joints":true}',
  )
})

test('stripCodeFences: python fence, bare fence, and plain text', () => {
  assert.equal(stripCodeFences('```python\nimport sand3d as s3d\n```\n'), 'import sand3d as s3d\n')
  assert.equal(stripCodeFences('```\nimport sand3d as s3d\n```'), 'import sand3d as s3d\n')
  assert.equal(stripCodeFences('import sand3d as s3d\n'), 'import sand3d as s3d\n')
  assert.equal(stripCodeFences('text with trailing spaces   '), 'text with trailing spaces\n')
})

test('looksLikeSand3d: recognizes import + def, rejects prose', () => {
  assert.ok(looksLikeSand3d('import sand3d as s3d\ndef main():\n    return s3d.box("b", 1, 1, 1)\n'))
  assert.ok(looksLikeSand3d('from sand3d import box\ndef x(): pass\n'))
  assert.ok(!looksLikeSand3d('I cannot help with that.'))
  assert.ok(!looksLikeSand3d('import sand3d as s3d\n# no defs here\n'))
})