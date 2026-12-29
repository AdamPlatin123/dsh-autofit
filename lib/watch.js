/** Track resolved packages, never infer the installed version from a registry range. */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { DEFAULT_REGISTRY, gitInstall, isPackageName, isSafeSpec } from './sources/offer.js'
import { dependencyTarget } from './dependency.js'
import { satisfies, valid, validRange } from './sources/semver.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const pkgName = /^(?:@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/i
const thirdParty = name => typeof name === 'string' && name.length <= 214 && pkgName.test(name) && !/^@deepseek-ai\//i.test(name)
const allowed = name => thirdParty(name) && name.toLowerCase() !== 'dsh-autofit'

// A trial of an installed dependency can expose a path, a private Git address or package-manager
// output. Both the detail page and background cache use only the known identity and typed evidence.
const label = value => typeof value === 'string' && /^[\w.-]{1,100}$/.test(value) ? value : null
const codes = values => (Array.isArray(values) ? values.slice(0, 80).map(label).filter(Boolean) : [])
export function installedTrialSummary(item, result) {
  const d = result.L1?.describe
  const impact = d?.profileImpact
  return {
    spec: (item.dependencyName ?? item.name) + '@' + item.version,
    verdict: label(result.verdict), codes: codes(result.codes),
    durationMs: Number.isFinite(result.durationMs) ? result.durationMs : null,
    host: { version: valid(result.host?.version), tier: label(result.host?.tier) },
    L1: {
      status: label(result.L1?.status), codes: codes(result.L1?.codes),
      describe: d ? {
        name: thirdParty(d.name) ? d.name : null, version: valid(d.version),
        kind: label(d.kind), targetProfile: label(d.targetProfile),
        profileImpact: impact ? { level: label(impact.level) } : null,
      } : null,
    },
    L2: {
      host: { status: label(result.L2?.host?.status), fatal: result.L2?.host?.fatal === true },
      client: { status: label(result.L2?.client?.status) },
    },
  }
}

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

// A file may have been replaced after installation. Read only the npm manifest, without unpacking
// anything to disk. stdin keeps drive letters away from GNU tar's remote-archive syntax on Windows.
async function archiveStamp(file, name, version) {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || !info.size) return null
    const bytes = await new Promise((resolve, reject) => {
      const { PATH, SystemRoot, WINDIR } = process.env
      const child = spawn('tar', ['-xzOf', '-', 'package/package.json'], {
        stdio: [handle.fd, 'pipe', 'ignore'], windowsHide: true, timeout: 5000, env: { PATH, SystemRoot, WINDIR },
      })
      const chunks = []
      const limit = 1024 * 1024
      let size = 0
      child.once('error', reject)
      child.stdout.once('error', reject)
      child.stdout.on('data', data => {
        size += data.length
        if (size > limit) child.kill()
        else chunks.push(data)
      })
      child.once('close', code => resolve(code === 0 && size <= limit ? Buffer.concat(chunks) : null))
    })
    if (!bytes) return null
    const pkg = JSON.parse(bytes.toString('utf8'))
    if (pkg?.name !== name || pkg.version !== version) return null
    const now = await stat(file)
    const keys = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs']
    if (!keys.every(key => info[key] === now[key])) return null
    return [...keys.map(key => info[key]), digest(pkg)]
  } finally { await handle.close() }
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
  const files = new Set(['.npmrc', 'pnpm-workspace.yaml', 'node_modules/.modules.yaml'].map(name => path.join(dir, name)))
  function note(scope, address) {
    const value = address.trim().replace(/^(['"])(.*)\1$/, '$2')
    if (!/^https:\/\/registry\.npmjs\.org\/?$/i.test(value)) custom.add(scope?.toLowerCase() || 'default')
  }
  // The active profile may declare a mirror in a per-user config or route just one npm scope.
  const home = process.platform === 'win32' ? env.USERPROFILE ?? env.HOME : env.HOME
  function configPath(value) {
    if (!path.isAbsolute(value) || /^[\\/]{2}|[\0\r\n]/.test(value)) custom.add('default')
    else files.add(value)
  }
  if (home) configPath(path.join(home, '.npmrc'))
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue
    const hint = /^p?npm_config_(?:(@[\w.-]+):)?registry$/i.exec(key)
    if (hint) note(hint[1], value)
    if (/^p?npm_config_(?:user|global)config$/i.test(key)) configPath(value)
  }
  await Promise.all([...files].map(async file => {
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.size > 4_000_000) { custom.add('default'); return }
      const text = await readFile(file, 'utf8')
      for (const [, scope, value] of text.matchAll(/^[ \t]*['"]?(?:(@[\w.-]+):)?registry['"]?[ \t]*[=:][ \t]*([^\r\n]*)/gim))
        note(scope, value)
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
  return name => custom.has('default') || custom.has(name.split('/')[0].toLowerCase())
}

async function dependency(profileDir, dependencyName, declaration, custom, mode) {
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
  const resolved = dependencyTarget(dependencyName, declaration)
  if (!resolved || name !== resolved.name) return null
  let origin = 'unknown', spec = null, stamp
  const { alias, target } = resolved
  const archiveUrl = DEFAULT_REGISTRY + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz'
  const differentSource = installed._resolved != null && installed._resolved !== archiveUrl
  if (!allowed(name) || !allowed(dependencyName)) {
    origin = 'self'
  } else if (/^(?:file:|link:|\.{1,2}[\\/]|~[\\/])/.test(declaration) || path.isAbsolute(declaration) || /^[^/:\\]+\.(?:tgz|tar\.gz)$/i.test(declaration)) {
    const local = localSpec(profileDir, declaration)
    const archive = /\.(?:tgz|tar\.gz)$/i.test(declaration)
    origin = archive ? 'archive' : 'directory'
    // A queued background check may outlive a change to the profile's registry. Recheck
    // eligibility when resolving for the queue, when claiming it and before saving a result.
    if (local && (mode === 'trial' || (mode === 'watch' && !archive && !custom(name)))) {
      try {
        const info = await stat(local)
        if (archive && info.isFile() && info.size > 0 && !declaration.startsWith('link:')) {
          stamp = await archiveStamp(local, name, version)
          if (stamp) spec = local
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
  } else if (declaration === archiveUrl && isPackageName(name) && !differentSource) {
    // Matches the exact URL used by publicNpmArchive. Keep the archive even if the current
    // default registry differs. As with other archives, only an explicit request starts a trial.
    origin = 'npm-archive'
    spec = declaration
  } else if (/^https?:/i.test(declaration)) {
    origin = 'remote'
  } else if (declaration.startsWith('workspace:')) {
    origin = 'workspace'
  } else if (target.trim() && (validRange(target) || /^[a-z][\w.-]*$/i.test(target))) {
    const redirected = custom(name) || custom(dependencyName) || differentSource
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
  async function current(name, snapshot, mode = 'watch') {
    const profile = snapshot ?? await deps()
    return profile && Object.hasOwn(profile.declarations, name)
      ? dependency(profileDir, name, profile.declarations[name], profile.custom, mode) : null
  }
  // The detail page supplies only package identity. Never treat it as an npm origin.
  async function resolveInstalled(name, version) {
    if (!allowed(name) || typeof version !== 'string' || !valid(version)) return null
    const item = await current(name, undefined, 'trial')
    if (!item?.spec || item.version !== version) return null
    return item
  }
  // Internal Host API only. No install spec, registry, request address or raw declaration goes on the wire.
  async function snapshotInstalled(name, version) {
    if (!thirdParty(name) || !valid(version)) return null
    const item = await current(name, undefined, 'snapshot')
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
    if (!saved.result || !item.spec || !['npm', 'directory'].includes(item.origin)) return null
    // Rebuild the public fields even for older persisted records containing paths or free-form logs.
    const at = saved.result.at
    if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at)) return null
    return { ...installedTrialSummary(item, saved.result), version: item.version, trigger: 'installed', scope: 'install', at }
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
        const out = await run(item.spec, { name: item.name, version: item.version })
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
        await save(item, { ...installedTrialSummary(item, out.value), at: new Date().toISOString() })
      } catch (err) { deferred.add(name); warn(`Could not check ${name}: ${label(err.code) || 'unknown error'}`) }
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
