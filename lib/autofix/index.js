/**
 * dsh-autofit/autofix — trial, repair, re-trial.
 *
 *   probe(spec) ── pass ──────────────────────────────▶ install the original
 *        │ repairable failure (never a version rejection)
 *        ▼
 *   unpack the package → apply deterministic rules (tier A/B) → repack as <version>+autofit.N
 *        → probe(artifact) … at most `maxRounds` rounds, stop when no rule applies
 *        ▼
 *   pass → install the repaired artifact (local tarball, provenance in package.json "autofit")
 *   else → report what needs the user's approval (tier C) and what is left for the agent tier
 *
 * The original package is never modified; repaired artifacts live under `<DSH_HOME>/autofit/patched/`. An agent
 * repair also carries its diff (`autofit.diff` in the package) and is returned with `review: true`: the caller shows
 * the diff and installs only after the user agrees.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { safeRemove } from '../probe/cleanup.js'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { probe } from '../probe/index.js'
import { fetchTarball, registrySpec } from './fetch.js'
import { satisfies, valid, validRange } from '../sources/semver.js'
import { DIFF_FILE, agentChanges, inside, stampedVersion } from './guard.js'
import { RULES, hasRuleEvidence, residuals, stopRepair } from './rules.js'
import { trialChecks } from './trials.js'

export { RULES, residuals } from './rules.js'
export { fetchTarball, parseNpmSpec } from './fetch.js'

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, ...opts })
}

/*
 * tar never sees a Windows absolute path: every call runs in the right directory with bare names. GNU tar (first on
 * PATH under Git Bash / MSYS) reads an archive `C:\…` as `host:path` ("Cannot connect to C: resolve failed") and
 * mangles backslashes in `-C C:\…` on extract; Windows' bsdtar has no --force-local to opt out with.
 */

/** Extract `archive` into `dest` (the archive is copied there first when it lives elsewhere). */
export function untar(archive, dest) {
  const local = path.join(dest, path.basename(archive))
  const copied = path.resolve(archive) !== path.resolve(local)
  if (copied) copyFileSync(archive, local)
  try {
    sh('tar', ['-xzf', path.basename(local)], { cwd: dest })
  } finally {
    if (copied) safeRemove(local)
  }
}

/** Pack directory `dir` (as its own top-level folder) into the gzipped tarball `file`. */
export function packDir(dir, file) {
  const parent = path.dirname(path.resolve(dir))
  const name = `.autofit-pack-${process.pid}-${Date.now()}.tgz`
  sh('tar', ['-czf', name, path.basename(dir)], { cwd: parent })
  try {
    copyFileSync(path.join(parent, name), file)
  } finally {
    safeRemove(path.join(parent, name))
  }
}

/** A spec that names a local file or directory rather than a registry package (never a URL: `https://…/x.tgz` is remote). */
export function localPath(spec) {
  const s = String(spec).replace(/^file:/, '')
  // Any URL scheme (https:, git+https:, github:, npm:); a one-letter drive (`C:`) is not a scheme here.
  if (/^[a-z][a-z0-9+.-]+:/i.test(s)) return null
  if (/^(?:@[\w.~-]+\/)?[\w.~-]+@[a-z][a-z0-9+.-]+:/i.test(s)) return null
  if (String(spec).startsWith('file:') || path.isAbsolute(s) || /^(\.{1,2}(?:[\\/]|$)|~[\\/])/.test(s) || /\.(tgz|tar\.gz)$/i.test(s) || /^[a-zA-Z]:[\\/]/.test(s)) return s
  return null
}

/**
 * Whether autofix can unpack and repair `spec`: an npm name[@version|tag|range] (optionally `npm:`), a local
 * directory or tarball, or `file:`. Git specs, GitHub shorthands and remote tarballs can be trial-installed but
 * not repaired (there is no registry package to fetch, and a repaired copy could not keep their provenance).
 */
export function repairableSpec(spec) {
  const s = String(spec).trim()
  return Boolean(localPath(s) || registrySpec(s))
}

/**
 * Freeze registry tags and ranges at the version actually loaded by DSH. Never
 * infer an npm origin from the name of a git, alias, URL or local installation.
 * An exact request can still be repaired after a failed L1 with no description.
 */
export function testedSpec(spec, describe) {
  const request = localPath(spec) ? null : registrySpec(spec)
  if (!request) return spec
  const { name, want, exact } = request
  if (describe && describe.name !== name) return null
  const version = describe?.version ?? exact
  if (!valid(version) || (!exact && !describe?.name)) return null
  if (exact ? version !== exact : want && validRange(want) && !satisfies(version, want)) return null
  return (spec.startsWith('npm:') ? 'npm:' : '') + name + '@' + version
}

export const NOT_REPAIRABLE = 'only npm packages and local files can be repaired; git, GitHub and remote-tarball plugins are trial-installed only'

/** Unpack `spec` into `<work>/package`: a directory is copied, a tarball extracted, anything else fetched with npm pack. */
async function unpack(spec, work, env) {
  const dest = path.join(work, 'package')
  const local = localPath(spec)
  if (local) {
    if (!existsSync(local)) throw new Error(`local plugin file not found: ${local}`)
    spec = path.resolve(local)
  }
  if (local && lstatSync(spec).isDirectory()) {
    cpSync(spec, dest, { recursive: true, filter: (src) => {
      if (/[\\/](node_modules|\.git)([\\/]|$)/.test(src.slice(spec.length))) return false
      const entry = lstatSync(src)
      if (!entry.isDirectory() && !entry.isFile()) throw new Error('links and special files are not repairable')
      return true
    } })
    return dest
  }
  let tarball = local ? spec : null
  if (!tarball) {
    if (/^(git\+|github:|https?:\/\/.*\.git(#|$)|git@)/.test(spec)) throw new Error('autofix currently repairs npm packages, tarballs and directories; git specs are trialled but not repaired')
    tarball = (await fetchTarball(spec, work, env)).file
  }
  untar(tarball, work)
  if (!existsSync(dest)) {
    const top = readdirSync(work, { withFileTypes: true }).find((e) => e.isDirectory())
    if (!top) throw new Error('unpacked tarball has no top-level directory')
    cpSync(path.join(work, top.name), dest, { recursive: true })
  }
  return dest
}

/** What a repaired package records as its source: a registry spec as is, a local file by name only (no home paths). */
export function provenance(spec) {
  const local = localPath(spec)
  // Split on both separators: path.basename on POSIX keeps a Windows path whole.
  return local ? `file:${local.split(/[\\/]/).pop()}` : spec
}

/** Stamp the copy at `dir` as repair `round` and pack it into `outDir`, under a name no other repair can take. */
export function pack(dir, outDir, round, spec, changes, diff = null) {
  const manifest = inside(dir, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  if (/[\\/\x00]/.test(pkg.version) || !/^a?\d+$/.test(round)) throw new Error('invalid package version or repair round')
  pkg.version = stampedVersion(pkg.version, round)
  pkg.autofit = { from: provenance(spec), round, changes: changes.map(({ tier, rule, file, detail }) => ({ tier, rule, file: file.split(path.sep).join('/'), detail })) }
  if (diff) {
    writeFileSync(inside(dir, DIFF_FILE), diff)
    pkg.autofit.diff = DIFF_FILE
  } else safeRemove(inside(dir, DIFF_FILE))
  writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n')
  mkdirSync(outDir, { recursive: true })
  const safe = String(pkg.name ?? 'plugin').replace(/^@/, '').replace(/[^\w.-]/g, '-')
  const stem = `${safe}-${pkg.version}`
  const temp = path.join(outDir, `.${stem}-${process.pid}-${Date.now()}.tgz`)
  packDir(dir, temp)
  // Name the tarball by its content: a later repair of the same plugin (one the user may discard, or one finishing
  // while a diff is under review) never replaces the file an installed copy and its lockfile point at.
  const hash = createHash('sha256').update(readFileSync(temp)).digest('hex').slice(0, 10)
  const file = path.join(outDir, `${stem}-${hash}.tgz`)
  if (existsSync(file)) safeRemove(temp)
  else renameSync(temp, file)
  return { file, name: pkg.name, version: pkg.version }
}

/** The fields of a probe result the caller needs for decisions and UI. */
function brief(r) {
  return { spec: r.spec, verdict: r.verdict, codes: r.codes, host: r.host?.version, L1: r.layers?.L1?.status, L2host: r.layers?.L2?.host?.status, L2client: r.layers?.L2?.client?.status, durationMs: r.durationMs }
}

/** CLI and UI share the same isolation, stop conditions and retry policy. */
function session(o) {
  const opts = { ...o.probe, exempt: false, home: undefined, phase: 'all' }
  const env = opts.env ?? process.env
  const outDir = o.outDir ?? path.join(env.DSH_HOME ?? path.join(homedir(), '.dsh'), 'autofit', 'patched')
  const check = trialChecks()
  const run = o.probeFn ?? probe
  const trial = async (spec, artifact) => {
    o.signal?.throwIfAborted()
    const result = await run(spec, opts)
    o.signal?.throwIfAborted()
    return check(result, spec, artifact ?? opts.expected)
  }
  const original = async (spec) => {
    const initial = await trial(spec)
    const source = testedSpec(spec, initial.layers?.L1?.describe)
    if (!source && !stopRepair(initial)) {
      const verdict = initial.verdict === 'pass' ? 'inconclusive' : initial.verdict
      return { initial: { ...initial, verdict, codes: [...initial.codes, 'unresolved-version'] }, source }
    }
    return { initial, source }
  }
  return { env, outDir, trial, original }
}

async function ruleRounds(spec, state, dir, o, ctx) {
  const { changes } = state
  for (let round = 1; round <= (o.maxRounds ?? 3); round++) {
    if (state.current.verdict !== 'fail' || stopRepair(state.current)) break
    o.signal?.throwIfAborted()
    const applied = RULES.flatMap((rule) => rule(dir, state.current))
    if (!applied.length) break
    changes.push(...applied.map((c) => ({ ...c, round })))
    o.onEvent?.({ type: 'stage', stage: 'rules', round, changes: applied })
    const art = pack(dir, ctx.outDir, round, spec, changes)
    o.onProgress?.({ stage: 'retrial', round, artifact: art.file, changes: applied })
    const r = await ctx.trial(art.file, art)
    state.current = r
    state.artifact = art
    state.rounds?.push({ round, artifact: art.file, applied, ...brief(r) })
    o.onEvent?.({ type: 'trial', stage: `rules-${round}`, verdict: r.verdict, codes: r.codes })
  }
}

/** Confirm that the unpacked copy is the package that failed the initial trial. */
async function copyForRepair(spec, work, env, initial) {
  const dir = await unpack(spec, work, env)
  const pkg = JSON.parse(readFileSync(inside(dir, 'package.json'), 'utf8'))
  const original = initial.layers?.L1?.describe
  const pinned = localPath(spec) ? null : registrySpec(spec)
  if ((pinned && (pkg.name !== pinned.name || pkg.version !== pinned.exact)) ||
      (original?.name && pkg.name !== original.name) || (original?.version && pkg.version !== original.version)) {
    throw new Error('the unpacked package differs from the failing trial; retry with an exact version')
  }
  return dir
}

/**
 * Trial `spec` and repair a disposable copy if applicable.
 * @param {string} spec
 * @param {object} [opts]
 * @param {object} [opts.probe] options for each fresh full probe (bin, browser, env, allowBuilds, …)
 * @param {Function} [opts.probeFn] seam replacing probe() (tests)
 * @param {number} [opts.maxRounds=3]
 * @param {string} [opts.outDir] where repaired tarballs go (default `<DSH_HOME or ~/.dsh>/autofit/patched`)
 * @param {(event: object) => void} [opts.onProgress]
 */
export async function autofix(spec, opts = {}) {
  const ctx = session(opts)
  opts.onProgress?.({ stage: 'trial', round: 0, spec })
  const { initial, source } = await ctx.original(spec)
  const report = { schema: 'dsh-autofit/autofix/v1', spec, initial, rounds: [{ round: 0, ...brief(initial) }], changes: [], artifact: null }
  const state = { current: initial, changes: report.changes, rounds: report.rounds }
  if (['fail', 'incompatible'].includes(initial.verdict) && !repairableSpec(spec)) {
    report.notRepairable = true
    report.reason = NOT_REPAIRABLE
  } else if (initial.verdict === 'fail' && !stopRepair(initial) && hasRuleEvidence(initial)) {
    const work = mkdtempSync(path.join(opts.tmpRoot ?? tmpdir(), 'dsh-autofit-fix-'))
    try {
      opts.onProgress?.({ stage: 'unpack', spec: source })
      const dir = await copyForRepair(source, work, ctx.env, initial)
      await ruleRounds(source, state, dir, opts, ctx)
    } catch (err) {
      report.error = String(err.message ?? err)
    } finally {
      safeRemove(work)
    }
  }
  report.final = state.current
  report.verdict = state.current.verdict === 'pass' && state.artifact && !report.error ? 'fixed' : state.current.verdict
  if (report.verdict === 'pass') report.install = source
  if (state.artifact) report.artifact = { ...state.artifact, usable: report.verdict === 'fixed' }
  Object.assign(report, residuals(state.current))
  return report
}

/**
 * One-click pipeline behind "Install with autofix": trial → rules → repair agent.
 * @param {string} spec
 * @param {object} o
 * @param {object} [o.probe] probe() options for every fresh trial
 * @param {Function} [o.probeFn] seam replacing probe() (tests)
 * @param {{ stream: Function }} [o.llm] host llm service; without it the agent stage is skipped
 * @param {{ provider: string, model: string, reasoningEffort?: string }} [o.model]
 * @param {string} [o.outDir]
 * @param {(e: object) => void} [o.onEvent]
 * @param {AbortSignal} [o.signal]
 * @param {{ files: number, lines: number }} [o.limits] edit budget for the agent (default guard.js LIMITS)
 */
export async function autofitPipeline(spec, o = {}) {
  const emit = o.onEvent ?? (() => {})
  const ctx = session(o)
  const done = (r) => { emit({ type: 'done', ...r }); return r }
  emit({ type: 'stage', stage: 'trial' })
  const { initial, source } = await ctx.original(spec)
  emit({ type: 'trial', stage: 'original', verdict: initial.verdict, codes: initial.codes, host: initial.host?.version })
  if (initial.verdict === 'pass') return done({ outcome: 'pass', install: source, describe: initial.layers?.L1?.describe ?? null })
  if (['fail', 'incompatible'].includes(initial.verdict) && !repairableSpec(spec)) {
    return done({ outcome: 'not-repairable', reason: NOT_REPAIRABLE, final: initial, ...residuals(initial) })
  }
  const stopped = stopRepair(initial)
  if (stopped) return done(stopped)
  if ((!o.llm || !o.model?.provider) && !hasRuleEvidence(initial)) {
    return done({ outcome: 'unfixed', reason: 'no matching repair rule or model available', ...residuals(initial), changes: [], final: initial })
  }

  const work = mkdtempSync(path.join(o.tmpRoot ?? tmpdir(), 'dsh-autofit-fix-'))
  try {
    emit({ type: 'stage', stage: 'unpack' })
    const dir = await copyForRepair(source, work, ctx.env, initial)
    const state = { current: initial, changes: [] }
    await ruleRounds(source, state, dir, o, ctx)
    const { current, changes, artifact } = state
    if (current.verdict === 'pass') return done({ outcome: 'fixed', by: 'rules', install: artifact.file, artifact, changes })
    const halted = stopRepair(current)
    if (halted) return done({ ...halted, changes })
    if (!o.llm || !o.model?.provider) return done({ outcome: 'unfixed', reason: 'no model available for the repair agent', ...residuals(current), changes, final: current })

    emit({ type: 'stage', stage: 'agent', model: `${o.model.provider}/${o.model.model}` })
    let agentRound = 0
    let lastArtifact = null
    let lastEdits = null
    const { repairWithAgent } = await import('./agent.js')
    const result = await repairWithAgent({
      dir, spec: source, initial: current, llm: o.llm, model: o.model, signal: o.signal, limits: o.limits,
      onEvent: (e) => emit({ ...e, stage: 'agent' }),
      trial: async (d, edits) => {
        lastEdits = edits
        lastArtifact = pack(d, ctx.outDir, `a${++agentRound}`, source, [...changes, ...agentChanges(edits.files)], edits.diff)
        return ctx.trial(lastArtifact.file, lastArtifact)
      },
    })
    o.signal?.throwIfAborted()
    if (result.passed && lastArtifact) {
      return done({ outcome: 'fixed', by: 'agent', review: true, install: lastArtifact.file, artifact: lastArtifact,
        changes: [...changes, ...agentChanges(lastEdits.files)], diff: lastEdits.diff, lines: lastEdits.lines, summary: result.summary })
    }
    const final = result.lastTrial ?? current
    const stop = stopRepair(final)
    if (stop) return done({ ...stop, changes })
    return done({ outcome: 'unfixed', reason: result.summary, ...residuals(final), changes, final })
  } catch (err) {
    return done({ outcome: 'error', reason: String(err.message ?? err) })
  } finally {
    safeRemove(work)
  }
}
