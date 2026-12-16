/**
 * Pilot loop tests — wire contract, verdict parsing, error taxonomy.
 * Fully mocked fetch; no network. (Service-level pilot tests — shot budget,
 * store/config gating — live in service.test.mjs where the sidecar/store
 * harness already exists.)
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { buildPilotMessages, extractVerdictJson, requestPilotVerdict, PilotError, PILOT_SYSTEM_MESSAGE } =
  await import(new URL('../lib/core.mjs', import.meta.url).href)

const CFG = { baseUrl: 'http://pilot.test/v1', model: 'qwen4-vl', maxTokens: 2800, maxShots: 3 }
const IMG = 'data:image/png;base64,AAAA'

// ------------------------------------------------------------- wire format

test('buildPilotMessages: fixed system contract + context text + one image item per still', () => {
  const msgs = buildPilotMessages({ images: [IMG, IMG], rev: 77, partCount: 32, focus: 'check sun' })
  assert.equal(msgs[0].role, 'system')
  assert.equal(msgs[0].content, PILOT_SYSTEM_MESSAGE)
  assert.equal(msgs[1].role, 'user')
  const content = msgs[1].content
  const text = content[0].text
  assert.ok(text.includes('Revision 77.'), text)
  assert.ok(text.includes('32 named parts.'), text)
  assert.ok(text.includes('Focus: check sun'), text)
  assert.ok(text.includes('"verdict":"forward|reset|reshot_part"'), text)
  assert.equal(content.filter((c) => c.type === 'image_url').length, 2)
  assert.equal(content[1].image_url.url, IMG)
})

test('buildPilotMessages: no context → plain judge instruction', () => {
  const msgs = buildPilotMessages({ images: [] })
  const text = msgs[1].content[0].text
  assert.ok(text.startsWith('Judge this build.'), text)
  assert.ok(!text.includes('Focus:'), text)
})

test('buildPilotMessages: H6 parts+lights manifest with sizes and selection rule', () => {
  const msgs = buildPilotMessages({
    images: [IMG],
    rev: 3,
    partCount: 2,
    parts: [
      { name: 'baseplate', sizeMm: [60, 40, 4] },
      { name: 'peg', sizeMm: [8, 8, 12] },
    ],
    lights: [{ name: 'sun', type: 'directional', powerLm: 8000 }],
  })
  const text = msgs[1].content[0].text
  assert.ok(text.includes('Parts: baseplate (60×40×4 mm), peg (8×8×12 mm).'), text)
  assert.ok(text.includes('Lights: sun directional 8000 lm.'), text)
  assert.ok(text.includes('contextPart MUST be exactly one of the listed part names, or null.'), text)
})

test('buildPilotMessages: H6 huge scenes collapse past the cap and forbid targeting the tail', async () => {
  const { PILOT_PART_MANIFEST_CAP } = await import(new URL('../lib/core.mjs', import.meta.url).href)
  const parts = Array.from({ length: PILOT_PART_MANIFEST_CAP + 250 }, (_, i) => ({ name: `forest_${i}` }))
  const msgs = buildPilotMessages({ images: [], partCount: parts.length, parts })
  const text = msgs[1].content[0].text
  assert.ok(text.includes(`…and 250 more parts NOT listed`), text)
  assert.ok(text.includes('never target them with contextPart'), text)
  assert.ok(!text.includes(`forest_${PILOT_PART_MANIFEST_CAP + 249}`), 'tail parts must not leak into the prompt')
})

// ---------------------------------------------------------- verdict parsing

test('extractVerdictJson: clean JSON object', () => {
  const v = extractVerdictJson('{"verdict":"forward","brightness":"ok","colors":"readable","anomalies":[],"notes":null}')
  assert.equal(v.verdict, 'forward')
  assert.equal(v.contextPart, null)
  assert.deepEqual(v.anomalies, [])
})

test('extractVerdictJson: tolerates code fences', () => {
  const v = extractVerdictJson('```json\n{"verdict":"reset","notes":"wrong topology"}\n```')
  assert.equal(v.verdict, 'reset')
  assert.equal(v.notes, 'wrong topology')
})

test('extractVerdictJson: tolerates surrounding prose, keeps reshot_part + contextPart, filters anomalies', () => {
  const v = extractVerdictJson(
    'Sure! {"verdict":"reshot_part","contextPart":"sun_light","anomalies":["sun intersects terrain", 42, null],"notes":"ok"} hope that helps',
  )
  assert.equal(v.verdict, 'reshot_part')
  assert.equal(v.contextPart, 'sun_light')
  assert.deepEqual(v.anomalies, ['sun intersects terrain'])
})

test('extractVerdictJson: rejects unknown verdict enum', () => {
  assert.throws(() => extractVerdictJson('{"verdict":"maybe"}'), /verdict must be one of forward\|reset\|reshot_part/)
})

test('extractVerdictJson: rejects non-JSON, arrays, and unparseable objects', () => {
  assert.throws(() => extractVerdictJson('no json here'), /no JSON object/)
  assert.throws(() => extractVerdictJson('[1,2,3]'), /no JSON object/)
  assert.throws(() => extractVerdictJson('{"verdict":"forward",}'), /unparseable JSON/)
})

// ------------------------------------------------------------ HTTP contract

test('requestPilotVerdict: posts OpenAI-compatible body and parses verdict', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) })
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"verdict":"forward"}' }, finish_reason: 'stop' }],
        usage: { total_tokens: 99 },
      }),
      { status: 200 },
    )
  }
  const out = await requestPilotVerdict(CFG, { images: [IMG], rev: 3, partCount: 2 }, fetchImpl)
  assert.equal(seen[0].url, 'http://pilot.test/v1/chat/completions')
  assert.equal(seen[0].body.model, 'qwen4-vl')
  assert.equal(seen[0].body.max_tokens, 2800)
  assert.equal(seen[0].body.temperature, 0)
  assert.equal(seen[0].body.stream, false)
  assert.equal(out.verdict.verdict, 'forward')
  assert.equal(out.usage.total_tokens, 99)
})

test('requestPilotVerdict: default max_tokens headroom for reasoning models, no model when unset', async () => {
  let body = null
  const fetchImpl = async (_url, init) => {
    body = JSON.parse(init.body)
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"verdict":"forward"}' } }] }), {
      status: 200,
    })
  }
  await requestPilotVerdict({ baseUrl: 'http://p/v1' }, { images: [] }, fetchImpl)
  assert.equal(body.max_tokens, 2800)
  assert.equal(body.model, undefined)
})

test('requestPilotVerdict: empty completion → actionable error (reasoning headroom)', async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 })
  await assert.rejects(
    () => requestPilotVerdict(CFG, { images: [] }, fetchImpl),
    (err) => err instanceof PilotError && /empty completion/.test(err.message) && /maxTokens/.test(err.message),
  )
})

test('requestPilotVerdict: HTTP failure → PilotError with status + body snippet', async () => {
  const fetchImpl = async () => new Response('boom', { status: 500 })
  await assert.rejects(
    () => requestPilotVerdict(CFG, { images: [] }, fetchImpl),
    (err) => err instanceof PilotError && err.status === 500 && /HTTP 500/.test(err.message),
  )
})

test('requestPilotVerdict: transport failure → unreachable error', async () => {
  const fetchImpl = async () => {
    throw new Error('ECONNREFUSED')
  }
  await assert.rejects(() => requestPilotVerdict(CFG, { images: [] }, fetchImpl), /unreachable: ECONNREFUSED/)
})