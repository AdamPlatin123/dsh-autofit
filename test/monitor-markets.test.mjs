import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { monitorMarkets, renderSummary } from '../scripts/monitor-markets.mjs'
import { PRESETS } from '../lib/sources/presets.js'

const preset = i => ({ id: `preset-${i}`, repo: `org/market-${i}`, url: `https://markets.example/${i}`, format: 'format1' })
const github = url => url.startsWith('https://api.github.com/repos/')
const stars = (n, etag = '"repo"') => Response.json({ stargazers_count: n, private: false }, { headers: { etag } })
const plugin = (name, version = '1.0.0', publishTimestamp = 101) =>
  ({ name, description: 'private description', versions: [{ version, publishTimestamp, source: { type: 'npm' } }] })
const index = (...plugins) => Response.json({ format: 1, plugins }, { headers: { etag: '"catalog"' } })
const one = { presets: [preset(1)], asOf: '2026-01-01', limit: 1 }
const numbered = n => Array.from({ length: n }, (_, i) => plugin('plugin-' + i))

test('stars-only resolves public GitHub presets once and never requests an index', async () => {
  const calls = []
  const result = await monitorMarkets({
    ...one, starsOnly: true, presets: [preset(1), { ...preset(1), repo: 'ORG/market-1' }, { repo: null }, preset(2)],
    fetch: async url => { calls.push(url); return stars(url.endsWith('1') ? 7 : 0) },
  })
  assert.deepEqual(calls, ['https://api.github.com/repos/org/market-1', 'https://api.github.com/repos/org/market-2'])
  assert.deepEqual(result.snapshot, { asOf: one.asOf, stars: { 'org/market-1': 7, 'org/market-2': 0 } })
  assert.equal(result.ok, true)
  assert.equal(result.cache, undefined)
})

test('rank before URL deduplication, cap at ten actual readers, limit concurrency, scope token to GitHub', async () => {
  const presets = Array.from({ length: 12 }, (_, i) => preset(i + 1))
  presets[0].url = preset(12).url + '/#alias'
  const calls = []
  let active = 0, peak = 0
  const result = await monitorMarkets({ presets, token: 'private-token', fetch: async (url, init) => {
    calls.push({ url, init })
    if (github(url)) return stars(Number(url.split('-').at(-1)))
    peak = Math.max(peak, ++active)
    await setImmediate()
    active--
    return index(plugin('first'), plugin('@owner/second', '2.1.0', 105), { name: 'bad' })
  } })
  assert.equal(result.ok, true)
  assert.equal(peak, 2)
  assert.equal(calls.length, 22)
  for (const { url, init } of calls) {
    assert.equal(init.redirect, 'manual')
    assert.equal(init.headers.authorization, github(url) ? 'Bearer private-token' : undefined)
  }
  assert.deepEqual(result.rows.map(r => r.repo), Array.from({ length: 10 }, (_, i) => preset(12 - i).repo))
  assert.equal(result.rows[0].summary.count, 2)
  assert.equal(result.rows[0].summary.skipped, 1)
  assert.match(renderSummary(result), /@owner\/second@2\.1\.0/)
  assert.doesNotMatch(JSON.stringify(result), /private-token|private description|markets\.example|first@|source\.type/)
})

test('a higher ranking duplicate wins and missing coverage fails instead of lowering the denominator', async () => {
  let hits = 0
  const result = await monitorMarkets({
    presets: [preset(1), { ...preset(2), url: preset(1).url + '/#same' }], limit: 2,
    fetch: async url => {
      if (github(url)) return stars(url.endsWith('2') ? 20 : 1)
      hits++
      return index(plugin('only'))
    },
  })
  assert.equal(hits, 1)
  assert.equal(result.rows[0].repo, preset(2).repo)
  assert.equal(result.ok, false)
  assert.match(renderSummary(result), /目录正常 1\/2/)
})

test('a cold PR uses the verified count for the same market, never for a replacement URL', async () => {
  const go = PRESETS.find(p => p.id === 'ccch1mneyyy')
  const run = p => monitorMarkets({ presets: [p], limit: 1, asOf: '2026-12-29',
    fetch: async url => github(url) ? stars(1) : index(plugin('one')) })
  const result = await run(go)
  assert.equal(result.ok, false)
  assert.equal(result.rows[0].error, 'coverage-drop')
  assert.equal(result.rows[0].previousCount, 301)
  assert.equal(result.rows[0].delta, -300)
  assert.match(renderSummary(result), /2026-12-28 的实测记录/)
  const other = await run({ ...go, url: 'https://example.com/new-index.json' })
  assert.equal(other.ok, true)
  assert.equal(other.rows[0].delta, null)
})

test('a parser change re-reads content and a large coverage loss cannot poison the next baseline', async () => {
  const tags = []
  const run = (reader, items, previous) => monitorMarkets({ ...one, reader, previous, fetch: async (url, init) => {
    if (github(url)) return stars(20)
    tags.push(init.headers['if-none-match'])
    if (!items) return new Response(null, { status: 304 })
    return Response.json({ format: 1, plugins: items }, { headers: { etag: '"' + reader + '"' } })
  } })
  const first = await run('v1', numbered(60))
  const drop = await run('v2', [...numbered(40), ...numbered(19), { name: 'private-meta' }], first.cache)
  assert.equal(drop.ok, false)
  assert.equal(drop.rows[0].error, 'coverage-drop')
  assert.equal(drop.rows[0].delta, -20)
  assert.equal(drop.rows[0].recovered, false)
  assert.deepEqual(drop.rows[0].summary.skippedBy, { duplicate: 19, 'no-valid-version': 1 })
  assert.deepEqual(Object.values(drop.cache.markets)[0].good, Object.values(first.cache.markets)[0].good)
  assert.match(renderSummary(drop), /上次成功可读 60 条，跳过 0 条。本次可读 40 条，跳过 20 条/)
  assert.match(renderSummary(drop), /跳过原因 .duplicate. × 19、.no-valid-version. × 1/)
  assert.doesNotMatch(renderSummary(drop) + JSON.stringify(drop.cache), /private-meta|private description/)
  const rejected = await run('v2', null, drop.cache)
  assert.equal(rejected.ok, false, 'a 304 without a matching reader is not a recovery')
  const fixed = await run('v2', [...numbered(61), plugin('plugin-0')], rejected.cache)
  assert.equal(fixed.ok, true)
  assert.equal(fixed.rows[0].recovered, true)
  assert.equal(fixed.rows[0].delta, 1)
  const cached = await run('v2', null, fixed.cache)
  assert.equal(cached.ok, true)
  assert.match(renderSummary(cached), /跳过原因 .duplicate. × 1/)
  assert.deepEqual(tags, [undefined, undefined, undefined, undefined, '"v2"'])
})

test('a small catalog or a modest shrink is not treated as a collapse', async () => {
  const run = (n, previous) => monitorMarkets({ ...one, previous, fetch: async url => github(url) ? stars(1) : index(...numbered(n)) })
  for (const [before, after] of [[20, 1], [61, 41]]) {
    const recent = await run(after, (await run(before)).cache)
    assert.equal(recent.ok, true)
    assert.equal(recent.rows[0].delta, after - before)
  }
})

test('all rejected community offers show screening reasons without becoming a successful baseline', async () => {
  const doc = JSON.parse(readFileSync(new URL('./fixtures/sources/community/brade-registry.json', import.meta.url)))
  doc.repos[0].risk_tier = 'risk'
  const result = await monitorMarkets({
    ...one, presets: [{ ...preset(1), format: 'brade-registry' }],
    fetch: async url => github(url) ? stars(1) : Response.json(doc),
  })
  assert.equal(result.ok, false)
  assert.equal(result.rows[0].error, 'empty')
  assert.equal(Object.values(result.cache.markets)[0].good, undefined)
  assert.match(renderSummary(result), /screening-blocked. × 1/)
  assert.doesNotMatch(renderSummary(result), /无日期示例|private|undefined/)
})

test('conditional requests reuse only successful summaries, failures preserve the last good baseline', async () => {
  const initial = await monitorMarkets({ ...one, fetch: async url => github(url) ? stars(123) : index(plugin('one')) })
  const headers = []
  const reuse = await monitorMarkets({
    ...one, previous: initial.cache, asOf: '2026-01-02', fetch: async (url, init) => {
      headers.push(init.headers['if-none-match'])
      return new Response(null, { status: 304 })
    },
  })
  assert.deepEqual(headers, ['"repo"', '"catalog"'])
  assert.equal(reuse.rows[0].delta, 0)
  assert.equal(reuse.rows[0].stars, 123)
  assert.match(renderSummary(reuse), /304 未变/)
  const outage = await monitorMarkets({ ...one, previous: reuse.cache, asOf: '2026-01-03',
    fetch: async url => github(url) ? stars(123) : new Response('secret', { status: 503 }) })
  assert.equal(outage.ok, false)
  assert.equal(outage.rows[0].summary, undefined)
  assert.match(renderSummary(outage), /HTTP 503/)
  const recovered = await monitorMarkets({ ...one, previous: outage.cache, asOf: '2026-01-04',
    fetch: async url => github(url) ? stars(130) : index(plugin('two'), plugin('one')) })
  assert.equal(recovered.rows[0].delta, 1)
  assert.deepEqual(recovered.rows[0].summary.changes, ['two@1.0.0'])
  assert.equal(recovered.rows[0].previous, '2026-01-02')
  assert.match(renderSummary(recovered), /恢复/)
  const updated = await monitorMarkets({ ...one, previous: recovered.cache,
    fetch: async url => github(url) ? stars(130) : index(plugin('one', '1.1.0'), plugin('two')) })
  assert.match(renderSummary(updated), /名称、版本或安装目标有变/)
  assert.deepEqual(updated.rows[0].summary.changes, ['one@1.1.0'])
  assert.match(renderSummary(updated), /one@1\.1\.0/)
  const same = await monitorMarkets({ ...one, previous: updated.cache, fetch: async () => new Response(null, { status: 304 }) })
  assert.deepEqual(same.rows[0].summary.changes, [])
})

test('rank errors, malformed documents, redirects, unsolicited 304s and timeouts cannot become green', async () => {
  const presets = Array.from({ length: 9 }, (_, i) => preset(i + 1))
  const result = await monitorMarkets({ presets, timeoutMs: 40, limit: 6, fetch: async (url, init) => {
    if (github(url)) {
      if (url.endsWith('7')) return Response.json({ private: true, stargazers_count: 500 })
      if (url.endsWith('8')) return Response.json({ stargazers_count: -2 })
      if (url.endsWith('9')) throw new Error('private exception')
      return stars(10)
    }
    if (url.endsWith('1')) return new Response(null, { status: 304 })
    if (url.endsWith('2')) return Response.json({ unknown: 'private payload' })
    if (url.endsWith('3')) return index()
    if (url.endsWith('4')) return Response.redirect('https://other.example/secret')
    if (url.endsWith('5')) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('private timeout'))))
    return index(plugin('valid'))
  } })
  assert.equal(result.ok, false)
  assert.equal(result.healthy, 1)
  assert.equal(result.errors.length, 3)
  assert.deepEqual(result.rows.map(r => r.error), ['HTTP 304', 'format', 'empty', 'HTTP 302', 'timeout', undefined])
  assert.doesNotMatch(JSON.stringify(result) + renderSummary(result), /private|secret|exception/)
})

test('a GitHub outage never invents a ranking or loses the previous index baseline', async () => {
  const initial = await monitorMarkets({ ...one, fetch: async url => github(url) ? stars(50) : index(plugin('one')) })
  const outage = await monitorMarkets({ ...one, previous: initial.cache, fetch: async () => new Response(null, { status: 503 }) })
  assert.equal(outage.ok, false)
  assert.equal(outage.rows.length, 0)
  assert.deepEqual(outage.dropped, [preset(1).repo])
  const recovered = await monitorMarkets({ ...one, previous: outage.cache,
    fetch: async url => github(url) ? stars(52) : index(plugin('one'), plugin('two')) })
  assert.equal(recovered.rows[0].delta, 1)
  assert.deepEqual(recovered.rows[0].summary.changes, ['two@1.0.0'])
  assert.equal(recovered.rows[0].recovered, true)
})

test('leaving the top markets reports one departure and preserves coverage on re-entry', async () => {
  const [a, b] = [preset(1), preset(2)]
  const run = (top, n, previous) => monitorMarkets({
    ...one, presets: [a, b], previous, fetch: async url => {
      if (github(url)) return stars(url.endsWith(top.repo) ? 20 : 10)
      assert.equal(url, top.url)
      return index(...numbered(n))
    },
  })
  const first = await run(a, 60)
  const away = await run(b, 30, first.cache)
  assert.deepEqual(away.dropped, [a.repo])
  const stillAway = await run(b, 30, away.cache)
  assert.deepEqual(stillAway.dropped, [])
  const back = await run(a, 1, stillAway.cache)
  assert.equal(back.rows[0].previousCount, 60)
  assert.equal(back.rows[0].error, 'coverage-drop')
  assert.equal(back.ok, false)
  const unchanged = await run(a, 60, stillAway.cache)
  assert.equal(unchanged.rows[0].recovered, false)
  assert.equal(unchanged.rows[0].delta, 0)
})

test('retain failed markets only for unchanged presets, even when ranking is unavailable', async () => {
  const a = preset(1)
  const first = await monitorMarkets({ ...one, fetch: async url => github(url) ? stars(20) : index(plugin('one')) })
  const missing = (p, previous) => monitorMarkets({ ...one, presets: [p], previous,
    fetch: async () => new Response(null, { status: 503 }) })
  const away = await missing(a, first.cache)
  for (const replacement of [{ ...a, url: a.url + '/' }, { ...a, format: 'shop-pointer' }, { ...a, repo: 'org/new' }]) {
    assert.deepEqual((await missing(replacement, away.cache)).cache.markets, {})
  }
  const stillAway = await missing(a, away.cache)
  assert.deepEqual(stillAway.dropped, [])
  const back = await monitorMarkets({ ...one, previous: stillAway.cache,
    fetch: async url => github(url) ? stars(20) : new Response(null, { status: 304 }) })
  assert.equal(back.rows[0].unchanged, true)
  assert.equal(back.rows[0].recovered, true)
})

test('a real community adapter can be monitored while a changed format is flagged', async () => {
  const body = readFileSync(new URL('./fixtures/sources/community/awesome-plugins.json', import.meta.url))
  const result = await monitorMarkets({
    presets: [{ ...preset(1), format: 'awesome-plugins' }, preset(2)], limit: 2,
    fetch: async url => github(url) ? stars(1) : new Response(body),
  })
  assert.ok(result.rows[0].summary.count > 0)
  assert.equal(result.rows[1].error, 'format-changed')
})

test('shop pointers reuse a verified digest on 304, fetch changed data and reject corrupt replacements', async () => {
  const options = { ...one, presets: [{ ...preset(1), format: 'shop-pointer' }] }
  const doc = JSON.parse(readFileSync(new URL('./fixtures/sources/shop-plugins.json', import.meta.url)))
  let body = JSON.stringify(doc), corrupt = false
  let dataRequests = 0
  const tags = []
  const run = previous => monitorMarkets({ ...options, previous, fetch: async (url, { headers }) => {
    if (github(url)) return stars(13)
    const sha256 = createHash('sha256').update(body).digest('hex')
    const tag = '"' + sha256 + '"'
    if (url === preset(1).url) {
      tags.push(headers['if-none-match'])
      if (tags.at(-1) === tag) return new Response(null, { status: 304 })
      return Response.json({ schemaVersion: 5, plugins: { url: sha256 + '.json', sha256 } }, { headers: { etag: tag } })
    }
    dataRequests++
    assert.equal(headers['if-none-match'], undefined)
    assert.equal(url, 'https://markets.example/' + sha256 + '.json')
    return new Response(corrupt ? '{}' : body)
  } })
  const first = await run()
  assert.equal(first.ok, true)
  const cached = await run(first.cache)
  assert.equal(dataRequests, 1)
  assert.equal(cached.rows[0].unchanged, true)
  doc.plugins.shift()
  body = JSON.stringify(doc)
  const updated = await run(cached.cache)
  assert.equal(tags[1], tags[2])
  assert.equal(updated.rows[0].delta, -1)
  assert.equal(dataRequests, 2)
  corrupt = true
  body += '\n'
  const bad = await run(updated.cache)
  assert.equal(bad.rows[0].error, 'integrity')
})
