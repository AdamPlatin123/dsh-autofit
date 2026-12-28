#!/usr/bin/env node
// One shared, shallow, no-checkout cache. Fetch only on explicit --fetch. Never execute upstream code.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'

const remote = 'https://github.com/deepseek-ai/deepseek-harness.git'
const args = process.argv.slice(2)
const cache = path.resolve(args.find(x => !x.startsWith('--')) ?? '.lab/harness.git')
const online = args.includes('--fetch')
const git = (argv, input = '') => execFileSync('git', ['--no-lazy-fetch', ...argv], {
  cwd: cache, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  stdio: ['pipe', 'pipe', 'inherit'],
}).trim()
if (!existsSync(path.join(cache, 'HEAD'))) {
  if (!online) throw Error('Missing cache. Run with --fetch once to populate it.')
  mkdirSync(cache, { recursive: true })
  git(['init', '--bare', '-q'])
  git(['remote', 'add', 'origin', remote])
  git(['config', 'remote.origin.promisor', 'true'])
  git(['config', 'remote.origin.partialclonefilter', 'blob:none'])
}
if (git(['rev-parse', '--is-bare-repository']) !== 'true' || git(['remote','get-url','origin']) !== remote)
  throw Error('Use a dedicated bare DSH cache with the official HTTPS origin.')
const fetch = ['fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--filter=blob:none']
if (online) {
  const refs = git(['ls-remote', '--tags', '--refs', 'origin', 'refs/tags/dsh-v*'])
  const local = new Map(git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/tags/']).split('\n').map(s => s.split(' ')))
  const add = []
  for (const line of refs.split('\n')) {
    const [id, name] = line.split('\t')
    if (!/^refs\/tags\/dsh-v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(name)) continue
    if (local.has(name) && local.get(name) !== id) throw Error(`Tag moved: ${name}. Review the change before refreshing.`)
    if (!local.has(name)) add.push(`${name}:${name}`)
  }
  if (add.length) git([...fetch, '--depth=1', 'origin', ...add])
}
const tags = git(['tag', '--sort=v:refname', '-l', 'dsh-v*']).split('\n')
  .filter(t => /^dsh-v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(t))
if (!tags.length) throw Error('No DSH release tags in the cache.')
const files = {
  pkg: 'apps/cli/package.json', bin: 'apps/cli/src/bin.ts', plugin: 'apps/cli/src/plugin.ts',
  rules: 'packages/boot/app-boot/src/plugin-compatibility.ts',
  slot: 'packages/client/ui-plugin-manager/src/client/slot-contract.ts',
  legacy: 'packages/client/ui-settings-plugin-inventory/src/client/index.ts',
  types: 'packages/boot/plugin-manager/src/types.ts',
}
// Presence-only checks use tree metadata and never fetch additional blobs.
const market = 'packages/boot/plugin-market/package.json'
const manager = 'packages/boot/plugin-manager/package.json'
const features = new Map()
const revisions = new Map(git(['for-each-ref', '--format=%(refname:short) %(objectname) %(*objectname)', 'refs/tags/dsh-v*'])
  .split('\n').map(line => {
    const [tag, id, peeled] = line.split(' ')
    return [tag, peeled || id]
  }))
const refs = tags.map(t => {
  const tree = git(['ls-tree','-r',t,'--',...Object.values(files), market, manager]).split('\n')
  const ids = Object.fromEntries(tree.map(line => {
    const [meta, name] = line.split('\t')
    return [name,meta.split(' ')[2]]
  }))
  if (!revisions.has(t)) throw Error(`Missing revision for ${t}`)
  features.set(t, { manager: !!ids[manager], market: !!ids[market] })
  if (!ids[files.pkg]) throw Error(`${t}: CLI package layout changed, review before updating the snapshot.`)
  return Object.fromEntries(Object.entries(files).map(([key,name])=>[key,ids[name]]))
})
const hashes = [...new Set(refs.flatMap(row => Object.values(row)).filter(Boolean))]
const missing = git(['cat-file', '--batch-check'],hashes.join('\n')+'\n').split('\n')
  .filter(line => line.endsWith(' missing')).map(line=>line.split(' ')[0])
console.error(`${tags.length} tags, ${hashes.length} distinct source files, ${missing.length} uncached.`)
if (missing.length && !online) throw Error('Missing source files. Re-run with --fetch to fill gaps.')
if (missing.length) git(['-c','fetch.negotiationAlgorithm=noop', 'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', '--no-filter', 'origin', ...missing])
const blobs = new Map(hashes.map(id => [id, git(['cat-file','blob',id])]))


const versions = tags.map((tag, i) => {
  const read = key => blobs.get(refs[i][key]) ?? ''
  const pkg = JSON.parse(read('pkg'))
  if (pkg.version !== tag.slice(5)) throw Error(`${tag}: CLI manifest version differs from tag`)
  const rules = read('rules')
  const peer = rules.includes('peerDependencies') && rules.includes('includePrerelease: true')
  const gate = !rules ? 'unknown' : !peer ? 'review' : rules.includes('engines.dsh') ? 'engines-first' : 'peers'
  if (gate === 'review' || (!rules && refs.slice(0, i).some(row => row.rules)))
    throw Error(`${tag}: compatibility rules changed. Review the upstream decision before updating the snapshot.`)
  const slot = read('slot')
  const entry = slot.includes("'plugins.tab'") ? 'plugins.tab' : slot.includes("'plugins.bundle.config'")
    ? 'plugins.bundle.config' : read('legacy').includes('settings.plugins.tab') ? 'settings.plugins.tab' : null
  return {
    version: pkg.version, revision: revisions.get(tag), node: pkg.engines?.node ?? null, main: /\bif\s*\(import\.meta\.main\)/.test(read('bin')),
    gate, ...features.get(tag), exemption: read('plugin').includes('allow-version'), entry,
    detail: slot.includes("'plugins.detail.section'"), add: slot.includes("'plugins.add.actions'"),
    changeResult: read('types').includes('application:'),
  }
})
console.log('{\n  "schema": "dsh-autofit/contracts/v1",\n  "versions": [\n' +
  versions.map(row => '    ' + JSON.stringify(row)).join(',\n') + '\n  ]\n}')
