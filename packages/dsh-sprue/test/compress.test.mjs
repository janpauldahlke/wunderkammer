import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analyzeGlbCompression,
  compressGlbStaticMeshes,
  evaluateCompressionAdvisory,
  parseGlbSummary,
} from '../lib/core.mjs'
import { SprueService } from '../lib/index.js'

/** Build a valid multi-mesh GLB v2 fixture with static meshes + one protected s3d_joint mesh. */
function buildSyntheticMultiMeshGlb() {
  // Single unit triangle (3 verts * 3 floats = 36 bytes) + normals (36 bytes) + indices (6 bytes padded to 8)
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const norm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
  const idx = new Uint16Array([0, 1, 2, 0])
  const bin = new Uint8Array(36 + 36 + 8)
  bin.set(new Uint8Array(pos.buffer), 0)
  bin.set(new Uint8Array(norm.buffer), 36)
  bin.set(new Uint8Array(idx.buffer), 72)

  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2, 3, 4] }],
    materials: [
      { name: 'stone', pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1] } },
      { name: 'brass', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.6, 0.2, 1] } },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 72, byteLength: 6, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    meshes: [
      { name: 'm0', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] },
      { name: 'm1', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] },
      { name: 'm2', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] },
      { name: 'm3', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 1 }] },
      { name: 'm4', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 1 }] },
    ],
    nodes: [
      { name: 'wall_a', mesh: 0, translation: [0, 0, 0] },
      { name: 'wall_b', mesh: 1, translation: [2, 0, 0] },
      { name: 'wall_c', mesh: 2, translation: [4, 0, 0] },
      // Protected by s3d_joint
      { name: 'arm_joint', mesh: 3, translation: [0, 2, 0], extras: { s3d_joint: { name: 'arm_swing', axis: '+X', range: [-45, 45] } } },
      // Protected by reel target name
      { name: 'hero_prop', mesh: 4, translation: [0, 4, 0] },
    ],
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4
  const jLen = jsonBytes.byteLength + pad
  const total = 12 + 8 + jLen + 8 + bin.byteLength
  const glb = new Uint8Array(total)
  const dv = new DataView(glb.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jLen, true)
  dv.setUint32(16, 0x4e4f534a, true)
  glb.set(jsonBytes, 20)
  for (let i = 0; i < pad; i++) glb[20 + jsonBytes.byteLength + i] = 0x20
  const binOff = 20 + jLen
  dv.setUint32(binOff, bin.byteLength, true)
  dv.setUint32(binOff + 4, 0x004e4942, true)
  glb.set(bin, binOff + 8)
  return glb
}

test('evaluateCompressionAdvisory escalates reminder frequency by mesh count and respects mute', () => {
  assert.equal(evaluateCompressionAdvisory(500).tier, 'none')
  assert.equal(evaluateCompressionAdvisory(500).shouldRemind, false)

  // Mild (>= 700): every 4th build
  assert.equal(evaluateCompressionAdvisory(800, { buildCounter: 1 }).shouldRemind, false)
  assert.equal(evaluateCompressionAdvisory(800, { buildCounter: 4 }).shouldRemind, true)

  // Moderate (>= 1200): every 2nd build
  assert.equal(evaluateCompressionAdvisory(1300, { buildCounter: 1 }).shouldRemind, false)
  assert.equal(evaluateCompressionAdvisory(1300, { buildCounter: 2 }).shouldRemind, true)

  // Urgent (>= 1800): every build
  assert.equal(evaluateCompressionAdvisory(1900, { buildCounter: 1 }).shouldRemind, true)

  // Muted: completely silent even at urgent tier
  const muted = evaluateCompressionAdvisory(2500, { muted: true, buildCounter: 1 })
  assert.equal(muted.tier, 'urgent')
  assert.equal(muted.shouldRemind, false)
  assert.equal(muted.message, null)
})

test('compressGlbStaticMeshes merges static meshes per material while protecting joints & reel targets', () => {
  const glb = buildSyntheticMultiMeshGlb()
  const before = parseGlbSummary(glb)
  assert.equal(before.parts.length, 5)

  const analysis = analyzeGlbCompression(glb, { protectedNames: ['hero_prop'] })
  assert.equal(analysis.totalMeshNodes, 5)
  assert.equal(analysis.protectedMeshNodes, 2) // arm_joint + hero_prop
  assert.equal(analysis.compressibleMeshNodes, 3) // wall_a, wall_b, wall_c
  assert.equal(analysis.estimatedMeshNodesAfter, 3) // 1 merged stone + 2 protected

  const res = compressGlbStaticMeshes(glb, { protectedNames: ['hero_prop'] })
  assert.equal(res.changed, true)
  assert.equal(res.estimatedMeshNodesAfter, 3)
  const after = parseGlbSummary(res.glb)
  assert.equal(after.parts.length, 3)
  const names = new Set(after.parts.map((p) => p.name))
  assert.ok(names.has('arm_joint'), 'jointed mesh must stay untouched')
  assert.ok(names.has('hero_prop'), 'reel-targeted mesh must stay untouched')
  // World bbox must remain identical after baking transforms into merged mesh!
  assert.deepEqual(after.totalBboxMm, before.totalBboxMm)
})

test('SprueService.compress (analyze/apply/mute/unmute) and saveSceneAs preserves reels/*.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sprue-comp-'))
  try {
    const svc = new SprueService({
      storeDir: dir,
      exportDir: join(dir, 'exports'),
      pythonBin: 'python3',
      sidecarTimeoutMs: 5000,
    })
    const glb = buildSyntheticMultiMeshGlb()
    const sceneDir = join(dir, 'current')
    await mkdir(join(sceneDir, 'build'), { recursive: true })
    await mkdir(join(sceneDir, 'reels'), { recursive: true })
    await writeFile(join(sceneDir, 'program.py'), 'import sand3d as s3d\ndef scene():\n    return s3d.box("a", 10, 10, 10)\n')
    await writeFile(
      join(sceneDir, 'meta.json'),
      JSON.stringify({ id: 'current', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), rev: 1, history: [] }),
    )
    await writeFile(join(sceneDir, 'build', 'asset.glb'), glb)
    await writeFile(
      join(sceneDir, 'reels', 'trailer.json'),
      JSON.stringify({ version: 1, name: 'trailer', durationS: 10, loop: false, cues: [{ id: 'c1', target: 'hero_prop', verb: 'spin' }], shots: [] }),
    )

    // 1. Analyze detects reel target `hero_prop` automatically
    const an = await svc.compress({ action: 'analyze' })
    assert.equal(an.ok, true)
    assert.equal(an.protectedMeshNodes, 2)
    assert.equal(an.estimatedMeshNodesAfter, 3)

    // 2. Mute / unmute persists on meta.json
    const mu = await svc.compress({ action: 'mute' })
    assert.equal(mu.ok, true)
    assert.equal(mu.compressMuted, true)
    const stMuted = await svc.state()
    assert.equal(stMuted.compressMuted, true)

    const unmu = await svc.compress({ action: 'unmute' })
    assert.equal(unmu.compressMuted, false)

    // 3. Apply reduces 5 -> 3 meshes while leaving program.py untouched
    const ap = await svc.compress({ action: 'apply' })
    assert.equal(ap.ok, true)
    assert.equal(ap.fromMeshes, 5)
    assert.equal(ap.toMeshes, 3)
    assert.equal(ap.programUntouched, true)

    // 4. save_as copies reels/*.json so snapshots never lose choreography!
    const saved = await svc.saveSceneAs('snap_with_reels', 'checkpoint')
    assert.equal(saved.ok, true)
    assert.equal(saved.reelsCopied, 1)
    const copiedReel = JSON.parse(await readFile(join(dir, 'snap_with_reels', 'reels', 'trailer.json'), 'utf8'))
    assert.equal(copiedReel.name, 'trailer')
    assert.equal(copiedReel.cues.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * Build a hierarchical GLB matching the wunderkammer bug report:
 * - `ga_set_street_0` has 4 static street meshes + 1 articulated `alley_hatch_hinge` joint child
 * - `ga_prop_police_car_6` has 3 static car body meshes + 1 cued `lightbar_red` mesh child + 1 punctual light
 */
function buildHierarchicalStreetGlb() {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const norm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
  const idx = new Uint16Array([0, 1, 2, 0])
  const bin = new Uint8Array(36 + 36 + 8)
  bin.set(new Uint8Array(pos.buffer), 0)
  bin.set(new Uint8Array(norm.buffer), 36)
  bin.set(new Uint8Array(idx.buffer), 72)

  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    materials: [
      { name: 'asphalt', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.2, 0.2, 1] } },
      { name: 'car_paint', pbrMetallicRoughness: { baseColorFactor: [0.1, 0.1, 0.4, 1] } },
      { name: 'red_beacon', pbrMetallicRoughness: { baseColorFactor: [1.0, 0.1, 0.1, 1] } },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 72, byteLength: 6, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    meshes: [
      { name: 'asphalt_mesh', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] },
      { name: 'car_mesh', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 1 }] },
      { name: 'beacon_mesh', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 2 }] },
    ],
    nodes: [
      { name: 'scene', children: [1, 7] }, // 0: generic root
      { name: 'ga_set_street_0', children: [2, 3, 4, 5, 6] }, // 1: static set with 1 joint
      { name: 'curb_0', mesh: 0, translation: [0, 0, 0] },
      { name: 'curb_1', mesh: 0, translation: [2, 0, 0] },
      { name: 'curb_2', mesh: 0, translation: [4, 0, 0] },
      { name: 'curb_3', mesh: 0, translation: [6, 0, 0] },
      { name: 'alley_hatch_hinge', mesh: 0, translation: [8, 0, 0], extras: { s3d_joint: { name: 'alley_hatch_hinge', axis: '+X', range: [0, 90] } } },
      { name: 'ga_prop_police_car_6', children: [8, 9, 10, 11, 12] }, // 7: parked car with cued lightbar
      { name: 'car_door_l', mesh: 1, translation: [0, 3, 0] },
      { name: 'car_door_r', mesh: 1, translation: [1, 3, 0] },
      { name: 'car_hood', mesh: 1, translation: [2, 3, 0] },
      { name: 'lightbar_red', mesh: 2, translation: [1, 3, 1.5] },
      { name: 'siren_point_light', extensions: { KHR_lights_punctual: { light: 0 } }, translation: [1, 3, 1.8] },
    ],
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4
  const jLen = jsonBytes.byteLength + pad
  const total = 12 + 8 + jLen + 8 + bin.byteLength
  const glb = new Uint8Array(total)
  const dv = new DataView(glb.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jLen, true)
  dv.setUint32(16, 0x4e4f534a, true)
  glb.set(jsonBytes, 20)
  for (let i = 0; i < pad; i++) glb[20 + jsonBytes.byteLength + i] = 0x20
  const binOff = 20 + jLen
  dv.setUint32(binOff, bin.byteLength, true)
  dv.setUint32(binOff + 4, 0x004e4942, true)
  glb.set(bin, binOff + 8)
  return glb
}

test('compressGlbStaticMeshes protects only joint/cued child paths, NOT whole parent static sets', async () => {
  const glb = buildHierarchicalStreetGlb()
  const before = parseGlbSummary(glb)
  assert.equal(before.parts.length, 9) // 4 curbs + 1 hatch + 3 car body + 1 lightbar

  // Path-qualified targets must NOT protect sibling static meshes under ga_set_street_0 or ga_prop_police_car_6
  const res = compressGlbStaticMeshes(glb, {
    protectedNames: ['ga_set_street_0/alley_hatch_hinge', 'ga_prop_police_car_6/lightbar_red'],
  })
  assert.equal(res.changed, true)
  assert.equal(res.protectedMeshNodes, 2) // ONLY alley_hatch_hinge + lightbar_red
  assert.equal(res.compressibleMeshNodes, 7) // 4 curbs + 3 car body meshes!
  assert.equal(res.mergedBuckets, 2) // 1 asphalt bucket + 1 car_paint bucket
  assert.equal(res.estimatedMeshNodesAfter, 4) // 2 merged + 2 protected

  const after = parseGlbSummary(res.glb)
  const names = new Set(after.parts.map((p) => p.name))
  assert.ok(names.has('alley_hatch_hinge'), 'joint child must stay intact')
  assert.ok(names.has('lightbar_red'), 'cued lightbar child must stay intact')
  assert.deepEqual(after.totalBboxMm, before.totalBboxMm)

  // Verify SprueService.collectReelProtectedNames handles pose(target+joint), light_cue, and glow(targets) without over-protecting parents
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sprue-hier-'))
  try {
    const svc = new SprueService({
      storeDir: dir,
      exportDir: join(dir, 'exports'),
      pythonBin: 'python3',
      sidecarTimeoutMs: 5000,
    })
    const sceneDir = join(dir, 'current')
    await mkdir(join(sceneDir, 'build'), { recursive: true })
    await mkdir(join(sceneDir, 'reels'), { recursive: true })
    await writeFile(join(sceneDir, 'program.py'), 'import sand3d as s3d\ndef scene():\n    return s3d.box("a", 10, 10, 10)\n')
    await writeFile(
      join(sceneDir, 'meta.json'),
      JSON.stringify({ id: 'current', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), rev: 1, history: [] }),
    )
    await writeFile(join(sceneDir, 'build', 'asset.glb'), glb)
    await writeFile(
      join(sceneDir, 'reels', 'ep011_b_street.json'),
      JSON.stringify({
        version: 1,
        name: 'ep011_b_street',
        durationS: 28.46,
        loop: false,
        cues: [
          { id: 'c1', verb: 'pose', target: 'ga_set_street_0', joint: 'alley_hatch_hinge', t: [0, 2], from: 0, to: 65 },
          { id: 'c2', verb: 'light_cue', target: 'ga_prop_police_car_6', t: [0, 10], intensity: [0.2, 4.0] },
          { id: 'c3', verb: 'glow', targets: ['ga_prop_police_car_6/lightbar_red'], t: [0, 10], color: '#ff2222' },
        ],
        shots: [],
      }),
    )

    const ap = await svc.compress({ action: 'apply' })
    assert.equal(ap.ok, true)
    assert.equal(ap.fromMeshes, 9)
    assert.equal(ap.toMeshes, 4)
    assert.equal(ap.protectedMeshNodes, 2)
    assert.equal(ap.mergedBuckets, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
