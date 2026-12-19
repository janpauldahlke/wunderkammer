/**
 * dsh-reel build — via shared dsh-build-tools + standalone pop-out player bundle.
 *
 * Emits:
 * - lib/index.js   (ESM, node)     — Cordis host face (@deepseek-ai/* external)
 * - lib/client.js  (CJS, browser)  — ModuleLoader-wrapped web client face ('The Reel' tab)
 * - lib/core.mjs   (ESM, node)     — hermetic pure-Node core (cast, store, kinematics, camera, linter)
 * - lib/player.js  (IIFE, browser) — standalone zero-chrome cinema player served at /api/reel/player
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as esbuild } from 'esbuild'
import { buildDshPlugin } from 'dsh-build-tools'

const root = dirname(fileURLToPath(import.meta.url))

await buildDshPlugin({
  root,
  modules: [{ entry: 'src/core/index.ts', out: 'core.mjs' }],
})

// Standalone pop-out cinema player (/api/reel/player) — zero React/DSH externals, three inlined.
await esbuild({
  absWorkingDir: root,
  entryPoints: ['src/client/player.ts'],
  outfile: join(root, 'lib', 'player.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  sourcemap: true,
  minify: false,
})
