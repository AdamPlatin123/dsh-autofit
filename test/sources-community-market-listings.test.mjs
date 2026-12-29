import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { detectFormat } from '../lib/sources/adapters.js'
import { communityAdapter, communityClaims, readCommunity } from '../lib/sources/community/index.js'
import { probeSource } from '../lib/sources/store.js'

const fixture = (id) => JSON.parse(readFileSync(new URL(`./fixtures/sources/community/${id}.json`, import.meta.url), 'utf8'))
const read = (doc) => readCommunity(doc, { sourceId: 'test', hostVersion: '0.3.0-rc.3' })
const add = (spec) => `dsh plugin --profile web add ${spec}`

for (const id of ['hub-catalog', 'store1024-registry', 'bingling-market', 'brade-registry']) {
  test(`${id} is recognized through the normal source probe and skips malformed and repeated rows`, async () => {
    const doc = fixture(id)
    const rows = doc.plugins ?? doc.repos ?? doc
    const [one] = rows
    rows.unshift(null)
    rows.push({}, one, { ...one, registry: 'https://example.org' })
    assert.equal(detectFormat(doc), `community:${id}`)
    assert.deepEqual(communityClaims(doc), [id])
    const { offerings, skippedBy } = read(doc)
    assert.equal(offerings.length, 1)
    assert.equal(offerings[0].sourceId, 'test')
    assert.deepEqual(skippedBy, { 'invalid-entry': 2, duplicate: 1, 'unsupported-registry': 1 })
    assert.throws(() => communityAdapter(id).read(doc), TypeError)
    assert.throws(() => communityAdapter(id).read({}), TypeError)
    const probe = await probeSource('https://example.org/list', { fetch: async () => Response.json(doc) })
    assert.deepEqual([probe.format, probe.count, probe.skipped], [`community:${id}`, 1, 4])
  })
}

test('only the specific Hub schema is accepted as a top-level array', () => {
  const [hub] = fixture('hub-catalog')
  for (const doc of [[], [null, {}], [{ name: 'x' }], [{ ...hub, r: {} }], [fixture('bingling-market')]]) {
    assert.equal(detectFormat(doc), null)
  }
  const [p] = read([hub]).offerings
  assert.equal(p.name, hub.r.npmPackage)
  assert.equal(p.repo, 'example/dsh-notes')
  assert.equal(p.version, null, 'vr is a release tag, not an npm version')
  assert.deepEqual(p.install, { kind: 'npm', spec: hub.r.npmPackage, registry: null, pinned: false, repairable: true })
  assert.equal(read([{ ...hub, ic: undefined }]).offerings[0].install.kind, 'github-head')
  assert.equal(read([
    { ...hub, ic: add('dsh-other') }, { ...hub, ic: add('github:Other/dsh-notes') },
    { ...hub, r: { ...hub.r, registry: 'https://example.org' } }, { ...hub, o: 'other' },
    { ...hub, ic: 'bad' }, { ...hub, ic: add('dsh-example-notes@latest') },
  ]).offerings.length, 0, 'a bad primary install never falls back to the secondary command')
})

test('1024Store confirms the literal target and preserves scoped packages and full Git commits', () => {
  const doc = fixture('store1024-registry')
  const [row] = doc.plugins
  const withTarget = (target) => ({ ...row, target, install: add(target), allowBuild: ['other'] })
  const resolve = (p) => read({ ...doc, plugins: [p] }).offerings[0]
  assert.equal(resolve(row).name, '@example/dsh-icon')
  assert.deepEqual(read({ ...doc, registry: 'https://example.org' }).skippedBy, { 'unsupported-registry': 1 })
  const npm = resolve(withTarget('@example/dsh-icon@1.0.0-rc.3'))
  assert.equal(npm.version, '1.0.0-rc.3')
  assert.equal(npm.install.pinned, true)
  assert.equal(npm.allowBuild, undefined)
  const sha = 'c'.repeat(40)
  const git = resolve(withTarget(`github:example/icon#${sha}`))
  assert.equal(git.install.spec, `git+https://github.com/Example/icon.git#${sha}`)
  assert.equal(git.install.repairable, false)
  assert.equal(resolve(withTarget('github:Example/icon')).install.pinned, false)
  for (const target of [
    'github:Example/icon#main', 'github:Example/icon#path:/package', 'github:Other/icon', 'github:Example/icon#',
    'a@npm:b', 'a@^1.2.0', '-flag', 'a.tgz', '../local', 'file:dir', 'https://other/a.tgz', 'x;env', 'x && other',
    'x --allow-build=all', 'x\nother', 'x'.repeat(2100),
  ]) assert.equal(resolve(withTarget(target)), undefined, target.slice(0, 30))
  assert.equal(resolve({ ...row, target: 'x' }), undefined)
  assert.equal(resolve({ ...row, url: 'https://github.com/Example/icon/tree/main/sub' }), undefined)
})

test('BingLing reads a single plugin command and rejects risky or non-plugin entries', () => {
  const doc = fixture('bingling-market')
  const [row] = doc.plugins
  const [one] = read(doc).offerings
  assert.equal(one.engines, null, 'the development dependency is not a runtime constraint')
  assert.equal(one.description.zh, row.descriptionZh)
  assert.equal(one.install.spec, 'dsh-search')
  const withInstall = (overrides) => ({ ...row, install: { ...row.install, ...overrides } })
  doc.plugins = [
    withInstall({ risky: true }), withInstall({ risky: undefined }), { ...row, type: 'skill' },
    withInstall({ commands: ['npm install'] }), withInstall({ commands: [add('a'), add('b')] }),
    withInstall({ commands: [add('github:Other/dsh-search')] }), withInstall({ commands: [add('github:Example/dsh-search')] }),
  ]
  const { offerings, skippedBy } = read(doc)
  assert.equal(skippedBy['screening-blocked'], 2)
  assert.deepEqual(offerings.map((o) => o.install.spec), ['github:Example/dsh-search'])
})

test('BingLing accepts repeated profile instructions only for the exact same target', () => {
  const doc = fixture('bingling-market')
  const { install } = doc.plugins[0]
  const command = (spec) => `dsh plugin --profile desktop add ${spec}`
  const spec = 'dsh-search@1.3.0'
  install.commands = [add(spec), command(spec), 'git clone https://github.com/Example/dsh-search']
  const [one] = read(doc).offerings
  assert.equal(one.install.spec, spec)
  assert.equal(one.install.pinned, true)
  for (const other of [
    command('dsh-search@1.3.1'), command('dsh-search'), command('github:Example/dsh-search'),
    command(spec + ' --ignore-scripts'), 'dsh plugin --profile=desktop add dsh-other',
    ' dsh plugin add dsh-other', command('dsh-other') + ' && npm install', null,
  ]) {
    install.commands = [add(spec), other]
    assert.deepEqual(read(doc).skippedBy, { 'invalid-source': 1 })
  }
})

test('BingLing keeps a matching versioned GitHub release as a tarball, never an npm target', () => {
  const doc = fixture('bingling-market')
  const { install } = doc.plugins[0]
  const root = 'https://github.com/Example/dsh-search/releases/download/'
  const url = root + 'v1.3.0/dsh-search-1.3.0.tgz'
  install.commands = [add(url)]
  const [one] = read(doc).offerings
  assert.deepEqual(one.install, { kind: 'tarball', spec: url, registry: null, pinned: true, repairable: false })
  assert.equal(one.version, '1.3.0')
  assert.equal(one.repo, 'example/dsh-search')
  for (const other of [
    url.replace('Example/', 'another/'), url.replace('github.com/', 'github.com.invalid/'),
    url.replace('/dsh-search/', '/other/'), url.replace('v1.3.0/', 'latest/'),
    url.replace('v1.3.0/', '1.2.3/'), url.replace('dsh-search-', 'other-'),
    root + 'v1.3.0/../dsh-search-1.3.0.tgz', url + '?download=1', url + '#other', url + '.exe',
  ]) {
    install.commands = [add(other)]
    assert.equal(read(doc).offerings.length, 0, other)
  }
  install.commands = [add(url)]
  install.risky = true
  assert.deepEqual(read(doc).skippedBy, { 'screening-blocked': 1 })
})

test('BingLing applies runtime engines to this host without turning development ranges into gates', () => {
  const doc = fixture('bingling-market')
  const { install } = doc.plugins[0]
  install.dshEngines = '^0.2.1-rc.0'
  for (const source of ['peer-dep', 'dev-dep', undefined]) {
    install.dshEnginesSource = source
    assert.equal(read(doc).offerings[0].engines, null)
  }
  install.dshEnginesSource = 'engines'
  const [blocked] = read(doc).offerings
  assert.equal(blocked.engines, install.dshEngines)
  assert.equal(blocked.compatible, false)
  assert.equal(readCommunity(doc, { sourceId: 'test' }).offerings[0].compatible, undefined)
  install.dshEngines = '>=0.2.1-rc.5'
  assert.equal(read(doc).offerings[0].compatible, undefined)
  install.dshEngines = 'invalid'
  assert.equal(read(doc).offerings[0].compatible, false)
  install.dshEngines = 9
  assert.equal(read(doc).offerings.length, 0)
})

test('Brade uses only a screened DSH plugin and the confirmed name and exact registry version', () => {
  const doc = fixture('brade-registry')
  const [one] = doc.repos
  const bad = [
    { archived: true }, { topics: ['skill'] }, { risk_tier: 'risk' }, { risk_tier: 'caution' },
    { risk_tier: null }, { risk_at: '2025-01-01' }, { npm_pkg_name: 'another' }, { npm_version: 'latest' },
    { npm_version: null }, { html_url: 'https://github.com/Other/project' },
  ]
  doc.repos = [...bad.map((values) => ({ ...one, ...values })), one]
  const { offerings, skipped } = read(doc)
  assert.equal(skipped, bad.length)
  assert.deepEqual(offerings.map((o) => o.install.spec), ['dsh-project@1.2.3'])
  assert.equal(offerings[0].install.pinned, true)
})
