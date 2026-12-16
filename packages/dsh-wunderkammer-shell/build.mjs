import { buildDshPlugin } from 'dsh-build-tools'

await buildDshPlugin({
  modules: [{ entry: 'src/core/index.ts', out: 'core.mjs' }],
})
