import path from 'node:path'
import { stopRepair, versionRejected } from './rules.js'

// probe() resolves local specs against the caller's cwd before it enters a fresh profile.
function sameSpec(a, b) {
  if (a === b) return true
  const local = (s) => path.resolve(s.replace(/^file:/, ''))
  return (path.isAbsolute(b) || b.startsWith('file:')) && local(a) === local(b)
}

/** Retests must cover the plugin and the failed surfaces seen in earlier rounds. */
export function trialChecks() {
  let hostVersion, pluginName
  let requireClient = false
  let requireHost = false
  return (r, spec, expected) => {
    const { L1, L2 } = r.layers ?? {}
    const describe = L1?.describe
    const codes = new Set([...(r.codes ?? []), ...(L1?.codes ?? [])])
    for (const layer of [L2?.host, L2?.client]) {
      for (const f of layer?.failures ?? []) {
        if (f.collateral) codes.add('collateral-damage')
        for (const code of f.codes ?? []) codes.add(code)
      }
    }
    const mark = (verdict, code) => ({ ...r, verdict, codes: [...codes.add(code)] })
    const current = { ...r, codes: [...codes] }
    if (versionRejected(current)) return mark('incompatible', 'incompatible-version')
    hostVersion ??= r.host?.version
    pluginName ??= describe?.name
    if ((spec && r.spec && !sameSpec(spec, r.spec)) ||
        (hostVersion && r.host?.version && hostVersion !== r.host.version) ||
        (pluginName && describe?.name && pluginName !== describe.name) ||
        (expected?.name && describe?.name && expected.name !== describe.name) ||
        (expected?.version && describe?.version && expected.version !== describe.version)) {
      return mark('inconclusive', 'trial-mismatch')
    }
    requireHost ||= L2?.host?.status === 'failed' || Boolean(L2?.host?.failures?.length)
    requireClient ||= L2?.client?.status === 'failed' || Boolean(L2?.client?.failures?.length) ||
      Boolean(describe?.surfaces?.some((s) => s.endsWith('-client')))
    if (r.verdict === 'pass') {
      if ((L1?.status && L1.status !== 'installed') || ((L1 || L2 || requireHost) && L2?.host?.status !== 'clean') ||
          (requireClient && L2?.client?.status !== 'clean') || L2?.client?.status === 'failed' ||
          L2?.host?.failures?.length || L2?.client?.failures?.length || L2?.host?.fatal || stopRepair(current)) {
        return mark('inconclusive', 'load-unverified')
      }
    } else if (r.verdict === 'fail' && L2?.host?.status === 'failed' && !L2.host.failures?.length) {
      return mark('fail', 'unattributed-failure')
    } else if (['installed', 'inconclusive'].includes(r.verdict) ||
               ['unverified', 'timeout', 'infra-fail'].includes(L2?.host?.status)) {
      return mark(r.verdict === 'fail' ? 'inconclusive' : r.verdict, 'load-unverified')
    }
    return current
  }
}
