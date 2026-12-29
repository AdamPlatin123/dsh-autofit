/**
 * Community listings without format-1 manifests. The first three catalogs publish DSH commands.
 * Read only a single literal install target. Never run commands, forward options, approve builds,
 * or guess an npm version from a release tag. A bare npm name stays unpinned until the trial.
 * The fourth catalog publishes registry metadata and can be read without any commands.
 */
import {
  DESCRIPTION_MAX, SKIP, SPEC_MAX, TITLE_MAX, cleanCategory, cleanCount, cleanEngines, cleanKeywords, cleanText,
  enginesAdmit, gitInstall, githubHeadInstall, isPackageName, isSafeSpec, makeOffering, npmInstall, skipTally,
  tarballInstall, toUnixSeconds,
} from '../offer.js'
import { parse } from '../semver.js'

const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const string = (x) => typeof x === 'string' && x.length > 0
const sample = (rows, match) => Array.isArray(rows) && rows.slice(0, 5).some((p) => object(p) && match(p))
const catalog = (doc) => object(doc) && !('format' in doc || 'schema' in doc || 'objects' in doc)
const ADD = /^dsh +plugin +(?:--profile +[a-zA-Z0-9_-]{1,32} +)?add +(\S+)$/
const NPM = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@([^@]+))?$/

function token(command) {
  return string(command) && command.length <= SPEC_MAX ? ADD.exec(command)?.[1] : undefined
}

function target({ repo, spec, npmName, releaseName }) {
  const head = githubHeadInstall(repo)
  if (head.error || !isSafeSpec(spec)) return { error: SKIP.source }
  // A BingLing release asset must name the listed repository, package and exact version.
  // Preserve the URL itself for both trial and install, never substitute an npm package.
  if (releaseName && spec.startsWith('https://github.com/')) {
    const prefix = `https://github.com/${repo}/releases/download/`
    if (!spec.startsWith(prefix) || !isPackageName(releaseName) || releaseName !== repo.split('/')[1]) return { error: SKIP.source }
    const [tag, file, ...extra] = spec.slice(prefix.length).split('/')
    const version = tag.replace(/^v/, '')
    if (extra.length || !parse(version) || file !== `${releaseName}-${version}.tgz`) return { error: SKIP.spec }
    return { name: releaseName, version, ...tarballInstall(spec) }
  }
  if (spec.startsWith('github:')) {
    const [fullName, commit, ...extra] = spec.slice(7).split('#')
    if (extra.length || fullName.toLowerCase() !== repo.toLowerCase()) return { error: SKIP.source }
    const name = repo.split('/')[1]
    if (!isPackageName(name, { caseInsensitive: true })) return { error: SKIP.name }
    if (commit === undefined) return { name, ...head }
    return { name, ...gitInstall(`https://github.com/${repo}.git`, commit) }
  }
  const match = NPM.exec(spec)
  if (!match || !isPackageName(match[1])) return { error: SKIP.spec }
  const [, name, version] = match
  if (npmName !== undefined && name !== npmName) return { error: SKIP.source }
  if (version) return { name, version, ...npmInstall(name, version) }
  // The repair path treats an archive suffix as a local file.
  if (/\.(tgz|tar\.gz)$/i.test(name)) return { error: SKIP.spec }
  return { name, install: { kind: 'npm', spec: name, registry: null, pinned: false, repairable: true } }
}

function listing(id, title, detect, rows, fields) {
  function read(doc, { sourceId, hostVersion } = {}) {
    if (!detect(doc)) throw new TypeError(`not a ${id} document`)
    if (!string(sourceId)) throw new TypeError('sourceId must be a non-empty string')
    const tally = skipTally()
    const offerings = []
    const seen = new Set()
    rows(doc).forEach((p, i) => {
      const f = object(p) ? fields(p) : null
      const skip = (reason) => tally.count(reason, `${id}[${i}]`)
      if (!f) return skip(SKIP.entry)
      if (f.error) return skip(f.error)
      if (doc.registry != null || p.registry != null || p.install?.registry != null) return skip(SKIP.registry)
      const { name, version, install, error } = target(f)
      if (error) return skip(error)
      const repo = f.repo.toLowerCase()
      const identity = `${repo}|${name.toLowerCase()}`
      if (seen.has(identity)) return skip(SKIP.duplicate)
      seen.add(identity)
      offerings.push(makeOffering({
        sourceId, name, version, install, repo, homepage: `https://github.com/${f.repo}`,
        title: cleanText(f.title, TITLE_MAX),
        description: cleanText(f.description, DESCRIPTION_MAX),
        category: cleanCategory(f.category),
        keywords: cleanKeywords(f.keywords),
        engines: f.engines,
        compatible: hostVersion && f.engines != null ? enginesAdmit(f.engines, hostVersion) : null,
        stars: cleanCount(f.stars),
        publishedAt: toUnixSeconds(f.date),
      }))
    })
    return { offerings, ...tally.result() }
  }
  return { id, title, detect, read }
}

const sameOwner = (repo, owner) => string(repo) && string(owner) && repo.split('/')[0].toLowerCase() === owner.toLowerCase()
const matchesUrl = (repo, url) => string(repo) && string(url) && url.toLowerCase() === `https://github.com/${repo.toLowerCase()}`

// api.dsh-plugin.org/plugins.zh.json — compact array. vr is a release tag, not an npm dist-tag.
export const hubCatalog = listing('hub-catalog', { zh: 'DSH Plugin Hub', en: 'DSH Plugin Hub' },
  (doc) => sample(doc, (p) => string(p.s) && string(p.o) && string(p.n) && string(p.r?.repo) && string(p.ic ?? p.igc)),
  (doc) => doc,
  (p) => {
    if (!sameOwner(p.r?.repo, p.o) || !string(p.n) || !string(p.s)) return null
    if (p.r.registry != null) return { error: SKIP.registry }
    const spec = token(p.ic ?? p.igc)
    if (!spec || (!spec.startsWith('github:') && (!p.ic || !string(p.r.npmPackage)))) return { error: SKIP.source }
    return {
      repo: p.r.repo, spec, npmName: p.r.npmPackage, title: p.n, description: p.d,
      category: p.c, keywords: p.t, date: p.u, stars: p.sg,
    }
  })

// deepseek1024.com/api/v1/registry — the upstream limits this snapshot to 500 rows.
export const store1024Registry = listing('store1024-registry', { zh: 'DSH 1024Store', en: 'DSH 1024Store' },
  (doc) => catalog(doc) && doc.name === 'dsh-1024store-catalog' && Array.isArray(doc.categories) &&
    Array.isArray(doc.plugins) && typeof doc.count === 'number' && string(doc.updated),
  (doc) => doc.plugins,
  (p) => {
    if (!string(p.target) || !string(p.install)) return null
    if (!sameOwner(p.id, p.owner) || !matchesUrl(p.id, p.url) || token(p.install) !== p.target) {
      return { error: SKIP.source }
    }
    return {
      repo: p.id, spec: p.target, title: p.name, description: p.description,
      category: p.category, date: p.added, stars: p.stars,
    }
  })

// 2BingLing/dsh-market data/plugins-lite.json — schemaVersion 2 is shared with unrelated catalogs.
// Only an engines declaration is a runtime gate. Other sources include peer-dep and dev-dep.
export const binglingMarket = listing('bingling-market', { zh: 'DSH Market 插件市场', en: 'DSH Market' },
  (doc) => catalog(doc) && doc.schemaVersion === 2 && string(doc.generatedAt) &&
    sample(doc.plugins, (p) => string(p.fullName) && string(p.type) && string(p.install?.method) &&
      Array.isArray(p.install.commands) && Array.isArray(p.sources)),
  (doc) => doc.plugins,
  (p) => {
    if (p.type !== 'cordis-plugin' || p.id !== p.fullName || !Array.isArray(p.install?.commands)) return null
    if (p.install.risky !== false) return { error: 'screening-blocked' }
    const { commands, dshEngines, dshEnginesSource } = p.install
    const spec = token(commands[0])
    if (!spec) return { error: SKIP.source }
    // The same target is often listed once for Web and once for Desktop. Never choose
    // between two targets or ignore extra options on another install instruction.
    for (let i = 1; i < commands.length; i++) {
      const command = commands[i]
      if (!string(command) || command.length > SPEC_MAX) return { error: SKIP.source }
      if (/^\s*dsh\s+plugin\b.*\sadd(?:\s|$)/s.test(command) && token(command) !== spec) return { error: SKIP.source }
    }
    if (dshEnginesSource === 'engines' && typeof dshEngines !== 'string') return { error: SKIP.entry }
    return {
      repo: p.fullName, spec, releaseName: p.name, title: p.name, description: { zh: p.descriptionZh, en: p.description },
      engines: dshEnginesSource === 'engines' ? cleanEngines(dshEngines) : null,
      keywords: p.tags, date: p.pushedAt, stars: p.stars,
    }
  })

// bradeGithub/DSH-Plugins-Marketplace registry.json also lists skills, scripts and other non-plugin
// projects. Require a DSH topic, a current safe grade, and the package/version confirmed by npm.
export const bradeRegistry = listing('brade-registry', { zh: 'DSH Plugins Marketplace', en: 'DSH Plugins Marketplace' },
  (doc) => catalog(doc) && string(doc.generated_at) && typeof doc.count === 'number' && string(doc.source) &&
    sample(doc.repos, (p) => string(p.full_name) && string(p.html_url) && 'stargazers_count' in p && 'pkg_name' in p),
  (doc) => doc.repos,
  (p) => {
    if (p.archived !== false || !Array.isArray(p.topics) || !p.topics.includes('dsh-plugin')) return null
    if (p.risk_tier !== 'safe' || !string(p.risk_at) || p.risk_at !== p.updated_at) return { error: 'screening-blocked' }
    if (!matchesUrl(p.full_name, p.html_url) || !string(p.npm_pkg_name) || p.npm_pkg_name !== p.pkg_name ||
        !string(p.npm_version) || !isPackageName(p.npm_pkg_name)) return { error: SKIP.source }
    return {
      repo: p.full_name, spec: `${p.npm_pkg_name}@${p.npm_version}`, npmName: p.npm_pkg_name, title: p.name,
      description: p.description, category: p.category, keywords: p.topics, date: p.updated_at, stars: p.stargazers_count,
    }
  })
