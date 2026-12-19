/**
 * H2 (review 2026-12-16): stage-unit contract — the viewer stage is uniformly
 * MILLIMETRES (loadGlb normalises the metric GLB ×MM_PER_M), and the framing
 * / grid maths floors live in millimetres, not metres.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const {
  MM_PER_M,
  normalizeGltfDirectionalIntensity,
  normalizeGltfPointIntensityForMmStage,
  stageFrameMetrics,
  stageGridMetrics,
  stageShadowFrustum,
} = await import(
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

test('H2 + Sprint B: stageGridMetrics scales cell by power-of-10 decades and bounds divisions in [10, 100]', () => {
  // 60 mm part → 10 mm cells, 100 mm extent, 10 divisions
  const g = stageGridMetrics([60, 40, 12])
  assert.equal(g.cell, 10)
  assert.equal(g.size, 100)
  assert.equal(g.divisions, 10)

  // tiny / metre-valued mistake still floors cleanly to 100 mm with 10 mm cells
  const tiny = stageGridMetrics([0.06, 0.04, 0.012])
  assert.equal(tiny.cell, 10)
  assert.equal(tiny.size, 100)
  assert.equal(tiny.divisions, 10)

  // 12 m room/forest site → 1 m (1000 mm) cells, 20 m extent, 20 divisions
  const room = stageGridMetrics([12_000, 3_000, 8_000])
  assert.equal(room.cell, 1_000)
  assert.equal(room.size, 20_000)
  assert.equal(room.divisions, 20)

  // 2 km landscape → 100 m (100_000 mm) cells, 3.5 km extent, 35 divisions (was 320,000!)
  const twoKm = stageGridMetrics([2_000_000, 300_000, 2_000_000])
  assert.equal(twoKm.cell, 100_000)
  assert.equal(twoKm.size, 3_500_000)
  assert.equal(twoKm.divisions, 35)

  // 10 km terrain → 1 km (1_000_000 mm) cells, 20 km extent, 20 divisions (was 1,600,000!)
  const tenKm = stageGridMetrics([10_000_000, 1_000_000, 10_000_000])
  assert.equal(tenKm.cell, 1_000_000)
  assert.equal(tenKm.size, 20_000_000)
  assert.equal(tenKm.divisions, 20)

  // Sweep across 7 orders of magnitude: divisions always in [10, 100] and size === cell * divisions
  for (const dim of [1, 10, 50, 60, 500, 625, 650, 3_000, 10_000, 12_000, 250_000, 2_000_000, 10_000_000]) {
    const m = stageGridMetrics([dim, dim / 2, dim])
    assert.ok(m.divisions >= 10 && m.divisions <= 100, `dim=${dim}: divisions=${m.divisions} out of [10, 100]`)
    assert.equal(m.size, m.cell * m.divisions, `dim=${dim}: size must equal cell * divisions`)
  }
})

test('Sprint C: GLB light unit normalization prevents whiteout & mm-stage 1e6 point attenuation', () => {
  assert.equal(normalizeGltfDirectionalIntensity(0), 0)
  assert.equal(normalizeGltfDirectionalIntensity(2.8), 2.8)
  // Raw lux (e.g. 70 lux owl or 100,000 noon sun) compresses into [3.0, 5.0] instead of clipping to white
  const owl = normalizeGltfDirectionalIntensity(70)
  assert.ok(owl >= 3.0 && owl <= 5.0, `70 lux -> ${owl}`)
  const noon = normalizeGltfDirectionalIntensity(100_000)
  assert.ok(noon >= 3.0 && noon <= 5.0, `100k lux -> ${noon}`)
  assert.ok(noon >= owl)

  // PointLight candela scales by MM_PER_M^2 (1e6) to counter mm-stage decay=2 attenuation
  assert.equal(normalizeGltfPointIntensityForMmStage(100), 100 * MM_PER_M * MM_PER_M)
  assert.equal(normalizeGltfPointIntensityForMmStage(0), 0)

  // Shadow frustum scales cleanly from 60 mm part to 50 m forest
  const small = stageShadowFrustum([60, 40, 12])
  const large = stageShadowFrustum([50_000, 12_000, 50_000])
  assert.ok(small.halfExtent >= 25 && small.normalBias >= 0.2)
  assert.ok(large.halfExtent > 40_000 && large.far > 200_000 && large.normalBias > 50)
})