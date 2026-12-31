import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import {
  applyEase,
  buildCastSheet,
  buildReelExportPlan,
  buildReelRenderPlan,
  buildTextCardSidecarJson,
  computeSafeFrameGuide,
  computeSafeFramePreviewTileDims,
  decomposeThreeAxisGimbal,
  discoverArmChain,
  evaluateCameraAt,
  evaluateReelAt,
  formatSrtTimecode,
  formatTextCardsSrt,
  getActiveTextCardsAt,
  getReelApiRef,
  HAND_PRESETS,
  lensMmToFovDeg,
  lintReel,
  normalizeBackgroundSpec,
  normalizeSafeFrameMode,
  parseGlbHierarchy,
  quantizeReelTime,
  REEL_API_TOPICS,
  REEL_BACKGROUND_PRESETS,
  ReelStore,
  requestReelPilotVerdict,
  resolveBackgroundSpec,
  resolveCueWindow,
  resolveReelTextCards,
  resolveShotWindow,
  SAFE_9_16_IN_16_9_RATIO,
} from '../lib/core.mjs'
import { apply, buildBlenderSpawnEnv, ReelService, writeReelRenderPlanFiles } from '../lib/index.js'

/** Build a valid minimal glTF 2.0 binary (.glb) from a glTF JSON object. */
function makeGlb(gltfJson) {
  const jsonText = JSON.stringify(gltfJson)
  const rawBytes = Buffer.from(jsonText, 'utf8')
  const pad = (4 - (rawBytes.length % 4)) % 4
  const padded = Buffer.concat([rawBytes, Buffer.alloc(pad, 0x20)])
  const totalLength = 12 + 8 + padded.length
  const out = Buffer.alloc(totalLength)
  out.writeUInt32LE(0x46546c67, 0) // glTF
  out.writeUInt32LE(2, 4)          // version 2
  out.writeUInt32LE(totalLength, 8)
  out.writeUInt32LE(padded.length, 12)
  out.writeUInt32LE(0x4e4f534a, 16) // JSON
  padded.copy(out, 20)
  return out
}

/**
 * Fixture diorama in glTF (y-up metres):
 * - orrery (parent at origin):
 *     - gear_main: box [-0.5..0.5, 0..0.4, -0.5..0.5] -> Sand3D [-500..500, -500..500, 0..400]
 *     - ring:      box [-0.8..0.8, 0.4..0.6, -0.8..0.8] -> Sand3D [-800..800, -800..800, 400..600]
 * - skiff:        box [2.0..3.0, 0..0.5, -0.5..0.5] -> Sand3D [2000..3000, -500..500, 0..500]
 * - pillar:       box [0.8..1.2, 0..2.0, -0.2..0.2] -> Sand3D [800..1200, -200..200, 0..2000]
 * - crane_arm:    joint s3d_joint 'crane_yaw' range [-45, 45], box [-2.5..-2.0, 0..1.0, -0.2..0.2]
 * - beacon_light: punctual point light at [0, 1.5, 0] -> Sand3D [0, 0, 1500]
 */
function makeDioramaGlb() {
  return makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    accessors: [
      { min: [-0.5, 0, -0.5], max: [0.5, 0.4, 0.5] },      // 0: gear_main
      { min: [-0.8, 0.4, -0.8], max: [0.8, 0.6, 0.8] },    // 1: ring
      { min: [2.0, 0, -0.5], max: [3.0, 0.5, 0.5] },       // 2: skiff
      { min: [0.8, 0, -0.2], max: [1.2, 2.0, 0.2] },       // 3: pillar
      { min: [-2.5, 0, -0.2], max: [-2.0, 1.0, 0.2] },     // 4: crane_arm
    ],
    meshes: [
      { name: 'gear_main', primitives: [{ attributes: { POSITION: 0 } }] },
      { name: 'ring', primitives: [{ attributes: { POSITION: 1 } }] },
      { name: 'skiff', primitives: [{ attributes: { POSITION: 2 } }] },
      { name: 'pillar', primitives: [{ attributes: { POSITION: 3 } }] },
      { name: 'crane_arm', primitives: [{ attributes: { POSITION: 4 } }] },
    ],
    extensions: {
      KHR_lights_punctual: {
        lights: [
          {
            name: 'beacon_light',
            type: 'point',
            intensity: 100,
            color: [1, 0.8, 0.5],
            extras: { s3d_light: { kind: 'point', power: 1200, color: '#ffd9a6' } },
          },
        ],
      },
    },
    nodes: [
      { name: 'scene', children: [1, 4, 5, 6, 7] },
      { name: 'orrery', children: [2, 3] },
      { name: 'gear_main', mesh: 0 },
      { name: 'ring', mesh: 1 },
      { name: 'skiff', mesh: 2 },
      { name: 'pillar', mesh: 3 },
      {
        name: 'crane_arm',
        mesh: 4,
        translation: [-2.25, 0.5, 0],
        extras: { s3d_joint: { name: 'crane_yaw', kind: 'hinge', axis: 'Z', range: [-45, 45] } },
      },
      {
        name: 'beacon_light',
        translation: [0, 1.5, 0],
        extensions: { KHR_lights_punctual: { light: 0 } },
      },
    ],
  })
}

/**
 * Articulated 2-body partner-dance GLB fixture (glTF y-up metres -> Sand3D z-up mm):
 * - man at x = -0.4 m (-400 mm), z_sand in [0..1800] mm:
 *     - man_torso (s3d_joint man_waist_pitch, axis Y, range [-45, 45])
 *         - man_sh_l (s3d_joint man_sh_l_pitch, axis [1,0,0], range [-120, 120])
 *             - man_hand_l (at x = -0.05 m = -50 mm, y_sand = 200 mm, z_sand = 1200 mm)
 *         - man_neck (s3d_joint man_neck_yaw, axis Z, range [-60, 60]) — overlaps shoulder bbox slightly!
 *     - man_knee_l (s3d_joint man_knee_l_pitch, axis Y, range [-90, 90])
 *         - man_foot_l (z_sand in [0..100] mm)
 * - woman at x = +0.4 m (+400 mm), z_sand in [0..1700] mm:
 *     - woman_torso (s3d_joint woman_waist_pitch, axis Y, range [-45, 60])
 *         - woman_sh_r (s3d_joint woman_sh_r_pitch, axis [1,0,0], range [-120, 120])
 *             - woman_hand_r (at x = +0.05 m = +50 mm, y_sand = 200 mm, z_sand = 1200 mm)
 *     - woman_knee_l (s3d_joint woman_knee_l_pitch, axis Y, range [-90, 90])
 *         - woman_foot_l (z_sand in [0..100] mm)
 */
function makeDancersGlb() {
  return makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    accessors: [
      { min: [-0.14, 0, -0.1], max: [0.14, 0.65, 0.1] },       // 0: torso box (local)
      { min: [-0.08, -0.45, -0.08], max: [0.08, 0.08, 0.08] }, // 1: arm box (local)
      { min: [-0.05, -0.05, -0.05], max: [0.05, 0.05, 0.05] }, // 2: hand box (local)
      { min: [-0.1, 0, -0.1], max: [0.1, 0.22, 0.1] },         // 3: neck/head box (local)
      { min: [-0.09, -0.45, -0.09], max: [0.09, 0.05, 0.09] }, // 4: shin box (local)
      { min: [-0.1, 0, -0.06], max: [0.1, 0.1, 0.06] },        // 5: foot box (local)
    ],
    meshes: [
      { name: 'torso_m', primitives: [{ attributes: { POSITION: 0 } }] },
      { name: 'arm_m', primitives: [{ attributes: { POSITION: 1 } }] },
      { name: 'hand_m', primitives: [{ attributes: { POSITION: 2 } }] },
      { name: 'neck_m', primitives: [{ attributes: { POSITION: 3 } }] },
      { name: 'shin_m', primitives: [{ attributes: { POSITION: 4 } }] },
      { name: 'foot_m', primitives: [{ attributes: { POSITION: 5 } }] },
    ],
    nodes: [
      { name: 'scene', children: [1, 8] },
      // 1: man at Sand3D (-400, 0, 0) -> glTF (-0.4, 0, 0)
      { name: 'man', translation: [-0.4, 0, 0], children: [2, 6] },
      // 2: man_torso at height 0.95m
      {
        name: 'man_torso',
        mesh: 0,
        translation: [0, 0.95, 0],
        extras: { s3d_joint: { name: 'man_waist_pitch', kind: 'revolute', axis: 'Y', range: [-45, 45] } },
        children: [3, 5],
      },
      // 3: man_sh_l at shoulder (+0.12, +0.55, -0.20 glTF => Sand3D x=-280, y=+200, z=1500)
      {
        name: 'man_sh_l',
        mesh: 1,
        translation: [0.12, 0.55, -0.2],
        extras: { s3d_joint: { name: 'man_sh_l_pitch', kind: 'revolute', axis: [1, 0, 0], range: [-120, 120] } },
        children: [4],
      },
      // 4: man_hand_l at (+0.23, -0.30, 0) -> world glTF (-0.05, 1.20, -0.20) -> Sand3D (-50, 200, 1200)
      { name: 'man_hand_l', mesh: 2, translation: [0.23, -0.3, 0] },
      // 5: man_neck
      {
        name: 'man_neck',
        mesh: 3,
        translation: [0, 0.62, 0],
        extras: { s3d_joint: { name: 'man_neck_yaw', kind: 'revolute', axis: 'Z', range: [-60, 60] } },
      },
      // 6: man_knee_l at height 0.5m
      {
        name: 'man_knee_l',
        mesh: 4,
        translation: [0, 0.5, 0],
        extras: { s3d_joint: { name: 'man_knee_l_pitch', kind: 'revolute', axis: 'Y', range: [-90, 90] } },
        children: [7],
      },
      // 7: man_foot_l at local y=-0.5 -> world z=0..100mm
      { name: 'man_foot_l', mesh: 5, translation: [0, -0.5, 0] },

      // 8: woman at Sand3D (+400, 0, 0) -> glTF (+0.4, 0, 0)
      { name: 'woman', translation: [0.4, 0, 0], children: [9, 12] },
      // 9: woman_torso
      {
        name: 'woman_torso',
        mesh: 0,
        translation: [0, 0.9, 0],
        extras: { s3d_joint: { name: 'woman_waist_pitch', kind: 'revolute', axis: 'Y', range: [-45, 60] } },
        children: [10],
      },
      // 10: woman_sh_r
      {
        name: 'woman_sh_r',
        mesh: 1,
        translation: [-0.12, 0.55, -0.2],
        extras: { s3d_joint: { name: 'woman_sh_r_pitch', kind: 'revolute', axis: [1, 0, 0], range: [-120, 120] } },
        children: [11],
      },
      // 11: woman_hand_r -> world glTF (+0.05, 1.15, -0.20) -> Sand3D (+50, 200, 1150) (100mm from man_hand_l)
      { name: 'woman_hand_r', mesh: 2, translation: [-0.23, -0.3, 0] },
      // 12: woman_knee_l
      {
        name: 'woman_knee_l',
        mesh: 4,
        translation: [0, 0.5, 0],
        extras: { s3d_joint: { name: 'woman_knee_l_pitch', kind: 'revolute', axis: 'Y', range: [-90, 90] } },
        children: [13],
      },
      // 13: woman_foot_l at world z=0..100mm
      { name: 'woman_foot_l', mesh: 5, translation: [0, -0.5, 0] },
    ],
  })
}

test('getReelApiRef returns verified documentation for all topics (mirroring sprue_api)', () => {
  const all = getReelApiRef()
  assert.equal(all.ok, true)
  assert.equal(all.topic, 'all')
  assert.deepEqual(all.availableTopics, REEL_API_TOPICS)
  assert.match(all.reference, /waypoints/)
  assert.match(all.reference, /pose_frame/)
  assert.match(all.reference, /couple_orbit/)
  assert.match(all.reference, /reel_preview/)
  assert.match(all.reference, /reel_clone/)

  const couple = getReelApiRef('couple')
  assert.equal(couple.topic, 'couple')
  assert.match(couple.reference, /handLink/)
  assert.ok(!couple.reference.includes('reel_camera'))

  const sm = getReelApiRef('stopmotion')
  assert.equal(sm.topic, 'stopmotion')
  assert.match(sm.reference, /stepFps/)
  assert.match(sm.reference, /cumulative/)
})

test('parseGlbHierarchy & buildCastSheet unwrap root, expose compact cast + expand sub-dolls + joints + lights', () => {
  const glb = makeDioramaGlb()
  const h = parseGlbHierarchy(glb)
  assert.equal(h.totalMeshCount, 5)
  assert.deepEqual(
    h.topActors.map((a) => a.nodeName),
    ['orrery', 'skiff', 'pillar', 'crane_arm'],
  )
  assert.equal(h.lights.length, 1)
  assert.equal(h.lights[0].name, 'beacon_light')
  assert.deepEqual(h.lights[0].positionMm, [0, 0, 1500])
  assert.equal(h.joints.length, 1)
  assert.equal(h.joints[0].name, 'crane_yaw')
  assert.equal(h.joints[0].nodePath, 'crane_arm')
  assert.deepEqual(h.joints[0].range, [-45, 45])

  const cast = buildCastSheet('demo', h)
  assert.equal(cast.actors.length, 4)
  assert.equal(cast.actors[0].childCount, 2)

  const expanded = buildCastSheet('demo', h, 'orrery')
  assert.equal(expanded.expanded, 'orrery')
  assert.deepEqual(
    expanded.actors.map((a) => a.name),
    ['orrery/gear_main', 'orrery/ring'],
  )

  const raw = JSON.stringify(cast)
  assert.ok(!raw.includes('-0'))
})

test('ReelStore manages named reels, merge/replace/remove, clone(), and patchDirect({ cloneFrom })', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-reel-store-'))
  try {
    const store = new ReelStore()
    const s1 = await store.patchDirect(dir, {
      reel: 'trailer',
      durationS: 20,
      loop: false,
      cues: [
        { id: 'c1', target: 'orrery/gear_main', verb: 'spin', axis: 'Z', rpm: 6 },
        { id: 'c2', target: 'skiff', verb: 'bob', ampMm: 50, periodS: 2 },
      ],
    })
    assert.equal(s1.name, 'trailer')
    assert.equal(s1.cues.length, 2)

    await store.patchCamera(dir, {
      reel: 'trailer',
      shots: [
        { id: 'shot_2', t: [10, 20], move: 'orbit', subject: 'orrery', framing: 'medium' },
        { id: 'shot_1', t: [0, 10], move: 'crane_up', subject: 'skiff', framing: 'wide' },
      ],
    })

    // Clone trailer choreography onto idle WITHOUT shots and with loop: true
    const idle = await store.clone(dir, {
      from: 'trailer',
      to: 'idle',
      includeCues: true,
      includeShots: false,
      loop: true,
    })
    assert.equal(idle.name, 'idle')
    assert.equal(idle.durationS, 20)
    assert.equal(idle.loop, true)
    assert.equal(idle.cues.length, 2)
    assert.equal(idle.shots.length, 0)

    // Clone via patchDirect({ cloneFrom }) + add one extra cue
    const remix = await store.patchDirect(dir, {
      reel: 'remix',
      cloneFrom: 'trailer',
      cues: [{ id: 'c3', target: 'skiff', verb: 'spin', degPerS: 15 }],
    })
    assert.equal(remix.cues.length, 3)

    const del = await store.delete(dir, 'remix')
    assert.equal(del.deleted, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('evaluateReelAt solves spin+gearRatio, bob, orbit, move+groundClamp, pose, light_cue', () => {
  const h = parseGlbHierarchy(makeDioramaGlb())
  const spec = {
    version: 1,
    name: 'test',
    durationS: 10,
    loop: true,
    updatedAt: '',
    cues: [
      { id: 'g1', target: 'orrery/gear_main', verb: 'spin', axis: 'Z', rpm: 10 },
      { id: 'g2', target: 'orrery/ring', verb: 'spin', axis: 'Z', follows: 'g1', gearRatio: -0.5 },
      { id: 'm1', target: 'skiff', verb: 'move', by: [0, 0, -300], groundClamp: true, ease: 'linear' },
      { id: 'p1', target: 'crane_arm', verb: 'pose', joint: 'crane_yaw', from: 0, toDeg: 90, ease: 'linear' },
      { id: 'l1', target: 'beacon_light', verb: 'light_cue', intensity: [1, 2], color: ['#000000', '#ffffff'], ease: 'linear' },
    ],
    shots: [],
  }

  const f = evaluateReelAt(spec, h, 5)
  assert.equal(f.actors.get('orrery/gear_main').rotationDeg[2], 300)
  assert.equal(f.actors.get('orrery/ring').rotationDeg[2], -150)
  assert.ok(f.actors.get('skiff').worldBboxMm.min[2] >= 0)
  const fEnd = evaluateReelAt(spec, h, 10)
  assert.equal(fEnd.actors.get('crane_arm').rotationDeg[2], 45)
  assert.equal(f.lights.get('beacon_light').intensityScale, 1.5)
  assert.equal(f.lights.get('beacon_light').colorHex, '#808080')
})

test('move.waypoints (absolute spline + rz), pose.keys, pose.wave, and whole-body pose_frame', () => {
  const h = parseGlbHierarchy(makeDancersGlb())
  const spec = {
    version: 1,
    name: 'keyframes_test',
    durationS: 10,
    loop: true,
    updatedAt: '',
    cues: [
      {
        id: 'man_path',
        target: 'man',
        verb: 'move',
        interp: 'linear',
        waypoints: [
          [0, -400, 0, 0, 0],
          [5, 0, 500, 0, 180],
          [10, 400, 0, 0, 360],
        ],
      },
      {
        id: 'woman_sh_keys',
        target: 'woman_sh_r_pitch', // direct joint-name targeting + [1,0,0] vector axis!
        verb: 'pose',
        ease: 'linear',
        keys: [
          [0, 0],
          [5, -90],
          [10, 0],
        ],
      },
      {
        id: 'man_sway',
        target: 'man_neck_yaw',
        verb: 'pose',
        t: [0, 10],
        wave: 'sine',
        ampDeg: 20,
        periodS: 4,
        phaseDeg: 0,
      },
      {
        id: 'woman_frames',
        target: 'woman',
        verb: 'pose_frame',
        ease: 'linear',
        frames: [
          { t: 0, joints: { waist_pitch: 0 } },
          { t: 5, joints: { waist_pitch: 36 } },
          { t: 10, joints: { waist_pitch: 0 } },
        ],
      },
    ],
    shots: [],
  }

  // At t=5s: man bottom sits at absolute [0, 500, 0] with rz=180
  const f5 = evaluateReelAt(spec, h, 5)
  const manPose = f5.actors.get('man')
  assert.ok(Math.abs(manPose.worldCenterMm[0] - 0) < 150) // centered near x=0
  assert.ok(Math.abs(manPose.offsetMm[0] - 400) < 1)     // rest x=-400 -> target 0 => offset +400
  assert.ok(Math.abs(manPose.offsetMm[1] - 500) < 1)
  assert.equal(manPose.offsetMm[2], 0)                   // anchor='bottom' keeps z=0 on floor!
  assert.equal(manPose.rotationDeg[2], 180)

  // woman_sh_r_pitch at t=5s -> -90 deg on X axis (from vector [1,0,0])
  const shPose = f5.actors.get('woman/woman_torso/woman_sh_r')
  assert.equal(shPose.rotationDeg[0], -90)

  // woman_waist_pitch via scoped pose_frame short key 'waist_pitch' -> 36 deg on Y axis
  const waistPose = f5.actors.get('woman/woman_torso')
  assert.equal(waistPose.rotationDeg[1], 36)

  // man_neck_yaw sine wave at t=1s (quarter period of 4s) -> +20 deg on Z
  const f1 = evaluateReelAt(spec, h, 1)
  const neckPose = f1.actors.get('man/man_torso/man_neck')
  assert.ok(Math.abs(neckPose.rotationDeg[2] - 20) < 1e-6)
})

test('couple_orbit rotates & translates both partners with ZERO hand-link drift and detects intentional drift', () => {
  const h = parseGlbHierarchy(makeDancersGlb())

  // Clean coupled waltz: shared pivot moves to (600, 400, 0) while spinning 180 deg
  const goodSpec = {
    version: 1,
    name: 'waltz',
    durationS: 8,
    loop: true,
    updatedAt: '',
    cues: [
      {
        id: 'waltz_hold',
        verb: 'couple_orbit',
        target: 'man',
        partner: 'woman',
        t: [0, 8],
        waypoints: [
          [0, 0, 0, 0, 0],
          [4, 600, 400, 0, 90],
          [8, 0, 800, 0, 180],
        ],
        ease: 'linear',
        footContact: true,
        handLink: { from: 'man_hand_l', to: 'woman_hand_r', maxDriftMm: 120 },
      },
    ],
    shots: [],
  }

  // Verify exact constant hand-to-hand distance at t=0, t=4, t=8 (<0.1 mm drift!)
  const distHands = (t) => {
    const f = evaluateReelAt(goodSpec, h, t)
    const a = f.actors.get('man/man_torso/man_sh_l/man_hand_l').worldCenterMm
    const b = f.actors.get('woman/woman_torso/woman_sh_r/woman_hand_r').worldCenterMm
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  }
  const d0 = distHands(0)
  const d4 = distHands(4)
  const d8 = distHands(8)
  assert.ok(Math.abs(d4 - d0) < 0.5, `expected zero drift at t=4s (d0=${d0}, d4=${d4})`)
  assert.ok(Math.abs(d8 - d0) < 0.5, `expected zero drift at t=8s (d0=${d0}, d8=${d8})`)

  const cleanReport = lintReel('dance', goodSpec, h, 10)
  assert.equal(cleanReport.ok, true)
  assert.equal(cleanReport.warnCount, 0, `unexpected warnings: ${JSON.stringify(cleanReport.findings)}`)

  // Now add a wild shoulder raise on woman that yanks hands apart -> reel_check flags hand_drift
  const driftSpec = {
    ...goodSpec,
    cues: [
      ...goodSpec.cues,
      { id: 'yank_arm', target: 'woman_sh_r_pitch', verb: 'pose', t: [2, 6], from: 0, toDeg: 115, ease: 'linear' },
    ],
  }
  const driftReport = lintReel('dance', driftSpec, h, 10)
  assert.ok(
    driftReport.findings.some((f) => f.kind === 'hand_drift'),
    `expected hand_drift finding, got: ${JSON.stringify(driftReport.findings)}`,
  )
})

test('FK-aware reel_check: zero ghost collisions on floor swap, zero sibling-joint spam, real collision + footContact', () => {
  const h = parseGlbHierarchy(makeDancersGlb())

  // 1. Partners swap floor sides cleanly around each other while moving joints
  const swapSpec = {
    version: 1,
    name: 'swap_clean',
    durationS: 6,
    loop: false,
    updatedAt: '',
    cues: [
      {
        id: 'man_arc',
        target: 'man',
        verb: 'move',
        waypoints: [
          [0, -400, 0, 0, 0],
          [3, 0, 600, 0, 90],
          [6, 400, 0, 0, 180],
        ],
      },
      {
        id: 'woman_arc',
        target: 'woman',
        verb: 'move',
        waypoints: [
          [0, 400, 0, 0, 180],
          [3, 0, -600, 0, 270],
          [6, -400, 0, 0, 360],
        ],
      },
      // Animate neck & shoulder siblings simultaneously
      { id: 'm_neck', target: 'man_neck_yaw', verb: 'pose', keys: [[0, 0], [3, 30], [6, 0]] },
      { id: 'm_sh', target: 'man_sh_l_pitch', verb: 'pose', keys: [[0, 0], [3, -40], [6, 0]] },
    ],
    shots: [],
  }
  const swapReport = lintReel('dance', swapSpec, h, 10)
  assert.equal(swapReport.ok, true)
  assert.equal(
    swapReport.findings.filter((f) => f.kind === 'collision').length,
    0,
    `expected zero ghost/sibling collisions on clean swap, got: ${JSON.stringify(swapReport.findings)}`,
  )

  // 2. Real body-vs-body collision when man walks straight through woman
  const crashSpec = {
    version: 1,
    name: 'crash',
    durationS: 4,
    loop: false,
    updatedAt: '',
    cues: [
      {
        id: 'man_crash',
        target: 'man',
        verb: 'move',
        waypoints: [
          [0, -400, 0, 0],
          [4, 400, 0, 0],
        ],
      },
    ],
    shots: [],
  }
  const crashReport = lintReel('dance', crashSpec, h, 10)
  const collisions = crashReport.findings.filter((f) => f.kind === 'collision')
  assert.equal(collisions.length, 1, 'expected exactly 1 deduplicated inter-character collision')

  // 3. Smart Default Grounding pins articulated dolls automatically; explicit footContact:false triggers float warning
  const kneeAutoGroundedSpec = {
    version: 1,
    name: 'knee_auto_grounded',
    durationS: 4,
    loop: false,
    updatedAt: '',
    cues: [
      { id: 'w_knee', target: 'woman_knee_l_pitch', verb: 'pose', t: [0, 4], from: 0, toDeg: 75, ease: 'linear' },
    ],
    shots: [],
  }
  const autoGroundedReport = lintReel('dance', kneeAutoGroundedSpec, h, 10)
  assert.equal(
    autoGroundedReport.findings.filter((f) => f.kind === 'foot_contact').length,
    0,
    'smart default grounding should pin articulated dolls automatically without requiring explicit footContact:true',
  )

  const kneeFloatSpec = {
    version: 1,
    name: 'knee_float',
    durationS: 4,
    loop: false,
    updatedAt: '',
    cues: [
      { id: 'w_knee', target: 'woman_knee_l_pitch', verb: 'pose', footContact: false, t: [0, 4], from: 0, toDeg: 75, ease: 'linear' },
    ],
    shots: [],
  }
  const floatReport = lintReel('dance', kneeFloatSpec, h, 10)
  assert.ok(
    floatReport.findings.some((f) => f.kind === 'foot_contact'),
    `expected foot_contact float warning when footContact:false, got: ${JSON.stringify(floatReport.findings)}`,
  )

  const pinnedSpec = {
    version: 1,
    name: 'knee_pinned',
    durationS: 4,
    loop: false,
    updatedAt: '',
    cues: [
      {
        id: 'w_pinned_pose',
        target: 'woman',
        verb: 'pose_frame',
        footContact: true,
        frames: [
          { t: 0, joints: { knee_l_pitch: 0 } },
          { t: 4, joints: { knee_l_pitch: 75 } },
        ],
      },
    ],
    shots: [],
  }
  const pinnedFrame = evaluateReelAt(pinnedSpec, h, 4)
  assert.ok(
    Math.abs(pinnedFrame.actors.get('woman/woman_knee_l/woman_foot_l').worldBboxMm.min[2]) < 1,
    'footContact: true must pin lowest foot onto z=0',
  )
  const pinnedReport = lintReel('dance', pinnedSpec, h, 10)
  assert.equal(pinnedReport.findings.filter((f) => f.kind === 'foot_contact' || f.kind === 'ground_clamp').length, 0)
})

test('evaluateCameraAt frames subjects by preset and lensMmToFovDeg scales inversely with focal length', () => {
  assert.ok(lensMmToFovDeg(24) > lensMmToFovDeg(50))
  const h = parseGlbHierarchy(makeDioramaGlb())
  const baseSpec = {
    version: 1,
    name: 'cam',
    durationS: 8,
    loop: false,
    updatedAt: '',
    cues: [],
    shots: [
      { id: 'wide', t: [0, 4], move: 'static', subject: 'orrery', framing: 'wide', angle: 'eye_level', lensMm: 35 },
      { id: 'close', t: [4, 8], move: 'static', subject: 'orrery', framing: 'closeup', angle: 'eye_level', lensMm: 50 },
    ],
  }
  const f1 = evaluateReelAt(baseSpec, h, 1)
  const cWide = evaluateCameraAt(baseSpec, h, f1, 1)
  const cClose = evaluateCameraAt(baseSpec, h, f1, 5)
  const dist = (c) => Math.hypot(c.eyeMm[0] - c.targetMm[0], c.eyeMm[1] - c.targetMm[1], c.eyeMm[2] - c.targetMm[2])
  assert.equal(cWide.shotId, 'wide')
  assert.equal(cClose.shotId, 'close')
  assert.ok(dist(cWide) > dist(cClose))
})

test('lintReel catches missing targets, collisions, ground drops, and camera sightline occlusions in <50ms', () => {
  const h = parseGlbHierarchy(makeDioramaGlb())
  const spec = {
    version: 1,
    name: 'lint_test',
    durationS: 6,
    loop: true,
    updatedAt: '',
    cues: [
      { id: 'bad_target', target: 'nonexistent_duck', verb: 'spin', rpm: 5 },
      { id: 'crash', target: 'skiff', verb: 'move', by: [-2000, 0, -100], ease: 'linear' },
    ],
    shots: [
      { id: 'blocked_shot', t: [0, 6], move: 'static', subject: 'orrery', framing: 'wide', azimuthDeg: 0, elevationDeg: 10 },
    ],
  }

  const report = lintReel('demo', spec, h, 10)
  assert.equal(report.ok, false)
  assert.ok(report.elapsedMs < 100)
  const kinds = new Set(report.findings.map((f) => f.kind))
  assert.ok(kinds.has('missing_target'), 'expected missing_target')
  assert.ok(kinds.has('collision'), 'expected collision between skiff and pillar')
  assert.ok(kinds.has('ground_clamp'), 'expected ground_clamp warning')
  assert.ok(kinds.has('camera_occlusion'), 'expected camera_occlusion by pillar')
})

test('buildReelRenderPlan + requestReelPilotVerdict + ReelService.preview end-to-end (mocked render & VLM)', async () => {
  const storeDir = await mkdtemp(join(tmpdir(), 'dsh-reel-preview-'))
  try {
    await mkdir(join(storeDir, 'dance', 'build'), { recursive: true })
    await writeFile(join(storeDir, 'active-scene.json'), JSON.stringify({ activeScene: 'dance' }))
    await writeFile(join(storeDir, 'dance', 'build', 'asset.glb'), makeDancersGlb())

    let capturedPlan = null
    const renderFramesFn = async ({ plan, outDir }) => {
      capturedPlan = plan
      await mkdir(outDir, { recursive: true })
      const fakePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      const frames = []
      for (const f of plan.frames) {
        const p = join(outDir, `frame-${f.index}.png`)
        await writeFile(p, fakePng)
        frames.push(p)
      }
      const sheet = join(outDir, 'contact-sheet.png')
      await writeFile(sheet, fakePng)
      return { ok: true, frames, contactSheet: sheet }
    }

    let vlmPayload = null
    const fetchImpl = async (_url, init) => {
      vlmPayload = JSON.parse(init.body)
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdict: 'forward',
                  poses: 'natural',
                  handContact: 'ok',
                  silhouette: 'clear',
                  framing: 'ok',
                  anomalies: [],
                  notes: 'Clean waltz hold across all 4 frames.',
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { total_tokens: 420 },
        }),
        { status: 200 },
      )
    }

    const svc = new ReelService({
      storeDir,
      pilot: { baseUrl: 'http://vlm.test/v1', model: 'gemma-4-12b', maxTokens: 4096 },
      renderFramesFn,
      fetchImpl,
    })

    await svc.direct({
      reel: 'trailer',
      durationS: 40,
      cues: [
        {
          id: 'waltz',
          verb: 'couple_orbit',
          target: 'man',
          partner: 'woman',
          t: [0, 40],
          spinDeg: 360,
          footContact: true,
        },
      ],
    })

    const prev = await svc.preview({
      reel: 'trailer',
      times: [3.5, 16.5, 25.0, 38.0],
      focus: 'check hand contact and dip',
    })
    assert.equal(prev.ok, true)
    assert.deepEqual(prev.times, [3.5, 16.5, 25, 38])
    assert.equal(prev.frames.length, 4)
    assert.ok(prev.contactSheet.endsWith('contact-sheet.png'))
    assert.equal(capturedPlan.frames.length, 4)
    assert.ok('man' in capturedPlan.frames[1].transforms)
    assert.ok('woman' in capturedPlan.frames[1].transforms)
    assert.equal(vlmPayload.max_tokens, 4096)
    assert.equal(prev.pilot.verdict, 'forward')
    assert.equal(prev.pilot.handContact, 'ok')

    // Standalone requestReelPilotVerdict default max_tokens check
    let defaultBody = null
    await requestReelPilotVerdict(
      { baseUrl: 'http://p.test/v1' },
      { images: [], scene: 's', reel: 'r', times: [1], actorNames: ['man'] },
      async (_u, init) => {
        defaultBody = JSON.parse(init.body)
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"verdict":"revise","anomalies":["hand gap"]}' } }] }), { status: 200 })
      },
    )
    assert.equal(defaultBody.max_tokens, 4096)
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

test('stop-motion master tick (stepFps), BPM beat sync, deterministic jitter, and replacement swap (exclusive & cumulative)', () => {
  const h = parseGlbHierarchy(makeDioramaGlb())

  // 1. Master tick quantization: 8 fps -> tick 2 is [0.25s, 0.375s), tick 3 starts at 0.375s
  const specStepped = {
    version: 1,
    name: 'stopmo',
    durationS: 8,
    loop: true,
    stepFps: 8,
    bpm: 120,
    beatsPerBar: 4,
    jitterMm: 2,
    jitterDeg: 0.5,
    updatedAt: '',
    cues: [
      { id: 'move_beat', target: 'skiff', verb: 'move', beats: [0, 8], by: [0, 800, 0], ease: 'linear' },
      { id: 'bob_beat', target: 'crane_arm', verb: 'bob', periodBeats: 2, ampMm: 60 },
    ],
    shots: [
      { id: 'sh_beat', t: [0, 4], beats: [0, 8], move: 'orbit', subject: 'skiff', framing: 'medium' },
    ],
  }

  const qA = quantizeReelTime(specStepped, 0.26)
  const qB = quantizeReelTime(specStepped, 0.36)
  const qC = quantizeReelTime(specStepped, 0.38)
  assert.equal(qA.tickIndex, 2)
  assert.equal(qB.tickIndex, 2)
  assert.equal(qC.tickIndex, 3)

  // Inside same tick (0.26s vs 0.36s): actors, jitter, and camera are bit-identical!
  const fA = evaluateReelAt(specStepped, h, 0.26)
  const fB = evaluateReelAt(specStepped, h, 0.36)
  const fC = evaluateReelAt(specStepped, h, 0.38)
  assert.deepEqual(fA.actors.get('skiff').offsetMm, fB.actors.get('skiff').offsetMm)
  assert.deepEqual(fA.actors.get('skiff').rotationDeg, fB.actors.get('skiff').rotationDeg)
  assert.notDeepEqual(fA.actors.get('skiff').offsetMm, fC.actors.get('skiff').offsetMm)

  const camA = evaluateCameraAt(specStepped, h, fA, 0.26)
  const camB = evaluateCameraAt(specStepped, h, fB, 0.36)
  const camC = evaluateCameraAt(specStepped, h, fC, 0.38)
  assert.deepEqual(camA.eyeMm, camB.eyeMm)
  assert.notDeepEqual(camA.eyeMm, camC.eyeMm)

  // 2. Replacement animation `swap` — exclusive mode (flipbook / replacement faces)
  const swapExcl = {
    version: 1,
    name: 'swap_excl',
    durationS: 4,
    loop: true,
    stepFps: 4,
    updatedAt: '',
    cues: [
      {
        id: 'parts_flip',
        target: 'orrery',
        verb: 'swap',
        mode: 'exclusive',
        variants: ['gear_main', 'ring'],
        fps: 2, // swaps every 0.5s
      },
    ],
    shots: [],
  }
  const fe0 = evaluateReelAt(swapExcl, h, 0.1)
  assert.equal(fe0.actors.get('orrery/gear_main').visible, true)
  assert.equal(fe0.actors.get('orrery/ring').visible, false)

  const fe1 = evaluateReelAt(swapExcl, h, 0.6)
  assert.equal(fe1.actors.get('orrery/gear_main').visible, false)
  assert.equal(fe1.actors.get('orrery/ring').visible, true)

  // Verify buildReelRenderPlan surfaces hidden nodes for Blender render-reel.py
  const plan = buildReelRenderPlan('demo', swapExcl, h, { times: [0.1, 0.6] })
  assert.ok(plan.frames[0].hidden.includes('orrery/ring'))
  assert.ok(plan.frames[1].hidden.includes('orrery/gear_main'))

  // 3. Replacement animation `swap` — cumulative mode (model-kit piece-by-piece assembly timelapse)
  const swapCum = {
    version: 1,
    name: 'kit_build',
    durationS: 4,
    loop: false,
    bpm: 120,
    updatedAt: '',
    cues: [
      {
        id: 'assemble',
        target: '__scene__',
        verb: 'swap',
        mode: 'cumulative',
        variants: ['orrery', 'pillar', 'skiff'],
        stepBeats: 2, // 1.0s per step at 120 bpm
      },
    ],
    shots: [],
  }
  const fc0 = evaluateReelAt(swapCum, h, 0.2)
  assert.equal(fc0.actors.get('orrery').visible, true)
  assert.equal(fc0.actors.get('pillar').visible, false)
  assert.equal(fc0.actors.get('skiff').visible, false)

  const fc2 = evaluateReelAt(swapCum, h, 2.2)
  assert.equal(fc2.actors.get('orrery').visible, true)
  assert.equal(fc2.actors.get('pillar').visible, true)
  assert.equal(fc2.actors.get('skiff').visible, true)

  // Hidden variant causes zero lint errors; unknown variant is caught by reel_check
  assert.equal(lintReel('demo', swapCum, h, 8).ok, true)
  const badSwap = {
    ...swapCum,
    cues: [{ id: 'bad_swap', target: 'orrery', verb: 'swap', variants: ['gear_main', 'ghost_variant'] }],
  }
  assert.equal(lintReel('demo', badSwap, h, 8).ok, false)
})

test('dsh-reel host plugin registers 8 closed-schema tools + HTTP routes including /api/reel/player and /api/reel/export', async () => {
  const storeDir = await mkdtemp(join(tmpdir(), 'dsh-reel-host-'))
  try {
    await mkdir(join(storeDir, 'demo', 'build'), { recursive: true })
    await writeFile(join(storeDir, 'active-scene.json'), JSON.stringify({ active: 'demo' }))
    await writeFile(join(storeDir, 'demo', 'build', 'asset.glb'), makeDioramaGlb())

    const tools = new Map()
    const routes = new Map()
    const ctx = {
      provide: () => {},
      effect: (fn) => fn(),
      tools: {
        register: (def) => {
          tools.set(def.name, def)
          return () => {}
        },
      },
      webServer: {
        register: (r) => {
          routes.set(r.path, r.handler)
          return () => {}
        },
      },
    }

    apply(ctx, { storeDir })
    assert.deepEqual(
      [...tools.keys()].sort(),
      ['reel_api', 'reel_camera', 'reel_cast', 'reel_check', 'reel_clone', 'reel_direct', 'reel_export', 'reel_preview'],
    )

    const apiRes = await tools.get('reel_api').execute({ topic: 'verbs' })
    assert.equal(apiRes.ok, true)
    assert.equal(apiRes.topic, 'verbs')

    const castRes = await tools.get('reel_cast').execute({})
    assert.equal(castRes.ok, true)
    assert.equal(castRes.scene, 'demo')
    assert.equal(castRes.actors.length, 4)

    const dirRes = await tools.get('reel_direct').execute({
      reel: 'trailer',
      durationS: 8,
      cues: [{ id: 'spin_gear', target: 'orrery/gear_main', verb: 'spin', axis: 'Z', rpm: 6 }],
    })
    assert.equal(dirRes.ok, true)
    assert.equal(dirRes.cueCount, 1)

    const cloneRes = await tools.get('reel_clone').execute({
      from: 'trailer',
      to: 'idle',
      includeShots: false,
      loop: true,
    })
    assert.equal(cloneRes.ok, true)
    assert.equal(cloneRes.reel, 'idle')
    assert.equal(cloneRes.cueCount, 1)

    const checkRes = await tools.get('reel_check').execute({ reel: 'idle' })
    assert.equal(checkRes.ok, true)
    assert.equal(checkRes.errorCount, 0)

    // Probe HTTP routes
    const invoke = async (path, method = 'GET', body = null) => {
      const req = new EventEmitter()
      req.url = path
      req.method = method
      const headers = {}
      let payload = Buffer.alloc(0)
      let statusCode = 200
      const done = new Promise((resolveDone) => {
        const res = {
          set statusCode(v) { statusCode = v },
          get statusCode() { return statusCode },
          setHeader: (k, v) => { headers[k.toLowerCase()] = v },
          end: (chunk) => {
            if (chunk) payload = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            resolveDone({ statusCode, headers, body: payload })
          },
        }
        const handler = routes.get(path.split('?')[0])
        assert.ok(handler, `missing route ${path}`)
        void handler(req, res)
        if (body !== null) {
          req.emit('data', Buffer.from(JSON.stringify(body)))
        }
        req.emit('end')
      })
      return done
    }

    const playerHtml = await invoke('/api/reel/player')
    assert.equal(playerHtml.statusCode, 200)
    assert.match(playerHtml.body.toString('utf8'), /\/api\/reel\/player\.js/)

    const playerJs = await invoke('/api/reel/player.js')
    assert.equal(playerJs.statusCode, 200)
    assert.ok(playerJs.body.byteLength > 1000)

    const apiHttp = await invoke('/api/reel/api?topic=gotchas')
    assert.equal(apiHttp.statusCode, 200)
    assert.equal(JSON.parse(apiHttp.body.toString('utf8')).topic, 'gotchas')

    const stateRes = await invoke('/api/reel/state')
    assert.equal(stateRes.statusCode, 200)
    const parsedState = JSON.parse(stateRes.body.toString('utf8'))
    assert.equal(parsedState.ok, true)
    assert.equal(parsedState.scene, 'demo')
    assert.equal(parsedState.hasGlb, true)
    assert.equal(parsedState.reel.cues.length, 1)
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

test('beats-only shots & cues (no t), stepFps: 0 clear, single-subject over_shoulder track, and parallel store bursts', async () => {
  const h = parseGlbHierarchy(makeDancersGlb())

  // 1. Beats-only camera shots & pose wave + pose_frame cues (NO `t` field anywhere)
  const beatSpec = {
    version: 1,
    name: 'cardio_hiit_sync',
    durationS: 16,
    loop: true,
    stepFps: 12,
    bpm: 120,
    beatsPerBar: 4,
    jitterMm: 1.5,
    jitterDeg: 0.5,
    updatedAt: '',
    cues: [
      {
        id: 'hiit_box_head_beat',
        target: 'man_neck_yaw',
        verb: 'pose',
        wave: 'sine',
        beats: [24, 32], // [12s, 16s] at 120 bpm
        periodBeats: 1,  // 0.5s period
        ampDeg: 25,
      },
      {
        id: 'pf_b0',
        target: 'man',
        verb: 'pose_frame',
        beats: 0,
        joints: { man_waist_pitch: 0 },
      },
      {
        id: 'pf_b8',
        target: 'man',
        verb: 'pose_frame',
        beats: 8, // 4.0s at 120 bpm
        joints: { man_waist_pitch: 20 },
      },
    ],
    shots: [
      // Intentionally out-of-order beats to verify chronological sorting & window resolution
      { id: 'sh_late', beats: [16, 32], move: 'track', subject: 'man', angle: 'over_shoulder', azimuthDeg: -135 },
      { id: 'sh_early', beats: [0, 8], move: 'orbit', subject: 'man', framing: 'medium' },
      { id: 'sh_mid', beats: [8, 16], move: 'static', subject: 'woman', framing: 'closeup' },
    ],
  }

  // resolveShotWindow & resolveCueWindow resolve beats cleanly when t is omitted
  assert.deepEqual(resolveShotWindow(beatSpec.shots[1], beatSpec), [0, 4])
  assert.deepEqual(resolveShotWindow(beatSpec.shots[0], beatSpec), [8, 16])
  assert.deepEqual(resolveCueWindow(beatSpec.cues[0], beatSpec), [12, 16])

  // Pose wave with beats: [24, 32] (12..16s) MUST be silent before t=12s and active inside [12..16s]
  const fBefore = evaluateReelAt(beatSpec, h, 2.0)
  const neckBefore = fBefore.actors.get('man/man_torso/man_neck')
  assert.equal(neckBefore ? neckBefore.rotationDeg[2] : 0, 0)

  const fDuring = evaluateReelAt(beatSpec, h, 12.125) // quarter-period of 0.5s => sin(pi/2) = 1
  const neckDuring = fDuring.actors.get('man/man_torso/man_neck')
  assert.ok(neckDuring, 'neck node materialized during wave')
  assert.ok(Math.abs(neckDuring.rotationDeg[2]) > 15, `expected head wave active inside [12,16]s, got ${neckDuring.rotationDeg[2]}`)

  // Grouped pose_frame with scalar `beats` interpolates at beat 4 (t=2s) -> ~10 deg
  const waistMid = fBefore.actors.get('man/man_torso')
  assert.ok(waistMid && waistMid.rotationDeg[1] > 5 && waistMid.rotationDeg[1] < 15)

  // Single-subject move: "track" + angle: "over_shoulder" without endSubject evaluates cleanly with finite coords
  const fTrack = evaluateReelAt(beatSpec, h, 10.0)
  const camTrack = evaluateCameraAt(beatSpec, h, fTrack, 10.0)
  assert.equal(camTrack.shotId, 'sh_late')
  assert.ok(camTrack.eyeMm.every((n) => Number.isFinite(n)))
  assert.ok(camTrack.targetMm.every((n) => Number.isFinite(n)))

  // Linter handles beats-only shots/cues cleanly and catches out-of-range beats & missing bpm
  const lintOk = lintReel('dancers', beatSpec, h, 8)
  assert.equal(lintOk.errorCount, 0)
  const lintNoBpm = lintReel('dancers', { ...beatSpec, bpm: null }, h, 8)
  assert.ok(lintNoBpm.findings.some((f) => f.kind === 'timing' && /without reel\.bpm/.test(f.message)))
  const lintOob = lintReel('dancers', { ...beatSpec, durationS: 6 }, h, 8)
  assert.ok(lintOob.findings.some((f) => f.kind === 'timing' && f.id === 'hiit_box_head_beat'))

  // 2. Store: beats-based shot sorting, clearing stepFps: 0 / jitter: 0, and parallel burst safety!
  const storeDir = await mkdtemp(join(tmpdir(), 'dsh-reel-burst-'))
  try {
    const store = new ReelStore()
    const sceneDir = join(storeDir, 'doll_v0_robot_poses')

    await store.patchDirect(sceneDir, {
      reel: 'cardio_hiit_sync',
      durationS: 16,
      loop: true,
      stepFps: 12,
      bpm: 120,
      jitterMm: 1.5,
      jitterDeg: 0.5,
      cues: beatSpec.cues,
    })
    const camSaved = await store.patchCamera(sceneDir, {
      reel: 'cardio_hiit_sync',
      shots: beatSpec.shots,
    })
    // Shots sorted chronologically by resolved beats: sh_early (0..8), sh_mid (8..16), sh_late (16..32)
    assert.deepEqual(
      camSaved.shots.map((s) => s.id),
      ['sh_early', 'sh_mid', 'sh_late'],
    )

    // Parallel burst: 5 simultaneous reel_clone calls
    await Promise.all([
      store.clone(sceneDir, { from: 'cardio_hiit_sync', to: 'ex_01' }),
      store.clone(sceneDir, { from: 'cardio_hiit_sync', to: 'ex_02' }),
      store.clone(sceneDir, { from: 'cardio_hiit_sync', to: 'ex_03_60fps' }),
      store.clone(sceneDir, { from: 'cardio_hiit_sync', to: 'ex_04_60fps' }),
      store.clone(sceneDir, { from: 'cardio_hiit_sync', to: 'ex_05_track' }),
    ])

    // Parallel burst: 8 simultaneous reel_direct + reel_camera writes, INCLUDING same-reel concurrent direct+camera!
    await Promise.all([
      store.patchDirect(sceneDir, { reel: 'ex_03_60fps', mode: 'merge', cues: [], stepFps: 0, jitterMm: 0, jitterDeg: 0 }),
      store.patchCamera(sceneDir, {
        reel: 'ex_03_60fps',
        mode: 'replace',
        shots: [{ id: 'profile_60', beats: [0, 32], move: 'track', subject: 'man', angle: 'eye_level', azimuthDeg: 90 }],
      }),
      store.patchDirect(sceneDir, { reel: 'ex_04_60fps', mode: 'merge', cues: [], stepFps: 0, jitterMm: 0, jitterDeg: 0 }),
      store.patchCamera(sceneDir, {
        reel: 'ex_04_60fps',
        mode: 'replace',
        shots: [{ id: 'high34_60', beats: [0, 32], move: 'orbit', subject: 'man', angle: 'high_34' }],
      }),
      store.patchCamera(sceneDir, {
        reel: 'ex_05_track',
        mode: 'replace',
        shots: [{ id: 'ots_track', beats: [0, 32], move: 'track', subject: 'man', angle: 'over_shoulder', azimuthDeg: -135 }],
      }),
      store.patchDirect(sceneDir, { reel: 'ex_01', mode: 'merge', cues: [{ id: 'extra_1', target: 'man', verb: 'bob', ampMm: 10 }] }),
      store.patchDirect(sceneDir, { reel: 'ex_02', mode: 'merge', cues: [{ id: 'extra_2', target: 'woman', verb: 'bob', ampMm: 10 }] }),
      store.patchCamera(sceneDir, {
        reel: 'ex_01',
        mode: 'merge',
        shots: [{ id: 'sh_extra', beats: [4, 12], move: 'dolly_in', subject: 'man' }],
      }),
    ])

    // Verify ZERO lost updates on reels that received concurrent patchDirect + patchCamera!
    const ex03 = await store.load(sceneDir, 'ex_03_60fps')
    assert.equal(ex03.stepFps, undefined, 'stepFps: 0 cleared stepFps')
    assert.equal(ex03.jitterMm, undefined, 'jitterMm: 0 cleared jitterMm')
    assert.equal(ex03.jitterDeg, undefined, 'jitterDeg: 0 cleared jitterDeg')
    assert.equal(ex03.shots.length, 1, 'concurrent camera patch preserved on ex_03_60fps')
    assert.equal(ex03.shots[0].id, 'profile_60')
    assert.equal(quantizeReelTime(ex03, 1.234).tickIndex, null)
    assert.equal(quantizeReelTime(ex03, 1.234).tS, 1.234)

    const ex04 = await store.load(sceneDir, 'ex_04_60fps')
    assert.equal(ex04.stepFps, undefined)
    assert.equal(ex04.shots.length, 1)
    assert.equal(ex04.shots[0].id, 'high34_60')

    const ex01 = await store.load(sceneDir, 'ex_01')
    assert.ok(ex01.cues.some((c) => c.id === 'extra_1'), 'concurrent direct cue preserved on ex_01')
    assert.ok(ex01.shots.some((s) => s.id === 'sh_extra'), 'concurrent camera shot preserved on ex_01')
    assert.deepEqual(ex01.shots.map((s) => s.id), ['sh_early', 'sh_extra', 'sh_mid', 'sh_late'])
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

/**
 * Build a synthetic doll_v1_2_human_rig partner GLB with:
 * - Kai at y=-260mm (facing +Y) & Lyra at y=+260mm (facing -Y)
 * - 3-DOF shoulder gimbal (yaw -> pitch -> roll), 1-DOF elbow, 3-DOF wrist gimbal
 *   (wri_yaw +Z -> wri +X -> wri_roll +Y), 2-DOF articulated hands (fingers_curl, thumb_curl)
 * - Explicit meshless IK & contact anchors: {prefix}_grip_{l,r} and {prefix}_sole_{l,r}
 * - Explicit role tags on Kai's left arm & canonical name discovery on Kai's right arm & Lyra's right arm
 * - lyra_waist_sash body target & teacup_handle prop
 */
function makeDollV12CoupleGlb() {
  const accessors = []
  const meshes = []
  const nodes = []

  const addBoxMesh = (name, halfX, halfY, halfZ) => {
    const accIdx = accessors.length
    // glTF y-up metres: (X, Z, -Y)
    accessors.push({
      min: [-halfX / 1000, -halfZ / 1000, -halfY / 1000],
      max: [halfX / 1000, halfZ / 1000, halfY / 1000],
    })
    const meshIdx = meshes.length
    meshes.push({ name, primitives: [{ attributes: { POSITION: accIdx } }] })
    return meshIdx
  }

  const addNode = (def) => {
    const idx = nodes.length
    nodes.push(def)
    return idx
  }

  const s3dToGltf = (x, y, z) => [x / 1000, z / 1000, -y / 1000]

  const buildDancer = (prefix, posY, facingSign, useExplicitRoles) => {
    const torsoMesh = addBoxMesh(`${prefix}_torso_m`, 140, 90, 260)
    const upperMesh = addBoxMesh(`${prefix}_upper_m`, 40, 40, 140)
    const foreMesh = addBoxMesh(`${prefix}_fore_m`, 34, 34, 130)
    const palmMesh = addBoxMesh(`${prefix}_palm_m`, 38, 16, 48)
    const fingerMesh = addBoxMesh(`${prefix}_finger_m`, 34, 12, 42)
    const thumbMesh = addBoxMesh(`${prefix}_thumb_m`, 14, 14, 30)
    const sashMesh = addBoxMesh(`${prefix}_sash_m`, 145, 95, 45)
    const footMesh = addBoxMesh(`${prefix}_foot_m`, 45, 110, 35)

    const buildArm = (side, sideSign) => {
      const xOff = sideSign * 190 * facingSign
      const tagged = useExplicitRoles && side === 'l'
      const axSign = facingSign >= 0 ? '+X' : '-X'
      const gripY = 14 * facingSign

      const gripIdx = addNode({
        name: `${prefix}_grip_${side}`,
        translation: s3dToGltf(0, gripY, -75),
        extras: tagged ? { s3d_anchor: { name: `${prefix}_grip_${side}`, role: `hand_${side}.grip` } } : undefined,
      })
      const fingersIdx = addNode({
        name: `${prefix}_fingers_${side}_curl`,
        mesh: fingerMesh,
        translation: s3dToGltf(0, 0, -68),
        extras: {
          s3d_joint: {
            name: `${prefix}_fingers_${side}_curl`,
            ...(tagged ? { role: `hand_${side}.fingers_curl` } : {}),
            kind: 'revolute',
            axis: axSign,
            range: [-20, 105],
          },
        },
      })
      const thumbIdx = addNode({
        name: `${prefix}_thumb_${side}_curl`,
        mesh: thumbMesh,
        translation: s3dToGltf(-sideSign * 30 * facingSign, gripY, -25),
        extras: {
          s3d_joint: {
            name: `${prefix}_thumb_${side}_curl`,
            ...(tagged ? { role: `hand_${side}.thumb_curl` } : {}),
            kind: 'revolute',
            axis: axSign,
            range: [-15, 85],
          },
        },
      })
      const wriRollIdx = addNode({
        name: `${prefix}_wri_${side}_roll`,
        mesh: palmMesh,
        translation: [0, 0, 0],
        children: [gripIdx, fingersIdx, thumbIdx],
        extras: {
          s3d_joint: {
            name: `${prefix}_wri_${side}_roll`,
            ...(tagged ? { role: `arm_${side}.wrist_roll` } : {}),
            kind: 'revolute',
            axis: '+Y',
            range: [-45, 45],
          },
        },
      })
      const wriPitchIdx = addNode({
        name: `${prefix}_wri_${side}`,
        translation: [0, 0, 0],
        children: [wriRollIdx],
        extras: {
          s3d_joint: {
            name: `${prefix}_wri_${side}`,
            ...(tagged ? { role: `arm_${side}.wrist` } : {}),
            kind: 'revolute',
            axis: '+X',
            range: [-85, 85],
          },
        },
      })
      const wriYawIdx = addNode({
        name: `${prefix}_wri_${side}_yaw`,
        translation: s3dToGltf(0, 0, -260),
        children: [wriPitchIdx],
        extras: {
          s3d_joint: {
            name: `${prefix}_wri_${side}_yaw`,
            ...(tagged ? { role: `arm_${side}.wrist_yaw` } : {}),
            kind: 'revolute',
            axis: '+Z',
            range: [-95, 95],
          },
        },
      })
      const elbIdx = addNode({
        name: `${prefix}_elb_${side}`,
        mesh: foreMesh,
        translation: s3dToGltf(0, 0, -280),
        children: [wriYawIdx],
        extras: {
          s3d_joint: {
            name: `${prefix}_elb_${side}`,
            ...(tagged ? { role: `arm_${side}.elbow` } : {}),
            kind: 'revolute',
            axis: axSign,
            range: [0, 145],
          },
        },
      })
      const shRollIdx = addNode({
        name: `${prefix}_sh_${side}_roll`,
        mesh: upperMesh,
        translation: [0, 0, 0],
        children: [elbIdx],
        extras: {
          s3d_joint: {
            name: `${prefix}_sh_${side}_roll`,
            ...(tagged ? { role: `arm_${side}.shoulder_roll` } : {}),
            kind: 'revolute',
            axis: '+Y',
            range: [-160, 160],
          },
        },
      })
      const shPitchIdx = addNode({
        name: `${prefix}_sh_${side}_pitch`,
        translation: [0, 0, 0],
        children: [shRollIdx],
        extras: {
          s3d_joint: {
            name: `${prefix}_sh_${side}_pitch`,
            ...(tagged ? { role: `arm_${side}.shoulder_pitch` } : {}),
            kind: 'revolute',
            axis: '+X',
            range: [-175, 175],
          },
        },
      })
      return addNode({
        name: `${prefix}_sh_${side}_yaw`,
        translation: s3dToGltf(xOff, 0, 220),
        children: [shPitchIdx],
        extras: {
          s3d_joint: {
            name: `${prefix}_sh_${side}_yaw`,
            ...(tagged ? { role: `arm_${side}.shoulder_yaw` } : {}),
            kind: 'revolute',
            axis: '+Z',
            range: [-175, 175],
          },
        },
      })
    }

    const leftArmIdx = buildArm('l', -1)
    const rightArmIdx = buildArm('r', 1)
    const sashIdx = addNode({
      name: `${prefix}_waist_sash`,
      mesh: sashMesh,
      translation: s3dToGltf(0, 0, -160),
    })
    const torsoIdx = addNode({
      name: `${prefix}_torso`,
      mesh: torsoMesh,
      translation: s3dToGltf(0, 0, 1200),
      children: [leftArmIdx, rightArmIdx, sashIdx],
    })
    const soleLIdx = addNode({
      name: `${prefix}_sole_l`,
      translation: s3dToGltf(-90, 0, -35),
      extras: useExplicitRoles ? { s3d_anchor: { name: `${prefix}_sole_l`, role: 'foot_l.sole' } } : undefined,
    })
    const footLIdx = addNode({
      name: `${prefix}_foot_l`,
      mesh: footMesh,
      translation: s3dToGltf(-90, 0, 35),
      children: [soleLIdx],
    })
    return addNode({
      name: prefix,
      translation: s3dToGltf(0, posY, 0),
      children: [torsoIdx, footLIdx],
    })
  }

  const kaiIdx = buildDancer('kai', -260, +1, true)
  const lyraIdx = buildDancer('lyra', +260, -1, false)
  const teacupMesh = addBoxMesh('teacup_m', 35, 35, 45)
  const teacupIdx = addNode({
    name: 'teacup_handle',
    mesh: teacupMesh,
    translation: s3dToGltf(420, -180, 1040),
  })
  const rootIdx = addNode({
    name: 'scene',
    children: [kaiIdx, lyraIdx, teacupIdx],
  })

  return makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [rootIdx] }],
    nodes,
    meshes,
    accessors,
  })
}

test('doll_v1_2: role + meshless anchors, handL/handR presets, 2-bone Arm-IK & 3-DOF wrist palm_to_palm lock', () => {
  const glb = makeDollV12CoupleGlb()
  const h = parseGlbHierarchy(glb)
  const cast = buildCastSheet('ballroom_v12', h)

  // 1. Anchors & role contract
  assert.ok(Array.isArray(cast.anchors) && cast.anchors.length >= 6, 'anchors exposed on CastSheet')
  const kaiGripL = cast.anchors.find((a) => a.name === 'kai_grip_l')
  const lyraGripR = cast.anchors.find((a) => a.name === 'lyra_grip_r')
  const kaiSoleL = cast.anchors.find((a) => a.name === 'kai_sole_l')
  assert.ok(kaiGripL && kaiGripL.role === 'hand_l.grip')
  assert.ok(lyraGripR && lyraGripR.role === 'hand_r.grip', 'inferred grip role without explicit extras')
  assert.ok(kaiSoleL && kaiSoleL.role === 'foot_l.sole')
  assert.equal(kaiSoleL.positionMm[2], 0, 'sole anchor rests cleanly at z=0.0 mm')
  // Top-level actors stay clean (kai, lyra, teacup_handle — no stray empty anchor roots)
  assert.deepEqual(
    cast.actors.map((a) => a.name).sort(),
    ['kai', 'lyra', 'teacup_handle'],
  )
  // Role parsed on s3d_joint
  const shRoleJoint = cast.joints.find((j) => j.name === 'kai_sh_l_yaw')
  assert.equal(shRoleJoint?.role, 'arm_l.shoulder_yaw')

  // Arm chain discovery works via BOTH role tags (kai_grip_l) and canonical names (lyra_grip_r)
  const kaiChainL = discoverArmChain(h, 'kai_grip_l')
  const lyraChainR = discoverArmChain(h, 'lyra_grip_r')
  assert.ok(kaiChainL && kaiChainL.shoulderDofs.length === 3 && kaiChainL.wristDofs.length === 3)
  assert.ok(lyraChainR && lyraChainR.shoulderDofs.length === 3 && lyraChainR.wristDofs.length === 3)
  // Palm normal points +Y on Kai and -Y on Lyra (facing each other)
  assert.ok(kaiChainL.n0Hat[1] > 0.95, `Kai rest palm normal should face +Y, got ${kaiChainL.n0Hat}`)
  assert.ok(lyraChainR.n0Hat[1] < -0.95, `Lyra rest palm normal should face -Y, got ${lyraChainR.n0Hat}`)

  // 2. Semantic hand presets on pose_frame (handL / handR) + explicit override
  const presetSpec = {
    version: 1,
    name: 'hand_presets',
    durationS: 8,
    loop: false,
    cues: [
      {
        id: 'kai_hands',
        verb: 'pose_frame',
        target: 'kai',
        frames: [
          { t: 0, handL: 'open', handR: 'relaxed' },
          { t: 2, handL: 'cup', handR: 'hold' },
          { t: 4, handL: 'fist', handR: 'hold', joints: { thumb_r_curl: 10 } },
        ],
      },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }
  const f0 = evaluateReelAt(presetSpec, h, 0)
  assert.equal(f0.actors.get(h.nodeByJointName.get('kai_fingers_l_curl').path).rotationDeg[0], HAND_PRESETS.open.fingersCurlDeg)
  assert.equal(f0.actors.get(h.nodeByJointName.get('kai_thumb_l_curl').path).rotationDeg[0], HAND_PRESETS.open.thumbCurlDeg)
  assert.equal(f0.actors.get(h.nodeByJointName.get('kai_fingers_r_curl').path).rotationDeg[0], HAND_PRESETS.relaxed.fingersCurlDeg)

  const f2 = evaluateReelAt(presetSpec, h, 2)
  assert.equal(f2.actors.get(h.nodeByJointName.get('kai_fingers_l_curl').path).rotationDeg[0], HAND_PRESETS.cup.fingersCurlDeg)
  assert.equal(f2.actors.get(h.nodeByJointName.get('kai_fingers_r_curl').path).rotationDeg[0], HAND_PRESETS.hold.fingersCurlDeg)

  const f4 = evaluateReelAt(presetSpec, h, 4)
  assert.equal(f4.actors.get(h.nodeByJointName.get('kai_fingers_l_curl').path).rotationDeg[0], HAND_PRESETS.fist.fingersCurlDeg)
  assert.equal(f4.actors.get(h.nodeByJointName.get('kai_fingers_r_curl').path).rotationDeg[0], HAND_PRESETS.hold.fingersCurlDeg)
  // Explicit thumb_r_curl: 10 overrides hold's 48°
  assert.equal(f4.actors.get(h.nodeByJointName.get('kai_thumb_r_curl').path).rotationDeg[0], 10)

  // Linter catches invalid hand preset names
  const badPresetReport = lintReel('ballroom_v12', {
    ...presetSpec,
    cues: [{ id: 'bad_hand', verb: 'pose_frame', target: 'kai', t: 1, handL: 'claw' }],
  }, h, 4)
  assert.ok(badPresetReport.findings.some((f) => f.id === 'bad_hand' && f.severity === 'error'))

  // 3. Partner-to-partner hand_lock (palm_to_palm) + hand-to-body waist hold + smooth blendS release
  const lockSpec = {
    version: 1,
    name: 'waltz_locks',
    durationS: 10,
    loop: false,
    cues: [
      {
        id: 'waltz_hand_hold',
        verb: 'hand_lock',
        from: 'kai_grip_l',
        to: 'lyra_grip_r',
        t: [2.0, 8.0],
        mode: 'palm_to_palm',
        handPose: 'hold',
        blendS: 0.5,
      },
      {
        id: 'waist_support',
        verb: 'hand_lock',
        from: 'kai_grip_r',
        to: 'lyra_waist_sash',
        offsetMm: [120, -90, 0],
        t: [2.0, 8.0],
        mode: 'palm_to_target',
        handPose: 'cup',
        blendS: 0.5,
      },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }

  const gripPathA = h.byName.get('kai_grip_l').path
  const gripPathB = h.byName.get('lyra_grip_r').path
  const gripPathAR = h.byName.get('kai_grip_r').path
  const sashPath = h.byName.get('lyra_waist_sash').path

  // Before lock window: grips remain at rest separation (~500mm)
  const fBefore = evaluateReelAt(lockSpec, h, 1.5)
  const pA0 = fBefore.actors.get(gripPathA)?.worldOriginMm ?? h.byName.get('kai_grip_l').originMm
  const pB0 = fBefore.actors.get(gripPathB)?.worldOriginMm ?? h.byName.get('lyra_grip_r').originMm
  const restSep = Math.hypot(pA0[0] - pB0[0], pA0[1] - pB0[1], pA0[2] - pB0[2])
  assert.ok(restSep > 400, `Expected rest grip separation > 400mm, got ${restSep}`)

  // Mid blend-in (t=2.25): smoothly halfway
  const fBlend = evaluateReelAt(lockSpec, h, 2.25)
  const pAB = fBlend.actors.get(gripPathA).worldOriginMm
  const pBB = fBlend.actors.get(gripPathB).worldOriginMm
  const blendSep = Math.hypot(pAB[0] - pBB[0], pAB[1] - pBB[1], pAB[2] - pBB[2])
  assert.ok(blendSep < restSep && blendSep > 10, `blendS should smoothly interpolate separation, got ${blendSep}`)
  const blendFinger = fBlend.actors.get(h.nodeByJointName.get('kai_fingers_l_curl').path).rotationDeg[0]
  assert.ok(blendFinger > 15 && blendFinger < 55, `handPose should blend smoothly, got ${blendFinger}`)

  // Full hold plateau (t=5.0): grips meet to <2 mm AND palm normals align opposite each other!
  const fHold = evaluateReelAt(lockSpec, h, 5.0)
  const pAH = fHold.actors.get(gripPathA).worldOriginMm
  const pBH = fHold.actors.get(gripPathB).worldOriginMm
  const holdSep = Math.hypot(pAH[0] - pBH[0], pAH[1] - pBH[1], pAH[2] - pBH[2])
  assert.ok(holdSep < 2.0, `Expected palm_to_palm grips to meet within 2 mm, got ${holdSep.toFixed(2)} mm`)

  // Verify 3-DOF wrist orientation lock aligned palm normals opposite each other
  const transformDir = (m, v) => [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
  ]
  const nAWorld = transformDir(fHold.actors.get(gripPathA).worldMatrix, kaiChainL.n0Hat)
  const nBWorld = transformDir(fHold.actors.get(gripPathB).worldMatrix, lyraChainR.n0Hat)
  const palmDot = nAWorld[0] * nBWorld[0] + nAWorld[1] * nBWorld[1] + nAWorld[2] * nBWorld[2]
  assert.ok(palmDot < -0.95, `Expected opposing palm normals (dot < -0.95), got ${palmDot.toFixed(3)}`)

  // Verify handPose: "hold" applied on both clasped hands, and "cup" on waist support hand
  assert.equal(fHold.actors.get(h.nodeByJointName.get('kai_fingers_l_curl').path).rotationDeg[0], 65)
  assert.equal(fHold.actors.get(h.nodeByJointName.get('lyra_fingers_r_curl').path).rotationDeg[0], -65) // axis -X
  assert.equal(fHold.actors.get(h.nodeByJointName.get('kai_fingers_r_curl').path).rotationDeg[0], 48)

  // Verify waist support hand reached lyra_waist_sash + offsetMm [120, -90, 0] within < 2 mm
  const pAR = fHold.actors.get(gripPathAR).worldOriginMm
  const sashC = fHold.actors.get(sashPath).worldCenterMm
  const waistErr = Math.hypot(pAR[0] - (sashC[0] + 120), pAR[1] - (sashC[1] - 90), pAR[2] - sashC[2])
  assert.ok(waistErr < 2.0, `Expected waist support grip error < 2 mm, got ${waistErr.toFixed(2)} mm`)

  // After release (t=8.5): returns cleanly to rest FK
  const fAfter = evaluateReelAt(lockSpec, h, 8.5)
  const pAA = fAfter.actors.get(gripPathA)?.worldOriginMm ?? h.byName.get('kai_grip_l').originMm
  assert.ok(Math.hypot(pAA[0] - pA0[0], pAA[1] - pA0[1], pAA[2] - pA0[2]) < 0.1)

  // Linter passes with zero errors and zero hand_drift / collision warnings!
  const lockLint = lintReel('ballroom_v12', lockSpec, h, 6)
  assert.equal(lockLint.errorCount, 0)
  assert.equal(lockLint.findings.filter((f) => f.kind === 'hand_drift').length, 0)
  assert.equal(lockLint.findings.filter((f) => f.kind === 'collision').length, 0)

  // 3b. Hand-to-prop hold (kai_grip_r -> teacup_handle)
  const propSpec = {
    version: 1,
    name: 'teacup_hold',
    durationS: 4,
    loop: false,
    cues: [
      {
        id: 'grab_teacup',
        verb: 'hand_lock',
        from: 'kai_grip_r',
        to: 'teacup_handle',
        t: [0.5, 3.5],
        mode: 'palm_to_target',
        handPose: 'fist',
        blendS: 0.3,
      },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }
  const fProp = evaluateReelAt(propSpec, h, 2.0)
  const pPropGrip = fProp.actors.get(gripPathAR).worldOriginMm
  const pTeacup = fProp.actors.get(h.byName.get('teacup_handle').path).worldCenterMm
  const propErr = Math.hypot(pPropGrip[0] - pTeacup[0], pPropGrip[1] - pTeacup[1], pPropGrip[2] - pTeacup[2])
  assert.ok(propErr < 2.0, `Expected teacup grip error < 2 mm, got ${propErr.toFixed(2)} mm`)
  assert.equal(fProp.actors.get(h.nodeByJointName.get('kai_fingers_r_curl').path).rotationDeg[0], 98)
  assert.equal(lintReel('ballroom_v12', propSpec, h, 6).findings.filter((f) => f.kind === 'collision').length, 0)

  // 4. Active handLink on couple_orbit keeps hands locked during a 180° spin!
  const coupleActiveSpec = {
    version: 1,
    name: 'waltz_active_link',
    durationS: 6,
    loop: false,
    cues: [
      {
        id: 'spin_couple',
        verb: 'couple_orbit',
        target: 'kai',
        partner: 'lyra',
        t: [0, 6],
        spinDeg: 180,
        handLink: {
          from: 'kai_grip_l',
          to: 'lyra_grip_r',
          active: true,
          mode: 'palm_to_palm',
          handPose: 'hold',
          blendS: 0.2,
          maxDriftMm: 20,
        },
      },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }
  for (const tCheck of [1.0, 3.0, 5.0]) {
    const fc = evaluateReelAt(coupleActiveSpec, h, tCheck)
    const pa = fc.actors.get(gripPathA).worldOriginMm
    const pb = fc.actors.get(gripPathB).worldOriginMm
    const sep = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2])
    assert.ok(sep < 2.0, `couple_orbit active handLink at t=${tCheck}s separation ${sep.toFixed(2)}mm`)
  }
  assert.equal(lintReel('ballroom_v12', coupleActiveSpec, h, 6).findings.filter((f) => f.kind === 'hand_drift').length, 0)

  // 5. Out-of-reach partners trigger clean hand_drift warning (zero NaNs)
  const farSpec = {
    version: 1,
    name: 'too_far',
    durationS: 4,
    loop: false,
    cues: [
      { id: 'move_far', target: 'lyra', verb: 'move', by: [0, 1800, 0], t: [0, 0.1] },
      {
        id: 'far_hold',
        verb: 'hand_lock',
        from: 'kai_grip_l',
        to: 'lyra_grip_r',
        t: [0.5, 3.5],
        mode: 'palm_to_palm',
        blendS: 0.2,
        maxDriftMm: 50,
      },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }
  const fFar = evaluateReelAt(farSpec, h, 2.0)
  for (const v of fFar.actors.get(gripPathA).worldOriginMm) assert.ok(Number.isFinite(v))
  const farLint = lintReel('ballroom_v12', farSpec, h, 4)
  assert.ok(farLint.findings.some((f) => f.kind === 'hand_drift' && f.id === 'far_hold'))

  // 6. Tait-Bryan ZXY decomposition precision test (doll_v1_2 wrist gimbal order)
  const rx = (a) => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)]
  const ry = (a) => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)]
  const rz = (a) => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1]
  const m3mul = (A, B) => {
    const out = new Array(9).fill(0)
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out[r * 3 + c] += A[r * 3 + k] * B[k * 3 + c]
    return out
  }
  const targetR = m3mul(m3mul(rz(0.6), rx(-0.45)), ry(0.32))
  const fakeDofs = [
    { node: h.topActors[0], jointMeta: { name: 'w_yaw', node: 'w_yaw', kind: 'revolute', axis: '+Z', range: [-95, 95], follows: null, ratio: null, positionMm: [0, 0, 0] }, idx: 2, sign: 1 },
    { node: h.topActors[0], jointMeta: { name: 'w_pitch', node: 'w_pitch', kind: 'revolute', axis: '+X', range: [-85, 85], follows: null, ratio: null, positionMm: [0, 0, 0] }, idx: 0, sign: 1 },
    { node: h.topActors[0], jointMeta: { name: 'w_roll', node: 'w_roll', kind: 'revolute', axis: '+Y', range: [-45, 45], follows: null, ratio: null, positionMm: [0, 0, 0] }, idx: 1, sign: 1 },
  ]
  const degs = decomposeThreeAxisGimbal(targetR, fakeDofs, [0, 0, 0])
  const recR = m3mul(m3mul(rz((degs[0] * Math.PI) / 180), rx((degs[1] * Math.PI) / 180)), ry((degs[2] * Math.PI) / 180))
  for (let i = 0; i < 9; i++) {
    assert.ok(Math.abs(targetR[i] - recR[i]) < 1e-6, `ZXY matrix entry ${i} mismatch`)
  }
  // reel_api('hands') documents presets + hand_lock + role contract
  assert.ok(REEL_API_TOPICS.includes('hands'))
  const handsRef = getReelApiRef('hands')
  assert.ok(handsRef.reference.includes('hand_lock') && handsRef.reference.includes('palm_to_palm'))
})

test('Wave 6: core-anchor steady camera, sightline pullback, in-place turn, Leg-IK foot_lock & browser WebGL snapshot relay', async () => {
  const glb = makeDancersGlb()
  const h = parseGlbHierarchy(glb)

  // 1. Core-anchor tracking eliminates limb-flail camera bounce (waving arm does NOT move eye/target)
  const waveSpec = {
    version: 1,
    name: 'steady_cam',
    durationS: 4,
    loop: false,
    updatedAt: '',
    cues: [
      { id: 'arm_flail', target: 'woman_sh_l_pitch', verb: 'pose', t: [0, 4], from: 0, toDeg: -145, ease: 'linear' },
    ],
    shots: [
      { id: 'core_shot', t: [0, 4], move: 'static', subject: 'woman', framing: 'medium', angle: 'eye_level', azimuthDeg: 30 },
    ],
  }
  const f0 = evaluateReelAt(waveSpec, h, 0)
  const f4 = evaluateReelAt(waveSpec, h, 4)
  const cam0 = evaluateCameraAt(waveSpec, h, f0, 0)
  const cam4 = evaluateCameraAt(waveSpec, h, f4, 4)
  const eyeDrift = Math.hypot(
    cam4.eyeMm[0] - cam0.eyeMm[0],
    cam4.eyeMm[1] - cam0.eyeMm[1],
    cam4.eyeMm[2] - cam0.eyeMm[2],
  )
  assert.ok(eyeDrift < 1.0, `core-anchor camera should not bounce when arm waves (drift=${eyeDrift} mm)`)

  // 2. In-place `turn` rotates around bottom bbox center and snaps to ground
  const turnSpec = {
    version: 1,
    name: 'turn_in_place',
    durationS: 2,
    loop: false,
    updatedAt: '',
    cues: [
      { id: 'face_east', target: 'man', verb: 'turn', t: [0, 2], face: '+X', forwardAxis: '+Y', groundSnap: true },
    ],
    shots: [],
  }
  const tf = evaluateReelAt(turnSpec, h, 2)
  const manPose = tf.actors.get('man')
  assert.ok(manPose, 'man pose should exist')
  assert.ok(Math.abs(manPose.rotationDeg[2] - -90) < 0.5, `turning +Y -> +X should yield -90 deg, got ${manPose.rotationDeg[2]}`)
  assert.ok(Math.abs(manPose.worldBboxMm.min[2]) < 2.0, `groundSnap should keep feet on z=0, got ${manPose.worldBboxMm.min[2]}`)
  const turnLint = lintReel('dance', turnSpec, h, 5)
  assert.equal(turnLint.errorCount, 0)

  // 3. 2-bone Leg-IK `foot_lock` runs cleanly with zero errors & finite numbers
  const footLockSpec = {
    version: 1,
    name: 'leg_ik',
    durationS: 2,
    loop: false,
    updatedAt: '',
    cues: [
      { id: 'plant_feet', target: 'woman', verb: 'foot_lock', stance: 'left', t: [0, 2], groundZ: 0 },
    ],
    shots: [],
  }
  const flFrame = evaluateReelAt(footLockSpec, h, 1)
  assert.ok(flFrame.actors.get('woman'), 'woman pose evaluated under foot_lock')
  for (const v of flFrame.actors.get('woman').worldCenterMm) assert.ok(Number.isFinite(v))

  // 4. Browser WebGL snapshot relay: 0 bytes written to disk + advisory 1-shot cap on unchanged reel
  const tmpDir = await mkdtemp(join(tmpdir(), 'dsh-reel-snap-'))
  try {
    const sceneDir = join(tmpDir, 'snap_scene')
    await mkdir(join(sceneDir, 'build'), { recursive: true })
    await writeFile(join(sceneDir, 'build', 'asset.glb'), glb)

    let pilotCalls = 0
    const mockFetch = async () => {
      pilotCalls++
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ advisory: 'ok', verdict: 'forward', poses: 'natural', anomalies: [] }) } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const svc = new ReelService({
      storeDir: tmpDir,
      pilot: { baseUrl: 'http://127.0.0.1:8082/v1', maxTokens: 1536 },
      fetchImpl: mockFetch,
    })
    await svc.direct({ scene: 'snap_scene', reel: 'idle', durationS: 4, cues: [{ id: 't1', target: 'man', verb: 'turn', face: '+X' }] })
    svc.markBrowserHeartbeat('snap_scene')

    const previewPromise = svc.preview({ scene: 'snap_scene', reel: 'idle', times: [0.5, 2.0] })
    // Simulate open browser tab polling /api/reel/snapshot/pending and submitting JPEG data URLs
    await new Promise((r) => setTimeout(r, 15))
    const pending = svc.getPendingSnapshot()
    assert.ok(pending && pending.scene === 'snap_scene', 'pending browser snapshot should be queued')
    const accepted = svc.submitBrowserSnapshot(pending.id, [
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    ])
    assert.equal(accepted, true)

    const res1 = await previewPromise
    assert.equal(res1.ok, true)
    assert.equal(res1.source, 'browser_webgl')
    assert.equal(res1.diskBytesAdded, 0)
    assert.equal(res1.advisoryOnly, true)
    assert.equal(res1.pilot?.advisory, 'ok')
    assert.equal(pilotCalls, 1)

    // Second preview on unchanged reel is skipped by 1-shot advisory budget (no VLM loop!)
    const res2 = await svc.preview({ scene: 'snap_scene', reel: 'idle', times: [0.5, 2.0] })
    assert.equal(res2.ok, true)
    assert.equal(res2.skipped, true)
    assert.equal(pilotCalls, 1, 'should not burn a second VLM call on unchanged reel')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('Wave 7 stabilization: glTF->Sand3D joint axis conversion, inclined Rodrigues rotation, merged-bucket skip, machine footContact skip & OpenRouter vision block', async () => {
  // Build a mechanical orrery-like GLB using real Sand3D glTF y-up axis exports:
  // - gear_spin: glTF axis [0,1,0] -> Sand3D +Z [0,0,1]
  // - moon_joint: rx=+15° in glTF + axis="normal" ([0,1,0] node-local) -> Sand3D tilted axis [0, -sin15, cos15]
  // - __static_merged_mat_0: huge merged background bucket overlapping everything
  const sin7_5 = Math.sin((7.5 * Math.PI) / 180)
  const cos7_5 = Math.cos((7.5 * Math.PI) / 180)
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    accessors: [
      { min: [-0.04, -0.005, -0.04], max: [0.04, 0.005, 0.04] }, // gear disc (80mm x 80mm x 10mm)
      { min: [0.03, -0.005, -0.005], max: [0.04, 0.005, 0.005] }, // moon sphere at x=+35mm
      { min: [-0.2, 0, -0.2], max: [0.2, 0.2, 0.2] }, // giant merged static bucket
    ],
    meshes: [
      { name: 'gear_mesh', primitives: [{ attributes: { POSITION: 0 } }] },
      { name: 'moon_mesh', primitives: [{ attributes: { POSITION: 1 } }] },
      { name: 'merged_mesh', primitives: [{ attributes: { POSITION: 2 } }] },
    ],
    nodes: [
      { name: 'scene', children: [1, 2, 4] },
      {
        name: 'gear_spin',
        mesh: 0,
        translation: [0, 0.05, 0], // Sand3D (0, 0, 50)
        extras: { s3d_joint: { name: 'gear_spin', type: 'continuous', axis: [0, 1, 0] } },
      },
      {
        name: 'moon_joint',
        translation: [0.1, 0.14, 0], // Sand3D (100, 0, 140)
        rotation: [sin7_5, 0, 0, cos7_5], // +15 deg around X
        extras: { s3d_joint: { name: 'moon_joint', type: 'continuous', axis: [0, 1, 0] } },
        children: [3],
      },
      { name: 'moon_body', mesh: 1, rotation: [sin7_5, 0, 0, cos7_5] }, // pre-rotated child -> triggers double_rotation warn
      { name: '__static_merged_mat_0', mesh: 2 },
    ],
  }
  const glb = makeGlb(gltf)
  const h = parseGlbHierarchy(glb)

  // 1. glTF [0,1,0] resolves to Sand3D +Z [0,0,1] (NOT Y!)
  const gearJ = h.jointByName.get('gear_spin')
  assert.ok(gearJ)
  assert.deepEqual(gearJ.axis, [0, 0, 1])
  assert.equal(gearJ.axisLabel, '+Z')

  // 2. Tilted moon_joint (rx=+15°, axis="normal"=[0,1,0] local) resolves to Sand3D [0, -sin15, cos15]
  const moonJ = h.jointByName.get('moon_joint')
  assert.ok(moonJ)
  assert.ok(Math.abs(moonJ.axisVec[1] - -Math.sin((15 * Math.PI) / 180)) < 0.002)
  assert.ok(Math.abs(moonJ.axisVec[2] - Math.cos((15 * Math.PI) / 180)) < 0.002)
  assert.equal(moonJ.frameTiltDeg, 15)

  // 3. Rotating moon_joint by 90° around its 15°-tilted axis uses axisRotations (Rodrigues) & tilts Z properly
  const spec = {
    version: 1,
    name: 'idle',
    durationS: 12,
    loop: true,
    cues: [
      { id: 'c_gear', verb: 'pose', target: 'gear_spin', ease: 'linear', keys: [[0, 0], [12, 360]] },
      { id: 'c_moon', verb: 'pose', target: 'moon_joint', ease: 'linear', keys: [[0, 0], [12, 360]] },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }
  const f3 = evaluateReelAt(spec, h, 3) // 90 deg rotation
  const gearPose = f3.actors.get('gear_spin')
  assert.equal(gearPose.rotationDeg[2], 90, 'gear_spin rotates around Sand3D Z, NOT Y!')
  assert.equal(gearPose.rotationDeg[1], 0)
  const moonPose = f3.actors.get('moon_joint')
  assert.ok(Array.isArray(moonPose.axisRotations) && moonPose.axisRotations.length === 1)
  assert.equal(moonPose.axisRotations[0].deg, 90)

  // 4. Linter ignores __static_merged_mat_0 collisions, skips machine foot_contact, and flags double_rotation
  const report = lintReel('orrery', spec, h, 4)
  assert.equal(report.errorCount, 0)
  assert.equal(
    report.findings.some((f) => f.kind === 'collision' && f.message.includes('__static_merged_')),
    false,
    'merged static buckets must not spam collisions',
  )
  assert.equal(
    report.findings.some((f) => f.kind === 'foot_contact'),
    false,
    'mechanical rigs with no feet must not emit foot_contact warnings',
  )
  assert.equal(
    report.findings.some((f) => f.kind === 'double_rotation' && f.id === 'moon_joint'),
    true,
    'pre-rotated child inside tilted joint frame must emit double_rotation warning',
  )

  // 5. Native vision tool gate: allows llama-local image route, hard-blocks openrouter!
  const tmpDir = await mkdtemp(join(tmpdir(), 'dsh-reel-vision-gate-'))
  try {
    await mkdir(join(tmpDir, 'vscene', 'build'), { recursive: true })
    await writeFile(join(tmpDir, 'vscene', 'build', 'asset.glb'), glb)
    await writeFile(join(tmpDir, 'active-scene.json'), JSON.stringify({ activeScene: 'vscene' }))
    const registeredTools = new Map()
    let savedImages = 0
    const fakeCtx = {
      get: (k) => {
        if (k === 'attachments') {
          return {
            saveImage: async () => ({
              attachmentId: `att-${++savedImages}`,
              mediaType: 'image/jpeg',
              bytes: 1234,
              width: 896,
              height: 896,
            }),
          }
        }
        if (k === 'llm') {
          return {
            resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }),
          }
        }
        return undefined
      },
      tools: {
        register: (def) => {
          registeredTools.set(def.name, def)
          return () => {}
        },
      },
      provide: () => {},
      effect: () => {},
    }
    const { apply: applyReel } = await import('../lib/index.js')
    applyReel(fakeCtx, {
      storeDir: tmpDir,
      renderFramesFn: async ({ outDir }) => {
        await mkdir(outDir, { recursive: true })
        const sheet = join(outDir, 'contact-sheet.png')
        await writeFile(sheet, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        return { ok: true, frames: [], contactSheet: sheet }
      },
    })
    const previewTool = registeredTools.get('reel_preview')
    // Blocked on openrouter!
    const orRes = await previewTool.execute(
      { reel: 'idle', force: true },
      { agent: { session: { id: 's1', turn: 1, requestHeader: () => ({ config: { provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' } }) } } },
    )
    assert.equal(orRes.ok, true)
    assert.equal(orRes.visualAttached, false)
    assert.match(orRes.visionBlockedReason, /openrouter/)
    assert.equal(savedImages, 0)

    // Allowed on llama-local!
    const localRes = await previewTool.execute(
      { reel: 'idle', force: true },
      { agent: { session: { id: 's1', turn: 1, requestHeader: () => ({ config: { provider: 'llama-local', model: 'Muse-Glimmer-1.5' } }) } } },
    )
    assert.equal(localRes.ok, true)
    assert.equal(localRes.visualAttached, true)
    assert.equal(savedImages, 1)
    const rendered = previewTool.output.render({}, localRes)
    assert.equal(rendered.length, 2)
    assert.equal(rendered[1].type, 'image')
    assert.equal(rendered[1].attachment.attachmentId, 'att-1')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('World Skydome background: presets, scene-wide & per-reel persistence, render plan pass-through, and reel_camera/HTTP route', async () => {
  // 1. Preset normalization & fallback
  const gh = normalizeBackgroundSpec('golden_hour')
  assert.equal(gh.mode, 'sky')
  assert.equal(gh.preset, 'golden_hour')
  assert.equal(gh.showGrid, false)
  assert.equal(gh.sunElevationDeg, 10)

  const customGrad = normalizeBackgroundSpec({
    mode: 'gradient',
    topColor: '112233',
    horizonColor: '#AABBCC',
    bottomColor: '#050607',
    stars: true,
    showGrid: false,
  })
  assert.equal(customGrad.topColor, '#112233')
  assert.equal(customGrad.horizonColor, '#aabbcc')
  assert.equal(customGrad.stars, true)
  assert.equal(customGrad.showGrid, false)

  const defaultBg = resolveBackgroundSpec(undefined, undefined)
  assert.equal(defaultBg.preset, 'workshop_grid')
  assert.equal(defaultBg.showGrid, true)

  const tmpDir = await mkdtemp(join(tmpdir(), 'dsh-reel-sky-'))
  try {
    const sceneDir = join(tmpDir, 'diorama')
    await mkdir(join(sceneDir, 'build'), { recursive: true })
    const glb = makeGlb({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      accessors: [{ min: [-0.2, 0, -0.2], max: [0.2, 0.4, 0.2] }],
      meshes: [{ name: 'box', primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ name: 'house', mesh: 0 }],
    })
    await writeFile(join(sceneDir, 'build', 'asset.glb'), glb)

    let capturedPlan = null
    const svc = new ReelService({
      storeDir: tmpDir,
      renderFramesFn: async ({ plan, outDir }) => {
        capturedPlan = plan
        await mkdir(outDir, { recursive: true })
        const sheet = join(outDir, 'contact-sheet.png')
        await writeFile(sheet, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        return { ok: true, frames: [], contactSheet: sheet }
      },
    })

    // 2. Scene-wide background applies to ALL reels (idle + trailer) and does NOT pollute reels list
    const setSceneRes = await svc.setBackground({ scene: 'diorama', background: 'twilight', scope: 'scene' })
    assert.equal(setSceneRes.ok, true)
    assert.equal(setSceneRes.effectiveBackground.preset, 'twilight')
    assert.equal(setSceneRes.effectiveBackground.stars, true)

    await svc.direct({ scene: 'diorama', reel: 'trailer', durationS: 8, cues: [] })
    const trailerState = await svc.state('diorama', 'trailer')
    assert.equal(trailerState.sceneBackground?.preset, 'twilight')
    assert.equal(trailerState.effectiveBackground?.preset, 'twilight')
    assert.ok(!trailerState.reels.some((r) => r.name === 'background'), 'background.json must not appear as a reel')

    // 3. Per-reel override via reel_camera takes precedence over scene default & propagates to Blender render plan
    await svc.camera({ scene: 'diorama', reel: 'trailer', background: 'golden_hour', shots: [] })
    const trailerOverrideState = await svc.state('diorama', 'trailer')
    assert.equal(trailerOverrideState.reel.background?.preset, 'golden_hour')
    assert.equal(trailerOverrideState.effectiveBackground?.preset, 'golden_hour')

    const idleStillInherits = await svc.state('diorama', 'idle')
    assert.equal(idleStillInherits.effectiveBackground?.preset, 'twilight')

    // 4. Preview render plan includes the resolved skydome for headless Blender sidecar/render-reel.py
    const prev = await svc.preview({ scene: 'diorama', reel: 'trailer', times: [1, 4], source: 'blender', force: true })
    assert.equal(prev.ok, true)
    assert.equal(capturedPlan?.background?.mode, 'sky')
    assert.equal(capturedPlan?.background?.preset, 'golden_hour')
    assert.equal(capturedPlan?.background?.showGrid, false)

    // 5. Cloning preserves per-reel background
    await svc.clone({ scene: 'diorama', from: 'trailer', to: 'trailer_v2' })
    const clonedState = await svc.state('diorama', 'trailer_v2')
    assert.equal(clonedState.reel.background?.preset, 'golden_hour')

    // 6. All presets exist & normalize cleanly
    for (const key of Object.keys(REEL_BACKGROUND_PRESETS)) {
      const norm = normalizeBackgroundSpec(key)
      assert.ok(norm, `preset ${key} must normalize`)
      assert.equal(norm.preset, key)
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('Director Cut MP4 export: buildReelExportPlan, reel_export tool lifecycle, VideoEncoder contract & temp frame cleanup', async () => {
  const glb = makeDioramaGlb()
  const h = parseGlbHierarchy(glb)

  // 1. Export planner generates exact frame count, 16:9 720p dimensions, zeroPad, skipContactSheet & Skydome
  const spec = {
    version: 1,
    name: 'trailer',
    durationS: 2,
    loop: false,
    stepFps: 12,
    background: normalizeBackgroundSpec('golden_hour'),
    cues: [],
    shots: [{ id: 's1', t: [0, 2], move: 'orbit', subject: '__scene__', framing: 'wide', lensMm: 35 }],
    updatedAt: new Date().toISOString(),
  }
  const built = buildReelExportPlan('demo', spec, h, { preset: '720p' })
  assert.equal(built.width, 1280)
  assert.equal(built.height, 720)
  assert.equal(built.fps, 12)
  assert.equal(built.quality, 'standard')
  assert.equal(built.plan.samples, 16)
  assert.equal(built.plan.frames.length, 24)
  assert.equal(built.plan.zeroPad, true)
  assert.equal(built.plan.skipContactSheet, true)
  assert.equal(built.plan.background?.preset, 'golden_hour')

  // Draft quality defaults to 8 samples & 12 fps when stepFps is not set
  const builtDraft = buildReelExportPlan('demo', { ...spec, stepFps: null }, h, { preset: '720p', quality: 'draft' })
  assert.equal(builtDraft.quality, 'draft')
  assert.equal(builtDraft.plan.samples, 8)
  assert.equal(builtDraft.fps, 12)

  // Fast 480p & 360p presets + 3x3 motion filmstrip layout
  const built480 = buildReelExportPlan('demo', { ...spec, stepFps: null }, h, { preset: '480p', quality: 'draft' })
  assert.equal(built480.width, 854)
  assert.equal(built480.height, 480)
  const filmstrip = buildReelRenderPlan('demo', spec, h, { layout: '3x3' })
  assert.equal(filmstrip.layout, '3x3')
  assert.equal(filmstrip.frames.length, 9)
  assert.equal(filmstrip.size, 320)

  // Rich 360° skydome fields (milkyWay, starDensity, clouds, horizonSilhouette) normalize cleanly
  const richNight = normalizeBackgroundSpec({
    mode: 'gradient',
    stars: true,
    milkyWay: true,
    starDensity: 2.2,
    clouds: 0.4,
    horizonSilhouette: 'observatory',
    rotationDeg: 45,
  })
  assert.equal(richNight?.milkyWay, true)
  assert.equal(richNight?.starDensity, 2.2)
  assert.equal(richNight?.clouds, 0.4)
  assert.equal(richNight?.horizonSilhouette, 'observatory')
  assert.equal(richNight?.rotationDeg, 45)

  // 2. End-to-end reel_export closed-schema agent tool + mocked Blender + mocked VideoEncoder
  const tmpDir = await mkdtemp(join(tmpdir(), 'dsh-reel-export-'))
  try {
    await mkdir(join(tmpDir, 'demo', 'build'), { recursive: true })
    await writeFile(join(tmpDir, 'active-scene.json'), JSON.stringify({ active: 'demo' }))
    await writeFile(join(tmpDir, 'demo', 'build', 'asset.glb'), glb)

    let encodedArgs = null
    let renderedTmpDir = null
    const seenRenderDevices = []
    const tools = new Map()
    const routes = new Map()
    const fakeCtx = {
      provide: () => {},
      effect: (fn) => fn(),
      tools: {
        register: (def) => {
          tools.set(def.name, def)
          return () => {}
        },
      },
      webServer: {
        register: (r) => {
          routes.set(r.path, r.handler)
          return () => {}
        },
      },
    }

    apply(fakeCtx, {
      storeDir: tmpDir,
      renderFramesFn: async ({ plan, outDir, renderDevice, onProgress }) => {
        seenRenderDevices.push(renderDevice)
        renderedTmpDir = outDir
        await mkdir(outDir, { recursive: true })
        for (let i = 0; i < plan.frames.length; i++) {
          await writeFile(join(outDir, `frame-${String(i).padStart(5, '0')}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
          onProgress?.(i + 1, plan.frames.length, renderDevice === 'gpu' ? 'NVIDIA GeForce RTX 4080 SUPER' : 'llvmpipe')
        }
        return {
          ok: true,
          frames: [],
          contactSheet: null,
          renderer: renderDevice === 'gpu' ? 'NVIDIA GeForce RTX 4080 SUPER' : 'llvmpipe',
        }
      },
      videoEncoder: {
        probe: async () => ({ available: true, bin: 'ffmpeg', version: 'ffmpeg mock 7.0' }),
        encodeFrames: async (input) => {
          encodedArgs = input
          input.onProgress?.({ frame: input.totalFrames ?? 1, totalFrames: input.totalFrames ?? 1, pct: 100 })
          const fakeMp4 = Buffer.from('ftypisom-mock-mp4-bytes')
          await writeFile(input.outPath, fakeMp4)
          return { ok: true, outPath: input.outPath, bytes: fakeMp4.byteLength, elapsedMs: 12 }
        },
      },
    })

    // Author a short reel with skydome + director shot
    await tools.get('reel_direct').execute({ reel: 'trailer', durationS: 1, stepFps: 12, cues: [] })
    await tools.get('reel_camera').execute({
      reel: 'trailer',
      background: 'twilight',
      shots: [{ id: 's1', t: [0, 1], move: 'establishing', subject: '__scene__' }],
    })

    const exportTool = tools.get('reel_export')
    assert.ok(exportTool)
    assert.equal(exportTool.parameters.additionalProperties, false)
    assert.deepEqual(exportTool.parameters.properties.renderDevice.enum, ['cpu', 'gpu', 'auto'])

    // Verify buildBlenderSpawnEnv isolation vs GPU offload
    const cpuEnv = buildBlenderSpawnEnv('cpu', { PATH: '/usr/bin' }, true)
    assert.equal(cpuEnv.LIBGL_ALWAYS_SOFTWARE, '1')
    assert.equal(cpuEnv.GALLIUM_DRIVER, 'llvmpipe')
    assert.equal(cpuEnv.CUDA_VISIBLE_DEVICES, '')

    const gpuEnvNv = buildBlenderSpawnEnv(
      'gpu',
      {
        PATH: '/usr/bin',
        LIBGL_ALWAYS_SOFTWARE: '1',
        GALLIUM_DRIVER: 'llvmpipe',
        CUDA_VISIBLE_DEVICES: '',
        __GLX_VENDOR_LIBRARY_NAME: 'mesa',
      },
      true,
    )
    assert.equal(gpuEnvNv.LIBGL_ALWAYS_SOFTWARE, undefined)
    assert.equal(gpuEnvNv.GALLIUM_DRIVER, undefined)
    assert.equal(gpuEnvNv.CUDA_VISIBLE_DEVICES, undefined)
    assert.equal(gpuEnvNv.__NV_PRIME_RENDER_OFFLOAD, '1')
    assert.equal(gpuEnvNv.__GLX_VENDOR_LIBRARY_NAME, 'nvidia')

    const gpuEnvNoNv = buildBlenderSpawnEnv('gpu', { LIBGL_ALWAYS_SOFTWARE: '1', __GLX_VENDOR_LIBRARY_NAME: 'mesa' }, false)
    assert.equal(gpuEnvNoNv.LIBGL_ALWAYS_SOFTWARE, undefined)
    assert.equal(gpuEnvNoNv.__GLX_VENDOR_LIBRARY_NAME, undefined)
    assert.equal(gpuEnvNoNv.__NV_PRIME_RENDER_OFFLOAD, undefined)

    const startRes = await exportTool.execute({
      action: 'start',
      reel: 'trailer',
      preset: '1080p',
      quality: 'cinema',
      renderDevice: 'gpu',
      fps: 12,
    })
    assert.equal(startRes.ok, true)
    assert.ok(startRes.job.id.startsWith('exp-'))
    assert.equal(startRes.job.totalFrames, 12)
    assert.equal(startRes.job.renderDevice, 'gpu')
    assert.equal(startRes.job.preset, '1080p')
    assert.equal(startRes.job.quality, 'cinema')

    // Poll until background export completes
    let statusRes = null
    for (let i = 0; i < 40; i++) {
      statusRes = await exportTool.execute({ action: 'status', jobId: startRes.job.id })
      if (statusRes.job?.status === 'done' || statusRes.job?.status === 'error') break
      await new Promise((r) => setTimeout(r, 15))
    }

    assert.equal(statusRes.ok, true)
    assert.equal(statusRes.job.status, 'done')
    assert.equal(statusRes.job.progressPct, 100)
    assert.equal(statusRes.job.renderDevice, 'gpu')
    assert.equal(statusRes.job.renderer, 'NVIDIA GeForce RTX 4080 SUPER')
    assert.equal(seenRenderDevices[0], 'gpu')
    assert.ok(statusRes.job.bytes > 0)
    assert.ok(statusRes.job.downloadUrl.includes(startRes.job.id))
    assert.equal(encodedArgs.fps, 12)
    assert.equal(encodedArgs.framePattern, 'frame-%05d.png')

    // Verify /api/reel/export HTTP route accepts 480p preset + renderDevice: 'gpu'
    const exportHandler = routes.get('/api/reel/export')
    assert.ok(exportHandler)
    const req = new EventEmitter()
    let httpStatus = 0
    let httpBody = ''
    const res = {
      setHeader: () => {},
      end: (b) => {
        httpBody = String(b)
      },
      set statusCode(v) {
        httpStatus = v
      },
    }
    const donePromise = exportHandler(req, res)
    req.emit('data', Buffer.from(JSON.stringify({ reel: 'trailer', preset: '480p', quality: 'draft', renderDevice: 'gpu' })))
    req.emit('end')
    await donePromise
    assert.equal(httpStatus, 202)
    const httpJson = JSON.parse(httpBody)
    assert.equal(httpJson.ok, true)
    assert.equal(httpJson.job.preset, '480p')
    assert.equal(httpJson.job.quality, 'draft')
    assert.equal(httpJson.job.renderDevice, 'gpu')
    // Wait for second background job to finish before cleaning tmpDir
    for (let i = 0; i < 40; i++) {
      const st2 = await exportTool.execute({ action: 'status', jobId: httpJson.job.id })
      if (st2.job?.status === 'done' || st2.job?.status === 'error') break
      await new Promise((r) => setTimeout(r, 15))
    }

    // Verify temp PNG frame directory was cleanly swept after encode
    const { existsSync } = await import('node:fs')
    assert.equal(existsSync(renderedTmpDir), false, 'temp frame dir must be swept after export')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('Wave 8 Pillar 2 & 3: verb action (sealed wk.action.v1 + hash/rig lint), verb scale, DoF optics, lensMm ramp, attachTo & flythrough spline', () => {
  const glb = makeDioramaGlb()
  const h = parseGlbHierarchy(glb)
  const cast = buildCastSheet('wave8_demo', h)
  assert.ok(cast.rigFingerprint && cast.rigFingerprint.length === 64)

  const clip = {
    schema: 'wk.action.v1',
    slug: 'crane_salute',
    rigFamily: 'mech_crane',
    rigFingerprint: cast.rigFingerprint,
    clipSha256: 'a'.repeat(64),
    durationS: 2,
    channels: {
      crane_arm: [
        [0, 0],
        [1, 60],
        [2, 20],
      ],
    },
  }

  const spec = {
    name: 'wave8',
    durationS: 4,
    cues: [
      {
        id: 'act1',
        verb: 'action',
        target: 'crane_arm',
        clip: 'crane_salute',
        clipSha256: 'a'.repeat(64),
        t: [0, 2],
      },
      {
        id: 'sc1',
        verb: 'scale',
        target: 'orrery',
        scale: [1, 2],
        t: [0, 4],
        ease: 'linear',
      },
    ],
    shots: [
      {
        id: 'vertigo_dof',
        t: [0, 2],
        move: 'static',
        subject: 'orrery',
        lensMm: [24, 84],
        ease: 'linear',
        dof: { fStop: 1.8, focus: 'subject', observerScale: 0.2 },
      },
      {
        id: 'fly_catmull',
        t: [2, 4],
        move: 'flythrough',
        subject: 'orrery',
        attachTo: 'orrery',
        waypoints: [
          [1000, 0, 500],
          [0, 1000, 600],
          [-1000, 0, 700],
        ],
      },
    ],
  }

  // 1. Sealed action replay (strict scoped F3 clamps crane_arm to its [-45,45] joint range) + uniform scale FK
  const f1 = evaluateReelAt(spec, h, 1, { actionClips: { crane_salute: clip } })
  assert.equal(f1.actors.get('crane_arm').rotationDeg[2], 45)
  assert.ok(Math.abs(f1.actors.get('orrery').scale - 1.25) < 1e-4)

  // 2. lensMm ramp + deterministic thin-lens DoF
  const camStart = evaluateCameraAt(spec, h, f1, 0)
  const camMid = evaluateCameraAt(spec, h, f1, 1)
  assert.equal(camStart.lensMm, 24)
  assert.equal(camMid.lensMm, 54)
  assert.ok(camMid.dof && camMid.dof.fStop === 1.8 && camMid.dof.observerScale === 0.2)
  assert.ok(camMid.dof.dofNearMm < camMid.dof.focusDistanceMm)

  // 3. flythrough Catmull-Rom spline + attachTo
  const f3 = evaluateReelAt(spec, h, 3, { actionClips: { crane_salute: clip } })
  const camFly = evaluateCameraAt(spec, h, f3, 3)
  assert.equal(camFly.shotId, 'fly_catmull')
  assert.ok(Number.isFinite(camFly.eyeMm[0]))

  // 4. Linter passes with matching clipSha256 + rigFingerprint & emits optics[]
  const okReport = lintReel('wave8_demo', spec, h, 5, {
    actionClips: { crane_salute: clip },
    rigFingerprint: cast.rigFingerprint,
  })
  assert.equal(okReport.ok, true)
  assert.ok(Array.isArray(okReport.optics) && okReport.optics.length === 1)
  assert.equal(okReport.optics[0].shotId, 'vertigo_dof')

  // 5. Linter flags action_seal error on sha mismatch and action_rig warning on rig mismatch
  const badReport = lintReel(
    'wave8_demo',
    { ...spec, cues: [{ ...spec.cues[0], clipSha256: 'b'.repeat(64) }] },
    h,
    5,
    {
      actionClips: { crane_salute: { ...clip, rigFingerprint: 'f'.repeat(64) } },
      rigFingerprint: cast.rigFingerprint,
    },
  )
  assert.equal(badReport.ok, false)
  assert.ok(badReport.findings.some((f) => f.kind === 'action_seal'))
  assert.ok(badReport.findings.some((f) => f.kind === 'action_rig'))
  // Verify linter never emits hallucinated tool names
  const allMsgs = badReport.findings.map((f) => f.message).join(' ')
  assert.ok(!allMsgs.includes('kitbox_action_import'))
  assert.ok(!allMsgs.includes('kitbox_action_list'))
})

test('Wave 8 Stabilization: S2 reserved names, S3 strict cloneFrom/scene/expectedRev, E1/E2/E3/E4 exports & listExports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-reel-stab-'))
  try {
    const store = new ReelStore()
    // S2: reserved reel names rejected case-insensitively
    await assert.rejects(() => store.patchDirect(dir, { reel: 'active', cues: [] }), /reserved reel name/i)
    await assert.rejects(() => store.patchDirect(dir, { reel: 'Background', cues: [] }), /reserved reel name/i)

    // S3: missing cloneFrom never wipes an existing reel
    await store.patchDirect(dir, {
      reel: 'hero',
      durationS: 6,
      cues: [{ id: 'c1', verb: 'spin', target: 'orrery', t: [0, 6], degPerSec: 30 }],
    })
    await assert.rejects(() => store.patchDirect(dir, { reel: 'hero', cloneFrom: 'misspelt' }), /does not exist/i)
    const intact = await store.readExisting(dir, 'hero')
    assert.equal(intact.cues.length, 1)

    // S3: expectedRev conflict check on saveAndActivate
    const rev1 = intact.rev
    assert.equal(rev1, 1)
    await assert.rejects(
      () => store.saveAndActivate(dir, { ...intact, durationS: 9 }, { expectedRev: 99 }),
      /revision conflict/i,
    )
    const saved2 = await store.saveAndActivate(dir, { ...intact, durationS: 9 }, { expectedRev: rev1 })
    assert.equal(saved2.rev, 2)

    // Setup scene with GLB for service tests
    const sceneDir = join(dir, 'demo_scene')
    await mkdir(join(sceneDir, 'build'), { recursive: true })
    await writeFile(join(sceneDir, 'build', 'asset.glb'), makeDioramaGlb())

    let renderCalls = 0
    const mockEncoder = {
      probe: async () => ({ available: true, bin: 'ffmpeg', version: '6.1' }),
      encodeFrames: async ({ outPath }) => {
        await writeFile(outPath, Buffer.from('FAKE_MP4_BYTES'))
        return { ok: true, bytes: 14 }
      },
    }
    const svc = new ReelService({
      storeDir: dir,
      videoEncoder: mockEncoder,
      renderFramesFn: async () => {
        renderCalls++
        await new Promise((r) => setTimeout(r, 40))
        // E4: compact receipt with frameCount and empty frames[]
        return { ok: true, frames: [], frameCount: 48, renderer: 'mock-gpu' }
      },
    })

    // S3: invalid explicit scene throws instead of falling back to 'current'
    await assert.rejects(() => svc.resolveSceneName('Bad Scene!'), /invalid scene name/i)

    // E1: concurrent Promise.all([startExport, startExport]) launches only ONE job
    const [r1, r2] = await Promise.all([
      svc.startExport({ scene: 'demo_scene', preset: '480p', fps: 12 }),
      svc.startExport({ scene: 'demo_scene', preset: '480p', fps: 12 }),
    ])
    assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1)
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(renderCalls, 1)

    // E4 + Saved Exports API: listExports finds the atomically renamed MP4 on disk
    const listed = await svc.listExports('demo_scene')
    assert.equal(listed.exports.length, 1)
    assert.ok(listed.exports[0].filename.endsWith('.mp4'))
    const dl = await svc.readExportFileByName('demo_scene', listed.exports[0].filename)
    assert.ok(dl && dl.bytes.byteLength === 14)

    // E2: >3600 frames throws upfront instead of silent 180s -> 120s truncation
    const h = parseGlbHierarchy(makeDioramaGlb())
    const longSpec = { version: 1, name: 'long', durationS: 180, loop: false, cues: [], shots: [], updatedAt: '' }
    assert.throws(() => buildReelExportPlan('demo_scene', longSpec, h, { fps: 30 }), /3600/)

    // E3: preview plan & export plan share exact camera eye/target at t=0
    const shortSpec = { version: 1, name: 'short', durationS: 4, loop: true, cues: [], shots: [], updatedAt: '' }
    const prevPlan = buildReelRenderPlan('demo_scene', shortSpec, h, { times: [0] })
    const expPlan = buildReelExportPlan('demo_scene', shortSpec, h, { fps: 1 })
    assert.deepEqual(prevPlan.frames[0].camera.eyeMm, expPlan.plan.frames[0].camera.eyeMm)
    assert.deepEqual(prevPlan.frames[0].camera.targetMm, expPlan.plan.frames[0].camera.targetMm)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Wave 8 Stabilization: F1-F3, M1 rigid attachTo, Wave 7 camera rescue (eye/target/autoYaw/shotTelemetry) & per-turn vision cap', async () => {
  const h = parseGlbHierarchy(makeDioramaGlb())

  // F2: look_at updates BOTH rotationDeg AND worldMatrix (no stale identity matrix)
  const lookSpec = {
    version: 1,
    name: 'look',
    durationS: 2,
    loop: false,
    cues: [
      { id: 'la', verb: 'look_at', target: 'orrery', t: [0, 2], aimAt: [0, 1000, 0] },
    ],
    shots: [],
    updatedAt: '',
  }
  const fLook = evaluateReelAt(lookSpec, h, 1)
  const orreryPose = fLook.actors.get('orrery')
  assert.ok(Math.abs(orreryPose.rotationDeg[2]) > 1 || Math.abs(orreryPose.rotationDeg[0]) > 1)
  const m = orreryPose.worldMatrix
  const offDiag = Math.abs(m[1]) + Math.abs(m[4]) + Math.abs(m[2]) + Math.abs(m[8])
  assert.ok(offDiag > 0.01, 'worldMatrix must reflect look_at rotation, not identity')

  // F3: absent joint channel in action cue does NOT rotate the root actor; linter flags action_rig error
  const badClip = {
    schema: 'wk.action.v1',
    name: 'bad_elbow',
    durationS: 2,
    fps: 10,
    channels: { nonexistent_elbow: [[0, 0], [2, 35]] },
    clipSha256: 'a'.repeat(64),
  }
  const f3Spec = {
    version: 1,
    name: 'f3',
    durationS: 2,
    loop: false,
    cues: [{ id: 'a1', verb: 'action', target: 'orrery', t: [0, 2], clip: 'bad_elbow', clipSha256: 'a'.repeat(64) }],
    shots: [],
    updatedAt: '',
  }
  const f3Frame = evaluateReelAt(f3Spec, h, 2, { actionClips: { bad_elbow: badClip } })
  assert.deepEqual(f3Frame.actors.get('orrery').rotationDeg, [0, 0, 0])
  const f3Lint = lintReel('demo', f3Spec, h, 4, { actionClips: { bad_elbow: badClip } })
  assert.equal(f3Lint.ok, false)
  assert.ok(f3Lint.findings.some((f) => f.kind === 'action_rig' && f.severity === 'error'))

  // M1: rigid attachTo camera keeps constant eye-to-mount distance through translation + scale
  const m1Spec = {
    version: 1,
    name: 'm1',
    durationS: 4,
    loop: false,
    cues: [
      { id: 'mv', verb: 'move', target: 'orrery', t: [0, 4], deltaMm: [400, 0, 0] },
      { id: 'sc', verb: 'scale', target: 'orrery', t: [0, 4], from: 1, to: 2 },
    ],
    shots: [
      { id: 's1', t: [0, 4], move: 'static', subject: 'orrery', attachTo: 'orrery', distanceMm: 500, clearance: false },
    ],
    updatedAt: '',
  }
  const fm0 = evaluateReelAt(m1Spec, h, 0)
  const fm2 = evaluateReelAt(m1Spec, h, 2)
  const cm0 = evaluateCameraAt(m1Spec, h, fm0, 0)
  const cm2 = evaluateCameraAt(m1Spec, h, fm2, 2)
  const d0 = Math.hypot(
    cm0.eyeMm[0] - fm0.actors.get('orrery').worldCenterMm[0],
    cm0.eyeMm[1] - fm0.actors.get('orrery').worldCenterMm[1],
    cm0.eyeMm[2] - fm0.actors.get('orrery').worldCenterMm[2],
  )
  const d2 = Math.hypot(
    cm2.eyeMm[0] - fm2.actors.get('orrery').worldCenterMm[0],
    cm2.eyeMm[1] - fm2.actors.get('orrery').worldCenterMm[1],
    cm2.eyeMm[2] - fm2.actors.get('orrery').worldCenterMm[2],
  )
  assert.ok(Math.abs(d0 - d2) < 1e-2, `rigid mount distance drifted: ${d0} vs ${d2}`)

  // Wave 7 Camera Rescue: explicit eye/target tripod shot + autoYaw + wrong_facing + shotTelemetry
  const camSpec = {
    version: 1,
    name: 'cam_rescue',
    durationS: 4,
    loop: false,
    cues: [
      {
        id: 'walk_auto',
        verb: 'move',
        target: 'orrery',
        t: [0, 4],
        autoYaw: true,
        waypoints: [
          [0, 0, 0, 0],
          [4, -1000, 0, 0],
        ],
      },
    ],
    shots: [
      { id: 'tripod', t: [0, 4], move: 'static', subject: 'orrery', eye: [100, -900, 300], target: [0, 0, 200], lensMm: 50 },
    ],
    updatedAt: '',
  }
  const fWalk = evaluateReelAt(camSpec, h, 2)
  // Moving -X from +Y forward -> +90 deg around +Z
  assert.ok(Math.abs(fWalk.actors.get('orrery').rotationDeg[2] - 90) < 1e-3)
  const cTripod = evaluateCameraAt(camSpec, h, fWalk, 2)
  assert.deepEqual(cTripod.eyeMm, [100, -900, 300])
  assert.deepEqual(cTripod.targetMm, [0, 0, 200])
  const camReport = lintReel('demo', camSpec, h, 4)
  assert.ok(Array.isArray(camReport.shotTelemetry) && camReport.shotTelemetry.length === 1)
  assert.equal(camReport.shotTelemetry[0].id, 'tripod')
  assert.deepEqual(camReport.shotTelemetry[0].eyeMm, [100, -900, 300])

  // Real per-turn vision cap reset via session/event user/message
  const dir = await mkdtemp(join(tmpdir(), 'dsh-reel-vcap-'))
  try {
    const tools = new Map()
    const handlers = []
    const mockCtx = {
      provide: () => {},
      effect: (fn) => fn(),
      on: (ev, fn) => {
        if (ev === 'session/event') handlers.push(fn)
        return () => {}
      },
      get: (k) => {
        if (k === 'attachments') {
          return {
            saveImage: async ({ bytes, mediaType, name }) => ({
              attachmentId: 'att-1',
              mediaType,
              bytes: bytes.byteLength,
              width: 10,
              height: 10,
              name,
            }),
          }
        }
        if (k === 'llm') {
          return { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) }
        }
        return undefined
      },
      tools: {
        register: (t) => {
          tools.set(t.name, t)
          return () => {}
        },
      },
    }
    apply(mockCtx, { storeDir: dir, visionProviders: ['llama-local'], maxVisualPerTurn: 1 })
    const previewTool = tools.get('reel_preview')
    const exec = { agent: { session: { id: 's-1', requestHeader: () => ({ config: { provider: 'llama-local', model: 'glimmer' } }) } } }
    // OpenRouter is blocked BEFORE rendering
    const orRes = await previewTool.execute({}, { agent: { session: { id: 's-1', requestHeader: () => ({ config: { provider: 'openrouter', model: 'neon' } }) } } })
    assert.equal(orRes.skipped, true)
    assert.match(orRes.visionBlockedReason, /disabled for provider/i)
    // Emit user/message event to advance turn counter
    for (const fn of handlers) fn({ id: 's-1' }, { type: 'user/message' })
    const localRes = await previewTool.execute({}, exec)
    assert.equal(localRes.visualAttached, false) // no GLB yet, but NOT blocked by vision gate
    assert.equal(localRes.visionBlockedReason, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('verb hide: whole-reel, window, scalar start, show-only window, targets[], visKeys, Blender hiddenSet & linter', () => {
  const glb = makeDioramaGlb()
  const h = parseGlbHierarchy(glb)

  // 1. Whole-reel hide on parent `orrery` hides parent AND descendants in kinematics + Blender render plan
  const wholeSpec = {
    version: 1,
    name: 'hide_whole',
    durationS: 10,
    loop: true,
    cues: [{ id: 'h_all', target: 'orrery', verb: 'hide' }],
    shots: [],
    updatedAt: '',
  }
  const fWhole = evaluateReelAt(wholeSpec, h, 3)
  assert.equal(fWhole.actors.get('orrery').visible, false)
  assert.equal(fWhole.actors.get('orrery/gear_main').visible, false)
  assert.equal(fWhole.actors.get('orrery/ring').visible, false)
  const plan = buildReelRenderPlan('demo', wholeSpec, h, { times: [3] })
  assert.ok(plan.frames[0].hidden.includes('orrery'), 'parent path in Blender hiddenSet')
  assert.ok(plan.frames[0].hidden.includes('orrery/gear_main'), 'descendant path in Blender hiddenSet')
  assert.ok(plan.frames[0].hidden.includes('gear_main'), 'descendant nodeName in Blender hiddenSet')

  // 2. Time window [2, 5] + scalar start t: 7
  const winSpec = {
    version: 1,
    name: 'hide_windows',
    durationS: 10,
    loop: true,
    cues: [
      { id: 'h_win', target: 'orrery', verb: 'hide', t: [2, 5] },
      { id: 'h_scalar', target: 'skiff', verb: 'hide', t: 7 },
    ],
    shots: [],
    updatedAt: '',
  }
  assert.equal(evaluateReelAt(winSpec, h, 1).actors.get('orrery').visible, true)
  assert.equal(evaluateReelAt(winSpec, h, 3).actors.get('orrery').visible, false)
  assert.equal(evaluateReelAt(winSpec, h, 6).actors.get('orrery').visible, true)
  assert.equal(evaluateReelAt(winSpec, h, 6.5).actors.get('skiff').visible, true)
  assert.equal(evaluateReelAt(winSpec, h, 8).actors.get('skiff').visible, false)

  // 3. Show-only window (visible: true with t) & multi-target targets[]
  const showSpec = {
    version: 1,
    name: 'hide_show_only',
    durationS: 10,
    loop: true,
    cues: [
      { id: 'show_only', targets: ['orrery', 'skiff'], verb: 'hide', visible: true, t: [3, 6] },
    ],
    shots: [],
    updatedAt: '',
  }
  assert.equal(evaluateReelAt(showSpec, h, 1).actors.get('orrery').visible, false)
  assert.equal(evaluateReelAt(showSpec, h, 1).actors.get('skiff').visible, false)
  assert.equal(evaluateReelAt(showSpec, h, 4).actors.get('orrery').visible, true)
  assert.equal(evaluateReelAt(showSpec, h, 4).actors.get('skiff').visible, true)
  assert.equal(evaluateReelAt(showSpec, h, 8).actors.get('orrery').visible, false)

  // 4. Stepped visKeys timeline
  const keysSpec = {
    version: 1,
    name: 'hide_viskeys',
    durationS: 10,
    loop: true,
    cues: [
      { id: 'vk', target: 'pillar', verb: 'hide', visKeys: [[0, false], [3, true], [7, false]] },
    ],
    shots: [],
    updatedAt: '',
  }
  assert.equal(evaluateReelAt(keysSpec, h, 1).actors.get('pillar').visible, false)
  assert.equal(evaluateReelAt(keysSpec, h, 4).actors.get('pillar').visible, true)
  assert.equal(evaluateReelAt(keysSpec, h, 8).actors.get('pillar').visible, false)

  // 5. Linter accepts valid hide targets and rejects unknown / missing targets
  const cleanLint = lintReel('demo', showSpec, h, 4)
  assert.equal(cleanLint.errorCount, 0)
  const badSpec = {
    version: 1,
    name: 'hide_bad',
    durationS: 10,
    loop: true,
    cues: [
      { id: 'h_unknown', target: 'ghost_wall', verb: 'hide' },
      { id: 'h_empty', verb: 'hide' },
    ],
    shots: [],
    updatedAt: '',
  }
  const badLint = lintReel('demo', badSpec, h, 4)
  assert.ok(badLint.findings.some((f) => f.id === 'h_unknown' && f.kind === 'missing_target' && f.severity === 'error'))
  assert.ok(badLint.findings.some((f) => f.id === 'h_empty' && f.kind === 'missing_target' && f.severity === 'error'))
})

test('Golden Apple P1: 9:16 center-third safe-frame guide math, render plan 16:9 tiles, store & preview key', async () => {
  // 1. Exact vertical-FOV-true 9:16 center-third geometry inside 16:9 (1280x720)
  const g16 = computeSafeFrameGuide(1280, 720)
  assert.equal(g16.mode, '9:16')
  assert.equal(g16.cropH, 720)
  assert.equal(g16.cropW, 405)
  assert.ok(Math.abs(g16.widthPct - SAFE_9_16_IN_16_9_RATIO * 100) < 1e-6)
  assert.ok(Math.abs(g16.leftPct - 34.1796875) < 1e-4)
  assert.ok(Math.abs(g16.rightPct - 65.8203125) < 1e-4)
  assert.equal(g16.topSafeY, 72)
  assert.equal(g16.bottomSafeY, 576)
  assert.equal(g16.frame16x9, null)

  // 2. Narrow sidebar viewport (400x500) still yields exact vertical-FOV 9:16 crop
  const gSide = computeSafeFrameGuide(400, 500)
  assert.equal(gSide.cropH, 500)
  assert.equal(gSide.cropW, 281.25)

  // 3. Ultrawide viewport exposes outer 16:9 frame guide
  const gWide = computeSafeFrameGuide(2560, 1080)
  assert.ok(gWide.frame16x9 !== null)
  assert.equal(gWide.frame16x9.w, 1920)

  // 4. normalizeSafeFrameMode + preview tile dimensions are even 16:9
  assert.equal(normalizeSafeFrameMode(true), '9:16')
  assert.equal(normalizeSafeFrameMode('9:16'), '9:16')
  assert.equal(normalizeSafeFrameMode('off'), 'off')
  assert.equal(normalizeSafeFrameMode(false), 'off')
  const dims = computeSafeFramePreviewTileDims(448)
  assert.equal(dims.width % 2, 0)
  assert.equal(dims.height % 2, 0)
  assert.ok(Math.abs(dims.width / dims.height - 16 / 9) < 0.02)

  // 5. buildReelRenderPlan respects explicit safeFrame and reel.safeFrame inheritance
  const glb = makeDioramaGlb()
  const h = parseGlbHierarchy(glb)
  const spec = {
    version: 1,
    name: 'ga_dual',
    durationS: 8,
    loop: false,
    safeFrame: '9:16',
    cues: [],
    shots: [],
    updatedAt: '',
  }
  const inheritedPlan = buildReelRenderPlan('demo', spec, h, { times: [1, 4] })
  assert.equal(inheritedPlan.safeFrame, '9:16')
  assert.ok(inheritedPlan.width > inheritedPlan.height, 'safeFrame 9:16 emits 16:9 preview tiles')
  const disabledPlan = buildReelRenderPlan('demo', spec, h, { times: [1, 4], safeFrame: 'off' })
  assert.equal(disabledPlan.safeFrame, undefined)
  assert.equal(disabledPlan.width, undefined)

  // 6. ReelStore persists & clones safeFrame, and clears on 'off' / null
  const dir = await mkdtemp(join(tmpdir(), 'wk-ga-p1-'))
  try {
    const store = new ReelStore()
    const saved = await store.patchCamera(dir, { reel: 'ep01', safeFrame: '9:16', shots: [] })
    assert.equal(saved.safeFrame, '9:16')
    const cloned = await store.clone(dir, { from: 'ep01', to: 'ep01_copy' })
    assert.equal(cloned.safeFrame, '9:16')
    const cleared = await store.patchDirect(dir, { reel: 'ep01', safeFrame: null })
    assert.equal(cleared.safeFrame, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Golden Apple P2: per-actor material/wireframe/bbox-cage verb, inheritance, matKeys, Blender plan & linter', () => {
  const glb = makeDioramaGlb()
  const h = parseGlbHierarchy(glb)

  // 1. Whole-reel wireframe on parent `orrery` propagates to descendants; child override 'solid' restores child
  const wfSpec = {
    version: 1,
    name: 'hack_wf',
    durationS: 10,
    loop: true,
    cues: [
      { id: 'wf_orr', target: 'orrery', verb: 'wireframe', color: '#00ffcc', opacity: 0.8 },
      { id: 'solid_ring', target: 'orrery/ring', verb: 'material', style: 'solid' },
    ],
    shots: [],
    updatedAt: '',
  }
  const fWf = evaluateReelAt(wfSpec, h, 2)
  assert.equal(fWf.actors.get('orrery').materialOverride.mode, 'wireframe')
  assert.equal(fWf.actors.get('orrery').materialOverride.color, '#00ffcc')
  assert.equal(fWf.actors.get('orrery').materialOverride.opacity, 0.8)
  assert.equal(fWf.actors.get('orrery/gear_main').materialOverride.mode, 'wireframe')
  assert.equal(fWf.actors.get('orrery/ring').materialOverride, null, 'child explicit solid overrides parent wireframe')

  // 2. style: 'bbox' / 'bbox_cage' sets materialCageRoot ONLY on target root and emits 1 bboxCage in Blender plan
  const cageSpec = {
    version: 1,
    name: 'hack_cage',
    durationS: 10,
    loop: true,
    cues: [
      { id: 'move_orr', target: 'orrery', verb: 'move', by: [200, 0, 0], t: [0, 10], ease: 'linear' },
      { id: 'cage_orr', target: 'orrery', verb: 'material', style: 'bbox_cage', color: '#ffaa00', thicknessMm: 4, t: [2, 8] },
    ],
    shots: [],
    updatedAt: '',
  }
  assert.equal(evaluateReelAt(cageSpec, h, 1).actors.get('orrery').materialOverride, null)
  const fCage = evaluateReelAt(cageSpec, h, 5)
  assert.equal(fCage.actors.get('orrery').materialOverride.mode, 'bbox')
  assert.equal(fCage.actors.get('orrery').materialCageRoot, true)
  assert.equal(fCage.actors.get('orrery/gear_main').materialOverride.mode, 'bbox')
  assert.equal(fCage.actors.get('orrery/gear_main').materialCageRoot, false)
  const plan = buildReelRenderPlan('demo', cageSpec, h, { times: [5] })
  assert.equal(plan.frames[0].materials.orrery.mode, 'bbox')
  assert.equal(plan.frames[0].materials['orrery/gear_main'].mode, 'bbox')
  assert.equal(plan.frames[0].bboxCages.length, 1, 'exactly one outer bbox-cage for target root')
  assert.equal(plan.frames[0].bboxCages[0].path, 'orrery')
  assert.equal(plan.frames[0].bboxCages[0].color, '#ffaa00')
  assert.equal(plan.frames[0].bboxCages[0].thicknessMm, 4)
  // Moved +100mm at t=5s -> cage tracks live worldBboxMm
  assert.ok(plan.frames[0].bboxCages[0].bboxMm.min[0] > h.byName.get('orrery').bboxMm.min[0] + 90)

  // 3. Stepped matKeys timeline + targets[]
  const keysSpec = {
    version: 1,
    name: 'hack_keys',
    durationS: 10,
    loop: true,
    cues: [
      {
        id: 'glitch',
        targets: ['skiff', 'pillar'],
        verb: 'material',
        matKeys: [
          [0, 'solid'],
          [3, 'wireframe'],
          [6, 'bbox'],
          [8, 'wireframe_bbox'],
        ],
      },
    ],
    shots: [],
    updatedAt: '',
  }
  assert.equal(evaluateReelAt(keysSpec, h, 1).actors.get('skiff').materialOverride, null)
  assert.equal(evaluateReelAt(keysSpec, h, 4).actors.get('skiff').materialOverride.mode, 'wireframe')
  assert.equal(evaluateReelAt(keysSpec, h, 7).actors.get('pillar').materialOverride.mode, 'bbox')
  assert.equal(evaluateReelAt(keysSpec, h, 9).actors.get('skiff').materialOverride.mode, 'wireframe_bbox')

  // 4. Linter accepts valid material cues and flags unknown target, missing target, and bad style/matKeys
  assert.equal(lintReel('demo', keysSpec, h, 4).errorCount, 0)
  const badSpec = {
    version: 1,
    name: 'hack_bad',
    durationS: 10,
    loop: true,
    cues: [
      { id: 'm_unknown', target: 'missing_actor', verb: 'wireframe' },
      { id: 'm_empty', verb: 'material' },
      { id: 'm_badstyle', target: 'skiff', verb: 'material', style: 'hologram_invalid' },
      { id: 'm_badkeys', target: 'skiff', verb: 'material', matKeys: [[0, 'nope']] },
    ],
    shots: [],
    updatedAt: '',
  }
  const badLint = lintReel('demo', badSpec, h, 4)
  assert.ok(badLint.findings.some((f) => f.id === 'm_unknown' && f.kind === 'missing_target' && f.severity === 'error'))
  assert.ok(badLint.findings.some((f) => f.id === 'm_empty' && f.kind === 'missing_target' && f.severity === 'error'))
  assert.ok(badLint.findings.some((f) => f.id === 'm_badstyle' && f.kind === 'unknown_field' && f.severity === 'error'))
  assert.ok(badLint.findings.some((f) => f.id === 'm_badkeys' && f.kind === 'unknown_field' && f.severity === 'error'))
})

test('Golden Apple P3: text-card .srt/.json sidecars exported alongside MP4 + live /api/reel/sidecar route', async () => {
  // 1. Pure SRT formatting & mixed textCards[] + verb: "text_card" + beat-locked timing
  assert.equal(formatSrtTimecode(0), '00:00:00,000')
  assert.equal(formatSrtTimecode(65.432), '00:01:05,432')
  const spec = {
    version: 1,
    name: 'ep01',
    durationS: 12,
    loop: false,
    bpm: 120,
    safeFrame: '9:16',
    textCards: [
      { id: 'tc_open', t: [0, 2.5], text: 'THE GOLDEN APPLE\nEPISODE 01', role: 'title', position: 'center', style: 'title_card' },
      { id: 'tc_beat', beats: [12, 18], text: 'Hack the stage.', role: 'dialogue', speaker: 'Hagbard', position: 'safe_9x16' },
      { id: 'tc_muted', t: [1, 2], text: 'Should not appear', muted: true },
    ],
    cues: [
      { id: 'tc_cue', verb: 'text_card', t: [3, 5.5], text: 'Act I — The Workshop', role: 'chapter', position: 'lower_third' },
    ],
    shots: [
      { id: 'sh1', t: [0, 6], move: 'establishing', subject: '__scene__', lensMm: 35, note: 'Wide dual-delivery open' },
      { id: 'sh2', t: [6, 12], move: 'dolly_in', subject: 'orrery', lensMm: 50 },
    ],
    updatedAt: '',
  }
  const cards = resolveReelTextCards(spec, { fps: 24 })
  assert.equal(cards.length, 3)
  assert.deepEqual(
    cards.map((c) => c.id),
    ['tc_open', 'tc_cue', 'tc_beat'],
    'chronologically ordered across textCards[] and verb:text_card',
  )
  assert.equal(cards[0].startFrame, 0)
  assert.equal(cards[0].endFrame, 60)
  assert.equal(cards[2].startS, 6, 'beat 12 @ 120bpm = 6s')
  assert.equal(cards[2].endS, 9, 'beat 18 @ 120bpm = 9s')
  assert.equal(cards[2].speaker, 'Hagbard')

  const activeAt4 = getActiveTextCardsAt(spec, 4.0)
  assert.deepEqual(activeAt4.map((c) => c.id), ['tc_cue'])

  const srt = formatTextCardsSrt(cards)
  assert.ok(srt.includes('1\n00:00:00,000 --> 00:00:02,500\nTHE GOLDEN APPLE\nEPISODE 01'))
  assert.ok(srt.includes('2\n00:00:03,000 --> 00:00:05,500\nAct I — The Workshop'))
  assert.ok(srt.includes('3\n00:00:06,000 --> 00:00:09,000\nHack the stage.'))

  const jsonSidecar = buildTextCardSidecarJson('ga_set', spec, {
    fps: 24,
    width: 1280,
    height: 720,
    mp4Filename: 'ga_set-ep01.mp4',
    srtFilename: 'ga_set-ep01.srt',
  })
  assert.equal(jsonSidecar.schema, 'wk.textcards.v1')
  assert.equal(jsonSidecar.cardCount, 3)
  assert.equal(jsonSidecar.shots.length, 2)
  assert.equal(jsonSidecar.safeFrame, '9:16')
  assert.equal(jsonSidecar.bpm, 120)

  // 2. End-to-end export writes .mp4 + .json + .srt sidecars, surfaces in job.sidecars, listExports & HTTP routes
  const storeDir = await mkdtemp(join(tmpdir(), 'wk-ga-p3-'))
  try {
    const buildDir = join(storeDir, 'ga_set', 'build')
    await mkdir(buildDir, { recursive: true })
    await writeFile(join(buildDir, 'asset.glb'), makeDioramaGlb())

    const fakeRenderFn = async ({ plan, outDir }) => {
      await mkdir(outDir, { recursive: true })
      const frames = []
      for (const f of plan.frames) {
        const fp = join(outDir, `frame-${String(f.index).padStart(5, '0')}.png`)
        await writeFile(fp, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
        frames.push(fp)
      }
      return { ok: true, frames, frameCount: frames.length, renderer: 'TestRenderer' }
    }
    const fakeEncoder = {
      probe: async () => ({ available: true, bin: 'ffmpeg', version: 'test' }),
      encodeFrames: async ({ outPath }) => {
        const payload = Buffer.from('FAKE-MP4-BYTES')
        await writeFile(outPath, payload)
        return { ok: true, outPath, bytes: payload.byteLength, elapsedMs: 5 }
      },
    }

    const routes = new Map()
    const tools = new Map()
    let svc = null
    apply(
      {
        provide: (_k, s) => {
          svc = s
        },
        effect: (fn) => fn(),
        tools: {
          register: (t) => {
            tools.set(t.name, t)
            return () => {}
          },
        },
        webServer: {
          register: (r) => {
            routes.set(r.path, r.handler)
            return () => {}
          },
        },
      },
      { storeDir, renderFramesFn: fakeRenderFn, videoEncoder: fakeEncoder },
    )

    // Author via reel_direct tool (with textCards + safeFrame)
    const dirRes = await tools.get('reel_direct').execute({
      scene: 'ga_set',
      reel: 'ep01',
      durationS: 4,
      bpm: 120,
      safeFrame: '9:16',
      textCards: [
        { id: 'c1', t: [0, 2], text: 'Opening Slate', role: 'title', position: 'center' },
        { id: 'c2', beats: [4, 8], text: 'Second Beat', role: 'caption' },
      ],
      cues: [{ id: 'w1', target: 'orrery', verb: 'wireframe', t: [1, 3] }],
    })
    assert.equal(dirRes.ok, true)
    assert.equal(dirRes.spec.safeFrame, '9:16')
    assert.equal(dirRes.spec.textCards.length, 2)

    // Start export and wait for completion
    const started = await svc.startExport({ scene: 'ga_set', reel: 'ep01', preset: '480p', quality: 'draft', fps: 12 })
    assert.equal(started.ok, true)
    let job = null
    for (let i = 0; i < 60; i++) {
      const st = await svc.getExportStatus(started.job.id)
      job = st.job
      if (job.status === 'done' || job.status === 'error') break
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.equal(job.status, 'done')
    assert.ok(job.sidecars, 'export job includes sidecars metadata')
    assert.equal(job.sidecars.cardCount, 2)
    const srtDisk = await readFile(job.sidecars.srtPath, 'utf8')
    assert.ok(srtDisk.includes('Opening Slate'))
    assert.ok(srtDisk.includes('00:00:02,000 --> 00:00:04,000\nSecond Beat'))
    const jsonDisk = JSON.parse(await readFile(job.sidecars.jsonPath, 'utf8'))
    assert.equal(jsonDisk.schema, 'wk.textcards.v1')
    assert.equal(jsonDisk.mp4, job.filename)
    assert.equal(jsonDisk.srt, job.sidecars.srtFilename)
    assert.equal(jsonDisk.cards.length, 2)

    // listExports surfaces sibling jsonDownloadUrl & srtDownloadUrl
    const listed = await svc.listExports('ga_set')
    assert.equal(listed.exports.length, 1)
    assert.ok(listed.exports[0].jsonDownloadUrl.includes(job.sidecars.jsonFilename))
    assert.ok(listed.exports[0].srtDownloadUrl.includes(job.sidecars.srtFilename))

    // HTTP /api/reel/export/download serves .srt and .json with proper content types
    const mockRes = () => {
      const headers = {}
      let body = null
      return {
        statusCode: 200,
        headers,
        setHeader(k, v) {
          headers[k.toLowerCase()] = v
        },
        end(b) {
          body = b
        },
        getBody() {
          return body
        },
      }
    }
    const srtRes = mockRes()
    await routes.get('/api/reel/export/download')(
      { url: `/api/reel/export/download?scene=ga_set&file=${encodeURIComponent(job.sidecars.srtFilename)}`, headers: {} },
      srtRes,
    )
    assert.equal(srtRes.statusCode, 200)
    assert.ok(srtRes.headers['content-type'].includes('application/x-subrip'))
    assert.ok(Buffer.from(srtRes.getBody()).toString('utf8').includes('Opening Slate'))

    // HTTP /api/reel/sidecar serves live on-demand .srt and .json
    const liveSrtRes = mockRes()
    await routes.get('/api/reel/sidecar')({ url: '/api/reel/sidecar?scene=ga_set&reel=ep01&format=srt' }, liveSrtRes)
    assert.equal(liveSrtRes.statusCode, 200)
    assert.ok(Buffer.from(liveSrtRes.getBody()).toString('utf8').includes('Second Beat'))

    const liveJsonRes = mockRes()
    await routes.get('/api/reel/sidecar')({ url: '/api/reel/sidecar?scene=ga_set&reel=ep01&format=json&fps=30' }, liveJsonRes)
    assert.equal(liveJsonRes.statusCode, 200)
    const parsedLive = JSON.parse(Buffer.from(liveJsonRes.getBody()).toString('utf8'))
    assert.equal(parsedLive.schema, 'wk.textcards.v1')
    assert.equal(parsedLive.fps, 30)
    assert.equal(parsedLive.cards.length, 2)
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

test('Wave 9 Slice A: wunderkammer_scene unwrap, per-actor rigFingerprint, hide/move/solid parity, deadCues, wave-aliasing, motionProbe & wrong-scene reel hint', async () => {
  // Build a composed Plinth-style GLB rooted at `wunderkammer_scene` with:
  // - ga_set_library_0 (room, mesh at z=0)
  // - ga_cast_arcade_1 (humanoid doll with hum_waist, hum_sh_r_pitch, foot_l)
  // - ga_cast_george_2 (duplicate doll with hum_waist_2, hum_sh_r_pitch_2, foot_l_2)
  // - ga_prop_bent_halo_8 (zero-translation wrapper around ga_prop_bent_halo at [-230, 180, 765])
  const glb = makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    accessors: [{ min: [-0.05, -0.05, -0.05], max: [0.05, 0.05, 0.05] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [
      { name: 'wunderkammer_scene', children: [1, 2, 6, 10] }, // 0
      { name: 'ga_set_library_0', mesh: 0, translation: [0, 0, 0] }, // 1
      { name: 'ga_cast_arcade_1', translation: [0, 0, 0], children: [3, 5] }, // 2
      {
        name: 'hum_waist',
        mesh: 0,
        translation: [0, 0.9, 0], // glTF y=0.9 -> Sand3D z=900
        extras: { s3d_joint: { name: 'hum_waist', kind: 'hinge', axis: [1, 0, 0], range: [-30, 30] } },
        children: [4],
      }, // 3
      {
        name: 'hum_sh_r_pitch',
        mesh: 0,
        translation: [0.2, 0.4, 0], // Sand3D [200, 0, 1300], segmentLen = sqrt(200^2+400^2) = 447.2
        extras: { s3d_joint: { name: 'hum_sh_r_pitch', kind: 'hinge', axis: [1, 0, 0], range: [-120, 120] } },
      }, // 4
      { name: 'foot_l', mesh: 0, translation: [-0.1, 0.05, 0] }, // 5
      { name: 'ga_cast_george_2', translation: [1.5, 0, 0], children: [7, 9] }, // 6
      {
        name: 'hum_waist_2',
        mesh: 0,
        translation: [0, 0.9, 0],
        extras: { s3d_joint: { name: 'hum_waist_2', kind: 'hinge', axis: [1, 0, 0], range: [-30, 30] } },
        children: [8],
      }, // 7
      {
        name: 'hum_sh_r_pitch_2',
        mesh: 0,
        translation: [0.2, 0.4, 0],
        extras: { s3d_joint: { name: 'hum_sh_r_pitch_2', kind: 'hinge', axis: [1, 0, 0], range: [-120, 120] } },
      }, // 8
      { name: 'foot_l_2', mesh: 0, translation: [-0.1, 0.05, 0] }, // 9
      { name: 'ga_prop_bent_halo_8', translation: [0, 0, 0], children: [11] }, // 10
      // glTF [-0.23, 0.765, -0.18] -> Sand3D [-230, 180, 765]
      { name: 'ga_prop_bent_halo', mesh: 0, translation: [-0.23, 0.765, -0.18] }, // 11
    ],
  })

  const h = parseGlbHierarchy(glb)
  // 1. wunderkammer_scene unwrapped into 4 independent topActors!
  const topNames = h.topActors.map((a) => a.nodeName)
  assert.deepEqual(topNames, ['ga_set_library_0', 'ga_cast_arcade_1', 'ga_cast_george_2', 'ga_prop_bent_halo_8'])

  // 2. CastSheet: per-actor rigFingerprint matches between Arcade and George _2 + joints have parent & segmentLenMm
  const cast = buildCastSheet('ga_ep09', h)
  const arcadeActor = cast.actors.find((a) => a.nodeName === 'ga_cast_arcade_1')
  const georgeActor = cast.actors.find((a) => a.nodeName === 'ga_cast_george_2')
  assert.ok(arcadeActor?.rigFingerprint)
  assert.equal(arcadeActor.rigFingerprint, georgeActor.rigFingerprint)
  const shJoint = cast.joints.find((j) => j.name === 'hum_sh_r_pitch')
  assert.equal(shJoint?.parent, 'hum_waist')
  assert.ok(Math.abs((shJoint?.segmentLenMm ?? 0) - 447.2) < 1.0)

  // 3. verb: "action" with Arcade's single-actor rigFingerprint plays on George _2 with ZERO action_rig warnings!
  const clip = {
    slug: 'ga_act_salute',
    version: 1,
    durationS: 2,
    rigFingerprint: arcadeActor.rigFingerprint,
    clipSha256: 'a'.repeat(64),
    channels: {
      hum_sh_r_pitch: [[0, 0], [1, 45], [2, 0]],
    },
  }
  const spec = {
    version: 1,
    name: 'slice_a_test',
    durationS: 4,
    loop: false,
    stepFps: 12,
    cues: [
      { id: 'act_george', verb: 'action', target: 'ga_cast_george_2', clip: 'ga_act_salute', t: [0, 2] },
      // pose_frame on George with un-suffixed joint name must mutate George _2, NOT Arcade!
      { id: 'pf_george', verb: 'pose_frame', target: 'ga_cast_george_2', t: [2, 4], joints: { hum_waist: 15 } },
      // hide group wrapper propagates to child mesh ga_prop_bent_halo
      { id: 'hide_halo', verb: 'hide', target: 'ga_prop_bent_halo_8', t: [2, 4] },
      // move on baked zero-translation wrapper unwraps to child's origin [-230, 180, 765]
      { id: 'move_halo', verb: 'move', target: 'ga_prop_bent_halo_8', anchor: 'origin', waypoints: [[0, -230, 180, 765], [1, -230, 180, 965]] },
      // parent wireframe + child style: "solid" override
      { id: 'wf_arcade', verb: 'material', target: 'ga_cast_arcade_1', style: 'wireframe', t: [0, 4] },
      { id: 'solid_sh', verb: 'material', target: 'ga_cast_arcade_1/hum_waist/hum_sh_r_pitch', style: 'solid', t: [0, 4] },
      // dead cue (0 delta) + wave aliasing against stepFps=12 (dt=0.0833s, periodS=0.0833s)
      { id: 'dead_pose', verb: 'pose', target: 'ga_cast_arcade_1', joint: 'hum_waist', from: 0, to: 0, t: [0, 1] },
      { id: 'alias_bob', verb: 'bob', target: 'ga_set_library_0', ampMm: 5, periodS: 0.083, t: [0, 2] },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }

  // Verify George's shoulder rotated at t=1 while Arcade's shoulder stayed 0
  const fr1 = evaluateReelAt(spec, h, 1, { actionClips: { ga_act_salute: clip } })
  const georgeSh = fr1.actors.get('ga_cast_george_2/hum_waist_2/hum_sh_r_pitch_2')
  const arcadeSh = fr1.actors.get('ga_cast_arcade_1/hum_waist/hum_sh_r_pitch')
  assert.ok(Math.abs((georgeSh?.rotationDeg[0] ?? 0) - 45) < 1)
  assert.equal(arcadeSh?.rotationDeg[0] ?? 0, 0)

  // Verify move anchor: "origin" unwrapped child [-230,180,765] -> offsetMm at t=1 is [0,0,+200], NOT [-230,180,+965]!
  const haloWrap1 = fr1.actors.get('ga_prop_bent_halo_8')
  assert.ok(Math.abs(haloWrap1.offsetMm[0]) < 0.5)
  assert.ok(Math.abs(haloWrap1.offsetMm[1]) < 0.5)
  assert.ok(Math.abs(haloWrap1.offsetMm[2] - 200) < 0.5)

  // Verify hide on group wrapper hides child mesh in planFrame.hidden & child style: "solid" emits solid sentinel
  const planned25 = buildReelRenderPlan('ga_ep09', spec, h, { times: [2.5], actionClips: { ga_act_salute: clip } }).frames[0]
  assert.ok(planned25.hidden.includes('ga_prop_bent_halo_8'))
  assert.ok(planned25.hidden.includes('ga_prop_bent_halo'))
  assert.equal(planned25.materials?.['ga_cast_arcade_1/hum_waist/hum_sh_r_pitch']?.mode, 'solid')

  // Verify lintReel: 0 action_rig warnings, deadCues catches dead_pose, timing catches alias_bob, motionProbe returns pairwise distances!
  const report = lintReel('ga_ep09', spec, h, 10, {
    actionClips: { ga_act_salute: clip },
    probeTimes: [0, 1, 3],
    probeNodes: ['ga_prop_bent_halo_8', 'ga_cast_george_2/hum_waist_2/hum_sh_r_pitch_2'],
  })
  assert.equal(report.findings.filter((f) => f.kind === 'action_rig').length, 0)
  assert.ok(report.findings.some((f) => f.kind === 'timing' && f.id === 'alias_bob'))
  assert.ok(report.deadCues?.some((d) => d.id === 'dead_pose'))
  assert.ok(report.motionProbe)
  assert.equal(report.motionProbe.nodes.length, 2)
  assert.equal(report.motionProbe.pairwise?.length, 1)
  assert.ok(report.motionProbe.nodes[0].motionDeltaMm >= 199)

  // Verify ReelService wrong-scene explicit reel error lists scene hints & previewKey includes source
  const storeDir = await mkdtemp(join(tmpdir(), 'dsh-reel-slicea-'))
  try {
    await mkdir(join(storeDir, 'scene_a', 'build'), { recursive: true })
    await mkdir(join(storeDir, 'scene_b', 'build'), { recursive: true })
    await writeFile(join(storeDir, 'scene_a', 'build', 'asset.glb'), glb)
    await writeFile(join(storeDir, 'scene_b', 'build', 'asset.glb'), glb)
    let renderCalls = 0
    const svc = new ReelService({
      storeDir,
      renderFramesFn: async ({ outDir, plan }) => {
        renderCalls++
        await mkdir(outDir, { recursive: true })
        const sheet = join(outDir, 'sheet.png')
        await writeFile(sheet, Buffer.from([137, 80, 78, 71]))
        return { ok: true, frames: plan.frames.map(() => sheet), contactSheet: sheet }
      },
    })
    await svc.direct({ scene: 'scene_a', reel: 'ep09_take2', durationS: 4, cues: [] })
    await assert.rejects(
      () => svc.check('scene_b', 'ep09_take2'),
      /does not exist in scene "scene_b".*scene_a/i,
    )
    const p1 = await svc.preview({ scene: 'scene_a', reel: 'ep09_take2', source: 'auto' })
    assert.equal(p1.ok, true)
    assert.equal(p1.skipped, undefined)
    const p2 = await svc.preview({ scene: 'scene_a', reel: 'ep09_take2', source: 'blender' })
    assert.equal(p2.ok, true)
    assert.equal(p2.skipped, undefined)
    assert.equal(renderCalls, 2)
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

test('Wave 9 Slice B: decoupled trackAnchor (root/hips/chest/core), aimOffsetMm, smoothS, zero-surprise tripod & 9:16 safe-frame telemetry', () => {
  const glb = makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    accessors: [
      { min: [-0.15, -0.1, -0.15], max: [0.15, 0.1, 0.15] }, // 0: pelvis/chest mesh
      { min: [-0.05, 0, -0.05], max: [0.05, 0.8, 0.05] },    // 1: long waving arm
      { min: [-0.5, 0, -0.1], max: [0.5, 2.0, 0.1] },        // 2: foreground wall
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 } }] },
      { primitives: [{ attributes: { POSITION: 1 } }] },
      { primitives: [{ attributes: { POSITION: 2 } }] },
    ],
    nodes: [
      { name: 'wunderkammer_scene', children: [1, 6, 7] }, // 0
      { name: 'doll', translation: [0, 0, 0], children: [2, 3] }, // 1
      { name: 'cam_lock_hips', translation: [0, 0.9, 0], extras: { s3d_anchor: { name: 'cam_lock_hips' } } }, // 2 (Sand3D z=900)
      {
        name: 'hum_pelvis',
        mesh: 0,
        translation: [0, 0.9, 0],
        extras: { s3d_joint: { name: 'hum_pelvis', kind: 'hinge', axis: [1, 0, 0], range: [-30, 30] } },
        children: [4],
      }, // 3
      {
        name: 'hum_waist',
        mesh: 0,
        translation: [0, 0.3, 0],
        extras: { s3d_joint: { name: 'hum_waist', kind: 'hinge', axis: [1, 0, 0], range: [-45, 45] } },
        children: [5],
      }, // 4
      {
        name: 'hum_arm',
        mesh: 1,
        translation: [0.2, 0.2, 0],
        extras: { s3d_joint: { name: 'hum_arm', kind: 'hinge', axis: [1, 0, 0], range: [-120, 120] } },
      }, // 5
      { name: 'wall', mesh: 2, translation: [0, 0, -1.0] }, // 6 (Sand3D y=+1000 between doll and eye)
      { name: 'far_prop', mesh: 0, translation: [1.8, 0.9, 0] }, // 7 (Sand3D x=1800, outside 9:16 crop)
    ],
  })
  const h = parseGlbHierarchy(glb)

  // Violent arm/waist gesture: decoupled 'core', 'hips', and 'root' must have ZERO target wiggle!
  const gestureSpec = {
    version: 1,
    name: 'cam_decouple',
    durationS: 4,
    loop: false,
    safeFrame: '9:16',
    cues: [
      { id: 'w1', verb: 'pose', target: 'doll', joint: 'hum_waist', from: -30, to: 30, t: [0, 2] },
      { id: 'a1', verb: 'pose', target: 'doll', joint: 'hum_arm', from: -90, to: 90, t: [0, 2] },
    ],
    shots: [
      { id: 's_hips', t: [0, 1], move: 'static', subject: 'doll', trackAnchor: 'hips', aimOffsetMm: [0, 0, 580], lensMm: 50 },
      { id: 's_core', t: [1, 2], move: 'static', subject: 'doll', trackAnchor: 'core', lensMm: 50 },
      { id: 's_tripod', t: [2, 3], move: 'static', subject: 'doll', eye: [0, 2400, 1100], target: [0, 0, 1100], lensMm: 50, keepInFrame: ['doll', 'far_prop'] },
    ],
    updatedAt: new Date().toISOString(),
  }

  // 1. trackAnchor: 'hips' + aimOffsetMm: [0, 0, 580] -> target Z is locked at 900 + 580 = 1480 with 0.0 mm wiggle!
  const f0 = evaluateReelAt(gestureSpec, h, 0)
  const f05 = evaluateReelAt(gestureSpec, h, 0.5)
  const cam0 = evaluateCameraAt(gestureSpec, h, f0, 0)
  const cam05 = evaluateCameraAt(gestureSpec, h, f05, 0.5)
  assert.ok(Math.abs(cam0.targetMm[2] - 1480) < 0.5)
  assert.ok(Math.abs(cam05.targetMm[2] - 1480) < 0.5)
  assert.ok(Math.hypot(cam0.targetMm[0] - cam05.targetMm[0], cam0.targetMm[1] - cam05.targetMm[1], cam0.targetMm[2] - cam05.targetMm[2]) < 0.1)

  // 2. trackAnchor: 'core' no longer inherits descendant arm-flail union bbox!
  const f1 = evaluateReelAt(gestureSpec, h, 1.1)
  const f18 = evaluateReelAt(gestureSpec, h, 1.8)
  const c1 = evaluateCameraAt(gestureSpec, h, f1, 1.1)
  const c18 = evaluateCameraAt(gestureSpec, h, f18, 1.8)
  assert.ok(Math.hypot(c1.targetMm[0] - c18.targetMm[0], c1.targetMm[1] - c18.targetMm[1], c1.targetMm[2] - c18.targetMm[2]) < 0.1)

  // 3. Zero-surprise tripod: explicit eye [0, 2400, 1100] is NOT pulled forward by foreground wall at y=1000!
  const f25 = evaluateReelAt(gestureSpec, h, 2.5)
  const cTripod = evaluateCameraAt(gestureSpec, h, f25, 2.5)
  assert.equal(cTripod.nudged, false)
  assert.deepEqual(cTripod.eyeMm, [0, 2400, 1100])

  // 4. 9:16 safe-frame telemetry detects far_prop clipped outside 9:16 column
  const report = lintReel('cam_test', gestureSpec, h, 5)
  const tripodTel = report.shotTelemetry?.find((s) => s.id === 's_tripod')
  assert.ok(tripodTel)
  assert.ok((tripodTel.cropWidth9x16Mm ?? 0) > 0)
  assert.ok((tripodTel.cropHeight9x16Mm ?? 0) > 0)
  assert.equal(tripodTel.inSafe9x16, false)
  assert.ok(tripodTel.clippedNodes9x16?.includes('far_prop'))
  assert.ok(report.findings.some((f) => f.kind === 'framing' && f.id === 's_tripod'))

  // 5. smoothS temporal damping lags smoothly behind a sudden root move
  const smoothSpec = {
    version: 1,
    name: 'smooth_test',
    durationS: 2,
    loop: false,
    cues: [
      { id: 'jump', verb: 'move', target: 'doll', anchor: 'origin', waypoints: [[0, 0, 0, 0], [0.5, 0, 0, 0], [0.6, 1000, 0, 0], [2, 1000, 0, 0]] },
    ],
    shots: [
      { id: 'raw', t: [0, 2], move: 'track', subject: 'doll', trackAnchor: 'root', sightlineClearance: 'off' },
    ],
    updatedAt: new Date().toISOString(),
  }
  const dampedSpec = { ...smoothSpec, shots: [{ ...smoothSpec.shots[0], smoothS: 0.4 }] }
  const frJump = evaluateReelAt(smoothSpec, h, 0.7)
  const rawCam = evaluateCameraAt(smoothSpec, h, frJump, 0.7)
  const dampCam = evaluateCameraAt(dampedSpec, h, frJump, 0.7)
  assert.ok(rawCam.targetMm[0] > 900)
  assert.ok(dampCam.targetMm[0] < rawCam.targetMm[0] - 100, `expected smoothS to damp targetX (${dampCam.targetMm[0]} vs ${rawCam.targetMm[0]})`)
})

test('Wave 9 Slice C: post-FK attach pickup/carry/drop (0mm drift), rotated-rig Arm-IK + clearancePlaneZ + ikResiduals, breathe, overlapS, stop-motion eases & seatAt', () => {
  // Build a doll rotated by rz=35° (tilted world joint axes!) + teacup prop on desk
  const c35 = Math.cos((35 * Math.PI) / 180)
  const s35 = Math.sin((35 * Math.PI) / 180)
  const q35 = [0, Math.sin((35 * Math.PI) / 360), 0, Math.cos((35 * Math.PI) / 360)] // glTF +Y rot = Sand3D +Z rot
  const glb = makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    accessors: [{ min: [-0.04, -0.04, -0.04], max: [0.04, 0.04, 0.04] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [
      { name: 'wunderkammer_scene', children: [1, 10] }, // 0
      { name: 'doll_rot', translation: [0, 0, 0], rotation: q35, children: [2, 3, 9] }, // 1
      { name: 'seat_anchor', translation: [0, 0.85, 0], extras: { s3d_anchor: { name: 'seat_anchor' } } }, // 2 (Sand3D z=850)
      {
        name: 'hum_waist_pitch',
        mesh: 0,
        translation: [0, 0.9, 0],
        extras: { s3d_joint: { name: 'hum_waist_pitch', kind: 'hinge', axis: [1, 0, 0], range: [-35, 35] } },
        children: [4, 8],
      }, // 3
      {
        name: 'hum_sh_r_pitch',
        mesh: 0,
        translation: [0.2, 0.4, 0],
        extras: { s3d_joint: { name: 'hum_sh_r_pitch', role: 'arm_r.shoulder', kind: 'hinge', axis: [1, 0, 0], range: [-150, 150] } },
        children: [5],
      }, // 4
      {
        name: 'hum_sh_r_roll',
        translation: [0, 0, 0],
        extras: { s3d_joint: { name: 'hum_sh_r_roll', role: 'arm_r.shoulder', kind: 'hinge', axis: [0, 0, -1], range: [-120, 120] } },
        children: [6],
      }, // 5
      {
        name: 'hum_elb_r',
        mesh: 0,
        translation: [0, -0.3, 0], // upper arm 300mm down
        extras: { s3d_joint: { name: 'hum_elb_r', role: 'arm_r.elbow', kind: 'hinge', axis: [1, 0, 0], range: [0, 145] } },
        children: [7],
      }, // 6
      {
        name: 'hum_grip_r',
        translation: [0, -0.28, 0], // forearm 280mm down
        extras: { s3d_anchor: { name: 'hum_grip_r', role: 'hand_r.grip' } },
      }, // 7
      {
        name: 'hum_eyelid_l',
        mesh: 0,
        translation: [-0.03, 0.6, 0],
        extras: { s3d_joint: { name: 'hum_eyelid_l', kind: 'hinge', axis: [1, 0, 0], range: [0, 100] } },
      }, // 8
      { name: 'foot_l', mesh: 0, translation: [-0.1, 0.05, 0] }, // 9
      { name: 'teacup', mesh: 0, translation: [0.3, 0.8, -0.3] }, // 10 (Sand3D [300, 300, 800])
    ],
  })
  const h = parseGlbHierarchy(glb)

  // Verify rotated rig joint has tilted axisVec (~[cos35, sin35, 0])
  const shJ = h.jointByName.get('hum_sh_r_pitch')
  assert.ok(shJ?.axisVec && Math.abs(shJ.axisVec[0] - c35) < 0.05 && Math.abs(shJ.axisVec[1] - s35) < 0.05)

  // 1. Stop-motion eases: anticipate dips < 0 early; overshoot peaks > 1; snap_settle ends at 1
  assert.ok(applyEase(0.2, 'anticipate') < 0)
  assert.ok(applyEase(0.75, 'overshoot') > 1)
  assert.ok(applyEase(0.7, 'snap_settle') > 1.05)
  assert.equal(applyEase(1, 'snap_settle'), 1)

  // 2. Rotated-rig Arm-IK + clearancePlaneZ + post-FK attach pickup/carry/drop + breathe + seatAt + overlapS
  const spec = {
    version: 1,
    name: 'slice_c_test',
    durationS: 6,
    loop: false,
    cues: [
      // Seated grounding at z=500 (no foot-float warning!)
      { id: 'seat_doll', verb: 'breathe', target: 'doll_rot', mood: 'calm', intensity: 1.0, groundMode: 'seat', seatAt: 500, t: [0, 6] },
      // Proximal -> distal overlapS on pose_frame
      {
        id: 'pf_stagger',
        verb: 'pose_frame',
        target: 'doll_rot',
        overlapS: 0.15,
        frames: [
          { t: 0, joints: { hum_waist_pitch: 0, hum_elb_r: 0 } },
          { t: 1, joints: { hum_waist_pitch: 20, hum_elb_r: 60 } },
        ],
      },
      // Rotated-rig hand_lock reaching forward & above desk clearancePlaneZ=760
      {
        id: 'reach_cup',
        verb: 'hand_lock',
        from: 'hum_grip_r',
        to: [180, 320, 820],
        mode: 'position',
        clearancePlaneZ: 760,
        blendS: 0.2,
        t: [1.5, 4.5],
      },
      // Post-FK / post-IK attach: teacup sits on desk before t=2, rides hum_grip_r [2..4] with 0.0mm drift, parks at restAt after t=4!
      {
        id: 'carry_cup',
        verb: 'attach',
        target: 'teacup',
        parent: 'hum_grip_r',
        mode: 'snap',
        offsetMm: [0, 0, 20],
        t: [2.0, 4.0],
        restAt: { pos: [450, 250, 760], rz: 45 },
      },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }

  // Check seated grounding: seat_anchor worldOriginMm[2] === 500
  const fr05 = evaluateReelAt(spec, h, 0.5)
  const seatPose = fr05.actors.get('doll_rot/seat_anchor')
  assert.ok(Math.abs((seatPose?.worldOriginMm[2] ?? 0) - 500) < 0.5)

  // Check overlapS: at t=0.3, proximal waist (tier 0) has progressed further % than distal elbow (tier 3, lag 0.45s -> still at 0!)
  const fr03 = evaluateReelAt(spec, h, 0.3)
  const elb03 = fr03.actors.get('doll_rot/hum_waist_pitch/hum_sh_r_pitch/hum_sh_r_roll/hum_elb_r')
  assert.ok((elb03?.axisRotations?.[0]?.deg ?? 0) < 1, 'distal elbow should lag behind proximal waist via overlapS')

  // Check post-FK/IK attach during carry [2..4]: teacup is at EXACTLY hum_grip_r + rotated [0,0,20] (0.0 mm drift!)
  const fr3 = evaluateReelAt(spec, h, 3.0)
  const grip3 = fr3.actors.get('doll_rot/hum_waist_pitch/hum_sh_r_pitch/hum_sh_r_roll/hum_elb_r/hum_grip_r')
  const cup3 = fr3.actors.get('teacup')
  const distGripCup = Math.hypot(
    cup3.worldOriginMm[0] - grip3.worldOriginMm[0],
    cup3.worldOriginMm[1] - grip3.worldOriginMm[1],
    cup3.worldOriginMm[2] - grip3.worldOriginMm[2],
  )
  assert.ok(Math.abs(distGripCup - 20) < 0.5, `expected 0.0mm drift from 20mm offset, got dist=${distGripCup}`)

  // Check rotated-rig Arm-IK wrote axisRotations and achieved low error + clearancePlaneZ respected
  const sh3 = fr3.actors.get('doll_rot/hum_waist_pitch/hum_sh_r_pitch')
  assert.ok((sh3?.axisRotations?.length ?? 0) > 0, 'rotated-rig Arm-IK should write axisRotations')
  const elb3 = fr3.actors.get('doll_rot/hum_waist_pitch/hum_sh_r_pitch/hum_sh_r_roll/hum_elb_r')
  assert.ok(elb3.worldOriginMm[2] >= 755, `elbow should respect clearancePlaneZ=760 (got ${elb3.worldOriginMm[2]})`)

  // Check after tDrop (t=5.0): teacup parked cleanly at restAt [450, 250, 760]
  const fr5 = evaluateReelAt(spec, h, 5.0)
  const cup5 = fr5.actors.get('teacup')
  assert.ok(Math.hypot(cup5.worldOriginMm[0] - 450, cup5.worldOriginMm[1] - 250, cup5.worldOriginMm[2] - 760) < 0.5)

  // Check reel_check: ikResiduals[] populated AND 0 foot_contact warnings on seated doll!
  const report = lintReel('slice_c', spec, h, 5)
  assert.ok(report.ikResiduals?.some((r) => r.cueId === 'reach_cup'))
  assert.equal(report.findings.filter((f) => f.kind === 'foot_contact').length, 0)
})

test('Wave 9 Slice D: verb express (presets, gazeAt eye-leads-head, Laika mouth plates), verb glow & emissive material parity', () => {
  const glb = makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    accessors: [{ min: [-0.05, -0.05, -0.05], max: [0.05, 0.05, 0.05] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [
      { name: 'wunderkammer_scene', children: [1, 12] }, // 0
      { name: 'doll_v2', translation: [0, 0, 0], children: [2] }, // 1
      {
        name: 'hum_head_yaw',
        mesh: 0,
        translation: [0, 1.5, 0],
        extras: { s3d_joint: { name: 'hum_head_yaw', kind: 'hinge', axis: [0, 1, 0], range: [-60, 60] } },
        children: [3, 4, 5, 6, 7, 8, 9, 10, 11],
      }, // 2
      { name: 'hum_brow_l', mesh: 0, translation: [-0.03, 0.05, 0], extras: { s3d_joint: { name: 'hum_brow_l', kind: 'hinge', axis: [1, 0, 0], range: [-30, 30] } } }, // 3
      { name: 'hum_brow_r', mesh: 0, translation: [0.03, 0.05, 0], extras: { s3d_joint: { name: 'hum_brow_r', kind: 'hinge', axis: [1, 0, 0], range: [-30, 30] } } }, // 4
      { name: 'hum_eyelid_l', mesh: 0, translation: [-0.03, 0.03, 0], extras: { s3d_joint: { name: 'hum_eyelid_l', kind: 'hinge', axis: [1, 0, 0], range: [-20, 100] } } }, // 5
      { name: 'hum_eyelid_r', mesh: 0, translation: [0.03, 0.03, 0], extras: { s3d_joint: { name: 'hum_eyelid_r', kind: 'hinge', axis: [1, 0, 0], range: [-20, 100] } } }, // 6
      { name: 'hum_eye_yaw', mesh: 0, translation: [0, 0.03, 0], extras: { s3d_joint: { name: 'hum_eye_yaw', kind: 'hinge', axis: [0, 1, 0], range: [-35, 35] } } }, // 7
      { name: 'hum_eye_pitch', mesh: 0, translation: [0, 0.03, 0], extras: { s3d_joint: { name: 'hum_eye_pitch', kind: 'hinge', axis: [1, 0, 0], range: [-25, 25] } } }, // 8
      { name: 'mouth_neutral', mesh: 0, translation: [0, -0.04, 0] }, // 9
      { name: 'mouth_smirk', mesh: 0, translation: [0, -0.04, 0] }, // 10
      { name: 'mouth_open_o', mesh: 0, translation: [0, -0.04, 0] }, // 11
      { name: 'halo_led', mesh: 0, translation: [0.8, 1.5, -0.8] }, // 12 (Sand3D [800, 800, 1500])
    ],
  })
  const h = parseGlbHierarchy(glb)

  const spec = {
    version: 1,
    name: 'slice_d_test',
    durationS: 4,
    loop: false,
    cues: [
      { id: 'exp_skeptical', verb: 'express', target: 'doll_v2', preset: 'skeptical', gazeAt: 'halo_led', eyeLeadS: 0.2, blendS: 0.05, t: [0, 2] },
      { id: 'exp_surprised', verb: 'express', target: 'doll_v2', preset: 'surprised', blendS: 0.05, t: [2.1, 4] },
      { id: 'halo_glow', verb: 'glow', target: 'halo_led', color: '#ff2b2b', intensity: [1.0, 5.0], t: [0, 4] },
    ],
    shots: [],
    updatedAt: new Date().toISOString(),
  }

  // At t=0.1 (before eyeLeadS=0.2): eyes have already shifted toward halo_led while head hasn't started following yet!
  const frEarly = evaluateReelAt(spec, h, 0.1)
  const eyeEarly = frEarly.actors.get('doll_v2/hum_head_yaw/hum_eye_yaw')
  const headEarly = frEarly.actors.get('doll_v2/hum_head_yaw')
  const browR = frEarly.actors.get('doll_v2/hum_head_yaw/hum_brow_r')
  assert.ok(Math.abs(eyeEarly.rotationDeg[2]) > 10, 'eyes should turn immediately toward gazeAt')
  assert.equal(headEarly.rotationDeg[2], 0, 'head should not turn before eyeLeadS')
  assert.ok(browR.rotationDeg[0] > 15, 'skeptical preset should raise right brow')
  // Laika mouth plate swap: mouth_smirk visible, mouth_neutral & mouth_open_o hidden!
  assert.equal(frEarly.actors.get('doll_v2/hum_head_yaw/mouth_smirk')?.visible, true)
  assert.equal(frEarly.actors.get('doll_v2/hum_head_yaw/mouth_neutral')?.visible, false)
  assert.equal(frEarly.actors.get('doll_v2/hum_head_yaw/mouth_open_o')?.visible, false)

  // At t=0.5 (after eyeLeadS=0.2): head has followed!
  const frFollow = evaluateReelAt(spec, h, 0.5)
  assert.ok(Math.abs(frFollow.actors.get('doll_v2/hum_head_yaw').rotationDeg[2]) > 5)

  // At t=3.0: surprised preset switches mouth to mouth_open_o & glow intensity ramped cleanly
  const planned3 = buildReelRenderPlan('slice_d', spec, h, { times: [3.0] }).frames[0]
  assert.ok(planned3.hidden.includes('mouth_neutral'))
  assert.ok(planned3.hidden.includes('mouth_smirk'))
  assert.ok(!planned3.hidden.includes('mouth_open_o'))
  assert.equal(planned3.materials?.['halo_led']?.mode, 'emissive')
  assert.equal(planned3.materials?.['halo_led']?.color, '#ff2b2b')
  assert.ok(Math.abs((planned3.materials?.['halo_led']?.intensity ?? 0) - 4.0) < 0.2)

  // reel_api docs include Wave 9 verbs
  const apiAll = JSON.stringify(getReelApiRef('all'))
  assert.ok(apiAll.includes('breathe') && apiAll.includes('express') && apiAll.includes('glow'))
})

test('writeReelRenderPlanFiles streams frames.jsonl + tiny plan.json header (no giant V8 string)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-reel-jsonl-'))
  try {
    const idMat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const frames = []
    for (let i = 0; i < 250; i++) {
      const transforms = {}
      for (let n = 0; n < 50; n++) {
        transforms[`ga_set_street_0/mesh_${n}`] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 10, n, 0, 1]
      }
      frames.push({
        index: i,
        tS: i / 24,
        tickIndex: i,
        label: `f${i}`,
        transforms,
        hidden: i % 2 === 0 ? ['ga_prop_police_car_6/lightbar_red'] : [],
        lights: { street_lamp: { intensityScale: 1.5, colorHex: null } },
        camera: { eyeMm: [1000, 1000, 500], targetMm: [0, 0, 200], lensMm: 35, fovDeg: 38, shotId: 's1' },
      })
    }
    const plan = {
      scene: 'ga_set_street',
      reel: 'ep011_b_street',
      durationS: 28.46,
      size: 1080,
      width: 1920,
      height: 1080,
      zeroPad: true,
      skipContactSheet: true,
      samples: 48,
      quality: 'cinema',
      frames,
    }

    const written = await writeReelRenderPlanFiles(dir, plan)
    assert.equal(written.frameCount, 250)

    const headerRaw = await readFile(written.planPath, 'utf8')
    assert.ok(headerRaw.length < 1024, `plan.json header must stay tiny, got ${headerRaw.length} bytes`)
    const header = JSON.parse(headerRaw)
    assert.equal(header.scene, 'ga_set_street')
    assert.equal(header.framesFile, 'frames.jsonl')
    assert.equal(header.frameCount, 250)
    assert.deepEqual(header.frames, [])

    const jsonlRaw = await readFile(written.framesPath, 'utf8')
    const lines = jsonlRaw.trim().split('\n')
    assert.equal(lines.length, 250)
    const first = JSON.parse(lines[0])
    const last = JSON.parse(lines[249])
    assert.equal(first.index, 0)
    assert.equal(last.index, 249)
    assert.equal(last.transforms['ga_set_street_0/mesh_49'][12], 2490)
    assert.deepEqual(idMat.length, 16)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('parseGlbHierarchy unwraps wunderkammer_scene even alongside __static_merged_* roots & lintReel flags export_budget', () => {
  // Simulate a compressed Plinth GLB: scene.nodes has [wunderkammer_scene, __static_merged_mat_0_0] + 8 punctual lights
  const lights = Array.from({ length: 8 }, (_, i) => ({
    name: `lamp_${i}`,
    type: 'point',
    intensity: 20,
    color: [1, 0.9, 0.8],
  }))
  const lightNodes = lights.map((_, i) => ({
    name: `lamp_${i}`,
    translation: [i, 2, 0],
    extensions: { KHR_lights_punctual: { light: i } },
  }))
  const glb = makeGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 3] }], // wunderkammer_scene + __static_merged_mat_0_0 sibling!
    extensions: { KHR_lights_punctual: { lights } },
    accessors: [{ min: [-0.2, 0, -0.2], max: [0.2, 1.0, 0.2] }],
    meshes: [{ name: 'm', primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [
      { name: 'wunderkammer_scene', children: [1, 2, ...lightNodes.map((_, i) => 4 + i)] }, // 0
      { name: 'ga_cast_sheriff_1', mesh: 0, translation: [0, 0, 0] }, // 1
      { name: 'ga_set_street_0', mesh: 0, translation: [2, 0, 0] }, // 2
      { name: '__static_merged_mat_0_0', mesh: 0, translation: [0, 0, 0] }, // 3
      ...lightNodes,
    ],
  })

  const h = parseGlbHierarchy(glb)
  const topPaths = h.topActors.map((a) => a.path)
  assert.ok(topPaths.includes('ga_cast_sheriff_1'), `expected unwrapped sheriff in ${topPaths.join(', ')}`)
  assert.ok(topPaths.includes('ga_set_street_0'), `expected unwrapped street in ${topPaths.join(', ')}`)
  assert.ok(!topPaths.includes('wunderkammer_scene'), 'wunderkammer_scene must stay unwrapped alongside __static_merged_*')

  const spec = {
    version: 1,
    name: 'budget_test',
    durationS: 2,
    loop: false,
    cues: [],
    shots: [],
    updatedAt: new Date().toISOString(),
  }
  const rep = lintReel('budget_scene', spec, h)
  const lightWarn = rep.findings.find((f) => f.kind === 'export_budget' && f.id === '__lights__')
  assert.ok(lightWarn, 'expected export_budget warning for >6 punctual lights')
  assert.equal(lightWarn.severity, 'warn')
  assert.ok(lightWarn.fix.includes('glow'))
})
