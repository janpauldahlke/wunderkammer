/**
 * dsh-sprue build — via shared dsh-build-tools.
 *
 * Emits:
 * - lib/index.js   (ESM, node) — Cordis host face (@deepseek-ai/* external)
 * - lib/client.js  (CJS, browser) — ModuleLoader-wrapped web client face (three inlined)
 * - lib/core.mjs   (ESM, node) — hermetic pure-Node core (zero @deepseek-ai/* externals)
 */
import { buildDshPlugin } from 'dsh-build-tools'

await buildDshPlugin({
  modules: [{ entry: 'src/core/index.ts', out: 'core.mjs' }],
})