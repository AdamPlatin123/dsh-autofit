import test from 'node:test'
import assert from 'node:assert/strict'
import { claimInstall, expireClaim } from '../lib/jobs.js'

const create = status => ({ controller: new AbortController(), status, result: { install: 'demo@1.2.0' }, events: [] })

test('only one browser gets to install, including a reviewed job', () => {
  for (const status of ['ready', 'review']) {
    const job = create(status)
    if (status === 'review') {
      for (const bad of [false, null, 'yes', 1]) assert.equal(claimInstall(job, bad), false)
    }
    const results = Array.from({ length: 6 }, () => claimInstall(job, status === 'review', 0))
    assert.equal(results.filter(Boolean).length, 1)
    assert.equal(job.status, 'installing')
    expireClaim(job, 600_000)
    assert.equal(job.status, 'installing')
    expireClaim(job, 900_000)
    assert.equal(job.status, 'failed')
    assert.match(job.installed.error, /not confirmed/)
    assert.equal(claimInstall(job, true), false)
    expireClaim(job, 2_000_000)
    assert.equal(job.events.length, 1)
  }
})

test('invalid, cancelled or completed jobs cannot be claimed', () => {
  for (const status of ['running', 'failed', 'cancelled', 'installed', 'queued'])
    assert.equal(claimInstall(create(status), true), false)
  const a = create('ready')
  a.controller.abort()
  assert.equal(claimInstall(a, true), false)
  const b = create('ready')
  b.result = null
  assert.equal(claimInstall(b, true), false)
})
