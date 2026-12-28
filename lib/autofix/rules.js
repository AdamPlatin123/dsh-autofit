/**
 * Deterministic fixes for known failures in the plugin copy. A = manifest / patch,
 * B = source, C = needs approval. Never relax an author's declared requirements.
 */
import { readdirSync, readFileSync, lstatSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { KNOWN_SERVICE_RENAMES, waitingServices } from '../probe/signals.js'
import { compare, parse } from '../sources/semver.js'
import { inside } from './guard.js'
import { fields, registrations, tokens } from './literals.js'

const SKIP = new Set(['node_modules', '.git', 'test', 'tests', '__tests__', 'vendor', 'fixtures', 'examples'])
function* jsFiles(dir, depth = 0) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory() && !SKIP.has(e.name) && depth < 8) yield* jsFiles(full, depth + 1)
    if (!e.isFile() || !/\.[cm]?js$/.test(e.name) || /\.(?:spec|test)\.[cm]?js$/.test(e.name)) continue
    const stat = lstatSync(full)
    if (stat.nlink === 1 && stat.size < 3e6) yield full
  }
}

function readPkg(dir) { return JSON.parse(readFileSync(inside(dir, 'package.json'), 'utf8')) }
function writePkg(dir, pkg) { writeFileSync(inside(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n') }

function failures(result) {
  const L2 = result?.layers?.L2
  return [L2?.host, L2?.client].flatMap((layer) => layer?.failures ?? [])
}

/** A successful install log or a different plugin's error is not evidence for an edit. */
export function failureTexts(result) {
  return failures(result).filter((f) => !f.collateral && !f.codes?.includes('collateral-damage'))
    .map((f) => f.error).filter(Boolean).map(String)
}

/** @deprecated Kept for callers of earlier releases. Only the author can widen a version range. */
export function widenRequirements() { return [] }

function ineligible(result) {
  return (result?.verdict && result.verdict !== 'fail') || Boolean(stopRepair({ verdict: 'fail', ...result }))
}

/** Avoid a second registry fetch when this failure has no mechanical repair. */
export function hasRuleEvidence(result) {
  if (result.codes?.includes('legacy-patch-dialect') && result.layers?.L1?.status !== 'installed') return true
  return failureTexts(result).some((s) => /additionalProperties must be explicitly true or false|must declare output \{ ?schema, render/i.test(s)) ||
    waiting(result).some((r) => r.direction === 'plugin-older-than-host')
}

/** A · only a single declared, unambiguous insert mapping can be wrapped mechanically. */
export function fixPatchDialect(dir, result) {
  if (!result?.codes?.includes('legacy-patch-dialect') || result.layers?.L1?.status === 'installed' || ineligible(result)) return []
  const patches = [].concat(readPkg(dir).dsh?.bundle?.patch ?? [])
  const [rel] = patches
  if (patches.length !== 1 || typeof rel !== 'string' || !/\.ya?ml$/i.test(rel)) return []
  let file, text
  try {
    file = inside(dir, rel)
    text = readFileSync(file, 'utf8')
  } catch { return [] }
  const lines = text.split('\n')
  const first = lines.findIndex((l) => !/^\s*(#|$)/.test(l))
  if (first < 0 || !/^insert:\s*(#.*)?$/.test(lines[first]) ||
      lines.slice(first + 1).some((l) => !/^(?:  |\s*$|#)/.test(l)) ||
      !lines.slice(first + 1).some((l) => /^ +- /.test(l))) return []
  writeFileSync(file, lines.map((l, i) => i === first ? '- ' + l : i > first && l.trim() ? '  ' + l : l).join('\n'))
  return [{ tier: 'A', rule: 'patch-dialect', file: rel, detail: 'top-level insert mapping → top-level list' }]
}

function toolName(error) {
  return /\btool\s+[\x60'"]?([\w./:-]+?)[\x60'"]?(?=:|\s+must declare output)/i.exec(error)?.[1]
}

/** Resolve each reported issue to exactly one insertion point across the package. */
function insertUnique(dir, issues, locate, insert, rule, detail) {
  const hits = issues.map(() => [])
  for (const file of jsFiles(dir)) {
    const src = readFileSync(file, 'utf8')
    const t = tokens(src)
    const tools = registrations(t)
    issues.forEach((issue, i) => {
      if (hits[i].length > 1) return
      for (const offset of locate(t, tools, issue)) hits[i].push({ file, offset })
    })
  }
  const edits = new Map()
  for (const hit of hits) {
    if (hit.length !== 1) continue
    const [{ file, offset }] = hit
    if (!edits.has(file)) edits.set(file, new Set())
    edits.get(file).add(offset)
  }
  const changes = []
  for (const [file, offsets] of edits) {
    let src = readFileSync(file, 'utf8')
    for (const i of [...offsets].sort((a, b) => b - a)) src = src.slice(0, i) + insert + src.slice(i)
    writeFileSync(file, src)
    changes.push({ tier: 'B', rule, file: path.relative(dir, file), detail: detail(offsets.size) })
  }
  return changes
}

function* schemaOffsets(t, tools, { name, root, path }) {
  const roots = []
  for (const tool of tools) {
    if (name && name !== tool.name) continue
    if (root !== 'output.schema') roots.push(tool.props.get('parameters'))
    if (root === 'schema') roots.push(tool.props.get('schema'))
    if (root !== 'parameters') roots.push(fields(t, tool.props.get('output'))?.get('schema'))
  }
  // Older plugins sometimes store a parameter schema in a standalone constant.
  if (!name && root === 'schema' && path[0] === 'properties') {
    for (let i = 0; i < t.length; i++) {
      if (t[i].raw !== '{' || t[i - 1]?.raw !== '=') continue
      const props = fields(t, i)
      if (t[props?.get('type')]?.value === 'object') roots.push(i)
    }
  }
  for (let open of roots) {
    for (const key of path) open = fields(t, open)?.get(key)
    const props = fields(t, open)
    if (!props || props.has('additionalProperties')) continue
    const type = props.get('type')
    if (t[type]?.quoted && t[type].value === 'object' && [',', '}'].includes(t[type + 1]?.raw)) yield t[type].end
  }
}

/** B · follow the entire reported property path, respecting quoted keys and existing false values. */
export function fixSchemaAdditionalProperties(dir, result) {
  const issues = []
  for (const error of failureTexts(result)) {
    const paths = error.matchAll(/\b(output\.schema|schema|parameters)((?:\.[\w$-]+)*)\.additionalProperties must be explicitly true or false/g)
    for (const m of paths) issues.push({ name: toolName(error), root: m[1], path: m[2].split('.').slice(1) })
  }
  if (!issues.length || ineligible(result)) return []
  return insertUnique(dir, issues, schemaOffsets, ', additionalProperties: true', 'schema-additional-properties',
    (n) => `${n} reported object schema(s) now state additionalProperties: true`)
}

function* outputOffsets(t, tools, name) {
  for (const tool of tools) {
    if (name && tool.name !== name) continue
    const { props, open } = tool
    if (props.has('execute') && (props.has('parameters') || props.has('description')) && !props.has('output')) yield t[open].end
  }
}

/** B · add output only to the tool identified by its load error, never every .register(). */
export function fixToolOutput(dir, result) {
  if (ineligible(result)) return []
  const issues = failureTexts(result).filter((s) => /must declare output \{ ?schema, render/i.test(s)).map(toolName)
  if (!issues.length) {
    if (result?.layers || !result?.codes?.includes('tool-output-required')) return []
    issues.push(null) // legacy summary-only input, still requires a single candidate
  }
  const insert = "\n  output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] },"
  return insertUnique(dir, issues, outputOffsets, insert, 'tool-output',
    (n) => `${n} tool(s) given a generic output { schema, render }`)
}

/** A context access or an inject declaration, never a comment, log line or unrelated storage key. */
export function renameServiceRefs(src, from, to) {
  const t = tokens(src)
  const owner = (i) => /^(?:[\w$]*[cC]tx|context|sub)$/.test(t[i]?.raw)
  const member = (i) => ['.', '?.'].includes(t[i - 1]?.raw) && owner(i - 2)
  const inject = (i) => t[i - 2]?.value === 'inject' && (([':', '='].includes(t[i - 1]?.raw) && !['.', '?.'].includes(t[i - 3]?.raw)) ||
    (t[i - 1]?.raw === '(' && member(i - 2)))
  const isRef = (i) => {
    const p = t[i].parent
    if (!t[i].quoted) return member(i) || (inject(p) && t[p]?.raw === '{' && t[i + 1]?.raw === ':')
    if (t[p]?.raw === '[') {
      if (inject(p) || (owner(p - 1) && t[p].close === p + 2)) return true
      return ['required', 'optional'].includes(t[p - 2]?.value) && inject(t[p].parent)
    }
    if (t[p]?.raw === '{') return inject(p) && t[i + 1]?.raw === ':'
    return t[p]?.raw === '(' && p + 1 === i && [')', ','].includes(t[i + 1]?.raw) &&
      ['get', 'inject'].includes(t[p - 1]?.raw) && member(p - 1)
  }
  let n = 0
  for (let i = t.length - 1; i >= 0; i--) {
    if (t[i].value !== from || !isRef(i)) continue
    const delta = Number(t[i].quoted)
    src = src.slice(0, t[i].start + delta) + to + src.slice(t[i].end - delta)
    n++
  }
  return [src, n]
}

function renameInManifest(pkg, from, to) {
  let n = 0
  const rename = (s) => s === from ? (n++, to) : s
  for (const owner of [pkg.dsh, pkg.dsh?.client]) {
    const inject = owner?.inject
    if (Array.isArray(inject)) owner.inject = inject.map(rename)
    else if (inject && typeof inject === 'object') {
      if (Object.hasOwn(inject, from) && Object.hasOwn(inject, to)) continue
      owner.inject = Object.fromEntries(Object.entries(inject).map(([k, v]) =>
        [rename(k), ['optional', 'required'].includes(k) && Array.isArray(v) ? v.map(rename) : v]))
    }
  }
  return n
}

function waiting(result) {
  const version = result?.host?.version
  return failureTexts(result).flatMap(waitingServices).filter((r) => {
    if (!r.direction || !version) return true
    if (!parse(version)) return false
    const olderHost = compare(version, r.since) < 0
    return olderHost === (r.direction === 'plugin-newer-than-host')
  })
}

/** B · rename only services retired by this host and explicitly reported as missing. */
export function fixServiceRenames(dir, result) {
  const renames = [...new Set(waiting(result).filter((r) => r.direction === 'plugin-older-than-host').map((r) => r.service))]
  if (!renames.length || ineligible(result)) return []
  const changes = []
  const detail = (n) => renames.map((s) => `${s} → ${KNOWN_SERVICE_RENAMES[s].to} (${KNOWN_SERVICE_RENAMES[s].card})`).join(', ') + ` · ${n} reference(s)`
  const pkg = readPkg(dir)
  const inManifest = renames.reduce((n, from) => n + renameInManifest(pkg, from, KNOWN_SERVICE_RENAMES[from].to), 0)
  if (inManifest) {
    writePkg(dir, pkg)
    changes.push({ tier: 'B', rule: 'service-rename', file: 'package.json', detail: detail(inManifest) })
  }
  for (const file of jsFiles(dir)) {
    let src = readFileSync(file, 'utf8')
    let n = 0
    for (const from of renames) {
      const [out, k] = renameServiceRefs(src, from, KNOWN_SERVICE_RENAMES[from].to)
      src = out
      n += k
    }
    if (n) {
      writeFileSync(file, src)
      changes.push({ tier: 'B', rule: 'service-rename', file: path.relative(dir, file), detail: detail(n) })
    }
  }
  return changes
}

export const RULES = [fixPatchDialect, fixSchemaAdditionalProperties, fixToolOutput, fixServiceRenames]

export function versionRejected(result) {
  const l1 = result?.layers?.L1
  return Boolean(result?.verdict === 'incompatible' || result?.codes?.includes('incompatible-version') ||
    l1?.status === 'incompatible' || l1?.exempted || Object.keys(l1?.requirements ?? {}).length)
}

const STOP_HINTS = new Map([
  ['not-bundle', 'choose a DSH plugin release with a dsh.bundle layer; this package is only a dependency'],
  ['unsupported-platform', 'choose a plugin build that supports the current host platform'],
  ['install-unverified', 'verify that the intended plugin layer was installed before retrying'],
  ['host-exited', 'check why the trial host exited before plugin loading could be verified'],
  ['install-timeout', 'check the package manager and registry connection, then retry the timed-out install'],
  ['l2-unverified-no-node', 'install a supported standalone Node runtime and retry the load check'],
  ['network', 'check the network and registry before retrying'],
  ['package-manager', 'resolve the package manager error before retrying the trial'],
  ['not-published', 'check the package name and published versions'],
  ['trial-mismatch', 'retry on the same DSH version and verify the tested artifact matches the requested plugin'],
  ['unresolved-version', 'could not verify the tested npm name and version; retry with an exact package@version'],
  ['load-unverified', 'retry with the required host and client checks available; loading has not been verified'],
  ['unattributed-failure', 'inspect the startup log to identify the failing plugin before attempting a repair'],
])

/** What needs the user rather than a rule (tier C), and what is left for the agent tier. */
export function residuals(result) {
  const codes = new Set(result?.codes ?? [])
  if (failures(result).some((f) => f.collateral)) codes.add('collateral-damage')
  const needsApproval = []
  const blocked = result?.layers?.L1?.blockedBuilds ?? []
  // Blocked build scripts only matter when something still fails (or a native module is reported missing).
  if (blocked.length && (codes.has('native-build') || (result?.verdict !== 'pass' && codes.has('build-scripts-blocked')))) {
    needsApproval.push({ kind: 'allow-builds', packages: blocked.map((b) => b.replace(/@[^@]+$/, '')), why: 'dependency build scripts were blocked; a native module may be missing' })
  }
  const unresolved = []
  if (versionRejected(result)) {
    const l1 = result?.layers?.L1
    const requirements = l1?.requirements ?? l1?.exempted?.requirements ?? {}
    const host = result?.host?.version ?? l1?.exempted?.runtime ?? null
    const ranges = Object.entries(requirements).map(([k, v]) => k + ' ' + v).join(', ')
    const hint = 'DSH ' + (host ?? '(unknown)') + ' rejected the declared requirements' + (ranges ? ' (' + ranges + ')' : '') +
      '. Choose a plugin release compatible with this host or a supported DSH version. Version requirements were preserved.'
    unresolved.push({ code: 'incompatible-version', requirements, host, hint })
  }
  for (const [code, hint] of STOP_HINTS) if (codes.has(code)) unresolved.push({ code, hint })
  if (codes.has('native-build') && !blocked.length) unresolved.push({ code: 'native-build', hint: 'needs a native build toolchain (make, a C++ compiler, python3)' })
  if (codes.has('sidecar')) unresolved.push({ code: 'sidecar', hint: 'the plugin starts an external runtime (e.g. Python); install it first' })
  if (codes.has('client-asset-404')) unresolved.push({ code: 'client-asset-404', hint: 'client asset URLs depend on the old script location; needs a code change (Creator mode agent)' })
  if (codes.has('missing-dependency') && !codes.has('native-build')) unresolved.push({ code: 'missing-dependency', hint: 'a dependency is not declared or not published' })
  if (codes.has('inject-contract')) unresolved.push({ code: 'inject-contract', hint: 'the plugin reads a service it did not declare in inject; needs a code change' })
  if (codes.has('collateral-damage')) unresolved.push({ code: 'collateral-damage', hint: 'installing it breaks other parts of this profile; install it into a dedicated profile instead' })
  const newer = waiting(result).some((r) => r.direction === 'plugin-newer-than-host')
  if (newer) unresolved.push({ code: 'plugin-newer-than-host', hint: 'the plugin needs a newer DSH than this one; upgrade DSH or use an older plugin version' })
  if (result?.verdict === 'fail' && !unresolved.length && !needsApproval.length) {
    const issue = ['schema-additional-properties', 'tool-output-required', 'legacy-patch-dialect', 'missing-service'].find((c) => codes.has(c))
    if (issue) unresolved.push({ code: issue, hint: 'no verified repair for this diagnostic; review the reported plugin entry and its declarations' })
    else unresolved.push({ code: 'unknown-failure', hint: 'the plugin fails without a known signature; needs reading its code (Creator mode agent)' })
  }
  return { needsApproval, unresolved }
}

/** Uniform stop conditions at every boundary, including after a proposed fix. */
export function stopRepair(result) {
  const { needsApproval, unresolved } = residuals(result)
  const blocked = unresolved.find(({ code }) => STOP_HINTS.has(code) ||
    ['incompatible-version', 'collateral-damage', 'plugin-newer-than-host', 'sidecar', 'native-build'].includes(code))
  let reason = blocked?.hint
  if (result.verdict === 'not-published') reason = 'the plugin is not published (check the name and version)'
  else if (result.codes?.includes('package-manager')) reason = 'the trial machine failed to run its package manager: ' + (result.layers?.L1?.error ?? 'see the install log')
  else if (result.verdict === 'infra-fail') reason ??= 'the trial environment failed; check the runtime and registry before retrying'
  else if (result.verdict !== 'fail' && result.verdict !== 'pass') reason ??= STOP_HINTS.get('load-unverified')
  if (reason) return { outcome: 'unfixable', reason, unresolved, final: result }
  if (needsApproval.length) return { outcome: 'needs-approval', needsApproval, unresolved, final: result }
  return null
}
