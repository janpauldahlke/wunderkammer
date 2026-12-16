/**
 * Static pre-guard for Sand3D programs — first line of defense before the
 * sidecar runs. The Python runner re-guards with a real AST walk; this is a
 * fast, dependency-free mirror (line/token based) so violations surface with
 * clear messages without paying bpy spawn cost.
 *
 * Mirrors sidecar/runner.py guard law:
 * - `sand3d`, `numpy`, `math`, and `random` imports allowed (both numpy and
 *   stdlib `random` RNGs are seeded to 0 by the runner for deterministic rebuilds),
 * - banned bare calls: eval, exec, compile, __import__, open, input,
 * - dunder attribute access banned except `__version__`.
 *
 * Attribute calls like `s3d.open(...)` are NOT flagged (the Python guard only
 * rejects bare Name calls) — keeping the two guards in lockstep.
 */

export interface GuardViolation {
  line: number
  rule: string
  detail: string
}

export type GuardResult = { ok: true } | { ok: false; violations: GuardViolation[] }

const ALLOWED_IMPORTS = new Set(['sand3d', 'numpy', 'math', 'random'])
const ALLOWED_IMPORTS_LABEL = 'sand3d, numpy, math, and random'
const BANNED_CALLS = new Set(['eval', 'exec', 'compile', '__import__', 'open', 'input'])
const ALLOWED_DUNDER = new Set(['__version__'])

/** Replace single/double-quoted string literals with empty quotes so `#` inside hex colors ("#3d6fd8") isn't treated as a comment (L3). */
function stripStringsAndComment(raw: string): string {
  const noStrings = raw.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""')
  return noStrings.replace(/#.*$/, '')
}

export function guardProgram(source: string): GuardResult {
  const violations: GuardViolation[] = []
  const lines = source.split('\n')

  lines.forEach((raw, index) => {
    const lineNo = index + 1
    // strip string contents & line comments (the Python AST guard remains the authority)
    const line = stripStringsAndComment(raw)

    // 1. imports: sand3d, numpy, math, and random only.
    //    Mask `from X import ...` spans after checking X so `import Y` inside a
    //    from-import isn't double-matched, while a second `; import os` on the
    //    same line IS still caught (L3).
    const fromRe = /\bfrom\s+([A-Za-z_][\w.]*)\s+import\b/g
    const importRe = /\bimport\s+([A-Za-z_][\w.]*)/g
    let m: RegExpExecArray | null
    const lineWithoutFrom = line.replace(fromRe, (_full, mod: string) => {
      const root = mod.split('.')[0]!
      if (!ALLOWED_IMPORTS.has(root)) {
        violations.push({
          line: lineNo,
          rule: 'import',
          detail: `import of ${mod} is not allowed; only ${ALLOWED_IMPORTS_LABEL}`,
        })
      }
      return ' '
    })
    while ((m = importRe.exec(lineWithoutFrom)) !== null) {
      const root = m[1]!.split('.')[0]!
      if (!ALLOWED_IMPORTS.has(root)) {
        violations.push({
          line: lineNo,
          rule: 'import',
          detail: `import of ${m[1]!} is not allowed; only ${ALLOWED_IMPORTS_LABEL}`,
        })
      }
    }

    // 2. banned bare calls (not attribute calls: lookbehind rejects a preceding . or word char)
    const callRe = new RegExp(`(?<![.\\w])(${[...BANNED_CALLS].join('|')})\\s*\\(`, 'g')
    while ((m = callRe.exec(line)) !== null) {
      violations.push({
        line: lineNo,
        rule: 'call',
        detail: `call to ${m[1]}() is not allowed`,
      })
    }

    // 3. dunder attribute access except __version__
    const dunderStrictRe = /\.\s*(__[A-Za-z]\w*__)/g
    while ((m = dunderStrictRe.exec(line)) !== null) {
      const attr = m[1]!
      if (!ALLOWED_DUNDER.has(attr)) {
        violations.push({
          line: lineNo,
          rule: 'dunder',
          detail: `access to ${attr} is not allowed`,
        })
      }
    }
  })

  if (violations.length === 0) return { ok: true }
  return { ok: false, violations }
}

/** Flatten violations into one human line for receipts. */
export function formatViolations(result: Extract<GuardResult, { ok: false }>): string {
  return result.violations.map((v) => `line ${v.line}: ${v.detail}`).join('; ')
}