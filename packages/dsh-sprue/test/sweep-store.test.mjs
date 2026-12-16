/**
 * sweep-store.mjs tests — the operator GC script against throwaway store
 * dirs (M6.5). Age is driven by meta.json updatedAt, never wall-clock luck.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const scriptPath = fileURLToPath(new URL('../scripts/sweep-store.mjs', import.meta.url))

const tempStoreDirs = new Set()
function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'sprue-sweep-'))
  tempStoreDirs.add(dir)
  return dir
}
test.after(() => {
  for (const dir of tempStoreDirs) rmSync(dir, { recursive: true, force: true })
  tempStoreDirs.clear()
})

function daysAgoIso(days) {
  return new Date(Date.now() - days * 86_400_000).toISOString()
}

function addModel(root, id, updatedAtIso, rev = 1) {
  mkdirSync(join(root, id, 'revs'), { recursive: true })
  writeFileSync(
    join(root, id, 'meta.json'),
    JSON.stringify({
      id,
      createdAt: updatedAtIso,
      updatedAt: updatedAtIso,
      rev,
      history: [{ rev, at: updatedAtIso }],
    }),
  )
}

async function sweep(storeDir, args) {
  const { stdout } = await run(process.execPath, [scriptPath, '--store-dir', storeDir, ...args], {
    encoding: 'utf8',
  })
  return stdout
}

test('sweep-store: dry-run reports idle models without deleting', async () => {
  const dir = makeStore()
  addModel(dir, 'old-model', daysAgoIso(30), 3)
  addModel(dir, 'fresh-model', daysAgoIso(0), 1)

  const out = await sweep(dir, ['--idle-days', '7', '--dry-run'])
  assert.match(out, /old-model/)
  assert.match(out, /fresh-model/)
  assert.match(out, /dry-run/i)
  assert.ok(existsSync(join(dir, 'old-model')), 'dry-run must not delete anything')
  assert.ok(existsSync(join(dir, 'fresh-model')))
})

test('sweep-store: --idle-days N deletes only models idle longer than N days', async () => {
  const dir = makeStore()
  addModel(dir, 'old-model', daysAgoIso(30), 3)
  addModel(dir, 'fresh-model', daysAgoIso(0), 1)

  await sweep(dir, ['--idle-days', '7'])
  assert.equal(existsSync(join(dir, 'old-model')), false, 'idle model must be swept')
  assert.ok(existsSync(join(dir, 'fresh-model')), 'fresh model must survive')
  assert.ok(existsSync(dir), 'store root itself must survive')
})

test('sweep-store: --all deletes every model dir', async () => {
  const dir = makeStore()
  addModel(dir, 'alpha', daysAgoIso(30))
  addModel(dir, 'beta', daysAgoIso(0))

  await sweep(dir, ['--all'])
  assert.equal(existsSync(join(dir, 'alpha')), false)
  assert.equal(existsSync(join(dir, 'beta')), false)
  assert.ok(existsSync(dir), 'store root itself must survive')
})

test('sweep-store: missing store dir and no-mode default are clean no-ops', async () => {
  const missing = join(tmpdir(), `sprue-sweep-absent-${process.pid}`)
  const out = await run(process.execPath, [scriptPath, '--store-dir', missing], { encoding: 'utf8' })
  assert.match(out.stdout, /nothing to sweep|no store dir/i)
  assert.equal(out.stderr, '')

  const empty = makeStore()
  const out2 = await sweep(empty, [])
  assert.match(out2, /0 model dirs|nothing to sweep/i)
})