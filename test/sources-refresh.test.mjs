/** All responses and times are injected. Caches only live in disposable directories. */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { isFresh, SOURCE_RETRY_MS } from '../lib/sources/catalog.js'
import { loadSource, loadRadar } from '../lib/sources/store.js'

async function options(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'autofit-catalog-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  return { dataDir, now: () => 1000, delay: async () => {}, fetch: async () => new Response(null, { status: 503 }) }
}

const index = { id: 'test', kind: 'user-index', url: 'https://catalog.invalid/index.json' }
const response = () => Response.json({ format: 1, plugins: [{
  name: 'example',
  versions: [
    { version: '1.0.0', source: { type: 'npm' }, engines: { dsh: '^0.1.0' } },
    { version: '2.0.0', source: { type: 'npm' }, engines: { dsh: '^0.2.0' } },
  ],
}] }, { headers: { etag: '"same-document"' } })

test('failed refresh after changing hosts never serves an offer selected for the previous host', async t => {
  const opts = await options(t)
  const older = { ...opts, hostVersion: '0.1.2' }
  const newer = { ...opts, hostVersion: '0.2.3' }
  const ok = await loadSource(index, { ...older, fetch: response })
  assert.equal(ok.offerings[0].install.spec, 'example@1.0.0')
  const down = await loadSource(index, newer)
  assert.equal(down.meta.state, 'failed')
  assert.equal(down.meta.error.status, 503)
  assert.deepEqual(down.offerings, [])
  // Changing the host must not destroy the old cache either.
  const stale = await loadSource(index, older)
  assert.equal(stale.meta.state, 'stale')
  assert.deepEqual(stale.offerings, ok.offerings)
  const headers = []
  const up = await loadSource(index, { ...newer, fetch: (_url, init) => {
    headers.push(init.headers['if-none-match'])
    return response()
  } })
  assert.deepEqual(headers, [undefined])
  assert.equal(up.offerings[0].install.spec, 'example@2.0.0')
})

test('reusing a source id does not move cached offerings or an overlay to a different URL', async t => {
  const opts = await options(t)
  const changed = 'https://other.invalid/index.json'
  await loadSource(index, { ...opts, fetch: response })
  const source = await loadSource({ ...index, url: changed }, opts)
  assert.equal(source.meta.state, 'failed')
  assert.equal(source.offerings.length, 0)
  const overlay = { id: 'radar', kind: 'radar-overlay', url: index.url }
  const first = await loadRadar(overlay, { ...opts, fetch: () => Response.json({
    schema: 'dsh-radar/v1', plugins: [{ repo: 'org/repo', verdict: 'ok' }],
  }) })
  assert.equal(first.radar.size, 1)
  const failed = await loadRadar({ ...overlay, url: changed }, opts)
  assert.equal(failed.meta.state, 'failed')
  assert.equal(failed.radar.size, 0)
  const fallback = await loadRadar({ ...overlay, urls: [changed, index.url] }, opts)
  assert.equal(fallback.meta.state, 'stale')
  assert.equal(fallback.radar.size, 1)
})

test('conditional requests are scoped to the source kind and the original mirror', async t => {
  const opts = await options(t)
  await loadSource(index, { ...opts, fetch: response })
  const changed = await loadSource({ ...index, kind: 'host-market' }, opts)
  assert.equal(changed.meta.state, 'failed')
  const validators = []
  const source = { ...index, urls: ['https://mirror.invalid/catalog.json', index.url] }
  const valid = await loadSource(source, { ...opts, fetch: (url, init) => {
    validators.push(init.headers['if-none-match'])
    return new Response(null, { status: url === index.url ? 304 : 503 })
  } })
  assert.deepEqual(validators, [undefined, '"same-document"'])
  assert.equal(valid.meta.state, 'ok')
  assert.equal(valid.offerings[0].install.spec, 'example@2.0.0')
})

const npm = { id: 'npm', kind: 'npm-search', search: { size: 1, max: 2 } }
const pages = complete => url => {
  const second = new URL(url).searchParams.get('from') === '1'
  if (second && !complete) return new Response(null, { status: 503 })
  return Response.json({ total: 2, objects: [{ package: {
    name: second ? 'beta' : 'alpha', version: complete ? '1.0.0' : '2.0.0',
  } }] })
}

test('a failed npm page retains the complete cached catalog and retries early', async t => {
  const opts = await options(t)
  const full = await loadSource(npm, { ...opts, fetch: pages(true) })
  assert.equal(full.offerings.length, 2)
  const interrupted = await loadSource(npm, { ...opts, fetch: pages(false), now: () => 2000 })
  assert.equal(interrupted.meta.state, 'stale')
  assert.equal(interrupted.meta.error.status, 503)
  assert.equal(interrupted.meta.okAt, 1000)
  assert.deepEqual(interrupted.offerings, full.offerings)
  assert.equal(isFresh({ at: 2000, meta: interrupted.meta }, 2000 + SOURCE_RETRY_MS), false)
  assert.deepEqual((await loadSource(npm, opts)).offerings, full.offerings)
  const another = await loadSource({ ...npm, search: { ...npm.search, text: 'other' } }, opts)
  assert.equal(another.meta.state, 'failed')
  const smaller = await loadSource({ ...npm, search: { ...npm.search, max: 1 } }, opts)
  assert.equal(smaller.meta.state, 'failed')
})

test('partial npm results without a cache remain visible for one retry interval only', async t => {
  const opts = await options(t)
  const r = await loadSource(npm, { ...opts, fetch: pages(false) })
  assert.equal(r.offerings.length, 1)
  assert.match(r.meta.warning, /stopped after 1 pages/)
  assert.equal(isFresh({ at: 1000, meta: r.meta }, 1000 + SOURCE_RETRY_MS - 1), true)
  assert.equal(isFresh({ at: 1000, meta: r.meta }, 1000 + SOURCE_RETRY_MS), false)
  assert.equal((await loadSource(npm, opts)).meta.state, 'failed', 'partial responses must not enter the cache')
})
