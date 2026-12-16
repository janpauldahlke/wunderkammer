// Live sidecar integration — runs ONLY via `npm run test:live` (not part of
// the <500ms mocked gate). Requires the local sidecar venv; skipped otherwise.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileProgram, renderGlbViews, runPythonScript } from '../lib/core.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const PY = process.env.SPRUE_SIDECAR_PYTHON ?? join(root, 'sidecar', 'venv', 'bin', 'python')
const RUNNER = join(root, 'sidecar', 'runner.py')
const skip = existsSync(PY) ? false : `sidecar venv missing (${PY})`

test('live: simple.py builds through the real sidecar with parts + bbox', { skip }, async () => {
  const source = readFileSync(join(root, 'sidecar', 'tests', 'simple.py'), 'utf8')
  const r = await compileProgram(source, { pythonBin: PY, runnerPath: RUNNER, timeoutMs: 30_000 })
  assert.equal(r.receipt.ok, true, r.receipt.error ?? '')
  assert.deepEqual(r.parts.map((p) => p.name).sort(), ['baseplate', 'peg'])
  assert.ok(r.totalBboxMm)
  assert.ok(r.glb && r.glb.length > 1000)
})

test('live: render-views.py produces four canonical PNGs', { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sprue-views-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const receipt = await renderGlbViews(join(root, 'test', 'fixtures', 'simple.glb'), join(dir, 'views'), {
    pythonBin: PY,
    runnerPath: RUNNER,
    timeoutMs: 120_000,
  })
  assert.equal(receipt.ok, true, receipt.error ?? '')
  assert.equal(receipt.views.length, 4)
  for (const v of receipt.views) assert.ok(existsSync(v), `missing view ${v}`)
})

// binary STL: 80B header, uint32 triangle count, 50B/tri (normal 12 + 3 verts 36 + attr 2)
function stlBbox(buf) {
  const count = buf.readUInt32LE(80)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < count; i++) {
    const off = 84 + i * 50
    for (let v = 0; v < 3; v++) {
      for (let c = 0; c < 3; c++) {
        const val = buf.readFloatLE(off + 12 + v * 12 + c * 4)
        if (val < min[c]) min[c] = val
        if (val > max[c]) max[c] = val
      }
    }
  }
  return { count, min, max }
}

// OBJ text: vertices are lines starting with "v "
function objBbox(text) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  let count = 0
  for (const line of text.split('\n')) {
    if (!line.startsWith('v ') && !line.startsWith('v\t')) continue
    const nums = line.trim().split(/\s+/).slice(1, 4).map(Number)
    if (nums.length !== 3 || nums.some((n) => Number.isNaN(n))) continue
    count++
    for (let c = 0; c < 3; c++) {
      if (nums[c] < min[c]) min[c] = nums[c]
      if (nums[c] > max[c]) max[c] = nums[c]
    }
  }
  return { count, min, max }
}

const extent = (b) => b.max.map((v, i) => v - b.min[i])
const near = (a, b, tol = 1.0) => Math.abs(a - b) <= tol

test('live: export-mesh.py converts glb → stl and obj', { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sprue-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const script = join(root, 'sidecar', 'export-mesh.py')
  const input = join(root, 'test', 'fixtures', 'simple.glb')
  const cfg = { pythonBin: PY, timeoutMs: 120_000 }

  // fixture: baseplate 60×40×4mm + peg cylinder d8 h12 centre-anchored at z=4 → -2..10 → 60×40×12mm, 2 meshes
  const stlOut = join(dir, 'model.stl')
  const r1 = await runPythonScript(script, [input, '--format', 'stl', '--out', stlOut], cfg)
  assert.equal(r1.ok, true, r1.error ?? '')
  assert.ok(existsSync(stlOut), 'stl output missing')
  // H1 regression: no default-scene Cube (mesh count == 2) and true mm extents
  // (pre-fix: 0.06-unit part + a 2-unit default Cube).
  assert.equal(r1.meshes, 2, `expected 2 meshes, got ${r1.meshes} (default Cube leaked?)`)
  assert.equal(r1.scale, 1000, 'glb → stl must apply the metre→mm scale')
  const stl = stlBbox(readFileSync(stlOut))
  assert.ok(stl.count > 0, 'stl has no triangles')
  const stlExt = extent(stl)
  assert.ok(near(stlExt[0], 60) && near(stlExt[1], 40) && near(stlExt[2], 12),
    `stl extents ${stlExt.map((v) => v.toFixed(2))}mm — expected ~60×40×12mm (peg is centre-anchored: at(z=4) spans -2..10) (H1 scale bug?)`)

  const objOut = join(dir, 'model.obj')
  const r2 = await runPythonScript(script, [input, '--format', 'obj', '--out', objOut], cfg)
  assert.equal(r2.ok, true, r2.error ?? '')
  assert.ok(existsSync(objOut), 'obj output missing')
  assert.equal(r2.meshes, 2, `expected 2 meshes, got ${r2.meshes} (default Cube leaked?)`)
  const obj = objBbox(readFileSync(objOut, 'utf8'))
  assert.ok(obj.count >= 6, `obj has suspiciously few vertices: ${obj.count}`)
  // Blender's OBJ exporter defaults to Y-up (height on Y), STL stays Z-up.
  const objExt = extent(obj)
  assert.ok(
    near(objExt[0], 60) && near(objExt[1], 12) && near(objExt[2], 40),
    `obj extents ${objExt.map((v) => v.toFixed(2))}mm — expected ~60×12×40mm (Y-up)`,
  )
})

test('live: M7 runtime error reports exact program.py line and enclosing def', { skip }, async () => {
  const broken = [
    'import sand3d as s3d',
    'def main():',
    '    return bad_helper()',
    'def bad_helper():',
    '    x = 1 / 0',
    '    return s3d.box("a", x, x, x)',
    '',
  ].join('\n')
  const r = await compileProgram(broken, { pythonBin: PY, runnerPath: RUNNER, timeoutMs: 30_000 })
  assert.equal(r.receipt.ok, false)
  assert.equal(r.receipt.stage, 'build')
  assert.equal(r.receipt.line, 5)
  assert.equal(r.receipt.def, 'bad_helper')
  assert.match(r.receipt.error ?? '', /ZeroDivisionError/)
  assert.match(r.receipt.error ?? '', /line 5/)
})