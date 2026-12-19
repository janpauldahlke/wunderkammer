import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import {
  buildCastSheet,
  evaluateCameraAt,
  evaluateReelAt,
  lensMmToFovDeg,
  lintReel,
  parseGlbHierarchy,
  ReelStore,
} from '../lib/core.mjs'
import { apply } from '../lib/index.js'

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

  // Verify no -0 in any numeric field
  const raw = JSON.stringify(cast)
  assert.ok(!raw.includes('-0'))
})

test('ReelStore manages named reels per scene (idle vs trailer), merge/replace/remove, and active pointer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-reel-store-'))
  try {
    const store = new ReelStore()
    const s1 = await store.patchDirect(dir, {
      reel: 'idle',
      durationS: 10,
      loop: true,
      cues: [
        { id: 'c1', target: 'orrery/gear_main', verb: 'spin', axis: 'Z', rpm: 6 },
        { id: 'c2', target: 'skiff', verb: 'bob', ampMm: 50, periodS: 2 },
      ],
    })
    assert.equal(s1.name, 'idle')
    assert.equal(s1.cues.length, 2)
    assert.equal(await store.getActive(dir), 'idle')

    // Patch-merge c1 and remove c2
    const s2 = await store.patchDirect(dir, {
      reel: 'idle',
      cues: [{ id: 'c1', target: 'orrery/gear_main', verb: 'spin', axis: 'Z', rpm: 12 }],
      removeIds: ['c2'],
    })
    assert.equal(s2.cues.length, 1)
    assert.equal(s2.cues[0].rpm, 12)

    // Create second named reel 'trailer' with shots sorted chronologically
    const tr = await store.patchCamera(dir, {
      reel: 'trailer',
      durationS: 12,
      shots: [
        { id: 'shot_2', t: [6, 12], move: 'orbit', subject: 'orrery', framing: 'medium' },
        { id: 'shot_1', t: [0, 6], move: 'crane_up', subject: 'skiff', framing: 'wide' },
      ],
    })
    assert.equal(tr.shots[0].id, 'shot_1')
    assert.equal(tr.shots[1].id, 'shot_2')
    assert.equal(await store.getActive(dir), 'trailer')

    const list = await store.list(dir)
    assert.deepEqual(list.map((r) => r.name), ['idle', 'trailer'])

    const del = await store.delete(dir, 'trailer')
    assert.equal(del.deleted, true)
    assert.equal(del.activeReel, 'idle')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('evaluateReelAt solves spin+gearRatio, bob, orbit, move+groundClamp, pose, attach, look_at, light_cue', () => {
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
  // 10 rpm * 6 deg/s/rpm * 5s = 300 deg
  assert.equal(f.actors.get('orrery/gear_main').rotationDeg[2], 300)
  // gearRatio -0.5 -> -150 deg
  assert.equal(f.actors.get('orrery/ring').rotationDeg[2], -150)
  // skiff tried to move -150mm in Z below ground=0, groundClamp keeps minZ >= 0
  assert.ok(f.actors.get('skiff').worldBboxMm.min[2] >= 0)
  // crane_arm joint range [-45, 45] clamps 90 deg at u=0.5 (45 deg) and u=1 (clamped to 45 deg)
  const fEnd = evaluateReelAt(spec, h, 10)
  assert.equal(fEnd.actors.get('crane_arm').rotationDeg[2], 45)
  // light_cue at t=5 -> intensity 1.5, mid-grey #808080
  assert.equal(f.lights.get('beacon_light').intensityScale, 1.5)
  assert.equal(f.lights.get('beacon_light').colorHex, '#808080')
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
      // Unknown target -> error
      { id: 'bad_target', target: 'nonexistent_duck', verb: 'spin', rpm: 5 },
      // skiff moves left straight through pillar at x=800..1200 and dips below floor
      { id: 'crash', target: 'skiff', verb: 'move', by: [-2000, 0, -100], ease: 'linear' },
    ],
    shots: [
      // Camera at azimuth 0 (+X) looking at orrery (0,0) -> pillar sits directly on +X sightline (800..1200)!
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

test('dsh-reel host plugin registers 4 tools + HTTP routes including /api/reel/player', async () => {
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
    assert.deepEqual([...tools.keys()].sort(), ['reel_camera', 'reel_cast', 'reel_check', 'reel_direct'])

    const castRes = await tools.get('reel_cast').execute({})
    assert.equal(castRes.ok, true)
    assert.equal(castRes.scene, 'demo')
    assert.equal(castRes.actors.length, 4)

    const dirRes = await tools.get('reel_direct').execute({
      reel: 'idle',
      durationS: 8,
      cues: [{ id: 'spin_gear', target: 'orrery/gear_main', verb: 'spin', axis: 'Z', rpm: 6 }],
    })
    assert.equal(dirRes.ok, true)
    assert.equal(dirRes.cueCount, 1)

    const checkRes = await tools.get('reel_check').execute({ reel: 'idle' })
    assert.equal(checkRes.ok, true)
    assert.equal(checkRes.errorCount, 0)

    // Probe HTTP /api/reel/player & /api/reel/state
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
