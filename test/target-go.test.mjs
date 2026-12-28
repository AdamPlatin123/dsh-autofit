import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { applyGoStatus, goStatusView, goTargets } from '../lib/targets/go.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const panel = manifest.dshGo.contributes.panels[0]
const pkg = { dsh: { bundle: { patch: './patch.yml' }, client: { platform: 'web' } } }

test('DSH Go targets distinguish a local engine, SSH and switch-only DSHarness Remote', () => {
  const rows = goTargets(manifest)
  assert.deepEqual(rows.map(r => r.id), ['go-local', 'go-ssh', 'go-remote'])
  assert.deepEqual(rows.map(r => r.status), ['conditional', 'conditional', 'unsupported'])
  assert.ok(rows.every(r => r.deviceValidated === false))
  assert.deepEqual(rows[0].native, { status: 'declared', surfaces: ['panels'] })
  assert.match(rows[1].reason, /SSH/)
  assert.match(rows[2].reason, /开关/)
  assert.equal(rows[2].hasWeb, false)
  assert.equal(goTargets(pkg)[0].native.status, 'undeclared')
  assert.equal(goTargets(pkg)[0].hasWeb, true)
})

test('a Web client or an empty declaration cannot stand in for a native contribution', () => {
  for (const [dshGo, status] of [
    [{ v: 1, contributes: {} }, 'unconfirmed'],
    [{ v: 1, contributes: { panels: [{ id: 'empty-title' }] } }, 'unconfirmed'],
    [{ v: 1, contributes: { panels: [{ id: 'bad name', title: 'Demo' }] } }, 'unconfirmed'],
    [{ v: 2, contributes: { panels: [panel] } }, 'unknown-protocol'],
    [null, 'undeclared'],
  ]) {
    const row = goTargets({ ...pkg, dshGo })[0]
    assert.equal(row.native.status, status)
    assert.deepEqual(row.native.surfaces, [])
  }
  for (const patch of ['', [], [null], ['ok', '']]) {
    assert.equal(goTargets({ dsh: { bundle: { patch } } })[0].status, 'blocked')
  }
  assert.equal(goTargets(null)[0].status, 'blocked')
  assert.equal(goTargets({ dsh: { bundle: { patch: ['a', 'b'] } } })[0].status, 'conditional')
})

test('package contains a shared v1 status panel and a static fallback without permissions', () => {
  assert.equal(manifest.dshGo.v, 1)
  assert.deepEqual(Object.keys(manifest.dshGo.contributes), ['panels'])
  assert.equal(manifest.dshGo.wants, undefined)
  assert.equal(manifest.dshGo.capabilities, undefined)
  assert.match(panel.id, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/)
  assert.deepEqual(panel.placement, ['session.tab', 'features'])
  assert.ok(Object.values(panel.title).every(v => v.length <= 16))
  assert.match(panel.view, /^\.\/lib\/targets\//)
  assert.ok(manifest.files.includes('lib/'))
  const source = readFileSync(new URL('../' + panel.view, import.meta.url), 'utf8')
  assert.ok(Buffer.byteLength(source) < 32 * 1024)
  const view = JSON.parse(source)
  assert.equal(view.type, 'stack')
  assert.ok(view.children.every(c => c.type === 'text'))
  assert.match(source, /Live status unavailable/)
})

test('bridge subscription registers and releases a read-only view only when the service is present', async () => {
  let active = null, release, reads = 0
  const ctx = {
    inject(deps, mount) {
      assert.deepEqual(deps, ['dshGo'])
      mount({
        effect(register) { release = register() },
        dshGo: {
          panel(id, definition) {
            assert.equal(id, panel.id)
            active = definition
            return () => { active = null }
          },
        },
      })
    },
  }
  applyGoStatus(ctx, { hostVersion: '0.3.0-rc.3', listChecks() {
    reads++
    return {
      'secret-plugin': { verdict: 'installed', spec: '/private/file' },
      beta: { verdict: 'incompatible', error: 'token=redact' },
      third: { verdict: 'fail' },
      extra: { verdict: 'infra-fail' },
    }
  } })
  assert.equal(reads, 0)
  assert.deepEqual(Object.keys(active), ['view'])
  const view = await active.view({ sessionId: 'private-session' }, { locale: 'zh-CN', components: ['stack', 'keyValue', 'text'] })
  assert.equal(reads, 1)
  assert.equal(view.type, 'stack')
  const rows = Object.fromEntries(view.children[0].items)
  assert.equal(rows.DSH, '0.3.0-rc.3')
  assert.equal(rows.Node, process.versions.node)
  assert.equal(rows.试装成功, 1)
  assert.equal(rows.版本冲突, 1)
  assert.equal(rows.其他结果, 2)
  const json = JSON.stringify(view)
  assert.doesNotMatch(json, /private|secret-plugin|token=|redact/)
  assert.match(json, /L1/)
  assert.ok(Buffer.byteLength(json) < 32 * 1024)
  release()
  assert.equal(active, null)
})

test('missing, partial and failing native services leave the normal web plugin alone', () => {
  for (const ctx of [{}, { inject() {} }, { inject(_, f) { f({ dshGo: {} }) } },
    { inject() { throw Error('unknown service') } }]) assert.doesNotThrow(() => applyGoStatus(ctx))
})

test('unsupported components or unavailable background records degrade to text without false positives', async () => {
  const basic = { locale: 'en-GB', components: ['text'] }
  assert.match((await goStatusView({}, basic)).text, /unavailable/)
  const none = await goStatusView({ listChecks: async () => ({}) }, basic)
  assert.equal(none.type, 'text')
  assert.match(none.text, /No matching checks/)
  const failure = await goStatusView({ listChecks() { throw Error('private folder') } }, basic)
  assert.doesNotMatch(failure.text, /private folder|Installed in trial/)
  assert.match(failure.text, /unavailable/)
})
