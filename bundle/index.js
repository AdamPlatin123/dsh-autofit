/**
 * Host half of the dsh-autofit bundle.
 *
 * Authenticated, Client-callable routes (exact Connection Fetch routes; owner Peer only):
 *   POST /api/autofit/check    { spec } or { installed: { name, version } }   L1/L2 trial
 *   POST /api/autofit/fix      { spec, allowBuilds? }   trial → repair → re-trial (lib/autofix)
 *   POST /api/autofit/catalog  { q?, offset?, limit?, sources?, category?, radar?, sort?, installed?, itemKeys? }
 *                                                       merged catalog of every enabled source + radar verdicts
 *   POST /api/autofit/status   { name?, version? }                last background check of an installed bundle
 *   POST /api/autofit/sources/list     {}               configured catalog sources and their load state
 *   POST /api/autofit/sources/probe    { url }          preview an index URL before adding it
 *   POST /api/autofit/sources/presets  {}               curated community markets, each with alreadyAdded/sourceId
 *   POST /api/autofit/sources/set      { …change }      enable/disable, trust, priority, add or remove a source;
 *        `{ add: { presetId, trust? } }` adds a preset (URL and title from the preset, trust 'browse' by default)
 *   POST /api/autofit/sources/refresh  { id? }          reload one source (or all) now
 *   POST /api/autofit/job/start        { spec, allowBuilds?, key?, sourceId?, registry? }   "Install with autofix" job;
 *        a job naming a browse-only source is refused (409 autofit/untrusted-source)
 *   POST /api/autofit/job/claim        { id, approved? }  reserve a single install across tabs
 *
 * Every route is POST with a JSON body: the /api browser-trust fence rejects plain GETs (lab: 400, empty body).
 *
 * Background: every 60 s the current profile's dependencies are compared with the last snapshot; a newly
 * installed third-party bundle is trialled once (whatever installed it — Discover, another market, the CLI),
 * and the result is kept under `<DSH_HOME>/autofit/checks/` per profile, runtime and package for the detail page.
 *
 * Only one trial runs at a time (a trial starts real pnpm and a real web boot); background checks yield to
 * user-initiated ones.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { claimInstall, expireClaim } from '../lib/jobs.js'
import { publicNpmArchive } from '../lib/sources/npm-archive.js'
import { parseMarketIntent } from '../lib/market-button.js'
import { autofix, autofitPipeline, testedSpec } from '../lib/autofix/index.js'
import { randomUUID } from 'node:crypto'
import { installedReport } from '../lib/targets/installed.js'
import { installWatcher, installedTrialSummary } from '../lib/watch.js'
import { applyGoStatus } from '../lib/targets/go.js'
import { dshPackageDir } from '../lib/describe.js'
import { probe } from '../lib/probe/index.js'
import { sweepStale } from '../lib/probe/cleanup.js'
import { catalogRequest, catalogUnavailable, chipPredicate, hostMarketList, isFresh, legacyView, offerGate, offersPlugins, sourceReady, sourceStatus, wireItem } from '../lib/sources/catalog.js'
import { buildIndex, mergeCatalog, queryCatalog } from '../lib/sources/merge.js'
import { rankedPresets } from '../lib/sources/ranking.js'
import { presetStatus, resolvePresetChange } from '../lib/sources/presets.js'
import { applySourceChange, hostOfferMatches, loadHostMarket, loadSource, loadSourceConfig, probeSource, saveSourceConfig } from '../lib/sources/store.js'

/** Connection must exist for a browser-callable route; otherwise this row stays inactive. */
export const inject = ['connection']

const ROUTES = { check: '/api/autofit/check', fix: '/api/autofit/fix', catalog: '/api/autofit/catalog', status: '/api/autofit/status',
  jobStart: '/api/autofit/job/start', jobClaim: '/api/autofit/job/claim', jobPoll: '/api/autofit/job/poll', jobCancel: '/api/autofit/job/cancel', jobList: '/api/autofit/job/list', jobInstalled: '/api/autofit/job/installed',
  sourcesList: '/api/autofit/sources/list', sourcesProbe: '/api/autofit/sources/probe', sourcesSet: '/api/autofit/sources/set', sourcesRefresh: '/api/autofit/sources/refresh',
  sourcesPresets: '/api/autofit/sources/presets' }
const WATCH_INTERVAL_MS = 60 * 1000

/* ------------------------------------------------------------------ one trial at a time */

let running = null
async function exclusive(task) {
  if (running) return { busy: true }
  running = Promise.resolve().then(task)
  try { return { value: await running } } finally { running = null }
}

// Cordis can start several contexts in one process. Never share paths, catalogs or jobs across profiles.
export function apply(ctx) {
  /**
   * The launcher that started this Host process. `process.argv[1]` is DSH's `lib/bin.js`; probe runs it under
   * this process's executable (Electron-aware), so the trial uses the same runtime as the Host.
   */
  function dshLauncher() {
    const configured = process.env.DSH_AUTOFIT_DSH_BIN
    if (configured && existsSync(configured)) return configured
    // 1. argv[1], symlinks resolved: a global `dsh` (npm, nvm) is a link to `@deepseek-ai/dsh/lib/bin.js`.
    try {
      const entry = process.argv[1] && realpathSync(process.argv[1])
      if (entry && /(?:^|[\\/])bin\.js$/i.test(entry)) return entry
    } catch { /* argv[1] is not a file */ }
    // 2. ProfileContext.installAnchor: DSH's own package.json for the CLI, or a file DSH resolves from (packaged apps).
    const fromAnchor = binFromAnchor(where.installAnchor)
    if (fromAnchor) return fromAnchor
    // 3. Desktop in Electron: the runtime ships in the app resources. Official DeepSeek Harness: `app.asar/dsh/`;
    //    community DSH Desktop: `app/` up to 2.0.18, `app.asar` from 2.0.22. Electron's fs reads asar paths.
    if (process.versions.electron && process.resourcesPath) {
      for (const root of [path.join('app.asar', 'dsh'), 'app', 'app.asar']) {
        const bin = path.join(process.resourcesPath, root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
        if (existsSync(bin)) return bin
      }
    }
    // 4. Last resort: `dsh` on PATH (often absent when DSH was started from a GUI launcher).
    return 'dsh'
  }

  function binFromAnchor(anchor) {
    if (!anchor) return null
    try {
      const own = JSON.parse(readFileSync(anchor, 'utf8'))
      if (own?.name === '@deepseek-ai/dsh') {
        const bin = path.join(path.dirname(anchor), 'lib', 'bin.js')
        if (existsSync(bin)) return bin
      }
    } catch { /* not a package.json */ }
    try {
      const pkg = createRequire(anchor).resolve('@deepseek-ai/dsh/package.json')
      const bin = path.join(path.dirname(pkg), 'lib', 'bin.js')
      if (existsSync(bin)) return bin
    } catch { /* not resolvable from the anchor */ }
    return null
  }

  /** The Host carries its own profile pointers; a trial must never inherit them (it would target the live profile). */
  function trialEnv() {
    const env = { ...process.env }
    delete env.DSH_PROFILE
    delete env.DSH_PROFILE_DIR
    delete env.DSH_SESSION_ID
    return env
  }

  /** Filled from the ProfileContext service at apply(); env/home fallbacks keep the routes usable without it. */
  const where = { profileDir: process.env.DSH_PROFILE_DIR || null, home: null, packageManager: null, installAnchor: null }
  const dshHome = () => where.home || process.env.DSH_HOME || path.join(homedir(), '.dsh')
  const dataDir = () => path.join(dshHome(), 'autofit')

  function failure(code, message, details = {}) { return { ok: false, error: { code, message, details } } }
  function text(value, limit = 2000) {
    if (value === undefined || value === null) return null
    const out = String(value)
    return out.length > limit ? `${out.slice(0, limit)}…` : out
  }
  function stringList(value, limit = 40) { return (Array.isArray(value) ? value : []).slice(0, limit).map((item) => text(item, 400)).filter(Boolean) }
  function failures(value) {
    return (Array.isArray(value) ? value : []).slice(0, 20).map((item) => ({
      entry: text(item?.entry, 300), package: text(item?.package, 300), error: text(item?.error ?? item?.message, 1200),
      codes: stringList(item?.codes, 20), collateral: item?.collateral === true,
    }))
  }
  function describeSummary(d) {
    if (!d || typeof d !== 'object') return null
    const impact = d.profileImpact ?? {}
    const req = d.requirements ?? {}
    return {
      name: text(d.name, 300), version: text(d.version, 100), kind: text(d.kind, 40), targetProfile: text(d.targetProfile, 80),
      surfaces: stringList(d.surfaces, 10),
      profileImpact: {
        level: text(impact.level, 20), inserts: stringList(impact.inserts, 60), disablesCore: stringList(impact.disablesCore, 60),
        reconfiguresCore: stringList(impact.reconfiguresCore, 60), replacesImplementation: stringList(impact.replacesImplementation, 60),
        security: stringList(impact.security, 60), removes: stringList(impact.removes, 60), touchesOther: stringList(impact.touchesOther, 60),
      },
      notes: stringList(d.notes, 20), compat: d.compat ?? null,
      requirements: {
        nativeModules: stringList(req.nativeModules, 30), sidecar: req.sidecar === true, electron: req.electron === true,
        embeddedRuntime: text(req.embeddedRuntime, 100), bins: stringList(req.bins, 20), env: stringList(req.env, 30), endpoints: stringList(req.endpoints, 30),
      },
    }
  }

  /** Keep the wire payload small and stable; the UI never needs the raw probe object. */
  function summarize(result) {
    const l1 = result?.layers?.L1 ?? {}
    const l2host = result?.layers?.L2?.host ?? null
    const l2client = result?.layers?.L2?.client ?? null
    return {
      spec: text(result?.spec, 2000),
      verdict: text(result?.verdict, 40),
      durationMs: Number.isFinite(result?.durationMs) ? result.durationMs : null,
      host: { version: text(result?.host?.version, 100), tier: text(result?.host?.tier, 40) },
      L1: {
        status: text(l1.status, 40), error: text(l1.error, 1200), requirements: l1.requirements ?? null,
        blockedBuilds: stringList(l1.blockedBuilds, 30), exempted: l1.exempted ?? null, codes: stringList(l1.codes, 40),
        logTail: text(l1.logTail, 4000), describe: describeSummary(l1.describe), describeError: text(l1.describeError, 1200),
      },
      L2: {
        host: { status: text(l2host?.status, 40), failures: failures(l2host?.failures), fatal: l2host?.fatal === true, logTail: text(l2host?.logTail, 4000), reason: text(l2host?.reason, 600) },
        client: { status: text(l2client?.status, 40), reason: text(l2client?.reason, 1200), failures: failures(l2client?.failures) },
      },
      codes: stringList(result?.codes, 80),
    }
  }

  function summarizeFix(report) {
    return {
      spec: text(report.spec, 2000),
      verdict: text(report.verdict, 40),
      rounds: (report.rounds ?? []).map((r) => ({ round: r.round, verdict: text(r.verdict, 40), codes: stringList(r.codes, 40), durationMs: r.durationMs ?? null })),
      changes: (report.changes ?? []).map((c) => ({ round: c.round, tier: text(c.tier, 4), rule: text(c.rule, 60), file: text(c.file, 300), detail: text(c.detail, 600) })),
      artifact: report.artifact ? { file: text(report.artifact.file, 1000), name: text(report.artifact.name, 300), version: text(report.artifact.version, 100), usable: report.artifact.usable === true } : null,
      needsApproval: (report.needsApproval ?? []).map((a) => ({ kind: text(a.kind, 40), packages: stringList(a.packages, 20), why: text(a.why, 400) })),
      unresolved: (report.unresolved ?? []).map((u) => ({ code: text(u.code, 60), hint: text(u.hint, 400) })),
      error: text(report.error, 1200),
      notRepairable: report.notRepairable === true, reason: text(report.reason, 600),
      final: report.final ? summarize(report.final) : null,
    }
  }

  /* ------------------------------------------------------------------ catalog (many sources) */

  // Every enabled source loads on its own through lib/sources/store.js (on-disk cache, stale serving): it is reused
  // for 30 min after a good load and retried after 2 min when it failed (catalog.js isFresh), with at most one load per
  // source in flight. A request waits only for sources that have never finished a load; a due reload of a source that
  // has data runs in the background and the request is answered from the data at hand (stale-while-revalidate).
  // The merged index is rebuilt only when some source's data (or trust) changed.
  const catalog = { config: null, configLoading: null, configGen: 0, states: new Map(), merged: null, gen: 0 }
  /** Index URLs the host's optional plugin-market service is configured with: [{ url, title, description, error }]. */
  let hostMarkets = []
  let marketScope = null
  let hostVersionCache

  /** The running DSH version (package.json next to the launcher), or null; sources choose versions for it. */
  function hostVersion() {
    if (hostVersionCache !== undefined) return hostVersionCache
    hostVersionCache = null
    try {
      const bin = dshLauncher()
      const root = dshPackageDir(bin) ?? (bin !== 'dsh' ? path.resolve(path.dirname(bin), '..') : null)
      if (root) {
        const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
        if (pkg?.name === '@deepseek-ai/dsh' && typeof pkg.version === 'string') hostVersionCache = pkg.version
      }
    } catch { /* unknown: sources fall back to the newest stable version */ }
    return hostVersionCache
  }

  function invalidateConfig() {
    catalog.config = null
    catalog.configLoading = null // a load started before the change must not be handed out after it
    catalog.configGen++
  }

  /** The effective source config, read from disk (the latest saved state) with the current host markets. */
  function readSourceConfig() {
    return loadSourceConfig(dataDir(), { hostMarkets })
  }

  async function sourceConfig() {
    if (catalog.config) return catalog.config
    if (catalog.configLoading) return catalog.configLoading
    const gen = catalog.configGen
    const loading = readSourceConfig()
      .then((list) => {
        if (gen !== catalog.configGen) return sourceConfig()
        catalog.config = list
        return list
      })
      .finally(() => { if (catalog.configLoading === loading) catalog.configLoading = null })
    catalog.configLoading = loading
    return loading
  }

  // `/sources/set` changes run one at a time, each on the config as last saved: concurrent changes would otherwise
  // start from the same list (one answered ok but lost) and race their renames onto sources.json (EPERM on Windows).
  let sourceChanges = Promise.resolve()
  function serializedSourceChange(task) {
    const run = sourceChanges.then(task)
    sourceChanges = run.catch(() => {})
    return run
  }

  // Large JSON catalogs can take hundreds of MB to decode. Share a bounded queue across
  // windows, catalog requests and forced refreshes. Each source also has its own in-flight lock.
  const waitingForSlot = []
  let activeLoads = 0
  async function withSourceSlot(read) {
    if (activeLoads < 3) activeLoads++
    else await new Promise(resolve => waitingForSlot.push(resolve))
    try { return await read() }
    finally {
      const next = waitingForSlot.shift()
      if (next) next()
      else activeLoads--
    }
  }

  /** Load one source unless its last load is still fresh. Never rejects: loadSource answers failures as data. */
  function loadOne(source, { force = false, log } = {}) {
    const prev = catalog.states.get(source.id)
    if (prev?.loading) return prev.loading
    if (!force && isFresh(prev, Date.now())) return Promise.resolve(prev)
    const scope = marketScope
    const market = source.kind === 'host-market' ? scope?.pluginMarket : null
    const version = hostVersion() ?? undefined
    const active = () => (source.kind !== 'host-market' || marketScope === scope) && catalog.states.get(source.id)?.loading === loading
    // A cold client's first available snapshot may come from disk. Until its HTTP
    // validation finishes it is browse-only, even if it was previously trusted.
    const onCache = ({ meta, offerings, radar }) => {
      if (!active() || prev) return
      Object.assign(catalog.states.get(source.id), {
        meta: { ...meta, state: 'stale' }, offerings, radar, gen: ++catalog.gen,
      })
    }
    // Native HTTP and Git indexes share the Host's validated, cached document. A native error
    // must never trigger a separate HTTP/Git download. Older list-only services still support HTTP.
    const loading = Promise.resolve().then(() => withSourceSlot(() => {
      if (!active()) return null // removed while waiting for a slot
      return typeof market?.search === 'function'
        ? loadHostMarket(source, market, { hostVersion: version, refresh: force, active })
        : loadSource(source, { dataDir: dataDir(), hostVersion: version, previous: prev, onCache })
    })).then((r) => {
        if (!r) return null
        // Identical timestamps do not prove that a disk snapshot belongs to this process.
        const original = prev ?? catalog.states.get(source.id)
        const same = original && r.reusedFrom != null && r.reusedFrom === original.meta?.okAt &&
          (r.offerings ? r.offerings === original.offerings : r.radar === original.radar)
        return { id: source.id, kind: source.kind, at: Date.now(), meta: r.meta, offerings: r.offerings ?? null,
          radar: r.radar ?? null, gen: same ? original.gen : ++catalog.gen }
      })
      .catch((err) => {
        log?.warn?.(`dsh-autofit: source ${source.id} failed to load: ${err?.message ?? err}`)
        return { kind: source.kind, at: Date.now(), meta: { ...(prev?.meta ?? {}), state: prev?.offerings?.length || prev?.radar?.size ? 'stale' : 'failed', error: { code: err?.code ?? 'internal', message: text(err?.message ?? err, 600) } },
          offerings: prev?.offerings ?? [], radar: prev?.radar ?? new Map(), gen: ++catalog.gen }
      })
      .then((next) => {
        // A disabled or superseded source must not reappear after an in-flight reload.
        if (next && active()) catalog.states.set(source.id, next)
        return next
      })
    catalog.states.set(source.id, { ...(prev ?? {}), kind: source.kind, address: source.urls?.[0], loading })
    return loading
  }

  /**
   * Load every enabled source (`force` reloads them), merge and index.
   * @returns `{ index, rows, source, radarAt }`: rows = per-source status, source = URL of the top source with data.
   */
  async function loadCatalog({ force = false, progressive = false, log } = {}) {
    const generation = catalog.configGen
    const config = await sourceConfig()
    if (generation !== catalog.configGen) return loadCatalog({ force, progressive, log })
    const enabled = config.filter((s) => s.enabled !== false && (offersPlugins(s) || s.kind === 'radar-overlay'))
    const waits = []
    for (const s of enabled) {
      const load = loadOne(s, { force, log })
      // Wait for a forced reload and for a source that has never finished loading; a source with data is served as
      // is while its due reload runs on (loadOne never rejects; the catch is a guard for this background path).
      if (force || !Number.isFinite(catalog.states.get(s.id)?.at)) waits.push(load)
      else load.catch(() => {})
    }
    // Older clients and explicit refreshes still wait for a complete result.
    if (progressive && waits.length && !force) {
      let timer
      try {
        await Promise.race([Promise.all(waits), new Promise(resolve => { timer = setTimeout(resolve, 400) })])
      } finally { clearTimeout(timer) }
    } else await Promise.all(waits)
    if (generation !== catalog.configGen) return loadCatalog({ progressive, log })
    // Drop the data of sources that are gone or disabled (a disabled 20k-entry index would otherwise stay in memory).
    for (const key of catalog.states.keys()) if (!enabled.some((s) => s.id === key)) catalog.states.delete(key)
    const plugin = enabled.filter(offersPlugins)
    const radarSource = enabled.find((s) => s.kind === 'radar-overlay')
    const radar = radarSource ? catalog.states.get(radarSource.id) : null
    const sig = [...plugin.map((s) => `${s.id}:${s.trust}:${catalog.states.get(s.id)?.gen ?? 0}`), `radar:${radar?.gen ?? 0}`].join('|')
    if (!catalog.merged || catalog.merged.sig !== sig) {
      const merged = mergeCatalog(plugin.map((s) => ({ id: s.id, trust: s.trust, offerings: catalog.states.get(s.id)?.offerings ?? [] })), { radar: radar?.radar ?? null })
      const generations = new Map(plugin.map(s => [s.id, catalog.states.get(s.id)?.gen]))
      catalog.merged = { sig, revision: randomUUID(), index: buildIndex(merged.items), generations }
    }
    const top = plugin.map((s) => catalog.states.get(s.id)?.meta).find((m) => m?.url && m.count > 0)
    const pending = enabled.filter(s => catalog.states.get(s.id)?.loading).length
    return { index: catalog.merged.index, merged: catalog.merged, config, pending, rows: sourceStatus(config, catalog.states), source: top?.url ?? null, radarAt: radar?.meta?.generatedAt ?? null }
  }

  /** The 0.4.0 view of the current merge (legacyView), computed once per merge. */
  function legacyItems(c) {
    if (!c.merged.legacy) {
      const rank = new Map(c.config.map((s, i) => [s.id, i]))
      c.merged.legacy = legacyView(c.index.items, (id) => rank.get(id) ?? Infinity)
    }
    return c.merged.legacy
  }

  /** Card authorization uses only currently advertised offers. Avoid loading any other source. */
  async function catalogJobGate(input, { verifyEntry = true } = {}) {
    if (input.sourceId == null && input.key == null) return { ok: true }
    const generation = catalog.configGen
    const stale = { ok: false, status: 409, code: 'autofit/stale-offer', message: 'Refresh the catalog and select the current offer.' }
    try {
      const config = await sourceConfig()
      if (generation !== catalog.configGen) return stale
      const check = () => offerGate(input, config, catalog.merged, catalog.states)
      const gate = check()
      if (!gate.ok || !verifyEntry) return gate
      const source = config.find(s => s.id === input.sourceId)
      const market = source?.kind === 'host-market' ? marketScope?.pluginMarket : null
      if (typeof market?.entry !== 'function') return gate
      const state = catalog.states.get(input.sourceId)
      const ok = await hostOfferMatches(source, market, gate.name, input.spec, hostVersion() ?? undefined, gate.registry).catch(() => false)
      if (generation !== catalog.configGen) return stale
      if (!ok) {
        if (state === catalog.states.get(input.sourceId)) {
          state.meta = { ...state.meta, state: 'stale', error: { code: stale.code, message: stale.message } }
          state.at = Date.now()
        }
        return stale
      }
      return check()
    } catch { return stale }
  }

  /** Names of every dependency of the current profile (for the `installed` chip), or null without a profile. */
  function installedNames() {
    if (!where.profileDir) return null
    try { return Object.keys(JSON.parse(readFileSync(path.join(where.profileDir, 'package.json'), 'utf8')).dependencies ?? {}) } catch { return null }
  }

  /* ------------------------------------------------------------------ "Install with autofix" jobs */

  /** id → job. Jobs run one after another (each starts real installs); the UI polls their event log. */
  const jobs = new Map()
  let jobChain = Promise.resolve()

  function jobView(job, since = 0) {
    expireClaim(job)
    return {
      claimable: true,
      id: job.id, spec: job.spec, key: job.key ?? null, sourceId: job.sourceId ?? null, registry: job.registry, status: job.status, createdAt: job.createdAt,
      events: job.events.slice(Math.max(0, since - job.firstEvent)), next: job.firstEvent + job.events.length,
      result: job.result ? { outcome: job.result.outcome, by: job.result.by ?? null, install: job.result.install ?? null,
        reason: text(job.result.reason, 1200), changes: (job.result.changes ?? []).slice(0, 40),
        needsApproval: job.result.needsApproval ?? [], unresolved: job.result.unresolved ?? [],
        artifactVersion: job.result.artifact?.version ?? null, final: job.result.final ? summarize(job.result.final) : null,
        review: job.result.review ?? false, diff: text(job.result.diff, 40000), lines: job.result.lines ?? null } : null,
      installed: job.installed ?? null,
    }
  }

  function startJob(ctx, spec, allowBuilds, origin = {}) {
    const job = { id: randomUUID(), spec, registry: origin.registry ?? null, key: origin.key ?? null, sourceId: origin.sourceId ?? null, status: 'queued', createdAt: new Date().toISOString(), events: [], firstEvent: 0, permissions: [...new Set(allowBuilds)].sort().join(','), result: null, controller: new AbortController() }
    const push = (e) => { job.events.push({ at: Date.now(), ...e }); if (job.events.length > 600) job.firstEvent += job.events.splice(0, job.events.length - 600).length }
    jobs.set(job.id, job)
    for (const [id, j] of jobs) if (jobs.size > 20 && ['installed', 'failed', 'cancelled'].includes(j.status)) jobs.delete(id)
    jobChain = jobChain.then(async () => {
      if (job.controller.signal.aborted) { job.status = 'cancelled'; return }
      job.status = 'running'
      let llm = null
      let model = null
      try { llm = ctx.get('llm') } catch { /* no llm service */ }
      try { model = ctx.get('agentDefaultModel')?.currentSelection() ?? null } catch { /* no default model */ }
      try {
        let out
        let trial = { spec }
        do {
          while (running && !job.controller.signal.aborted) await running.catch(() => {})
          if (job.controller.signal.aborted) { job.status = 'cancelled'; return }
          if (job.sourceId) {
            const gate = await catalogJobGate(job, { verifyEntry: false })
            if (!gate.ok) throw new Error(gate.message)
            if (gate.expected) trial.expected = gate.expected
            if (job.registry && !trial.expected) {
              trial = await publicNpmArchive(spec, job.registry)
              const latest = await catalogJobGate(job, { verifyEntry: false })
              if (!latest.ok) throw new Error(latest.message)
            }
            if (job.controller.signal.aborted) { job.status = 'cancelled'; return }
          }
          out = await exclusive(() => autofitPipeline(trial.spec, {
            probe: { expected: trial.expected, bin: dshLauncher(), env: trialEnv(), pnpm: where.packageManager, allowBuilds },
            llm, model, outDir: path.join(dataDir(), 'patched'), onEvent: push, signal: job.controller.signal,
          }))
        } while (out.busy && !job.controller.signal.aborted)
        job.result = out.value ?? { outcome: 'error', reason: 'busy' }
        // `ready` installs right away (the user asked for it; rules record every change). An agent repair waits in
        // `review` until the user has seen its diff and said yes.
        job.status = job.controller.signal.aborted ? 'cancelled'
          : ['pass', 'fixed'].includes(job.result.outcome) ? (job.result.review ? 'review' : 'ready') : 'failed'
      } catch (err) {
        job.result = { outcome: 'error', reason: String(err?.message ?? err) }
        job.status = job.controller.signal.aborted ? 'cancelled' : 'failed'
        push({ type: 'done', outcome: 'error', reason: job.result.reason })
      }
    })
    return job
  }

  /* ------------------------------------------------------------------ routes */

  const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

  async function readSpec(request, { detail = false, allowIntent = false } = {}) {
    let payload
    try { payload = await request.json() } catch { return { error: json(failure('autofit/invalid-json', 'The request body must be JSON.', { field: 'body' }), 400) } }
    if (payload && Object.hasOwn(payload, 'installed')) {
      const { name, version } = payload.installed ?? {}
      const allowed = detail && !['spec', 'key', 'sourceId', 'registry', 'allowBuilds'].some(k => Object.hasOwn(payload, k))
      if (allowed && payload.trial !== true) return { current: { name, version } }
      const pinned = allowed ? await watcher.resolveInstalled(name, version) : null
      if (!pinned) return { error: json(failure('autofit/unknown-origin', 'Cannot confirm the installed version and its original source.'), 400) }
      return { spec: pinned.spec, expected: pinned, allowBuilds: [] }
    }
    const raw = typeof payload?.spec === 'string' ? payload.spec : ''
    if (/[\x00-\x1f\x7f-\x9f]/.test(raw)) return { error: json(failure('autofit/invalid-spec', 'Control characters are not allowed in a plugin spec.'), 400) }
    const spec = raw.trim()
    if (/^autofit:/i.test(spec)) {
      const invalid = () => ({ error: json(failure('autofit/invalid-intent', 'Expected only an exact Autofit market request in job/start.'), 400) })
      if (!allowIntent || raw !== spec || Object.hasOwn(payload, 'key') || Object.hasOwn(payload, 'sourceId') || Object.hasOwn(payload, 'registry') ||
        (Object.hasOwn(payload, 'allowBuilds') && (!Array.isArray(payload.allowBuilds) || payload.allowBuilds.length))) return invalid()
      let intent
      try { intent = parseMarketIntent(spec) } catch { return invalid() }
      if (!intent) return invalid()
      // Resolve only against the user's active catalog. A hand-off cannot add, refresh or trust a source.
      let preset, config
      try {
        config = await sourceConfig()
        preset = presetStatus(config).find(p => p.id === intent.presetId)
      }
      catch { return { error: json(failure('autofit/sources-unavailable', 'Cannot read the configured market sources.'), 409) } }
      if (!preset?.sourceId) return { error: json(failure('autofit/unknown-source', 'Add this market in Sources and open its catalog first.'), 409) }
      if (config.find(s => s.id === preset.sourceId)?.enabled === false)
        return { error: json(failure('autofit/inactive-source', 'This catalog source is not active.'), 409) }
      const stale = () => ({ error: json(failure('autofit/stale-offer', 'Refresh the catalog and select one exact offer from this source.'), 409) })
      let key = null, registry = null
      for (const item of catalog.merged?.index.items ?? []) {
        for (const offer of item.offers) {
          if (offer.sourceId !== preset.sourceId || offer.install?.spec !== intent.spec) continue
          if (key !== null) return stale()
          key = item.key
          registry = offer.install.registry ?? null
        }
      }
      if (!key) return stale()
      return { key, registry, sourceId: preset.sourceId, spec: intent.spec, allowBuilds: [] }
    }
    if (!spec || spec.length > 2000 || spec.startsWith('-')) return { error: json(failure('autofit/invalid-spec', 'A plugin spec (not an option) of at most 2000 characters is required.', { field: 'spec' }), 400) }
    const allowBuilds = Array.isArray(payload?.allowBuilds) ? payload.allowBuilds.filter((b) => typeof b === 'string' && /^(@[\w.-]+\/)?[\w.-]+$/.test(b)).slice(0, 20) : []
    // A job started from a catalog card names the item key and the offer's source.
    const key = payload?.key ?? null
    const sourceId = payload?.sourceId ?? null
    // A client can assert the registry it saw, never choose a new registry for a free-form job.
    const registry = sourceId == null ? null : payload?.registry ?? null
    return { spec, allowBuilds, key, sourceId, registry }
  }

  // The Host process does not carry DSH_PROFILE_DIR (that is set for agent shell calls); ProfileContext does.
  try {
    const profile = ctx.get('profileContext')
    if (profile?.name) where.profileName = profile.name
    if (profile?.dir) where.profileDir = profile.dir
    if (profile?.home) where.home = profile.home
    if (profile?.installAnchor) where.installAnchor = profile.installAnchor
    if (profile?.packageManager?.command) where.packageManager = profile.packageManager
  } catch { /* no profile (e.g. SDK boot): background checks stay off */ }
  const log = ctx.logger
  const watcher = installWatcher({
    profileDir: where.profileDir, dataDir: dataDir(), hostVersion: hostVersion(),
    warn: message => log?.warn?.(`dsh-autofit: ${message}`),
    run(spec, expected) {
      if ([...jobs.values()].some(j => j.status === 'queued' || j.status === 'running')) return { busy: true }
      return exclusive(async () => {
        try {
          return summarize(await probe(spec, {
            bin: dshLauncher(), env: trialEnv(), pnpm: where.packageManager, phase: 'install', browser: false, expected,
          }))
        } catch (error) { return { verdict: 'infra-fail', error: text(error.message, 600) } }
      })
    },
  })
  applyGoStatus(ctx, { hostVersion: hostVersion(), listChecks: where.profileDir ? watcher.list : null })
  const reg = (route) => ctx.effect(() => ctx.connection.fetch.register(route), `dsh-autofit: ${route.path}`)

  // Host markets: the pluginMarket service exists only with @deepseek-ai/dsh-experimental-plugin-market-bundle.
  // A nested inject runs the callback when (and while) the service is there; without it nothing happens.
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['pluginMarket'], (scope) => {
        const replace = next => {
          const changed = marketScope !== scope || JSON.stringify(next) !== JSON.stringify(hostMarkets)
          if (!changed) return
          const keep = new Set(next.map(m => m.url))
          for (const [id, state] of catalog.states) {
            if (state.kind === 'host-market' && (marketScope !== scope || !keep.has(state.address ?? state.meta?.url))) catalog.states.delete(id)
          }
          marketScope = scope
          hostMarkets = next
          invalidateConfig()
        }
        replace([])
        const sync = () => {
          if (marketScope !== scope) return
          let next = []
          // listIndexes() is synchronous on Host and never fetches; wrapped anyway (background path).
          try { next = hostMarketList(scope.pluginMarket?.listIndexes?.()) } catch (err) { log?.warn?.(`dsh-autofit: host markets: ${err?.message ?? err}`) }
          replace(next)
        }
        sync()
        scope.on?.('plugin-market/changed', () => { try { sync() } catch { /* never throw from an event */ } })
        scope.effect?.(() => () => {
          if (marketScope !== scope) return
          replace([])
          marketScope = null
        }, 'dsh-autofit: host markets')
      })
    }
  } catch (err) { log?.warn?.(`dsh-autofit: plugin-market service not usable: ${err?.message ?? err}`) }

  reg({
    path: ROUTES.check, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const input = await readSpec(request, { detail: true })
      if (input.error) return input.error
      try {
        if (input.current) {
          let manager
          try { manager = ctx.get('pluginManager') } catch { /* older runtime */ }
          const report = await installedReport({ watcher, manager, ...input.current, profile: where.profileName, dsh: hostVersion() })
          return report ? json({ ok: true, value: report })
            : json(failure('autofit/unknown-origin', 'No matching installed package or runtime record.'), 400)
        }
        const out = await exclusive(() => probe(input.spec, { bin: dshLauncher(), env: trialEnv(), pnpm: where.packageManager,
          expected: input.expected, allowBuilds: input.allowBuilds }))
        if (out.busy) return json(failure('autofit/busy', 'Another Autofit check is already running.', { retryable: true }), 409)
        if (input.expected) {
          const item = await watcher.resolveInstalled(input.expected.dependencyName ?? input.expected.name, input.expected.version)
          if (item?.fingerprint !== input.expected.fingerprint)
            return json(failure('autofit/unknown-origin', 'Installed package changed while the trial was running.'), 409)
          return json({ ok: true, value: installedTrialSummary(item, summarize(out.value)) })
        }
        const value = { ...summarize(out.value), requestedSpec: input.spec }
        if (value.verdict === 'fail') value.repairSpec = testedSpec(input.spec, value.L1.describe)
        if (value.verdict === 'pass') {
          value.install = testedSpec(input.spec, value.L1.describe)
          if (!value.install) {
            value.verdict = 'inconclusive'
            value.codes.push('unresolved-version')
          }
        }
        return json({ ok: true, value })
      } catch (error) {
        if (input.expected || input.current) return json(failure('autofit/check-failed', 'The installed package could not be checked.'), 500)
        return json(failure('autofit/check-failed', text(error?.message ?? error, 1200) ?? 'The trial failed to start.', { launcher: dshLauncher() }), 500)
      }
    },
  })

  reg({
    path: ROUTES.fix, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const input = await readSpec(request)
      if (input.error) return input.error
      try {
        const out = await exclusive(() => autofix(input.spec, { probe: { bin: dshLauncher(), env: trialEnv(), pnpm: where.packageManager, allowBuilds: input.allowBuilds }, outDir: path.join(dataDir(), 'patched') }))
        if (out.busy) return json(failure('autofit/busy', 'Another Autofit check is already running.', { retryable: true }), 409)
        return json({ ok: true, value: { ...summarizeFix(out.value), requestedSpec: input.spec } })
      } catch (error) {
        return json(failure('autofit/fix-failed', text(error?.message ?? error, 1200) ?? 'Autofix failed to start.'), 500)
      }
    },
  })

  const body = async (request) => { try { return await request.json() } catch { return {} } }

  reg({
    path: ROUTES.catalog, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      // Without the new fields this is the 0.4.0 request: every enabled source, sorted by stars. Without `itemKeys`
      // the client may be 0.4.0 (cards keyed by name, jobs started without a source id): it gets one item per name
      // and no browse-only offers (catalog.js legacyView).
      const payload = await body(request)
      const req = catalogRequest(payload)
      const progressive = req.itemKeys && payload?.progressive === true
      try {
        const c = await loadCatalog({ log, progressive })
        const down = progressive && c.pending ? null : catalogUnavailable(c.rows)
        // Do not append a different snapshot halfway through a list.
        if (progressive && req.offset && payload.revision !== c.merged.revision) req.offset = 0
        if (down) return json(failure('autofit/catalog-unavailable', down, { sourceStatus: c.rows }), 502)
        const chip = typeof req.installed === 'boolean' ? chipPredicate(req, installedNames()) : null
        const legacy = req.itemKeys ? null : legacyItems(c)
        const now = Date.now()
        const ready = id => sourceReady(catalog.states.get(id), now)
        const predicate = legacy ? it => legacy.has(it) && ready(it.offers[it.chosen].sourceId) && (!chip || chip(it)) : chip
        const r = queryCatalog(c.index, {
          q: req.q, sources: req.sources, category: req.category, radar: req.radar, sort: req.sort,
          offset: req.offset, limit: req.limit, predicate, disableSourceProjection: !!legacy,
        })
        return json({ ok: true, value: {
          ...(progressive && { pending: c.pending, revision: c.merged.revision }),
          total: r.total, items: r.items.map(item => {
            const row = wireItem(item)
            if (!ready(row.chosenSource)) row.stale = true
            return row
          }), offset: req.offset, limit: req.limit, source: c.source, radarAt: c.radarAt,
          facets: r.facets, sourceStatus: c.rows,
        } })
      } catch (error) {
        log?.warn?.(`dsh-autofit: catalog: ${error?.message ?? error}`)
        return json(failure('autofit/catalog-unavailable', text(error?.message ?? error, 800)), 502)
      }
    },
  })

  const sourcesValue = async () => ({ sources: sourceStatus(await sourceConfig(), catalog.states), hostMarkets })

  reg({
    path: ROUTES.sourcesList, methods: ['POST'], requestBody: 'buffered',
    fetch: async () => {
      try {
        return json({ ok: true, value: await sourcesValue() })
      } catch (error) {
        return json(failure('autofit/sources-unavailable', text(error?.message ?? error, 800)), 500)
      }
    },
  })

  reg({
    path: ROUTES.sourcesProbe, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const b = await body(request)
      if (typeof b?.url !== 'string' || !b.url.trim()) return json(failure('autofit/invalid-source-url', 'An index URL is required.', { field: 'url' }), 400)
      try {
        return json({ ok: true, value: await probeSource(b.url, { hostVersion: hostVersion() ?? undefined, existing: catalog.merged?.index.items ?? [] }) })
      } catch (error) {
        const code = error?.code ?? 'internal'
        if (code === 'scheme' || code === 'invalid') return json(failure('autofit/invalid-source-url', text(error?.message ?? error, 800), { code }), 400)
        return json(failure('autofit/source-probe-failed', text(error?.message ?? error, 800), { code, status: error?.status ?? null }), 502)
      }
    },
  })

  reg({
    path: ROUTES.sourcesPresets, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const refresh = (await request.json().catch(() => null))?.refreshStars === true
        return json({ ok: true, value: await rankedPresets(presetStatus(await sourceConfig()), dataDir(), { refresh }) })
      } catch (error) {
        return json(failure('autofit/sources-unavailable', text(error?.message ?? error, 800)), 500)
      }
    },
  })

  reg({
    path: ROUTES.sourcesSet, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const change = await body(request)
      return serializedSourceChange(async () => {
        let next
        try {
          // A preset becomes an ordinary user index (kind 'user-index': fetched with redirect:'error').
          next = applySourceChange(await readSourceConfig(), resolvePresetChange(change)).sources
        } catch (error) {
          const code = error?.code ?? 'invalid'
          const status = code === 'duplicate' ? 409 : code === 'not-found' ? 404 : 400
          return json(failure(`autofit/source-${code}`, text(error?.message ?? error, 800)), status)
        }
        try {
          await saveSourceConfig(dataDir(), next)
          invalidateConfig()
          const keep = new Set(next.filter(s => s.enabled !== false).map(s => s.id))
          for (const id of catalog.states.keys()) if (!keep.has(id)) {
            catalog.states.delete(id)
            catalog.merged = null
          }
          return json({ ok: true, value: await sourcesValue() })
        } catch (error) {
          return json(failure('autofit/sources-save-failed', text(error?.message ?? error, 800)), 500)
        }
      })
    },
  })

  reg({
    path: ROUTES.sourcesRefresh, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const b = await body(request)
      const id = typeof b?.id === 'string' ? b.id : null
      try {
        if (id) {
          const source = (await sourceConfig()).find(s => s.id === id)
          if (!source) return json(failure('autofit/source-not-found', `No source ${text(id, 100)}.`), 404)
          if (source.enabled !== false) await loadOne(source, { force: true, log })
          return json({ ok: true, value: await sourcesValue() })
        }
        const c = await loadCatalog({ force: true, log })
        return json({ ok: true, value: { sources: c.rows, hostMarkets } })
      } catch (error) {
        log?.warn?.(`dsh-autofit: source refresh: ${error?.message ?? error}`)
        return json(failure('autofit/sources-unavailable', text(error?.message ?? error, 800)), 502)
      }
    },
  })

  reg({
    path: ROUTES.status, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const b = await body(request)
      const name = typeof b?.name === 'string' ? b.name : null
      const version = typeof b?.version === 'string' ? b.version : null
      return json({ ok: true, value: name ? await watcher.status(name, version) : await watcher.list() })
    },
  })


  reg({
    path: ROUTES.jobStart, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const input = await readSpec(request, { allowIntent: true })
      if (input.error) return input.error
      if (input.sourceId !== null || input.key !== null) {
        const gate = await catalogJobGate(input)
        input.registry = gate.registry ?? null
        if (!gate.ok) return json(failure(gate.code, gate.message, { sourceId: text(input.sourceId, 100) }), gate.status)
      }
      const permissions = [...new Set(input.allowBuilds)].sort().join(',')
      for (const job of jobs.values()) expireClaim(job)
      const live = [...jobs.values()].find((j) => j.spec === input.spec && j.permissions === permissions &&
        j.sourceId === input.sourceId && j.key === input.key && j.registry === (input.registry ?? null) && ['queued', 'running', 'ready', 'review', 'installing'].includes(j.status))
      return json({ ok: true, value: jobView(live ?? startJob(ctx, input.spec, input.allowBuilds, { registry: input.registry, key: text(input.key, 600), sourceId: input.sourceId })) })
    },
  })
  reg({
    path: ROUTES.jobPoll, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const b = await body(request)
      const job = jobs.get(String(b?.id ?? ''))
      return job ? json({ ok: true, value: jobView(job, Math.max(0, Number(b?.since) || 0)) }) : json(failure('autofit/no-job', 'Unknown job.'), 404)
    },
  })
  reg({
    path: ROUTES.jobCancel, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const b = await body(request)
      const job = jobs.get(String(b?.id ?? ''))
      if (!job) return json(failure('autofit/no-job', 'Unknown job.'), 404)
      // A decline in a stale window cannot revoke another window's claim or suppress its receipt.
      if (['queued', 'running', 'review', 'ready'].includes(job.status)) job.controller.abort()
      // Cancelling a repair under review is declining it: it is never installed, not even after a reload.
      if (['queued', 'review', 'ready'].includes(job.status)) job.status = 'cancelled'
      return json({ ok: true, value: jobView(job, job.firstEvent + job.events.length) })
    },
  })
  reg({
    path: ROUTES.jobList, methods: ['POST'], requestBody: 'buffered',
    fetch: async () => json({ ok: true, value: [...jobs.values()].filter((j, i) => i >= jobs.size - 10 || ['queued', 'running', 'ready', 'review', 'installing'].includes(j.status))
        .map((j) => jobView(j, j.firstEvent + j.events.length)) }),
  })
  reg({
    path: ROUTES.jobClaim, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const b = await body(request)
      const job = jobs.get(String(b?.id ?? ''))
      if (!job) return json(failure('autofit/no-job', 'Unknown job.'), 404)
      if (job.sourceId && ['ready', 'review'].includes(job.status)) {
        const gate = await catalogJobGate(job)
        if (!gate.ok && ['ready', 'review'].includes(job.status)) {
          job.status = 'failed'
          job.events.push({ type: 'done', at: Date.now(), outcome: 'error', reason: gate.message })
        }
      }
      const claimed = claimInstall(job, b?.approved)
      return json({ ok: true, value: { claimed, job: jobView(job, job.firstEvent + job.events.length) } })
    },
  })
  reg({
    path: ROUTES.jobInstalled, methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const b = await body(request)
      const job = jobs.get(String(b?.id ?? ''))
      if (!job) return json(failure('autofit/no-job', 'Unknown job.'), 404)
      // Older clients report directly from ready/review and do not know about claims.
      if (!['ready', 'review', 'installing'].includes(job.status) || job.controller.signal.aborted || !job.result?.install)
        return json(failure('autofit/job-state', 'Job is not ready for installation.'), 409)
      if (!(typeof b?.error === 'string' && b.error.trim()) && !['applied', 'restart-required', 'overridden'].includes(b?.application))
        return json(failure('autofit/install-result', 'No confirmed install result.'), 400)
      job.installed = { at: new Date().toISOString(), application: text(b?.application, 40), error: text(b?.error, 600) }
      job.status = b?.error ? 'failed' : 'installed'
      job.events.push({ at: Date.now(), type: 'installed', application: job.installed.application, error: job.installed.error })
      return json({ ok: true, value: jobView(job, job.firstEvent + job.events.length - 1) })
    },
  })

  ctx.effect(() => {
    try { sweepStale() } catch { /* best effort */ }
    if (process.env.DSH_AUTOFIT_BACKGROUND === 'off' || !where.profileDir) return () => watcher.stop()
    const tick = () => watcher.tick().catch(error => log?.warn?.(`dsh-autofit: install watcher: ${error.message}`))
    void tick()
    const timer = setInterval(tick, WATCH_INTERVAL_MS)
    timer.unref?.()
    return () => { clearInterval(timer); watcher.stop() }
  }, 'dsh-autofit: install watcher')
}
