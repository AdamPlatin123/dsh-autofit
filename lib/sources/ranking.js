import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { writeAtomic } from './store.js'
import { PRESETS } from './presets.js'
import { queryStars } from './stars.js'

const bundled = createRequire(import.meta.url)('./market-stars.json')
const running = new Map()
const DAY = 86_400_000
const validCount = n => Number.isSafeInteger(n) && n >= 0

// Keep the last complete ranking if a repo is down. Never mix dates in a top ten.
async function lookup(file, refresh, fetch, now) {
  let source = bundled
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'))
    if (saved.at <= now && new Date(saved.at).toISOString().slice(0, 10) === saved.asOf &&
        PRESETS.every(p => !p.repo || validCount(saved.stars?.[p.repo]))) source = saved
  } catch { /* first use or damaged cache */ }
  if (!refresh || now - source.at < DAY) return source
  if (!running.has(file)) {
    const operation = queryStars(PRESETS, { fetch, asOf: new Date(now).toISOString().slice(0, 10) })
      .then(async ({ snapshot, complete, errors }) => {
        if (!complete) return { ...source, failed: errors.length }
        const updated = { ...snapshot, at: now }
        await mkdir(dirname(file), { recursive: true })
        await writeAtomic(file, JSON.stringify(updated))
        return updated
      }).finally(() => running.delete(file))
    running.set(file, operation)
  }
  return running.get(file)
}

export async function rankedPresets(status, dataDir, { refresh = false, fetch = globalThis.fetch, now = Date.now() } = {}) {
  const { stars, asOf, failed = 0 } = await lookup(join(dataDir, 'market-stars.json'), refresh, fetch, now)
  const sorted = status.map(p => ({
    ...p, stars: p.repo && validCount(stars[p.repo]) ? stars[p.repo] : null,
  })).sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1) || (a.repo ?? '').localeCompare(b.repo ?? '', 'en'))
  const seen = new Set()
  for (const p of sorted) {
    p.rank = null
    if (p.stars == null || seen.size === 10 || seen.has(p.repo.toLowerCase())) continue
    seen.add(p.repo.toLowerCase())
    p.rank = seen.size
  }
  return { presets: sorted, starsAsOf: asOf, failed }
}
