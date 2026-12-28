import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compatibility, contractFor, profileCompatibility } from '../lib/compat.js'

const node = '24.24.0'
const earlier = '0.1.7-rc.1'
const later = '0.2.1-alpha.4'
const modern = '0.4.0-rc.1'
const check = (manifest, targets = [earlier, later, modern]) => compatibility(manifest, { targets, node }).rows.map(r => r.status)
const peer = v => ({ peerDependencies: { '@deepseek-ai/dsh-runtime': v, unrelated: '>=100' } })

test('snapshot preserves the actual boundaries and is not extrapolated to arbitrary versions', () => {
  const { rows } = compatibility({}, { node })
  assert.ok(rows.length >= 56)
  assert.equal(new Set(rows.map(r => r.version)).size, rows.length)
  assert.equal(rows.filter(r => r.version === earlier).length, 1)
  assert.equal(contractFor('0.1.3-alpha.2').main, true)
  assert.equal(contractFor('0.1.6-alpha.2').entry, 'plugins.bundle.config')
  assert.equal(contractFor('0.1.7-alpha.1').detail, true)
  assert.equal(contractFor('0.2.1-alpha.1').add, true)
  assert.equal(contractFor('0.2.1-alpha.3').gate, 'peers')
  assert.equal(contractFor(later).entry, 'plugins.tab')
  assert.equal(contractFor('0.2.1-alpha.3').market, false)
  assert.equal(contractFor(later).market, true)
  assert.ok(rows.every(row => /^[a-f0-9]{40}$/.test(row.revision)))
  assert.equal(contractFor('1.50.0'), null)
  assert.deepEqual(check({}, ['0.1.0-rc.7', earlier, '1.50.0']), ['unknown', 'undeclared', 'unknown'])
})

test('engines takes precedence only on the new gate, prereleases participate', () => {
  const m = { ...peer('>=8'), engines: { dsh: '>=0.1.7' } }
  assert.deepEqual(check(m), ['gate-mismatch', 'range-match', 'range-match'])
  assert.deepEqual(check({ ...peer('*'), engines: { dsh: '>=8' } }), ['declared-mismatch', 'gate-mismatch', 'gate-mismatch'])
  assert.deepEqual(check(peer('workspace:^')), Array(3).fill('range-match'))
  assert.deepEqual(check({ engines: { dsh: 'workspace:*' } }), ['declared-mismatch', 'gate-mismatch', 'gate-mismatch'])
  assert.deepEqual(check({ engines: { dsh: ' ' } }, [later]), ['gate-mismatch'])
  assert.deepEqual(check({ engines: { dsh: '*' } }, ['9.9.9']), ['unknown'])
})

test('checks both DSH and plugin Node requirements, including early import.meta.main', () => {
  const status = (target, node) => compatibility({}, { targets: [target], node }).rows[0].status
  assert.equal(status('0.1.3-alpha.2', '22.17.0'), 'node-mismatch')
  assert.equal(status('0.1.3-alpha.2', '22.18.0'), 'unknown')
  assert.equal(status('0.1.3-alpha.2', '23.9.0'), 'node-mismatch')
  assert.equal(status(modern, '24.22.2'), 'node-mismatch')
  assert.equal(status(modern, '24.22.3'), 'undeclared')
  assert.equal(status(modern, '25.0.0'), 'node-mismatch')
  assert.equal(status(modern, '26.13.1'), 'undeclared')
  assert.deepEqual(check({ engines: { node: '>=25' } }), Array(3).fill('node-mismatch'))
  assert.throws(() => compatibility({ peerDependencies: [] }), /peerDependencies/)
  assert.throws(() => compatibility({ engines: null }), /engines/)
  assert.throws(() => compatibility({}, { targets: ['latest'] }), /exact/)
})

test('offline profile reports new conflicts separately and never imports plugin code', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'autofit-read-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  function put(sub, pkg) {
    mkdirSync(path.join(dir, sub), { recursive: true })
    writeFileSync(path.join(dir, sub, 'package.json'), JSON.stringify(pkg))
  }
  put('.', { dependencies: { '@a/b': '^1', absent: '*', '../escape': '*', alias: 'npm:a' } })
  put('node_modules/@a/b', { name: '@a/b', version: '1.0.0', type: 'module', dsh: { bundle: {} }, ...peer('<0.4.0-0') })
  writeFileSync(path.join(dir, 'node_modules/@a/b/index.js'), 'throw new Error("must never be executed")')
  put('node_modules/alias', { name: 'a', version: '1.0.0' })
  const r = profileCompatibility(dir, { targets: [earlier, modern], node })
  assert.deepEqual(r.targets[0].blocked, [])
  assert.deepEqual(r.targets[1].newlyBlocked, ['@a/b'])
  assert.deepEqual(r.unresolved.map(x => x.reason), ['invalid-name', 'missing', 'identity'])
  const cli = fileURLToPath(new URL('../bin/dsh-autofit.js', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [cli, 'compat', ...args, '--node', node, '--json'], { encoding: 'utf8' })
  const result = run('--profile', dir, '--dsh', earlier + ',' + modern)
  assert.equal(result.status, 2)
  assert.deepEqual(JSON.parse(result.stdout), r)
  assert.equal(run('--profile', dir, '--dsh', earlier).status, 3)
  assert.equal(run(path.join(dir, 'node_modules/@a/b'), '--dsh', earlier).status, 0)
  assert.equal(run(dir, '--dsh', 'latest').status, 64)
  assert.equal(run('--profile', dir, 'extra').status, 64)
})
