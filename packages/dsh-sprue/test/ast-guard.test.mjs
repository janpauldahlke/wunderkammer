import test from 'node:test'
import assert from 'node:assert/strict'
import { guardProgram, formatViolations } from '../lib/core.mjs'

const CLEAN = `import sand3d as s3d


def stand():
    plate = s3d.box("plate", 60, 40, 4)
    return plate
`

test('clean sand3d program passes the guard', () => {
  assert.deepEqual(guardProgram(CLEAN), { ok: true })
})

test('rejects non-sand3d imports', () => {
  const r = guardProgram('import os\nimport sand3d as s3d\n')
  assert.equal(r.ok, false)
  assert.equal(r.violations.length, 1)
  assert.equal(r.violations[0].line, 1)
  assert.equal(r.violations[0].rule, 'import')
  assert.match(r.violations[0].detail, /os/)
})

test('rejects from-imports outside sand3d', () => {
  const r = guardProgram('from subprocess import run\n')
  assert.equal(r.ok, false)
  assert.equal(r.violations[0].rule, 'import')
})

test('allows sand3d, numpy, math, and random imports; still rejects os/subprocess', () => {
  assert.equal(guardProgram('import numpy\nimport sand3d as s3d\n').ok, true)
  assert.equal(guardProgram('import numpy as np\n').ok, true)
  assert.equal(guardProgram('from numpy import linalg\n').ok, true)
  assert.equal(guardProgram('import math\nfrom math import sin, pi\n').ok, true)
  assert.equal(guardProgram('import random\nfrom random import uniform\n').ok, true)
  // from-import regression: the imported NAME must not be flagged as a module
  assert.equal(guardProgram('from sand3d import sphere\n').ok, true)
  const r = guardProgram('import pathlib\n')
  assert.equal(r.ok, false)
  assert.match(r.violations[0].detail, /pathlib/)
})

test('rejects banned bare calls', () => {
  for (const src of [
    'open("x")\n',
    'eval("1")\n',
    'exec("x")\n',
    '__import__("os")\n',
    'input("p: ")\n',
  ]) {
    assert.equal(guardProgram(src).ok, false, `expected rejection: ${src.trim()}`)
  }
})

test('allows attribute calls (mirrors the runner AST guard)', () => {
  assert.equal(guardProgram('s3d.open("x")\n').ok, true)
  assert.equal(guardProgram('s3d.compile("x")\n').ok, true)
})

test('rejects dunder attribute access except __version__', () => {
  assert.equal(guardProgram('x = a.__class__\n').ok, false)
  assert.equal(guardProgram('x = a.__dict__\n').ok, false)
  assert.equal(guardProgram('v = s3d.__version__\n').ok, true)
})

test('reports multiple violations with line numbers', () => {
  const r = guardProgram('import os\nimport sand3d as s3d\nimport sys\n')
  assert.equal(r.violations.length, 2)
  assert.equal(r.violations[0].line, 1)
  assert.equal(r.violations[1].line, 3)
})

test('formatViolations produces one human line', () => {
  const r = guardProgram('import os\n')
  assert.equal(formatViolations(r), 'line 1: import of os is not allowed; only sand3d, numpy, math, and random')
})

test('L3: # inside hex color strings is not stripped as a comment, and from+import on same line is caught', () => {
  const hexCall = 's3d.material(b, color="#3d6fd8"); eval("1")\n'
  const r1 = guardProgram(hexCall)
  assert.equal(r1.ok, false)
  assert.equal(r1.violations[0].rule, 'call')

  const dualImport = 'from sand3d import box; import os\n'
  const r2 = guardProgram(dualImport)
  assert.equal(r2.ok, false)
  assert.equal(r2.violations[0].rule, 'import')
  assert.match(r2.violations[0].detail, /\bos\b/)
})