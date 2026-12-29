import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply } from '../bundle/index.js'
import { loadSource, saveSourceConfig, loadSourceConfig, applySourceChange } from '../lib/sources/store.js'

const doc = (name, tag = name) => Response.json({ format: 1, plugins: [
  { name, versions: [{ version: '1.0.0', source: { type: 'npm' } }] },
] }, { headers: { etag: '"' + tag + '"' } })
const progressive = { itemKeys: true, progressive: true, limit: 1 }

async function setup(t, size) {
  const home = mkdtempSync(path.join(tmpdir(), 'autofit-progress-'))
  const dir = path.join(home, 'autofit')
  const initial = globalThis.fetch
  t.after(() => { globalThis.fetch = initial; rmSync(home, { recursive: true, force: true }) })
  let sources = (await loadSourceConfig(dir)).map(s => ({ ...s, enabled: false }))
  for (let i = 0; i < size; i++) {
    sources = applySourceChange(sources, { add: { url: 'https://feed.test/' + i, trust: 'trusted' } }).sources
  }
  await saveSourceConfig(dir, sources)
  const routes = new Map()
  const installAnchor = path.join(home, 'package.json')
  mkdirSync(path.join(home, 'lib'))
  writeFileSync(installAnchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.3' }))
  writeFileSync(path.join(home, 'lib', 'bin.js'), 'throw Error("Unexpected trial")')
  apply({
    get: k => k === 'profileContext' ? { home, installAnchor } : undefined,
    effect: (fn, label) => { if (!String(label).includes('install watcher')) fn() },
    connection: { fetch: { register: route => routes.set(route.path, route) } },
  })
  async function call(route, body = {}) {
    const key = '/api/autofit/' + route
    const res = await routes.get(key).fetch(new Request('http://host' + key, { method: 'POST', body: JSON.stringify(body) }))
    return res.json()
  }
  return { dir, call, sources: sources.filter(s => s.kind === 'user-index') }
}

test('slow markets share three slots, show available items, then reset stale pagination without reloading', async t => {
  const { call, sources } = await setup(t, 7)
  const requests = []
  let active = 0, peak = 0, release
  const gate = new Promise(resolve => { release = resolve })
  t.after(release)
  globalThis.fetch = async url => {
    requests.push(url)
    peak = Math.max(++active, peak)
    if (!url.endsWith('/0')) await gate
    active--
    return doc(url.endsWith('/0') ? 'zebra' : 'p-' + url.split('/').at(-1))
  }
  const [a, b] = await Promise.all([call('catalog', progressive), call('catalog', progressive)])
  assert.equal(a.value.pending, 6)
  assert.equal(a.value.items[0].name, 'zebra')
  assert.equal(a.value.revision, b.value.revision)
  assert.equal(requests.length, 4)
  const dropped = sources.find(s => s.urls[0].endsWith('/6'))
  assert.equal((await call('sources/set', { remove: dropped.id })).ok, true)
  release()
  const complete = await call('catalog', { itemKeys: true })
  assert.equal(complete.value.total, 6)
  assert.equal(peak, 3)
  assert.equal(requests.length, 6)
  assert.equal(requests.includes(dropped.urls[0]), false)
  const outdated = await call('catalog', { ...progressive, offset: 1, revision: a.value.revision })
  assert.equal(outdated.value.offset, 0)
  assert.notEqual(outdated.value.revision, a.value.revision)
  const next = await call('catalog', { ...progressive, offset: 1, revision: outdated.value.revision })
  assert.equal(next.value.offset, 1)
  assert.equal(next.value.pending, 0)
  assert.notEqual(next.value.items[0].name, outdated.value.items[0].name)
  assert.equal(new Set(requests).size, requests.length)
})

test('cold cached offers remain browse-only until validation, a fresh 304 reuses the same revision', async t => {
  const { call, dir, sources: [market] } = await setup(t, 1)
  let release, validator
  const gate = new Promise(resolve => { release = resolve })
  t.after(release)
  const cached = await loadSource(market, { dataDir: dir, hostVersion: '0.3.0-rc.3', fetch: () => doc('cached') })
  assert.equal(cached.meta.state, 'ok')
  globalThis.fetch = async (_, options) => {
    validator = options.headers['if-none-match']
    await gate
    return new Response(null, { status: 304 })
  }
  const { value: first } = await call('catalog', progressive)
  assert.equal(validator, '"cached"')
  assert.equal(first.items[0].stale, true)
  const { key, spec, chosenSource } = first.items[0]
  assert.equal((await call('job/start', { key, spec, sourceId: chosenSource })).error.code, 'autofit/stale-offer')
  release()
  const { value: ready } = await call('catalog', progressive)
  assert.equal(ready.pending, 0)
  assert.equal(ready.revision, first.revision)
  assert.equal(ready.items[0].stale, undefined)
})
