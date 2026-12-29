/**
 * dsh-autofit/probe — lightweight L1 (real install) + L2 (host and client load) trial for one plugin.
 *
 * Isolation (temp-home mode): a throwaway DSH_HOME holds a fresh `web` profile, so the user's
 * profiles are never touched. Install runs with the caller's environment (registry, proxy) and
 * pnpm's default of NOT running dependency build scripts, so no plugin code executes in L1.
 * Boot runs with a minimal environment: HOME inside the temp dir, no proxy, no credentials
 * (a dummy DeepSeek key satisfies the boot check). This is NOT a security sandbox — plugin code
 * runs on this machine during L2 exactly as it would after a real install. Use a container
 * when one is available for that.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { safeRemove } from './cleanup.js'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { clientMounted, findBrowser, inspectPage } from './cdp.js'
import { detectHost } from './host.js'
import { bootUrl, parseBoot, parseClient, parseInstall } from './signals.js'
import { describe } from '../describe.js'
import { satisfies, valid, validRange } from '../sources/semver.js'

export { detectHost, capabilitiesFor, compareVersions, resolveLauncher } from './host.js'
export { diagnose, parseBoot, parseClient, parseInstall, waitingServices, KNOWN_SERVICE_RENAMES } from './signals.js'
export { findBrowser } from './cdp.js'
export { describe, coreRows } from '../describe.js'

const PROFILE = 'web'
const redact = (s) => String(s).replace(/token=[^&#\s"']+/gi, 'token=…')

/** Environment for anything that starts DSH: the launcher's own variables, plus a pnpm shim when needed. */
function hostEnv(host, env, home) {
  const out = { ...env, ...host.launcher.env, DSH_HOME: home }
  delete out.DSH_PROFILE
  delete out.DSH_PROFILE_DIR
  // pnpm the way the host runs it: the app's own invocation (ProfileContext.packageManager), else a pnpm bundled
  // next to the runtime, else whatever is on PATH.
  const inv = host.pnpm?.invocation
    ?? (host.pnpm?.bundled ? { command: process.execPath, args: [host.pnpm.bundled.entry], env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} } : null)
  if (!host.pnpm?.onPath && inv && home) {
    const dir = path.join(home, '.autofit-bin')
    mkdirSync(dir, { recursive: true })
    const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`
    if (process.platform === 'win32') {
      const sets = Object.entries(inv.env ?? {}).map(([k, v]) => `@set "${k}=${v}"\r\n`).join('')
      writeFileSync(path.join(dir, 'pnpm.cmd'), `${sets}@${q(inv.command)} ${(inv.args ?? []).map(q).join(' ')} %*\r\n`)
    } else {
      const exports = Object.entries(inv.env ?? {}).map(([k, v]) => `export ${k}=${q(v)}\n`).join('')
      writeFileSync(path.join(dir, 'pnpm'), `#!/bin/sh\n${exports}exec ${q(inv.command)} ${(inv.args ?? []).map(q).join(' ')} "$@"\n`, { mode: 0o755 })
    }
    out.PATH = `${dir}${path.delimiter}${out.PATH ?? ''}`
  }
  return out
}

function exec(host, args, env, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(host.launcher.command, [...host.launcher.prefix, ...args], { env, cwd: env.DSH_HOME, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    let timedOut = false
    const timer = setTimeout(async () => {
      timedOut = true
      await killTree(child)
      resolve({ code: 124, out })
    }, timeoutMs)
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: timedOut ? 124 : code ?? 127, out }) })
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: 127, out: String(err) }) })
  })
}

function bootEnv(home, base) {
  const env = { PATH: base.PATH, DSH_HOME: home, HOME: path.join(home, 'user'), USERPROFILE: path.join(home, 'user'),
    TMPDIR: path.join(home, 'tmp'), TEMP: path.join(home, 'tmp'), TMP: path.join(home, 'tmp'),
    LANG: base.LANG ?? 'C.UTF-8', BROWSER: 'none', DEEPSEEK_API_KEY: 'sk-dsh-autofit-probe' }
  for (const k of ['SystemRoot', 'ComSpec', 'PATHEXT', 'WINDIR', 'NVM_DIR']) if (base[k]) env[k] = base[k]
  mkdirSync(env.HOME, { recursive: true })
  mkdirSync(env.TMPDIR, { recursive: true })
  return env
}

/** Kill the trial's whole process tree and wait for that to finish (Windows: taskkill /T, awaited). */
function killTree(child) {
  if (!child.pid) return Promise.resolve()
  return new Promise((resolve) => {
    const fallback = () => { try { child.kill('SIGKILL') } catch { /* gone */ } resolve() }
    try {
      if (process.platform === 'win32') {
        const k = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        const done = setTimeout(resolve, 10_000)
        k.on('close', () => { clearTimeout(done); resolve() })
        k.on('error', () => { clearTimeout(done); fallback() })
      } else {
        process.kill(-child.pid, 'SIGKILL')
        resolve()
      }
    } catch { fallback() }
  })
}

/** Boot `dsh web`, wait for the URL (or exit / timeout), optionally inspect the page, return logs. */
async function boot(host, env, { bootTimeoutMs, browser, settleMs, clientTarget }) {
  const args = [PROFILE, ...(host.flags.noOpen ? ['--no-open'] : []), ...(host.flags.port ? ['--port', '0'] : [])]
  // DSH also reads .env in its working directory, independently of DSH_HOME.
  const child = spawn(host.launcher.command, [...host.launcher.prefix, ...args], { env, cwd: env.HOME, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
  let log = ''
  let exited = null
  child.stdout.on('data', (d) => { log += d })
  child.stderr.on('data', (d) => { log += d })
  let spawnError
  child.once('error', (err) => { spawnError = err.message; exited = 127 })
  child.once('exit', (code) => { exited = code ?? 1 })
  const exitP = new Promise((r) => child.once('close', r))
  const started = Date.now()
  while (exited === null && !bootUrl(log) && Date.now() - started < bootTimeoutMs) {
    await new Promise((r) => setTimeout(r, 250))
  }
  const url = bootUrl(log)
  let page = null
  if (url && exited === null) {
    // ≤0.1.2 hosts print the URL and then crash on a failing entry: give them a moment to do so.
    if (host.capabilities.hostFailure === 'crash-after-url' || !browser) await new Promise((r) => setTimeout(r, 3000))
    if (browser && exited === null) {
      const evaluate = '(' + clientMounted.toString() + ')(globalThis, ' + JSON.stringify(clientTarget) + ')'
      page = await inspectPage(url, { browser, settleMs, evaluate }).catch((err) => ({ error: redact(err.message ?? err), messages: [] }))
    }
  }
  const timedOut = exited === null && !url
  const exitedEarly = exited !== null
  // Kill while the root is still alive: on Windows, /T cannot find grandchildren (a plugin's proxy, tunnel or Electron
  // helper) once their parent has exited, and they would keep files of the throwaway home open.
  if (!exitedEarly || process.platform !== 'win32') await killTree(child)
  let timer
  await Promise.race([exitP, new Promise((r) => { timer = setTimeout(r, 5000) })])
  clearTimeout(timer)
  return { log, url, exitedEarly, spawnError, timedOut, page }
}

/**
 * Trial one plugin spec (npm name[@version], git spec, tarball path or directory).
 * @param {string} spec
 * @param {object} [opts]
 * @param {string|object} [opts.bin='dsh'] DSH launcher: a command, a `bin.js` path (run under this process's
 *   executable; Electron-aware), or `{ command, prefix, env }`. Lets one machine test several DSH versions.
 * @param {string[]} [opts.allowBuilds] dependency build scripts to approve (e.g. ['node-pty']).
 * @param {boolean} [opts.exempt] on a native version rejection, grant the exact-version exemption inside the
 *   throwaway home and continue — measures "would it run if forced" without touching the user's profiles.
 * @param {string|false} [opts.browser] browser path, or false to skip the client half; default auto-discover.
 * @param {boolean} [opts.keep] keep the temp home for inspection.
 * @param {{name:string,version:string}} [opts.expected] identity of an installed package being checked
 * @param {string} [opts.home] use this DSH_HOME instead of a fresh temp dir (implies keep).
 * @param {'all'|'install'|'boot'} [opts.phase='all'] split L1 and L2 across runs sharing `home` — e.g. install
 *   with network, then boot in an offline container. The install phase records L1 in `<home>/.autofit-l1.json`.
 */
export async function probe(spec, opts = {}) {
  const t0 = Date.now()
  // A spec is a package/git/tarball/path argument, never an option: a leading '-' would reach pnpm as a flag.
  if (typeof spec !== 'string' || !spec.trim() || /^\s*-/.test(spec) || /[\0\r\n]/.test(spec)) {
    throw new TypeError(`invalid plugin spec: ${JSON.stringify(spec)}`)
  }
  // DSH resolves relative paths against the profile directory, not the caller's cwd.
  if (/^file:/.test(spec)) spec = 'file:' + path.resolve(spec.slice(5))
  else if (!path.isAbsolute(spec) && (/^\.{1,2}(?:[\\/]|$)/.test(spec) || (/^[\w.-]+[\\/]|\.tgz$/i.test(spec) && existsSync(spec)))) spec = path.resolve(spec)
  const phase = opts.phase ?? 'all'
  if (!['all', 'install', 'boot'].includes(phase)) throw new TypeError('invalid probe phase')
  const baseEnv = opts.env ?? process.env
  const host = detectHost({ bin: opts.bin ?? 'dsh', env: baseEnv, pnpm: opts.pnpm ?? null })
  const home = path.resolve(opts.home ?? mkdtempSync(path.join(opts.tmpRoot ?? tmpdir(), 'dsh-autofit-probe-')))
  if (opts.home) mkdirSync(home, { recursive: true })
  const keep = opts.keep || Boolean(opts.home)
  const l1File = path.join(home, '.autofit-l1.json')
  // The profile is a one-package pnpm workspace; pnpm 9 refuses `add` there without -w (ERR_PNPM_ADDING_TO_ROOT).
  // The setting is read from the environment by every pnpm version and every DSH that forwards to pnpm.
  const result = {
    schema: 'dsh-autofit/probe/v1',
    spec,
    host: { version: host.version, tier: host.capabilities.tier, capabilities: host.capabilities },
    isolation: 'temp-home',
    layers: { L1: null, L2: { host: null, client: null } },
    verdict: null,
    codes: [],
  }
  try {
    const specHash = createHash('sha256').update(spec).digest('hex')
    const l1 = phase === 'boot'
      ? readInstall(l1File, specHash, host.version)
      : await install(host, spec, home, opts, hostEnv(host, { ...baseEnv, npm_config_ignore_workspace_root_check: 'true' }, home))
    verifyInstall(l1, spec, home, host, opts.expected)
    result.layers.L1 = l1
    result.codes.push(...l1.codes)
    if (phase !== 'boot') {
      writeFileSync(l1File, JSON.stringify({ schema: 'dsh-autofit/install/v1', specHash, hostVersion: host.version, L1: l1 }))
    }
    if (l1.status !== 'installed') {
      result.verdict = { incompatible: 'incompatible', 'not-published': 'not-published', 'infra-fail': 'infra-fail' }[l1.status] ?? 'fail'
      return result
    }
    if (phase === 'install') { result.verdict = 'installed'; return result }

    // L2 — boot with a minimal environment and inspect host + client halves.
    if (host.launcher.limitedL2) {
      const reason = 'no standalone Node ≥22 found; Electron-as-Node cannot load profile plugins, so the load trial was skipped'
      result.layers.L2.host = { status: 'unverified', failures: [], fatal: false, reason }
      result.layers.L2.client = { status: 'unverified', reason }
      result.codes.push('l2-unverified-no-node')
      result.verdict = 'inconclusive'
      return result
    }
    const browser = opts.browser === false ? null : (opts.browser ?? findBrowser(baseEnv))
    const d = result.layers.L1.describe
    const clients = d.surfaces.filter((surface) => surface.endsWith('-client'))
    const b = await boot(host, hostEnv(host, bootEnv(home, baseEnv), home), {
      bootTimeoutMs: opts.bootTimeoutMs ?? 90000, browser, settleMs: opts.settleMs ?? 8000,
      clientTarget: clients.includes('web-client') ? d.name : null,
    })
    const alias = /^((?:@[\w.-]+\/)?[\w.~-]+)@npm:/.exec(spec)?.[1]
    const targetName = opts.expected?.dependencyName ?? alias ?? d.name
    const hb = parseBoot(b.log, targetName)
    const mine = new Set([targetName, d.name, ...d.scale.subBundles, ...d.profileImpact.inserts])
    function attribute(failures) {
      for (const f of failures) {
        f.error = redact(f.error)
        if (!f.package && !f.entry) continue
        f.collateral = ![f.package, f.entry].some((id) => mine.has(id) || id?.startsWith(d.name + '/'))
        if (f.collateral) f.codes.push('collateral-damage')
      }
    }
    attribute(hb.hostFailures)
    const hostStatus = hb.hostFailures.length || hb.fatal || hb.unattributed ? 'failed'
      : b.spawnError || (hb.missingCredential && !hb.url) ? 'infra-fail'
      : b.timedOut ? 'timeout' : b.exitedEarly || !hb.url ? 'unverified' : 'clean'
    const reason = b.spawnError ? redact(b.spawnError) : hostStatus === 'unverified' ? 'DSH exited before the trial completed' : undefined
    if (hostStatus === 'unverified') result.codes.push('host-exited')
    result.layers.L2.host = { status: hostStatus, reason, failures: hb.hostFailures, fatal: hb.fatal, logTail: redact(b.log.split('\n').slice(-20).join('\n')) }
    for (const f of hb.hostFailures) result.codes.push(...f.codes)

    let client
    if (clients.some((surface) => surface !== 'web-client')) client = { status: 'not-executed', reason: 'client targets another platform' }
    else if (!host.capabilities.clientImmediate) client = { status: 'not-executed', reason: `DSH ${host.version} loads client bundles lazily` }
    else if (!browser) client = { status: 'unverified', reason: opts.browser === false ? 'browser check disabled' : 'no Chrome/Edge/Chromium found' }
    else if (!b.page) client = { status: 'unverified', reason: 'host did not stay up' }
    else if (b.page.error) client = { status: 'unverified', reason: b.page.error }
    else {
      const c = parseClient(b.page.messages)
      attribute(c.clientFailures)
      const status = c.clientFailures.length ? 'failed' : b.page.evaluated === true ? 'clean' : 'unverified'
      client = { status, failures: c.clientFailures, netWarnings: c.netWarnings.slice(0, 5).map(redact) }
      if (status === 'unverified') client.reason = 'could not confirm the web client mounted with the requested plugin'
      for (const f of c.clientFailures) result.codes.push(...f.codes)
    }
    result.layers.L2.client = client

    result.verdict = hostStatus === 'failed' || client.status === 'failed' ? 'fail'
      : hostStatus === 'infra-fail' ? 'infra-fail'
      : hostStatus !== 'clean' || (clients.length && client.status !== 'clean') ? 'inconclusive' : 'pass'
    return result
  } finally {
    result.codes = [...new Set(result.codes)]
    result.durationMs = Date.now() - t0
    if (keep) result.home = home
    else if (!safeRemove(home)) result.cleanup = { pending: home }
  }
}

/** Read a package's own manifest from a directory spec (helper for callers that want name/version). */
export function readManifest(dir) {
  return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
}

/** Match the requested package, even in a reused profile containing several dependencies. */
function installedTarget(home, spec, recorded) {
  try {
    const profile = path.join(home, 'profiles', PROFILE)
    const pkg = readManifest(profile)
    const dependencies = pkg.dependencies ?? {}
    const npm = /^((?:@[\w.-]+\/)?[\w.-]+)(?:@(\S+))?$/.exec(spec)
    const source = spec.replace(/^file:/, '')
    const local = path.isAbsolute(source) && existsSync(path.join(source, 'package.json')) ? readManifest(source) : null
    const expected = local?.name ?? npm?.[1] ?? recorded?.name
    const names = Object.keys(dependencies).filter((n) => !expected || n === expected)
    // A tarball or Git spec does not carry a reliable package name. Never pick an arbitrary dependency.
    if (names.length !== 1 || !/^(?:@[\w.-]+\/)?[\w~-][\w.~-]*$/.test(names[0])) return null
    const name = names[0]
    const dir = path.join(profile, 'node_modules', ...name.split('/'))
    const manifest = readManifest(dir)
    if (!manifest.name || (manifest.name !== name && !npm?.[2]?.startsWith('npm:'))) return null
    if (recorded && (manifest.name !== recorded.name || manifest.version !== recorded.version)) return null
    const requested = local?.version ?? npm?.[2]?.replace(/^v/, '')
    if (valid(requested) && manifest.version !== requested) return null
    if (requested && validRange(requested) && !satisfies(manifest.version, requested)) return null
    const bundles = pkg.dsh?.profile?.bundles
    if (manifest.dsh?.bundle && (!Array.isArray(bundles) || !bundles.includes(name))) return null
    return { dir, manifest }
  } catch { return null }
}

async function install(host, spec, home, opts, env) {
  const timeout = opts.installTimeoutMs ?? 600000
  const run = (...args) => exec(host, ['plugin', '--profile', PROFILE, ...args], env, timeout)
  const parse = ({ out, code }) => {
    const result = parseInstall(out, code)
    if (result.error) result.error = redact(result.error)
    return { ...result, logTail: redact(out.split('\n').slice(-12).join('\n')) }
  }
  if (opts.allowBuilds?.length) {
    const init = await run('install')
    if (init.code !== 0) return parse(init)
    const keys = opts.allowBuilds.map((b) => '  ' + JSON.stringify(String(b)) + ': true')
    appendFileSync(path.join(home, 'profiles', PROFILE, 'pnpm-workspace.yaml'), '\nallowBuilds:\n' + keys.join('\n') + '\n')
  }
  const added = await run('add', spec)
  const trial = parse(added)
  if (trial.status === 'incompatible' && opts.exempt && host.capabilities.versionExemption) {
    const cmd = /dsh plugin --profile web allow-version (\S+) --dsh-version (\S+) --accept-risk/.exec(added.out)
    if (cmd && cmd[2] === host.version) {
      const approval = await run('allow-version', cmd[1], '--dsh-version', cmd[2], '--accept-risk')
      if (approval.code === 0) {
        return { ...parse(await run('add', spec)), exempted: { target: cmd[1], runtime: cmd[2], requirements: trial.requirements } }
      }
    }
  }
  return trial
}

// These records coordinate two local phases. A digest avoids retaining the original
// spec (possibly a private registry or Git URL) solely for an equality check.
function readInstall(file, specHash, hostVersion) {
  let record
  try { record = JSON.parse(readFileSync(file, 'utf8')) } catch { /* rejected below */ }
  const l1 = record?.L1
  const strings = (list) => Array.isArray(list) && list.every((s) => typeof s === 'string')
  if (record?.schema !== 'dsh-autofit/install/v1' || !l1 ||
      !['installed', 'incompatible', 'not-published', 'infra-fail', 'error'].includes(l1.status) ||
      !Number.isInteger(l1.exitCode) || !strings(l1.codes) || !strings(l1.blockedBuilds) ||
      (l1.status === 'installed' && (l1.exitCode !== 0 || !l1.describe?.name || !strings(l1.describe.surfaces)))) {
    throw new Error('missing or invalid install phase record; run --phase install again')
  }
  if (record.specHash !== specHash || record.hostVersion !== hostVersion) {
    throw new Error('install phase record belongs to another plugin spec or DSH version; run --phase install again')
  }
  return l1
}

function verifyInstall(l1, spec, home, host, expected) {
  if (l1.status !== 'installed') return
  const target = installedTarget(home, spec, l1.describe)
  if (target && expected && (target.manifest.name !== expected.name || target.manifest.version !== expected.version)) {
    l1.status = 'infra-fail'
    l1.codes.push('trial-mismatch')
    l1.error = 'trial package identity differs from the installed package'
    return
  }
  if (target) {
    if (!target.manifest.dsh?.bundle) {
      l1.status = 'error'
      l1.codes.push('not-bundle')
      l1.error = 'installed package does not declare a DSH bundle'
      return
    }
    try {
      l1.describe = describe(target.dir, { dshBin: host.bin })
      return
    } catch (err) { l1.describeError = redact(err.message ?? err) }
  }
  l1.status = 'infra-fail'
  l1.codes.push('install-unverified')
  l1.error = 'could not verify the requested plugin in the trial web profile'
}
