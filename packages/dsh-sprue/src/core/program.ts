/**
 * Pure program-text manipulation for `program.py` — read/patch named parts
 * without executing anything.
 *
 * Two laws honored here:
 * - Def-block law: a top-level (column-0) `def <name>(` block runs until the
 *   next top-level `def` or EOF, trailing whitespace trimmed.
 * - M0 Naming law: GLB node names come from Sand3D verb name arguments
 *   (`s3d.box("plate", ...)` or `s3d.box(name="plate", ...)`), NOT from `def`
 *   names. When Dust defines multiple named parts inside one `def`,
 *   `resolvePartContext` locates the owning verb statement and its enclosing
 *   `def` so `@part:<glbNode>` clicks always resolve to editable source.
 */

export interface PartSpan {
  name: string
  /** Character offset of the `def` line start. */
  start: number
  /** Character offset just past the last non-whitespace char of the block. */
  end: number
}

export interface VerbPartMatch {
  /** Part name passed as first positional string arg or `name=` keyword arg. */
  name: string
  /** Sand3D verb identifier (e.g. "box", "extrude", "cylinder", "group"). */
  verb: string
  /** Character offset of the call start in `source`. */
  callStart: number
  /** Character offset just past the closing `)` of the call in `source`. */
  callEnd: number
  /** 1-based start line of the statement owning this verb call. */
  lineStart: number
  /** 1-based end line of the statement owning this verb call. */
  lineEnd: number
  /** Full source line(s) owning this verb call. */
  snippet: string
}

export interface PartContext {
  /** Requested GLB node / part name. */
  partName: string
  /** Resolved source name (differs from partName when Blender `.001` suffix was stripped). */
  resolvedName: string
  /** Enclosing top-level `def` name (patch target for `patchPartSource`). */
  defName: string
  /** How the part was resolved: exact top-level `def` or verb name arg inside a `def`. */
  matchedBy: 'def' | 'verb'
  /** Full source of the enclosing `def` block (ready for `sprue_patch_part`). */
  defSource: string
  /** Specific statement/line(s) owning the verb call (equals `defSource` when `matchedBy === 'def'`). */
  snippet: string
  /** 1-based inclusive line range of the enclosing `def` block. */
  defLineStart: number
  defLineEnd: number
  /** 1-based inclusive line range of `snippet`. */
  lineStart: number
  lineEnd: number
  /** Sand3D verb name when `matchedBy === 'verb'`. */
  verb?: string
}

export interface PartLocationHint {
  defName: string
  matchedBy: 'def' | 'verb'
  lineStart: number
  lineEnd: number
  verb?: string
}

const DEF_LINE_RE = /^def\s+([A-Za-z_]\w*)\s*\(/gm
const BLENDER_DUP_RE = /\.\d{3}$/
const NON_PART_VERBS = new Set([
  'material',
  'color',
  'print',
  'len',
  'str',
  'int',
  'float',
  'range',
  'enumerate',
  'zip',
  'dict',
  'list',
  'tuple',
  'set',
  'getattr',
  'setattr',
  'hasattr',
])

/** Build an array of 0-based character offsets where each 1-based line begins. */
function buildLineStarts(source: string): number[] {
  const starts = [0]
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1)
  }
  return starts
}

/** O(log L) 1-based line number for a character offset using a precomputed table. */
function offsetToLineFast(lineStarts: readonly number[], offset: number): number {
  let lo = 0
  let hi = lineStarts.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (lineStarts[mid]! <= offset) lo = mid + 1
    else hi = mid - 1
  }
  return hi + 1
}

/** 1-based line number for a character offset in `source`. */
function offsetToLine(source: string, offset: number): number {
  let line = 1
  const limit = Math.min(offset, source.length)
  for (let i = 0; i < limit; i++) {
    if (source.charCodeAt(i) === 10) line++
  }
  return line
}

/** Expand `[start, end]` to full enclosing lines in `source` (without trailing newline). */
function fullLineSlice(
  source: string,
  start: number,
  end: number,
  lineStarts?: readonly number[],
): { text: string; lineStart: number; lineEnd: number } {
  let lineStartOffset = start
  while (lineStartOffset > 0 && source.charCodeAt(lineStartOffset - 1) !== 10) lineStartOffset--
  let lineEndOffset = end
  while (lineEndOffset < source.length && source.charCodeAt(lineEndOffset) !== 10) lineEndOffset++
  const endOffset = Math.max(lineStartOffset, lineEndOffset - 1)
  return {
    text: source.slice(lineStartOffset, lineEndOffset),
    lineStart: lineStarts ? offsetToLineFast(lineStarts, lineStartOffset) : offsetToLine(source, lineStartOffset),
    lineEnd: lineStarts ? offsetToLineFast(lineStarts, endOffset) : offsetToLine(source, endOffset),
  }
}

/** Parse a single- or double-quoted Python string literal at `source[pos]`. */
function readStringLiteral(source: string, pos: number, limit: number): { value: string; end: number } | null {
  const quote = source[pos]
  if (quote !== '"' && quote !== "'") return null
  // Triple-quoted strings are never part names; skip past them safely.
  if (source[pos + 1] === quote && source[pos + 2] === quote) {
    const close = source.indexOf(quote.repeat(3), pos + 3)
    return { value: '', end: close === -1 ? limit : Math.min(close + 3, limit) }
  }
  let value = ''
  let i = pos + 1
  while (i < limit) {
    const ch = source[i]!
    if (ch === '\\' && i + 1 < limit) {
      value += source[i + 1]!
      i += 2
      continue
    }
    if (ch === quote) return { value, end: i + 1 }
    if (ch === '\n') return null
    value += ch
    i++
  }
  return null
}

/**
 * Scan a Python slice `[sliceStart, sliceEnd)` for Sand3D-style verb calls that
 * declare a part name via either:
 * - first positional string literal: `s3d.box('front_glazing', ...)`
 * - keyword `name=` string literal: `s3d.box(width=40, name="front_glazing")`
 *
 * Parenthesis- and string-aware so nested calls like
 * `s3d.at(s3d.cone('lamp_cap', ...), z=10)` attribute `'lamp_cap'` to `cone`.
 */
function scanVerbPartCalls(
  source: string,
  sliceStart: number,
  sliceEnd: number,
  lineStarts?: readonly number[],
): VerbPartMatch[] {
  const matches: VerbPartMatch[] = []
  let i = sliceStart

  while (i < sliceEnd) {
    const ch = source[i]!
    // Skip line comments
    if (ch === '#') {
      while (i < sliceEnd && source[i] !== '\n') i++
      continue
    }
    // Skip string literals at outer level
    if (ch === '"' || ch === "'") {
      const str = readStringLiteral(source, i, sliceEnd)
      i = str ? str.end : i + 1
      continue
    }
    // Look for an identifier (possibly attribute-qualified) followed by `(`
    if (/[A-Za-z_]/.test(ch)) {
      const identStart = i
      while (i < sliceEnd && /[A-Za-z0-9_.]/.test(source[i]!)) i++
      const fullIdent = source.slice(identStart, i)
      let j = i
      while (j < sliceEnd && (source[j] === ' ' || source[j] === '\t')) j++
      if (j < sliceEnd && source[j] === '(') {
        const verb = fullIdent.includes('.') ? fullIdent.slice(fullIdent.lastIndexOf('.') + 1) : fullIdent
        // Inspect immediate top-level arguments of this call (depth 1).
        const openParen = j
        let k = openParen + 1
        let depth = 1
        let argIndex = 0
        let argStart = k
        let foundName: string | null = null
        let closeParen = -1

        const checkArg = (rawStart: number, rawEnd: number, idx: number) => {
          if (foundName !== null) return
          let a = rawStart
          while (a < rawEnd && /\s/.test(source[a]!)) a++
          if (a >= rawEnd) return
          // Case 1: first positional string literal
          if (idx === 0 && (source[a] === '"' || source[a] === "'")) {
            const lit = readStringLiteral(source, a, rawEnd)
            if (lit && lit.value.length > 0) {
              let tail = lit.end
              while (tail < rawEnd && /\s/.test(source[tail]!)) tail++
              if (tail === rawEnd) foundName = lit.value
            }
            return
          }
          // Case 2: keyword `name = "..."` / `name = '...'`
          if (source.slice(a, rawEnd).startsWith('name')) {
            let p = a + 4
            while (p < rawEnd && (source[p] === ' ' || source[p] === '\t')) p++
            if (p < rawEnd && source[p] === '=' && source[p + 1] !== '=') {
              p++
              while (p < rawEnd && (source[p] === ' ' || source[p] === '\t')) p++
              if (p < rawEnd && (source[p] === '"' || source[p] === "'")) {
                const lit = readStringLiteral(source, p, rawEnd)
                if (lit && lit.value.length > 0) foundName = lit.value
              }
            }
          }
        }

        while (k < sliceEnd && depth > 0) {
          const c = source[k]!
          if (c === '#') {
            while (k < sliceEnd && source[k] !== '\n') k++
            continue
          }
          if (c === '"' || c === "'") {
            const lit = readStringLiteral(source, k, sliceEnd)
            k = lit ? lit.end : k + 1
            continue
          }
          if (c === '(' || c === '[' || c === '{') {
            depth++
            k++
            continue
          }
          if (c === ')' || c === ']' || c === '}') {
            depth--
            if (depth === 0) {
              checkArg(argStart, k, argIndex)
              closeParen = k + 1
            }
            k++
            continue
          }
          if (c === ',' && depth === 1) {
            checkArg(argStart, k, argIndex)
            argIndex++
            argStart = k + 1
            k++
            continue
          }
          k++
        }

        if (foundName !== null && !NON_PART_VERBS.has(verb) && closeParen > openParen) {
          const slice = fullLineSlice(source, identStart, closeParen, lineStarts)
          matches.push({
            name: foundName,
            verb,
            callStart: identStart,
            callEnd: closeParen,
            lineStart: slice.lineStart,
            lineEnd: slice.lineEnd,
            snippet: slice.text,
          })
        }
        // Advance to just after `(` so nested calls (e.g. s3d.at(s3d.cone(...))) are also scanned!
        i = openParen + 1
        continue
      }
      continue
    }
    i++
  }

  return matches
}

/** All top-level def blocks, in source order. */
export function partSpans(source: string): PartSpan[] {
  const heads: { name: string; start: number }[] = []
  DEF_LINE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = DEF_LINE_RE.exec(source)) !== null) {
    heads.push({ name: m[1]!, start: m.index })
  }
  return heads.map((h, i) => {
    const limit = i + 1 < heads.length ? heads[i + 1]!.start : source.length
    // L4: stop at the first column-0 non-blank, non-comment, non-decorator line
    // after the def header so trailing module-level code (e.g. `S = 1.0`,
    // `if __name__ == "__main__":`) isn't swallowed into the last def.
    const nl = source.indexOf('\n', h.start)
    let end = limit
    if (nl !== -1 && nl < limit) {
      let pos = nl + 1
      while (pos < limit) {
        const nextNl = source.indexOf('\n', pos)
        const lineEnd = nextNl === -1 || nextNl > limit ? limit : nextNl
        const line = source.slice(pos, lineEnd)
        if (line.length > 0 && !/^\s/.test(line) && !line.startsWith('#') && !line.startsWith('@')) {
          end = pos
          break
        }
        if (nextNl === -1 || nextNl >= limit) break
        pos = nextNl + 1
      }
    }
    while (end > h.start && /\s/.test(source[end - 1]!)) end--
    return { name: h.name, start: h.start, end }
  })
}

/** Defined top-level `def` names, in source order. */
export function listParts(source: string): string[] {
  return partSpans(source).map((s) => s.name)
}

/**
 * Naming-Law source resolver: map a GLB node / part name to its source context
 * in `program.py`.
 *
 * Resolution order:
 * 1. Exact top-level `def <partName>():` match (fast path).
 * 2. Verb call inside an enclosing `def` whose first positional string arg or
 *    `name=` keyword arg equals `partName`.
 * 3. If `partName` ends with Blender's duplicate suffix (`.001`, `.002`, …),
 *    strip the suffix and retry (1) → (2).
 */
export function resolvePartContext(source: string, partName: string): PartContext | null {
  const spans = partSpans(source)
  if (spans.length === 0 || !partName) return null

  const lookup = (target: string): PartContext | null => {
    // 1. Exact top-level def match
    const defSpan = spans.find((s) => s.name === target)
    if (defSpan) {
      const defSource = source.slice(defSpan.start, defSpan.end)
      const defLineStart = offsetToLine(source, defSpan.start)
      const defLineEnd = offsetToLine(source, Math.max(defSpan.start, defSpan.end - 1))
      return {
        partName,
        resolvedName: target,
        defName: defSpan.name,
        matchedBy: 'def',
        defSource,
        snippet: defSource,
        defLineStart,
        defLineEnd,
        lineStart: defLineStart,
        lineEnd: defLineEnd,
      }
    }

    // 2. Verb name-arg match inside an enclosing def
    for (const span of spans) {
      const verbMatches = scanVerbPartCalls(source, span.start, span.end)
      const hit = verbMatches.find((v) => v.name === target)
      if (hit) {
        const defSource = source.slice(span.start, span.end)
        const defLineStart = offsetToLine(source, span.start)
        const defLineEnd = offsetToLine(source, Math.max(span.start, span.end - 1))
        return {
          partName,
          resolvedName: target,
          defName: span.name,
          matchedBy: 'verb',
          defSource,
          snippet: hit.snippet,
          defLineStart,
          defLineEnd,
          lineStart: hit.lineStart,
          lineEnd: hit.lineEnd,
          verb: hit.verb,
        }
      }
    }

    return null
  }

  const direct = lookup(partName)
  if (direct) return direct

  if (BLENDER_DUP_RE.test(partName)) {
    return lookup(partName.replace(BLENDER_DUP_RE, ''))
  }

  return null
}

/**
 * Compact map of GLB part name → source location hint for `sprue_inspect`.
 * Single-pass O(L) index over `source` + O(1) Map lookup per GLB part name
 * (prevents O(P * D * L) event-loop stalls on 1,000+ part scenes).
 */
export function buildPartLocationHints(
  source: string,
  glbPartNames?: readonly string[],
): Record<string, PartLocationHint> {
  const hints: Record<string, PartLocationHint> = {}
  const spans = partSpans(source)
  if (spans.length === 0) return hints

  const lineStarts = buildLineStarts(source)
  const defIndex = new Map<string, PartLocationHint>()
  const verbIndex = new Map<string, PartLocationHint>()

  for (const span of spans) {
    const defLineStart = offsetToLineFast(lineStarts, span.start)
    const defLineEnd = offsetToLineFast(lineStarts, Math.max(span.start, span.end - 1))
    if (!defIndex.has(span.name)) {
      defIndex.set(span.name, {
        defName: span.name,
        matchedBy: 'def',
        lineStart: defLineStart,
        lineEnd: defLineEnd,
      })
    }
    for (const hit of scanVerbPartCalls(source, span.start, span.end, lineStarts)) {
      if (!verbIndex.has(hit.name)) {
        verbIndex.set(hit.name, {
          defName: span.name,
          matchedBy: 'verb',
          lineStart: hit.lineStart,
          lineEnd: hit.lineEnd,
          verb: hit.verb,
        })
      }
    }
  }

  if (glbPartNames && glbPartNames.length > 0) {
    for (const name of glbPartNames) {
      if (!name) continue
      let hit = defIndex.get(name) ?? verbIndex.get(name)
      if (!hit && BLENDER_DUP_RE.test(name)) {
        const base = name.replace(BLENDER_DUP_RE, '')
        hit = defIndex.get(base) ?? verbIndex.get(base)
      }
      if (hit) hints[name] = hit
    }
    return hints
  }

  for (const [k, v] of defIndex) hints[k] = v
  for (const [k, v] of verbIndex) {
    if (!(k in hints)) hints[k] = v
  }
  return hints
}

/**
 * Full source of the enclosing `def` block for `part` (exact `def` name or
 * Naming-Law verb name arg), or null when not found.
 */
export function extractPartSource(source: string, part: string): string | null {
  return resolvePartContext(source, part)?.defSource ?? null
}

/**
 * Replace a part block with `newBlock` (trailing whitespace normalized to one
 * newline). Honors the Naming Law: if `part` is a GLB verb name inside an
 * enclosing `def <defName>():` and `newBlock` defines `def <defName>(`,
 * replaces that enclosing `def` in place instead of creating a duplicate, and
 * removes any shadowed duplicate spans of the same def name.
 * With `create: true`, a genuinely undefined part is appended AFTER existing
 * top-level defs so it never displaces the root entry def (`def scene()`).
 * Throws when undefined and `create` is false.
 */
export function patchPartSource(
  source: string,
  part: string,
  newBlock: string,
  opts?: { create?: boolean },
): string {
  const block = `${newBlock.replace(/\s+$/, '')}\n`
  const spans = partSpans(source)
  let idx = spans.findIndex((s) => s.name === part)

  // Naming-Law fallback: GLB node name → enclosing `def` block
  if (idx === -1) {
    const ctx = resolvePartContext(source, part)
    if (ctx) {
      const defIdx = spans.findIndex((s) => s.name === ctx.defName)
      const incomingDefs = listParts(block)
      if (defIdx !== -1 && (incomingDefs.length === 0 || incomingDefs.includes(ctx.defName))) {
        idx = defIdx
      }
    }
  }

  if (idx === -1) {
    if (!opts?.create) {
      throw new Error(
        `patchPartSource: part "${part}" is not defined (defined: ${spans.map((s) => s.name).join(', ') || '(none)'})`,
      )
    }
    if (spans.length === 0) return `${source.replace(/\s+$/, '')}\n\n${block}`
    const last = spans[spans.length - 1]!
    const tail = source.slice(last.end)
    return `${source.slice(0, last.end)}\n\n${block.replace(/\n$/, '')}${tail.length > 0 ? tail : '\n'}`
  }

  const targetName = spans[idx]!.name
  const matching = spans.filter((s) => s.name === targetName)
  const replacement = block.replace(/\n$/, '')
  let out = source
  for (let i = matching.length - 1; i >= 1; i--) {
    const dup = matching[i]!
    let cutStart = dup.start
    while (cutStart > 0 && out[cutStart - 1] === '\n') cutStart--
    const tail = out.slice(dup.end)
    out = `${out.slice(0, cutStart)}${tail.length > 0 ? tail : '\n'}`
  }
  const primary = matching[0]!
  return `${out.slice(0, primary.start)}${replacement}${out.slice(primary.end)}`
}

/**
 * Format an edit-with-context prompt for `draft_provider` when re-drafting a
 * single sub-assembly while keeping the rest of `program.py` intact.
 */
export function buildContextEditPrompt(opts: {
  prompt?: string
  editInstruction?: string
  context: PartContext
}): string {
  const { context, prompt, editInstruction } = opts
  const header =
    context.matchedBy === 'verb' && context.partName !== context.defName
      ? `Edit part "${context.partName}" (verb ${context.verb ?? 'part'} at lines ${context.lineStart}-${context.lineEnd} inside \`def ${context.defName}\`).`
      : `Edit part "${context.partName}" (\`def ${context.defName}\`, lines ${context.defLineStart}-${context.defLineEnd}).`

  const lines: string[] = [header]
  if (prompt && prompt.trim().length > 0) lines.push(prompt.trim())
  if (editInstruction && editInstruction.trim().length > 0) {
    lines.push(`Instruction: ${editInstruction.trim()}`)
  }
  lines.push(
    '',
    `Current \`def ${context.defName}\` source (return updated \`def ${context.defName}\` or full Sand3D program):`,
    '```python',
    context.defSource,
    '```',
  )
  return lines.join('\n')
}

/**
 * Splice a context-drafted response back into `currentSource`.
 * - If `draftedProgram` defines ZERO top-level `def` blocks (e.g. an invalid
 *   SEARCH/REPLACE diff or prose fragment), throws rather than clobbering
 *   `currentSource`.
 * - If `draftedProgram` defines ONLY `def <defName>():` (with or without an
 *   `import sand3d` line), splice that updated `def` into `currentSource` so
 *   all sibling parts stay intact.
 * - Otherwise (provider returned a full multi-part rewrite), return
 *   `draftedProgram` as the new full program.
 */
export function spliceContextDraft(currentSource: string, defName: string, draftedProgram: string): string {
  const draftedDefs = listParts(draftedProgram)
  if (draftedDefs.length === 0) {
    throw new Error(
      `spliceContextDraft: draft for "${defName}" contains no top-level def blocks — refusing to overwrite current program`,
    )
  }
  if (draftedDefs.length === 1 && draftedDefs[0] === defName) {
    const updatedBlock = extractPartSource(draftedProgram, defName)
    if (updatedBlock !== null) {
      return patchPartSource(currentSource, defName, updatedBlock)
    }
  }
  return draftedProgram
}

/**
 * Non-blocking Russian-Doll soft structural lint (Pre-GNF Bridge).
 * Returns concise advisory strings when a program drifts from modular
 * Russian-Doll hygiene:
 * - shadowed duplicate top-level `def <name>` blocks
 * - flat monolith (>40 compiled parts inside a single `def`)
 * - excessive `.00N` auto-suffixed duplicate GLB node names (>=6)
 */
export function lintRussianDollStructure(
  source: string,
  parts?: ReadonlyArray<{ name: string }>,
): string[] {
  const warnings: string[] = []
  const spans = partSpans(source)
  const counts = new Map<string, number>()
  for (const s of spans) counts.set(s.name, (counts.get(s.name) ?? 0) + 1)
  const dupDefs = Array.from(counts.entries())
    .filter(([, n]) => n > 1)
    .map(([name, n]) => `${name} (x${n})`)
  if (dupDefs.length > 0) {
    warnings.push(`duplicate top-level def(s): ${dupDefs.join(', ')} — remove shadowed copies`)
  }
  if (parts && parts.length > 40 && spans.length <= 1) {
    warnings.push(
      `flat monolith: ${parts.length} parts in ${spans.length} def — split into Russian-Doll sub-assembly defs returning s3d.group(...)`,
    )
  }
  if (parts && parts.length > 0) {
    const suffixed = parts.filter((p) => /\.\d{3}$/.test(p.name))
    if (suffixed.length >= 6) {
      warnings.push(
        `${suffixed.length} auto-suffixed duplicate node names (.001/.002/…) — give distinct part names for clean @part targeting`,
      )
    }
  }
  // Warn when s3d.at(...) wraps a group or def that contains s3d.joint(...) — Sand3D silently misplaces/ignores s3d.at on jointed groups
  const jointedDefs = new Set<string>()
  for (const sp of spans) {
    const body = source.slice(sp.start, sp.end)
    if (/\bs3d\.joint\s*\(/.test(body)) {
      jointedDefs.add(sp.name)
    }
  }
  const atMatches = source.matchAll(/\bs3d\.at\s*\(/g)
  let atJointWarned = false
  for (const m of atMatches) {
    if (atJointWarned) break
    const openIdx = (m.index ?? 0) + m[0].length - 1
    let depth = 0
    let closeIdx = -1
    for (let i = openIdx; i < source.length; i++) {
      const ch = source[i]
      if (ch === '(') depth++
      else if (ch === ')') {
        depth--
        if (depth === 0) {
          closeIdx = i
          break
        }
      }
    }
    const callBody = closeIdx > openIdx ? source.slice(openIdx, closeIdx + 1) : source.slice(openIdx, openIdx + 400)
    let wrapsJoint = /\bs3d\.joint\s*\(/.test(callBody)
    if (!wrapsJoint && jointedDefs.size > 0) {
      for (const jd of jointedDefs) {
        if (new RegExp(`\\b${jd}\\s*\\(`).test(callBody)) {
          wrapsJoint = true
          break
        }
      }
    }
    if (wrapsJoint) {
      atJointWarned = true
      warnings.push(
        `s3d.at(...) wraps a group/def containing s3d.joint(...) — Sand3D ignores or misplaces s3d.at() on jointed groups; bake the offset into s3d.joint(pos=...) or place child geometry directly`,
      )
    }
  }
  return warnings
}
