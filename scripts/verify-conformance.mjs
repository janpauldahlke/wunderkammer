#!/usr/bin/env node
/**
 * Wunderkammer monorepo conformance gate — verifies all 5 runtime Studio organs
 * (manifest, built lib/index.js, cordis.patch.yml, zero @deepseek-ai/* runtime
 * imports, closed tool schemas, ModuleLoader client bundles where declared).
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { STUDIO_ORGANS } from '../lib/index.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

const errors = []
let totalTools = 0
let totalRoutes = 0

for (const organ of STUDIO_ORGANS) {
  const dir = join(root, 'packages', organ.name)
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) {
    errors.push(`${organ.name}: missing package.json`)
    continue
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  if (pkg.main !== 'lib/index.js') errors.push(`${organ.name}: main must be lib/index.js`)
  const patchRel = String(pkg.dsh?.bundle?.patch ?? '').replace(/^\.\//, '')
  if (!patchRel || !existsSync(join(dir, patchRel))) {
    errors.push(`${organ.name}: missing cordis patch ${patchRel}`)
  }

  const hostPath = join(dir, 'lib', 'index.js')
  if (!existsSync(hostPath)) {
    errors.push(`${organ.name}: missing built lib/index.js`)
    continue
  }
  const hostCode = readFileSync(hostPath, 'utf8')
  if (/from\s+['"]@deepseek-ai\//.test(hostCode)) {
    errors.push(`${organ.name}: lib/index.js must not import @deepseek-ai/* at runtime`)
  }

  const mod = await import(pathToFileURL(hostPath).href)
  if (typeof mod.apply !== 'function') errors.push(`${organ.name}: missing apply() export`)

  const tools = []
  const routes = []
  const mockCtx = {
    provide: () => {},
    effect: (fn) => {
      const d = fn()
      if (typeof d !== 'function') errors.push(`${organ.name}: ctx.effect callback must return a disposer`)
      return d
    },
    tools: {
      register: (t) => {
        tools.push(t)
        return () => {}
      },
      guard: (fn) => {
        const probe = fn({ name: 'working_directory', arguments: {} })
        if (probe !== undefined) {
          errors.push(`${organ.name}: tools.guard() must return undefined for allowed calls (got ${JSON.stringify(probe)})`)
        }
        return () => {}
      },
    },
    webServer: {
      register: (r) => {
        routes.push(r)
        return () => {}
      },
    },
  }
  mod.apply(mockCtx, { storeDir: join('/tmp', `wk-conform-${organ.name}`) })
  for (const t of tools) {
    if (t.parameters?.type !== 'object' || t.parameters?.additionalProperties !== false) {
      errors.push(`${organ.name}: tool ${t.name} must declare closed JSON schema`)
    }
    if (t.output?.schema?.type !== 'object' || typeof t.output?.render !== 'function') {
      errors.push(`${organ.name}: tool ${t.name} missing output { schema, render }`)
    }
  }
  totalTools += tools.length
  totalRoutes += routes.length

  if (pkg.dsh?.client?.platform === 'web') {
    const clientPath = join(dir, 'lib', 'client.js')
    if (!existsSync(clientPath)) {
      errors.push(`${organ.name}: missing built lib/client.js`)
    } else {
      const code = readFileSync(clientPath, 'utf8')
      let loaded = null
      vm.runInNewContext(code, {
        window: { __ModuleLoader__: { load: (e) => { loaded = e } } },
        console,
      })
      if (!loaded || loaded.id !== organ.name) {
        errors.push(`${organ.name}: invalid ModuleLoader client id (${loaded?.id})`)
      }
    }
  }
}

if (errors.length > 0) {
  console.error('✗ wunderkammer conformance FAILED:\n' + errors.map((e) => `  - ${e}`).join('\n'))
  process.exit(1)
}
console.log(
  `✓ wunderkammer conformance OK (organs=${STUDIO_ORGANS.length}, tools=${totalTools}, routes=${totalRoutes})`,
)
