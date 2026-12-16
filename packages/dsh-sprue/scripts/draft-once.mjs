#!/usr/bin/env node
/**
 * Generic chat-driven draft: Dust (:8080) → sidecar build → live store rev.
 * Usage: node scripts/draft-once.mjs "<prompt>" [--bbox minx,miny,minz,maxx,maxy,maxz] [--tokens N]
 * Stills render to a /tmp dir (printed as STILLS_DIR=) for chat attachment;
 * the store only receives what the plugin itself would write.
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateDraft, compileProgram, ProgramStore, parseGlbSummary, renderGlbViews } from '../lib/core.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const SIDECAR = {
  pythonBin: `${ROOT}sidecar/venv/bin/python`,
  runnerPath: `${ROOT}sidecar/runner.py`,
  timeoutMs: 30_000,
}

const argv = process.argv.slice(2)
const prompt = argv[0]
if (!prompt) {
  console.error('usage: draft-once.mjs "<prompt>" [--bbox minx,miny,minz,maxx,maxy,maxz] [--tokens N]')
  process.exit(5)
}
const bboxIdx = argv.indexOf('--bbox')
const tokIdx = argv.indexOf('--tokens')
const bbox =
  bboxIdx >= 0
    ? (() => {
        const [a, b, c, d, e, f] = argv[bboxIdx + 1].split(',').map(Number)
        if ([a, b, c, d, e, f].some((n) => !Number.isInteger(n))) throw new Error('bbox must be integer mm')
        return { min: [a, b, c], max: [d, e, f] }
      })()
    : undefined
const maxTokens = tokIdx >= 0 ? Number(argv[tokIdx + 1]) : 1200

console.log(`→ drafting: ${JSON.stringify(prompt)} ${bbox ? `bbox ${JSON.stringify(bbox)}` : '(no bbox)'}`)
const draft = await generateDraft(
  { baseUrl: 'http://127.0.0.1:8080/v1' },
  {
    ...(bbox ? { header: { bbox } } : {}),
    text: prompt,
    maxTokens,
    temperature: 0,
  },
)
console.log('--- program ---\n' + draft.program + '\n--------------')

const result = await compileProgram(draft.program, SIDECAR)
if (!result.receipt.ok) {
  console.error('BUILD FAIL:', JSON.stringify(result.receipt, null, 2))
  process.exit(result.receipt.exitCode ?? 1)
}

const store = new ProgramStore('/home/hagbard/.dsh/sprue', 'current')
const rev = await store.saveProgram(draft.program, prompt.slice(0, 60))
await store.writeBuildFile('asset.glb', result.glb)
const summary = parseGlbSummary(result.glb)
console.log(`rev ${rev} · parts [${summary.parts.map((p) => p.name).join(', ')}] · bbox ${JSON.stringify(summary.totalBboxMm)} · build ${result.receipt.ms?.total ?? '?'}ms`)

const tmp = await mkdtemp(join(tmpdir(), 'sprue-still-'))
const glbPath = join(tmp, 'asset.glb')
await writeFile(glbPath, result.glb)
await renderGlbViews(glbPath, tmp, { ...SIDECAR, renderPath: `${ROOT}sidecar/render-views.py` })
console.log('STILLS_DIR=' + tmp)
console.log('DRAFT ONCE DONE')