// Offline only. Generated launchers write disposable manifests and print synthetic signals.
// They never run DSH, a package manager, a browser or an HTTP server.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { compareVersions, detectHost, probe } from '../lib/probe/index.js'
import { clientMounted } from '../lib/probe/cdp.js'

const plugin = '@lab/requested'
const spec = plugin + '@1.2.3'

test('client readiness rejects failed navigation, a stuck boot page and a graph missing the target', () => {
  const page = {
    document: { readyState: 'complete', body: { childElementCount: 1 }, querySelector: () => null },
    location: { protocol: 'http:' },
  }
  assert.equal(clientMounted(page, plugin), true) // old client without a boot graph
  page.__DSH_BOOT__ = { entries: [{ id: 'other' }] }
  assert.equal(clientMounted(page, plugin), false)
  page.__DSH_BOOT__.entries.push({ id: plugin })
  assert.equal(clientMounted(page, plugin), true)
  assert.equal(clientMounted({ ...page, performance: { getEntriesByType: () => [{ responseStatus: 404 }] } }, plugin), false)
  assert.equal(clientMounted({ ...page, location: { protocol: 'chrome-error:' } }, plugin), false)
  page.document.querySelector = (selector) => selector === '[data-dsh-boot]'
  assert.equal(clientMounted(page, plugin), false)
})

function fixture(t, mode, { version = '0.4.0-rc.1', node = '>=22' } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'autofit-fixture-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pkg = path.join(root, 'node_modules', '@deepseek-ai', 'dsh')
  const bin = path.join(pkg, 'lib', 'bin.js')
  mkdirSync(path.dirname(bin), { recursive: true })
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', type: 'module', version, engines: { node } }))
  const params = JSON.stringify({ mode, version, plugin })
  writeFileSync(bin, 'const { mode, version, plugin } = ' + params + '\n' + String.raw`
    import path from 'node:path'
    import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
    const args = process.argv.slice(2)
    const home = process.env.DSH_HOME
    const boot = args[0] === 'web' && !args.includes('--help')
    if (process.env.DSH_PROFILE || process.env.DSH_PROFILE_DIR) throw Error('inherited profile')
    if (realpathSync(process.cwd()) !== realpathSync(boot ? path.join(home, 'user') : home)) throw Error('unsafe cwd')
    if (args[0] === '--version') {
      console.log('\x1b[36mdsh v' + version + '\x1b[0m\r\nwarning after version')
    } else if (args.includes('--help')) {
      console.log('--port <n> --no-open')
    } else if (args[0] === 'plugin') {
      if (mode === 'timeout') setInterval(() => {}, 500)
      if (mode === 'noop') process.exit(0)
      if (mode === 'plain') {
        console.warn('dsh: warning: ' + plugin + ' declares no dsh.bundle — installed as a plain dependency, not a profile layer')
        process.exit(0)
      }
      const profile = path.join(home, 'profiles', 'web')
      const names = mode === 'wrong' ? ['other'] : ['other', plugin]
      for (const name of names) {
        const dir = path.join(profile, 'node_modules', name)
        mkdirSync(dir, { recursive: true })
        const dsh = { bundle: { patch: './patch.yml' } }
        if (mode === 'client') dsh.client = { platform: 'web', immediately: true }
        writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.2.3', dsh }))
        writeFileSync(path.join(dir, 'patch.yml'), '- insert:\n    - id: requested\n      name: ' + name + '\n')
      }
      const bundles = mode === 'inactive' ? ['other'] : mode === 'unselected' ? undefined : names
      const dependencies = Object.fromEntries(names.map((n) => [n, '1.2.3']))
      writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ dependencies, dsh: { profile: { bundles } } }))
    } else if (boot) {
      if (!args.includes('--no-open') || !args.includes('--port')) throw Error('flags not detected')
      if (process.env.EXTRA) throw Error('inherited caller variable')
      console.log('dsh web: http://127.0.0.1:0/?token=fixture.secret')
      if (mode === 'collateral') {
        console.warn('dsh: warning: 1 entry did not activate\nother (other): pending (waiting for services: settingsScope, shell)')
      } else if (mode !== 'exit') setInterval(() => {}, 500)
    }
  `)
  const env = { PATH: path.dirname(process.execPath), DSH_PROFILE: 'desktop', DSH_PROFILE_DIR: '/never', EXTRA: 'caller' }
  return { bin, env, home: path.join(root, 'home'), browser: false, bootTimeoutMs: 5000 }
}

test('host: respects the launcher override, accepts prefixed ANSI versions and checks engines.node', (t) => {
  const { bin, env } = fixture(t, 'noop')
  const host = detectHost({ env: { ...env, DSH_AUTOFIT_DSH_BIN: bin } })
  assert.equal(host.version, '0.4.0-rc.1')
  assert.deepEqual(host.flags, { noOpen: true, port: true })
  assert.equal(compareVersions('0.4.0-rc.1+lab', '0.4.0-rc.1'), 0)
  assert.ok(compareVersions('1.0.0-a-1', '1.0.0-a-2') < 0)
  const newer = fixture(t, 'noop', { node: '>=999.0.0' })
  assert.throws(() => detectHost({ ...newer, env: { PATH: '' } }), /engines.node/)
})

test('L1: no-op, wrong package, inactive selection and wrong exact version never count as installed', async (t) => {
  for (const mode of ['noop', 'wrong', 'inactive', 'unselected', 'wrong-version', 'wrong-range']) {
    const input = mode === 'wrong-version' ? plugin + '@1.2.4' : mode === 'wrong-range' ? plugin + '@^2' : spec
    const result = await probe(input, { ...fixture(t, mode), phase: 'install' })
    assert.equal(result.verdict, 'infra-fail', mode)
    assert.ok(result.codes.includes('install-unverified'), mode)
    assert.equal(result.layers.L2.host, null)
  }
  const plain = await probe(spec, fixture(t, 'plain'))
  assert.equal(plain.verdict, 'fail')
  assert.deepEqual(plain.codes, ['not-bundle'])
  assert.equal(plain.layers.L2.host, null)
})

test('L1: install timeout is an infrastructure failure', async (t) => {
  const result = await probe(spec, { ...fixture(t, 'timeout'), installTimeoutMs: 200 })
  assert.equal(result.verdict, 'infra-fail')
  assert.ok(result.codes.includes('install-timeout'))
})

test('split phase: read only matching installs, recheck the profile and reject stale or malformed records', async (t) => {
  const opts = fixture(t, 'exit')
  const install = await probe(spec, { ...opts, phase: 'install' })
  assert.equal(install.verdict, 'installed')
  assert.equal(install.layers.L1.describe.name, plugin)
  const boot = { ...opts, phase: 'boot' }
  const result = await probe(spec, boot)
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.layers.L2.host.status, 'unverified')
  assert.ok(result.codes.includes('host-exited'))
  assert.doesNotMatch(JSON.stringify(result), /fixture\.secret/)
  await assert.rejects(probe('other', boot), /another plugin spec/)
  const alternate = fixture(t, 'exit', { version: '0.3.0-rc.3' })
  await assert.rejects(probe(spec, { ...boot, bin: alternate.bin }), /DSH version/)
  const file = path.join(opts.home, '.autofit-l1.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  rmSync(path.join(opts.home, 'profiles', 'web', 'node_modules', plugin, 'package.json'))
  assert.equal((await probe(spec, boot)).verdict, 'infra-fail')
  for (const invalid of ['{', JSON.stringify(record.L1), JSON.stringify({ ...record, L1: { ...record.L1, codes: 'invalid' } })]) {
    writeFileSync(file, invalid)
    await assert.rejects(probe(spec, boot), /invalid install phase/)
  }
})

test('L2: distinguish collateral plugin failures from the package selected for trial', async (t) => {
  const result = await probe(spec, fixture(t, 'collateral'))
  assert.equal(result.verdict, 'fail')
  assert.equal(result.layers.L2.host.failures[0].collateral, true)
  assert.deepEqual(result.codes, ['missing-service', 'collateral-damage'])
})

test('L2: absence of a browser blocks a web-client pass, while a live host-only trial passes', async (t) => {
  const [host, web, legacy] = await Promise.all([
    probe(spec, fixture(t, 'host')),
    probe(spec, fixture(t, 'client')),
    probe(spec, fixture(t, 'client', { version: '0.1.2-rc.1' })),
  ])
  assert.equal(host.verdict, 'pass')
  assert.equal(host.layers.L2.host.status, 'clean')
  assert.equal(web.verdict, 'inconclusive')
  assert.equal(web.layers.L2.client.status, 'unverified')
  assert.equal(legacy.verdict, 'inconclusive')
  assert.equal(legacy.layers.L2.client.status, 'not-executed')
})

test('a profile recheck rejects a different artifact before boot', async t => {
  const result = await probe(spec, { ...fixture(t, 'exit'), expected: { name: plugin, version: '1.2.4' } })
  assert.equal(result.verdict, 'infra-fail')
  assert.ok(result.codes.includes('trial-mismatch'))
  assert.equal(result.layers.L2.host, null)
})
