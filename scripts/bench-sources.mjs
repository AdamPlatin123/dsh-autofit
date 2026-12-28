/**
 * Offline catalog benchmark. Run on each revision with the same Node and machine:
 *   node --expose-gc scripts/bench-sources.mjs [items=60000] [rounds=5]
 * Generated input only. Timings exclude fixture creation, warmup and explicit GC.
 */
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { buildIndex, mergeCatalog, queryCatalog } from '../lib/sources/merge.js'

const size = Number(process.argv[2] ?? 60000)
const rounds = Number(process.argv[3] ?? 5)
if (!Number.isSafeInteger(size) || size < 4 || size % 4 || !Number.isSafeInteger(rounds) || rounds < 1) {
  throw new Error('Expected a positive item count divisible by 4 and a positive round count.')
}

// Three overlapping catalogs, plus a default-branch feed already covered by pinned offers.
const radar = new Map()
const sources = ['index', 'market', 'community', 'heads'].map((id, rank) => {
  const offerings = Array.from({ length: size / 2 }, (_, k) => {
    const i = rank === 3 ? 2 * k : k + rank * size / 4
    const tag = i % 5 === 0 ? 'memory' : 'editor'
    const name = `dsh-${tag}-${i}`
    const repo = `team-${i % 101}/${name}`
    const version = `1.0.${rank}`
    radar.set(repo, { verdict: ['ok', 'incompatible', 'pending'][i % 3], stars: (i * 7919) % 1001 })
    return {
      name, repo, version, category: `category-${i % 13}`, publishedAt: i % 7 ? (i * 313) % 5000 : null,
      description: { zh: '插件目录测试', en: `Plugin for workspaces in group-${i % 97}` },
      keywords: ['dsh', tag],
      install: rank === 3 ? { kind: 'github-head', spec: `github:${repo}` } : { kind: 'npm', spec: `${name}@${version}` },
    }
  })
  return { id, trust: rank === 0 ? 'builtin' : 'browse', offerings }
})

function measure(name, fn, count = 1) {
  let result
  const samples = []
  for (let i = 0; i <= rounds; i++) {
    result = null
    global.gc?.()
    const start = performance.now()
    for (let j = 0; j < count; j++) result = fn(j)
    if (i) samples.push((performance.now() - start) / count)
  }
  samples.sort((a, b) => a - b)
  console.log(`${name}: ${samples[Math.floor(samples.length / 2)].toFixed(3)} ms/op`)
  return result
}

console.log(`${process.version}, ${size * 2} offers, ${size} items, ${rounds} measured rounds (median)`)
const merged = measure('merge', () => mergeCatalog(sources, { radar }))
assert.equal(merged.items.length, size)
assert.equal(merged.bySource.heads.dropped, size / 2)
const index = measure('buildIndex', () => buildIndex(merged.items))
// A new index identity forces a full scan without timing a second build.
measure('uncached browse', () => queryCatalog({ ...index }, { limit: 30 }), 15)
measure('uncached search', () => queryCatalog({ ...index }, { q: 'memory', limit: 30 }), 15)
const browse = measure('browse pages', j => queryCatalog(index, { offset: j * 30, limit: 30 }), 15)
assert.equal(browse.total, size)
const search = measure('search pages', j => queryCatalog(index, { q: 'memory', offset: j * 30, limit: 30 }), 15)
assert.equal(search.total, Math.ceil(size / 5))
measure('changing query', j => queryCatalog(index, { q: `memory group-${j}`, sort: 'updated' }), 15)
measure('changing filters', j => queryCatalog(index, {
  sources: ['market'], category: `category-${j % 13}`, radar: 'ok', sort: 'name',
}), 15)
