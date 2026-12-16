import test from 'node:test'
import assert from 'node:assert/strict'
import {
  generateDraft,
  buildDraftMessages,
  DraftError,
  DEFAULT_SYSTEM_MESSAGE,
} from '../lib/core.mjs'

const cfg = { baseUrl: 'http://127.0.0.1:8080/v1' }

const HEADER_PREFIX = '{"task":"generate","lang":"sand3d","version":"1.x.x","form":"parts","joints":false}'

test('builds the Dust contract messages', () => {
  const msgs = buildDraftMessages(cfg, {
    text: 'a stand with a base plate',
    images: ['data:image/png;base64,AAA'],
  })
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].role, 'system')
  assert.equal(msgs[0].content, DEFAULT_SYSTEM_MESSAGE)
  assert.equal(msgs[1].role, 'user')
  const content = msgs[1].content
  assert.equal(content[0].type, 'text')
  assert.ok(content[0].text.startsWith(HEADER_PREFIX), 'header first, exact key order')
  assert.ok(content[0].text.includes('\n\na stand with a base plate'), 'blank line then text')
  assert.equal(content[1].type, 'image_url')
  assert.equal(content[1].image_url.url, 'data:image/png;base64,AAA')
})

test('header-only request ends at the header (no trailing text)', () => {
  const msgs = buildDraftMessages(cfg, {})
  assert.ok(msgs[1].content[0].text.endsWith('}'))
  assert.ok(msgs[1].content[0].text.startsWith(HEADER_PREFIX))
})

test('custom system message override', () => {
  const msgs = buildDraftMessages({ ...cfg, systemMessage: 'custom' }, {})
  assert.equal(msgs[0].content, 'custom')
})

function okFetch(bodyObj, capture) {
  return async (url, init) => {
    capture.url = url
    capture.init = init
    return new Response(JSON.stringify(bodyObj), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
}

test('parses the completion and strips code fences', async () => {
  const capture = {}
  const fetchImpl = okFetch(
    {
      choices: [
        {
          message: {
            content: '```python\nimport sand3d as s3d\n\n\ndef stand():\n    return s3d.box("a",1,1,1)\n```',
          },
          finish_reason: 'stop',
        },
      ],
      usage: { total_tokens: 42 },
    },
    capture,
  )
  const r = await generateDraft(cfg, { text: 'cube' }, fetchImpl)
  assert.equal(capture.url, 'http://127.0.0.1:8080/v1/chat/completions')
  assert.ok(r.program.includes('def stand():'))
  assert.ok(!r.program.includes('```'))
  assert.equal(r.finishReason, 'stop')
  assert.deepEqual(r.usage, { total_tokens: 42 })
})

test('sends model, max_tokens, temperature, stream=false', async () => {
  let body
  const fetchImpl = async (url, init) => {
    body = JSON.parse(init.body)
    return new Response(JSON.stringify({ choices: [{ message: { content: 'x' } }] }), { status: 200 })
  }
  await generateDraft({ ...cfg, model: 'dust-4b', apiKey: 'sk-test' }, { text: 'a' }, fetchImpl)
  assert.equal(body.model, 'dust-4b')
  assert.equal(body.max_tokens, 1200)
  assert.equal(body.temperature, 0.6)
  assert.equal(body.stream, false)
})

test('HTTP error throws DraftError with status', async () => {
  const fetchImpl = async () => new Response('boom', { status: 500 })
  await assert.rejects(generateDraft(cfg, {}, fetchImpl), (e) => {
    assert.ok(e instanceof DraftError)
    assert.equal(e.status, 500)
    return true
  })
})

test('non-JSON body throws DraftError', async () => {
  const fetchImpl = async () => new Response('<html>gateway</html>', { status: 200 })
  await assert.rejects(generateDraft(cfg, {}, fetchImpl), /non-JSON/)
})

test('empty completion throws DraftError with finish_reason + tokens + temperature diagnostics', async () => {
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: '   ' }, finish_reason: 'stop' }],
        usage: { completion_tokens: 1 },
      }),
      { status: 200 },
    )
  await assert.rejects(generateDraft(cfg, { temperature: 0 }, fetchImpl), (e) => {
    assert.ok(e instanceof DraftError)
    assert.match(e.message, /empty completion/)
    assert.match(e.message, /finish_reason=stop/)
    assert.match(e.message, /completion_tokens=1/)
    assert.match(e.message, /temperature=0/)
    assert.equal(e.finishReason, 'stop')
    assert.equal(e.completionTokens, 1)
    return true
  })
})

test('unreachable provider throws DraftError', async () => {
  const fetchImpl = async () => {
    throw new Error('ECONNREFUSED')
  }
  await assert.rejects(generateDraft(cfg, {}, fetchImpl), /unreachable/)
})