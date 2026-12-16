#!/usr/bin/env node
// scripts/verify-conformance.mjs — Ivory Tower Seam Laws gate for dsh-sprue.
//
// Enforces (adapted from dsh-cache-pilot for a tool-registering plugin):
// 1. Manifest & Bundle Metadata (main, exports, files hygiene, dsh.bundle.patch, dsh.client.platform).
// 2. Client Bundle Isolation (window.__ModuleLoader__.load CJS wrapper, zero .css sidecars,
//    only allowed PLATFORM_EXTERNALS / @deepseek-ai/ requires).
// 3. Host Face Hygiene & ctx.effect Disposer Law (zero @deepseek-ai/* runtime imports in lib/index.js
//    and lib/core.mjs; every ctx.effect(fn) returns a teardown function; webServer.register uses handler).
// 4. Raw Wire JSON Schema Law — every registered tool declares root { type: "object",
//    additionalProperties: false } and output { schema: { type: "object" }, render }.
// 5. Around-Dispatch Waterfall Law (tools/execute, agent/pre-step, llm/stream delegate cleanly).
// 6. Optional Tracked lib/ Sync Gate (pass --check-git).
import { execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '..')
const checkGit = process.argv.includes('--check-git')

const ALLOWED_CLIENT_REQUIRES = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
])

function isAllowedClientRequire(specifier) {
  return ALLOWED_CLIENT_REQUIRES.has(specifier) || specifier.startsWith('@deepseek-ai/')
}

async function main() {
  /** @type {string[]} */
  const errors = []
  const pkgPath = join(repoRoot, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const pkgName = pkg.name

  // 1. Manifest & files hygiene
  if (pkg.main !== 'lib/index.js' && pkg.main !== './lib/index.js') {
    errors.push(`${pkgName}: package.json#main must be "lib/index.js" (got ${JSON.stringify(pkg.main)})`)
  }
  for (const exp of ['.', './core', './client', './package.json']) {
    if (!pkg.exports?.[exp]) {
      errors.push(`${pkgName}: package.json#exports must include "${exp}"`)
    }
  }
  if (!pkg.dsh?.bundle?.patch || pkg.dsh?.client?.platform !== 'web') {
    errors.push(`${pkgName}: package.json#dsh must declare dsh.bundle.patch and dsh.client.platform="web"`)
  }
  const filesList = Array.isArray(pkg.files) ? pkg.files : []
  for (const forbidden of ['src', 'src/', 'agent', 'agent/', '.dsh', 'operator', 'operator/', 'sidecar', 'sidecar/', 'sidecar/venv', 'sidecar/venv/']) {
    if (filesList.includes(forbidden)) {
      errors.push(`${pkgName}: package.json#files must never include "${forbidden}"`)
    }
  }
  const patchRel = String(pkg.dsh?.bundle?.patch ?? '').replace(/^\.\//, '')
  if (!patchRel || !existsSync(join(repoRoot, patchRel))) {
    errors.push(`${pkgName}: missing cordis patch file "${patchRel}"`)
  }

  // 2. Client bundle wrapper + external require audit in isolated VM
  const clientPath = join(repoRoot, 'lib', 'client.js')
  if (!existsSync(clientPath)) {
    errors.push(`${pkgName}: missing built client bundle lib/client.js`)
  } else {
    const clientCode = readFileSync(clientPath, 'utf8')
    if (!clientCode.startsWith('window.__ModuleLoader__.load(')) {
      errors.push(`${pkgName}: lib/client.js does not start with window.__ModuleLoader__.load(`)
    }
    const strippedFooter = clientCode.replace(/\n\/\/# sourceMappingURL=[^\n]+\s*$/, '').trimEnd()
    if (!strippedFooter.endsWith('return module.exports; } });')) {
      errors.push(`${pkgName}: lib/client.js does not end with standard ModuleLoader footer`)
    }

    let loaded = null
    const sandbox = {
      window: {
        __ModuleLoader__: {
          load(entry) {
            loaded = entry
          },
        },
      },
      console,
    }
    vm.runInNewContext(clientCode, sandbox, { filename: clientPath })
    if (!loaded || loaded.id !== pkg.name || typeof loaded.factory !== 'function') {
      errors.push(`${pkgName}: lib/client.js registered invalid ModuleLoader id (${loaded?.id})`)
    } else {
      const stubRequire = (id) => {
        if (id.endsWith('.css')) {
          errors.push(`${pkgName}: lib/client.js requires forbidden CSS sidecar "${id}"`)
        }
        if (!isAllowedClientRequire(id)) {
          errors.push(`${pkgName}: lib/client.js requires non-platform module "${id}"`)
        }
        return new Proxy(
          function () {
            return null
          },
          {
            get(_t, prop) {
              if (prop === '__esModule') return true
              return () => null
            },
          },
        )
      }
      const clientExports = loaded.factory(stubRequire)
      if (typeof clientExports?.apply !== 'function') {
        errors.push(`${pkgName}: lib/client.js must export an apply(ctx) function`)
      }
    }
  }

  // 3. Host & Core zero @deepseek-ai/* runtime import check + Cordis probe
  for (const rel of ['lib/core.mjs', 'lib/index.js']) {
    const full = join(repoRoot, rel)
    if (!existsSync(full)) {
      errors.push(`${pkgName}: missing built artifact ${rel}`)
    } else {
      const code = readFileSync(full, 'utf8')
      if (/from\s+['"]@deepseek-ai\//.test(code) || /import\s*\(\s*['"]@deepseek-ai\//.test(code)) {
        errors.push(`${pkgName}: ${rel} contains forbidden runtime import of @deepseek-ai/*`)
      }
    }
  }

  const hostPath = join(repoRoot, 'lib', 'index.js')
  let toolCount = 0
  let routeCount = 0
  if (existsSync(hostPath)) {
    const hostMod = await import(pathToFileURL(hostPath).href)
    const applyFn = hostMod.apply ?? hostMod.default?.apply
    if (typeof applyFn !== 'function') {
      errors.push(`${pkgName}: lib/index.js must export apply(ctx)`)
    } else {
      /** @type {Array<() => void | Promise<void>>} */
      const disposers = []
      /** @type {Array<{ event: string, fn: (...args: any[]) => any, opts?: any }>} */
      const listeners = []

      const makeProbeCtx = (injected = new Set()) =>
        new Proxy(
          {
            config: {},
            logger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
            get(key) {
              return this[key]
            },
            effect(fn, label) {
              const d = fn()
              if (typeof d !== 'function') {
                errors.push(`${pkgName}: ctx.effect(${label ?? 'unnamed'}) did not return a teardown function`)
              } else {
                disposers.push(d)
              }
              return d
            },
            provide() {
              return () => {}
            },
            inject(deps, cb) {
              const next = new Set(injected)
              for (const d of Array.isArray(deps) ? deps : []) next.add(d)
              cb(makeProbeCtx(next))
              return () => {}
            },
            on(event, fn, opts) {
              listeners.push({ event, fn, opts })
              return () => {}
            },
            llm: {
              async *stream() {},
              listModels: () => [],
            },
          },
          {
            get(target, prop) {
              if (prop === 'webServer' || prop === 'tools') {
                if (!injected.has(prop)) {
                  throw new Error(`cannot get property "${String(prop)}" without inject`)
                }
                if (prop === 'webServer') {
                  return {
                    register(route) {
                      routeCount += 1
                      if (typeof route?.handler !== 'function') {
                        errors.push(`${pkgName}: webServer.register(${route?.path}) must use Node (req, res) handler`)
                      }
                      return () => {}
                    },
                  }
                }
                return {
                  guard() {
                    return () => {}
                  },
                  register(def) {
                    toolCount += 1
                    const p = def?.parameters
                    if (!p || p.type !== 'object' || p.additionalProperties !== false) {
                      errors.push(`${pkgName}: tool "${def?.name}" parameters must have root { type: "object", additionalProperties: false }`)
                    }
                    if (def?.output?.schema?.type !== 'object' || typeof def?.output?.render !== 'function') {
                      errors.push(`${pkgName}: tool "${def?.name}" output must declare { schema: { type: "object" }, render }`)
                    }
                    return () => {}
                  },
                }
              }
              return target[prop]
            },
          },
        )

      applyFn(makeProbeCtx())

      // 5. Around-dispatch waterfall delegation checks
      for (const { event, fn, opts } of listeners) {
        if (event === 'llm/stream') {
          if (!opts?.global) {
            errors.push(`${pkgName}: 'llm/stream' listener must pass { global: true }`)
          }
          const sentinel = (async function* () { yield { type: 'probe' } })()
          let nextCalled = false
          const frozenOpts = Object.freeze({
            purpose: 'chat',
            provider: 'openrouter',
            model: 'google/gemini-4-neon:floor',
            messages: Object.freeze([]),
          })
          const res = fn(frozenOpts, () => {
            nextCalled = true
            return sentinel
          })
          if (!nextCalled || res !== sentinel) {
            errors.push(`${pkgName}: 'llm/stream' listener failed to pass through non-compaction calls to next()`)
          }
        } else if (event === 'tools/execute') {
          const sentinel = { content: [{ type: 'text', text: 'ok' }], isError: false }
          let nextCalled = false
          const res = await fn({ name: 'probe', arguments: {} }, async () => {
            nextCalled = true
            return sentinel
          })
          if (!nextCalled || res !== sentinel) {
            errors.push(`${pkgName}: 'tools/execute' listener failed to delegate to next()`)
          }
        } else if (event === 'agent/pre-step') {
          const enterDecision = { kind: 'skip' }
          let nextCalled = false
          const res = await fn({ messages: [], turn: 1, step: 1 }, async () => {
            nextCalled = true
            return enterDecision
          })
          if (!nextCalled || res !== enterDecision) {
            errors.push(`${pkgName}: 'agent/pre-step' listener failed to delegate to next()`)
          }
        }
      }

      // Cleanly invoke all teardown disposers
      for (const dispose of disposers.reverse()) {
        await dispose()
      }
    }
  }

  // 6. Optional git sync gate for tracked lib/
  if (checkGit) {
    const libDiff = execSync('git status --porcelain -- lib', {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim()
    if (libDiff.length > 0) {
      errors.push(`Uncommitted or drifted files under lib/:\n${libDiff}`)
    }
  }

  if (errors.length > 0) {
    console.error(`\nCONFORMANCE FAILED (${errors.length} violation(s)):`)
    for (const err of errors) console.error(`  ✗ ${err}`)
    process.exit(1)
  }

  console.log(`✓ ${pkgName} conformance OK (sprueTools=${toolCount}, httpRoutes=${routeCount})`)
}

await main()