import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STUDIO_ORGANS, STUDIO_EXTERNAL_PLUGINS, probeStudioUmbrella, getStudioOrgan } from '../lib/index.js'

test('wunderkammer umbrella manifest lists all 6 craft organs + headless cache-pilot', () => {
  assert.equal(STUDIO_ORGANS.length, 6)
  assert.deepEqual(
    STUDIO_ORGANS.map((o) => o.name),
    ['dsh-wunderkammer-shell', 'dsh-wright', 'dsh-sprue', 'dsh-kitbox', 'dsh-plinth', 'dsh-reel'],
  )
  assert.equal(STUDIO_EXTERNAL_PLUGINS.length, 1)
  assert.equal(STUDIO_EXTERNAL_PLUGINS[0].name, 'dsh-cache-pilot')
  assert.equal(getStudioOrgan('dsh-plinth')?.layer, 'scene')
  assert.equal(getStudioOrgan('dsh-reel')?.layer, 'cinema')
  assert.equal(probeStudioUmbrella().port, 3089)
})
