/**
 * Host detection: DSH version, CLI flags, and capability tier.
 * Exact tag evidence for gates/slots, historical lab estimates for boot behaviour.
 * Launcher flags are feature-detected from `--help`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { contractFor } from '../compat.js'
import { safeRemove } from './cleanup.js'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { dshPackageDir } from '../describe.js'
import { satisfies, valid, validRange } from '../sources/semver.js'

/** Minimal SemVer compare (major.minor.patch + prerelease identifiers); enough for DSH tags. */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, ...tags] = String(v).replace(/^v/, '').split('+', 1)[0].split('-')
    return { nums: core.split('.').map(Number), pre: tags.length ? tags.join('-').split('.') : [] }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn && +p !== +q) return +p - +q
    if (pn !== qn) return pn ? -1 : 1
    if (p !== q) return p < q ? -1 : 1
  }
  return 0
}

const atLeast = (v, floor) => compareVersions(v, floor) >= 0

/**
 * Gate and UI entry are exact only for observed versions. Other flags are hints.
 * - nativeCompatGate / versionExemption: the earlier peer gate predates engines.dsh precedence.
 * - pluginManager: package presence in the source tree. creatorMode is a lab estimate.
 * - officialMarket: the market package exists in the tree. The service still needs runtime detection.
 * - clientImmediate: `dsh.client.immediately` bundles execute at boot; older hosts load client bundles lazily (≥0.1.5).
 * - hostFailure: how a throwing host entry surfaces — 'warn' (boot continues), 'crash-after-url', 'fatal' (no URL).
 */
export function capabilitiesFor(version) {
  const v = version
  let hostFailure = 'warn'
  if (compareVersions(v, '0.1.5-0') >= 0 && compareVersions(v, '0.1.6-0') < 0) hostFailure = 'fatal'
  else if (compareVersions(v, '0.1.3-0') < 0) hostFailure = 'crash-after-url'
  const contract = contractFor(v)
  const caps = {
    gateEvidence: contract && contract.gate !== 'unknown' ? 'source' : 'unknown',
    gateMode: contract?.gate ?? 'unknown',
    entry: contract?.entry ?? null,
    nativeCompatGate: contract ? ['peers', 'engines-first'].includes(contract.gate) : atLeast(v, '0.1.7-rc.1'),
    versionExemption: contract?.exemption ?? atLeast(v, '0.1.7-rc.1'),
    officialMarket: contract?.market ?? atLeast(v, '0.2.1-alpha.4'),
    pluginManager: contract?.manager ?? atLeast(v, '0.1.7-0'),
    creatorMode: atLeast(v, '0.1.7-0'),
    clientImmediate: atLeast(v, '0.1.5-0'),
    hostFailure,
  }
  caps.tier = caps.officialMarket ? 'full' : caps.clientImmediate ? 'standard' : 'basic'
  return caps
}

/**
 * How to start DSH. A plain launcher (`dsh`, a shim, an absolute path) runs as is. A JavaScript entry
 * (`.../@deepseek-ai/dsh/lib/bin.js`, which is what a running Host sees in `process.argv[1]`) runs under this
 * process's own executable, so no `node` on PATH is needed; inside Electron (DSH Desktop) that executable is
 * the app binary, which needs ELECTRON_RUN_AS_NODE=1 to act as Node.
 * @returns {{ command: string, prefix: string[], env: Record<string,string>, script: string|null }}
 */
export function resolveLauncher(bin = 'dsh', env = process.env) {
  if (typeof bin === 'object' && bin?.command) {
    return { prefix: [], env: {}, script: null, electronAsNode: Boolean(bin.env?.ELECTRON_RUN_AS_NODE), ...bin }
  }
  if (bin === 'dsh' && env.DSH_AUTOFIT_DSH_BIN) bin = env.DSH_AUTOFIT_DSH_BIN
  if (/[\\/]/.test(bin) || /\.(m?js|cjs)$/i.test(bin)) bin = path.resolve(bin)
  // A global npm symlink to bin.js must get the same Node selection as an explicit script.
  // Keep wrappers intact: they may supply extra arguments or their own environment.
  if (process.platform !== 'win32') {
    try {
      const entry = realpathSync(path.isAbsolute(bin) ? bin : onPath(bin, env))
      if (/[\\/]@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js$/.test(entry)) bin = entry
    } catch { /* let spawn report a missing launcher */ }
  }
  // Windows cannot spawn npm's `dsh.cmd` shim without a shell. Run what the shim runs instead: its bin.js, under the
  // node.exe beside the shim when there is one (the shim prefers it too).
  let shimNode = null
  if (process.platform === 'win32' && !/\.(m?js|cjs|exe)$/i.test(bin)) {
    try {
      const shim = path.isAbsolute(bin) ? bin : onPath(bin, env)
      if (!shim) throw new Error('shim not found')
      const dir = dshPackageDir(shim, env)
      if (dir && existsSync(path.join(dir, 'lib', 'bin.js'))) {
        shimNode = path.join(path.dirname(shim), 'node.exe')
        bin = path.join(dir, 'lib', 'bin.js')
      }
    } catch { /* not on PATH: spawning it reports ENOENT below */ }
  }
  if (/\.(m?js|cjs)$/i.test(bin)) {
    if (!process.versions.electron) {
      const node = nodeFor(bin, env, shimNode ? [shimNode, process.execPath] : [process.execPath])
      return { command: node ?? process.execPath, prefix: [bin], env: {}, script: bin, electronAsNode: false, ...(node ? {} : { nodeTooOld: nodeRequirement(bin) }) }
    }
    // Inside Electron (DSH Desktop). A runtime packed in app.asar can only be read by Electron itself; an unpacked
    // one runs under a real Node when there is one. Whether Electron-as-Node can load profile plugins depends on the
    // runtime version and is decided in detectHost (lab: fails on 0.1.5-rc.2, passes on 0.2.1-rc.2 and 0.2.2-rc.1).
    const node = /\.asar[\\/]/.test(bin) ? null : nodeFor(bin, env, [])
    if (node) return { command: node, prefix: [bin], env: {}, script: bin, electronAsNode: false }
    return { command: process.execPath, prefix: [bin], env: { ELECTRON_RUN_AS_NODE: '1' }, script: bin, electronAsNode: true }
  }
  return { command: bin, prefix: [], env: {}, script: null, electronAsNode: false }
}

/** Runtimes below this cannot load profile plugins when started Electron-as-Node (Desktop 2.0.12 / DSH 0.1.5-rc.2). */
const ELECTRON_AS_NODE_L2_FLOOR = '0.2.1-0'

/**
 * DSH builds since 0.1.3-alpha.2 start with `if (import.meta.main) await runCli()`. On a Node without `import.meta.main` (added in 22.18
 * and 24.2) that is `undefined` and bin.js exits 0 having printed nothing — lab: Node 22.14 + DSH 0.2.1-rc.2.
 */
export function supportsImportMetaMain(version) {
  const [major, minor] = String(version).replace(/^v/, '').split('.').map(Number)
  return major > 24 || (major === 24 && minor >= 2) || (major === 22 && minor >= 18)
}

function usesImportMetaMain(script) {
  try { return /\bimport\.meta\.main\b/.test(readFileSync(script, 'utf8')) } catch { return false }
}

function nodeRequirement(script) {
  const range = engineRange(script)
  if (range) return 'Node ' + range + ' (DSH engines.node)'
  return usesImportMetaMain(script) ? 'Node ≥22.18 or ≥24.2 (this DSH relies on import.meta.main)' : 'Node ≥22'
}

// A runtime may implement import.meta.main and still be outside the CLI's supported Node lines.
function engineRange(script) {
  try {
    const manifest = path.resolve(path.dirname(realpathSync(script)), '..', 'package.json')
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    const range = pkg.engines?.node
    if (pkg.name === '@deepseek-ai/dsh' && typeof range === 'string' && validRange(range)) return range
  } catch { /* custom launcher, fall back to script features */ }
  return null
}

function nodeVersion(file, env) {
  if (file === process.execPath && !process.versions.electron) return process.versions.node
  try {
    return execFileSync(file, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 10000, env: { PATH: env.PATH } }).trim()
  } catch { return null }
}

/** The first of `candidates`, then of PATH, that can run `script`; null when none can. */
function nodeFor(script, env, candidates) {
  const needMain = usesImportMetaMain(script)
  const range = engineRange(script)
  const paths = String(env.PATH ?? '').split(path.delimiter).filter(Boolean)
    .map((dir) => path.resolve(dir, process.platform === 'win32' ? 'node.exe' : 'node'))
  for (const file of new Set([...candidates, ...paths])) {
    if (!existsSync(file)) continue
    const v = nodeVersion(file, env)
    if (v && satisfies(v, '>=22') && (!needMain || supportsImportMetaMain(v)) && (!range || satisfies(v, range))) return file
  }
  return null
}

function run(launcher, args, env) {
  try {
    return execFileSync(launcher.command, [...launcher.prefix, ...args], { encoding: 'utf8', cwd: env.DSH_HOME, env, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (err) {
    const out = `${err.stdout ?? ''}${err.stderr ?? ''}`
    // No output usually means the launcher itself could not start (ENOENT, EACCES): keep that for the error message.
    return out || `[${err.code ?? 'exit ' + err.status}] ${String(err.message ?? '').split('\n')[0]}`
  }
}

function onPath(cmd, env) {
  for (const dir of String(env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue
    for (const ext of process.platform === 'win32' ? ['.cmd', '.exe', ''] : ['']) {
      const file = path.resolve(dir, cmd + ext)
      if (existsSync(file)) return file
    }
  }
  return null
}

/**
 * pnpm bundled with this DSH installation (Desktop apps ship one without putting it on PATH). The official
 * DeepSeek Harness keeps it outside the asar, in `resources/runtime/primary-runtime/dependencies/pnpm`.
 */
export function bundledPnpm(dshDir) {
  if (!dshDir) return null
  const asar = /^(.*?)[\\/][^\\/]+\.asar(?:[\\/]|$)/.exec(dshDir)
  const resources = asar ? [path.join(asar[1], 'runtime', 'primary-runtime', 'dependencies', 'pnpm')] : []
  for (const dir of [path.join(dshDir, 'node_modules', 'pnpm'), path.join(dshDir, '..', 'pnpm'), path.join(dshDir, '..', '..', 'pnpm'), ...resources]) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
      const entry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.pnpm
      if (entry && existsSync(path.join(dir, entry))) return { version: pkg.version, entry: path.join(dir, entry) }
    } catch { /* not here */ }
  }
  return null
}

/**
 * Detect the host behind `bin` (default: `dsh` on PATH). Detection runs against an empty throwaway DSH_HOME:
 * `dsh web --help` composes a profile, and composing the user's real `web` profile with a different runtime
 * (e.g. Desktop's embedded 0.1.5 reading a 0.2.1 profile) fails and would hide the flags.
 */
export function detectHost({ bin = 'dsh', env = process.env, pnpm: pnpmInvocation = null } = {}) {
  const launcher = resolveLauncher(bin, env)
  if (launcher.nodeTooOld) {
    throw new Error('No Node that can run this DSH was found (needs ' + launcher.nodeTooOld + ', current Node ' + process.versions.node + '). Install a supported Node or put one on PATH.')
  }
  const scratch = mkdtempSync(path.join(tmpdir(), 'dsh-autofit-detect-'))
  try {
    const denv = { ...env, ...launcher.env, DSH_HOME: scratch }
    delete denv.DSH_PROFILE
    delete denv.DSH_PROFILE_DIR
    const output = stripVTControlCharacters(run(launcher, ['--version'], denv)).trim()
    const version = output.split(/\r?\n/).reverse().map((s) => s.trim().replace(/^(?:dsh\s+)?v?/i, '')).find((v) => valid(v))
    if (!version) {
      const tried = [launcher.command, ...launcher.prefix].join(' ')
      const hint = 'Set DSH_AUTOFIT_DSH_BIN to the path of @deepseek-ai/dsh/lib/bin.js if DSH is installed somewhere unusual.'
      throw new Error(`dsh not found or unreadable version: ${JSON.stringify(output.slice(0, 300))} (launcher: ${tried}). ${hint}`)
    }
    const webHelp = stripVTControlCharacters(run(launcher, ['web', '--help'], denv))
    const flags = { noOpen: webHelp.includes('--no-open'), port: webHelp.includes('--port') }
    const dshDir = dshPackageDir(launcher.script ?? (typeof bin === 'string' ? bin : launcher.command), env)
    // A packaged app tells its Host how to run its own pnpm (ProfileContext.packageManager); that wins.
    const pnpm = pnpmInvocation?.command ? { onPath: false, invocation: pnpmInvocation }
      : onPath('pnpm', env) ? { onPath: true } : { onPath: false, bundled: bundledPnpm(dshDir) }
    if (launcher.limitedL2 === undefined) launcher.limitedL2 = Boolean(launcher.electronAsNode && compareVersions(version, ELECTRON_AS_NODE_L2_FLOOR) < 0)
    return { bin: launcher.script ?? launcher.command, launcher, version, flags, pnpm, dshDir, capabilities: capabilitiesFor(version) }
  } finally {
    safeRemove(scratch)
  }
}
