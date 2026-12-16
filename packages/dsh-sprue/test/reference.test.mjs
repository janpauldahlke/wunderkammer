import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const corePath = new URL('../lib/core.mjs', import.meta.url)
const {
  toSand3d,
  faceAxisLabel,
  formatPartReference,
  bboxReadout,
  collectCoplanarFaceTriangles,
} = await import(corePath.href)

test('toSand3d applies the AXIS LAW glTF(x,y,z) ↔ sand3d(x,−z,y)', () => {
  assert.deepEqual(toSand3d([1, 2, 3]), [1, -3, 2])
  assert.deepEqual(toSand3d([0, 0, 0]), [0, 0, 0])
})

test('faceAxisLabel picks the dominant axis with + preference on ties', () => {
  assert.equal(faceAxisLabel([0, 0, 1]), '+Z')
  assert.equal(faceAxisLabel([0, 0, -1]), '-Z')
  assert.equal(faceAxisLabel([1, 0, 0]), '+X')
  assert.equal(faceAxisLabel([-1, 0, 0]), '-X')
  assert.equal(faceAxisLabel([0, 1, 0]), '+Y')
  assert.equal(faceAxisLabel([0, -1, 0]), '-Y')
  // ties resolve toward +X, then +Y, then +Z
  assert.equal(faceAxisLabel([1, 1, 0]), '+X')
  assert.equal(faceAxisLabel([-1, -1, 0]), '-X')
  assert.equal(faceAxisLabel([0, 1, 1]), '+Y')
  assert.equal(faceAxisLabel([0, -1, -1]), '-Y')
  assert.equal(faceAxisLabel([1, 1, 1]), '+X')
})

test('formatPartReference: top-face click on a 20mm plate → @part:base @face:+Z(z=20mm)', () => {
  // glTF y-up: point on the top face of a plate from y=0..20, normal +Y
  const ref = formatPartReference({
    partName: 'base',
    pointGltf: [12.5, 20, -7.25],
    normalGltf: [0, 1, 0],
  })
  assert.equal(ref, '@part:base @face:+Z(z=20mm)')
})

test('formatPartReference: side faces map through the axis law', () => {
  // glTF +X face → sand3d +X
  assert.equal(
    formatPartReference({ partName: 'peg', pointGltf: [30, 5, 5], normalGltf: [1, 0, 0] }),
    '@part:peg @face:+X(x=30mm)',
  )
  // glTF +Z face → sand3d −Y (toSand3d([0,0,1]) = [0,−1,0])
  assert.equal(
    formatPartReference({ partName: 'peg', pointGltf: [0, 5, 15], normalGltf: [0, 0, 1] }),
    '@part:peg @face:-Y(y=-15mm)',
  )
  // glTF −Z face → sand3d +Y
  assert.equal(
    formatPartReference({ partName: 'peg', pointGltf: [0, 5, -15], normalGltf: [0, 0, -1] }),
    '@part:peg @face:+Y(y=15mm)',
  )
})

test('formatPartReference rounds to integer mm', () => {
  const ref = formatPartReference({
    partName: 'boss',
    pointGltf: [10.4, 19.6, 2.5],
    normalGltf: [0, 1, 0],
  })
  assert.equal(ref, '@part:boss @face:+Z(z=20mm)')
})

test('formatPartReference returns null without a part name', () => {
  assert.equal(
    formatPartReference({ partName: null, pointGltf: [0, 0, 0], normalGltf: [0, 1, 0] }),
    null,
  )
})

test('bboxReadout formats W × D × H in mm', () => {
  assert.equal(
    bboxReadout({ min: [-30, -20, 0], max: [30, 20, 16] }),
    '60 × 40 × 16 mm',
  )
  assert.equal(bboxReadout({ min: [0, 0, 0], max: [10.25, 4, 16] }), '10.3 × 4 × 16 mm')
  assert.equal(bboxReadout(null), null)
  assert.equal(bboxReadout(undefined), null)
})

test('Click-to-Reference: stage-mm hit point formats to mm (H2 — no per-kind rescale anymore)', () => {
  // 20 mm plate top face — the stage is uniformly mm now (loadGlb normalises
  // the metric GLB ×1000), so hit points feed formatPartReference directly.
  assert.equal(
    formatPartReference({ partName: 'base', pointGltf: [12.5, 20, -7.25], normalGltf: [0, 1, 0] }),
    '@part:base @face:+Z(z=20mm)',
  )
})

test('collectCoplanarFaceTriangles: clusters coplanar split-vertex face and stops at 90° crease', () => {
  // 3 non-indexed triangles (Blender glTF style):
  // tri 0 + tri 1 form a flat +Z square at z=10; tri 2 is a 90° +X side wall sharing edge x=1,z=10
  const positions = new Float32Array([
    // tri 0 (top +Z)
    0, 0, 10,  1, 0, 10,  1, 1, 10,
    // tri 1 (top +Z, shares (0,0,10) and (1,1,10))
    0, 0, 10,  1, 1, 10,  0, 1, 10,
    // tri 2 (side wall +X, 90° crease)
    1, 0, 10,  1, 0, 0,   1, 1, 10,
  ])
  const topCluster = collectCoplanarFaceTriangles(positions, null, 0, { maxAngleDeg: 50 }).sort()
  assert.deepEqual(topCluster, [0, 1], 'both top-face triangles grouped, 90° side wall excluded')

  const sideCluster = collectCoplanarFaceTriangles(positions, null, 2, { maxAngleDeg: 50 })
  assert.deepEqual(sideCluster, [2], 'side wall does not spill onto top face')
})

test('collectCoplanarFaceTriangles: follows smooth curved surface within crease angle', () => {
  // Two indexed triangles meeting at 30° dihedral (within 50° threshold)
  const rad = (30 * Math.PI) / 180
  const positions = new Float32Array([
    0, 0, 0,               // 0
    1, 0, 0,               // 1
    0, 1, 0,               // 2
    1, 1, 0,               // 3 (tri 0+1 flat? make tri 1 tilted 30° around x=1 edge)
    1 + Math.cos(rad), 0, -Math.sin(rad), // 4
  ])
  const indices = new Uint16Array([
    0, 1, 2,   // normal (0, 0, 1)
    1, 4, 2,   // tilted ~30°
  ])
  const smooth = collectCoplanarFaceTriangles(positions, indices, 0, { maxAngleDeg: 50 }).sort()
  assert.deepEqual(smooth, [0, 1], 'smooth 30° seam included under 50° crease threshold')
  const sharp = collectCoplanarFaceTriangles(positions, indices, 0, { maxAngleDeg: 10 })
  assert.deepEqual(sharp, [0], 'tighter 10° threshold stops at 30° bend')
})