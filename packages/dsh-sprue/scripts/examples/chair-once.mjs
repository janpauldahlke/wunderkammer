#!/usr/bin/env node
/**
 * One-shot: draft a wooden chair with Dust (:8080) and land it in the live
 * sprue store (~/.dsh/sprue/current/) so the running :3080 pane hot-reloads it.
 * Uses the plugin's own core modules — same code paths as sprue_generate.
 */
import { generateDraft, compileProgram, ProgramStore, parseGlbSummary } from '../../lib/core.mjs'

const ROOT = new URL('../..', import.meta.url).pathname
const STORE_ROOT = '/home/hagbard/.dsh/sprue'
const STORE_ID = 'current'

const prompt =
  'a wooden chair: four straight legs, a flat rectangular seat, and a simple backrest with two upright posts'

console.log('→ drafting with Dust …')
const draft = await generateDraft(
  { baseUrl: 'http://127.0.0.1:8080/v1' },
  {
    header: { bbox: { min: [0, 0, 0], max: [400, 400, 900] } }, // mm, sand3d z-up
    text: prompt,
    maxTokens: 1200,
    temperature: 0,
  },
)
console.log('→ program:\n' + draft.program)

console.log('→ building via sidecar …')
const result = await compileProgram(draft.program, {
  pythonBin: `${ROOT}sidecar/venv/bin/python`,
  runnerPath: `${ROOT}sidecar/runner.py`,
  timeoutMs: 30_000,
})
if (!result.receipt.ok) {
  console.error('BUILD FAILED:', JSON.stringify(result.receipt, null, 2))
  process.exit(1)
}
console.log(`→ built in ${result.receipt.ms?.total ?? '?'} ms, parts: ${result.parts.length}`)

const store = new ProgramStore(STORE_ROOT, STORE_ID)
const rev = await store.saveProgram(draft.program, 'wooden chair (agent draft)')
await store.writeBuildFile('asset.glb', result.glb)

const summary = parseGlbSummary(result.glb)
console.log(`→ store rev ${rev} · parts [${summary.parts.map((p) => p.name).join(', ')}] · bbox ${JSON.stringify(summary.totalBboxMm)}`)
console.log('SMITHY CHAIR DONE')