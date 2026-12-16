/**
 * H2 (review 2026-12-16): stage-unit contract — the viewer stage is uniformly
 * MILLIMETRES (loadGlb normalises the metric GLB ×MM_PER_M), and the framing
 * / grid maths floors live in millimetres, not metres.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { MM_PER_M, stageFrameMetrics, stageGridMetrics } = await import(
  new URL('../lib/core.mjs', import.meta.url).href
)

test('H2: MM_PER_M is the glTF-metre → stage-mm factor', () => {
  assert.equal(MM_PER_M, 1000)
})

test('H2: stageFrameMetrics frames real mm scenes honestly (no 10 m floor bug)', () => {
  // 60×40×12 mm plate+peg (the fixture): framed at ~123 mm, not ~20.5 m
  const f = stageFrameMetrics([60, 40, 12], 45)
  const expected = (60 / (2 * Math.tan((45 * Math.PI) / 360))) * 1.7
  assert.equal(f.maxDim, 60)
  assert.ok(Math.abs(f.distance - expected) < 1e-9, `distance ${f.distance}`)
  assert.ok(f.distance > 100 && f.distance < 150, `distance ${f.distance}mm out of mm range`)
  assert.equal(f.minDistance, 10, '3% of 60 = 1.8 mm → 10 mm dolly floor')
  assert.equal(f.maxDistance, expected * 12, 'Slice B ceiling: 12× framing distance')
  assert.ok(Math.abs(f.near - expected / 100) < 1e-9)
  assert.equal(f.far, expected * 20)
})

test('H2: tiny parts clamp at 10 MILLIMETRES (pre-fix: floored at 10 m)', () => {
  const f = stageFrameMetrics([2, 1.5, 0.8], 45)
  assert.equal(f.maxDim, 10, 'floor is 10 mm')
  assert.equal(f.distance, stageFrameMetrics([10, 10, 10], 45).distance)
  assert.equal(f.minDistance, 10)
  assert.ok(f.distance < 25, `tiny-part distance ${f.distance}mm — centimetres, not metres`)
})

test('H2: large scenes scale the clamps (12 m forest site)', () => {
  const f = stageFrameMetrics([12000, 8000, 3000], 45)
  assert.equal(f.maxDim, 12000)
  assert.equal(f.minDistance, 360, '3% — dolly can enter the scene')
  assert.ok(f.distance > 20000, `distance ${f.distance}mm`)
  assert.equal(f.maxDistance, f.distance * 12)
})

test('H2: stageGridMetrics renders 10 mm cells sized to the model', () => {
  const g = stageGridMetrics([60, 40, 12])
  assert.equal(g.cell, 10)
  assert.equal(g.size, 100, '60×1.6 = 96 → round up to a 50 mm block')
  assert.equal(g.divisions, 10)
  // a metre-valued mistake still floors to a sane 50 mm grid, never 50 m
  const tiny = stageGridMetrics([0.06, 0.04, 0.012])
  assert.equal(tiny.size, 50)
  assert.equal(tiny.divisions, 5)
  // huge scene: 3 m × 1.6 = 4.8 m grid, 480 cells of 10 mm
  const big = stageGridMetrics([3000, 3000, 500])
  assert.equal(big.size, 4800)
  assert.equal(big.divisions, 480)
})