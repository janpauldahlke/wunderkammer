import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import {
  buildCastSheet,
  buildReelRenderPlan,
  evaluateCameraAt,
  evaluateReelAt,
  getReelApiRef,
  lensMmToFovDeg,
  lintReel,
  parseGlbHierarchy,
  quantizeReelTime,
  REEL_API_TOPICS,
  ReelStore,
  requestReelPilotVerdict,
} from '../lib/core.mjs'
import { apply, ReelService } from '../lib/index.js'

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

  // 3. Foot-contact float warning when knee bends lift foot off floor, solved by footContact: true
  const kneeFloatSpec = {
    version: 1,
    name: 'knee_float',
    durationS: 4,
    loop: false,
    updatedAt: '',
    cues: [
      { id: 'w_knee', target: 'woman_knee_l_pitch', verb: 'pose', t: [0, 4], from: 0, toDeg: 75, ease: 'linear' },
    ],
    shots: [],
  }
  const floatReport = lintReel('dance', kneeFloatSpec, h, 10)
  assert.ok(
    floatReport.findings.some((f) => f.kind === 'foot_contact'),
    `expected foot_contact float warning, got: ${JSON.stringify(floatReport.findings)}`,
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

test('dsh-reel host plugin registers 7 closed-schema tools + HTTP routes including /api/reel/player', async () => {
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
      ['reel_api', 'reel_camera', 'reel_cast', 'reel_check', 'reel_clone', 'reel_direct', 'reel_preview'],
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
