#!/usr/bin/env node
/** Read only the public presets. Never load a user's configured sources, install a plugin or publish a directory. */
import { createHash } from 'node:crypto'
import { readFile, writeFile, appendFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { PRESETS } from '../lib/sources/presets.js'
import { queryStars, pool, safe, reason, etag } from '../lib/sources/stars.js'
import { loadSource, normalizeSourceUrl } from '../lib/sources/store.js'

const hash = text => createHash('sha256').update(text).digest('hex')
function summarize(offerings, meta, old) {
  const baseline = new Set(old?.fingerprints)
  const fingerprints = []
  const changes = []
  let latest = offerings[0]
  const pairs = offerings.map(item => {
    if ((item.publishedAt ?? 0) > (latest.publishedAt ?? 0)) latest = item
    const pair = JSON.stringify([item.name, item.version, item.install?.spec, item.install?.registry])
    const fingerprint = hash(pair).slice(0, 24)
    fingerprints.push(fingerprint)
    if (baseline.size && !baseline.has(fingerprint) && changes.length < 3)
      changes.push(safe(item.version ? `${item.name}@${item.version}` : item.name))
    return pair
  })
  return {
    count: offerings.length, skipped: meta.skipped, etag: etag(meta.etag),
    // Persist fingerprints, never the index, descriptions or installation addresses.
    fingerprints, changes,
    digest: hash(pairs.sort().join('\n')),
    example: safe(latest.version ? `${latest.name}@${latest.version}` : latest.name),
    dated: !!latest.publishedAt,
  }
}

async function inspect(preset, old, fetch, timeoutMs) {
  const { id, href, format } = preset
  let unchanged = false
  const tag = etag(old?.etag)
  const { meta, offerings } = await loadSource({ id, kind: 'user-index', trust: 'browse', urls: [href] }, {
    timeoutMs,
    // No dataDir: loadSource never persists full offerings. Handle a conditional 304 against just our
    // previous summary here, since the normal store intentionally rejects 304 without a full local cache.
    async fetch(url, init) {
      // The shop preset serves content-addressed data next to its pointer. A remote document must
      // not add an arbitrary second origin to the workflow's allowlist.
      if (url !== href) {
        const target = new URL(url)
        if (target.origin !== new URL(href).origin || target.username || target.password) throw new Error('Invalid data URL')
        return fetch(url, init)
      }
      if (!tag) return fetch(url, init)
      const response = await fetch(url, { ...init, headers: { ...init.headers, 'if-none-match': tag } })
      unchanged = response.status === 304
      return response
    },
  })
  if (unchanged) return { summary: { ...old, changes: [] }, unchanged }
  if (meta.state !== 'ok' || meta.partial) return { error: reason(meta.error) }
  if (!offerings.length) return { error: 'empty' }
  if (format && meta.format !== format && meta.format !== `community:${format}`) return { error: 'format-changed' }
  return { summary: summarize(offerings, meta, old) }
}

export async function monitorMarkets({
  presets = PRESETS, fetch = globalThis.fetch, token, previous = {}, starsOnly = false,
  asOf = new Date().toISOString().slice(0, 10), limit = 10, timeoutMs = 90_000,
} = {}) {
  const { unique, ranked, errors, snapshot, complete } = await queryStars(presets, { fetch, token, previous, asOf })
  if (starsOnly) return { snapshot, errors, ok: complete }

  const selected = []
  const seen = new Set()
  for (const { repo, stars } of ranked) {
    const preset = unique.get(repo.toLowerCase())
    const { key, href } = normalizeSourceUrl(preset.url)
    if (!href?.startsWith('https://')) throw new Error('Invalid preset URL')
    if (seen.has(key)) continue
    seen.add(key)
    selected.push({ ...preset, href, stars, identity: hash(JSON.stringify([repo, href, preset.format])) })
    if (selected.length === limit) break
  }

  // A failed GitHub lookup removes a repository from today's ranking, not its last known good baseline.
  const missing = new Set(errors.map(e => e.repo))
  const markets = Object.fromEntries(Object.entries(previous.markets ?? {})
    .filter(([, record]) => missing.has(record.repo)).map(([id, record]) => [id, { ...record, failed: true }]))
  const rows = await pool(selected, 2, async p => {
    const last = previous.markets?.[p.identity]
    const old = last?.good
    const { summary, unchanged, error } = await inspect(p, old, fetch, timeoutMs)
    const good = summary ? { ...summary, asOf } : old
    markets[p.identity] = { repo: p.repo, good, failed: !!error }
    return {
      repo: p.repo, stars: p.stars, error, summary, unchanged,
      previous: old?.asOf, recovered: !!(summary && last?.failed),
      delta: summary && old ? summary.count - old.count : null,
      changed: !!(summary && old && summary.digest !== old.digest),
    }
  })
  const healthy = rows.filter(row => !row.error).length
  const github = Object.fromEntries(ranked.map(({ repo, stars, etag }) => [repo, { stars, etag }]))
  const dropped = Object.values(previous.markets ?? {}).filter(m => !rows.some(r => r.repo === m.repo)).map(m => safe(m.repo))
  return { ok: complete && healthy === limit, limit, healthy, snapshot, errors, rows, dropped, cache: { github, markets } }
}

export function renderSummary({ snapshot, errors, rows, dropped, healthy, limit }) {
  const n = Object.keys(snapshot.stars).length
  const lines = [
    `## DSH 市场巡检 · ${snapshot.asOf} UTC`, '',
    `星数查询 ${n}/${n + errors.length}，目录正常 ${healthy}/${limit}。仅统计有 GitHub 仓库的预设，按仓库和目录地址去重。`,
    ...errors.map(e => '- 排名不完整，未计入 `' + e.repo + '` ' + e.error),
    ...(dropped.length ? [`- 本轮未覆盖 ${dropped.join('、')}`] : []),
    '', '| 排名 | 仓库 | Stars | 可读取 | 跳过 | 对比上次成功 | 最近发布示例 | 状态 |',
    '|--:|---|--:|--:|--:|---|---|---|',
  ]
  rows.forEach(({ repo, stars, summary: s, previous, recovered, unchanged, error, delta, changed }, i) => {
    const diff = delta === null ? '—' : (delta > 0 ? '+' : '') + delta + (changed && !delta ? ' · 名称、版本或安装目标有变' : '')
    const example = s ? '`' + safe(s.example) + '`' + (s.dated ? '' : '（无日期示例）') : '—'
    const status = error || (recovered ? '恢复' : unchanged ? '304 未变' : '正常')
    lines.push(`| ${i + 1} | ${repo} | ${stars} | ${s?.count ?? '—'} | ${s?.skipped ?? '—'} | ${diff} ${previous ? safe(previous) : ''} | ${example} | ${status} |`)
  })
  for (const row of rows) {
    const changes = row.summary?.changes
    if (changes?.length) lines.push('', '- ' + row.repo + ' 新增或更新的安装目标 ' +
      changes.map(name => '`' + safe(name) + '`').join('、'))
  }
  return lines.join('\n') + '\n'
}

async function main() {
  const { values } = parseArgs({ options: { 'stars-only': { type: 'boolean' }, cache: { type: 'string' } } })
  const starsOnly = values['stars-only']
  let previous
  if (values.cache && !starsOnly) {
    try {
      previous = JSON.parse(await readFile(values.cache, 'utf8'))
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  const result = await monitorMarkets({ previous, token: process.env.GH_TOKEN, starsOnly })
  if (starsOnly) {
    // Avoid silently shipping a partial snapshot as today's rankings.
    if (result.ok) console.log(JSON.stringify(result.snapshot, null, 2))
    else for (const e of result.errors) console.error(e.repo, e.error)
  } else {
    const report = renderSummary(result)
    console.log(report)
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report)
    if (values.cache) await writeFile(values.cache, JSON.stringify(result.cache))
  }
  if (!result.ok) process.exitCode = 1
}

if (import.meta.main) await main()
