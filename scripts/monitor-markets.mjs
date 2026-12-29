#!/usr/bin/env node
/** Read only the public presets. Never load a user's configured sources, install a plugin or publish a directory. */
import { createHash } from 'node:crypto'
import { readFile, writeFile, appendFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { PRESETS } from '../lib/sources/presets.js'
import { queryStars, pool, safe, reason, etag } from '../lib/sources/stars.js'
import { loadSource, normalizeSourceUrl } from '../lib/sources/store.js'

const hash = text => createHash('sha256').update(text).digest('hex')
const identityOf = ({ repo, href, format }) => hash(JSON.stringify([repo, href, format]))
// A first PR or an expired Actions cache still has an independently measured baseline. Matching
// by repo AND endpoint AND format keeps a replacement source from inheriting unrelated counts.
const seed = createRequire(import.meta.url)('./market-baseline.json')
const initial = new Map(seed.markets.map(m => [identityOf(m), {
  count: m.count, skipped: m.skipped, asOf: seed.asOf, measured: true,
}]))

function coverageError(summary, old) {
  if (!summary.count) return 'empty'
  // Small edits to a curated list can be a large percentage. Check both absolute and relative loss.
  if (!old) return
  const lost = old.count - summary.count
  if (lost >= 20 && lost * 3 >= old.count) return 'coverage-drop'
}

function summarize(offerings, totals, old, tag) {
  const baseline = new Set(old?.fingerprints)
  const fingerprints = []
  const changes = []
  let latest = offerings[0]
  for (const item of offerings) {
    if ((item.publishedAt ?? 0) > (latest.publishedAt ?? 0)) latest = item
    const pair = JSON.stringify([item.name, item.version, item.install?.spec, item.install?.registry])
    const fingerprint = hash(pair).slice(0, 24)
    fingerprints.push(fingerprint)
    if (baseline.size && !baseline.has(fingerprint) && changes.length < 3)
      changes.push(safe(item.version ? `${item.name}@${item.version}` : item.name))
  }
  return {
    ...totals, etag: etag(tag),
    // Persist fingerprints, never the index, descriptions or installation addresses.
    fingerprints, changes,
    // Fixed-size fingerprints preserve order independence without retaining all serialized targets.
    digest: hash(fingerprints.sort().join('')),
    example: safe(latest.version ? `${latest.name}@${latest.version}` : latest.name),
    dated: !!latest.publishedAt,
  }
}

async function inspect(preset, old, fetch, timeoutMs, reader) {
  const { id, href, format } = preset
  let unchanged = false
  // A new parser must run against the document even when the remote ETag has not changed.
  const tag = old?.reader === reader ? etag(old?.etag) : undefined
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
  if (format && meta.format !== format && meta.format !== `community:${format}`) return { error: 'format-changed' }
  const totals = { count: offerings.length, skipped: meta.skipped, skippedBy: meta.skippedBy }
  const error = coverageError(totals, old)
  return error ? { summary: totals, error } : { summary: summarize(offerings, totals, old, meta.etag) }
}

export async function monitorMarkets({
  presets = PRESETS, fetch = globalThis.fetch, token, previous = {}, starsOnly = false,
  asOf = new Date().toISOString().slice(0, 10), limit = 10, timeoutMs = 90_000, reader = 'local',
} = {}) {
  const { unique, ranked, errors, snapshot, complete } = await queryStars(presets, { fetch, token, previous, asOf })
  if (starsOnly) return { snapshot, errors, ok: complete }

  // A market can return to the top ten after several days. Keep its last good summary while
  // the exact repository, endpoint and format remain configured, even during a GitHub outage.
  const configured = new Map()
  const markets = {}
  const missing = new Set(errors.map(e => e.repo))
  for (const preset of unique.values()) {
    const { repo, format } = preset
    const { key, href } = normalizeSourceUrl(preset.url)
    if (!href?.startsWith('https://')) throw new Error('Invalid preset URL')
    const identity = identityOf({ repo, href, format })
    configured.set(repo, { ...preset, key, href, identity })
    const last = previous.markets?.[identity]
    if (last?.repo === repo) {
      markets[identity] = { repo, good: last.good, failed: missing.has(repo) || !!last.failed, inactive: true }
    }
  }

  const selected = []
  const seen = new Set()
  for (const { repo, stars } of ranked) {
    const preset = configured.get(repo)
    const { key } = preset
    if (seen.has(key)) continue
    seen.add(key)
    selected.push({ ...preset, stars })
    if (selected.length === limit) break
  }

  const rows = await pool(selected, 2, async p => {
    const last = markets[p.identity]
    const old = last?.good ?? (asOf >= seed.asOf ? initial.get(p.identity) : undefined)
    const { summary, unchanged, error } = await inspect(p, old, fetch, timeoutMs, reader)
    // Keep a bad response out of both the comparison baseline and the next conditional request.
    const good = error ? old : { ...summary, asOf, reader }
    markets[p.identity] = { repo: p.repo, good, failed: !!error }
    return {
      repo: p.repo, stars: p.stars, error, summary, unchanged,
      previous: old?.asOf, previousCount: old?.count, previousSkipped: old?.skipped, seeded: !!old?.measured,
      recovered: !!(!error && last?.failed),
      delta: summary && old ? summary.count - old.count : null,
      changed: !!(summary?.digest && old?.digest && summary.digest !== old.digest),
    }
  })
  const healthy = rows.filter(row => !row.error).length
  const github = Object.fromEntries(ranked.map(({ repo, stars, etag }) => [repo, { stars, etag }]))
  const dropped = Object.values(previous.markets ?? {}).filter(m => !m.inactive && !rows.some(r => r.repo === m.repo)).map(m => safe(m.repo))
  return { ok: complete && healthy === limit, limit, healthy, snapshot, errors, rows, dropped, cache: { github, markets } }
}

export function renderSummary({ snapshot, errors, rows, dropped, healthy, limit }) {
  const n = Object.keys(snapshot.stars).length
  const lines = [
    `## DSH 市场巡检 · ${snapshot.asOf} UTC`, '',
    `星数查询 ${n}/${n + errors.length}，目录正常 ${healthy}/${limit}。仅统计有 GitHub 仓库的预设，按仓库和目录地址去重。`,
    ...(rows.some(row => row.seeded) ? [`部分市场暂无缓存，采用 [${seed.asOf} 的实测记录](${seed.reference}) 比较条目数。`] : []),
    ...errors.map(e => '- 排名不完整，未计入 `' + e.repo + '` ' + e.error),
    ...(dropped.length ? [`- 本轮未覆盖 ${dropped.join('、')}`] : []),
    '', '| 排名 | 仓库 | Stars | 可读取 | 跳过 | 对比上次成功 | 最近发布示例 | 状态 |',
    '|--:|---|--:|--:|--:|---|---|---|',
  ]
  rows.forEach(({ repo, stars, summary: s, previous, recovered, unchanged, error, delta, changed }, i) => {
    const diff = delta === null ? '—' : (delta > 0 ? '+' : '') + delta + (changed && !delta ? ' · 名称、版本或安装目标有变' : '')
    const example = s?.example ? '`' + safe(s.example) + '`' + (s.dated ? '' : '（无日期示例）') : '—'
    const status = error || (recovered ? '恢复' : unchanged ? '304 未变' : '正常')
    lines.push(`| ${i + 1} | ${repo} | ${stars} | ${s?.count ?? '—'} | ${s?.skipped ?? '—'} | ${diff} ${previous ? safe(previous) : ''} | ${example} | ${status} |`)
  })
  for (const row of rows) {
    const summary = row.summary
    if (row.error === 'coverage-drop' || row.error === 'empty') {
      const before = row.previousCount ? `上次成功可读 ${row.previousCount} 条，跳过 ${row.previousSkipped} 条。` : ''
      lines.push('', `- **请核查 ${row.repo}**。${before}本次可读 ${summary.count} 条，跳过 ${summary.skipped} 条。请核对上游条目总量和筛选规则，本次未更新基线。`)
    }
    const skips = Object.entries(summary?.skippedBy ?? {})
      .filter(([code, n]) => /^[a-z][a-z0-9-]{0,48}$/.test(code) && Number.isSafeInteger(n) && n > 0)
      .sort(([a, n], [b, m]) => m - n || a.localeCompare(b, 'en'))
    if (skips.length) lines.push('', '- ' + row.repo + ' 跳过原因 ' +
      skips.map(([code, n]) => '`' + code + '` × ' + n).join('、'))
    if (row.error) continue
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
  const result = await monitorMarkets({ previous, token: process.env.GH_TOKEN, starsOnly, reader: process.env.MARKET_READER_HASH })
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
