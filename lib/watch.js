/** Track resolved packages, never infer the installed version from a registry range. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { satisfies, valid, validRange } from './sources/semver.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const pkgName = /^(?:@[\w-][\w.-]*\/)?[\w][\w.-]*$/
const allowed = name => typeof name === 'string' && pkgName.test(name) && !name.startsWith('@deepseek-ai/') && name !== 'dsh-autofit'

async function json(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null }
}

async function dependency(dir, name, declaration) {
  if (typeof declaration !== 'string' || !allowed(name)) return null
  const installed = await json(path.join(dir, 'node_modules', name, 'package.json'))
  if (installed?.name !== name || !valid(installed.version)) return null
  const version = installed.version
  let spec
  if (/^(file|link):./.test(declaration)) {
    spec = path.resolve(dir, declaration.replace(/^(file|link):/, ''))
    if (!/\.(?:tgz|tar\.gz)$/i.test(spec)) {
      const source = await json(path.join(spec, 'package.json'))
      if (source?.name !== name || source.version !== version) return null
    }
  } else if (declaration.trim() && (validRange(declaration) || /^[a-z][\w.-]*$/i.test(declaration))) {
    if (validRange(declaration) && !satisfies(version, declaration)) return null
    spec = `${name}@${version}`
  } else {
    // Never silently replace a git, alias, tarball or workspace dependency with a same-name npm package.
    return null
  }
  return { name, version, spec, fingerprint: digest([name, declaration, version, spec]) }
}

/**
 * One watcher per active profile. The first sample is a baseline, not a request to download every plugin.
 * Background probes perform L1 only. An interactive job gets the next slot before another queued L1.
 */
export function installWatcher({ profileDir, dataDir, hostVersion, run, warn = () => {} }) {
  const pending = new Map()
  // An unidentified launcher must not share persisted results across host restarts.
  const memory = hostVersion ? null : new Map()
  const folder = profileDir && path.join(dataDir, 'checks', digest([path.resolve(profileDir), hostVersion, process.version, process.platform, process.arch]))
  const file = name => path.join(folder, digest(name) + '.json')
  const deps = async () => {
    if (!profileDir) return null
    const manifest = await json(path.join(profileDir, 'package.json'))
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null
    const deps = manifest.dependencies ?? {}
    return typeof deps === 'object' && !Array.isArray(deps) ? deps : null
  }
  async function current(name, snapshot) {
    const declarations = snapshot ?? await deps()
    return declarations && Object.hasOwn(declarations, name) ? dependency(profileDir, name, declarations[name]) : null
  }
  async function save(item, result) {
    const record = { fingerprint: item.fingerprint, version: item.version, result }
    if (memory) { memory.set(item.name, record); return }
    const tmp = file(item.name) + '.' + randomUUID() + '.tmp'
    await mkdir(folder, { recursive: true })
    try {
      await writeFile(tmp, JSON.stringify(record), { mode: 0o600 })
      await rename(tmp, file(item.name))
    } finally { await rm(tmp, { force: true }) }
  }
  async function readStatus(name, version, declarations) {
    if (!folder || !allowed(name)) return null
    const saved = memory ? memory.get(name) : await json(file(name))
    if (!saved?.fingerprint || (version && saved.version !== version)) return null
    const item = await current(name, declarations)
    if (!item || item.fingerprint !== saved.fingerprint) return null
    return saved.result ?? null
  }
  const status = (name, version) => readStatus(name, version)
  async function list() {
    const checks = []
    const declarations = await deps()
    for (const name of Object.keys(declarations ?? {})) {
      const check = await readStatus(name, null, declarations)
      if (check) checks.push([name, { at: check.at, version: check.version, verdict: check.verdict, spec: check.spec }])
    }
    return Object.fromEntries(checks)
  }

  let previous = null
  let scanning = null
  let draining = null
  let stopped = false

  async function scan() {
    const declarations = await deps()
    if (!declarations || stopped) return
    const snapshot = new Map()
    const names = Object.keys(declarations).filter(allowed)
    for (let i = 0; i < names.length; i += 12) {
      const batch = names.slice(i, i + 12)
      const items = await Promise.all(batch.map(name => dependency(profileDir, name, declarations[name])))
      for (const [j, item] of items.entries()) {
        const name = batch[j]
        if (item) snapshot.set(name, item.fingerprint)
        // A transient missing manifest during a reinstall must not trigger an identical trial.
        else if (previous?.has(name) && previous.get(name).declaration === declarations[name]) snapshot.set(name, previous.get(name).fingerprint)
        if (previous && item && previous.get(name)?.fingerprint !== item.fingerprint) pending.set(name, item)
      }
    }
    for (const name of pending.keys()) if (!snapshot.has(name)) pending.delete(name)
    if (memory) for (const name of memory.keys()) if (!snapshot.has(name)) memory.delete(name)
    previous = new Map([...snapshot].map(([name, fingerprint]) => [name, { fingerprint, declaration: declarations[name] }]))
  }

  async function drain() {
    // A temporarily missing manifest must neither lose its queued check nor block other names.
    const deferred = new Set()
    while (!stopped && pending.size) {
      const name = deferred.size ? [...pending.keys()].find(n => !deferred.has(n)) : pending.keys().next().value
      if (!name) break
      const item = pending.get(name)
      try {
        const actual = await current(name)
        if (!actual || stopped) { deferred.add(name); continue }
        if (pending.get(name) !== item) continue
        pending.delete(name)
        if (actual.fingerprint !== item.fingerprint) continue
        const out = await run(item.spec)
        if (out.busy) {
          if (!pending.has(name) && !stopped) pending.set(name, item)
          return
        }
        if (stopped || (await current(name))?.fingerprint !== item.fingerprint) continue
        if (hostVersion && out.value.host?.version && out.value.host.version !== hostVersion) {
          warn('DSH runtime changed during a background trial. Discarded the result.')
          continue
        }
        const pkg = out.value.L1?.describe
        if ((pkg?.name && pkg.name !== name) || (pkg?.version && pkg.version !== item.version)) {
          warn('Trial package identity differs from the installed package. Discarded the result.')
          continue
        }
        await save(item, { ...out.value, version: item.version, spec: item.spec, trigger: 'installed', scope: 'install', at: new Date().toISOString() })
      } catch (err) { deferred.add(name); warn(`Could not check ${name}: ${err.message}`) }
      await yieldTurn()
    }
  }
  async function tick() {
    if (stopped || !profileDir) return
    scanning ??= scan().finally(() => { scanning = null })
    await scanning
    draining ??= drain().finally(() => { draining = null })
    await draining
  }
  return { tick, status, list, stop() { stopped = true; pending.clear() } }
}
