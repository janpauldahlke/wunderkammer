import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileProgram, runRunner } from '../lib/core.mjs'

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const CLEAN = 'import sand3d as s3d\n\n\ndef stand():\n    return s3d.box("a", 1, 1, 1)\n'

function neverEndingStream() {
  return { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }
}

function makeSpawn({ receipt = null, exitCode = 0, hang = false, writeGlb = null } = {}) {
  const calls = []
  const spawnFn = (cmd, args) => {
    calls.push({ cmd, args })
    if (writeGlb) writeFileSync(args[args.indexOf('-o') + 1], writeGlb)
    const stdout = hang
      ? neverEndingStream()
      : (async function* () {
          if (receipt !== null) yield Buffer.from(JSON.stringify(receipt) + '\n')
        })()
    return {
      exitCode: hang ? new Promise(() => {}) : Promise.resolve(exitCode),
      stdout,
      stderr: (async function* () {})(),
      kill: () => true,
    }
  }
  return { spawnFn, calls }
}

test('guard violation short-circuits without spawning the sidecar', async () => {
  const { spawnFn, calls } = makeSpawn({})
  const r = await compileProgram('import os\n', { pythonBin: 'py', runnerPath: 'r.py', spawnFn })
  assert.equal(r.receipt.ok, false)
  assert.equal(r.receipt.stage, 'guard')
  assert.equal(r.receipt.exitCode, 2)
  assert.match(r.receipt.error, /os/)
  assert.equal(calls.length, 0)
})

test('ok receipt is enriched with GLB parts + total bbox', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sprue-sidecar-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const glb = readFileSync(join(fixtures, 'simple.glb'))
  const { spawnFn, calls } = makeSpawn({
    receipt: { ok: true, function: 'stand', bytes: glb.length },
    writeGlb: glb,
  })
  const r = await compileProgram(CLEAN, { pythonBin: 'py', runnerPath: 'r.py', spawnFn }, dir)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].cmd, 'py')
  assert.deepEqual(calls[0].args.slice(0, 2), ['r.py', join(dir, 'program.py')])
  assert.equal(calls[0].args[2], '-o')
  assert.equal(r.receipt.ok, true)
  assert.equal(r.receipt.exitCode, 0)
  assert.deepEqual(r.parts.map((p) => p.name).sort(), ['baseplate', 'peg'])
  assert.ok(r.totalBboxMm)
  assert.ok(r.glb && r.glb.length === glb.length)
})

test('compileProgram removes its auto-created temp dir on success (no /tmp/sprue-* leak)', async () => {
  const glb = readFileSync(join(fixtures, 'simple.glb'))
  let tempDir = null
  const inner = makeSpawn({ receipt: { ok: true, function: 'stand', bytes: glb.length }, writeGlb: glb })
  const spawnFn = (cmd, args) => {
    tempDir = dirname(args[1]) // programPath = join(<auto tempdir>, 'program.py')
    return inner.spawnFn(cmd, args)
  }
  const r = await compileProgram(CLEAN, { pythonBin: 'py', runnerPath: 'r.py', spawnFn })
  assert.equal(r.receipt.ok, true)
  assert.ok(tempDir && tempDir.includes('sprue-'), 'expected an auto-created /tmp/sprue-* dir')
  assert.equal(existsSync(tempDir), false, 'auto-created temp dir must be removed after a successful build')
})

test('compileProgram removes its auto-created temp dir when the GLB read fails', async () => {
  let tempDir = null
  const inner = makeSpawn({ receipt: { ok: true, function: 'stand' } }) // exit 0 but never writes asset.glb
  const spawnFn = (cmd, args) => {
    tempDir = dirname(args[1])
    return inner.spawnFn(cmd, args)
  }
  const r = await compileProgram(CLEAN, { pythonBin: 'py', runnerPath: 'r.py', spawnFn })
  assert.equal(r.receipt.ok, false)
  assert.equal(r.receipt.stage, 'glb')
  assert.ok(tempDir && tempDir.includes('sprue-'), 'expected an auto-created /tmp/sprue-* dir')
  assert.equal(existsSync(tempDir), false, 'auto-created temp dir must be removed even when the GLB read fails')
})

test('runner structured failures pass through with exit codes', async () => {
  const { spawnFn } = makeSpawn({ receipt: { ok: false, stage: 'build', error: 'NameError: x' }, exitCode: 3 })
  const r = await runRunner('p.py', 'o.glb', { pythonBin: 'py', runnerPath: 'r.py', spawnFn })
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'build')
  assert.equal(r.exitCode, 3)
})

test('crash without a receipt maps to spawn stage', async () => {
  const { spawnFn } = makeSpawn({ receipt: null, exitCode: 139 })
  const r = await runRunner('p.py', 'o.glb', { pythonBin: 'py', runnerPath: 'r.py', spawnFn })
  assert.equal(r.stage, 'spawn')
  assert.equal(r.exitCode, 139)
  assert.match(r.error, /139/)
})

test('unparseable stdout maps to spawn stage', async () => {
  const spawnFn = () => ({
    exitCode: Promise.resolve(0),
    stdout: (async function* () { yield Buffer.from('not json\n') })(),
    stderr: (async function* () {})(),
    kill: () => true,
  })
  const r = await runRunner('p.py', 'o.glb', { pythonBin: 'py', runnerPath: 'r.py', spawnFn })
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'spawn')
})

test('timeout kills the child and reports the timeout stage', async () => {
  let killed = false
  const spawnFn = () => ({
    exitCode: new Promise(() => {}),
    stdout: neverEndingStream(),
    stderr: (async function* () {})(),
    kill: () => { killed = true; return true },
  })
  const r = await runRunner('p.py', 'o.glb', { pythonBin: 'py', runnerPath: 'r.py', spawnFn, timeoutMs: 60 })
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'timeout')
  assert.equal(r.exitCode, null)
  assert.ok(killed, 'child was killed')
})

test('Sprint B: runner.py resolve_entry_def prioritizes scene() -> main() -> first zero-arg def', () => {
  const sidecarDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'sidecar')
  const py = [
    'import ast, json, sys',
    `sys.path.insert(0, ${JSON.stringify(sidecarDir)})`,
    'import runner',
    'cases = {',
    '  "helper_above_scene": "def stone(name, d, mat):\\n    pass\\ndef scene():\\n    pass\\n",',
    '  "helper_above_main": "def stone(name, d):\\n    pass\\ndef main():\\n    pass\\n",',
    '  "scene_beats_main": "def main():\\n    pass\\ndef scene():\\n    pass\\n",',
    '  "zero_arg_after_helper": "def stone(name, d):\\n    pass\\ndef lantern(h=200):\\n    pass\\n",',
    '  "only_required_args": "def stone(name, d):\\n    pass\\n",',
    '}',
    'out = {}',
    'for k, src in cases.items():',
    '  fn = runner.resolve_entry_def(ast.parse(src))',
    '  out[k] = [fn.name if fn else None, runner._is_zero_arg_callable(fn) if fn else False]',
    'print(json.dumps(out))',
  ].join('\n')
  const raw = execFileSync('python3', ['-B', '-c', py], { encoding: 'utf8' })
  const res = JSON.parse(raw)
  assert.deepEqual(res.helper_above_scene, ['scene', true])
  assert.deepEqual(res.helper_above_main, ['main', true])
  assert.deepEqual(res.scene_beats_main, ['scene', true])
  assert.deepEqual(res.zero_arg_after_helper, ['lantern', true])
  assert.deepEqual(res.only_required_args, ['stone', false])
})