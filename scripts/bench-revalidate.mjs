// Offline comparison of conditional refreshes. Copy this file to the same path on each revision.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { loadSource } from '../lib/sources/store.js'

const size = 20000
const rounds = 7
const dataDir = await mkdtemp(path.join(tmpdir(), 'autofit-bench-'))
try {
  const source = { id: 'bench', kind: 'user-index', urls: ['https://index.invalid/plugins.json'] }
  const body = JSON.stringify({
    format: 1, title: 'Fixture',
    plugins: Array.from({ length: size }, (_, i) => ({
      name: `dsh-example-${i}`, title: `Plugin ${i}`, description: 'Offline benchmark',
      versions: [{ version: '1.2.3', source: { type: 'npm' }, publishTimestamp: 1700000000 + i }],
    })),
  })
  let requests = 0
  const headers = { etag: '"bench"' }
  async function fetch(url, init) {
    assert.equal(url, source.urls[0])
    if (++requests === 1) return new Response(body, { headers })
    assert.equal(init.headers['if-none-match'], headers.etag)
    return new Response(null, { status: 304, headers })
  }
  let previous
  const samples = []
  for (let i = -3; i < rounds; i++) {
    global.gc?.()
    const start = performance.now()
    const next = await loadSource(source, { dataDir, previous, fetch, hostVersion: '0.3.0-rc.3' })
    if (i >= 0) samples.push(performance.now() - start)
    assert.equal(next.meta.state, 'ok', JSON.stringify(next.meta.error))
    assert.equal(next.offerings.length, size)
    previous = { ...source, ...next }
  }
  assert.equal(requests, rounds + 3)
  const median = samples.sort((a, b) => a - b)[Math.floor(rounds / 2)]
  console.log(`${process.version}, ${size} offers, HTTP 304, ${rounds} offline rounds, median ${median.toFixed(3)} ms/op`)
} finally {
  await rm(dataDir, { recursive: true, force: true })
}
