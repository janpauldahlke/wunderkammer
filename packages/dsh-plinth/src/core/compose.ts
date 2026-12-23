/**
 * dsh-plinth collision-free multi-asset scene composer.
 *
 * Replaces ad-hoc splice_merge.py scripts forever: takes named Kitbox assets
 * and explicit placements, deterministically namespaces every asset's top-level
 * def identifiers (`kb_<slug>__<def>`), hoists imports once, and emits a clean
 * `def scene():` Sand3D program ready for dsh-sprue compilation.
 */

export interface ComposableAsset {
  slug: string
  entryDef: string
  source: string
}

export interface ScenePlacement {
  asset: string
  x: number
  y: number
  z?: number
  rz?: number
  scale?: number
}

export interface GroundSpec {
  widthMm: number
  depthMm: number
  thicknessMm?: number
  color?: string
  material?: string
}

export interface SunSpec {
  x?: number
  y?: number
  z?: number
  lm?: number
  color?: string
  shadow?: boolean
}

export interface ComposeSceneInput {
  assets: ComposableAsset[]
  placements: ScenePlacement[]
  ground?: GroundSpec | null
  sun?: SunSpec | null
}

const DEF_RE = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/gm
const PREFERRED_ROOTS = new Set(['scene', 'main', 'root'])
const TOP_CONST_RE = /^([A-Za-z_]\w*)\s*=(?!=)/gm

function isCallableZeroArg(rawParams: string): boolean {
  const cleaned = rawParams.replace(/#[^\n]*/g, '').trim()
  if (!cleaned) return true
  for (const part of cleaned.split(',')) {
    const p = part.trim()
    if (!p || p === '/' || p === '*' || p.startsWith('*')) continue
    if (!p.includes('=')) return false
  }
  return true
}
const SKIP_CONST_NAMES = new Set(['s3d', 'np', 'math', 'random', 'sand3d', 'numpy'])
const IMPORT_LINE_RE = /^(?:import\s+\S.*|from\s+\S+\s+import\s+.*)$/gm
const SAFE_EXTRA_IMPORT_RE =
  /^(?:from\s+(?:sand3d|numpy|math|random)(?:\.\w+)*\s+import\s+\S.*|import\s+(?:sand3d|numpy|math|random)(?:\.\w+)*(?:\s+as\s+[A-Za-z_]\w*)?)$/
const STANDARD_IMPORTS = new Set([
  'import sand3d as s3d',
  'import numpy as np',
  'import math',
  'import random',
])

/**
 * Injective slug -> Python identifier prefix mapping (A1).
 * Pure `[A-Za-z0-9_]+` slugs keep `kb_<slug>` for backwards compatibility;
 * any slug containing `-` or other characters uses the disjoint `kbx_` prefix
 * with prefix-free escaping (`_` -> `_u`, `-` -> `_d`, other -> `_x<hex>_`)
 * so distinct slugs such as `a-b`, `a_b`, and `a_db` can NEVER collide.
 */
function sanitizePrefix(slug: string): string {
  if (/^[A-Za-z0-9_]+$/.test(slug)) {
    return `kb_${slug}`
  }
  let escaped = ''
  for (const ch of slug) {
    if (ch === '_') escaped += '_u'
    else if (ch === '-') escaped += '_d'
    else if (/[A-Za-z0-9]/.test(ch)) escaped += ch
    else escaped += `_x${ch.codePointAt(0)!.toString(16)}_`
  }
  return `kbx_${escaped}`
}

/**
 * Normalize per-asset `s3d.facets(..., smooth=True|False)` calls so combining
 * assets with different smooth defaults never triggers Sand3D's global facets
 * conflict (`ValueError: facets: this program shades fixed counts with ...`).
 */
export function normalizeAssetFacets(source: string): string {
  return source
    .replace(/\bs3d\.facets\(\s*smooth\s*=\s*(?:True|False)\s*\)/g, 'pass')
    .replace(/(\bs3d\.facets\([^)]*?),\s*smooth\s*=\s*(?:True|False)\b/g, '$1')
    .replace(/(\bs3d\.facets\()\s*smooth\s*=\s*(?:True|False)\s*,\s*/g, '$1')
}

/**
 * Extract safe whitelisted extra imports (`from math import ...`, aliases),
 * strip import lines, normalize conflicting `s3d.facets(smooth=...)` calls,
 * and rewrite all top-level `def <name>` definitions and bare identifier calls
 * to `<prefix>__<name>`, avoiding string/comment corruption.
 */
export function namespaceAssetSource(
  slug: string,
  source: string,
): { prefix: string; entryFn: string; defs: string[]; zeroArgDefs: string[]; imports: string[]; body: string } {
  const prefix = sanitizePrefix(slug)
  const imports: string[] = []
  const strippedRaw = source.replace(IMPORT_LINE_RE, (line) => {
    const trimmed = line.trim()
    if (!STANDARD_IMPORTS.has(trimmed) && SAFE_EXTRA_IMPORT_RE.test(trimmed) && !imports.includes(trimmed)) {
      imports.push(trimmed)
    }
    return ''
  })
  const stripped = normalizeAssetFacets(strippedRaw).trim()
  const defs: string[] = []
  const zeroArgDefs: string[] = []
  DEF_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = DEF_RE.exec(stripped)) !== null) {
    const dname = m[1]!
    if (!defs.includes(dname)) defs.push(dname)
    if (isCallableZeroArg(m[2] ?? '') && !zeroArgDefs.includes(dname)) zeroArgDefs.push(dname)
  }
  if (defs.length === 0) {
    throw new Error(`plinth: asset "${slug}" defines no top-level functions`)
  }
  const resolvedRoot =
    zeroArgDefs.find((d) => PREFERRED_ROOTS.has(d)) ?? zeroArgDefs[0] ?? defs[0]!
  const renameMap = new Map<string, string>(defs.map((d) => [d, `${prefix}__${d}`]))
  TOP_CONST_RE.lastIndex = 0
  while ((m = TOP_CONST_RE.exec(stripped)) !== null) {
    const cname = m[1]!
    if (!SKIP_CONST_NAMES.has(cname) && !renameMap.has(cname)) {
      renameMap.set(cname, `${prefix}__${cname}`)
    }
  }

  // Tokenize Python lines preserving comments and string literals verbatim
  let out = ''
  let i = 0
  let parenDepth = 0
  const n = stripped.length
  while (i < n) {
    const ch = stripped[i]!
    if (ch === '#') {
      const nl = stripped.indexOf('\n', i)
      const end = nl === -1 ? n : nl + 1
      out += stripped.slice(i, end)
      i = end
      continue
    }
    if (ch === '"' || ch === "'") {
      const isTriple = stripped[i + 1] === ch && stripped[i + 2] === ch
      const delim = isTriple ? ch.repeat(3) : ch
      let j = i + delim.length
      while (j < n) {
        if (!isTriple && stripped[j] === '\\') {
          j += 2
          continue
        }
        if (stripped.startsWith(delim, j)) {
          j += delim.length
          break
        }
        j++
      }
      out += stripped.slice(i, j)
      i = j
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      parenDepth++
      out += ch
      i++
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      parenDepth = Math.max(0, parenDepth - 1)
      out += ch
      i++
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      const prev = i > 0 ? stripped[i - 1]! : ''
      let j = i + 1
      while (j < n && /[A-Za-z0-9_]/.test(stripped[j]!)) j++
      const word = stripped.slice(i, j)
      // Skip kwarg keys like `foo(COLOR=...)` inside parentheses/calls
      let k = j
      while (k < n && (stripped[k] === ' ' || stripped[k] === '\t')) k++
      const isKwargKey = parenDepth > 0 && stripped[k] === '=' && stripped[k + 1] !== '='
      const mapped = prev !== '.' && !isKwargKey ? renameMap.get(word) : undefined
      out += mapped ?? word
      i = j
      continue
    }
    out += ch
    i++
  }

  return {
    prefix,
    entryFn: `${prefix}__${resolvedRoot}`,
    defs,
    zeroArgDefs,
    imports,
    body: out.trim(),
  }
}

export function composeSceneProgram(input: ComposeSceneInput): {
  source: string
  assetCount: number
  placementCount: number
} {
  if (input.placements.length === 0 && !input.ground) {
    throw new Error('plinth: composeSceneProgram requires at least one placement or a ground spec')
  }

  const assetMap = new Map<string, { entryFn: string; body: string }>()
  const seenPrefixes = new Map<string, string>()
  const extraImports: string[] = []
  for (const a of input.assets) {
    const ns = namespaceAssetSource(a.slug, a.source)
    const prevSlug = seenPrefixes.get(ns.prefix)
    if (prevSlug !== undefined && prevSlug !== a.slug) {
      throw new Error(
        `plinth: identifier prefix collision "${ns.prefix}" between distinct slugs "${prevSlug}" and "${a.slug}"`,
      )
    }
    seenPrefixes.set(ns.prefix, a.slug)
    for (const imp of ns.imports) {
      if (!extraImports.includes(imp)) extraImports.push(imp)
    }
    // Honor explicit entryDef only when it is callable with 0 args (heals legacy
    // Kitbox assets whose stored entryDef pointed at a parameterized helper def).
    const useExplicit = a.entryDef && ns.zeroArgDefs.includes(a.entryDef)
    const entryFn = useExplicit ? `${ns.prefix}__${a.entryDef}` : ns.entryFn
    assetMap.set(a.slug, { entryFn, body: ns.body })
  }

  const lines: string[] = [
    'import sand3d as s3d',
    'import numpy as np',
    'import math',
    'import random',
    ...extraImports,
    '',
    'def scene():',
    '    items = []',
  ]

  if (input.ground) {
    const w = Math.max(100, Math.round(input.ground.widthMm))
    const d = Math.max(100, Math.round(input.ground.depthMm))
    const t = Math.max(10, Math.round(input.ground.thicknessMm ?? 200))
    const color = input.ground.color ?? '#d8dde2'
    const mat = input.ground.material ?? 'concrete'
    lines.push(`    ground = s3d.at(s3d.box("plinth_ground", ${w}, ${d}, ${t}), z=${-t})`)
    lines.push(`    s3d.material(ground, ${JSON.stringify(mat)}, color=${JSON.stringify(color)})`)
    lines.push('    items.append(ground)')
  }

  if (input.sun) {
    const sx = Math.round(input.sun.x ?? -45_000)
    const sy = Math.round(input.sun.y ?? -45_000)
    const sz = Math.round(input.sun.z ?? 60_000)
    const lm = Math.round(input.sun.lm ?? 250_000)
    const color = input.sun.color ?? '#fff1dc'
    const shadow = input.sun.shadow === true ? 'True' : 'False'
    lines.push(
      `    sun = s3d.at(s3d.light("plinth_sun", lm=${lm}, color=${JSON.stringify(color)}, shadow=${shadow}), x=${sx}, y=${sy}, z=${sz})`,
    )
    lines.push('    items.append(sun)')
  }

  for (let i = 0; i < input.placements.length; i++) {
    const p = input.placements[i]!
    const entry = assetMap.get(p.asset)
    if (!entry) {
      throw new Error(`plinth: placement[${i}] references unknown asset "${p.asset}"`)
    }
    const args: string[] = [`x=${p.x}`, `y=${p.y}`, `z=${p.z ?? 0}`]
    if (p.rz !== undefined && p.rz !== 0) args.push(`rz=${p.rz}`)
    if (p.scale !== undefined && p.scale !== 1) args.push(`scale=${p.scale}`)
    const groupName = JSON.stringify(`${p.asset}_${i}`)
    lines.push(`    items.append(s3d.group(${groupName}, s3d.at(${entry.entryFn}(), ${args.join(', ')})))`)
  }

  lines.push('    return s3d.group("wunderkammer_scene", *items)')
  lines.push('')

  for (const [, entry] of assetMap) {
    lines.push(entry.body)
    lines.push('')
  }

  return {
    source: lines.join('\n').trimEnd() + '\n',
    assetCount: assetMap.size,
    placementCount: input.placements.length,
  }
}
