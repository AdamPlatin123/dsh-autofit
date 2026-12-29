import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply } from '../bundle/index.js'
import { formatMarketIntent } from '../lib/market-button.js'
import { presetById } from '../lib/sources/presets.js'
import { hostMarketList, offerGate } from '../lib/sources/catalog.js'
import { applySourceChange, AWESOME_SOURCES, hostOfferMatches, loadHostMarket, loadSourceConfig, saveSourceConfig } from '../lib/sources/store.js'

const HTTP = 'https://host.example/index.json'
const GIT = 'git+ssh://git@host.example/team/project.git?path=plugins%2Findex.json&ref=main'
const source = { id: 'host-demo', urls: [HTTP], kind: 'host-market', trust: 'trusted' }
const listed = (name, version = '1.0.0', compatible = true) => ({
  name, defaultVersion: compatible ? version : undefined,
  versions: [{ version, source: { type: 'npm' }, install: { spec: name + '@' + version }, compatibility: { compatible } }],
})
const page = (url, entries, fields) => ({ url, entries, fetchedAt: 77, total: entries.length, nextOffset: null,
  title: { zh: '原生市场' }, metadata: {}, ...fields })

function temp(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'autofit-host-'))
  t.after(() => rmSync(home, { force: true, recursive: true }))
  return home
}

async function harness(t, market, register = apply, respond) {
  const home = temp(t)
  const data = path.join(home, 'autofit')
  await saveSourceConfig(data, (await loadSourceConfig(data)).map(s => ({ ...s, enabled: false })))
  const routes = new Map()
  const fetches = []
  const previous = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    fetches.push(url)
    if (respond) return respond(url, init)
    throw Error('Unexpected direct request')
  }
  t.after(() => { globalThis.fetch = previous })
  let attach
  register({
    get: k => k === 'profileContext' ? { home } : undefined,
    effect: (fn, label) => { if (!String(label).includes('install watcher')) fn() },
    connection: { fetch: { register: route => routes.set(route.path, route) } },
    inject: (_, fn) => { attach = fn },
    logger: { warn() {} },
  })
  function mount(pluginMarket) {
    const lifecycle = { pluginMarket,
      on(k, fn) { assert.equal(k, 'plugin-market/changed'); lifecycle.sync = fn },
      effect(fn) { lifecycle.remove = fn() },
    }
    attach(lifecycle)
    return lifecycle
  }
  async function call(route, body = {}) {
    const url = '/api/autofit/' + route
    const res = await routes.get(url).fetch(new Request('http://host' + url, { method: 'POST', body: JSON.stringify(body) }))
    return { status: res.status, ...await res.json() }
  }
  return { mount, call, data, fetches, lifecycle: mount(market) }
}

test('host index summaries include configured Git indexes without exposing credentials or fragments', () => {
  const addresses = [HTTP, HTTP, GIT, 'git+https://example.com/project.git', 'file:///x',
    'https://x:pass@example.com', 'https://example.com#bad', 'git+https://secret@example.com/x.git',
    'git+ssh://git:secret@example.com/x.git', 'git+ssh://git@example.com/x.git?token=test']
  const result = hostMarketList(addresses.map(url => ({ url })))
  assert.deepEqual(result.map(m => m.url), addresses.filter((_, i) => [0, 2, 3].includes(i)))
})

test('duplicate host URLs cannot conceal disabled user entries, promote trust or erase preferences', async t => {
  const dir = temp(t)
  const created = applySourceChange(await loadSourceConfig(dir), { add: { url: HTTP, title: 'mine' } }).sources
  const user = created.find(s => s.kind === 'user-index')
  await saveSourceConfig(dir, applySourceChange(created, { id: user.id, enabled: false }).sources)
  const loaded = await loadSourceConfig(dir, { hostMarkets: [HTTP, ...AWESOME_SOURCES, GIT, GIT] })
  const host = loaded.find(s => s.kind === 'host-market')
  assert.deepEqual(loaded.filter(s => s.kind === 'host-market').map(s => s.urls[0]), [GIT])
  assert.deepEqual(loaded.find(s => s.id === user.id), { ...user, enabled: false })
  const trusted = applySourceChange(loaded, { id: host.id, trust: 'trusted' }, { now: () => 91 }).sources
  await saveSourceConfig(dir, trusted)
  await saveSourceConfig(dir, await loadSourceConfig(dir)) // another setting changed while service was absent
  const restored = await loadSourceConfig(dir, { hostMarkets: [GIT] })
  assert.equal(restored.find(s => s.id === host.id).trustedAt, 91)
  assert.deepEqual(restored.find(s => s.id === user.id), { ...user, enabled: false })
})

test('the same stable id cannot carry trust over to a changed address, source order follows Discover', async t => {
  const dir = temp(t)
  const sources = await loadSourceConfig(dir, { hostMarkets: [HTTP, GIT] })
  const host = sources.find(s => s.kind === 'host-market')
  await saveSourceConfig(dir, applySourceChange(sources, { id: host.id, trust: 'trusted' }).sources)
  const changed = await loadSourceConfig(dir, { hostMarkets: [GIT, HTTP + '/'] })
  assert.deepEqual(changed.filter(s => s.kind === 'host-market').map(s => s.urls[0]), [GIT, HTTP + '/'])
  assert.equal(changed.find(s => s.id === host.id).trust, 'browse')
})

test('native search uses one snapshot, refreshes only page one, and never duplicates the direct download', async t => {
  const calls = []
  const { call, data, fetches } = await harness(t, {
    listIndexes: () => [{ url: GIT, title: { en: 'Git' } }],
    search(url, query) {
      calls.push([url, query])
      return query.offset === 0
        ? page(url, [listed('demo')], { total: 2, nextOffset: 1 })
        : page(url, [listed('next', '2.0.0', false)], { total: 2 })
    },
  })
  const host = (await call('sources/list')).value.sources.find(s => s.kind === 'host-market')
  assert.deepEqual(host.title, { en: 'Git' })
  assert.deepEqual(calls, [])
  const [a, b] = await Promise.all([call('catalog', { itemKeys: true }), call('catalog', { itemKeys: true })])
  assert.deepEqual(a.value, b.value)
  assert.equal(a.value.total, 2)
  assert.equal(a.value.items.find(it => it.name === 'next').compatible, false)
  assert.equal((await call('catalog')).value.total, 0)
  await call('sources/refresh', { id: host.id })
  assert.deepEqual(calls.map(([url, q]) => [url, q.offset, q.limit, q.sort.kind, q.fetchedAt, q.refresh]), [
    [GIT, 0, 100, 'index', undefined, undefined], [GIT, 1, 100, 'index', 77, undefined],
    [GIT, 0, 100, 'index', undefined, true], [GIT, 1, 100, 'index', 77, undefined],
  ])
  assert.deepEqual(fetches, [])
  assert.equal(existsSync(path.join(data, 'sources-cache', host.id + '.json')), false)
})

test('a native source cannot drift across pages, run forever or manufacture rows', async () => {
  const bad = [
    page(HTTP, [], { total: 1, nextOffset: 0 }),
    page(HTTP, [listed('test')], { total: 123456789, nextOffset: 1 }),
    page(HTTP, [listed('test')], { total: 2, nextOffset: 3 }),
    page('https://other.invalid/', [listed('test')]),
  ]
  for (const row of bad) await assert.rejects(loadHostMarket(source, { search: () => row }), { code: 'format' })
  for (const row of [page(HTTP, [listed('b')], { total: 2, fetchedAt: 88 }), page(HTTP, [listed('a')], { total: 2 })]) {
    await assert.rejects(loadHostMarket(source, { search: (url, q) => q.offset ? row :
      page(HTTP, [listed('a')], { total: 2, nextOffset: 1 }) }), { code: 'format' })
  }
  await assert.rejects(loadHostMarket(source, { search: () => new Promise(() => {}) }, { timeoutMs: 10 }), /timed out/)
})

test('changing the service during pagination discards the previous snapshot, even for the same URL', async t => {
  let unblock, started
  const start = new Promise(resolve => { started = resolve })
  const oldCalls = []
  const { call, lifecycle, mount, fetches } = await harness(t, {
    listIndexes: () => [{ url: HTTP }],
    search(url, q) {
      oldCalls.push(q.offset)
      started()
      return new Promise(resolve => { unblock = () => resolve(page(url, [listed('old')], { total: 2, nextOffset: 1 })) })
    },
  })
  const pending = call('catalog', { itemKeys: true })
  await start
  const latest = mount({ listIndexes: () => [{ url: HTTP }], search: url => page(url, [listed('new')]) })
  lifecycle.sync()
  lifecycle.remove()
  unblock()
  assert.deepEqual((await pending).value.items.map(i => i.name), ['new'])
  assert.deepEqual(oldCalls, [0])
  latest.remove()
  assert.equal((await call('catalog', { itemKeys: true })).value.total, 0)
  assert.deepEqual(fetches, [])
})

test('host jobs require a live matching source, key, compatible pin, and current native entry', async t => {
  let broken = false
  const entryCalls = []
  const { call, fetches } = await harness(t, {
    listIndexes: () => [{ url: HTTP }],
    search(url) {
      if (broken) throw Error('DSH did not accept this index')
      return page(url, [listed('demo'), listed('broken', '1.0.0', false)])
    },
    entry(url, name) {
      entryCalls.push([url, name])
      return listed(name, '2.0.0') // The Host has already replaced the cached default.
    },
  })
  const view = (await call('catalog', { itemKeys: true })).value
  const host = view.sourceStatus.find(s => s.kind === 'host-market')
  const input = { key: 'n:demo', spec: 'demo@1.0.0', sourceId: host.id }
  const reject = async (fields, code) => assert.equal((await call('job/start', { ...input, ...fields })).error?.code, 'autofit/' + code)
  await reject({}, 'untrusted-source')
  await call('sources/set', { id: host.id, trust: 'trusted' })
  assert.deepEqual((await call('catalog')).value.items.map(i => i.name), ['demo'])
  await reject({ sourceId: null }, 'invalid-source')
  await reject({ key: 'n:other' }, 'stale-offer')
  await reject({ spec: 'something-else@1.0.0' }, 'stale-offer')
  await reject({ key: 'n:broken', spec: 'broken@1.0.0' }, 'incompatible-offer')
  assert.deepEqual(entryCalls, [])
  await reject({}, 'stale-offer')
  assert.deepEqual(entryCalls, [[HTTP, 'demo']])
  assert.equal((await call('catalog', { itemKeys: true })).value.items[0].stale, true)
  assert.equal((await call('catalog')).value.total, 0, 'legacy clients cannot start a stale install')
  broken = true
  const refreshed = await call('sources/refresh', { id: host.id })
  assert.equal(refreshed.value.sources.find(s => s.id === host.id).state, 'stale')
  await reject({}, 'stale-offer')
  await call('sources/set', { id: host.id, enabled: false })
  await reject({}, 'inactive-source')
  assert.deepEqual((await call('job/list')).value, [])
  assert.deepEqual(fetches, [])
})

test('a targeted refresh does not wake any other source, and disabled markets stay silent', async t => {
  const calls = []
  const { call, fetches } = await harness(t, {
    listIndexes: () => [{ url: HTTP }, { url: GIT }],
    search(url, query) { calls.push([url, query.refresh]); return page(url, [listed('demo')]) },
  })
  const { id } = (await call('sources/list')).value.sources.find(s => s.url === GIT)
  await call('sources/refresh', { id })
  await call('sources/set', { id, enabled: false })
  const result = await call('sources/refresh', { id })
  assert.equal(result.value.sources.find(s => s.id === id).state, 'disabled')
  assert.deepEqual(calls, [[GIT, true]])
  assert.deepEqual(fetches, [])
})

test('an HTTP source rejected by DSH never falls through to direct HTTP or a previous trusted mirror', async t => {
  const { call, fetches } = await harness(t, {
    listIndexes: () => [{ url: HTTP }],
    search() { throw Object.assign(new Error('service rejected this URL'), { code: 'plugin-market/invalid-index' }) },
  })
  const { status, error } = await call('catalog', { itemKeys: true })
  assert.equal(status, 502)
  assert.equal(error.details.sourceStatus.find(s => s.kind === 'host-market').error.code, 'plugin-market/invalid-index')
  assert.deepEqual(fetches, [])
})

test('a trusted alternative offer is allowed only for the exact spec and active snapshot', async () => {
  const input = { sourceId: source.id, key: 'n:demo', spec: 'demo@1.0.0' }
  const offers = [{ sourceId: 'other', install: { spec: 'demo@2.0.0' } }, { sourceId: source.id, install: { spec: input.spec } }]
  const merged = { index: { items: [{ name: 'demo', key: input.key, offers }] }, generations: new Map([[source.id, 1]]) }
  const states = new Map([[source.id, { at: 1, meta: { state: 'ok' }, gen: 1 }]])
  assert.equal(offerGate(input, [source], merged, states, 10).ok, true)
  const archive = { ...input, spec: 'https://github.com/x/demo/releases/download/v1.0.0/demo-1.0.0.tgz' }
  offers.push({ sourceId: source.id, version: '1.0.0', install: { kind: 'tarball', spec: archive.spec } })
  assert.deepEqual(offerGate(archive, [source], merged, states, 10).expected, { name: 'demo', version: '1.0.0' })
  assert.equal(offerGate(input, [source], merged, states, 1e10).ok, false)
  assert.equal(offerGate({ ...input, spec: 'demo@2.0.0' }, [source], merged, states, 10).ok, false)
  assert.equal(await hostOfferMatches(source, { entry: () => listed('demo') }, 'demo', input.spec), true)
  assert.equal(await hostOfferMatches(source, { entry: () => listed('demo', '1.0.0', false) }, 'demo', input.spec), false)
})

// Import a separate Host instance whose pnpm/DSH entry points cannot execute, even on a successful job.
async function offlineHost(registerHooks, scenario = 'intent-test') {
  const entry = new URL('../bundle/index.js?' + scenario, import.meta.url).href
  const stubs = new Map([
    ['../lib/probe/index.js', 'export function probe(){ throw new Error("Unexpected probe") }'],
    ['../lib/autofix/index.js', `
      export const autofix = () => { throw new Error("Unexpected fix") }
      export const testedSpec = () => null
      export const autofitPipeline = async (spec, opts) => {
        opts.onEvent({ type: "offline-trial", spec, expected: opts.probe.expected })
        return { outcome: "pass", install: spec, needsApproval: opts.probe.allowBuilds }
      }
    `],
  ])
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL !== entry || !stubs.has(specifier)) return next(specifier, context)
      const url = 'data:text/javascript,' + encodeURIComponent(stubs.get(specifier))
      stubs.delete(specifier)
      return { url, shortCircuit: true }
    },
  })
  try {
    const host = await import(entry)
    assert.equal(stubs.size, 0)
    return host.apply
  } finally { hooks.deregister() }
}

test('market hand-offs use one exact, current, trusted, compatible offer and never grant build permissions', async t => {
  const { registerHooks } = await import('node:module')
  if (!registerHooks) return t.skip('Node 22.15+ required for synchronous offline module hooks')
  const preset = presetById('dsh-works')
  const mint = spec => formatMarketIntent(preset.id, spec)
  const intent = mint('demo@1.0.0')
  const commit = 'a'.repeat(40)
  const gitSpec = 'git+https://github.com/team/plugin.git#' + commit
  const shared = name => ({ name, defaultVersion: '1.0.0', versions: [{
    version: '1.0.0', source: { type: 'git', url: 'https://github.com/team/plugin.git', commit },
    install: { spec: gitSpec }, compatibility: { compatible: true },
  }] })
  let searches = 0
  const entries = []
  const { call, fetches } = await harness(t, {
    listIndexes: () => [{ url: preset.url }, { url: HTTP }],
    search(url) {
      searches++
      return page(url, url === HTTP ? [listed('other')] :
        [listed('demo'), listed('broken', '1.0.0', false), shared('first'), shared('second')])
    },
    entry(url, name) { entries.push([url, name]); return listed(name) },
  }, await offlineHost(registerHooks))
  const start = (spec = intent, fields = {}) => call('job/start', { spec, ...fields })
  for (const route of ['check', 'fix']) {
    assert.equal((await call(route, { spec: intent })).error.code, 'autofit/invalid-intent')
    assert.equal((await call(route, { spec: '\ndemo@1.0.0' })).error.code, 'autofit/invalid-spec')
  }
  for (const spec of ['autofit:', 'AUTOFIT:v1:bad', ' ' + intent, intent + '%00', intent.replace('%40', '@')])
    assert.equal((await start(spec)).error.code, 'autofit/invalid-intent')
  assert.equal((await start(intent + '\u0000')).error.code, 'autofit/invalid-spec')
  for (const fields of [{ key: 'n:demo' }, { sourceId: null }, { registry: null }, { allowBuilds: ['x'] }, { allowBuilds: null }])
    assert.equal((await start(intent, fields)).error.code, 'autofit/invalid-intent')
  assert.equal((await start(formatMarketIntent('dshdesk', 'demo@1.0.0'))).error.code, 'autofit/unknown-source')
  assert.equal((await start()).error.code, 'autofit/stale-offer')
  assert.equal(searches, 0)
  const catalog = await call('catalog', { itemKeys: true })
  const sourceId = catalog.value.sourceStatus.find(s => s.url === preset.url).id
  assert.equal(catalog.value.items.filter(item => item.spec === gitSpec).length, 2)
  assert.equal((await start()).error.code, 'autofit/untrusted-source')
  await call('sources/set', { id: sourceId, trust: 'trusted' })
  assert.equal((await start(mint('other@1.0.0'))).error.code, 'autofit/stale-offer')
  assert.equal((await start(mint('demo@2.0.0'))).error.code, 'autofit/stale-offer')
  assert.equal((await start(mint('broken@1.0.0'))).error.code, 'autofit/incompatible-offer')
  assert.equal((await start(mint(gitSpec))).error.code, 'autofit/stale-offer')
  assert.deepEqual(entries, [])
  assert.deepEqual((await call('job/list')).value, [])

  const { value: job } = await start(intent, { allowBuilds: [] })
  assert.equal(job.sourceId, sourceId)
  assert.equal(job.key, 'n:demo')
  assert.equal(job.spec, 'demo@1.0.0')
  await new Promise(resolve => setImmediate(resolve))
  const polled = (await call('job/poll', { id: job.id })).value
  assert.equal(polled.status, 'ready')
  assert.equal(polled.result.install, 'demo@1.0.0')
  assert.deepEqual(polled.result.needsApproval, [])
  assert.deepEqual(entries, [[preset.url, 'demo']])
  await call('sources/set', { id: sourceId, enabled: false })
  assert.equal((await start()).error.code, 'autofit/inactive-source')
  assert.equal((await call('job/claim', { id: job.id })).value.claimed, false)
  assert.equal(searches, 2)
  assert.deepEqual(fetches, [])
})

test('native public npm offers pin the trial and claim to one verified tarball, including scoped packages', async t => {
  const { registerHooks } = await import('node:module')
  if (!registerHooks) return t.skip('Node 22.15+ required for synchronous offline module hooks')
  const registry = 'https://registry.npmjs.org/'
  const version = '1.2.3'
  const metadata = name => registry + encodeURIComponent(name) + '/' + version
  const tarball = name => registry + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz'
  function entry(name) {
    const result = listed(name, version)
    const pin = result.versions[0]
    if (name !== 'install-only') pin.source.registry = registry
    if (name !== 'source-only') pin.install.registry = registry
    if (name === 'wrong-registry') pin.install.registry = 'https://mirror.example/'
    return result
  }
  const invalid = ['bad-name', 'bad-version', 'wrong-path', 'foreign-host', 'extra-query', 'redirect']
  const allowed = ['demo', '@scope/tool', ...invalid]
  const entries = [...allowed, 'source-only', 'install-only', 'wrong-registry'].map(entry)
  let removed = false
  const { call, fetches } = await harness(t, {
    listIndexes: () => [{ url: HTTP }],
    search: url => page(url, removed ? allowed.map(name => listed(name, version)) : entries),
    entry: (url, name) => removed ? listed(name, version) : entry(name),
  }, await offlineHost(registerHooks, 'pinned-registry-test'), (url, init) => {
    const name = allowed.find(n => metadata(n) === url)
    if (!name || !['manual', 'error'].includes(init.redirect)) throw Error('Unexpected registry request')
    const doc = { name, version, dist: { tarball: tarball(name) } }
    if (name === 'bad-name') doc.name = 'another'
    if (name === 'bad-version') doc.version = '1.2.4'
    if (name === 'wrong-path') doc.dist.tarball = tarball('another')
    if (name === 'foreign-host') doc.dist.tarball = tarball(name).replace(registry, 'https://mirror.example/')
    if (name === 'extra-query') doc.dist.tarball += '?download=1'
    if (name === 'redirect') return Response.redirect('https://mirror.example/')
    return Response.json(doc)
  })
  const catalog = (await call('catalog', { itemKeys: true })).value
  assert.deepEqual(catalog.items.map(i => i.name).sort(), [...allowed].sort())
  const sourceId = catalog.sourceStatus.find(s => s.kind === 'host-market').id
  const start = name => {
    const wire = catalog.items.find(i => i.name === name)
    assert.equal(wire.spec, name + '@' + version)
    assert.deepEqual(wire.install, { kind: 'npm', registry, pinned: true, repairable: false })
    return call('job/start', { key: wire.key, sourceId, spec: wire.spec, registry: wire.install.registry })
  }
  assert.equal((await start('demo')).error.code, 'autofit/untrusted-source')
  assert.deepEqual(fetches, [])
  assert.equal((await call('sources/set', { id: sourceId, trust: 'trusted' })).ok, true)

  const plain = { spec: 'demo@1.2.3', key: 'n:demo', sourceId }
  for (const input of [plain, { ...plain, registry: null }, { ...plain, registry: 'https://example.org/' }]) {
    assert.equal((await call('job/start', input)).error?.code, 'autofit/stale-offer')
  }
  assert.deepEqual(fetches, [])

  async function run(name) {
    const response = await start(name)
    assert.equal(response.value?.registry, registry)
    assert.equal(response.ok, true, name)
    const { id } = response.value
    await new Promise(resolve => setImmediate(resolve))
    const { value: job } = await call('job/poll', { id })
    assert.equal(fetches.at(-1), metadata(name))
    return { job, trial: job.events.find(e => e.type === 'offline-trial') }
  }
  let pending
  for (const name of ['demo', '@scope/tool']) {
    const { job, trial } = await run(name)
    assert.equal(job.status, 'ready', job.result?.reason)
    assert.equal(trial.spec, tarball(name))
    assert.deepEqual(trial.expected, { name, version })
    assert.equal(job.result.install, tarball(name))
    if (name === 'demo') {
      const result = (await call('job/claim', { id: job.id })).value
      assert.equal(result.claimed, true)
      assert.equal(result.job.result.install, tarball(name))
    } else pending = job.id
  }
  for (const name of invalid) {
    const { job, trial } = await run(name)
    assert.equal(job.status, 'failed', name)
    assert.equal(trial, undefined, name)
    assert.equal((await call('job/claim', { id: job.id })).value.claimed, false)
  }
  // The visible name@version stays identical, but the live market no longer specifies public npm.
  removed = true
  const rejected = (await call('job/claim', { id: pending })).value
  assert.equal(rejected.claimed, false)
  assert.equal(rejected.job.status, 'failed')
  await call('sources/refresh', { id: sourceId })
  const next = (await call('catalog', { itemKeys: true })).value
  const demo = next.items.find(i => i.name === 'demo')
  assert.equal(demo.spec, plain.spec)
  assert.equal(demo.install.registry, undefined)
  assert.equal((await start('demo')).error?.code, 'autofit/stale-offer')
  assert.equal((await call('job/start', plain)).ok, true)
  assert.deepEqual(fetches, allowed.map(metadata))
})

test('a stale cancel after another window claims a job preserves its install acknowledgement', async t => {
  const { registerHooks } = await import('node:module')
  if (!registerHooks) return t.skip('Node 22.15+ required for synchronous offline module hooks')
  const { call, fetches } = await harness(t, { listIndexes: () => [] }, await offlineHost(registerHooks, 'stale-cancel'))
  const { id } = (await call('job/start', { spec: 'demo@1.0.0' })).value
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await call('job/claim', { id })).value.claimed, true)

  // The second window still shows the cancel button from its last poll.
  const cancelled = await call('job/cancel', { id })
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.value.status, 'installing')
  const receipt = await call('job/installed', { id, application: 'applied', error: null })
  assert.equal(receipt.status, 200)
  assert.equal(receipt.value.status, 'installed')
  assert.equal((await call('job/poll', { id })).value.installed.application, 'applied')
  assert.deepEqual(fetches, [])
})

test('a trusted release asset hands its catalog identity to the trial', async t => {
  const { registerHooks } = await import('node:module')
  if (!registerHooks) return t.skip('Node 22.15+ required for synchronous offline module hooks')
  const spec = 'https://github.com/team/demo/releases/download/v1.0.0/demo-1.0.0.tgz'
  const doc = { schemaVersion: 2, generatedAt: '2026-12-01', plugins: [{
    name: 'demo', id: 'team/demo', fullName: 'team/demo', type: 'cordis-plugin', sources: [],
    install: { method: 'release', commands: ['dsh plugin add ' + spec], risky: false },
  }] }
  const { call } = await harness(t, { listIndexes: () => [] }, await offlineHost(registerHooks, 'asset-test'), () => Response.json(doc))
  await call('sources/set', { add: { url: HTTP, trust: 'trusted' } })
  const catalog = await call('catalog', { itemKeys: true })
  const [item] = catalog.value.items
  assert.equal(item.spec, spec)
  const start = await call('job/start', { key: item.key, sourceId: item.chosenSource, spec })
  assert.equal(start.ok, true, start.error?.message)
  await new Promise(resolve => setImmediate(resolve))
  const { value } = await call('job/poll', { id: start.value.id })
  const trial = value.events.find(e => e.type === 'offline-trial')
  assert.deepEqual(trial?.expected, { name: 'demo', version: '1.0.0' })
})
