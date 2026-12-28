/** Track resolved packages, never infer the installed version from a registry range. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { gitInstall, isSafeSpec } from './sources/offer.js'
import { satisfies, valid, validRange } from './sources/semver.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const pkgName = /^(?:@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/i
const thirdParty = name => typeof name === 'string' && name.length <= 214 && pkgName.test(name) && !/^@deepseek-ai\//i.test(name)
const allowed = name => thirdParty(name) && name.toLowerCase() !== 'dsh-autofit'

async function json(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null }
}

// pnpm records relative local sources against the profile and can abbreviate the home directory.
// Never turn a URI authority or UNC path into an implicit network filesystem read.
function localSpec(dir, declaration) {
  let value = declaration.replace(/^(?:file|link):/, '')
  if (/^file:\/\/\//.test(declaration)) {
    try {
      const url = new URL(declaration)
      if (url.host || url.search || url.hash) return null
      value = fileURLToPath(url)
    } catch { return null }
  }
  if (!value || /^[\\/]{2}|[\0\r\n]/.test(value) || /^[a-z][a-z+.-]+:/i.test(value)) return null
  if (/^~(?=$|[\\/])/.test(value)) value = path.join(homedir(), value.slice(1))
  return path.resolve(dir, value)
}

/** Only preserve safe, immutable Git addresses. Do not rewrite SSH, a branch or a credentialed URL. */
function pinnedGit(value) {
  if (!isSafeSpec(value)) return false
  const pin = /^(.*)#([a-f\d]{40})(?:&path:\/([\w.@+/-]+))?$/.exec(value)
  if (!pin) return false
  const [, repo, commit, subdir] = pin
  const shorthand = /^(github|gitlab|bitbucket):([\w.-]+\/[\w.-]+)$/.exec(repo)
  if (!shorthand && !repo.startsWith('git+https://')) return false
  const hosts = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' }
  const url = shorthand ? `https://${hosts[shorthand[1]]}/${shorthand[2]}` : repo.slice(4)
  return !!gitInstall(url, commit, subdir).install
}

// A profile registry or private mirror may differ from the one a throwaway web profile uses.
// Inspect only local routing hints once per scan. Never return or cache config text or credentials.
async function registryHints(dir, env) {
  const custom = new Set()
  function note(scope, address) {
    if (!/^https:\/\/registry\.npmjs\.org\/?$/i.test(address)) custom.add(scope || 'default')
  }
  for (const key of ['npm_config_registry', 'NPM_CONFIG_REGISTRY', 'pnpm_config_registry', 'PNPM_CONFIG_REGISTRY'])
    if (env[key]) note(null, env[key])
  await Promise.all(['.npmrc', 'pnpm-workspace.yaml', 'node_modules/.modules.yaml'].map(async name => {
    const file = path.join(dir, name)
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.size > 4_000_000) { custom.add('default'); return }
      const text = await readFile(file, 'utf8')
      for (const [, scope, value] of text.matchAll(/^[ \t]*(?:(@[\w.-]+):)?registry[ \t]*[=:][ \t]*([^\r\n]*)/gim))
        note(scope, value.trim())
      // pnpm's generated .modules.yaml has a 'registries' mapping (including a 'default' key).
      const block = /^registries:[ \t]*([^\r\n]*)((?:\r?\n[ \t]+[^\r\n]*)*)/m.exec(text)
      if (block) {
        if (block[1]) custom.add('default')
        for (const line of block[2].trim().split(/\r?\n/)) {
          const row = /^['"]?(default|@[\w.-]+)['"]?:\s*['"]?([^'"\s]+)['"]?$/.exec(line.trim())
          if (row) note(row[1], row[2])
          else custom.add('default')
        }
      }
    } catch (err) { if (err.code !== 'ENOENT') custom.add('default') }
  }))
  return name => custom.has('default') || custom.has(name.split('/')[0])
}

async function dependency(profileDir, dependencyName, declaration, custom, snapshotOnly) {
  if (typeof declaration !== 'string' || !thirdParty(dependencyName)) return null
  let dir, installed
  try {
    dir = await realpath(path.join(profileDir, 'node_modules', dependencyName))
    const manifest = path.join(dir, 'package.json')
    if (!(await lstat(manifest)).isFile()) return null
    installed = await json(manifest)
  } catch { return null }
  const { name, version } = installed ?? {}
  if (!thirdParty(name) || !valid(version)) return null
  const alias = /^npm:((?:@[\w.~-]+\/)?[\w.~-]+)(?:@([^@:/\r\n]+))?$/.exec(declaration)
  if (name !== (alias?.[1] ?? dependencyName)) return null
  let origin = 'unknown', spec = null, stamp
  const target = alias ? alias[2] ?? '*' : declaration
  if (!allowed(name) || !allowed(dependencyName)) {
    origin = 'self'
  } else if (/^(?:file:|link:|\.{1,2}[\\/]|~[\\/])/.test(declaration) || path.isAbsolute(declaration) || /^[^/:\\]+\.(?:tgz|tar\.gz)$/i.test(declaration)) {
    const local = localSpec(profileDir, declaration)
    const archive = /\.(?:tgz|tar\.gz)$/i.test(declaration)
    origin = archive ? 'archive' : 'directory'
    if (local && !snapshotOnly) {
      try {
        const info = await stat(local)
        if (archive && info.isFile() && info.size > 0 && !declaration.startsWith('link:')) {
          stamp = [info.size, info.mtimeMs, info.ctimeMs]
          spec = local
        } else if (!archive && info.isDirectory()) {
          const source = await json(path.join(local, 'package.json'))
          if (source?.name === name && source.version === version) {
            stamp = digest(source)
            spec = local
          }
        }
      } catch { /* an original directory/archive can be removed after installation */ }
    }
  } else if (pinnedGit(declaration)) {
    origin = 'git-pinned'
    if (!custom(name)) spec = declaration
  } else if (/^(?:git[+:@]|github:|gitlab:|bitbucket:)/i.test(declaration)) {
    origin = 'git'
  } else if (/^https?:/i.test(declaration)) {
    origin = 'remote'
  } else if (declaration.startsWith('workspace:')) {
    origin = 'workspace'
  } else if (target.trim() && (validRange(target) || /^[a-z][\w.-]*$/i.test(target))) {
    const redirected = custom(name) || (installed._resolved && !/^https:\/\/registry\.npmjs\.org\//i.test(installed._resolved))
    origin = redirected ? 'custom-registry' : alias ? 'npm-alias' : 'npm'
    if (!redirected && (!validRange(target) || satisfies(version, target))) {
      spec = alias ? `${dependencyName}@npm:${name}@${version}` : `${name}@${version}`
    }
  }
  return { name, dependencyName, version, dir, origin, spec,
    fingerprint: digest([dependencyName, dir, declaration, installed, spec, stamp]) }
}

/**
 * One watcher per active profile. The first sample is a baseline, not a request to download every plugin.
 * Background probes perform L1 only. An interactive job gets the next slot before another queued L1.
 */
export function installWatcher({ profileDir, dataDir, hostVersion, run, warn = () => {}, env = process.env }) {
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
    if (typeof deps !== 'object' || Array.isArray(deps)) return null
    return { declarations: deps, custom: await registryHints(profileDir, env) }
  }
  async function current(name, snapshot, snapshotOnly = false) {
    const profile = snapshot ?? await deps()
    return profile && Object.hasOwn(profile.declarations, name)
      ? dependency(profileDir, name, profile.declarations[name], profile.custom, snapshotOnly) : null
  }
  // The detail page supplies only package identity. Never treat it as an npm origin.
  async function resolveInstalled(name, version) {
    if (!allowed(name) || typeof version !== 'string' || !valid(version)) return null
    const item = await current(name)
    if (!item?.spec || item.version !== version) return null
    return item
  }
  // Internal Host API only. No install spec, registry, request address or raw declaration goes on the wire.
  async function snapshotInstalled(name, version) {
    if (!thirdParty(name) || !valid(version)) return null
    const item = await current(name, undefined, true)
    if (!item || item.version !== version) return null
    const { spec, ...snapshot } = item
    return snapshot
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
    const profile = await deps()
    for (const name of Object.keys(profile?.declarations ?? {})) {
      const check = await readStatus(name, null, profile)
      if (check) checks.push([name, { at: check.at, version: check.version, verdict: check.verdict, spec: check.spec }])
    }
    return Object.fromEntries(checks)
  }

  let previous = null
  let scanning = null
  let draining = null
  let stopped = false

  async function scan() {
    const profile = await deps()
    if (!profile || stopped) return
    const { declarations } = profile
    const snapshot = new Map()
    const names = Object.keys(declarations).filter(allowed)
    for (let i = 0; i < names.length; i += 12) {
      const batch = names.slice(i, i + 12)
      const items = await Promise.all(batch.map(name => current(name, profile)))
      for (const [j, item] of items.entries()) {
        const name = batch[j]
        if (item) snapshot.set(name, item.fingerprint)
        // A transient missing manifest during a reinstall must not trigger an identical trial.
        else if (previous?.has(name) && previous.get(name).declaration === declarations[name]) snapshot.set(name, previous.get(name).fingerprint)
        if (previous && item?.spec && !profile.custom(item.name) && ['directory', 'npm'].includes(item.origin) &&
            previous.get(name)?.fingerprint !== item.fingerprint) pending.set(name, item)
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
  return { tick, status, list, resolveInstalled, snapshotInstalled, stop() { stopped = true; pending.clear() } }
}
