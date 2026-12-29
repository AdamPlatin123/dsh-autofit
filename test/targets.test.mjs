import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectManifest, inspectProfile } from '../lib/targets/profile.js'
import { hostEvidence, installedReport } from '../lib/targets/installed.js'
import { installWatcher } from '../lib/watch.js'

const dsh = '0.4.0-rc.1'
const host = { dsh, node: '24.24.0', arch: 'arm64', platform: 'linux' }
const name = '@example/tool'
const version = '1.2.3'
const pkg = { name, version, engines: { dsh: '>=0.3.0' }, dsh: { bundle: { patch: './plugin.yml' } } }
const target = (report, id) => report.targets.find(x => x.id === id)
const onHost = (overrides, options = {}) => inspectManifest({ ...pkg, ...overrides }, { ...host, ...options })

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'autofit-targets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'desktop')
  function put(sub, manifest) {
    const folder = join(dir, sub)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest))
    return folder
  }
  const profile = (dependencies, bundles) => put('.', { dependencies, dsh: { profile: { bundles } } })
  const plugin = (key = name, manifest = pkg) => put(join('node_modules', key), manifest)
  profile({ [name]: '^1' }, [name])
  const folder = plugin()
  const watcher = installWatcher({ profileDir: dir, dataDir: root, hostVersion: dsh, env: {},
    run() { assert.fail('a read-only report may not start a trial') } })
  return { dir, folder, profile, put, plugin, watcher }
}

test('static reports keep Desktop, Web and DSH Go conditional, separating SSH from local admission checks', () => {
  const match = onHost()
  assert.equal(match.scope, 'static')
  assert.deepEqual(match.host, { ...host, gate: 'range-match' })
  assert.deepEqual(match.reasons, [])
  const nonWeb = onHost({ dsh: { ...pkg.dsh, client: { platform: 'terminal' } } })
  const mismatch = onHost({ engines: { dsh: '>=9' } })
  for (const id of ['web', 'desktop', 'community-desktop']) {
    assert.equal(target(match, id).status, 'conditional')
    assert.equal(target(nonWeb, id).status, 'unknown')
    assert.equal(target(mismatch, id).status, 'blocked')
  }
  assert.deepEqual(mismatch.reasons, ['gate-mismatch'])
  assert.equal(target(mismatch, 'go-ssh').status, 'conditional')
  assert.equal(target(match, 'go-remote').status, 'unsupported')
  assert.equal(target(match, 'go-local').deviceValidated, false)
  assert.deepEqual(onHost({}, { node: '24.22.2' }).reasons, ['node-mismatch'])
  assert.deepEqual(onHost({ engines: { node: '>=99' } }, { dsh: undefined }).reasons, ['node-mismatch'])
  assert.equal(onHost(undefined, { dsh: undefined }).host.gate, 'unknown')
  assert.equal(onHost(undefined, { dsh: '99.0.0' }).host.gate, 'unknown')
})

test('bundle patches, DSH platforms and npm os/cpu exclusions are checked independently', () => {
  const bundle = (platforms, patch = ['one', 'two']) => ({ dsh: { bundle: { patch, platforms } } })
  for (const value of [[], 'linux', ['linux', 'invalid'], ['linux', 0], null])
    assert.deepEqual(onHost(bundle(value)).reasons, ['invalid-platforms'])
  for (const patch of [[], '', null, ['ok', '   '], [123]])
    assert.deepEqual(onHost(bundle(['linux'], patch)).reasons, ['not-bundle'])
  assert.deepEqual(onHost({ dsh: {} }).reasons, ['not-bundle'])
  assert.deepEqual(onHost({ ...bundle(['wsl']), os: ['!linux', 'any'], cpu: 'x64' }).reasons,
    ['unsupported-platform', 'npm-os', 'npm-cpu'])
  for (const systems of [['linux'], ['wsl']])
    assert.deepEqual(onHost({ ...bundle(systems), os: 'linux', cpu: ['!x64'] }, { platform: 'wsl' }).reasons, [])
  assert.deepEqual(onHost({ os: ['any', '!aix'], cpu: ['arm64', '!arm64'] }).reasons, ['npm-cpu'])
})

test('reject non-package identities and invalid Host input even with no packages or only unresolved dependencies', t => {
  for (const value of [null, {}, [], { ...pkg, version: 'latest' }, ...['../a', 'x/y', '@scope', [name], true, 55].map(name => ({ ...pkg, name }))])
    assert.throws(() => inspectManifest(value, host))
  const { profile, put, dir } = setup(t)
  for (const bad of [{ platform: 'macOS' }, { node: '>=24' }, { dsh: 'latest' }, { arch: '' }, { arch: ['x64'] }]) {
    const options = { ...host, ...bad }
    assert.throws(() => inspectManifest(pkg, options))
    for (const dependencies of [{}, { [name]: '^1' }, { absent: '*' }]) {
      profile(dependencies)
      assert.throws(() => inspectProfile(dir, options))
    }
  }
  for (const bad of [null, [], { dependencies: [] }, { dependencies: null }, { dependencies: 55 }]) {
    put('.', bad)
    assert.throws(() => inspectProfile(dir, host))
  }
})

test('profile reads only direct dependency manifests and preserves alias identity and selection', t => {
  const { dir, folder, plugin, profile } = setup(t)
  profile({ [name]: '^1', alias: 'npm:@example/aliased@^1', '../escape': '*', absent: '*', bad: '*', wrong: '*', broken: '*' }, ['alias'])
  plugin('alias', { ...pkg, name: '@example/aliased' })
  plugin('bad', { name: 'bad', version: '*' })
  plugin('wrong', pkg)
  plugin('broken', '{')
  plugin('transitive', { ...pkg, name: 'transitive' })
  writeFileSync(join(folder, 'index.js'), 'throw new Error("this plugin must never be loaded")')
  const report = inspectProfile(dir, host)
  assert.equal(report.scope, 'static')
  assert.equal(report.profile, 'desktop')
  assert.deepEqual(report.packages.map(x => [x.key, x.name, x.selected]),
    [[name, name, false], ['alias', '@example/aliased', true]])
  assert.deepEqual(report.unresolved.map(x => [x.key, x.reason]), [
    ['../escape', 'invalid-name'], ['absent', 'missing'], ['bad', 'invalid-manifest'],
    ['broken', 'unreadable'], ['wrong', 'identity'],
  ])
  profile({ [name]: '^1' })
  assert.equal(inspectProfile(dir, host).packages[0].selected, null)
})

test('targets CLI reports the same data for manifests, directories and profiles, with distinct exit codes', t => {
  const { dir, folder, plugin, profile } = setup(t)
  const cli = fileURLToPath(new URL('../bin/dsh-autofit.js', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [cli, 'targets', ...args], { cwd: dir, encoding: 'utf8', timeout: 10000 })
  const opts = ['--dsh', dsh, '--platform', 'linux', '--node', host.node, '--arch', 'arm64']
  for (const path of [folder, join(folder, 'package.json')]) {
    const result = run(path, ...opts, '--json')
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), inspectManifest(pkg, host))
  }
  const text = run('--profile', dir, ...opts)
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /静态/)
  assert.match(text.stdout, /DSH Go/)
  assert.match(text.stdout, /Desktop/)
  profile({ [name]: '*', absent: '*' })
  const unresolved = run('--profile', dir, ...opts, '--json')
  assert.equal(unresolved.status, 3, unresolved.stderr)
  assert.deepEqual(JSON.parse(unresolved.stdout), inspectProfile(dir, host))
  plugin(name, { ...pkg, os: ['win32'] })
  assert.equal(run('--profile', dir, ...opts).status, 2)
  for (const args of [['--profile', dir, folder], ['--profile', dir, '--dsh', 'latest'], [folder, '--node', '--json'], ['--profile']]) {
    const result = run(...args)
    assert.equal(result.status, 64)
    assert.match(result.stderr, /targets:/)
  }
})

const rows = [
  { rowId: 'one', moduleName: name, entryId: 'first' },
  { rowId: 'two', moduleName: name + '/client', entryId: 'second' },
]
const active = rows.map(({ moduleName, entryId }) => ({ moduleName, entryId, enabled: true, fiberPhase: 'active' }))
function manager(bundle = {}, entries = active) {
  return {
    async listBundles() {
      return [{ name, version, rows, installed: true, availability: 'profile', enabled: true, ...bundle }]
    },
    async listPlugins() { return entries },
  }
}

test('live evidence requires matching name, version, dependency, entry identity, module and fiber phase', async () => {
  for (const host of [null, {}, manager({ name: 'other' }), manager({ version: '1.2.4' }), manager({ installed: false }),
    { listBundles() { throw Error('unavailable') } }, { ...manager(), listPlugins() { throw Error('busy') } }]) {
    assert.equal(await hostEvidence(host, name, version), null)
  }
  for (const [bundle, state] of [[{ rows: [] }, 'unknown'], [{ availability: 'missing' }, 'missing'],
    [{ enabled: false }, 'disabled'], [{ error: { message: 'private details' } }, 'failed']]) {
    assert.deepEqual(await hostEvidence(manager(bundle), name, version), { state, total: 0, active: 0 })
  }
  for (const [changes, state] of [[{}, 'active'], [{ enabled: false }, 'partial'], [{ moduleName: 'other' }, 'partial'],
    [{ entryId: 'other' }, 'partial'], [{ fiberPhase: 'loading' }, 'partial'], [{ fiberPhase: 'failed' }, 'failed']]) {
    const evidence = await hostEvidence(manager({}, [active[0], { ...active[1], ...changes }]), name, version)
    assert.deepEqual(evidence, { state, total: 2, active: state === 'active' ? 2 : 1 })
  }
  assert.equal((await hostEvidence(manager({}, active.map(row => ({ ...row, enabled: false }))), name, version)).state, 'disabled')
  assert.equal((await hostEvidence(manager({ rows: [{ moduleName: name }] }), name, version)).active, 0)
})

test('a repeated or missing module identity cannot count as positive activation evidence', async () => {
  const duplicate = { ...active[0], enabled: false }
  const previous = { ...active[0], moduleName: 'previous-module' }
  for (const entries of [[...active, duplicate], [duplicate, ...active], [...active, previous], [previous, ...active]]) {
    assert.deepEqual(await hostEvidence(manager({}, entries), name, version), { state: 'partial', total: 2, active: 1 })
  }
  const repeated = manager({ rows: [rows[0], rows[0]] })
  assert.deepEqual(await hostEvidence(repeated, name, version), { state: 'partial', total: 2, active: 1 })
  const missing = manager({ rows: [{ entryId: 'missing' }] }, [{ entryId: 'missing', fiberPhase: 'active' }])
  assert.equal((await hostEvidence(missing, name, version)).active, 0)
  const duringUpdate = manager()
  const [bundle] = await duringUpdate.listBundles()
  duringUpdate.listBundles = () => [bundle, { ...bundle, version: '3.0.0' }]
  assert.equal(await hostEvidence(duringUpdate, name, version), null)
})

test('active entries from before a restart cannot prove the newly installed version is running', async t => {
  const { watcher, plugin } = setup(t)
  const running = manager()
  const next = '1.2.4'
  plugin(name, { ...pkg, version: next })
  // DSH reads the new bundle manifest from disk but keeps the old fibers until restart.
  const updated = { listBundles: manager({ version: next }).listBundles, listPlugins: running.listPlugins }
  const report = await installedReport({ watcher, manager: updated, name, version: next, dsh })
  assert.equal(report.spec, name + '@' + next)
  assert.equal(report.current.state, 'active')
  assert.equal(report.current.active, 2)
  assert.equal(report.current.total, 2)
  assert.equal(report.verdict, 'inconclusive')
  assert.equal(report.current.runtimeVersion, null)
})

test('a real profile snapshot is distinct from a running Host and never leaks the source or filesystem paths', async t => {
  const { watcher, profile, dir } = setup(t)
  const input = { watcher, dsh, name, version, profile: 'desktop' }
  const snapshot = await watcher.snapshotInstalled(name, version)
  assert.ok(snapshot.fingerprint)
  assert.equal(Object.hasOwn(snapshot, 'spec'), false)
  assert.equal(snapshot.fingerprint, (await watcher.snapshotInstalled(name, version)).fingerprint)
  const offline = await installedReport(input)
  assert.equal(offline.scope, 'installed')
  assert.equal(offline.current.origin, 'npm')
  assert.equal(offline.current.profile, 'desktop')
  assert.equal(offline.current.dsh, dsh)
  assert.equal(offline.current.gate, inspectManifest(pkg, { dsh }).host.gate)
  assert.equal(offline.current.state, 'unknown')
  assert.equal(offline.current.runtimeVersion, null)
  assert.equal(offline.verdict, 'inconclusive')
  assert.equal(offline.canTrial, true)
  assert.equal(offline.spec, name + '@' + version)
  assert.equal(JSON.stringify(offline).includes(dir), false)
  for (const path of [dir, 'C:\\private\\desktop', 'file:///private/desktop']) {
    const report = await installedReport({ ...input, profile: path })
    assert.equal(report.current.profile, null)
  }
  const privateURL = 'https://user:secret@private.invalid/archive.tgz'
  profile({ [name]: privateURL })
  const changed = await watcher.snapshotInstalled(name, version)
  assert.notEqual(changed.fingerprint, snapshot.fingerprint)
  const live = await installedReport({ ...input, manager: manager({ source: privateURL }) })
  assert.equal(live.current.origin, 'remote')
  assert.equal(live.current.state, 'active')
  assert.equal(live.current.runtimeVersion, null)
  assert.equal(live.verdict, 'inconclusive')
  assert.equal(live.canTrial, false)
  assert.doesNotMatch(JSON.stringify(live), /user:secret|private\.invalid|fingerprint|archive\.tgz|node_modules/)
  assert.equal(JSON.stringify(live).includes(dir), false)
})

test('runtime-only records do not grant trial rights or turn disabled, partial or missing entries into success', async t => {
  const { watcher, profile } = setup(t)
  profile({})
  const input = { watcher, name, version }
  assert.equal(await installedReport(input), null)
  for (const [runtime, state, verdict] of [[manager(), 'active', 'inconclusive'], [manager({}, active.slice(1)), 'partial', 'inconclusive'],
    [manager({ error: { message: 'private diagnostics' } }), 'failed', 'fail'], [manager({ enabled: false }), 'disabled', 'inconclusive'],
    [manager({ availability: 'missing' }), 'missing', 'fail']]) {
    const report = await installedReport({ ...input, manager: runtime })
    assert.equal(report.current.state, state)
    assert.equal(report.current.runtimeVersion, null)
    assert.equal(report.current.origin, 'host')
    assert.equal(report.current.dsh, null)
    assert.equal(report.verdict, verdict)
    assert.equal(report.canTrial, false)
    assert.doesNotMatch(JSON.stringify(report), /private diagnostics/)
  }
  for (const wrong of [{ name: '../escape' }, { version: 'latest' }, { version: '1.2.4' }])
    assert.equal(await installedReport({ ...input, manager: manager(), ...wrong }), null)
})

test('a changed manifest, version or profile declaration invalidates a pending installed report', async t => {
  const { watcher, profile, plugin, folder } = setup(t)
  for (const change of [
    () => rmSync(join(folder, 'package.json')),
    () => plugin(name, '{'),
    () => plugin(name, { ...pkg, engines: null }),
    () => plugin(name, { ...pkg, extra: 'changed with the same name and version' }),
    () => plugin(name, { ...pkg, version: '2.0.0' }),
    () => plugin(name, { ...pkg, name: 'different' }),
    () => profile({ [name]: '^1.0.0' }),
    () => profile({}),
  ]) {
    profile({ [name]: '^1' }, [name])
    plugin()
    const runtime = manager()
    const list = runtime.listBundles
    runtime.listBundles = async () => {
      change()
      return list()
    }
    assert.equal(await installedReport({ watcher, manager: runtime, name, version, dsh }), null)
  }
})

test('fingerprint must be present and still match after trial source lookup', async t => {
  const { watcher, profile } = setup(t)
  const report = overrides => installedReport({ watcher: { ...watcher, ...overrides }, manager: manager(), name, version })
  const original = await watcher.snapshotInstalled(name, version)
  for (const fingerprint of [undefined, null, ''])
    assert.equal(await report({ snapshotInstalled: () => ({ ...original, fingerprint }) }), null)
  assert.equal(await report({ snapshotInstalled() { throw Error('private path') } }), null)
  assert.equal(await report({ resolveInstalled() { throw Error('source removed') } }), null)
  const outdated = await report({
    async resolveInstalled(...args) {
      const resolved = await watcher.resolveInstalled(...args)
      profile({ [name]: 'https://private.invalid/archive.tgz' })
      return resolved
    },
  })
  assert.equal(outdated, null)
  profile({})
  let lookups = 0
  const liveOnly = await report({ resolveInstalled() { lookups++; return original } })
  assert.equal(lookups, 0)
  assert.equal(liveOnly.canTrial, false)
})

test('npm aliases and local directories retain their trial identity without exposing their original address', async t => {
  const { watcher, profile, plugin, put } = setup(t)
  put('local-src', pkg)
  plugin('alias')
  profile({ [name]: 'file:./local-src', alias: 'npm:' + name + '@^1' })
  for (const [key, origin] of [[name, 'directory'], ['alias', 'npm-alias']]) {
    const report = await installedReport({ watcher, name: key, version })
    assert.equal(report.current.origin, origin)
    assert.equal(report.canTrial, true)
    assert.equal(report.spec, key + '@' + version)
    assert.doesNotMatch(JSON.stringify(report), /file:|local-src|npm:|fingerprint/)
  }
})
