/**
 * Find simple JS object literals without evaluating plugin code. Keep offsets in
 * the original text. Unsupported or ambiguous expressions are left for review.
 */
export function tokens(src) {
  const out = []
  const stack = []
  const closeFor = { '{': '}', '[': ']', '(': ')' }
  const pattern = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|\.\.\.|\?\.|=>|./gy
  for (const m of src.matchAll(pattern)) {
    const raw = m[0]
    if (/^\s|^\/[/\*]/.test(raw)) continue
    // A slash in expression position can start a regular expression literal.
    // Decline the file rather than guessing where a regex ends.
    if (raw === '/' && !/^(?:\d+|\])$/.test(out.at(-1)?.raw ?? '')) return []
    if (/^['"`]$/.test(raw) || out.length > 150_000) return []
    const quoted = /^['"]/.test(raw)
    const parent = stack.at(-1)
    const token = { raw, start: m.index, end: m.index + raw.length, parent,
      value: quoted ? raw.slice(1, -1) : raw, quoted }
    if (Object.hasOwn(closeFor, raw)) {
      stack.push(out.length)
    } else if (/^[}\])]$/.test(raw)) {
      if (parent === undefined || closeFor[out[parent].raw] !== raw) return []
      out[stack.pop()].close = out.length
    }
    out.push(token)
  }
  return stack.length ? [] : out
}

/** Index the direct properties of an object. Nested fields must not shadow a sibling. */
export function fields(t, open) {
  if (t[open]?.raw !== '{') return null
  const result = new Map()
  for (let i = open + 1; i < t[open].close; i++) {
    if (i === open + 1 || t[i - 1].raw === ',') {
      if (t[i].raw === 'async' && t[i + 2]?.raw === '(') i++
      const k = t[i]
      if ((!k.quoted && !/^[\w$]+$/.test(k.raw)) || result.has(k.value)) return null
      result.set(k.value, t[i + 1]?.raw === ':' ? i + 2 : i)
    }
    i = t[i].close ?? i
  }
  return result
}

/** Only inline tools.register({...}) calls, never a fetch route or an unrelated .register. */
export function registrations(t) {
  const tools = []
  for (let i = 0; i < t.length; i++) {
    if (t[i].raw !== 'tools' || !['.', '?.'].includes(t[i + 1]?.raw) ||
        t[i + 2]?.raw !== 'register' || t[i + 3]?.raw !== '(') continue
    const open = i + 4
    const props = fields(t, open)
    if (!props) continue
    const name = t[props.get('name')]
    tools.push({ open, props, name: name?.quoted ? name.value : null })
  }
  return tools
}
