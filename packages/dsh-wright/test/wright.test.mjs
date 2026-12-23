import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const {
  HorizonStore,
  WrightStore,
  checkPostureLock,
  checkStoreShield,
  parseBeatInput,
  renderCompass,
  renderHorizonDelta,
} = await import(new URL('../lib/core.mjs', import.meta.url).href)
const hostMod = await import(new URL('../lib/index.js', import.meta.url).href)

const dirs = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function mockReq(method, url, body) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  queueMicrotask(() => {
    if (body !== undefined) {
      req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'))
    }
    req.emit('end')
  })
  return req
}

function mockRes() {
  const headers = {}
  let rawBody = ''
  return {
    statusCode: 0,
    headers,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v
    },
    end(b) {
      rawBody = b ? String(b) : ''
    },
    json() {
      return rawBody ? JSON.parse(rawBody) : null
    },
  }
}

test('store shield blocks direct writes into .dsh/{sprue,kitbox,plinth,wright}', () => {
  assert.ok(checkStoreShield('write', { file_path: '/home/u/.dsh/sprue/current/program.py' }))
  assert.ok(checkStoreShield('edit', { path: '.dsh/kitbox/index.json' }))
  assert.equal(checkStoreShield('write', { file_path: '/tmp/notes.md' }), null)
  assert.equal(checkStoreShield('read', { file_path: '.dsh/sprue/current/program.py' }), null)
})

test('WrightStore persists SceneBrief, enforces human lock, and keeps compass <= 560 chars', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wright-'))
  dirs.push(dir)
  const store = new WrightStore(dir)

  const b1 = await store.update({ goal: 'Build alpine harbor town', zones: ['pier', 'lighthouse'] }, 'auto')
  assert.equal(b1.rev, 1)
  assert.ok(renderCompass(b1).includes('Build alpine harbor town'))
  assert.ok(renderCompass(b1).length <= 560)

  await store.update({ mode: 'review', lockedBy: 'human' }, 'human')
  await assert.rejects(() => store.update({ mode: 'build' }, 'auto'), /pinned to "review"/)

  // Regisseur-pattern posture lock blocks mutating Studio tools while allowing inspect/read
  const lockedBrief = await store.read()
  assert.ok(checkPostureLock(lockedBrief, 'sprue_patch_part', {}))
  assert.ok(checkPostureLock(lockedBrief, 'plinth_compose', {}))
  assert.ok(checkPostureLock(lockedBrief, 'sprue_scene', { action: 'clear' }))
  assert.equal(checkPostureLock(lockedBrief, 'sprue_scene', { action: 'list' }), null)
  assert.equal(checkPostureLock(lockedBrief, 'sprue_inspect', {}), null)
  assert.ok(renderCompass(lockedBrief, 'cat_sit').includes('Scene: cat_sit'))
})

test('HorizonStore enforces <=3 next beats, [auto]/[dailies] gates, chat isolation & scene resume pointer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wright-horizon-'))
  dirs.push(dir)
  const hs = new HorizonStore(dir)

  // Parse gate tags
  assert.equal(parseBeatInput('[dailies] Review lighthouse silhouette').gate, 'dailies')
  assert.equal(parseBeatInput('[auto] Block out stone pier').gate, 'auto')
  assert.equal(parseBeatInput('Plain beat defaults to auto').gate, 'auto')

  // Reject > 3 next beats
  await assert.rejects(
    () => hs.plan('chat-A', { next: ['1', '2', '3', '4'], sceneId: 'harbor' }),
    /capped at 3/,
  )

  // Plan 3 beats on chat-A for scene "harbor"
  const p1 = await hs.plan('chat-A', {
    phase: 'blockout',
    next: ['[auto] Block out stone pier', '[dailies] Review harbor silhouette', '[auto] Add brass lanterns'],
    sceneId: 'harbor',
  })
  assert.equal(p1.next.length, 3)
  assert.equal(p1.next[1].gate, 'dailies')

  // Start without summary auto-pops next[0]
  const s1 = await hs.start('chat-A', { sceneId: 'harbor' })
  assert.equal(s1.inFlight?.summary, 'Block out stone pier')
  assert.equal(s1.next.length, 2)

  // Done on [auto] beat does NOT trigger awaitingHuman
  const d1 = await hs.done('chat-A', { verify: 'bbox grounded z=0', receipt: 'scene=harbor rev=4 parts=22', sceneId: 'harbor' })
  assert.equal(d1.handoffRequired, false)
  assert.equal(d1.horizon.awaitingHuman, null)
  assert.equal(d1.horizon.done[0].receipt, 'scene=harbor rev=4 parts=22')

  // Start [dailies] beat and complete it -> awaitingHuman gate engages
  await hs.start('chat-A', { sceneId: 'harbor' })
  const d2 = await hs.done('chat-A', { receipt: 'scene=harbor rev=7 parts=48', sceneId: 'harbor' })
  assert.equal(d2.handoffRequired, true)
  assert.equal(d2.horizon.awaitingHuman?.summary, 'Review harbor silhouette')

  // Starting next beat while dailies gate is active is blocked unless humanApproved or approveDailies()
  await assert.rejects(() => hs.start('chat-A', { sceneId: 'harbor' }), /dailies gate is active/)

  // Brand-new chat-B on the SAME scene starts clean (zero cross-chat bleed!), but sees scene resume pointer
  const chatBEmpty = await hs.read('chat-B')
  assert.equal(chatBEmpty.rev, 0)
  assert.equal(renderHorizonDelta(chatBEmpty, 'harbor'), '')
  const ptr = await hs.readSceneResume('harbor', 'chat-B')
  assert.ok(ptr)
  assert.equal(ptr.lastSessionId, 'chat-A')
  assert.equal(ptr.awaitingHuman, true)
  assert.equal(ptr.nextCount, 1)

  // Resume adopts unfinished beats into chat-B
  const adopted = await hs.resumeFromScene('chat-B', 'harbor')
  assert.ok(adopted)
  assert.equal(adopted.resumedFromSessionId, 'chat-A')
  assert.equal(adopted.horizon.next.length, 1)
  assert.equal(adopted.horizon.awaitingHuman?.summary, 'Review harbor silhouette')

  // Approve dailies + finish final beat -> scene resume pointer clears automatically
  await hs.approveDailies('chat-B', { note: 'Silhouette approved, proceed with lanterns', sceneId: 'harbor' })
  await hs.start('chat-B', { sceneId: 'harbor' })
  await hs.done('chat-B', { receipt: 'scene=harbor rev=9 parts=60', sceneId: 'harbor' })
  const ptrAfter = await hs.readSceneResume('harbor', 'chat-C')
  assert.equal(ptrAfter, null)
})

test('dsh-wright host registers wright_horizon, host receipts, KV-safe pre-step delta & HTTP routes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wright-host-'))
  dirs.push(dir)
  const tools = []
  const routes = new Map()
  let guardFn = null
  let promptCtxEntry = null
  let preStepHook = null
  const ctx = {
    provide: () => {},
    effect: (fn) => fn(),
    on: (ev, fn) => {
      if (ev === 'agent/pre-step') preStepHook = fn
      return () => {}
    },
    sprue: {
      modelId: 'harbor',
      state: async () => ({ activeScene: 'harbor', rev: 14, parts: [{ name: 'pier' }, { name: 'tower' }, { name: 'lamp' }] }),
    },
    reel: {
      state: async () => ({ reel: { name: 'trailer' }, lint: { issues: [{ severity: 'warning' }] } }),
    },
    tools: {
      register: (t) => { tools.push(t); return () => {} },
      guard: (fn) => { guardFn = fn; return () => {} },
    },
    systemPrompt: {
      context: (entry) => { promptCtxEntry = entry; return () => {} },
    },
    webServer: {
      register: (r) => { routes.set(r.path, r.handler); return () => {} },
    },
  }
  hostMod.apply(ctx, { storeDir: dir })
  assert.equal(tools.length, 3)
  assert.ok(guardFn)
  assert.ok(preStepHook)

  // DSH ToolGuard contract: undefined = allow, { reason: string } = deny, reads `arguments`.
  const denial = guardFn({ name: 'write', arguments: { file_path: '.dsh/sprue/current/program.py' } })
  assert.ok(denial && typeof denial.reason === 'string' && denial.reason.includes('store shield'))
  assert.equal(guardFn({ name: 'write', arguments: { file_path: 'README.md' } }), undefined)
  assert.equal(guardFn({ name: 'working_directory', arguments: {} }), undefined)

  // Compaction-proof SceneBrief compass registered on systemPrompt.context
  assert.ok(promptCtxEntry && promptCtxEntry.required === true && promptCtxEntry.interpolate === false)
  const briefTool = tools.find((t) => t.name === 'wright_brief')
  await briefTool.execute({
    goal: '15-asset gardening diorama',
    craftMode: 'russian-doll',
    hierarchy: ['scene -> observatory -> dome, orrery'],
    zones: ['potting', 'wildlife'],
  })
  const rendered = promptCtxEntry.text()
  assert.ok(rendered.includes('15-asset gardening diorama'))
  assert.ok(rendered.includes('Craft: russian-doll'))
  assert.ok(rendered.length <= 560)

  // wright_horizon tool + host-verified Clear-Station receipt
  const horizonTool = tools.find((t) => t.name === 'wright_horizon')
  const execA = { agent: { sessionId: 'sess-A' } }
  const execB = { agent: { sessionId: 'sess-B' } }

  await horizonTool.execute(
    { op: 'plan', phase: 'hero-craft', next: ['[dailies] Craft lighthouse tower', '[auto] Stage boats'] },
    execA,
  )
  await horizonTool.execute({ op: 'start' }, execA)

  // KV-cache-safe agent/pre-step: injects 1 message on change, 0 on steady-state, 0 on clean-slate sess-B
  const enter = async () => ({ kind: 'enter', messages: [{ role: 'user', content: 'hi' }] })
  const d1 = await preStepHook({ agent: { sessionId: 'sess-A' }, messages: [] }, enter)
  assert.equal(d1.messages.length, 2)
  assert.match(d1.messages[1].content[0].text, /\[WRIGHT · HORIZON\]/)
  assert.match(d1.messages[1].content[0].text, /Craft lighthouse tower/)

  const d2 = await preStepHook({ agent: { sessionId: 'sess-A' }, messages: [] }, enter)
  assert.equal(d2.messages.length, 1, 'steady-state turn must splice 0 messages')

  const dB = await preStepHook({ agent: { sessionId: 'sess-B' }, messages: [] }, enter)
  assert.equal(dB.messages.length, 1, 'clean-slate chat must receive 0 horizon messages')

  // Complete [dailies] beat -> auto-stamped receipt from sprue + reel peers
  const doneRes = await horizonTool.execute({ op: 'done', verify: 'lighthouse grounded' }, execA)
  assert.equal(doneRes.ok, true)
  assert.equal(doneRes.handoffRequired, true)
  assert.equal(doneRes.item.receipt, 'scene=harbor rev=14 parts=3 reel=trailer lintErr=0')

  // HTTP /api/wright/state?sessionId=sess-B sees sceneResume pointer from sess-A
  const stateHandler = routes.get('/api/wright/state')
  const resStateB = mockRes()
  await stateHandler(mockReq('GET', '/api/wright/state?sessionId=sess-B'), resStateB)
  const payloadB = resStateB.json()
  assert.equal(payloadB.horizon, null)
  assert.equal(payloadB.sceneResume.lastSessionId, 'sess-A')

  // HTTP POST /api/wright/horizon/resume adopts into sess-B, then POST /api/wright/horizon/approve clears dailies gate
  const resumeHandler = routes.get('/api/wright/horizon/resume')
  const resResume = mockRes()
  await resumeHandler(mockReq('POST', '/api/wright/horizon/resume', { sessionId: 'sess-B', scene: 'harbor' }), resResume)
  assert.equal(resResume.statusCode, 200)
  assert.equal(resResume.json().horizon.awaitingHuman.summary, 'Craft lighthouse tower')

  const approveHandler = routes.get('/api/wright/horizon/approve')
  const resApprove = mockRes()
  await approveHandler(mockReq('POST', '/api/wright/horizon/approve', { sessionId: 'sess-B', note: 'Great brass patina!' }), resApprove)
  assert.equal(resApprove.statusCode, 200)
  assert.equal(resApprove.json().horizon.awaitingHuman, null)
  assert.equal(resApprove.json().horizon.done[0].note, 'Great brass patina!')
})

test('S7: HorizonStore rejects mismatched linkedScene resume, cleans old scene pointer only if owned, and guards non-empty target', async () => {
  const { writeFileSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'wright-s7-'))
  dirs.push(dir)
  const hs = new HorizonStore(dir)

  // Session 1 plans alpha on scene A, then moves to scene B and plans beta
  await hs.plan('sess-1', { phase: 'p1', next: ['alpha'], sceneId: 'sceneA' })
  const ptrA1 = await hs.readSceneResume('sceneA', 'sess-2')
  assert.ok(ptrA1 && ptrA1.lastSessionId === 'sess-1')
  assert.equal(typeof ptrA1.sourceRev, 'number')

  await hs.plan('sess-1', { phase: 'p2', next: ['beta'], sceneId: 'sceneB' })
  // Moving sess-1 from sceneA to sceneB clears sceneA's stale pointer
  assert.equal(await hs.readSceneResume('sceneA', 'sess-2'), null)

  // Even if a stale pointer file for sceneA still points at sess-1 (now on sceneB), resumeFromScene MUST reject it
  writeFileSync(
    join(dir, 'scenes', 'sceneA.json'),
    JSON.stringify({
      sceneId: 'sceneA',
      lastSessionId: 'sess-1',
      sourceRev: 1,
      phase: 'p1',
      inFlightSummary: null,
      nextCount: 1,
      pendingCount: 1,
      awaitingHuman: false,
      updatedAt: new Date().toISOString(),
    }),
  )
  assert.equal(await hs.readSceneResume('sceneA', 'sess-2'), null)
  await assert.rejects(() => hs.resumeFromScene('sess-2', 'sceneA'), /refusing mismatched resume/)

  // Pointer ownership: sess-3 takes over sceneB; sess-1 moving to sceneC must NOT delete sess-3's pointer on sceneB
  await hs.plan('sess-3', { phase: 'p3', next: ['gamma'], sceneId: 'sceneB' })
  await hs.plan('sess-1', { phase: 'p4', next: ['delta'], sceneId: 'sceneC' })
  const ptrB = await hs.readSceneResume('sceneB', 'sess-2')
  assert.ok(ptrB && ptrB.lastSessionId === 'sess-3', 'sess-1 must not delete pointer owned by sess-3')

  // Reject overwriting a non-empty target horizon unless force: true
  await hs.plan('sess-2', { phase: 'mine', next: ['keep my own beat'], sceneId: 'sceneD' })
  await assert.rejects(() => hs.resumeFromScene('sess-2', 'sceneB'), /already has an active horizon/)
  const forced = await hs.resumeFromScene('sess-2', 'sceneB', { force: true })
  assert.ok(forced)
  assert.equal(forced.resumedFromSessionId, 'sess-3')
  assert.equal(forced.horizon.linkedScene, 'sceneB')
  assert.equal(forced.horizon.next[0].summary, 'gamma')
})
