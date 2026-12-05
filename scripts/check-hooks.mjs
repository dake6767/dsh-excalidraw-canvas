/**
 * Guard the failure mode that once made the whole right sidebar blank: a
 * `useCallback` / `useMemo` / `useEffect` dependency array is evaluated during
 * render, so naming a symbol declared *below* the hook is a temporal dead zone —
 * `ReferenceError: Cannot access 'x' before initialization`, thrown before the
 * panel can paint.
 *
 * Kept deliberately simple: it tracks the first line where each name is declared
 * (a `const`/`let`/`var`, a `function`, or a function parameter, destructured or
 * not) and reports a dependency declared after its hook. File order is a
 * conservative reading of "declared before" — a name reused by a later component
 * satisfies the check rather than raising a false alarm, and the failure this
 * guards against is always a plain-order mistake.
 *
 * Usage: `node scripts/check-hooks.mjs`
 */
import { readFileSync } from 'node:fs'

/** Files whose component bodies are checked. */
const FILES = ['src/client/panel.jsx', 'src/client/index.jsx']

/** Read the parameter list of a `function name(...)` declaration. */
const FUNCTION = /function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g
/** Read a variable declaration. */
const VARIABLE = /^\s*(?:const|let|var)\s+({?)\s*([A-Za-z_$][\w$]*)/

/**
 * Names introduced by a parameter list, destructuring included.
 * @param params - the text between a function's parentheses.
 * @returns plain identifier names.
 */
function namesIn(params) {
  const names = []
  for (const part of params.split(',')) {
    const cleaned = part.replace(/=.*$/s, '').trim()
    const destructured = /\{([^}]*)\}|\[([^\]]*)\]/.exec(cleaned)
    if (destructured !== null) {
      const inner = destructured[1] ?? destructured[2]
      for (const piece of inner.split(',')) {
        const name = piece.split(':').pop().trim().replace(/=.*$/s, '').trim()
        if (/^[A-Za-z_$][\w$]*$/.test(name)) names.push(name)
      }
      continue
    }
    if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) names.push(cleaned)
  }
  return names
}

const problems = []

for (const file of FILES) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  const lines = source.split('\n')

  /** First line where a name is declared anywhere in the file. */
  const decidedAt = new Map()
  const declare = (name, line) => {
    if (!decidedAt.has(name)) decidedAt.set(name, line)
  }

  lines.forEach((text, line) => {
    const variable = VARIABLE.exec(text)
    if (variable !== null && variable[1] !== '{') declare(variable[2], line)
    // A destructured const still binds every name inside it.
    if (variable !== null && variable[1] === '{') {
      const tail = lines.slice(line, line + 6).join('\n')
      const block = /\{([^}]*)\}/.exec(tail)
      if (block !== null) {
        for (const piece of block[1].split(',')) {
          const name = piece.split(':').pop().trim().replace(/=.*$/s, '').trim()
          if (/^[A-Za-z_$][\w$]*$/.test(name)) declare(name, line)
        }
      }
    }
    FUNCTION.lastIndex = 0
    let match
    while ((match = FUNCTION.exec(text)) !== null) {
      declare(match[1], line)
      for (const name of namesIn(match[2])) declare(name, line)
    }
  })

  lines.forEach((text, line) => {
    const hook = /^\s*const\s+([A-Za-z_$][\w$]*)\s*=\s*(useCallback|useMemo|useEffect)\(/.exec(text)
    if (hook === null) return
    // The dependency array is the last `}, [..])` of this hook call; a generous
    // window covers even a long callback body.
    const body = lines.slice(line, line + 260).join('\n')
    const deps = /\},\s*\[([^\]]*)\]\s*\)/.exec(body)
    if (deps === null) return
    for (const name of deps[1].split(',').map(part => part.trim()).filter(Boolean)) {
      if (/^set[A-Z]/.test(name) || name === 'true' || name === 'false') continue
      const decided = decidedAt.get(name)
      if (decided !== undefined && decided > line) {
        problems.push(`${file}:${line + 1} ${hook[2]} ${hook[1]} depends on "${name}", declared later at line ${decided + 1}`)
      }
    }
  })
}

if (problems.length > 0) {
  console.error('hook dependency check failed:')
  for (const line of problems) console.error('  -', line)
  process.exit(1)
}
console.log(`hooks ok: ${FILES.length} files, no hook dependency is declared after the hook`)
