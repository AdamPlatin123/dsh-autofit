/** Live status of this Host only. Never return source credentials or paths to the browser. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { valid } from '../sources/semver.js'
import { inspectManifest } from './profile.js'

/** Match live entries only. The bundle version belongs to the profile on disk. */
export async function hostEvidence(manager, name, version) {
  if (typeof manager?.listBundles !== 'function') return null
  try {
    const list = await manager.listBundles({ names: [name] })
    const matches = list.filter(b => b?.name === name)
    if (matches.length !== 1) return null
    const [info] = matches
    if (!info || info.version !== version || !info.installed) return null
    const result = { state: 'unknown', total: 0, active: 0 }
    if (info.availability === 'missing') return { ...result, state: 'missing' }
    if (info.error) return { ...result, state: 'failed' }
    if (info.enabled === false) return { ...result, state: 'disabled' }
    if (!info.enabled || !Array.isArray(info.rows) || !info.rows.length) return result
    result.total = info.rows.length
    const inventory = await manager.listPlugins()
    if (!Array.isArray(inventory)) return null
    // A Loader entry ID is unique. During reload, two fibers with the same ID
    // are ambiguous even when they refer to different module names.
    const entries = new Map()
    for (const entry of inventory) {
      const id = entry?.entryId
      if (typeof id === 'string' && id) entries.set(id, entries.has(id) ? null : entry)
    }
    const states = info.rows.map(row => {
      const id = row?.entryId
      const entry = entries.get(id)
      if (!entry || typeof row.moduleName !== 'string' || !row.moduleName || row.moduleName !== entry.moduleName) return 'unknown'
      entries.delete(id)
      return entry.enabled === false ? 'disabled' : entry.fiberPhase ?? 'unknown'
    })
    result.active = states.filter(s => s === 'active').length
    result.state = states.includes('failed') ? 'failed' : result.active === result.total ? 'active'
      : states.every(s => s === 'disabled') ? 'disabled' : 'partial'
    return result
  } catch { return null }
}

export async function installedReport({ watcher, manager, name, version, profile, dsh }) {
  if (typeof name !== 'string' || !/^(?:@[\w-][\w.-]*\/)?[\w~][\w.~-]*$/.test(name) || !valid(version)) return null
  let snapshot
  try { snapshot = await watcher.snapshotInstalled(name, version) } catch { return null }
  const live = await hostEvidence(manager, name, version)
  if (!snapshot && !live) return null
  let report
  let canTrial = false
  if (snapshot) {
    if (typeof snapshot.fingerprint !== 'string' || !snapshot.fingerprint) return null
    try {
      const pkg = JSON.parse(await readFile(join(snapshot.dir, 'package.json'), 'utf8'))
      if (pkg.name !== snapshot.name || pkg.version !== version) return null
      report = inspectManifest(pkg, { dsh: valid(dsh) || undefined })
      canTrial = Boolean(await watcher.resolveInstalled(name, version))
      // A profile can change while reading the manifest or resolving its original source.
      // Compare like-for-like snapshots. A local trial target also fingerprints its source.
      if ((await watcher.snapshotInstalled(name, version))?.fingerprint !== snapshot.fingerprint) return null
    } catch {
      // The package may have disappeared mid-update. Never send path-bearing I/O errors to the client.
      return null
    }
  }
  const profileName = typeof profile === 'string' && !/[\\/:\x00-\x1f]/.test(profile) ? profile : null
  // listPlugins() exposes no running package version. Old fibers can remain active
  // after an update until restart, even when both disk snapshots already match.
  const current = { ...live, state: live?.state ?? 'unknown', runtimeVersion: null, profile: profileName,
    origin: snapshot?.origin ?? 'host', gate: report?.host.gate ?? 'unknown', dsh: valid(dsh) || null }
  return { scope: 'installed', current, spec: name + '@' + version,
    verdict: ['failed', 'missing'].includes(current.state) ? 'fail' : 'inconclusive',
    codes: report?.reasons ?? [], canTrial }
}
