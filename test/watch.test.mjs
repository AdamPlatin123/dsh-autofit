import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { installWatcher, installedTrialSummary } from '../lib/watch.js'

const success = { value: { verdict: 'installed', host: { version: '0.3.0-rc.3' } } }
function setup(t, run = async () => success) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'autofit-watch-'))
  const profileDir = path.join(dataDir, 'web')
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  const calls = []
  const warnings = []
  const make = options => installWatcher({
    profileDir, dataDir, hostVersion: '0.3.0-rc.3', env: {},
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

test('installed checks pin the requested profile version and never replace git with a registry request', async t => {
  const { deps, set, watcher } = setup(t)
  deps({ p: '^1' })
  set('1.0.0')
  assert.equal((await watcher.resolveInstalled('p', '1.0.0')).spec, 'p@1.0.0')
  for (const v of ['1.0.1', null, 'latest', '*']) assert.equal(await watcher.resolveInstalled('p', v), null)
  for (const source of ['github:alice/p', 'npm:other@1', 'git+https://example.com/plugin.git', 'workspace:*']) {
    deps({ p: source })
    assert.equal(await watcher.resolveInstalled('p', '1.0.0'), null)
  }
})

test('a new profile registry invalidates a queued directory trial and prior background evidence', async t => {
  const { deps, calls, put, profileDir, set, watcher } = setup(t, (_, n) => n === 1 ? { busy: true } : success)
  const config = path.join(profileDir, '.npmrc')
  const redirect = () => writeFileSync(config, 'registry=https://private.example/\n')
  await watcher.tick()
  deps({ p: 'file:../source' })
  set('1.0.0')
  put('../source', { name: 'p', version: '1.0.0' })
  await watcher.tick()
  assert.equal(calls.length, 1)
  redirect()
  await watcher.tick()
  assert.equal(calls.length, 1)
  assert.equal(await watcher.status('p'), null)
  rmSync(config)
  await watcher.tick()
  assert.equal(calls.length, 2)
  assert.equal((await watcher.status('p')).verdict, 'installed')
  redirect()
  assert.equal(await watcher.status('p'), null)
})

test('manual checks keep verified npm aliases and pinned Git addresses, never background-download them', async t => {
  const { deps, set, put, watcher, calls } = setup(t)
  const commit = 'a'.repeat(40)
  const git = 'git+https://host.example/owner/repo.git#' + commit + '&path:/addons/one'
  const shorthand = 'github:owner/another#' + commit
  await watcher.tick()
  deps({ custom: 'npm:@real/plugin@^2', git, shorthand })
  put('node_modules/custom', { name: '@real/plugin', version: '2.0.1' })
  set('1.0.0', 'git')
  set('1.0.0', 'shorthand')
  await watcher.tick()
  assert.deepEqual(calls, [])
  const alias = await watcher.resolveInstalled('custom', '2.0.1')
  assert.equal(alias.name, '@real/plugin')
  assert.equal(alias.dependencyName, 'custom')
  assert.equal(alias.spec, 'custom@npm:@real/plugin@2.0.1')
  assert.equal((await watcher.resolveInstalled('git', '1.0.0')).spec, git)
  assert.equal((await watcher.resolveInstalled('shorthand', '1.0.0')).spec, shorthand)
  assert.equal(await watcher.resolveInstalled('@real/plugin', '2.0.1'), null)
  deps({ custom: 'npm:@real/plugin@^1' })
  assert.equal(await watcher.resolveInstalled('custom', '2.0.1'), null)
})

test('snapshot uses only a declared dependency, verified installed package name, version and local directory', async t => {
  const { deps, set, put, profileDir, watcher } = setup(t)
  deps({ p: 'github:org/p', 'dsh-autofit': '*', '@deepseek-ai/dsh': '*', alias: 'npm:@deepseek-ai/dsh@*' })
  for (const n of ['p', 'dsh-autofit', '@deepseek-ai/dsh', 'not-declared']) set('1.0.0', n)
  put('node_modules/alias', { name: '@deepseek-ai/dsh', version: '1.0.0' })
  const snap = await watcher.snapshotInstalled('p', '1.0.0')
  // fs.promises.realpath uses native normalization, including expansion of Windows 8.3 temp paths.
  assert.equal(snap.dir, realpathSync.native(path.join(profileDir, 'node_modules/p')))
  assert.equal(snap.origin, 'git')
  assert.equal('spec' in snap, false)
  assert.equal(await watcher.snapshotInstalled('p', '2.0.0'), null)
  assert.equal(await watcher.resolveInstalled('dsh-autofit', '1.0.0'), null)
  assert.equal((await watcher.snapshotInstalled('dsh-autofit', '1.0.0')).origin, 'self')
  for (const name of ['@deepseek-ai/dsh', 'alias', '../p', 'not-declared', null]) {
    assert.equal(await watcher.snapshotInstalled(name, '1.0.0'), null)
  }
  put('node_modules/p', { name: 'p', version: '1.0.0', dsh: { bundle: {} } })
  assert.notEqual((await watcher.snapshotInstalled('p', '1.0.0')).fingerprint, snap.fingerprint)
  put('node_modules/p', { name: 'foreign', version: '1.0.0' })
  assert.equal(await watcher.snapshotInstalled('p', '1.0.0'), null)
})

test('custom registry hints never leak credentials or cause npm substitution', async t => {
  const { deps, set, profileDir, watcher, calls, make, put } = setup(t)
  const mirror = 'https://token:private@registry.example/'
  await watcher.tick()
  deps({ '@team/p': '^1', q: '^1' })
  set('1.0.0', '@team/p')
  set('1.0.0', 'q')
  writeFileSync(path.join(profileDir, '.npmrc'), '@team:registry=' + mirror + '\n')
  await watcher.tick()
  assert.deepEqual(calls, ['q@1.0.0'])
  assert.equal(await watcher.resolveInstalled('@team/p', '1.0.0'), null)
  const snapshot = await watcher.snapshotInstalled('@team/p', '1.0.0')
  assert.equal(snapshot.origin, 'custom-registry')
  assert.doesNotMatch(JSON.stringify(snapshot), /private@|registry\.example/)
  const env = make({ env: { npm_config_registry: mirror } })
  assert.equal(await env.resolveInstalled('q', '1.0.0'), null)
  const modules = path.join(profileDir, 'node_modules/.modules.yaml')
  writeFileSync(modules, 'registries:\n  default: ' + mirror + '\n')
  assert.equal(await watcher.resolveInstalled('q', '1.0.0'), null)
  writeFileSync(modules, "registries:\n  '@other': https://private.example\n  default: https://registry.npmjs.org/\n")
  assert.equal((await watcher.resolveInstalled('q', '1.0.0')).spec, 'q@1.0.0')
  put('node_modules/q', { name: 'q', version: '1.0.0', _resolved: mirror + 'q.tgz' })
  assert.equal(await watcher.resolveInstalled('q', '1.0.0'), null)
})

test('credentialed, mutable, unsupported and ambiguous origins remain local-only', async t => {
  const { deps, set, watcher } = setup(t)
  set('1.0.0')
  const git = 'git+https://host.example/org/p.git#'
  for (const value of [
    git + 'main', git + 'a'.repeat(40) + '&path:/../other', git.replace('host', 'secret@host') + 'a'.repeat(40),
    'git+ssh://git@host.example/org/private.git#' + 'a'.repeat(40), 'git+file:///tmp/project.git',
    'https://secret@host.example/archive.tgz', 'file://host.example/pkg.tgz', 'workspace:*', 'catalog:',
  ]) {
    deps({ p: value })
    assert.equal(await watcher.resolveInstalled('p', '1.0.0'), null, value)
    const item = await watcher.snapshotInstalled('p', '1.0.0')
    assert.equal(item.name, 'p')
    assert.doesNotMatch(JSON.stringify(item), /secret@host|org\/private/)
  }
})

test('file URLs resolve escaped paths, archives must still exist and change with the source', async t => {
  const { deps, set, put, watcher, dataDir, calls } = setup(t)
  set('1.0.0')
  put('../my project', { name: 'p', version: '1.0.0' })
  const dir = path.join(dataDir, 'my project')
  deps({ p: pathToFileURL(dir).href })
  assert.equal((await watcher.resolveInstalled('p', '1.0.0')).spec, dir)
  await watcher.tick()
  const archive = path.join(dataDir, 'plugin.tar.gz')
  deps({ p: 'file:../plugin.tar.gz' })
  assert.equal(await watcher.resolveInstalled('p', '1.0.0'), null)
  const pack = manifest => {
    put('../package', manifest)
    execFileSync('tar', ['-czf', path.basename(archive), 'package'], { cwd: dataDir })
  }
  writeFileSync(archive, 'not a tarball')
  assert.equal(await watcher.resolveInstalled('p', '1.0.0'), null)
  for (const manifest of [{ name: 'q', version: '1.0.0' }, { name: 'p', version: '2.0.0' },
    { name: 'p', version: '1.0.0', extra: 'a'.repeat(1024 * 1024) }]) {
    pack(manifest)
    assert.equal(await watcher.resolveInstalled('p', '1.0.0'), null)
  }
  pack({ name: 'p', version: '1.0.0' })
  await watcher.tick()
  assert.deepEqual(calls, [])
  const first = await watcher.resolveInstalled('p', '1.0.0')
  assert.equal(first.spec, archive)
  pack({ name: 'p', version: '1.0.0', extra: 'replacement' })
  assert.notEqual((await watcher.resolveInstalled('p', '1.0.0')).fingerprint, first.fingerprint)
  rmSync(archive)
  assert.equal(await watcher.resolveInstalled('p', '1.0.0'), null)
  assert.equal((await watcher.snapshotInstalled('p', '1.0.0')).origin, 'archive')
})

test('an installed public npm archive keeps the exact HTTPS target independently of the default registry', async t => {
  const { deps, calls, put, make } = setup(t)
  const watcher = make({ env: { NPM_CONFIG_REGISTRY: 'https://private.example/' } })
  await watcher.tick()
  const url = 'https://registry.npmjs.org/@team/p/-/p-1.2.3.tgz'
  const pkg = { name: '@team/p', version: '1.2.3' }
  put('node_modules/@team/p', pkg)
  const resolve = () => watcher.resolveInstalled(pkg.name, pkg.version)
  for (const wrong of [url + '?key=secret', url.replace('/p-', '/other-'), url.replace('1.2.3', '1.2.4'),
    url.replace('registry.', 'user:secret@registry.'), url.replace('@team', '@other')]) {
    deps({ [pkg.name]: wrong })
    assert.equal(await resolve(), null)
  }
  deps({ [pkg.name]: url })
  await watcher.tick()
  assert.deepEqual(calls, [])
  assert.equal((await resolve()).spec, url)
  assert.equal((await watcher.snapshotInstalled(pkg.name, pkg.version)).origin, 'npm-archive')
  put('node_modules/@team/p', { ...pkg, _resolved: url.replace('@team', '@other') })
  assert.equal(await resolve(), null)
  deps({ [pkg.name]: '1.2.3' })
  assert.equal(await make().resolveInstalled(pkg.name, pkg.version), null)
})

test('registry routing includes user config, aliases and scoped environment keys', async t => {
  const { deps, make, put, dataDir, profileDir } = setup(t)
  deps({ '@my/alias': 'npm:@team/p@^1', q: '*' })
  put('node_modules/@my/alias', { name: '@team/p', version: '1.0.0' })
  put('node_modules/q', { name: 'q', version: '1.0.0' })
  const mirror = 'https://private.example/'
  const config = path.join(dataDir, '.npmrc')
  writeFileSync(config, '@team:registry=' + mirror)
  for (const env of [{ HOME: dataDir }, { NPM_CONFIG_USERCONFIG: config },
    { 'npm_config_@team:registry': mirror }, { 'pnpm_config_@my:registry': mirror }]) {
    const watcher = make({ env })
    assert.equal(await watcher.resolveInstalled('@my/alias', '1.0.0'), null)
    assert.equal((await watcher.resolveInstalled('q', '1.0.0')).spec, 'q@1.0.0')
  }
  const yaml = path.join(profileDir, 'pnpm-workspace.yaml')
  writeFileSync(yaml, '"@my:registry": "' + mirror + '"\n')
  assert.equal(await make().resolveInstalled('@my/alias', '1.0.0'), null)
  writeFileSync(yaml, 'registry: "https://registry.npmjs.org/"\n')
  assert.equal((await make().resolveInstalled('@my/alias', '1.0.0')).spec, '@my/alias@npm:@team/p@1.0.0')
})

test('installed trial summaries keep evidence and avoid original paths and credentials, even from previous caches', async t => {
  const { deps, put, set, make, dataDir } = setup(t)
  const privatePath = path.join(dataDir, 'private-source')
  const identity = { name: 'p', version: '1.0.0' }
  const log = privatePath + ' https://private.example/?token=secret'
  const raw = {
    spec: privatePath, durationMs: 43, verdict: 'installed', codes: ['client-load', log], host: { version: '0.3.0-rc.3' },
    L1: { status: 'installed', logTail: log, describe: { ...identity, profileImpact: { level: 'high' }, notes: [log] } },
    L2: { host: { status: 'clean', logTail: log }, client: { status: 'failed', failures: [{ error: log }] } },
  }
  const alias = installedTrialSummary({ ...identity, dependencyName: 'alias' }, raw)
  assert.equal(alias.spec, 'alias@1.0.0')
  assert.equal(alias.L1.describe.profileImpact.level, 'high')
  assert.equal(alias.L2.client.status, 'failed')
  assert.deepEqual(alias.codes, ['client-load'])
  let recorded
  const watcher = make({ run(spec, expected) { recorded = { spec, expected }; return { value: raw } } })
  await watcher.tick()
  deps({ p: 'file:../private-source' })
  put('../private-source', identity)
  set('1.0.0')
  await watcher.tick()
  assert.deepEqual(recorded, { spec: privatePath, expected: identity })
  const folder = path.join(dataDir, 'checks')
  const file = path.join(folder, readdirSync(folder, { recursive: true }).find(file => file.endsWith('.json')))
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  const noLeak = value => assert.doesNotMatch(JSON.stringify(value), /secret|private-source|private\.example|node_modules/)
  noLeak(stored)
  noLeak(alias)
  writeFileSync(file, JSON.stringify({ ...stored, result: { ...raw, at: stored.result.at } }))
  noLeak(await watcher.status('p'))
  const list = await watcher.list()
  noLeak(list)
  assert.equal(list.p.spec, 'p@1.0.0')
})
