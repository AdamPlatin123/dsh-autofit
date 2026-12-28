#!/usr/bin/env node
/** Check a locally built Autofit package with DSH's own reader. No downloads, installation or publication. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { realpathSync, readFileSync, mkdtempSync, copyFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { dshPackageDir } from '../lib/describe.js'
import { readFormat1 } from '../lib/sources/format1.js'
import { valid, validRange } from '../lib/sources/semver.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const json = file => JSON.parse(readFileSync(file, 'utf8'))

/** Local validation fixture. Timestamp zero is a sentinel, never a release date. */
export function localMarketFixture(dir) {
  dir = realpathSync(dir)
  const file = path.join(dir, 'package.json')
  const pkg = json(file)
  assert.equal(pkg.name, 'dsh-autofit')
  assert.ok(valid(pkg.version) && !pkg.private && !pkg.deprecated, 'expected a public version')
  assert.ok(pkg.engines?.dsh?.trim() && validRange(pkg.engines.dsh), 'missing DSH range')
  assert.ok(pkg.keywords.includes('dsh-plugin'))
  const fromPackage = createRequire(file)
  const resolve = key => {
    const filename = fromPackage.resolve(pkg.name + key)
    assert.ok(filename.startsWith(dir + path.sep) && statSync(filename).isFile(), 'missing export ' + key)
    return filename
  }
  resolve('')
  resolve('/client')
  const patch = path.resolve(dir, pkg.dsh.bundle.patch)
  assert.ok(patch.startsWith(dir + path.sep) && statSync(patch).isFile())
  assert.match(readFileSync(patch, 'utf8'), /^\s+name:\s+dsh-autofit\s*$/m)
  const title = {}, description = {}, details = {}
  for (const language of ['en', 'zh']) {
    const key = '/locale/' + language + '.json'
    const locale = resolve(key)
    // The generator follows exports, but the detail reader also requests literal locale/<id>.json.
    assert.equal(locale, path.join(dir, key))
    const { meta } = json(locale)
    assert.ok(meta.title.trim() && meta.description.trim())
    title[language] = meta.title
    description[language] = meta.description
    const document = path.resolve(dir, meta.detail)
    assert.ok(document.startsWith(dir + path.sep) && document.endsWith('.md'))
    assert.ok(readFileSync(document, 'utf8').includes('Autofit'))
    details[language] = meta.detail
  }
  const image = readFileSync(resolve('/icon'))
  assert.ok(image.length > 0 && image.length <= 16384, 'icon should fit the DSH inline default')
  assert.match(image.toString(), /^\s*<svg\b/)
  const entry = {
    name: pkg.name, title, description, author: pkg.author, homepage: pkg.homepage,
    repository: { url: pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '') },
    icon: 'data:image/svg+xml;base64,' + image.toString('base64'), metadata: { keywords: pkg.keywords },
    versions: [{ version: pkg.version, engines: { dsh: pkg.engines.dsh }, source: { type: 'npm' }, publishTimestamp: 0 }],
  }
  return { index: { format: 1, title: 'Autofit local validation', plugins: [entry] }, details }
}

export async function verifyMarket(dir, dshDir = dshPackageDir()) {
  if (!dshDir) throw Error('Install a DSH CLI that includes the market reader before checking the package.')
  const { index, details } = localMarketFixture(dir)
  const host = json(path.join(dshDir, 'package.json')).version
  const fromHost = createRequire(path.join(dshDir, 'package.json'))
  const load = name => import(pathToFileURL(fromHost.resolve('@deepseek-ai/dsh-' + name)).href)
  const { parseMarketIndex, marketInstallTarget } = await load('plugin-market-index')
  const { languageChain, localFiles, readPackageDocument } = await load('plugin-detail')
  const url = 'https://market.invalid/autofit/index.json'
  const [entry] = parseMarketIndex(index, url).plugins
  const expected = marketInstallTarget(entry.name, entry.versions[0])
  const { offerings } = readFormat1(index, { sourceId: 'local', indexUrl: url, hostVersion: host })
  assert.equal(offerings.length, 1)
  assert.notEqual(offerings[0].compatible, false)
  assert.equal(offerings[0].install.spec, expected.spec)
  const files = localFiles(dir, entry.versions[0].version)
  for (const locale of ['zh-CN', 'en-US']) {
    const doc = await readPackageDocument(files, '', languageChain(locale), 1024 * 1024, new AbortController().signal)
    assert.equal(doc?.origin, 'locale', locale)
    assert.equal(doc.path, details[locale.slice(0, 2)])
    assert.match(doc.markdown, /Autofit/)
  }
  return { host, target: expected.spec, details, format: index.format }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'autofit-market-'))
  try {
    const archive = process.argv[2] ?? path.join(tmp, JSON.parse(execFileSync('npm',
      ['pack', '--json', '--ignore-scripts', '--pack-destination', tmp],
      { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' }))[0].filename)
    // Use a relative archive name for Git Bash tar on Windows.
    copyFileSync(archive, path.join(tmp, 'local.tgz'))
    execFileSync('tar', ['-xzf', 'local.tgz'], { cwd: tmp })
    console.log('check-market:', await verifyMarket(path.join(tmp, 'package')))
  } finally {
    rmSync(tmp, { force: true, recursive: true, maxRetries: 3 })
  }
}
