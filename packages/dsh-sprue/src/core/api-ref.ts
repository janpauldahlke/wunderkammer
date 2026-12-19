/**
 * On-demand Sand3D 1.7.0 API reference (zero base system-prompt bloat).
 *
 * Eliminates blind introspection probes and verb/kwarg/preset/face mismatches
 * by returning compact, verified signatures and starter patterns by topic.
 */

export const SPRUE_API_TOPICS = [
  'all',
  'primitives',
  'placement',
  'materials',
  'lights',
  'joints',
  'terrain',
  'water',
  'gotchas',
] as const

export type SprueApiTopic = (typeof SPRUE_API_TOPICS)[number]

export interface SprueApiRef {
  ok: true
  sand3dVersion: string
  topic: SprueApiTopic
  availableTopics: readonly SprueApiTopic[]
  reference: string
}

const SECTIONS: Record<Exclude<SprueApiTopic, 'all'>, string> = {
  primitives: `## Primitives & Solids (z-up mm, all built resting on Z=0, diameters NOT radii)
- box(name, w, d, h) — centred in X/Y, Z in [0, h]
- cylinder(name, d, h) — diameter d (NOT radius!), Z in [0, h]
- cone(name, d, h, d2=0) — bottom diameter d, top diameter d2, Z in [0, h]
- sphere(name, d) — diameter d, resting on Z=0 (centre at Z=d/2)
- dome(name, d, h) — spherical cap, base diameter d, height h on Z=0
- torus(name, d, d_wire) — ring about Z on Z=0; centreline diameter d, wire diameter d_wire
- tube(name, d, d_in, h) — hollow cylinder, outer diameter d, inner diameter d_in, height h
- wedge(name, w, d, h, top=0) — tapered box narrowed on top
- extrude(name, profile, h=None, taper=0, twist=0, both=False, h2=None, on=None, until=None)
- revolve(name, profile, angle=360) — profile in (r, z) turned about Z (list of (r, z) pts ok)
- loft(name, *sections, follow=False, loop=False, tip='round', rings=0)
- station(z, w, d, x=0, y=0, n=2, taper=0) — loft section (superellipse at height z)
- sweep(name, profile, path, scale=1, twist=0, frenet=False, *, tip='round', rings=0)
- wire(name, path, d, closed=None, fillet=0, *, tip='round', rings=0)
- body(name, plan, top, bottom, n=2) | hull(name, points) | field(name, size, density, *, cell, level=0)
- Profiles: rect(w, d, r=0, chamfer=0), circle(d), ellipse(w, d), polygon(n, d), superellipse(w, d, n=2, taper=0), slot(l, d), poly(pts, fillet=0, chamfer=0), spline(pts, closed=False), arc(center=(0,0), r=1, start=0, end=360)
- Booleans & Edits: cut(ob, *tools), join(ob, *others), intersect(ob, tool), blend(ob, *others, r, step=None), merge(*obs), shell(ob, t, open=None), fillet(ob, r, edges='all'), chamfer(ob, d, edges='all'), hole(ob, d, on=(0,0), depth=None), pocket(ob, profile, depth=None, on=None), split(ob, frame, keep='above'), bend/twist/taper/smooth/soften/copy(ob, name=None)
- Hierarchy: group(name, *children), assembly(name, *children, **anchors), attach(handle, name, *children)`,

  placement: `## Placement, Frames & Distribution (degrees, mm)
- at(ob, x=None, y=None, z=None, rx=None, ry=None, rz=None, on=None, anchor=None, *, scale=None)
  - Sets only given axes (keeps others). anchor: "-Z", "+Y-Z", "bottom", "top-front", etc.
  - Passing a list of frames to on= consumes ob and returns a list of placed copies.
- transform(ob, x=0, y=0, z=0, rx=0, ry=0, rz=0, mirror=None) — additive parent-like move/mirror ("x", "yz")
- local(ob, x=0, y=0, z=0, rx=0, ry=0, rz=0) — frame in ob's own local space (great for joint pivots)
- ob.face(which) — frame of named face ("top", "bottom", "side", "cut") or direction ("+Z", "-X", "+Y")
- ob.edge(which) — path along named edges ("top", "cut", etc.) for wire/sweep/along
- bbox(ob, which) — frame on bounding box ("+Z", "+X-Y", "+X-Y+Z")
- scale(ob, s) — uniform scale about origin (s > 0)
- lay(ob, over, reach=None, *, step=None) — drape/seat part onto surface over
- snap(targets, points, direction=None) — project points onto surface frames
- Distributors (return Frames): ring(n, r, start=0, angle=360, on=None), grid(nx, ny=1, px=0, py=0, stagger=False, on=None), along(path, pitch=None, count=None, spin=0, span=(0,1)), scatter(n, size, seed=0, surface=False, on=None), phyllotaxis(n, d, h=0, angle=137.508, on=None), branches(length, d, levels=3, children=3, ...)`,

  materials: `## Materials & Vertex Colors
- material(ob, kind, color=None, roughness=None, metallic=None, opacity=None, emission=None, absorb=None, absorb_distance=None, thickness='auto', ior=None, transmission=None, scatter=None, scatter_distance=None, scatter_anisotropy=None)
- Presets (kind):
  oak, walnut, pine, birch, steel, brushed_steel, chrome, aluminium, brass, copper,
  painted_metal, plastic, glossy_plastic, rubber, glass, ceramic, fabric, velvet,
  leather, marble, concrete, bark, leaf, moss, grass, rock, soil, sand, water,
  snow, foam, smoke, fog, light
- Use opacity= (0..1, NOT alpha=!) and transmission= (0..1, with ior= e.g. 1.333 for water, 1.5 for glass).
- color: sRGB "#rrggbb", (r, g, b) in [0, 1], OR a pure deterministic callable:
  - Signature: color(x, y, z) or color(x, y, z, n) or color(x, y, z, n, u) — NO *args/**kwargs/kw-only.
  - Array call receives float64 x, y, z, u of shape (k,) and n of shape (3, k); MUST return NumPy float array of shape (k, 3) in [0, 1] (clipped with np.clip).
  - Scalar fallback returns "#rrggbb" or (r, g, b) in [0, 1]. Both forms must agree!`,

  lights: `## Lights (KHR_lights_punctual in GLB)
- light(name, kind='point', lm=None, lux=None, color='#ffffff', angle=None, blend=None, shadow=True, size=None)
- Shines along its own -Z; orient with at(..., rx=..., ry=..., rz=...). Hang inside group/assembly like a part.
- kind='point' — uses lm= (lumens, default 800; 250 small lamp). Do NOT pass lux=.
- kind='spot'  — uses lm= (default 800), angle= (cone degrees 1..179, default 45), blend= (0..1, default 0.15).
- kind='sun'   — uses lux= (studio scenes: 1.5..4.0; outdoor bright: 4..8; sand3d default 100_000 is raw physical noon lux — NEVER use 100_000 in studio scenes or it clips to white! NEVER pass lm=), angle= (0.53 default, 0 sharp). Only rotation matters.
- kind='ambient' — uses lux= (default 10_000); exported in USD, omitted in GLB.
- shadow=False makes a fill light.`,

  joints: `## Joints & Posing (Articulated Assemblies)
- joint(name, child, on, kind='revolute', axis='normal', range=None, follows=None, ratio=1)
  - Place child FIRST with at(), then attach joint using a frame read on the parent (parent.face(...), s3d.local(parent, ...), s3d.bbox(parent, ...)).
  - kind: 'revolute' (range=(min_deg, max_deg) containing 0), 'continuous' (no range), 'prismatic' (range in mm containing 0), 'free'.
  - axis: 'normal' (frame's +Z) or direction string ('+X', '-Z', etc.) in parent space.
  - follows: child or joint name, scaled by ratio (no range).
- pose(ob, value, joint=None) — move joint to value (deg or mm, within range; 0 is rest). Returns ob.`,

  terrain: `## Terrain Meta-Pattern (Ridged Heightfield + Slope/Elevation Color)
- displace(ob, amount, size, noise='perlin', octaves=1, seed=0, direction='normal', fade=None, *, faces=None, coords='local', step=None)
- Named noises: 'perlin', 'cells', 'ridged', 'turbulence'.
- Callable noise: receives float64 arrays (x, y, z) in local mm; MUST return same-shaped finite ndarray in [-1, 1]! (Keep octaves=1, seed=0; compose noise inside callback with s3d.noise(x, y, z, seed=..., kind=...)).
- Use faces='top' and direction='+Z' on a base box so sides/bottom stay clean; pass explicit step= on large terrains (> 500k faces raises).
- Starter snippet (200 m × 200 m ridged hill):
\`\`\`python
def terrain():
    base = s3d.box("terrain", 200_000, 200_000, 4_000)
    def height(x, y, z):
        n1 = 1.0 - np.abs(s3d.noise(x / 60_000, y / 60_000, 0, seed=1))
        n2 = s3d.noise(x / 18_000, y / 18_000, 0, seed=2)
        return np.clip((n1 * 0.75 + n2 * 0.25) * 2.0 - 1.0, -1.0, 1.0)
    s3d.displace(base, amount=14_000, size=12_000, noise=height, direction="+Z", faces="top", step=4_000)
    def tint(x, y, z, n):
        z_norm = np.clip((z - 4_000) / 14_000, 0.0, 1.0)
        slope = 1.0 - np.clip(n[2], 0.0, 1.0)
        r = np.clip(0.24 + 0.35 * slope + 0.35 * np.maximum(0.0, z_norm - 0.7), 0.0, 1.0)
        g = np.clip(0.38 - 0.10 * slope + 0.45 * np.maximum(0.0, z_norm - 0.7), 0.0, 1.0)
        b = np.clip(0.20 + 0.18 * slope + 0.55 * np.maximum(0.0, z_norm - 0.7), 0.0, 1.0)
        return np.stack([r, g, b], axis=-1) if np.ndim(x) else (float(r), float(g), float(b))
    s3d.material(base, "rock", color=tint, roughness=0.88)
    return s3d.group("terrain_group", base)
\`\`\``,

  water: `## Water Meta-Pattern (s3d.waves + Transmission/Absorption)
- waves(wavelength, direction=None, centers=None, sharpness=0, spread=0, decay=None, phase=0, seed=0)
  - Returns a bounded height-field callable \`w(x, y, z)\` (3 positional args!) in local mm (values in [-1, 1]); direction/phase/spread in degrees, sharpness in [0, 1].
- Starter snippet (water sheet with directional swell):
\`\`\`python
def water():
    sheet = s3d.box("water_surface", 120_000, 120_000, 1_500)
    w1 = s3d.waves(wavelength=9_000, direction=25, sharpness=0.35, spread=18, seed=3)
    w2 = s3d.waves(wavelength=3_200, direction=-40, sharpness=0.2, spread=25, seed=7)
    def swell(x, y, z):
        return np.clip(0.7 * w1(x, y, z) + 0.3 * w2(x, y, z), -1.0, 1.0)
    s3d.displace(sheet, amount=350, size=3_000, noise=swell, direction="+Z", faces="top", step=2_500)
    s3d.material(sheet, "water", color="#1b5e7a", roughness=0.08, opacity=0.85, transmission=0.75, ior=1.333, absorb="#0f3d52", absorb_distance=3_000)
    return s3d.group("water_group", sheet)
\`\`\``,

  gotchas: `## High-Frequency Gotchas (Read Before Patching!)
1. Entry function: runner calls top-level \`def scene()\` (or \`def main()\`, else first zero-arg def). Put \`def scene():\` at the top and return a root \`s3d.group(...)\`.
2. Diameters, NOT radii: \`cylinder(name, d, h)\`, \`cone(name, d, h, d2=0)\`, \`sphere(name, d)\`, \`torus(name, d, d_wire)\`, \`circle(d)\` all take DIAMETER.
3. Face names: box/cylinder/cone/extrude have \`"top"\`, \`"bottom"\`, \`"side"\` (or direction \`"+Z"\`, \`"-Z"\`, \`"+X"\`, \`"-X"\`, \`"+Y"\`, \`"-Y"\`); sweep/loft caps use direction \`"+Z"\`/\`"-Z"\` or \`"start"\`/\`"end"\`/\`"side"\`. Read \`ob.face(...)\` BEFORE \`displace()\`.
4. \`cut(ob, *tools)\` CONSUMES its tool solids! If reusing a cutter, pass \`s3d.copy(tool)\` or \`s3d.at(tool, on=[frames])\`.
5. \`material(..., opacity=0.5)\` — NEVER \`alpha=\`!
6. \`light(..., kind='sun', lux=100_000)\` — sun/ambient take \`lux=\`, point/spot take \`lm=\`!
7. \`displace\` callable MUST return finite ndarray strictly in \`[-1, 1]\` and keep \`octaves=1, seed=0\`.
8. Vertex \`color=\` callable MUST return shape \`(k, 3)\` in \`[0, 1]\` for array inputs and \`(r, g, b)\` or \`"#rrggbb"\` for scalar probe.
9. Allowed imports ONLY: \`sand3d\`, \`numpy\`, \`math\`, \`random\`. No \`eval\`, \`exec\`, \`open\`, or dunder attrs other than \`__version__\`.`,
}

export function getSprueApiRef(topic?: string): SprueApiRef {
  const key = (topic ?? 'all').trim().toLowerCase() as SprueApiTopic
  const valid: SprueApiTopic = (SPRUE_API_TOPICS as readonly string[]).includes(key) ? key : 'all'
  const reference =
    valid === 'all'
      ? (Object.values(SECTIONS) as string[]).join('\n\n')
      : SECTIONS[valid]
  return {
    ok: true,
    sand3dVersion: '1.7.0',
    topic: valid,
    availableTopics: SPRUE_API_TOPICS,
    reference,
  }
}
