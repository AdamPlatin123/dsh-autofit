#!/usr/bin/env node
/**
 * dsh-autofit CLI.
 *   dsh-autofit probe <spec> [--allow-builds a,b] [--exempt] [--no-browser] [--bin <dsh>] [--keep] [--json]
 *                   [--home <dir> --phase install|boot]   (split: install with network, boot offline)
 *   dsh-autofit fix <spec> [--allow-builds a,b] [--no-browser] [--bin <dsh>] [--json]   trial → repair → re-trial
 *   dsh-autofit compat [directory|package.json|--profile dir] [--dsh v1,v2] [--node x.y.z] [--json]
 *   dsh-autofit host [--bin <dsh>]
 * Exit codes for probe: 0 pass, 1 fail, 2 incompatible, 3 infra-fail/inconclusive/not-published.
 */
import { detectHost, probe } from '../lib/probe/index.js'
import { autofix } from '../lib/autofix/index.js'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const value = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const positional = argv.filter((a, i) => !a.startsWith('--') && !['--allow-builds', '--bin', '--home', '--phase', '--out', '--dsh', '--node', '--profile', '--platform', '--arch'].includes(argv[i - 1]))
const [cmd, spec] = positional

const ICON = { clean: '✅', failed: '❌', unverified: '◻️', 'not-executed': '◻️', timeout: '⏱', 'infra-fail': '⚠️' }

if (cmd === 'targets') {
  const { inspectManifest, inspectProfile } = await import('../lib/targets/profile.js')
  const { readFileSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  try {
    if (positional.length > 2 || (flag('profile') && spec) ||
        ['profile', 'node', 'platform', 'arch', 'dsh'].some(key => flag(key) && (!value(key) || value(key).startsWith('--'))))
      throw Error('Use targets <package> or targets --profile <directory> with exact versions')
    const options = { dsh: value('dsh'), node: value('node'), platform: value('platform'), arch: value('arch') }
    const dir = spec ?? '.'
    const report = flag('profile') ? inspectProfile(value('profile'), options)
      : inspectManifest(JSON.parse(readFileSync(statSync(dir).isDirectory() ? join(dir, 'package.json') : dir, 'utf8')), options)
    const rows = report.packages ?? [report]
    if (flag('json')) console.log(JSON.stringify(report, null, 2))
    else {
      console.log('静态预检，不代表已安装或可运行。平台参数指 DSH 宿主。')
      for (const row of rows) {
        console.log(`${row.name}@${row.version} · ${row.host.platform}/${row.host.arch} · DSH ${row.host.dsh ?? '?'} · ${row.host.gate}` +
          (report.packages ? ' · ' + (row.selected == null ? '选择状态未知' : row.selected ? '已选中' : '未选中') : ''))
        if (row.host.peerWarning) console.log('npm-peer-prerelease\t同一项目中已安装该预发布版 DSH 时，请核对 npm peer 解析。')
        for (const t of row.targets) console.log([t.label, t.status, t.reason].join('\t'))
      }
      for (const x of report.unresolved ?? []) console.log(x.key, x.reason)
    }
    if (rows.some(row => row.reasons.length)) process.exitCode = 2
    else if (report.unresolved?.length) process.exitCode = 3
  } catch (e) { console.error('targets:', e.message); process.exitCode = 64 }
} else if (cmd === 'compat') {
  const { compatibility, profileCompatibility } = await import('../lib/compat.js')
  const { readFileSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  try {
    const dir = spec ?? '.'
    if (['node','dsh'].some(k => flag(k) && !value(k))) throw Error('Missing version argument')
    const options = { targets: value('dsh')?.split(',').map(s => s.trim()), node: value('node') }
    if (positional.length > 2 || (flag('profile') && (!value('profile') || spec || value('profile').startsWith('--'))))
      throw Error('Use a plugin directory or --profile <directory>')
    const report = flag('profile') ? profileCompatibility(value('profile'), options)
      : compatibility(JSON.parse(readFileSync(statSync(dir).isDirectory() ? join(dir, 'package.json') : dir, 'utf8')), options)
    if (flag('json')) console.log(JSON.stringify(report, null, 2))
    else if (report.packages) {
      console.log(`${report.packages.length} packages · Node ${report.node} · static declarations only (not a trial)`)
      console.log('DSH\tblocked\tnew vs first target\treview')
      for (const row of report.targets)
        console.log([row.version, ...[row.blocked, row.newlyBlocked, row.needsReview].map(list => list.join(', ') || '-')].join('\t'))
      for (const pkg of report.packages) {
        const versions = pkg.rows.filter(r => r.peerWarning).map(r => r.version)
        if (versions.length) console.log(['npm-peer-prerelease', pkg.dependencyName ?? pkg.name, versions.join(', ')].join('\t'))
      }
      for (const item of report.unresolved) console.log(`unresolved\t${item.name}\t${item.reason}`)
    } else {
      console.log(`${report.name ?? dir} · Node ${report.node} · static declarations only (not a trial)`)
      console.log('DSH\tgate\tstatus\tAutofit slot\tconflicts')
      for (const row of report.rows) {
        const conflicts = [...row.nodeChecks,...row.native,...row.additional]
          .filter(c => c.status !== 'matches').map(c => `${c.name}=${JSON.stringify(c.range)} (${c.status})`)
        if (row.peerWarning) conflicts.push(`npm-peer-prerelease (if installed together, ${row.peerWarning.name}=${JSON.stringify(row.peerWarning.range)})`)
        console.log([row.version,row.gate,row.status,row.entry ?? 'unknown',conflicts.join(', ')].join('\t'))
      }
    }
    if (report.targets?.some(t => t.blocked.length) || report.rows?.some(r => r.status.endsWith('-mismatch'))) process.exitCode = 2
    else if (report.unresolved?.length) process.exitCode = 3
  } catch (err) {
    console.error('compat:', err.message)
    process.exitCode = 64
  }
} else if (cmd === 'fix' && spec) {
  const r = await autofix(spec, {
    probe: { bin: value('bin'), allowBuilds: value('allow-builds')?.split(',').filter(Boolean), browser: flag('no-browser') ? false : undefined },
    outDir: value('out'),
    onProgress: (e) => { if (!flag('json')) console.error(`  · ${e.stage}${e.round ? ` round ${e.round}` : ''}${e.changes ? `: ${e.changes.map((c) => c.rule).join(', ')}` : ''}`) },
  })
  if (flag('json')) { const { initial, final, ...rest } = r; console.log(JSON.stringify({ ...rest, final: { verdict: final?.verdict, codes: final?.codes, layers: final?.layers } }, null, 2)) } else {
    console.log(`${spec}`)
    for (const rd of r.rounds) console.log(`  round ${rd.round}: ${rd.verdict}${rd.codes?.length ? `  [${rd.codes.join(', ')}]` : ''}`)
    for (const c of r.changes) console.log(`  ${c.tier} ${c.rule}  ${c.file}: ${c.detail}`)
    for (const a of r.needsApproval) console.log(`  needs approval: ${a.kind} ${a.packages?.join(', ') ?? ''} — ${a.why}`)
    for (const u of r.unresolved) console.log(`  unresolved: ${u.code} — ${u.hint}`)
    if (r.notRepairable) console.log(`  not repaired: ${r.reason}`)
    console.log(`  verdict: ${r.verdict}${r.artifact?.usable ? `  → ${r.artifact.file}` : ''}${r.error ? `  (error: ${r.error})` : ''}`)
  }
  process.exit({ pass: 0, fixed: 0, fail: 1, incompatible: 2 }[r.verdict] ?? 3)
} else if (cmd === 'host') {
  console.log(JSON.stringify(detectHost({ bin: value('bin') ?? 'dsh' }), null, 2))
} else if (cmd === 'probe' && spec) {
  const r = await probe(spec, {
    bin: value('bin'),
    allowBuilds: value('allow-builds')?.split(',').filter(Boolean),
    exempt: flag('exempt'),
    browser: flag('no-browser') ? false : undefined,
    keep: flag('keep'),
    home: value('home'),
    phase: value('phase'),
  })
  if (flag('json')) console.log(JSON.stringify(r, null, 2))
  else {
    const { L1, L2 } = r.layers
    console.log(`DSH ${r.host.version} (${r.host.tier})  ${spec}`)
    console.log(`  L1 install : ${L1.status}${L1.exempted ? ' (exempted)' : ''}${L1.blockedBuilds?.length ? `  blocked builds: ${L1.blockedBuilds.join(', ')}` : ''}`)
    if (L1.status === 'incompatible' && L1.requirements) console.log(`               requires ${JSON.stringify(L1.requirements)}`)
    else if (L1.error) console.log(`               ${L1.error.slice(0, 200)}`)
    if (r.verdict === 'installed') console.log('  (install phase only — run again with --phase boot)')
    if (L2.host) {
      console.log(`  L2 host    : ${ICON[L2.host.status] ?? ''} ${L2.host.status}`)
      for (const f of L2.host.failures) console.log(`               ${f.entry}: ${f.error.slice(0, 160)}`)
    }
    if (L2.client) {
      console.log(`  L2 client  : ${ICON[L2.client.status] ?? ''} ${L2.client.status}${L2.client.reason ? ` — ${L2.client.reason}` : ''}`)
      for (const f of L2.client.failures ?? []) console.log(`               ${f.error.slice(0, 160)}`)
    }
    console.log(`  verdict    : ${r.verdict}${r.codes.length ? `  [${r.codes.join(', ')}]` : ''}  (${Math.round(r.durationMs / 1000)}s)`)
    if (r.home) console.log(`  home kept  : ${r.home}`)
  }
  process.exit({ pass: 0, installed: 0, fail: 1, incompatible: 2 }[r.verdict] ?? 3)
} else {
  console.error('usage: dsh-autofit targets [dir|--profile dir] [--dsh version] [--node version] [--platform linux] [--arch arm64] [--json]\n       dsh-autofit compat [dir|--profile dir] [--dsh v1,v2] [--node x.y.z] [--json]\n       dsh-autofit probe <spec> [--allow-builds a,b] [--exempt] [--no-browser] [--bin <dsh>] [--keep] [--json]\n       dsh-autofit fix <spec> [--allow-builds a,b] [--no-browser] [--bin <dsh>] [--out <dir>] [--json]\n       dsh-autofit host [--bin <dsh>]')
  process.exit(64)
}
