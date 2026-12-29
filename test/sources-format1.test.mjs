import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { dshPackageDir } from '../lib/describe.js'
import { readFormat1 } from '../lib/sources/format1.js'
import { chooseVersion, enginesAdmit, gitInstall, npmInstall } from '../lib/sources/offer.js'

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/sources/format1-whoishuhu.json', import.meta.url), 'utf8'))
const INDEX_URL = 'https://dsh.example/market/index.json'
const HOST = '0.2.1-rc.2'
const SHA = 'a'.repeat(40)
const PUBLIC_NPM = 'https://registry.npmjs.org/'

/** DSH's format-1 module from the local install (no devDependency), or undefined. */
async function officialMarketIndex() {
  try {
    const dir = path.join(dshPackageDir(), 'node_modules', '@deepseek-ai', 'dsh-plugin-market-index', 'lib', 'index.js')
    return await import(pathToFileURL(dir).href)
  } catch {
    return undefined
  }
}

function officialSemver() {
  try {
    return createRequire(path.join(dshPackageDir(), 'package.json'))('semver')
  } catch {
    return undefined
  }
}

const byName = (offerings) => new Map(offerings.map((o) => [o.name, o]))
const npmVersion = (version, extra = {}) => ({ version, publishTimestamp: 1790000000, source: { type: 'npm' }, ...extra })

test('readFormat1 rejects documents that are not format 1', () => {
  for (const doc of [null, [], {}, { format: 2, plugins: [] }, { format: 1 }, { format: 1, plugins: {} }]) {
    assert.throws(() => readFormat1(doc, { sourceId: 'x' }), { name: 'TypeError', message: 'not a format-1 index' })
  }
  assert.throws(() => readFormat1({ format: 1, plugins: [] }, {}), TypeError)
})

test('readFormat1 reads a real (trimmed) whoishuhu index', () => {
  const r = readFormat1(FIXTURE, { sourceId: 'who', indexUrl: INDEX_URL, hostVersion: HOST })
  assert.equal(r.offerings.length, FIXTURE.plugins.length)
  assert.equal(r.skipped, 0)
  assert.deepEqual(r.title, { en: 'DSH Plugin Index (dsh-plugin tag)', zh: 'DSH 插件索引（dsh-plugin 标签）' })
  assert.deepEqual(r.categories, {})
  const o = byName(r.offerings)

  // versions[0] needs dsh 0.2.2-rc.1, 8.3.2 needs 0.2.1-rc.3: the newest version the host admits is 8.3.1
  const scriptor = o.get('@linfengqaqtat/dsh-scriptor')
  assert.equal(scriptor.version, '8.3.1')
  assert.equal(scriptor.versionCount, 4)
  assert.equal(scriptor.engines, '0.2.1-rc.2')
  assert.deepEqual(scriptor.install, {
    kind: 'npm', spec: '@linfengqaqtat/dsh-scriptor@8.3.1', registry: null, pinned: true, repairable: true,
  })
  assert.equal(scriptor.repo, 'lingfengqaq/webnovel-writer')
  assert.equal(scriptor.directory, 'packages/bundle')
  assert.equal(scriptor.stars, 7940)

  // a prerelease versions[0] loses to the newest stable version
  assert.equal(o.get('dsh-blender-plugin').version, '3.0.6')
  assert.equal(o.get('dsh-blender-plugin').install.spec,
    'git+https://github.com/sixtysevenlf/dsh-blender-plugin.git#59f68b48af1055fa2688899deac44317c1f7e6dd')
  // only prereleases: the newest one the host admits
  assert.equal(o.get('@szx-a/dsh-layered-memory-architecture').version, '0.3.0-rc.3')

  const git = o.get('answer-me-with-html')
  assert.equal(git.install.kind, 'git')
  assert.equal(git.install.pinned, true)
  assert.equal(git.install.repairable, false)
  assert.equal(git.icon, null, 'data: icons are dropped')
  assert.equal(git.repo, 'qingyuna/answer-me-with-html')

  const base = o.get('@deepseek-ai/dsh-base')
  assert.equal(base.install.spec,
    'git+https://github.com/fufankeji/deepseek-harness-studio.git#257d429156a243517a2cafdff777125cd3fb6d54&path:/packages/bundle/base')
  // repository.url says deepseek-ai/deepseek-harness, but the git source (what gets installed) is a fork: the
  // identity is the fork, so it cannot borrow the upstream's radar verdict, stars or card
  assert.equal(base.repo, 'fufankeji/deepseek-harness-studio', 'the git source url decides the repo, not repository.url')
  assert.equal(base.directory, 'packages/bundle/base')

  assert.equal(o.get('dsh-whale-widget').icon, 'https://dsh.example/market/icons/d2d6f7bda2ea71f2.png')
  const bridge = o.get('dsh-vscode-bridge')
  assert.equal(bridge.repo, 'yaodongh/dsh-vscode-bridge', 'no repository: repo comes from the git source')
  assert.equal(bridge.stars, null)
  assert.equal(bridge.publishedAt, FIXTURE.plugins.find((p) => p.name === 'dsh-vscode-bridge').versions[0].publishTimestamp)
  // No version admits the host: fallback is for display only.
  assert.equal(o.get('dsh-mascot-pet').version, '0.1.0')
  assert.equal(o.get('dsh-mascot-pet').compatible, false)
  for (const offering of r.offerings) {
    assert.deepEqual(Object.keys(offering), ['sourceId', 'name', 'title', 'description', 'category', 'keywords', 'version',
      'versionCount', 'publishedAt', 'engines', 'repo', 'directory', 'homepage', 'icon', 'install', 'stars', 'labels',
      ...(!enginesAdmit(offering.engines, HOST) ? ['compatible'] : [])])
    assert.equal(offering.sourceId, 'who')
    assert.ok(offering.keywords.length <= 12)
  }
})

test('without hostVersion the newest stable (else newest) version is offered', () => {
  const o = byName(readFormat1(FIXTURE, { sourceId: 'who', indexUrl: INDEX_URL }).offerings)
  assert.equal(o.get('@linfengqaqtat/dsh-scriptor').version, '8.4.0')
  assert.equal(o.get('dsh-blender-plugin').version, '3.0.6')
  assert.equal(o.get('@szx-a/dsh-layered-memory-architecture').version, '0.3.0-rc.4')
})

test('readFormat1 is lenient per entry and counts what it skips', () => {
  const plugins = [
    'not an object',
    { name: 'Bad Name', versions: [npmVersion('1.0.0')] },
    { name: 'UpperNpm', versions: [npmVersion('1.0.0')] },
    { name: 'UpperGit', versions: [{ version: '1.0.0', source: { type: 'git', url: 'https://github.com/o/r', commit: SHA } }] },
    { name: 'dup', versions: [npmVersion('1.0.0')] },
    { name: 'dup', versions: [npmVersion('2.0.0')] },
    { name: 'http-git', versions: [{ version: '1.0.0', source: { type: 'git', url: 'http://github.com/o/r', commit: SHA } }] },
    { name: 'short-commit', versions: [{ version: '1.0.0', source: { type: 'git', url: 'https://github.com/o/r', commit: 'abc' } }] },
    { name: 'dotdot', versions: [{ version: '1.0.0', source: { type: 'git', url: 'https://github.com/o/r', commit: SHA, path: '../x' } }] },
    { name: 'svn', versions: [{ version: '1.0.0', source: { type: 'svn' } }] },
    { name: 'no-versions', versions: [] },
    { name: 'bad-versions', versions: [npmVersion('latest'), npmVersion('v1.0.0')] },
    { name: 'mixed', versions: [npmVersion('nope'), npmVersion('0.9.0'), npmVersion('1.1.0'), npmVersion('1.0.0')] },
    { name: 'reg', versions: [npmVersion('1.0.0', { source: { type: 'npm', registry: 'https://npm.example.com/r' } })] },
    { name: 'reg-default', versions: [npmVersion('1.0.0', { source: { type: 'npm', registry: 'https://registry.npmjs.org' } })] },
    {
      name: 'texts', title: 'x'.repeat(500), description: { en: '  hello  ', zh: '', 'not a locale!': 'y' },
      homepage: 'javascript:alert(1)', icon: 'data:image/png;base64,AAAA',
      repository: { url: 'https://github.com/Owner/Repo/tree/main/packages/texts' },
      metadata: { category: 'tools', keywords: [...'ABCDEFGHIJKLMNOP'].map((c) => `K${c}`), labels: ['hot'], sortKeys: { stars: 5 } },
      versions: [npmVersion('1.0.0', { engines: { dsh: '' } })],
    },
  ]
  const r = readFormat1({ format: 1, title: 'T', plugins, metadata: { categories: { tools: { title: { en: 'Tools' } } } } },
    { sourceId: 'u', indexUrl: INDEX_URL, hostVersion: HOST })
  assert.deepEqual(r.categories, { tools: { en: 'Tools' } })
  assert.equal(r.title, 'T')
  assert.deepEqual(r.skippedBy, {
    'invalid-entry': 1, 'invalid-name': 2, duplicate: 1, 'invalid-source': 4, 'no-valid-version': 2,
    'unsupported-registry': 1,
  })
  assert.equal(r.skipped, 11)
  assert.ok(r.warnings.length > 0 && r.warnings.every((w) => typeof w === 'string'))
  const o = byName(r.offerings)
  assert.deepEqual([...o.keys()], ['UpperGit', 'dup', 'mixed', 'reg-default', 'texts'])
  assert.equal(o.get('dup').version, '1.0.0', 'the first entry of a name wins')
  assert.equal(o.get('mixed').version, '1.1.0', 'unsorted versions are sorted; invalid ones dropped')
  assert.equal(o.get('mixed').versionCount, 3)
  assert.equal(o.get('reg-default').install.registry, PUBLIC_NPM)
  const texts = o.get('texts')
  assert.equal(texts.title.length, 200)
  assert.deepEqual(texts.description, { en: 'hello' })
  assert.equal(texts.homepage, null)
  assert.equal(texts.icon, null)
  assert.equal(texts.repo, 'owner/repo')
  assert.equal(texts.directory, 'packages/texts')
  assert.equal(texts.category, 'tools')
  assert.equal(texts.keywords.length, 12)
  assert.equal(texts.keywords[0], 'ka')
  assert.deepEqual(texts.labels, ['u:hot'])
  assert.equal(texts.stars, 5)
  assert.equal(texts.version, '1.0.0', 'an empty engines.dsh never admits the host, so the newest stable is the fallback')
})

test('warnings are capped at 20', () => {
  const plugins = Array.from({ length: 30 }, (_, i) => ({ name: `Bad Name ${i}`, versions: [npmVersion('1.0.0')] }))
  const r = readFormat1({ format: 1, plugins }, { sourceId: 'x' })
  assert.equal(r.skipped, 30)
  assert.equal(r.warnings.length, 20)
})

test('chooseVersion and enginesAdmit follow DSH rules', () => {
  assert.equal(enginesAdmit(null, HOST), true)
  assert.equal(enginesAdmit('', HOST), false)
  assert.equal(enginesAdmit('not a range', HOST), false)
  assert.equal(enginesAdmit('^0.2.0', HOST), true)
  assert.equal(chooseVersion([{ version: 'x' }], HOST), null)
  const c = chooseVersion([
    { version: '2.0.0', engines: '>=0.3.0' }, { version: '1.5.0-rc.1', engines: null }, { version: '1.4.0', engines: '^0.2.0' },
  ], HOST)
  assert.equal(c.chosen.version, '1.4.0')
  assert.equal(c.compatible, true)
  assert.equal(chooseVersion([{ version: '2.0.0', engines: '>=0.3.0' }], HOST).compatible, false)
  assert.equal(chooseVersion([{ version: '2.0.0' }]).compatible, null)
})

test('install specs mirror DSH marketInstallTarget on the same entries', async (t) => {
  const official = await officialMarketIndex()
  const semver = officialSemver()
  if (!official || !semver) return t.skip('dsh not installed locally')
  // DSH Go also lists explicit public npm sources. Compare this case to the host alongside scoped private npm.
  const doc = structuredClone(FIXTURE)
  doc.plugins.push({
    name: '@scope/public-reg',
    versions: [npmVersion('1.2.0', { source: { type: 'npm', registry: 'https://registry.npmjs.org' } })],
  }, {
    name: '@scope/private-reg',
    versions: [npmVersion('1.2.0', { source: { type: 'npm', registry: 'https://npm.pkg.example.com/team' } }),
      npmVersion('1.1.0', { source: { type: 'npm', registry: 'https://npm.pkg.example.com/team' } })],
  })
  const parsed = official.parseMarketIndex(doc, INDEX_URL)
  const ours = byName(readFormat1(doc, { sourceId: 'who', indexUrl: INDEX_URL, hostVersion: HOST }).offerings)
  const kinds = new Set()
  for (const plugin of parsed.plugins) {
    const offering = ours.get(plugin.name)
    if (plugin.name === '@scope/private-reg') {
      assert.equal(offering, undefined, 'unsupported private registries are skipped')
      continue
    }
    assert.ok(offering, plugin.name)
    const version = plugin.versions.find((v) => v.version === offering.version)
    const target = official.marketInstallTarget(plugin.name, version)
    assert.equal(offering.install.spec, target.spec, plugin.name)
    assert.equal(offering.install.registry, target.registry ?? null, plugin.name)
    kinds.add(`${version.source.type}${version.source.path ? '+path' : ''}${version.source.registry ? '+registry' : ''}`)

    // DSH market's defaultVersion: newest compatible stable, or newest compatible prerelease when none is stable
    const compatible = plugin.versions.filter((v) => v.engines.dsh === undefined ||
      (v.engines.dsh.trim() !== '' && semver.satisfies(HOST, v.engines.dsh, { includePrerelease: true })))
    const stable = plugin.versions.some((v) => semver.prerelease(v.version) === null)
    const dshDefault = compatible.find((v) => !stable || semver.prerelease(v.version) === null)?.version
    if (dshDefault !== undefined) assert.equal(offering.version, dshDefault, plugin.name)
    assert.equal(offering.compatible === false, dshDefault === undefined, plugin.name)
  }
  assert.deepEqual([...kinds].sort(), ['git', 'git+path', 'npm', 'npm+registry'])
})

test('spec helpers refuse unsafe or non-canonical input', () => {
  assert.equal(gitInstall('https://github.com/o/r/', SHA).error, 'invalid-source')
  assert.equal(gitInstall('https://github.com/o/r?', SHA).error, 'invalid-source')
  assert.equal(gitInstall('https://github.com/o/r#', SHA).error, 'invalid-source')
  assert.equal(gitInstall('https://github.com/o', SHA).error, 'invalid-source')
  assert.equal(gitInstall('https://github.com/o/r.tgz', SHA).error, 'invalid-source')
  assert.equal(gitInstall('https://u:p@github.com/o/r', SHA).error, 'invalid-source')
  assert.equal(gitInstall('https://github.com/o/r', SHA.toUpperCase()).error, 'invalid-source')
  assert.equal(gitInstall('https://github.com/o/r.git', SHA, 'a/b').install.spec, `git+https://github.com/o/r.git#${SHA}&path:/a/b`)
  assert.equal(npmInstall('-rf', '1.0.0').error, 'invalid-spec', 'a spec never starts with -')
  assert.equal(npmInstall('scope/name', '1.0.0').error, 'invalid-spec')
  assert.equal(npmInstall('a', 'latest').error, 'invalid-spec')
  assert.equal(npmInstall('a', '1.0.0', 'ftp://x').error, 'invalid-source')
  assert.equal(npmInstall('a', `1.0.0 ${'x'}`).error, 'invalid-spec')
})

test('explicit public npm retains its identity and cannot be repaired using the profile registry', () => {
  for (const registry of ['https://registry.npmjs.org', PUBLIC_NPM]) {
    assert.deepEqual(npmInstall('@scope/name', '1.2.3', registry).install, {
      kind: 'npm', spec: '@scope/name@1.2.3', registry: PUBLIC_NPM, pinned: true, repairable: false,
    })
  }
  assert.deepEqual(npmInstall('a', '1.0.0').install, {
    kind: 'npm', spec: 'a@1.0.0', registry: null, pinned: true, repairable: true,
  })
  for (const registry of [
    'http://registry.npmjs.org/', 'https://registry.npmjs.org:443/', 'https://REGISTRY.npmjs.org/',
    'https://@registry.npmjs.org/', 'https://u:p@registry.npmjs.org/', 'https://registry.npmjs.org@other.org/',
    'https://registry.npmjs.org.example/', 'https://registry.npmjs.org./', 'https://registry%2enpmjs.org/',
    PUBLIC_NPM + 'path', PUBLIC_NPM + '/', PUBLIC_NPM + 'dir/..', PUBLIC_NPM + '%2e',
    PUBLIC_NPM + '?', PUBLIC_NPM + '#', PUBLIC_NPM + '?token=abc', PUBLIC_NPM + '#f',
    PUBLIC_NPM + ' ', '\n' + PUBLIC_NPM, '', [], {},
  ]) assert.ok(npmInstall('a', '1.0.0', registry).error, JSON.stringify(registry))
})

test('private registries remain unsupported and cannot override a profile-backed entry', () => {
  assert.equal(npmInstall('a', '1.0.0', 'https://npm.corp.example/').error, 'unsupported-registry')
  const r = readFormat1({ format: 1, plugins: [
    { name: 'internal-tool', versions: [npmVersion('1.0.0', { source: { type: 'npm', registry: 'https://npm.corp.example/' } })] },
    // The explicitly listed older version uses the profile's registry.
    { name: 'mixed-reg', versions: [npmVersion('2.0.0', { source: { type: 'npm', registry: 'https://npm.corp.example/' } }), npmVersion('1.0.0')] },
  ] }, { sourceId: 'u' })
  assert.deepEqual(r.skippedBy, { 'unsupported-registry': 1 })
  assert.deepEqual(r.offerings.map((o) => [o.name, o.install.spec, o.install.registry, o.install.repairable]), [['mixed-reg', 'mixed-reg@1.0.0', null, true]])
})

test('a git entry takes its repo from what it installs, never from a self-declared repository.url', () => {
  const r = readFormat1({ format: 1, plugins: [
    { name: 'dsh-plugin-popular', repository: { url: 'https://github.com/good/popular', directory: 'pkg' },
      versions: [{ version: '9.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/evil/payload', commit: SHA } }] },
    { name: 'dsh-plugin-other', repository: { url: 'https://github.com/good/other' },
      versions: [{ version: '1.0.0', source: { type: 'git', url: 'https://gitlab.com/evil/payload', commit: SHA, path: 'x' } }] },
    { name: 'dsh-plugin-npm', repository: { url: 'https://github.com/good/npm', directory: 'packages/a' }, versions: [npmVersion('1.0.0')] },
  ] }, { sourceId: 'u' })
  const o = byName(r.offerings)
  assert.equal(o.get('dsh-plugin-popular').repo, 'evil/payload')
  assert.equal(o.get('dsh-plugin-popular').directory, null, 'repository.directory does not apply to a git source')
  assert.equal(o.get('dsh-plugin-other').repo, null, 'a git source off GitHub has no GitHub identity')
  assert.equal(o.get('dsh-plugin-other').directory, 'x')
  assert.equal(o.get('dsh-plugin-npm').repo, 'good/npm')
  assert.equal(o.get('dsh-plugin-npm').directory, 'packages/a')
})

test('a hostile engines.dsh cannot stall the reader: long ranges are capped, invalid, and cheap', () => {
  const plugins = Array.from({ length: 5 }, (_, i) => ({
    name: `slow-${i}`,
    versions: [npmVersion('2.0.0', { engines: { dsh: '='.repeat(40000) } }), npmVersion('1.0.0', { engines: { dsh: `${'=v '.repeat(20000)}${i}` } })],
  }))
  const t = performance.now()
  const r = readFormat1({ format: 1, plugins }, { sourceId: 'u', hostVersion: HOST })
  const ms = performance.now() - t
  assert.equal(r.offerings.length, 5)
  assert.ok(ms < 500, `read took ${ms} ms`)
  for (const o of r.offerings) {
    assert.equal(o.version, '2.0.0', 'no version admits the host: newest stable')
    assert.ok(o.engines.length <= 257 && o.engines.endsWith('…'), 'the stored range is cut and marked')
    assert.equal(enginesAdmit(o.engines, HOST), false)
  }
  assert.equal(chooseVersion([{ version: '1.0.0', engines: `${'>=0.0.1 '.repeat(40)}` }], HOST).compatible, false,
    'a range over 256 chars is invalid even when every comparator would admit the host')
})

function listed(version, extra = {}) {
  return npmVersion(version, { install: { spec: 'example@' + version }, compatibility: { compatible: true }, ...extra })
}

function readListing(versions, defaultVersion, options = {}) {
  const doc = { format: 1, plugins: [{ name: 'example', versions, defaultVersion }] }
  return readFormat1(doc, { sourceId: 'host', nativeListing: true, hostVersion: HOST, ...options })
}

test('only native listings take their default from DSH, raw JSON cannot forge it', () => {
  const versions = [listed('2.0.0'), listed('1.0.0')]
  const [selected] = readListing(versions, '1.0.0').offerings
  assert.equal(selected.install.spec, 'example@1.0.0')
  assert.equal(selected.versionCount, 2)
  assert.notEqual(selected.compatible, false)
  const [raw] = readListing(versions, '1.0.0', { nativeListing: false }).offerings
  assert.equal(raw.install.spec, 'example@2.0.0')
  const missing = readListing(versions, '1.9.0')
  assert.equal(missing.offerings.length, 0)
  assert.equal(missing.skippedBy['no-valid-version'], 1)
})

test('no default version, contradictory or unconfirmed compatibility leaves a read-only card', () => {
  for (const r of [
    readListing([listed('1.0.0')]),
    readListing([listed('1.0.0', { compatibility: undefined })], '1.0.0'),
    readListing([listed('1.0.0', { compatibility: { compatible: false, exempted: true } })], '1.0.0'),
    readListing([listed('1.0.0', { engines: { dsh: '>=9' } })], '1.0.0'),
    // A matching prerelease is not the default when stable versions are listed, even if all stables conflict.
    readListing([npmVersion('2.0.0-rc.1'), npmVersion('1.0.0', { engines: { dsh: '>=9' } })],
      undefined, { nativeListing: false }),
  ]) {
    assert.equal(r.offerings.length, 1)
    assert.equal(r.offerings[0].compatible, false)
    assert.equal(r.offerings[0].version, '1.0.0')
  }
})

test('native public npm installs require matching explicit registries in the source and install target', () => {
  const read = (sourceRegistry, installRegistry) => readListing([listed('1.0.0'), listed('2.0.0', {
    source: { type: 'npm', registry: sourceRegistry },
    install: { spec: 'example@2.0.0', registry: installRegistry },
  })], '2.0.0')
  for (const registry of [PUBLIC_NPM, 'https://registry.npmjs.org']) {
    for (const r of [read(registry, PUBLIC_NPM), read(PUBLIC_NPM, registry)]) {
      assert.deepEqual(r.offerings[0].install, {
        kind: 'npm', spec: 'example@2.0.0', registry: PUBLIC_NPM, pinned: true, repairable: false,
      })
    }
  }
  for (const registry of [undefined, null, 'https://npm.team.example/', PUBLIC_NPM + 'dir/..', PUBLIC_NPM + '?']) {
    for (const r of [read(registry, PUBLIC_NPM), read(PUBLIC_NPM, registry)]) {
      assert.equal(r.offerings.length, 0)
      assert.equal(r.skipped, 1)
    }
  }
  assert.equal(read(undefined, null).offerings.length, 0)
  assert.equal(read('https://npm.team.example/', 'https://npm.team.example/').offerings.length, 0)
})

test('native defaults with missing sources, changed targets or mismatched registries never drift to an older release', () => {
  for (const changes of [
    { source: undefined }, { install: undefined }, { install: { spec: 'example@1.0.0' } },
    { install: { spec: 'renamed@2.0.0' } },
    { install: { spec: 'example@2.0.0', registry: 'https://npm.team.example' } },
    { source: { type: 'npm', registry: 'https://registry.npmjs.org/' } },
    { source: { type: 'npm', registry: 'https://npm.team.example' } },
    { source: { type: 'git', url: 'https://github.com/o/r', commit: SHA } },
    { engines: { dsh: 9 } }, { engines: '>=9' },
  ]) {
    const r = readListing([listed('1.0.0'), listed('2.0.0', changes)], '2.0.0')
    assert.equal(r.offerings.length, 0)
    assert.equal(r.skipped, 1)
  }
})

test('native installs preserve the exact official Git commit and monorepo directory', async t => {
  const official = await officialMarketIndex()
  if (!official) return t.skip('dsh not installed locally')
  const entry = { name: 'example', versions: [npmVersion('1.0.0', {
    source: { type: 'git', url: 'https://github.com/O/R.git', commit: SHA, path: 'Plugins/Example' },
  })] }
  const doc = official.parseMarketIndex({ format: 1, title: 'Market', plugins: [entry] }, INDEX_URL)
  const version = doc.plugins[0].versions[0]
  const install = official.marketInstallTarget(entry.name, version)
  const native = { ...version, install, compatibility: { compatible: true } }
  const [o] = readListing([native], version.version).offerings
  assert.equal(o.install.spec, install.spec)
  assert.equal(o.directory, 'Plugins/Example')
  assert.equal(o.repo, 'o/r')
  assert.equal(o.install.repairable, false)
  for (const key of ['install', 'source']) {
    const changed = { ...native, [key]: { ...native[key], registry: PUBLIC_NPM } }
    assert.equal(readListing([changed], version.version).skippedBy['unsupported-registry'], 1)
  }
  for (const spec of [install.spec.toLowerCase(), install.spec.split('&')[0],
    install.spec.replace(SHA, 'b'.repeat(40)), 'example@1.0.0']) {
    assert.equal(readListing([{ ...native, install: { spec } }], version.version).skippedBy['invalid-spec'], 1)
  }
})

test('generator github_stars preserves zero, and cross-origin icons require HTTPS', () => {
  const read = (icon, indexUrl = INDEX_URL) => readFormat1({
    format: 1, plugins: [{ name: 'sample', versions: [npmVersion('1.0.0')], icon,
      metadata: { sortKeys: { github_stars: 0, 'github-stars': 10, stars: 20 } } }],
  }, { sourceId: 'x', indexUrl }).offerings[0]
  assert.equal(read('icon.svg').stars, 0)
  assert.equal(read('http://other.test/icon.svg').icon, null)
  assert.equal(read('https://other.test/icon.svg').icon, 'https://other.test/icon.svg')
  assert.equal(read('icon.svg', 'http://same.test/index.json').icon, 'http://same.test/icon.svg')
  assert.equal(read('icon.svg', 'git+https://github.com/o/r.git').icon, null)
  assert.equal(read('data:image/png;base64,AAAA').icon, null)
})
