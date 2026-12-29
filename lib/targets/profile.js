/** Static evidence for a package or the direct dependencies of an explicitly selected profile. */
import { readFileSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { release } from 'node:os'
import { dependencyTarget } from '../dependency.js'
import { compatibility } from '../compat.js'
import { valid, satisfies } from '../sources/semver.js'
import { goTargets } from './go.js'

const platforms = new Set('aix android darwin freebsd haiku linux openbsd sunos win32 cygwin netbsd wsl'.split(' '))
const packageKey = /^(?:@[\w-][\w.-]*\/)?[\w~][\w.~-]*$/
const read = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))

function admits(list, target) {
  if (list === undefined) return true
  const values = Array.isArray(list) ? list : [list]
  if (!values.every(x => typeof x === 'string') || values.includes('!' + target)) return false
  return !values.some(x => !x.startsWith('!')) || values.includes(target) || values.includes('any')
}

function validateHost({ dsh, node = process.versions.node,
  platform = process.platform === 'linux' && /microsoft/i.test(release()) ? 'wsl' : process.platform,
  arch = process.arch } = {}) {
  if (!platforms.has(platform) || !valid(node) || (dsh !== undefined && !valid(dsh)) ||
      typeof arch !== 'string' || !/^[a-z0-9_]+$/.test(arch)) throw Error('Invalid Host platform, architecture or version')
  return { dsh, node, platform, arch }
}

export function inspectManifest(pkg, options = {}) {
  const { dsh, node, platform, arch } = validateHost(options)
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg) || typeof pkg.name !== 'string' ||
      !packageKey.test(pkg.name) || !valid(pkg.version))
    throw Error('A plugin manifest needs a package name and an exact version')
  const bundle = pkg.dsh?.bundle
  const patches = [].concat(bundle?.patch ?? [])
  const reasons = []
  if (!patches.length || !patches.every(p => typeof p === 'string' && p.trim())) reasons.push('not-bundle')
  const supported = bundle?.platforms
  const os = platform === 'wsl' ? 'linux' : platform
  if (supported !== undefined && (!Array.isArray(supported) || !supported.length || !supported.every(v => platforms.has(v))))
    reasons.push('invalid-platforms')
  else if (supported && !supported.includes(os) && !supported.includes(platform)) reasons.push('unsupported-platform')
  if (!admits(pkg.os, os)) reasons.push('npm-os')
  if (!admits(pkg.cpu, arch)) reasons.push('npm-cpu')
  const gate = dsh ? compatibility(pkg, { node, targets: [dsh] }).rows[0] : null
  if (gate?.status.endsWith('-mismatch')) reasons.push(gate.status)
  if (!gate && pkg.engines?.node && !satisfies(node, pkg.engines.node)) reasons.push('node-mismatch')
  const host = { platform, arch, node, dsh: dsh ?? null, gate: gate?.status ?? 'unknown' }
  if (gate?.peerWarning) host.peerWarning = gate.peerWarning
  const web = pkg.dsh?.client && (pkg.dsh.client.platform ?? 'web') !== 'web'
  const entries = [
    ['web', 'DSH', '用目标 CLI 的临时 web 配置复测安装和加载。'],
    ['desktop', 'DeepSeek Harness Desktop', '使用应用内插件管理器，核对内置 DSH 版本和 desktop 配置。'],
    ['community-desktop', 'DSH Desktop', '使用桌面应用实际连接的宿主及其配置，核对内置 DSH 和 Node 版本。'],
  ].map(([id, label, reason]) => ({
    id, label, status: reasons.length ? 'blocked' : web ? 'unknown' : 'conditional',
    reason: reasons.length ? reasons.join(', ') : web ? '目标不是已验证的网页客户端，请在实际前端检查。' : reason,
  }))
  // A phone may use a remote host. Never project this computer's CPU/OS onto it.
  return { name: pkg.name, version: pkg.version, scope: 'static', host, reasons, targets: [...entries, ...goTargets(pkg)] }
}

export function inspectProfile(dir, options = {}) {
  validateHost(options)
  const profile = read(dir)
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw Error('Invalid profile manifest')
  const { dependencies = {} } = profile
  if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) throw Error('Invalid profile dependencies')
  const enabled = profile.dsh?.profile?.bundles
  const packages = []
  const unresolved = []
  for (const key of Object.keys(dependencies).sort()) {
    if (!packageKey.test(key)) { unresolved.push({ key, reason: 'invalid-name' }); continue }
    let pkg
    try { pkg = read(join(dir, 'node_modules', key)) }
    catch (err) { unresolved.push({ key, reason: err.code === 'ENOENT' ? 'missing' : 'unreadable' }); continue }
    const target = dependencyTarget(key, dependencies[key])
    if (!target || pkg?.name !== target.name) { unresolved.push({ key, reason: 'identity' }); continue }
    try {
      packages.push({ key, selected: Array.isArray(enabled) ? enabled.includes(key) : null, ...inspectManifest(pkg, options) })
    } catch { unresolved.push({ key, reason: 'invalid-manifest' }) }
  }
  return { scope: 'static', profile: basename(resolve(dir)), packages, unresolved }
}
