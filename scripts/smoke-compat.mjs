#!/usr/bin/env node
/** Real, local DSH smoke test on the pinned CI runtime. Only the two generated fixtures may execute. */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { autofix } from '../lib/autofix/index.js'

const dir = mkdtempSync(path.join(tmpdir(), 'autofit-smoke-'))
const env = {
  PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, DSH_HOME: path.join(dir, '.dsh'),
  CI: '1', npm_config_offline: 'true', pnpm_config_offline: 'true', npm_config_registry: 'http://127.0.0.1:1',
}
for (const key of ['SystemRoot', 'WINDIR', 'PATHEXT', 'ComSpec', 'LANG', 'TMPDIR', 'TMP', 'TEMP'])
  if (process.env[key]) env[key] = process.env[key]
const options = { outDir: path.join(dir, 'patched'), probe: { browser: false, env, bin: process.env.DSH_AUTOFIT_DSH_BIN } }
function create(kind) {
  const name = 'autofit-smoke-' + kind
  const root = path.join(dir, kind)
  mkdirSync(root)
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name, version: '1.0.0', type: 'module', main: './index.js',
    engines: kind === 'gate' ? { dsh: '>=9.0.0' } : {},
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(path.join(root, 'index.js'), 'export function apply(ctx) { ctx.logger.info("Autofit isolated smoke test") }\n')
  const patch = kind === 'gate' ? `- insert:\n    - id: ${name}\n      name: ${name}\n` : `insert:\n  - id: ${name}\n    name: ${name}\n`
  writeFileSync(path.join(root, 'cordis.patch.yml'), patch)
  return root
}
try {
  const gate = await autofix(create('gate'), options)
  console.log('DSH', gate.initial.host.version, 'gate', gate.verdict, gate.final.codes)
  assert.equal(gate.verdict, 'incompatible')
  assert.equal(gate.artifact, null)
  assert.equal(gate.rounds.length, 1)
  const legacy = create('legacy')
  const before = readFileSync(path.join(legacy, 'cordis.patch.yml'), 'utf8')
  const repair = await autofix(legacy, options)
  console.log('legacy patch', repair.rounds.map(r => [r.verdict, r.codes, r.L2host]))
  assert.equal(repair.verdict, 'fixed', repair.error)
  assert.equal(repair.artifact.usable, true)
  assert.deepEqual(repair.changes.map(c => c.rule), ['patch-dialect'])
  assert.equal(repair.final.layers.L2.host.status, 'clean')
  assert.equal(readFileSync(path.join(legacy, 'cordis.patch.yml'), 'utf8'), before)
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
