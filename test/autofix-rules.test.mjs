// Repair rules on snippets taken from the plugins they were reproduced on (.lab/RESULTS.md).
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fixPatchDialect, fixSchemaAdditionalProperties, fixServiceRenames, fixToolOutput, residuals, widenRequirements } from '../lib/autofix/rules.js'

function pkgDir(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'autofit-rule-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
  return dir
}
const read = (dir, f) => readFileSync(path.join(dir, f), 'utf8')

test('reported peer requirements remain unchanged, including DSH peers', () => {
  const dir = pkgDir({ 'package.json': { name: 'dsh-period-report', version: '0.2.1', peerDependencies: { '@deepseek-ai/cordis': '^4.0.1', '@deepseek-ai/dsh-tools': '^0.1.0-rc.6' } } })
  const c = widenRequirements(dir, { host: { version: '0.2.1-rc.2' }, layers: { L1: { requirements: { '@deepseek-ai/dsh-tools': '^0.1.0-rc.6' } } } })
  const pkg = JSON.parse(read(dir, 'package.json'))
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-tools'], '^0.1.0-rc.6')
  assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '^4.0.1')
  assert.deepEqual(c, [])
  rmSync(dir, { recursive: true })
})

test('a newer engines.dsh minimum must be respected (rc.3 on rc.2)', () => {
  const dir = pkgDir({ 'package.json': { name: 'dsh-dingtalk', engines: { dsh: '>=0.2.1-rc.3' } } })
  widenRequirements(dir, { host: { version: '0.2.1-rc.2' }, layers: { L1: { requirements: { 'engines.dsh': '>=0.2.1-rc.3' } } } })
  assert.equal(JSON.parse(read(dir, 'package.json')).engines.dsh, '>=0.2.1-rc.3')
  rmSync(dir, { recursive: true })
})

test('A patch-dialect (dsh-insurance-actuary)', () => {
  const dir = pkgDir({ 'package.json': { name: 'x', dsh: { bundle: { patch: './cordis.patch.yml' } } }, 'cordis.patch.yml': "insert:\n  - id: insurance-actuary\n    name: '@kevinsales/dsh-insurance-actuary'\n" })
  assert.equal(fixPatchDialect(dir, { codes: ['legacy-patch-dialect'] }).length, 1)
  assert.equal(read(dir, 'cordis.patch.yml'), "- insert:\n    - id: insurance-actuary\n      name: '@kevinsales/dsh-insurance-actuary'\n")
  rmSync(dir, { recursive: true })
})

test('B schema-additional-properties: keyed path from the host error (dsh-period-report)', () => {
  const dir = pkgDir({ 'package.json': { name: 'x' }, 'index.js': "const s = { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, config: { type: 'object' }, other: { type: 'object' } } }\n" })
  const c = fixSchemaAdditionalProperties(dir, { layers: { L2: { host: { failures: [{ error: 'JsonSchemaError: unsupported JSON schema: schema.properties.config.additionalProperties must be explicitly true or false' }] } } } })
  assert.equal(c.length, 1)
  const src = read(dir, 'index.js')
  assert.match(src, /config: \{ type: 'object', additionalProperties: true \}/)
  assert.match(src, /other: \{ type: 'object' \}/, 'only the reported key is touched')
  assert.equal(fixSchemaAdditionalProperties(dir, { layers: { L2: { host: { failures: [{ error: 'schema.properties.config.additionalProperties must be explicitly true or false' }] } } } }).length, 0, 'idempotent')
  rmSync(dir, { recursive: true })
})

test('B tool-output: register() without output gets one; tools that have it are untouched (dsh-insurance-actuary)', () => {
  const dir = pkgDir({ 'package.json': { name: 'x' }, 'index.js': "export function apply(ctx) {\n  ctx.tools.register({\n    name: 'a',\n    description: 'x { not a brace }',\n    parameters: { type: 'object', properties: {} },\n    execute: async (args) => ({ systemPrompt: '}', instruction: `${args.q}` }),\n  })\n  ctx.tools.register({ name: 'b', description: 'y', parameters: {}, output: { schema: {}, render: () => [] }, execute: async () => ({}) })\n}\n" })
  const c = fixToolOutput(dir, { codes: ['tool-output-required'] })
  assert.equal(c.length, 1)
  const src = read(dir, 'index.js')
  assert.equal((src.match(/output:/g) ?? []).length, 2)
  assert.doesNotThrow(() => new Function(src.replace('export ', '')))
  rmSync(dir, { recursive: true })
})

test('B service-rename settingsScope → configForms only when the plugin waits for the old name', () => {
  const dir = pkgDir({ 'package.json': { name: 'x' }, 'client.js': "export const inject = ['settingsScope']\nctx.settingsScope.open()\n" })
  assert.equal(fixServiceRenames(dir, { layers: { L2: { client: { failures: [{ error: 'dsh-x: pending (waiting for service: configForms)' }] } } } }).length, 0, 'plugin newer than host: no rename')
  assert.equal(fixServiceRenames(dir, { layers: { L2: { client: { failures: [{ error: 'dsh-vision-router: pending (waiting for service: settingsScope)' }] } } } }).length, 1)
  assert.equal(read(dir, 'client.js'), "export const inject = ['configForms']\nctx.configForms.open()\n")
  rmSync(dir, { recursive: true })
})

test('residuals: blocked builds need approval; client asset URLs go to the agent tier', () => {
  const r = residuals({ codes: ['build-scripts-blocked', 'native-build', 'client-asset-404'], layers: { L1: { blockedBuilds: ['node-pty@1.1.0'] } } })
  assert.deepEqual(r.needsApproval[0].packages, ['node-pty'])
  assert.ok(r.unresolved.some((u) => u.code === 'client-asset-404'))
})

test('residuals: a passing plugin does not ask to approve build scripts; an unexplained failure goes to the agent tier', () => {
  assert.deepEqual(residuals({ verdict: 'pass', codes: ['build-scripts-blocked'], layers: { L1: { blockedBuilds: ['onnxruntime-node@1.0.0'] } } }).needsApproval, [])
  const r = residuals({ verdict: 'fail', codes: [], layers: { L2: { client: { failures: [{ entry: 'dsh-codex-connect', error: 'dsh-codex-connect: failed', codes: [] }] } } } })
  assert.equal(r.unresolved[0].code, 'unknown-failure')
})

const failure = (error, extra = {}) => ({ verdict: 'fail', layers: { L2: { host: { failures: [{ error, ...extra }] } } } })

test('schema repair follows the full quoted path in the named registration and preserves explicit false', (t) => {
  const parameters = '{"type":"object","properties":{"foo":{"type":"object","properties":{"config":{"type":"object"}}},"bar":{"type":"object","properties":{"config":{"type":"object"}}}},"additionalProperties":false}'
  const a = `ctx.tools.register({name: 'a', parameters: ${parameters}})`
  const b = `ctx.tools.register({name: 'b', parameters: ${parameters}})`
  const dir = pkgDir({ 'index.js': a + '\n' + b })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const issue = (key) => failure('tool b: schema' + key + '.additionalProperties must be explicitly true or false')
  assert.deepEqual(fixSchemaAdditionalProperties(dir, issue('')), [])
  assert.equal(fixSchemaAdditionalProperties(dir, issue('.properties.foo.properties.config')).length, 1)
  const corrected = b.replace('"config":{"type":"object"', '"config":{"type":"object", additionalProperties: true')
  assert.equal(read(dir, 'index.js'), a + '\n' + corrected)
  assert.deepEqual(fixSchemaAdditionalProperties(dir, issue('.properties.foo.properties.config')), [])
})

test('ambiguous source targets, install log noise and collateral diagnostics never justify broad rewrites', (t) => {
  const src = ['a', 'b'].map((name) =>
    `ctx.tools.register({ name: '${name}', description: 'x', parameters: { type: 'object' }, execute() {} })`).join('\n')
  const dir = pkgDir({ 'index.js': src, 'package.json': { name: 'x' } })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const schema = 'schema.additionalProperties must be explicitly true or false'
  const output = 'must declare output { schema, render }'
  const unrelated = { verdict: 'fail', codes: ['tool-output-required'], layers: {
    L1: { status: 'installed', logTail: 'tool a: ' + schema + '\ntool b ' + output },
    L2: { host: { failures: [{ error: 'different error' }] } },
  } }
  assert.deepEqual(fixSchemaAdditionalProperties(dir, failure(schema)), [])
  assert.deepEqual(fixToolOutput(dir, failure(output)), [])
  assert.deepEqual(fixSchemaAdditionalProperties(dir, unrelated), [])
  assert.deepEqual(fixToolOutput(dir, unrelated), [])
  assert.deepEqual(fixToolOutput(dir, failure('tool a ' + output, { collateral: true })), [])
  assert.equal(read(dir, 'index.js'), src)
  assert.equal(fixToolOutput(dir, failure('tool b ' + output)).length, 1)
  assert.ok(read(dir, 'index.js').startsWith(src.split('\n')[0] + '\n'))
})

test('output edits skip strings, comments, other APIs, spread properties and explicit shorthand output', (t) => {
  const src = [
    '// ctx.tools.register({name:"x", description:"x", execute(){}})',
    'log("ctx.tools.register({name:9, description:1, execute(){}})")',
    'ctx.fetch.register({name:"x", description:"x", execute(){}})',
    'ctx.tools.register({name:"x", ...opts, description:"x", execute(){}})',
    'ctx.tools.register({name:"x", description:"x", execute(){}, output})',
  ].join('\n')
  const dir = pkgDir({ 'index.js': src })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(fixToolOutput(dir, failure('tool x must declare output { schema, render }')), [])
  assert.equal(read(dir, 'index.js'), src)
})

test('service migration uses the host version and real references, preserving unrelated metadata and comments', (t) => {
  const prefix = "// ctx.settingsScope\nlog('ctx.settingsScope')\nstore.get('settingsScope')\n"
  const body = "const inject = { required: ['settingsScope'], optional: ['other'] }\nctx?.settingsScope.open()\n"
  const dir = pkgDir({ 'index.js': prefix + body, 'package.json': {
    name: 'p', dsh: { client: { inject: ['settingsScope'] } }, unrelated: { inject: ['settingsScope'] },
  } })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const error = failure('pending (waiting for services: permissions, settingsScope)')
  assert.deepEqual(fixServiceRenames(dir, { ...error, host: { version: '0.1.6' } }), [])
  assert.equal(fixServiceRenames(dir, { ...error, host: { version: '0.3.0' } }).length, 2)
  assert.equal(read(dir, 'index.js'), prefix + body.replaceAll('settingsScope', 'configForms'))
  assert.deepEqual(JSON.parse(read(dir, 'package.json')).unrelated.inject, ['settingsScope'])
  assert.deepEqual(JSON.parse(read(dir, 'package.json')).dsh.client.inject, ['configForms'])
  const modern = failure('pending (waiting for service: configForms)')
  const hints = (version) => residuals({ ...modern, host: { version } }).unresolved.map((i) => i.code)
  assert.ok(hints('0.1.6').includes('plugin-newer-than-host'))
  assert.ok(!hints('0.3.0').includes('plugin-newer-than-host'))
})

test('patch conversion refuses unrelated mappings, ambiguous patch sets and files outside the copy', (t) => {
  const files = { 'other.yml': 'config:\n  - value\n', 'mixed.yml': 'insert:\n  - id: x\ndisable:\n  - x\n' }
  const dir = pkgDir(files)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const patch of ['other.yml', 'mixed.yml', ['other.yml', 'mixed.yml'], '../outside.yml']) {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dsh: { bundle: { patch } } }))
    assert.deepEqual(fixPatchDialect(dir, { codes: ['legacy-patch-dialect'] }), [])
  }
  for (const [file, text] of Object.entries(files)) assert.equal(read(dir, file), text)
})
