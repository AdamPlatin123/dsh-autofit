import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMarketButton, formatMarketIntent, parseMarketIntent } from '../lib/market-button.js'
import { PRESETS } from '../lib/sources/presets.js'

const sha = 'ab01234567'.repeat(4)
const repo = 'git+https://github.com/acme/tool.git'
const tar = 'https://github.com/acme/tool/releases/download/v1.2.3-beta.2/tool.tgz'
const source = 'dsh-so'
const spec = '@example/tool@1.2.3-beta.1+abc'
const wire = 'autofit:v1:dsh-so:%40example%2Ftool%401.2.3-beta.1%2Babc'

test('market intents round-trip exact offers without replacing the source or normalizing the spec', () => {
  assert.equal(formatMarketIntent(source, spec), wire)
  for (const { id: presetId } of PRESETS) {
    for (const value of [spec, 'example@1.2.3', repo + '#' + sha, repo + '#' + sha + '&path:/packages/@team/tool',
      tar, 'https://git.example.org/team/tool/releases/download/1.2.3/example.tar.gz']) {
      assert.deepEqual(parseMarketIntent(formatMarketIntent(presetId, value)), { presetId, spec: value })
    }
  }
  for (const other of [null, {}, undefined, '', 'autofit', 'other:foo', spec]) assert.equal(parseMarketIntent(other), null)
})

test('malformed intents are never reinterpreted as ordinary user input', () => {
  for (const value of ['autofit:', 'autofit:v2:x:y', 'autofit:v1:', 'autofit:v1:x', 'autofit:v1:x:',
    'autofit:v1:x:%E0%A4', 'autofit:v1:x:%', wire + ':extra', wire + '\n', wire + '%00',
    wire.replace('%2F', '/'), wire.replace('%2F', '%252F'), wire.replace('%40', '@'), wire.replace('%2F', '%2f'),
    wire + 'a'.repeat(7000)]) assert.throws(() => parseMarketIntent(value), TypeError, value)
  for (const id of ['', '..', 'x..y', 'x/y', 'A', 'x:y', 'a'.repeat(65), 'x\n', 'x\u200b', '%20', 3, null]) {
    assert.throws(() => formatMarketIntent(id, spec), TypeError)
    if (typeof id === 'string') assert.throws(() => parseMarketIntent(wire.replace(source, id)), TypeError)
  }
})

test('reject dynamic refs, credentials, non-canonical URLs, invalid package names and malformed paths in both directions', () => {
  const git = repo + '#' + sha
  const broken = [
    '', 'foo', 'foo@v1.2.3', 'foo@*', 'foo@1.2', 'foo@01.2.3', 'foo@1.0.0-01', 'foo@latest', 'foo@^1.0.0',
    'foo@npm:bar@1.2.3', '.foo@0.0.0', '../foo@0.0.0', '@scope/tool/part@1.0.0', 'foo/bar@0.0.0',
    'node_modules@0.0.0', 'foo @0.0.0', '<b>@1.2.3', spec + '\r\n', '\x00' + spec, 'a'.repeat(215) + '@0.0.0',
    repo, git.slice(0, -1), git + 'a', git.replace(sha, 'main'), git.replace('https:', 'ssh:'),
    git + '&path:', git + '&path:packages/test', git + '&path:/', git + '&path:/packages//test',
    git + '&path:/../x', git + '&path:/a/./b', git + '&path:/a/%2e%2e/b', git + '&path:/a\\b',
    git + '&path:/x&path:/y', git + '&path:/' + 'x'.repeat(2000),
    'git+' + tar + '#' + sha, tar.replace('/v1.2.3-beta.2/', '/latest/'), tar.replace('/download/', '/archive/'),
    tar.replace('/v1.2.3-beta.2/', '/1.2/'), tar.replace('.tgz', '.zip'), tar + '?token=abc', tar + '#commit',
  ]
  for (const url of [git, tar]) {
    for (const replacement of ['user:pass@github.com/acme', 'user@github.com/acme', 'github.com//acme',
      'github.com/../acme', 'github.com/./acme', 'github.com/%2e%2e/acme', 'github.com\\acme',
      'github.com/a\tcme', 'github.com/a\ncme', 'github.com/\x7f', 'github.com/主']) {
      broken.push(url.replace('github.com/acme', replacement))
    }
    broken.push(url.replace('https:', 'http:'))
  }
  for (const bad of broken) {
    assert.throws(() => formatMarketIntent(source, bad), TypeError, bad)
    assert.throws(() => parseMarketIntent('autofit:v1:dsh-so:' + encodeURIComponent(bad)), TypeError, bad)
  }
})

function buttons(writeText) {
  let reads = 0
  const document = {
    defaultView: { navigator: { get clipboard() { reads++; return writeText && { writeText } } } },
    createElement(tag) {
      assert.equal(tag, 'button')
      return {
        disabled: false,
        set innerHTML(_) { assert.fail('must use textContent') },
        setAttribute(name, value) { assert.equal(name, 'aria-live'); assert.equal(value, 'polite') },
        addEventListener(name, fn) { assert.equal(name, 'click'); this.click = fn },
      }
    },
  }
  return {
    create(options) { return createMarketButton({ presetId: source, spec, document, ...options }) },
    reads: () => reads,
  }
}

test('static button only copies on a trusted click, once per pending hand-off', async () => {
  const copied = []
  const pending = Promise.withResolvers()
  const fixture = buttons(value => { copied.push(value); return pending.promise })
  const button = fixture.create()
  assert.equal(button.type, 'button')
  assert.equal(button.textContent, '用 Autofit 安装')
  assert.equal(button.title, source + ' · ' + spec)
  await button.click({ isTrusted: false })
  assert.equal(fixture.reads(), 0)
  const first = button.click({ isTrusted: true })
  assert.equal(button.disabled, true)
  await button.click({ isTrusted: true })
  assert.deepEqual(copied, [wire])
  pending.resolve()
  await first
  assert.equal(button.disabled, false)
  assert.match(button.textContent, /请粘贴/)
})

test('a host callback receives only the same envelope and never falls back to clipboard access', async () => {
  const fixture = buttons()
  const received = []
  const errors = []
  const button = fixture.create({
    locale: 'en',
    openAutofit(...args) {
      received.push(args)
      if (received.length === 1) throw new Error('not open')
    },
    onError(error, intent) { errors.push([error.message, intent]) },
  })
  await button.click({ isTrusted: false })
  assert.equal(received.length, 0)
  await button.click({ isTrusted: true })
  assert.deepEqual(errors, [['not open', wire]])
  assert.match(button.textContent, /Try again/)
  assert.equal(button.disabled, false)
  await button.click({ isTrusted: true })
  assert.match(button.textContent, /Review in Autofit/)
  assert.deepEqual(received, [[wire], [wire]])
  assert.equal(fixture.reads(), 0)
})

test('manual copy fallback is explicit and construction rejects invalid arguments', async () => {
  for (const write of [undefined, async () => { throw new Error('denied') }]) {
    const fixture = buttons(write)
    const errors = []
    const button = fixture.create({ onError(error, intent) { errors.push([error.message, intent]) } })
    await button.click({ isTrusted: true })
    assert.deepEqual(errors, [[write ? 'denied' : 'Clipboard unavailable', wire]])
    assert.match(button.textContent, /复制失败/)
    assert.equal(button.disabled, false)
    for (const opts of [{ spec: 'foo@latest' }, { openAutofit: true }, { onError: true }, { document: {} }])
      assert.throws(() => fixture.create(opts), TypeError)
  }
})
