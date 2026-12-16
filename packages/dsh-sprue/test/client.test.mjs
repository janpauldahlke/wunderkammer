import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'

const clientPath = resolve(import.meta.dirname, '..', 'lib', 'client.js')

test('client face: ModuleLoader registration with apply export', () => {
  const code = readFileSync(clientPath, 'utf8')
  assert.ok(code.startsWith('window.__ModuleLoader__.load('), 'must start with ModuleLoader registration')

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
  vm.runInNewContext(code, sandbox, { filename: clientPath })

  assert.ok(loaded, 'ModuleLoader.load called')
  assert.equal(loaded.id, 'dsh-sprue')
  assert.equal(typeof loaded.factory, 'function')

  const stubRequire = (id) => {
    assert.ok(
      ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'].includes(id) ||
        id.startsWith('@deepseek-ai/'),
      `forbidden client require: ${id}`,
    )
    return new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === '__esModule') return true
        return () => null
      },
    })
  }
  const exports = loaded.factory(stubRequire)
  assert.equal(typeof exports.apply, 'function')
  assert.equal(exports.name, 'dsh-sprue')
})

test('client face: apply registers sidebar tab + panes through probe ctx', () => {
  const code = readFileSync(clientPath, 'utf8')
  let loaded = null
  vm.runInNewContext(code, {
    window: { __ModuleLoader__: { load(e) { loaded = e } } },
    console,
  })
  const stubRequire = () =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === '__esModule') return true
        return () => null
      },
    })
  const mod = loaded.factory(stubRequire)

  const registered = []
  const effects = []
  const ctx = {
    sidebarRightTabs: {
      register(def) {
        registered.push({ kind: 'tab', def })
        return () => {}
      },
    },
    slots: {
      register(opts, component) {
        registered.push({ kind: 'slot', opts, component })
        return () => {}
      },
      inject(slotName, reg) {
        return reg()
      },
    },
    effect(fn, label) {
      effects.push({ fn, label })
      return fn()
    },
  }

  mod.apply(ctx)

  assert.equal(registered.filter((r) => r.kind === 'tab').length, 1)
  assert.equal(registered.find((r) => r.kind === 'tab').def.kind, 'sprue')
  const slotNames = registered.filter((r) => r.kind === 'slot').map((r) => r.opts.name)
  assert.ok(slotNames.includes('sidebar.right.pane.tab'))
  assert.ok(slotNames.includes('sidebar.right.pane.tab.title'))
  assert.equal(effects.length, 1, 'single aggregated disposer')
  effects[0].fn() // teardown must not throw
})