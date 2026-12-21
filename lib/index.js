/**
 * wunderkammer — Umbrella 3D Studio Module Registry (`v0.1.0`).
 *
 * Canonical manifest of the 5 composable DeepSeek Harness (`dsh`) Studio organs
 * for Wunderkammer (model-kit & diorama craft), paired with external MIT
 * `dsh-cache-pilot` mounted headless.
 */

export const NAME = 'wunderkammer'
export const VERSION = '0.1.0'
export const DEFAULT_PORT = 3089

export const STUDIO_MODES = Object.freeze(['plan', 'build', 'review'])

export const STUDIO_ORGANS = Object.freeze(
  [
    {
      name: 'dsh-wunderkammer-shell',
      version: '0.1.0',
      layer: 'shell',
      serviceKey: 'wunderkammerShell',
      description:
        'Zero-fork preset-wunderkammer (no shell/bash), Workshop/Brass/Slate theme tokens, Projects shelf (~/Wunderkammer/Projects/), and Studio Start Desk.',
    },
    {
      name: 'dsh-wright',
      version: '0.1.0',
      layer: 'control',
      serviceKey: 'wright',
      description:
        'Cache-safe 3D Studio conductor (Baumeister): Plan/Build/Review postures, compaction-proof SceneBrief, hard .dsh/* store shield, and bounded QA self-repair.',
    },
    {
      name: 'dsh-sprue',
      version: '0.1.1',
      layer: 'craft',
      serviceKey: 'sprue',
      description:
        'Single-asset parametric Sand3D drafter (Dust), deterministic Blender/bpy sidecar compiler, surgical @part/@face editor, and Three.js viewer stage.',
    },
    {
      name: 'dsh-kitbox',
      version: '0.1.0',
      layer: 'vault',
      serviceKey: 'kitbox',
      description:
        'Spare-parts vault (Teilekiste) storing named reusable Musterstück Sand3D assets drafted one at a time on dsh-sprue without clobbering the live scene.',
    },
    {
      name: 'dsh-plinth',
      version: '0.1.0',
      layer: 'scene',
      serviceKey: 'plinth',
      description:
        'Diorama display base (Dioramasockel): deterministic seeded layout scatter (grid, ring, vogel-spiral, poisson, line) and collision-free multi-asset scene composition.',
    },
    {
      name: 'dsh-reel',
      version: '0.1.0',
      layer: 'cinema',
      serviceKey: 'reel',
      description:
        'Live diorama choreography & cinematography layer: declarative named reels, 60 FPS Three.js AnimationMixer player (The Reel tab + /api/reel/player pop-out), Free Orbit / Director Cut camera, and 10 ms collision & sightline linting.',
    },
  ].map((entry) => Object.freeze(entry)),
)

export const STUDIO_EXTERNAL_PLUGINS = Object.freeze(
  [
    {
      name: 'dsh-cache-pilot',
      localPath: '/home/hagbard/dev/dsh-cache-pilot',
      spec: 'dsh-cache-pilot@0.2.0',
      layer: 'control',
      license: 'MIT',
      defaultConfig: Object.freeze({ uiMode: 'headless' }),
      description:
        'Standalone MIT KV-cache warmth meter, smart compaction router, and CR-CP-02 local/Akqui $0 cost guard mounted headless.',
    },
    {
      name: 'dsh-echo',
      localPath: '/home/hagbard/dev/dsh-echo',
      spec: 'dsh-echo@0.1.1',
      layer: 'memory',
      license: 'MIT',
      defaultConfig: Object.freeze({
        mode: 'full',
        defaultScope: 'global',
        vaultDir: '~/.dsh-wunderkammer/echo',
        minSameCourseAnchors: 1,
        minBridgeAnchors: 2,
        maxHotSeats: 5,
        maxHotTokens: 400,
      }),
      description:
        'Standalone affirmative craft & taste memory leaf (node:sqlite FTS5 + 4-Pin Petri net) mounted headless in global low-threshold studio mode.',
    },
  ].map((entry) => Object.freeze(entry)),
)

export function getStudioOrgan(packageName) {
  if (typeof packageName !== 'string') return null
  const needle = packageName.trim()
  return STUDIO_ORGANS.find((organ) => organ.name === needle) ?? null
}

export function probeStudioUmbrella() {
  return {
    ok: true,
    name: NAME,
    version: VERSION,
    port: DEFAULT_PORT,
    organCount: STUDIO_ORGANS.length,
    organs: STUDIO_ORGANS.map((o) => `${o.name}@${o.version}`),
  }
}
