/**
 * Curated built-in Sand3D 1.7.0 Meta-Pattern Starter Recipes (`tag: "pattern"`).
 *
 * Served read-only via `kitbox_list` / `kitbox_get` / `kitbox_fork` without
 * polluting user vault files on disk (a user-saved asset with the same slug
 * cleanly overrides the built-in pattern).
 */
import type { KitboxAssetMeta } from './store.ts'

export interface BuiltinPattern {
  meta: KitboxAssetMeta
  source: string
}

const BUILTIN_AT = '2026-12-19T00:00:00.000Z'

function makePattern(
  slug: string,
  entryDef: string,
  defs: string[],
  tags: string[],
  notes: string,
  source: string,
): BuiltinPattern {
  const clean = source.trimEnd() + '\n'
  return {
    meta: {
      slug,
      entryDef,
      defs,
      tags: ['pattern', ...tags],
      notes,
      chars: clean.length,
      updatedAt: BUILTIN_AT,
    },
    source: clean,
  }
}

export const BUILTIN_PATTERNS: readonly BuiltinPattern[] = [
  makePattern(
    'pattern_terrain_ridged',
    'scene',
    ['scene', 'terrain_patch'],
    ['terrain', 'landscape', 'starter'],
    'Multi-octave ridged Perlin terrain with slope/elevation vertex colors and flat center apron.',
    `import sand3d as s3d
import numpy as np

def scene():
    return s3d.group("ridged_terrain_scene", terrain_patch())

def terrain_patch():
    base = s3d.box("terrain_slab", 20_000, 20_000, 1_200)
    def height(x, y, z):
        r = np.hypot(x, y)
        apron = np.clip((r - 3_500.0) / 3_000.0, 0.0, 1.0)
        n1 = 1.0 - np.abs(s3d.noise(x / 7_500.0, y / 7_500.0, 0.0, seed=11))
        n2 = 1.0 - np.abs(s3d.noise(x / 2_800.0, y / 2_800.0, 0.0, seed=29))
        warp = 0.12 * np.sin(x / 4_000.0 + 0.7 * np.cos(y / 3_500.0))
        h = (n1 * 0.75 + n2 * 0.25 + warp) * apron
        return np.clip(h * 2.0 - 1.0, -1.0, 1.0)
    s3d.displace(base, amount=2_600, size=2_000, noise=height, direction="+Z", faces="top", step=750)
    def tint(x, y, z, n):
        zn = np.clip((z - 1_200.0) / 2_600.0, 0.0, 1.0)
        slope = 1.0 - np.clip(n[2], 0.0, 1.0)
        r = np.clip(0.24 + 0.34 * slope + 0.32 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        g = np.clip(0.36 - 0.12 * slope + 0.36 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        b = np.clip(0.20 + 0.16 * slope + 0.42 * np.maximum(0.0, zn - 0.68), 0.0, 1.0)
        return np.stack([r, g, b], axis=-1) if np.ndim(x) else (float(r), float(g), float(b))
    s3d.material(base, "rock", color=tint, roughness=0.88)
    return s3d.group("terrain_group", base)
`,
  ),
  makePattern(
    'pattern_water_surface',
    'scene',
    ['scene', 'water_sheet'],
    ['water', 'sea', 'starter'],
    'Directional s3d.waves (3-arg x,y,z) water surface with IOR/transmission and coastal depth tint.',
    `import sand3d as s3d
import numpy as np

def scene():
    return s3d.group("water_scene", water_sheet())

def water_sheet():
    sheet = s3d.box("water_surface", 16_000, 16_000, 600)
    w1 = s3d.waves(wavelength=3_600, direction=25, sharpness=0.35, spread=18, seed=3)
    w2 = s3d.waves(wavelength=1_400, direction=-40, sharpness=0.20, spread=25, seed=7)
    def swell(x, y, z):
        return np.clip(0.7 * w1(x, y, z) + 0.3 * w2(x, y, z), -1.0, 1.0)
    s3d.displace(sheet, amount=140, size=1_200, noise=swell, direction="+Z", faces="top", step=500)
    s3d.material(
        sheet,
        "water",
        color="#1b5e7a",
        roughness=0.08,
        opacity=0.86,
        transmission=0.72,
        ior=1.333,
        absorb="#0f3d52",
        absorb_distance=2_000,
    )
    return s3d.group("water_group", sheet)
`,
  ),
  makePattern(
    'pattern_russian_doll_building',
    'scene',
    ['scene', 'plinth_base', 'wall_shell', 'gable_roof'],
    ['architecture', 'building', 'russian-doll', 'starter'],
    'Russian-Doll architectural building: single scale constant S, symmetric mullions, local-origin sub-dolls.',
    `import sand3d as s3d

S = 1.0

def scene():
    base = plinth_base()
    walls = s3d.at(wall_shell(), z=int(300 * S))
    roof = s3d.at(gable_roof(), z=int(3_100 * S))
    return s3d.group("russian_doll_building", base, walls, roof)

def plinth_base():
    step = s3d.box("stone_plinth", int(4_800 * S), int(3_600 * S), int(300 * S))
    s3d.material(step, "concrete", color="#8c8a84")
    return s3d.group("plinth_group", step)

def wall_shell():
    body = s3d.box("main_walls", int(4_400 * S), int(3_200 * S), int(2_800 * S))
    s3d.material(body, "ceramic", color="#dfd6c5", roughness=0.85)
    trim = []
    for sx in (-1_300, 0, 1_300):
        win = s3d.at(s3d.box(f"window_frame_{sx}", int(620 * S), int(120 * S), int(980 * S)), x=int(sx * S), y=int(-1_600 * S), z=int(1_100 * S))
        s3d.material(win, "walnut", color="#4e3524")
        trim.append(win)
    return s3d.group("wall_group", body, *trim)

def gable_roof():
    roof = s3d.wedge("gable_cap", int(4_900 * S), int(3_700 * S), int(1_400 * S), top=int(240 * S))
    s3d.material(roof, "copper", color="#4a6e63", roughness=0.55)
    return s3d.group("roof_group", roof)
`,
  ),
  makePattern(
    'pattern_fk_figure_rig',
    'scene',
    ['scene', 'build_arm'],
    ['character', 'rig', 'joints', 'starter'],
    'Place-first-then-joint FK rig using s3d.local() frames and fresh mirrored limbs (never copy() jointed parts).',
    `import sand3d as s3d

def scene():
    torso = s3d.cylinder("torso", 260, 440)
    s3d.material(torso, "oak", color="#b88d5c")
    head = s3d.at(s3d.sphere("head", 190), z=460)
    s3d.material(head, "oak", color="#c69d6d")
    left_arm = build_arm("L", -1, torso)
    right_arm = build_arm("R", 1, torso)
    return s3d.group("fk_figure_rig", torso, head, left_arm, right_arm)

def build_arm(side, sign, torso):
    sx = sign * 165
    upper = s3d.at(s3d.cylinder(f"upper_arm_{side}", 72, 240), x=sx, z=190)
    s3d.material(upper, "walnut", color="#6f4e37")
    fore = s3d.at(s3d.cylinder(f"forearm_{side}", 60, 220), x=sx, z=-30)
    s3d.material(fore, "oak", color="#b88d5c")
    arm_grp = s3d.group(f"arm_{side}", upper, fore)
    s3d.joint(f"shoulder_{side}", arm_grp, on=s3d.local(torso, x=sx, z=410), kind="revolute", axis="+X", range=(-120, 120))
    s3d.joint(f"elbow_{side}", fore, on=s3d.local(upper, z=10), kind="revolute", axis="+X", range=(-135, 10))
    return arm_grp
`,
  ),
]

export const BUILTIN_PATTERN_MAP: ReadonlyMap<string, BuiltinPattern> = new Map(
  BUILTIN_PATTERNS.map((p) => [p.meta.slug, p]),
)
