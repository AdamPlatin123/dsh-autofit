/** Shared GitHub metadata reader. Only the Actions job supplies a token. */
import { fetchJson } from './store.js'

const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i
const count = n => Number.isSafeInteger(n) && n >= 0
const etag = s => typeof s === 'string' && /^(?:W\/)?"[!#-~]{1,250}"$/.test(s) ? s : undefined
const safe = s => typeof s === 'string' && /^[\w.+@/-]{1,250}$/.test(s) ? s : '—'
const reason = e => count(e?.status) ? `HTTP ${e.status}` : safe(e?.code || 'error')

// Bound simultaneous large JSON decodes. Keep the results in rank order even when a request times out.
export async function pool(items, width, task) {
  const results = []
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      results[i] = await task(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return results
}

async function starsFor(repo, { fetch, token, previous }) {
  const old = previous.github?.[repo]
  try {
    const result = await fetchJson(`https://api.github.com/repos/${repo}`, {
      timeoutMs: 10_000, maxBytes: 512 * 1024, redirect: 'error',
      etag: count(old?.stars) ? etag(old.etag) : undefined,
      // Authentication is scoped to this one request. Never follow redirects or forward the token to an index.
      fetch: (url, init) => fetch(url, { ...init, headers: {
        ...init.headers, accept: 'application/vnd.github+json', 'user-agent': 'dsh-autofit-market-watch',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      } }),
    })
    const stars = result.status === 304 ? old.stars : result.value?.stargazers_count
    if (!count(stars) || result.value?.private === true ||
        (result.value?.full_name && result.value.full_name.toLowerCase() !== repo.toLowerCase())) return { repo, error: 'unavailable' }
    return { repo, stars, etag: etag(result.etag) }
  } catch (e) {
    return { repo, error: reason(e) }
  }
}

export { safe, reason, etag }

export async function queryStars(presets, { fetch, token, previous = {}, asOf }) {
  // A preset without a GitHub repository cannot be ranked. Resolve aliases only once, ignoring case.
  const unique = new Map()
  for (const p of presets) {
    if (!p.repo) continue
    if (!repoPattern.test(p.repo) || ['.', '..'].includes(p.repo.split('/')[1])) throw new Error('Invalid preset repository')
    const key = p.repo.toLowerCase()
    if (!unique.has(key)) unique.set(key, p)
  }
  const lookups = await pool([...unique.values()], 3, p => starsFor(p.repo, { fetch, token, previous }))
  const errors = lookups.filter(r => r.error)
  const ranked = lookups.filter(r => !r.error).sort((a, b) => b.stars - a.stars || a.repo.localeCompare(b.repo, 'en'))
  const snapshot = { asOf, stars: Object.fromEntries(ranked.map(r => [r.repo, r.stars])) }
  const complete = ranked.length > 0 && !errors.length
  return { unique, ranked, errors, snapshot, complete }
}
