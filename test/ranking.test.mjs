import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { presetStatus } from '../lib/sources/presets.js'
import { rankedPresets } from '../lib/sources/ranking.js'

test('offline presets show ten distinct markets, including sampled formats', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'market-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { presets, starsAsOf } = await rankedPresets(presetStatus([]), dir, { fetch: () => assert.fail() })
  assert.match(starsAsOf, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(presets.filter(p => p.rank).length, 10)
  assert.equal(new Set(presets.slice(0, 10).map(p => p.repo)).size, 10)
  assert.ok(presets.slice(0, 10).every((p, i) => p.rank === i + 1 && p.stars >= presets[i+1].stars))
  assert.ok(presets.every(p => p.repo ? Number.isInteger(p.stars) : p.rank === null))
})

test('star refresh only reads preset repos, coalesces, caches and preserves complete rankings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'market-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const status = presetStatus([])
  const repos = new Set(status.map(p => p.repo).filter(Boolean))
  const winner = 'whoishuhu/dsh-plugin-index'
  const calls = []
  let broken = false
  const options = { refresh: true, now: Date.UTC(2027, 0, 2), fetch: async (url, init) => {
    const repo = url.slice('https://api.github.com/repos/'.length)
    calls.push([url, init.redirect, init.headers.authorization])
    if (broken && repo === winner) return Response.json({ full_name: 'different/name', stargazers_count: 10 })
    await new Promise(resolve => setTimeout(resolve, 2))
    return Response.json({ full_name: repo, stargazers_count: repo === winner ? 50000 : 1 })
  } }
  const run = () => rankedPresets(status, join(dir, 'cache'), options)
  const [first, extra] = await Promise.all([run(), run()])
  assert.equal(first.failed, 0)
  assert.equal(first.presets[0].repo, winner)
  assert.deepEqual(first, extra)
  assert.deepEqual(await run(), first)
  assert.equal(calls.length, repos.size)
  assert.deepEqual(new Set(calls.map(([url]) => url)), new Set([...repos].map(repo => 'https://api.github.com/repos/' + repo)))
  assert.ok(calls.every(([, redirect, auth]) => redirect === 'manual' && auth == null))
  options.now += 86400000
  broken = true
  assert.deepEqual(await run(), { ...first, failed: 1 })
})
