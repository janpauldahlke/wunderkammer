import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const hostPath = new URL('../lib/index.js', import.meta.url)
const { resolveSprueConfig } = await import(hostPath.href)

const EMPTY_ENV = {}

test('defaults: Dust draft provider disabled (null) by default, DSH_HOME store, cwd exports', () => {
  const cfg = resolveSprueConfig({}, { DSH_HOME: '/x/.dsh' })
  assert.equal(cfg.provider, null)
  assert.equal(cfg.storeDir, '/x/.dsh/sprue')
  assert.ok(cfg.exportDir.endsWith(join('sprue-exports')))
  assert.ok(cfg.pythonBin.endsWith(join('sidecar', 'venv', 'bin', 'python')))
  assert.ok(cfg.runnerPath.endsWith(join('sidecar', 'runner.py')))
  assert.ok(cfg.exportMeshPath.endsWith(join('sidecar', 'export-mesh.py')))
  assert.equal(cfg.sidecarTimeoutMs, 30_000)
  assert.equal(cfg.maxTokens, 1_200)
  assert.equal(cfg.temperature, 0.6)
  assert.equal(cfg.draftShots, 1)
  assert.equal(cfg.maxUploadBytes, 64 * 1024 * 1024)
})

test('store dir falls back to ~/.dsh/sprue without DSH_HOME', () => {
  const cfg = resolveSprueConfig({}, EMPTY_ENV)
  assert.equal(cfg.storeDir, join(homedir(), '.dsh', 'sprue'))
})

test('SPRUE_* env overrides', () => {
  const cfg = resolveSprueConfig(null, {
    SPRUE_DRAFT_BASE_URL: 'http://gpu:1234/v1',
    SPRUE_DRAFT_MODEL: 'some-model',
    SPRUE_DRAFT_API_KEY: 'sk-x',
    SPRUE_STORE_DIR: '/tmp/sprue-store',
    SPRUE_EXPORT_DIR: '/tmp/sprue-exports',
    SPRUE_SIDECAR_PYTHON: '/usr/bin/python3',
    SPRUE_SIDECAR_TIMEOUT_MS: '45000',
  })
  assert.equal(cfg.provider.baseUrl, 'http://gpu:1234/v1')
  assert.equal(cfg.provider.model, 'some-model')
  assert.equal(cfg.provider.apiKey, 'sk-x')
  assert.equal(cfg.storeDir, '/tmp/sprue-store')
  assert.equal(cfg.exportDir, '/tmp/sprue-exports')
  assert.equal(cfg.pythonBin, '/usr/bin/python3')
  assert.equal(cfg.sidecarTimeoutMs, 45_000)
})

test('raw config wins over env; draft_provider alias accepted', () => {
  const cfg = resolveSprueConfig(
    {
      draft_provider: { baseUrl: 'http://raw:1/v1', model: 'm', systemMessage: 'custom' },
      maxTokens: 800,
      temperature: 0.7,
    },
    { SPRUE_DRAFT_BASE_URL: 'http://env:2/v1', SPRUE_DRAFT_MODEL: 'env-model' },
  )
  assert.equal(cfg.provider.baseUrl, 'http://raw:1/v1')
  assert.equal(cfg.provider.model, 'm')
  assert.equal(cfg.provider.systemMessage, 'custom')
  assert.equal(cfg.maxTokens, 800)
  assert.equal(cfg.temperature, 0.7)
})

test('unknown keys throw', () => {
  assert.throws(() => resolveSprueConfig({ bogus: 1 }, EMPTY_ENV), /unknown key "bogus"/)
  assert.throws(
    () => resolveSprueConfig({ draftProvider: { bogus: 1 } }, EMPTY_ENV),
    /unknown draftProvider key "bogus"/,
  )
})

test('invalid values throw', () => {
  assert.throws(
    () => resolveSprueConfig({ draftProvider: { baseUrl: 'ftp://x' } }, EMPTY_ENV),
    /http\(s\) URL/,
  )
  assert.throws(() => resolveSprueConfig({ maxTokens: 0 }, EMPTY_ENV), /maxTokens/)
  assert.throws(() => resolveSprueConfig({ maxTokens: 99_999 }, EMPTY_ENV), /maxTokens/)
  assert.throws(() => resolveSprueConfig({ temperature: 3 }, EMPTY_ENV), /temperature/)
  assert.throws(() => resolveSprueConfig({ sidecarTimeoutMs: 10 }, EMPTY_ENV), /sidecarTimeoutMs/)
  assert.throws(() => resolveSprueConfig({ maxUploadBytes: 0 }, EMPTY_ENV), /maxUploadBytes/)
})

test('pilot: unconfigured by default; pilotProvider resolves with defaults', () => {
  const cfg = resolveSprueConfig({}, { DSH_HOME: '/x/.dsh' })
  assert.equal(cfg.pilot, null)

  const cfg2 = resolveSprueConfig({ pilotProvider: { baseUrl: 'http://vlm:8080/v1' } }, EMPTY_ENV)
  assert.equal(cfg2.pilot.baseUrl, 'http://vlm:8080/v1')
  assert.equal(cfg2.pilot.model, undefined)
  assert.equal(cfg2.pilot.maxTokens, 4_096)
  assert.equal(cfg2.pilot.maxShots, 3)
})

test('pilot: SPRUE_PILOT_* env fallback; raw config wins', () => {
  const cfg = resolveSprueConfig(null, {
    SPRUE_PILOT_BASE_URL: 'http://env-pilot:9/v1',
    SPRUE_PILOT_MODEL: 'qwen4',
    SPRUE_PILOT_MAX_TOKENS: '1500',
    SPRUE_PILOT_MAX_SHOTS: '5',
  })
  assert.equal(cfg.pilot.baseUrl, 'http://env-pilot:9/v1')
  assert.equal(cfg.pilot.model, 'qwen4')
  assert.equal(cfg.pilot.maxTokens, 1_500)
  assert.equal(cfg.pilot.maxShots, 5)

  const cfg2 = resolveSprueConfig(
    { pilotProvider: { baseUrl: 'http://raw:8/v1', maxShots: 1 } },
    { SPRUE_PILOT_BASE_URL: 'http://env:9/v1', SPRUE_PILOT_MAX_SHOTS: '7' },
  )
  assert.equal(cfg2.pilot.baseUrl, 'http://raw:8/v1')
  assert.equal(cfg2.pilot.maxShots, 1)
  assert.equal(cfg2.pilot.maxTokens, 4_096)
})

test('pilot: pilotProvider without baseUrl stays null (actionable sprue_pilot error path)', () => {
  const cfg = resolveSprueConfig({ pilotProvider: { maxShots: 2 } }, EMPTY_ENV)
  assert.equal(cfg.pilot, null)
})

test('pilot: unknown key, bad baseUrl, and bad ranges throw', () => {
  assert.throws(
    () => resolveSprueConfig({ pilotProvider: { baseUrl: 'http://x/v1', bogus: 1 } }, EMPTY_ENV),
    /unknown pilotProvider key "bogus"/,
  )
  assert.throws(
    () => resolveSprueConfig({ pilotProvider: { baseUrl: 'ftp://x' } }, EMPTY_ENV),
    /pilotProvider\.baseUrl must be an http\(s\) URL/,
  )
  assert.throws(
    () => resolveSprueConfig({ pilotProvider: { baseUrl: 'http://x/v1', maxShots: 0 } }, EMPTY_ENV),
    /pilotProvider\.maxShots/,
  )
  assert.throws(
    () => resolveSprueConfig({ pilotProvider: { baseUrl: 'http://x/v1', maxTokens: 10 } }, EMPTY_ENV),
    /pilotProvider\.maxTokens/,
  )
})

test('native vision config: defaults, live studio profile shape, and validation', () => {
  const def = resolveSprueConfig({}, EMPTY_ENV)
  assert.deepEqual(def.visionProviders, ['llama-local', 'akqui-litellm'])
  assert.equal(def.maxVisualPerTurn, 4)
  assert.equal(def.renderDevice, 'cpu')
  assert.equal(resolveSprueConfig({ renderDevice: 'gpu' }, EMPTY_ENV).renderDevice, 'gpu')
  assert.equal(resolveSprueConfig({ renderDevice: 'auto' }, EMPTY_ENV).renderDevice, 'auto')
  assert.throws(() => resolveSprueConfig({ renderDevice: 'tpu' }, EMPTY_ENV), /renderDevice/)

  const live = resolveSprueConfig(
    {
      studioMode: true,
      visionProviders: ['llama-local', 'akqui-litellm'],
      maxVisualPerTurn: 2,
      draftShots: 1,
      temperature: 0.6,
      pythonBin: '/usr/bin/python3',
    },
    EMPTY_ENV,
  )
  assert.equal(live.studioMode, true)
  assert.deepEqual(live.visionProviders, ['llama-local', 'akqui-litellm'])
  assert.equal(live.maxVisualPerTurn, 2)

  const disabled = resolveSprueConfig({ visionProviders: [], maxVisualPerTurn: 1 }, EMPTY_ENV)
  assert.deepEqual(disabled.visionProviders, [])
  assert.equal(disabled.maxVisualPerTurn, 1)

  assert.throws(() => resolveSprueConfig({ visionProviders: 'llama-local' }, EMPTY_ENV), /visionProviders/)
  assert.throws(() => resolveSprueConfig({ visionProviders: [''] }, EMPTY_ENV), /visionProviders/)
  assert.throws(() => resolveSprueConfig({ maxVisualPerTurn: 0 }, EMPTY_ENV), /maxVisualPerTurn/)
  assert.throws(() => resolveSprueConfig({ maxVisualPerTurn: 99 }, EMPTY_ENV), /maxVisualPerTurn/)
})