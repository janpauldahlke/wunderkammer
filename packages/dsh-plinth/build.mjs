import { buildDshPlugin } from 'dsh-build-tools'

await buildDshPlugin({
  client: false,
  modules: [{ entry: 'src/core/index.ts', out: 'core.mjs' }],
})
