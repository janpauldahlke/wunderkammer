import test from 'node:test'
import assert from 'node:assert/strict'
import { fitImageDimensions } from '../lib/core.mjs'

test('passes through sizes already 512²-aligned and %32', () => {
  assert.deepEqual(fitImageDimensions(512, 512), { width: 512, height: 512 })
  assert.deepEqual(fitImageDimensions(64, 64), { width: 64, height: 64 })
})

test('downscales to the 512² area cap with %32 sides', () => {
  // sqrt(262144/786432) = 0.5774 → 591→576, 443→416
  assert.deepEqual(fitImageDimensions(1024, 768), { width: 576, height: 416 })
  assert.deepEqual(fitImageDimensions(640, 480), { width: 576, height: 416 })
})

test('snaps to %32 without upscaling', () => {
  assert.deepEqual(fitImageDimensions(300, 300), { width: 288, height: 288 })
})

test('enforces the 32px floor', () => {
  assert.deepEqual(fitImageDimensions(16, 16), { width: 32, height: 32 })
})

test('result always satisfies the Dust image law', () => {
  for (const [w, h] of [[1024, 768], [300, 300], [16, 16], [2000, 100], [100, 2000], [511, 513]]) {
    const r = fitImageDimensions(w, h)
    assert.ok(r.width % 32 === 0 && r.height % 32 === 0, `${w}x${h} → ${r.width}x${r.height} not %32`)
    assert.ok(r.width * r.height <= 512 * 512, `${w}x${h} → area exceeded`)
    assert.ok(r.width >= 32 && r.height >= 32)
  }
})

test('rejects invalid dimensions', () => {
  assert.throws(() => fitImageDimensions(0, 100))
  assert.throws(() => fitImageDimensions(-5, 100))
  assert.throws(() => fitImageDimensions(100.5, 100))
  assert.throws(() => fitImageDimensions(100, NaN))
})