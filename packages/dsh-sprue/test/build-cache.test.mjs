/**
 * BuildCache — content-addressed in-memory LRU keyed sha256(program source).
 * Pure module, tested against lib/core.mjs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { BuildCache, programKey } = await import(new URL('../lib/core.mjs', import.meta.url).href)

const entry = (n) => ({ glb: new Uint8Array([n]), parts: [], totalBboxMm: null })

test('programKey: stable sha256 hex of the source, sensitive to any change', () => {
  const k1 = programKey('def main(): pass')
  const k2 = programKey('def main(): pass')
  const k3 = programKey('def main(): pass ') // trailing space ⇒ different key
  assert.equal(k1, k2)
  assert.notEqual(k1, k3)
  assert.match(k1, /^[0-9a-f]{64}$/)
})

test('BuildCache: set/get round-trips, miss returns undefined', () => {
  const c = new BuildCache(10)
  c.set('k', entry(1))
  assert.ok(c.get('k'))
  assert.equal(c.get('nope'), undefined)
  assert.equal(c.size, 1)
})

test('BuildCache: evicts least-recently-used beyond capacity; get refreshes recency', () => {
  const c = new BuildCache(2)
  c.set('a', entry(1))
  c.set('b', entry(2))
  assert.ok(c.get('a'), 'a is read → becomes most-recently-used, b is now LRU')
  c.set('c', entry(3)) // over capacity → evicts b
  assert.ok(c.get('a'), 'a survives (was refreshed)')
  assert.equal(c.get('b'), undefined, 'b evicted (least recently used)')
  assert.ok(c.get('c'))
  assert.equal(c.size, 2)
})

test('BuildCache: clear empties it', () => {
  const c = new BuildCache(5)
  c.set('a', entry(1))
  c.set('b', entry(2))
  c.clear()
  assert.equal(c.size, 0)
  assert.equal(c.get('a'), undefined)
})