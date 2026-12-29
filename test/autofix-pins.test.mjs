// Registry metadata, bytes and DSH probes are all local fixtures.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { autofitPipeline, autofix, packDir, testedSpec, untar } from '../lib/autofix/index.js'
import { fetchTarball, pickVersion } from '../lib/autofix/fetch.js'

function passed(spec, name, version) {
  return { spec, verdict: 'pass', codes: [], layers: {
    L1: { status: 'installed', describe: { name, version } },
    L2: { host: { status: 'clean' } },
  } }
}

test('plain, scoped, tagged and range installs pin the exact version that passed', async () => {
  for (const [request, name, version, expected] of [
    ['p', 'p', '1.2.3', 'p@1.2.3'],
    ['p@latest', 'p', '1.2.3+vendor.4', 'p@1.2.3+vendor.4'],
    ['@org/p@next', '@org/p', '2.0.0-rc.2', '@org/p@2.0.0-rc.2'],
    ['npm:@org/p@^1', '@org/p', '1.2.3', 'npm:@org/p@1.2.3'],
    ['p@>=1.0.0 <2.0.0', 'p', '1.2.3', 'p@1.2.3'],
    ['p@1.2.3', 'p', '1.2.3', 'p@1.2.3'],
  ]) {
    const options = { probeFn: async (spec) => passed(spec, name, version) }
    const job = await autofitPipeline(request, options)
    assert.equal(job.install, expected, request)
    const cli = await autofix(request, options)
    assert.equal(cli.spec, request)
    assert.equal(cli.install, expected, request)
  }
})

test('matching manifest names never turn files, git, URLs, workspace or aliases into registry installs', async () => {
  for (const spec of [
    'file:p', 'file:../p.tgz', './p', '/tmp/p', 'C:\\plugins\\p.tgz', 'p.tgz', 'p.tar.gz',
    'github:owner/p', 'owner/p#main', 'git+https://example.invalid/p.git#abc', 'git@example.invalid:user/p.git',
    'https://example.invalid/p.tgz', 'p@npm:other@latest', '@scope/p@npm:@another/p@^1', 'p@file:./p',
    'p@workspace:*', 'p@github:owner/p', 'npm:p@npm:other',
  ]) {
    const r = await autofitPipeline(spec, { probeFn: async (s) => passed(s, 'p', '1.0.0') })
    assert.equal(r.install, spec, spec)
  }
})

test('identity mismatch, incompatible range or unproved floating version never triggers install or fallback fetch', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected request') })
  for (const [spec, name, version] of [
    ['p@latest', 'other', '1.0.0'], ['p@latest', 'p', undefined], ['p@^1', 'p', '2.0.0'],
    ['p@1.0.0', 'p', '1.0.1'], ['p@next', 'p', 'git:other'],
  ]) {
    const r = await autofitPipeline(spec, { probeFn: async (s) => passed(s, name, version) })
    assert.equal(r.outcome, 'unfixable', spec)
    assert.equal(r.install, undefined)
    assert.match(r.reason, /exact package@version/)
  }
  const error = { verdict: 'fail', codes: ['legacy-patch-dialect'], layers: { L1: { status: 'error' } } }
  const r = await autofix('p@latest', { probeFn: async () => error })
  assert.equal(r.verdict, 'fail', 'preserve an observed failure even when its version cannot be pinned')
  assert.equal(r.unresolved[0].code, 'unresolved-version')
  assert.equal(r.artifact, null)
  assert.equal(testedSpec('p@1.2.3', null), 'p@1.2.3', 'an explicit version is usable even before L1 can describe it')
  assert.equal(pickVersion({ versions: {}, 'dist-tags': { '1.2.3': '2.0.0' } }, '1.2.3', null), null)
  await assert.rejects(fetchTarball('p@npm:other', ''), /plain npm/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('repair downloads the tested version after dist-tag drift and records the pinned provenance', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'autofit-pins-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'package')
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@org/p', version: '1.2.3' }))
  writeFileSync(path.join(dir, 'index.js'), "ctx.tools.register({name:'t', parameters:{type:'object'}, execute(){}})\n")
  const tarball = path.join(root, 'source.tgz')
  packDir(dir, tarball)
  const requests = []
  const registry = 'https://fixture.invalid'
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url)
    if (url === registry + '/@org%2Fp') return Response.json({
      'dist-tags': { latest: '2.0.0' },
      versions: {
        '1.2.3': { dist: { tarball: registry + '/tested.tgz' } },
        '2.0.0': { dist: { tarball: registry + '/newest.tgz' } },
      },
    })
    if (url === registry + '/tested.tgz') return new Response(readFileSync(tarball))
    throw Error('unexpected request: ' + url)
  })
  const options = {
    tmpRoot: root, outDir: path.join(root, 'repaired'), probe: { env: { npm_config_registry: registry } },
    probeFn: async (spec) => {
      if (spec !== '@org/p@latest') return passed(spec, '@org/p', '1.2.3+autofit.1')
      const failure = passed(spec, '@org/p', '1.2.3')
      failure.verdict = 'fail'
      failure.layers.L2.host = { status: 'failed', failures: [
        { error: 'tool t: schema.additionalProperties must be explicitly true or false' },
      ] }
      return failure
    },
  }
  const job = await autofitPipeline('@org/p@latest', options)
  assert.equal(job.outcome, 'fixed', job.reason)
  const cli = await autofix('@org/p@latest', options)
  assert.equal(cli.verdict, 'fixed', cli.error)
  for (const artifact of [job.artifact, cli.artifact]) {
    const target = mkdtempSync(path.join(root, 'inspect-'))
    untar(artifact.file, target)
    const manifest = JSON.parse(readFileSync(path.join(target, 'package', 'package.json')))
    assert.equal(manifest.autofit.from, '@org/p@1.2.3')
    assert.equal(manifest.version, '1.2.3+autofit.1')
  }
  assert.deepEqual(requests, [registry + '/@org%2Fp', registry + '/tested.tgz', registry + '/@org%2Fp', registry + '/tested.tgz'])
})

test('a release asset must describe the expected plugin and version before installation', async () => {
  const spec = 'https://github.com/team/demo/releases/download/v1.2.3/demo-1.2.3.tgz'
  const expected = { name: 'demo', version: '1.2.3' }
  const check = (name, version) => autofitPipeline(spec, {
    probe: { expected }, probeFn: async value => passed(value, name, version),
  })
  assert.equal((await check('demo', '1.2.3')).install, spec)
  for (const args of [['another', '1.2.3'], ['demo', '1.2.4']]) {
    const result = await check(...args)
    assert.equal(result.install, undefined)
    assert.ok(result.final.codes.includes('trial-mismatch'))
  }
})
