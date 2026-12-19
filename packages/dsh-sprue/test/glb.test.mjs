import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { parseGlbSummary } from '../lib/core.mjs'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const load = (name) => new Uint8Array(readFileSync(join(fixtures, name)))

// mm tolerance: float32 accessor noise + cylinder tessellation (inscribed polygon)
const TOL = 0.6

function assertBbox(box, min, max, tol = TOL) {
  assert.ok(box, 'bbox present')
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(box.min[i] - min[i]) <= tol, `min[${i}]: ${box.min[i]} !~= ${min[i]}`)
    assert.ok(Math.abs(box.max[i] - max[i]) <= tol, `max[${i}]: ${box.max[i]} !~= ${max[i]}`)
  }
}

function partMap(summary) {
  return Object.fromEntries(summary.parts.map((p) => [p.name, p]))
}

test('simple.glb → baseplate + peg in z-up mm (sand3d convention)', () => {
  const s = parseGlbSummary(load('simple.glb'))
  assert.deepEqual(s.parts.map((p) => p.name).sort(), ['baseplate', 'peg'])
  const by = partMap(s)
  // box 60×40×4, X/Y centered, z 0..4
  assertBbox(by.baseplate.bboxMm, [-30, -20, 0], [30, 20, 4])
  // cylinder ⌀8×12 placed at z=4 → z 4..16 (TRS chain applied)
  assertBbox(by.peg.bboxMm, [-4, -4, 4], [4, 4, 16])
  assertBbox(s.totalBboxMm, [-30, -20, 0], [30, 20, 16])
})

test('medium.glb → single fused node "base" (join keeps the first name)', () => {
  const s = parseGlbSummary(load('medium.glb'))
  assert.deepEqual(s.parts.map((p) => p.name), ['base'])
  // L-bracket 50×30 footprint, wall up to z=30; holes do not change the bbox
  assertBbox(s.parts[0].bboxMm, [-25, -15, 0], [25, 15, 30])
  assertBbox(s.totalBboxMm, [-25, -15, 0], [25, 15, 30])
})

test('multi.glb → plate/boss/pin with TRS placements (GLB order ≠ source order)', () => {
  const s = parseGlbSummary(load('multi.glb'))
  assert.deepEqual(s.parts.map((p) => p.name).sort(), ['boss', 'pin', 'plate'])
  const by = partMap(s)
  assertBbox(by.plate.bboxMm, [-20, -20, 0], [20, 20, 4])
  // boss ⌀12×8 at (12, 8, 4)
  assertBbox(by.boss.bboxMm, [6, 2, 4], [18, 14, 12])
  // pin ⌀5×14 at (-12, -8, 4)
  assertBbox(by.pin.bboxMm, [-14.5, -10.5, 4], [-9.5, -5.5, 18])
  assertBbox(s.totalBboxMm, [-20, -20, 0], [20, 20, 18])
})

test('throws on malformed GLB input', () => {
  assert.throws(() => parseGlbSummary(new Uint8Array([1, 2, 3])))
  assert.throws(() => parseGlbSummary(new Uint8Array(0)))
  assert.throws(() => parseGlbSummary(new Uint8Array(20))) // right size, bad magic
})

// ------------------------------------------------------------- regression F-glb

/** Minimal JSON-only GLB: the parser reads accessor min/max + node TRS, no BIN data needed. */
function tinyGlb(json) {
  let txt = JSON.stringify(json)
  while (txt.length % 4 !== 0) txt += ' ' // JSON chunk pads with spaces (spec)
  const jsonBuf = Buffer.from(txt, 'utf8')
  const total = 12 + 8 + jsonBuf.length
  const out = Buffer.alloc(total)
  out.write('glTF', 0, 'ascii')
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(total, 8)
  out.writeUInt32LE(jsonBuf.length, 12)
  out.writeUInt32LE(0x4e4f534a, 16) // 'JSON'
  jsonBuf.copy(out, 20)
  return new Uint8Array(out)
}

const MESH0 = {
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ componentType: 5126, count: 24, type: 'VEC3', min: [-1, -1, -2], max: [1, 1, 0] }],
  buffers: [{ byteLength: 0 }],
}

test('regression: bbox touching an axis plane never yields -0 (harness lossless-JSON law)', () => {
  // glTF z max = 0 → sand3d y min = -0*1000 = -0 without normalization; the
  // harness walkJsonValue rejects -0 and blanks the entire tool response.
  const s = parseGlbSummary(tinyGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'slab', translation: [0, 0, 0] }],
    ...MESH0,
  }))
  assert.equal(s.parts.length, 1)
  // sand3d(x, -z, y) mm: x -1000..1000, y -(z) 0..2000, z -1000..1000
  assert.deepEqual(s.parts[0].bboxMm.min, [-1000, 0, -1000])
  assert.deepEqual(s.parts[0].bboxMm.max, [1000, 2000, 1000])
  for (const box of [s.parts[0].bboxMm, s.totalBboxMm]) {
    for (const v of [...box.min, ...box.max]) {
      assert.ok(!Object.is(v, -0), `-0 leaked into bbox: ${JSON.stringify(box)}`)
    }
  }
})

test('lights: punctual defs under extensions.KHR_lights_punctual (sand3d placement)', () => {
  const s = parseGlbSummary(tinyGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [
      { mesh: 0, name: 'floor', translation: [0, 0, 0] },
      { name: 'lamp', translation: [0.1, -0.2, 0.3], extensions: { KHR_lights_punctual: { light: 0 } } },
    ],
    ...MESH0,
    extensions: {
      KHR_lights_punctual: {
        lights: [{
          type: 'point',
          intensity: 1000 / (4 * Math.PI),
          name: 'lamp',
          color: [1, 0.898, 0.8],
          extras: { s3d_light: { kind: 'point', power: 1000, color: '#ffe5cc', shadow: true, size: 0.05 } },
        }],
      },
    },
  }))
  assert.equal(s.lights.length, 1)
  const L = s.lights[0]
  assert.equal(L.name, 'lamp')
  assert.equal(L.type, 'point')
  assert.equal(L.powerLm, 1000)
  assert.ok(Math.abs(L.intensityCd - 1000 / (4 * Math.PI)) < 1e-9)
  assert.equal(L.colorHex, '#ffe5cc')
  assert.equal(L.shadow, true)
  // glTF (0.1, -0.2, 0.3) m → sand3d mm (x, -z, y) = (100, -300, -200)
  assert.deepEqual(L.positionMm, [100, -300, -200])
})

test('lights: root-level `lights` (spec placement) also parses; missing extras stay null', () => {
  const s = parseGlbSummary(tinyGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'sun', translation: [0, 0, 0], extensions: { KHR_lights_punctual: { light: 0 } } }],
    ...MESH0,
    lights: [{ type: 'directional', intensity: 25 }],
  }))
  assert.equal(s.lights.length, 1)
  const L = s.lights[0]
  assert.equal(L.name, 'sun')
  assert.equal(L.type, 'directional')
  assert.equal(L.powerLm, 25 * 4 * Math.PI) // intensity · 4π fallback
  assert.equal(L.colorHex, null)
  assert.equal(L.shadow, null)
})

test('F2: point light strictly inside a mesh bbox is flagged via occludedBy', () => {
  const s = parseGlbSummary(tinyGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: 'sun_sphere', mesh: 0 },
      // glTF (0.05, 0.05, -0.05) m → sand3d mm (50, 50, 50), inside [0..100, 0..100, 0..100]
      { name: 'trapped_lamp', translation: [0.05, 0.05, -0.05], extensions: { KHR_lights_punctual: { light: 0 } } },
    ],
    meshes: [{ name: 'm0', primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [0, 0, -0.1], max: [0.1, 0.1, 0] }],
    extensions: {
      KHR_lights_punctual: {
        lights: [{ name: 'trapped_lamp', type: 'point', intensity: 50 }],
      },
    },
  }))
  assert.equal(s.lights.length, 1)
  assert.equal(s.lights[0].occludedBy, 'sun_sphere')
})

test('Sprint C: parses node.extras.s3d_joint into joints[] with world mm anchor', () => {
  const s = parseGlbSummary(tinyGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [
      {
        name: 'arm_L',
        translation: [0.165, 0.41, 0],
        extras: {
          s3d_joint: {
            name: 'shoulder_L',
            kind: 'revolute',
            axis: '+X',
            range: [-120, 120],
          },
        },
      },
    ],
    ...MESH0,
  }))
  assert.equal(s.joints.length, 1)
  const j = s.joints[0]
  assert.equal(j.name, 'shoulder_L')
  assert.equal(j.node, 'arm_L')
  assert.equal(j.kind, 'revolute')
  assert.equal(j.axis, '+X')
  assert.deepEqual(j.range, [-120, 120])
  assert.deepEqual(j.positionMm, [165, 0, 410])
})

test('parses s3d_joint.role and s3d_anchor extras for shared IK contract', () => {
  const s = parseGlbSummary(tinyGlb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [
      {
        name: 'wri_l_yaw',
        translation: [-0.19, 0.88, 0.26],
        children: [1],
        extras: {
          s3d_joint: {
            name: 'kai_wri_l_yaw',
            role: 'arm_l.wrist_yaw',
            kind: 'revolute',
            axis: '+Z',
            range: [-95, 95],
          },
        },
      },
      {
        name: 'kai_grip_l',
        translation: [0, -0.075, -0.014],
        extras: {
          s3d_anchor: {
            name: 'kai_grip_l',
            role: 'hand_l.grip',
          },
        },
      },
    ],
    ...MESH0,
  }))
  assert.equal(s.joints.length, 1)
  assert.equal(s.joints[0].role, 'arm_l.wrist_yaw')
  assert.equal(s.anchors?.length, 1)
  assert.equal(s.anchors[0].name, 'kai_grip_l')
  assert.equal(s.anchors[0].role, 'hand_l.grip')
  assert.deepEqual(s.anchors[0].positionMm, [-190, -246, 805])
})