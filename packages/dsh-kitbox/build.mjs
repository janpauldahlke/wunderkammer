import { buildDshPlugin, DEFAULT_HOST_EXTERNALS } from 'dsh-build-tools'

await buildDshPlugin({
  client: false,
  host: { externals: [...DEFAULT_HOST_EXTERNALS, 'node:sqlite'] },
  modules: [{ entry: 'src/core/index.ts', out: 'core.mjs', externals: ['node:sqlite'] }],
})
