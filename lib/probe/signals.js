/**
 * Parse install logs, boot logs and browser console output into structured L1/L2 signals.
 * Legacy lab output and the 0.3 startup audit formats are covered in test/probe-signals.test.mjs.
 */
import { stripVTControlCharacters } from 'node:util'

/** Diagnosis codes: why something failed, in terms the repair ladder can act on. */
const DIAGNOSES = [
  ['incompatible-version', /is incompatible with dsh|incompatible-version/i],
  ['not-bundle', /declares no dsh\.bundle\b|installed as a plain dependency, not a profile layer/i],
  ['unsupported-platform', /bundle activation rejected:|Bundle supports Host platforms .+; the DSH Host is running /i],
  ['legacy-patch-dialect', /must be a top-level YAML array of loader patch entries/i],
  ['native-build', /Failed to load native module|\.node['"]?\b.*(not found|Cannot find)|gyp ERR/i],
  ['build-scripts-blocked', /Ignored build scripts:/i],
  ['missing-dependency', /ERR_MODULE_NOT_FOUND|Cannot find (package|module) '/i],
  ['schema-additional-properties', /additionalProperties must be explicitly true or false/i],
  ['tool-output-required', /must declare output \{ ?schema, render/i],
  ['inject-contract', /cannot get property "[^"]+" without inject/i],
  ['sidecar', /SidecarError|sidecar exited/i],
  ['missing-service', /pending \(waiting for services?: [^)]+\)/i],
  ['client-asset-404', /Failed to fetch dynamically imported module/i],
  ['network', /ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ERR_PNPM_FETCH|socket hang up|ERR_SOCKET|early EOF|unexpected disconnect while reading|fetch-pack|Could not resolve host|Failed to connect to/i],
  ['not-published', /ERR_PNPM_NO_MATCHING_VERSION|ERR_PNPM_FETCH_404|E404|No matching version/i],
  // The trial machine's package manager refused the command itself (pnpm 9 on a profile workspace without -w)
  // or is missing (no pnpm on PATH, none bundled): nothing about the plugin was tested.
  ['package-manager', /ERR_PNPM_ADDING_TO_ROOT|spawn pnpm ENOENT|pnpm was not found/i],
]

export function diagnose(text) {
  return DIAGNOSES.filter(([, re]) => re.test(text)).map(([code]) => code)
}

/** L1: classify `dsh plugin add` output. */
export function parseInstall(log, exitCode) {
  log = stripVTControlCharacters(log)
  const builds = /Ignored build scripts: ([^\n│]+?)\.?\s*(?:│|\n|$)/.exec(log)
  const blockedBuilds = builds ? builds[1].split(',').map((s) => s.trim().replace(/\.$/, '')).filter(Boolean) : []
  const codes = diagnose(log)
  let requirements
  // 0.1.7 and 0.2.0 call this field peerDependencies; newer hosts also report engines.dsh.
  const req = /is incompatible with dsh [^:\n]+: (?:requirements|peerDependencies|peers) (\{[^\n]*?\})\./i.exec(log)
  if (req) try { requirements = JSON.parse(req[1]) } catch { /* keep undefined */ }
  let status
  // DSH can add an ordinary dependency successfully without selecting a plugin layer.
  if (codes.includes('not-bundle') || codes.includes('unsupported-platform')) status = 'error'
  else if (exitCode === 0) status = 'installed'
  else if (exitCode === 124 || exitCode === 127) status = 'infra-fail'
  else if (codes.includes('incompatible-version')) status = 'incompatible'
  else if (codes.includes('not-published')) status = 'not-published'
  else if (codes.includes('network') || codes.includes('package-manager')) status = 'infra-fail'
  else status = 'error'
  const errorLine = log.split('\n').find((l) => /installation rejected|is incompatible with dsh|bundle activation rejected|declares no dsh\.bundle|ERR_PNPM|^\s*E[A-Z]+\b|error|was not found/i.test(l) && !/^\s+at /.test(l))
  // Transient network retries during a successful install are not a finding.
  const kept = codes.filter((c) => (c !== 'build-scripts-blocked' || blockedBuilds.length) && (c !== 'network' || status === 'infra-fail'))
  if (exitCode === 124) kept.push('install-timeout')
  return { status, exitCode, requirements, blockedBuilds, codes: kept, error: status === 'installed' ? undefined : errorLine?.trim().slice(0, 400) }
}

/** The launcher may decorate its URL with ANSI escapes. */
export function bootUrl(log) {
  return /dsh web: (https?:\/\/\S+)/.exec(stripVTControlCharacters(log))?.[1] ?? null
}

/** L2 host half: targetName is the package key selected by the trial profile. */
export function parseBoot(log, targetName) {
  log = stripVTControlCharacters(log).replaceAll('\r\n', '\n')
  const failures = []
  const seen = new Set()
  const push = (entry, pkg, error, codes = diagnose(error)) => {
    const key = `${entry}|${error}`
    if (seen.has(key)) return
    seen.add(key)
    failures.push({ entry, package: pkg, error: error.slice(0, 600), codes })
  }
  // DSH can skip an entire layer and still start Web. Keep the skip reason
  // local to its named layer so it cannot be mistaken for a global failure.
  log = log.replace(/^dsh: skipping profile bundle "([^"\r\n]+)": .*$/gm, (line, name) => {
    if (name === targetName) push(null, name, line, ['load-unverified', ...diagnose(line)])
    return ''
  })
  const url = bootUrl(log)
  // 0.1.7+: "dsh: warning: N entry did not activate" then "<id> (<package>): <Error…>"
  for (const m of log.matchAll(/^([\w@./-]+) \(([\w@./-]+)\): (.+)$/gm)) push(m[1], m[2], m[3])
  // ≤0.1.5 fatal form: "Error: dsh: plugin tree failed to load: …" then "<package>: <Error…>"
  for (const m of log.matchAll(/^(@?[\w.-]+(?:\/[\w.-]+)?): (\w*Error\b.*)$/gm)) {
    if (!/^(?:\w*Error|Caused by)$/.test(m[1])) push(m[1], m[1], m[2])
  }
  // 0.1.5 fatal form: "…failed to apply loader entry <id> (<package>): <message>" nested inside one line
  for (const m of log.matchAll(/failed to apply loader entry (?!include\b)([\w@./-]+) \(([\w@./-]+)\): ([^\n]+)/g)) push(m[1], m[2], m[3])
  // 0.3 CLI prints StartupError.message, without the exception's class name.
  // Failed plugins get a Package line, pending plugins get only a padded entry id.
  const startup = /startup failed: \d+ required plugins? did not activate/.test(log)
  if (startup) {
    for (const m of log.matchAll(/^  (\S+)(?: \(required\))?\n    Package: (.+)\n    (.+)/gm)) {
      push(m[1], m[2], m[3])
    }
    const pending = /^Plugins waiting for services \(\d+\):\n  Plugin +Missing services\n((?:  [^\n]+(?:\n|$))+)/m.exec(log)
    for (const line of pending?.[1].split('\n') ?? []) {
      const row = /^  (\S+)(?: \(required\))? {2,}(.+)$/.exec(line)
      if (row) push(row[1], null, 'pending (waiting for services: ' + row[2] + ')')
    }
  }
  const warned = /did not activate/.test(log)
  const fatal = startup || /plugin tree failed to load|StartupError/.test(log)
  return {
    url,
    fatal,
    hostFailures: failures,
    unattributed: warned && failures.length === 0,
    missingCredential: /MISSING_CREDENTIAL/.test(log),
  }
}

/** L2 client half: classify browser console errors/exceptions collected over CDP. */
export function parseClient(messages) {
  const failures = []
  const netWarnings = []
  for (const message of messages) {
    const text = stripVTControlCharacters(message).replaceAll('\r\n', '\n')
    const boot = /web boot: (?:warning: )?\d+ (?:required )?entr(?:y|ies) did not activate/i.exec(text)
    if (boot) {
      // Optional entries use console.warn on newer clients. Preserve each package's own cause.
      const items = [...text.matchAll(/^([\w@./-]+)(?: \(required\))?: ((?:import failed|pending \(|failed\b|disposed\b).*)$/gm)]
      if (!items.length) failures.push({ entry: null, error: text.slice(0, 600), codes: diagnose(text) })
      for (const item of items) {
        const detail = boot[0] + '\n' + item[0]
        failures.push({ entry: item[1], error: detail.slice(0, 600), codes: diagnose(detail) })
      }
      continue
    }
    if (/Failed to load resource/i.test(text)) { netWarnings.push(text); continue }
    const named = /^(\S+) failed to load\b(.*)$/is.exec(text)
    // 0.1.5 form: "Error: failed to import loader entry <id> (<package>): <message>"
    const entry = /failed to (?:import|apply) loader entry \S+ \(([^)]+)\)/i.exec(text)
    if (named || entry || /Failed to fetch dynamically imported module|web boot: window\.__ModuleLoader__ bootstrap facade is missing/i.test(text)) {
      failures.push({ entry: named?.[1] ?? entry?.[1] ?? null, error: text.slice(0, 600), codes: diagnose(text) })
    }
  }
  return { clientFailures: failures, netWarnings }
}

/**
 * Services renamed or removed by DSH, with the upgrade card that documents each change.
 * A plugin stuck "waiting for service: <old>" maps to a rule-tier fix.
 */
export const KNOWN_SERVICE_RENAMES = {
  settingsScope: { to: 'configForms', since: '0.1.7-rc.1', card: 'DSH-0.1.7-J1-27' },
}

/** Services a failure text says an entry is waiting for, with any known rename. */
export function waitingServices(text) {
  const matches = String(text).matchAll(/waiting for services?: ([\w.-]+(?:, *[\w.-]+)*)/g)
  return [...matches].flatMap((m) => m[1].split(/, */)).map((svc) => {
    // Plugin older than host: it waits for a name the host retired.
    if (Object.hasOwn(KNOWN_SERVICE_RENAMES, svc)) return { service: svc, ...KNOWN_SERVICE_RENAMES[svc], direction: 'plugin-older-than-host' }
    // Plugin newer than host: it waits for the new name on a host that still serves the old one.
    const old = Object.entries(KNOWN_SERVICE_RENAMES).find(([, r]) => r.to === svc)
    if (old) return { service: svc, from: old[0], since: old[1].since, card: old[1].card, direction: 'plugin-newer-than-host' }
    return { service: svc }
  })
}
