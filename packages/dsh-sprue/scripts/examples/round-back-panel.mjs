#!/usr/bin/env node
/**
 * Surgical refinement: round the chair's back_panel (fillet r=28 on all edges)
 * via the repo's own patcher — other parts untouched. Lands as a new store rev
 * so the live :3080 pane hot-reloads, and renders a still for the chat reply.
 */
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  patchPartSource,
  guardProgram,
  formatViolations,
  compileProgram,
  ProgramStore,
  parseGlbSummary,
  renderGlbViews,
} from '../../lib/core.mjs'

const ROOT = new URL('../..', import.meta.url).pathname
const SIDECAR = {
  pythonBin: `${ROOT}sidecar/venv/bin/python`,
  runnerPath: `${ROOT}sidecar/runner.py`,
  timeoutMs: 30_000,
}

const store = new ProgramStore('/home/hagbard/.dsh/sprue', 'current')
const current = await store.loadProgram()
if (!current) throw new Error('no program in store')

const newBackPanel = `def back_panel(w=300, d=70, h=260):
    solid = s3d.box("back_panel", w=w, d=d, h=h)
    solid = s3d.fillet(solid, r=28)
    s3d.material(solid, kind="oak", color="#d5a97a")
    return s3d.group("back_panel_group", solid)`

const patched = patchPartSource(current.source, 'back_panel', newBackPanel)
const guard = guardProgram(patched)
if (!guard.ok) {
  console.error('GUARD FAIL:\n' + formatViolations(guard))
  process.exit(2)
}

const result = await compileProgram(patched, SIDECAR)
if (!result.receipt.ok) {
  console.error('BUILD FAIL:', JSON.stringify(result.receipt, null, 2))
  process.exit(result.receipt.exitCode ?? 1)
}

const rev = await store.saveProgram(patched, 'back_panel more round (fillet r=28)')
await store.writeBuildFile('asset.glb', result.glb)
const summary = parseGlbSummary(result.glb)
console.log(`rev ${rev} · parts [${summary.parts.map((p) => p.name).join(', ')}] · build ${result.receipt.ms?.total ?? '?'}ms`)

// render a still for the reply
const tmp = await mkdtemp(join(tmpdir(), 'sprue-still-'))
try {
  const glbPath = join(tmp, 'asset.glb')
  await writeFile(glbPath, result.glb)
  const views = await renderGlbViews(glbPath, tmp, { ...SIDECAR, renderPath: `${ROOT}sidecar/render-views.py` })
  console.log('RENDER:', JSON.stringify(views).slice(0, 300))
  console.log('STILLS_DIR=' + tmp)
} finally {
  // keep the dir for attachment; cleanup happens manually
}
console.log('ROUND PANEL DONE')