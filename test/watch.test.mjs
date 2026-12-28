import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { installWatcher } from '../lib/watch.js'

const success = { value: { verdict: 'installed', host: { version: '0.3.0-rc.3' } } }
function setup(t, run = async () => success) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'autofit-watch-'))
  const profileDir = path.join(dataDir, 'web')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const calls = []
  const warnings = []
  const make = options => installWatcher({
    profileDir, dataDir, hostVersion: '0.3.0-rc.3',
    run(spec) { calls.push(spec); return run(spec, calls.length) }, warn: s => warnings.push(s), ...options,
  })
  function put(sub, pkg) {
    const dir = path.join(profileDir, sub)
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'package.json')
    if (pkg) writeFileSync(file, JSON.stringify(pkg))
    else rmSync(file, { force: true })
  }
  const deps = dependencies => put('.', { dependencies })
  const set = (version, name = 'p') => put('node_modules/' + name, version && { name, version })
  deps({})
  return { dataDir, profileDir, deps, put, set, calls, warnings, make, watcher: make() }
}

test('first scan is a baseline, unchanged ranges still detect new releases, results are scoped', async t => {
  const { deps, set, calls, watcher, make, put, dataDir } = setup(t)
  deps({ p: '^1' })
  set('1.0.0')
  await watcher.tick()
  await watcher.tick()
  assert.deepEqual(calls, [])
  set('1.1.0')
  await Promise.all([watcher.tick(), watcher.tick(), watcher.tick()])
  assert.deepEqual(calls, ['p@1.1.0'])
  assert.equal((await watcher.status('p', '1.1.0')).version, '1.1.0')
  assert.equal(await watcher.status('p', '1.0.0'), null)
  assert.equal((await make().list()).p.spec, 'p@1.1.0')
  assert.equal(await make({ hostVersion: '0.4.0-rc.1' }).status('p'), null)
  put('../desktop', { dependencies: { p: '^1' } })
  put('../desktop/node_modules/p', { name: 'p', version: '1.1.0' })
  assert.equal(await make({ profileDir: path.join(dataDir, 'desktop') }).status('p'), null)
  deps({ p: '^2' })
  await watcher.tick()
  assert.equal(await watcher.status('p'), null)
  assert.deepEqual(calls, ['p@1.1.0'])
  set('2.0.1')
  await watcher.tick()
  assert.deepEqual(calls, ['p@1.1.0', 'p@2.0.1'])
  deps({})
  assert.deepEqual(await watcher.list(), {})
})

test('busy checks survive missing manifests during replacement, uninstall removes pending work', async t => {
  const { deps, set, calls, watcher } = setup(t, (_, n) => n === 1 ? { busy: true } : success)
  await watcher.tick()
  deps({ p: '*', gone: '*' })
  set('1.0.0')
  set('1.0.0', 'gone')
  await watcher.tick()
  deps({ p: '*' })
  set(null)
  await watcher.tick()
  assert.deepEqual(calls, ['p@1.0.0'])
  set('1.0.0')
  await watcher.tick()
  await watcher.tick()
  assert.deepEqual(calls, ['p@1.0.0', 'p@1.0.0'])
  assert.equal((await watcher.status('p')).verdict, 'installed')
})

test('an old scan finishing during a newer install cannot write or suppress the new result', async t => {
  let release, started
  const waiting = new Promise(r => { started = r })
  const { deps, set, calls, watcher } = setup(t, (_, n) => {
    if (n === 1) return new Promise(r => { release = r; started() })
    return success
  })
  await watcher.tick()
  deps({ p: '*' })
  set('1.0.0')
  const first = watcher.tick()
  await waiting
  set('1.0.1')
  const second = watcher.tick()
  release(success)
  await Promise.all([first, second])
  await watcher.tick()
  assert.deepEqual(calls, ['p@1.0.0', 'p@1.0.1'])
  assert.equal((await watcher.status('p')).version, '1.0.1')
  set('1.0.0')
  assert.equal(await watcher.status('p'), null)
})

test('local paths use the profile as anchor, git, aliases, and other registries are not substituted', async t => {
  const { dataDir, put, deps, set, calls, watcher } = setup(t)
  await watcher.tick()
  const names = { '@x/p': 'link:../project', git: 'github:someone/git', alias: 'npm:other@^1',
    archive: 'https://some.example/p.tgz', ws: 'workspace:*', 'dsh-autofit': '*', '@deepseek-ai/dsh': '*' }
  deps(names)
  for (const n of Object.keys(names)) set('1.0.0', n)
  put('../project', { name: '@x/p', version: '1.0.1' })
  await watcher.tick()
  assert.deepEqual(calls, [])
  put('../project', { name: '@x/p', version: '1.0.0' })
  await watcher.tick()
  assert.deepEqual(calls, [path.join(dataDir, 'project')])
  watcher.stop()
  deps({ p: '*' })
  set('1.0.1')
  await watcher.tick()
  assert.equal(calls.length, 1)
})

test('watcher discards trials of a different runtime or package', async t => {
  const { deps, set, watcher, warnings } = setup(t, (_, n) => ({ value: {
    verdict: 'installed', host: { version: n === 1 ? '0.2.0-rc.2' : '0.3.0-rc.3' },
    L1: { describe: { name: 'q', version: '1.0.0' } },
  } }))
  await watcher.tick()
  deps({ p: '*' })
  set('1.0.0')
  await watcher.tick()
  set('1.0.1')
  await watcher.tick()
  assert.equal(warnings.length, 2)
  assert.deepEqual(await watcher.list(), {})
})

test('an unknown host uses only in-memory checks, never a shared unknown-version cache', async t => {
  const { deps, set, make } = setup(t)
  const anonymous = () => make({ hostVersion: null })
  const watcher = anonymous()
  await watcher.tick()
  deps({ p: '*' })
  set('1.0.0')
  await watcher.tick()
  assert.equal((await watcher.status('p')).version, '1.0.0')
  assert.equal(await anonymous().status('p'), null)
})
