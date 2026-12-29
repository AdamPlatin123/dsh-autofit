// Local copies and real tarballs. All trials and model calls are scripted in memory.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { autofitPipeline, autofix, untar } from '../lib/autofix/index.js'

const host = { version: '0.3.0' }
const source = "ctx.tools.register({ name: 'lookup', parameters: { type: 'object' }, execute: async () => ({}) })\n"
const patch = 'insert:\n  - id: lookup\n    name: fixture\n'
const pkg = { name: 'fixture', version: '1.0.0+vendor.2', engines: { dsh: '>=0.1.7' }, dsh: { bundle: { patch: './loader.yml' } } }
const schemaFailure = { error: 'tool lookup: schema.additionalProperties must be explicitly true or false', codes: ['schema-additional-properties'] }
const outputFailure = { error: 'tool lookup must declare output { schema, render }', codes: ['tool-output-required'] }
const clientFailure = { error: 'pending (waiting for services: settingsScope, abc)', codes: ['missing-service'] }
const versionGate = { verdict: 'incompatible', host, codes: ['incompatible-version'], layers: {
  L1: { status: 'incompatible', requirements: { 'engines.dsh': '>=0.4.0', '@deepseek-ai/dsh-tools': '^0.4.0' } },
} }
const clean = { status: 'clean', failures: [] }
function load(error, side = 'host') {
  return { host, verdict: error ? 'fail' : 'pass', codes: error?.codes ?? [], layers: {
    L1: { status: 'installed', describe: { name: pkg.name, surfaces: ['host'] } },
    L2: { host: clean, client: { status: 'not-executed' }, ...(error ? { [side]: { status: 'failed', failures: [error] } } : {}) },
  } }
}
function fixture(t, results) {
  const root = mkdtempSync(path.join(tmpdir(), 'autofit-chain-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'fixture')
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg))
  writeFileSync(path.join(dir, 'loader.yml'), patch)
  writeFileSync(path.join(dir, 'index.js'), source)
  writeFileSync(path.join(dir, 'client.js'), "export const inject = ['settingsScope']\nctx.settingsScope.open()\n")
  const calls = []
  const events = []
  const options = {
    tmpRoot: root, outDir: path.join(root, 'repaired'), onEvent: (e) => events.push(e),
    probe: { exempt: true, phase: 'boot', home: dir },
    probeFn: async (spec, opts) => {
      assert.equal(opts.exempt, false)
      assert.equal(opts.phase, 'all')
      assert.equal(opts.home, undefined)
      const result = results[calls.length]
      calls.push(spec)
      assert.ok(result, 'unexpected extra trial')
      return { spec, ...result }
    },
  }
  const unpack = (file) => {
    const target = mkdtempSync(path.join(root, 'check-'))
    untar(file, target)
    return (name) => readFileSync(path.join(target, 'package', name), 'utf8')
  }
  return { dir, calls, options, events, unpack }
}

test('native version rejection and exempted probes never start a repair, regardless of contradictory pass', async (t) => {
  const exemption = load()
  exemption.layers.L1.exempted = { requirements: versionGate.layers.L1.requirements, runtime: host.version }
  for (const failure of [versionGate, exemption]) {
    const { dir, options, calls, events } = fixture(t, [failure, failure])
    const r = await autofitPipeline(dir, options)
    assert.equal(r.outcome, 'unfixable')
    assert.equal(r.install, undefined)
    assert.match(r.reason, /0\.3\.0.*engines\.dsh >=0\.4\.0.*plugin release/)
    assert.deepEqual(r.unresolved[0].requirements, versionGate.layers.L1.requirements)
    assert.ok(!events.some((e) => e.stage === 'unpack'))
    const cli = await autofix(dir, options)
    assert.equal(cli.verdict, 'incompatible')
    assert.equal(cli.artifact, null)
    assert.deepEqual(cli.changes, [])
    assert.deepEqual(calls, [dir, dir])
  }
})

test('CLI and UI stop before unpacking on unverified, collateral, environment or blocked build failures', async (t) => {
  for (const result of [
    { verdict: 'inconclusive' }, { verdict: 'installed' }, { verdict: 'infra-fail', codes: ['package-manager'] },
    { verdict: 'pass', layers: { L1: { status: 'installed' } } },
    { verdict: 'fail', layers: { L2: { host: { status: 'failed', failures: [], fatal: true } } } },
    load({ ...schemaFailure, collateral: true }),
    ...['not-bundle', 'unsupported-platform', 'install-unverified', 'host-exited', 'install-timeout', 'sidecar', 'network'].map(
      (code) => ({ ...load(schemaFailure), codes: [code] })),
    { verdict: 'fail', codes: ['native-build'], layers: { L1: { blockedBuilds: ['@s/native@1.2.0'] } } },
  ]) {
    const { dir, options, calls, events } = fixture(t, [result, result])
    const r = await autofitPipeline(dir, options)
    if (result.codes?.includes('native-build')) {
      assert.equal(r.outcome, 'needs-approval')
      assert.deepEqual(r.needsApproval[0].packages, ['@s/native'])
    } else assert.equal(r.outcome, 'unfixable')
    assert.equal(r.install, undefined)
    const cli = await autofix(dir, options)
    assert.equal(cli.artifact, null)
    assert.deepEqual(cli.changes, [])
    assert.deepEqual(calls, [dir, dir])
    assert.ok(!events.some((e) => e.stage === 'unpack'))
  }
})

test('an unrelated load failure without a model does not start a second fetch or a trial', async (t) => {
  const { dir, options, calls, events } = fixture(t, [load({ error: 'unknown entry error' })])
  const r = await autofitPipeline(dir, options)
  assert.equal(r.outcome, 'unfixed')
  assert.equal(r.unresolved[0].code, 'unknown-failure')
  assert.ok(!events.some((e) => e.stage === 'unpack'))
  assert.deepEqual(calls, [dir])
})

test('old plugin fixes progress through patch, schema and output errors; host-only clean retest suffices', async (t) => {
  const original = { verdict: 'fail', host, codes: ['legacy-patch-dialect'], layers: { L1: { status: 'error' } } }
  const { dir, options, calls, unpack } = fixture(t, [original, load(schemaFailure), load(outputFailure), load()])
  const r = await autofitPipeline(dir, options)
  assert.equal(r.outcome, 'fixed', r.reason)
  assert.equal(r.by, 'rules')
  assert.equal(calls.length, 4)
  assert.equal(calls.at(-1), r.install)
  assert.deepEqual(r.changes.map((c) => c.rule), ['patch-dialect', 'schema-additional-properties', 'tool-output'])
  const read = unpack(r.install)
  const installed = JSON.parse(read('package.json'))
  assert.equal(installed.version, '1.0.0+vendor.2.autofit.3')
  assert.deepEqual(installed.engines, pkg.engines)
  assert.match(read('index.js'), /parameters: \{ type: 'object', additionalProperties: true \}/)
  assert.match(read('index.js'), /output: \{ schema:/)
  assert.match(read('loader.yml'), /^- insert:/)
  assert.equal(readFileSync(path.join(dir, 'index.js'), 'utf8'), source)
  assert.equal(readFileSync(path.join(dir, 'loader.yml'), 'utf8'), patch)
})

test('unchanged failure is not packed or trialled again and never offered for installation', async (t) => {
  const { dir, options, calls } = fixture(t, [load(schemaFailure), load(schemaFailure)])
  const r = await autofix(dir, options)
  assert.equal(r.verdict, 'fail')
  assert.equal(r.artifact.usable, false)
  assert.equal(r.changes.length, 1)
  assert.equal(r.rounds.length, 2)
  assert.equal(calls.length, 2)
  assert.equal(r.unresolved[0].code, 'schema-additional-properties')
})

test('retest must verify the client that failed, the same host and the actual repaired artifact', async (t) => {
  const mismatch = load()
  mismatch.layers.L1.describe.version = pkg.version
  for (const result of [
    load(), { ...load(), host: { version: '0.4.0' } }, mismatch, { ...load(), spec: 'another-artifact' },
    { ...load(), verdict: 'installed' }, { ...load(), verdict: 'inconclusive' }, versionGate,
  ]) {
    const { dir, options, events, calls } = fixture(t, [load(clientFailure, 'client'), result])
    const r = await autofitPipeline(dir, { ...options, model: { provider: 'stub' }, llm: {} })
    assert.equal(r.outcome, 'unfixable', r.reason)
    assert.equal(r.changes[0].rule, 'service-rename')
    assert.equal(r.install, undefined)
    assert.equal(calls.length, 2)
    assert.ok(!events.some((e) => e.stage === 'agent'))
  }
  const pass = load()
  pass.layers.L2.client = clean
  const { dir, options } = fixture(t, [load(clientFailure, 'client'), pass])
  const r = await autofix(dir, options)
  assert.equal(r.verdict, 'fixed')
  assert.equal(r.artifact.usable, true)
})

function agent() {
  return { model: { provider: 'stub', model: 'script' }, llm: {
    async *stream() {
      const script = [['replace_in_file', { path: 'index.js', old_text: 'async () => ({})', new_text: 'async () => ({ ok: true })' }],
        ['run_trial', {}], ['finish', { summary: 'verified' }]]
      for (const [index, [name, args]] of script.entries()) yield { type: 'block-end', block: { type: 'tool-call', id: String(index), name, arguments: JSON.stringify(args) } }
    },
  } }
}

test('a passing agent repair still needs user review and carries its audited diff', async (t) => {
  const { dir, options, unpack } = fixture(t, [load({ error: 'unexpected result' }), load()])
  const r = await autofitPipeline(dir, { ...options, ...agent() })
  assert.equal(r.outcome, 'fixed', r.reason)
  assert.equal(r.by, 'agent')
  assert.equal(r.review, true)
  assert.match(r.diff, /ok: true/)
  assert.equal(unpack(r.install)('autofit.diff'), r.diff)
  assert.equal(readFileSync(path.join(dir, 'index.js'), 'utf8'), source)
})

test('a blocked build discovered after a proposed agent edit stops for approval', async (t) => {
  const blocked = { verdict: 'fail', codes: ['native-build'], layers: { L1: { blockedBuilds: ['pty@1.0.0'] } } }
  const { dir, options, calls } = fixture(t, [load({ error: 'unexpected result' }), blocked])
  const r = await autofitPipeline(dir, { ...options, ...agent() })
  assert.equal(r.outcome, 'needs-approval', r.reason)
  assert.equal(r.install, undefined)
  assert.equal(calls.length, 2)
})
