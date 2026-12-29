/** Offline evidence only. No plugin imports, commands, installation or network I/O. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dependencyTarget } from './dependency.js'
import { valid, validRange, satisfies } from './sources/semver.js'

const contracts = JSON.parse(readFileSync(fileURLToPath(new URL('./contracts.json', import.meta.url)), 'utf8'))
const versions = new Map(contracts.versions.map(row => [row.version, Object.freeze(row)]))
export function contractFor(version) { return versions.get(version) ?? null }

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`Expected an object for ${field}`)
  return value
}

function rangeStatus(name, value, target, peer = false) {
  const opts = { includePrerelease: name !== 'engines.node' && name !== 'host.node' }
  const workspace = peer && ['workspace:*','workspace:~','workspace:^'].includes(value)
  const ok = workspace || (typeof value === 'string' && value.trim() && validRange(value, opts))
  return { name, range: value, status: !ok ? 'invalid' : workspace || satisfies(target, value, opts) ? 'matches' : 'mismatch' }
}

export function compatibility(manifest, { targets = [...versions.keys()], node = process.versions.node } = {}) {
  object(manifest, 'package.json')
  if (!valid(node)) throw new TypeError('Expected an exact Node version')
  if (!Array.isArray(targets) || !targets.length || targets.some(v => !valid(v))) throw new TypeError('Expected exact DSH versions')
  const engines = Object.hasOwn(manifest, 'engines') ? object(manifest.engines, 'engines') : {}
  const peers = Object.hasOwn(manifest, 'peerDependencies') ? object(manifest.peerDependencies, 'peerDependencies') : {}
  const deps = Object.entries(peers).filter(([k]) => k === '@deepseek-ai/dsh' || k.startsWith('@deepseek-ai/dsh-'))
  const claimsEngine = Object.hasOwn(engines, 'dsh')
  const rows = [...new Set(targets)].map(version => {
    const contract = contractFor(version)
    const gate = contract?.gate ?? 'unknown'
    const engine = claimsEngine ? [rangeStatus('engines.dsh', engines.dsh, version)] : []
    const peer = deps.map(([name, range]) => rangeStatus(name, range, version, true))
    const native = gate === 'peers' ? peer : gate === 'engines-first' ? (claimsEngine ? engine : peer) : []
    // An old host ignoring engines.dsh does not make that plugin author's constraint disappear.
    const additional = gate === 'peers' ? engine : gate === 'engines-first' ? [] : [...engine, ...peer]
    const nodeChecks = []
    if (contract?.node) nodeChecks.push(rangeStatus('host.node', contract.node, node))
    if (contract?.main) nodeChecks.push(rangeStatus('import.meta.main', '^22.18.0 || >=24.2.0', node))
    if (Object.hasOwn(engines, 'node')) nodeChecks.push(rangeStatus('engines.node', engines.node, node))
    const failed = list => list.some(item => item.status !== 'matches')
    const status = failed(nodeChecks) ? 'node-mismatch' : failed(native) ? 'gate-mismatch'
      : failed(additional) ? 'declared-mismatch' : !contract || !['peers', 'engines-first'].includes(gate)
        ? 'unknown' : native.length ? 'range-match' : 'undeclared'
    // DSH includes prereleases. npm may reject that same range if the CLI is also installed
    // in the consuming project. Other DSH packages may have a different version from the CLI.
    const direct = peer.find(p => p.name === '@deepseek-ai/dsh')
    const peerWarning = direct?.status === 'matches' && version.split('+', 1)[0].includes('-') &&
      !direct.range.startsWith('workspace:') && !satisfies(version, direct.range)
      ? { code: 'npm-peer-prerelease', name: direct.name, range: direct.range,
          optional: manifest.peerDependenciesMeta?.[direct.name]?.optional === true } : null
    return { version, known: !!contract, revision: contract?.revision ?? null, gate, status, native, additional, nodeChecks,
      entry: contract?.entry ?? null, ...(peerWarning && { peerWarning }) }
  })
  return { schema: 'dsh-autofit/compat/v1', scope: 'static', name: manifest.name ?? null, version: manifest.version ?? null,
    node, bundle: !!manifest.dsh?.bundle, rows }
}

/** Scan direct dependencies in an explicit profile. No resolution hooks, imports or registry lookups. */
export function profileCompatibility(dir, options = {}) {
  const { rows, node } = compatibility({}, options)
  const profile = object(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), 'profile')
  const deps = Object.hasOwn(profile, 'dependencies') ? object(profile.dependencies, 'dependencies') : {}
  const packages = []
  const unresolved = []
  for (const name of Object.keys(deps).sort()) {
    if (!/^(?:@[\w-][\w.-]*\/)?[\w~][\w.~-]*$/.test(name)) {
      unresolved.push({ name, reason: 'invalid-name' })
      continue
    }
    try {
      const pkg = object(JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')), 'package')
      const target = dependencyTarget(name, deps[name])
      if (!target || pkg.name !== target.name || !valid(pkg.version)) {
        unresolved.push({ name, reason: 'identity' })
        continue
      }
      const report = compatibility(pkg, options)
      if (target.alias) report.dependencyName = name
      packages.push(report)
    } catch (err) {
      unresolved.push({ name, reason: err.code === 'ENOENT' ? 'missing' : 'unreadable-manifest' })
    }
  }
  const targets = rows.map(({ version }, i) => {
    const blocked = []
    const newlyBlocked = []
    const needsReview = []
    for (const pkg of packages) {
      const { status, peerWarning } = pkg.rows[i]
      const key = pkg.dependencyName ?? pkg.name
      if (status.endsWith('-mismatch')) {
        blocked.push(key)
        if (i && !pkg.rows[0].status.endsWith('-mismatch')) newlyBlocked.push(key)
      } else if (peerWarning || status !== 'range-match' || !pkg.bundle) needsReview.push(key)
    }
    return { version, blocked, newlyBlocked, needsReview }
  })
  return { schema: 'dsh-autofit/profile/v1', scope: 'static', node, targets, packages, unresolved }
}
