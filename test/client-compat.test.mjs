import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as flush } from 'node:timers/promises'
import vm from 'node:vm'

// Run the actual ModuleLoader script with no browser, network or DSH. Expose the
// dock callbacks only inside this VM so tests can drive jobs without a timer.
const source = readFileSync(new URL('../bundle/client.js', import.meta.url), 'utf8')
  .replace("inject: ['slots', 'locale', 'connection', 'remote'],",
    'AutofitDialog, installReady, restoreJobs, eventLine, statusText, jobs: () => dock.jobs,')
const t = key => key
const reply = body => ({ json: async () => body })

function client(fetch, installBundle, timers = {}) {
  let definition, current
  const window = { __ModuleLoader__: { load: d => { definition = d } }, addEventListener() {}, removeEventListener() {} }
  vm.runInNewContext(source, { window, fetch, setTimeout: () => {}, ...timers })
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: 'Fragment',
    useCallback: f => f,
    useRef: value => ({ current: value }),
    useState: initial => {
      const hooks = current
      const i = hooks.i++
      if (!(i in hooks)) hooks[i] = initial
      return [hooks[i], value => { hooks[i] = value }]
    },
    useEffect: (effect, deps) => {
      const hooks = current
      const i = hooks.i++
      const old = hooks[i]
      if (old && old.deps.length === deps.length && deps.every((d, j) => d === old.deps[j])) return
      hooks.effects.push(() => {
        old?.cleanup?.()
        hooks[i] = { deps, cleanup: effect() }
      })
    },
  }
  const plugin = definition.factory(() => React)
  const slots = {}
  plugin.apply({
    inject: (_, fn) => fn({ remote: { pluginManager: { installBundle } }, effect: () => {} }),
    effect: fn => fn(),
    locale: { register: () => {}, bind: () => t },
    slots: { inject: (_, fn) => fn(), register: (slot, render) => { slots[slot.name] = render } },
  })
  // Flush effects *after* render: an effect that clears stale state still leaves
  // one incorrect frame, which the assertions on the returned tree must catch.
  function mount(render) {
    const hooks = {}
    return props => {
      current = hooks
      hooks.i = 0
      hooks.effects = []
      const tree = render({ t, ...props })
      hooks.effects.forEach(effect => effect())
      return tree
    }
  }
  return { plugin, mount, badge: () => mount(slots['plugins.detail.badge']), detail: mount(slots['plugins.detail.section']) }
}

const bundle = (name, version, installed = true) => ({ subject: { kind: 'bundle', pkg: { name, version, installed } } })
function deferredChecks() {
  const requests = []
  const app = client((path, init) => new Promise(resolve => {
    requests.push({ path, body: JSON.parse(init.body), send: value => resolve(reply({ ok: true, value })) })
  }))
  return { ...app, requests }
}

test('installed badge and section share a pending request only for the same name and version', async () => {
  const { badge, detail, mount, requests } = deferredChecks()
  const render = badge()
  const subject = bundle('@demo/tool', '1.0.0')
  assert.equal(render(subject), null)
  const child = detail(subject).children.find(c => c?.type?.name === 'BackgroundResult')
  const section = mount(child.type)
  assert.equal(section(child.props), null)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].path, '/api/autofit/status')
  assert.deepEqual(requests[0].body, { name: '@demo/tool', version: '1.0.0' })
  requests[0].send({ version: '1.0.0', verdict: 'pass' })
  await flush()
  assert.ok(render(subject))
  assert.ok(section(child.props))
  assert.equal(badge()(subject), null)
  assert.equal(requests.length, 2, 'a remount rechecks after the previous request completed')
})

test('no stale badge on first render after upgrade, package switch, or uninstall, even with reordered replies', async () => {
  const { badge, requests } = deferredChecks()
  const render = badge()
  const old = bundle('tool', '1.0.0')
  const next = bundle('tool', '2.0.0')
  const other = bundle('other', '2.0.0')
  render(old)
  requests[0].send({ verdict: 'pass', spec: 'tool@1.0.0' })
  await flush()
  assert.ok(render(old))
  assert.equal(render(next), null)
  assert.equal(render(other), null)
  assert.equal(requests.length, 3)
  requests[2].send({ verdict: 'fail', version: '2.0.0' })
  await flush()
  assert.match(JSON.stringify(render(other)), /badgeFail/)
  requests[1].send({ verdict: 'pass', version: '2.0.0' })
  await flush()
  assert.match(JSON.stringify(render(other)), /badgeFail/)
  assert.equal(render(bundle('other', '2.0.0', false)), null)
  assert.equal(requests.length, 3)
  assert.equal(render(other), null)
  requests[3].send(null)
  await flush()
  assert.equal(render(other), null)
})

test('legacy status must identify the requested version and cannot contradict the installed package', async () => {
  for (const [value, visible] of [
    [{ spec: '@demo/a@1.0.0' }, true],
    [{ spec: '/tmp/demo', L1: { describe: { name: '@demo/a', version: '1.0.0' } } }, true],
    [{ spec: '@demo/a@0.1.0' }, false],
    [{ version: '1.0.0', spec: '@demo/b@1.0.0' }, false],
    [{ version: '1.0.0', spec: '@demo/a@0.1.0' }, false],
    [{ version: '0.1.0', spec: '@demo/a@1.0.0' }, false],
    [{ version: '1.0.0', L1: { describe: { name: '@demo/b', version: '1.0.0' } } }, false],
    [{ version: '1.0.0', L1: { describe: { version: '2.0.0' } } }, false],
    [{}, false],
  ]) {
    const { badge, requests } = deferredChecks()
    const render = badge()
    const pkg = bundle('@demo/a', '1.0.0')
    render(pkg)
    requests[0].send({ ...value, verdict: 'pass' })
    await flush()
    assert.equal(Boolean(render(pkg)), visible, JSON.stringify(value))
  }
  const { badge, requests } = deferredChecks()
  const render = badge()
  render(bundle('legacy'))
  assert.deepEqual(requests[0].body, { name: 'legacy' })
  requests[0].send({ verdict: 'pass' })
  await flush()
  assert.ok(render(bundle('legacy')))
})

const job = { id: 'test', status: 'ready', result: { install: 'tool@1.0.0' } }

test('manual install compares the original input but applies the checked pin, with legacy fallback', async () => {
  function find(tree, type, label) {
    if (tree?.type === type && (!label || tree.children.includes(label))) return tree.props
    return tree?.children?.map(child => find(child, type, label)).find(Boolean)
  }
  for (const [fields, expected] of [
    [{ install: 'tool@1.0.0' }, ['tool@1.0.0']],
    [{}, ['tool@latest']],
    [{ install: null }, []],
  ]) {
    const calls = []
    const { mount, plugin } = client(() => reply({ ok: true, value: {
      verdict: 'pass', requestedSpec: 'tool@latest', spec: 'tool@1.0.0', ...fields,
    } }), spec => { calls.push(spec); return { application: 'applied' } })
    const render = mount(plugin.AutofitDialog)
    const props = { initialSpec: 'tool@latest' }
    find(render(props), 'button', 'checkOnly').onClick()
    await flush()
    find(render(props), 'input').onChange({ target: { value: 'other' } })
    const stale = find(render(props), 'button', 'install')
    assert.ok(stale.disabled)
    stale.onClick()
    await flush()
    assert.deepEqual(calls, [])
    find(render(props), 'input').onChange({ target: { value: 'tool@latest' } })
    find(render(props), 'button', 'install').onClick()
    await flush()
    assert.deepEqual(calls, expected)
  }
})

const claimable = { ...job, claimable: true }
const applying = { ...claimable, status: 'installing' }

test('only the winning window applies and reports, other windows and reloads follow the same installation', async () => {
  const claims = [], installs = [], reports = [], polls = []
  let finish, current = claimable
  function page() {
    let tick
    const { plugin } = client((path, init) => {
      const body = JSON.parse(init.body)
      if (path.endsWith('/list')) return reply({ ok: true, value: [current] })
      if (path.endsWith('/claim')) {
        claims.push(body)
        const claimed = current.status === 'ready'
        if (claimed) current = applying
        return reply({ ok: true, value: { claimed, job: current } })
      }
      if (path.endsWith('/installed')) {
        reports.push(body)
        current = { ...applying, status: 'installed', installed: body }
      } else if (path.endsWith('/poll')) polls.push(body)
      return reply({ ok: true, value: current })
    }, target => {
      installs.push(target)
      return new Promise(resolve => { finish = resolve })
    }, { setInterval: fn => { tick = fn; return 1 }, clearInterval: () => { tick = null } })
    return { plugin, tick: () => tick(), stopped: () => !tick }
  }
  const owner = page(), follower = page(), reload = page()
  const running = owner.plugin.installReady(claimable)
  await follower.plugin.installReady(claimable)
  await reload.plugin.restoreJobs()
  assert.deepEqual(claims, [{ id: job.id, approved: false }, { id: job.id, approved: false }])
  assert.deepEqual(installs, [job.result.install])
  for (const p of [follower, reload]) {
    await p.tick()
    assert.equal(p.plugin.jobs()[0].status, 'installing')
  }
  finish({ application: 'applied' })
  await running
  for (const p of [follower, reload]) {
    await p.tick()
    assert.equal(p.plugin.jobs()[0].status, 'installed')
    assert.ok(p.stopped())
  }
  assert.equal(polls.length, 4)
  assert.deepEqual(installs, [job.result.install])
  assert.deepEqual(reports, [{ id: job.id, application: 'applied', error: null }])
})

test('failed, malformed, stale or mismatched claims neither apply nor send a completion report', async () => {
  for (const response of [
    null, { ok: false }, { ok: true }, { ok: true, value: { job: applying } },
    { status: 503, ok: true, value: { claimed: true, job: applying } },
    { ok: true, value: { claimed: 'true', job: applying } },
    { ok: true, value: { claimed: true, job: { ...applying, id: 'another' } } },
    { ok: true, value: { claimed: true, job: claimable } },
    { ok: true, value: { claimed: true, job: { ...applying, result: { install: 'another' } } } },
  ]) {
    const requests = []
    let installs = 0
    const { plugin } = client(path => {
      requests.push(path)
      if (!response) throw Error('connection closed')
      return { status: response.status || 200, ...reply(response) }
    }, () => { installs++ })
    await plugin.installReady(claimable)
    await plugin.installReady(claimable)
    assert.deepEqual(requests, ['/api/autofit/job/claim'])
    assert.equal(installs, 0)
    assert.equal(plugin.jobs()[0].status, 'failed')
    assert.equal(plugin.eventLine(t, plugin.jobs()[0].events[0]).text, 'installUnconfirmed')
  }
})

test('review claim includes explicit approval and a completed job from another page is never replayed', async () => {
  const review = { ...claimable, status: 'review' }
  const claims = []
  let installs = 0
  const { plugin } = client((_, init) => {
    claims.push(JSON.parse(init.body))
    const completed = { ...applying, status: 'installed', installed: { application: 'applied' } }
    return reply({ ok: true, value: { claimed: false, job: completed } })
  }, () => { installs++ })
  await plugin.installReady(review)
  assert.deepEqual(claims, [])
  await plugin.installReady(review, true)
  assert.deepEqual(claims, [{ id: job.id, approved: true }])
  assert.equal(installs, 0)
  assert.equal(plugin.jobs()[0].status, 'installed')
})

test('polling stops only for lost jobs and continues through network, HTTP 503 and invalid replies', async () => {
  let tick = null
  const calls = []
  const transient = [
    () => { throw Error('connection lost') },
    () => ({ status: 503, ...reply({ ok: false, error: { code: 'autofit/no-job' } }) }),
    () => ({ status: 200, json: async () => { throw Error('incomplete') } }),
    () => reply({ ok: true, value: { id: 'live', status: 'cancelled', events: [] } }),
  ]
  const { plugin } = client((path, init) => {
    if (path.endsWith('/list')) return reply({ ok: true, value: [
      { id: 'gone', status: 'running', events: [{ type: 'stage', stage: 'trial' }], next: 1 },
      { id: 'gone404', status: 'queued' },
      { id: 'live', status: 'running' },
    ] })
    const { id } = JSON.parse(init.body)
    calls.push(id)
    if (id === 'gone') return reply({ ok: false, error: { code: 'autofit/no-job' } })
    if (id === 'gone404') return { status: 404, json: async () => { throw Error('not JSON') } }
    return transient.shift()()
  }, undefined, {
    setInterval: fn => { tick = fn; return 1 },
    clearInterval: () => { tick = null },
  })
  await plugin.restoreJobs()
  await tick()
  for (const lost of plugin.jobs().slice(0, 2)) {
    assert.equal(lost.status, 'failed')
    assert.equal(plugin.statusText(t, lost), 'dockFailed')
    assert.equal(plugin.eventLine(t, lost.events.at(-1)).text, 'dockFailed')
  }
  assert.equal(plugin.jobs()[0].events[0].type, 'stage')
  for (let i = 0; i < 3; i++) {
    assert.equal(plugin.jobs()[2].status, 'running')
    await tick()
  }
  assert.deepEqual(calls, ['gone', 'gone404', 'live', 'live', 'live', 'live'])
  assert.equal(tick, null)
})

async function runInstall(install) {
  const reports = [], calls = []
  const { plugin } = client((path, init) => {
    reports.push({ path, body: JSON.parse(init.body) })
    return reply({ ok: false }) // exercise local fallback when status cannot be acknowledged
  }, (...args) => { calls.push(args); return install(...args) })
  await Promise.all([plugin.installReady(job), plugin.installReady(job)])
  assert.equal(reports.length, 1)
  assert.equal(reports[0].path, '/api/autofit/job/installed')
  return { report: reports[0].body, calls, plugin, result: plugin.jobs()[0] }
}

test('no missing, malformed, failed or contradictory install result can be reported as applied', async () => {
  for (const value of [
    undefined, null, false, 'ok', {}, { ok: true }, { ok: true, value: {} },
    { application: 'unknown' }, { ok: false, value: { application: 'applied' } },
    { ok: true, value: { application: 'failed', error: { code: 'operation-error', diagnostic: 'ERR_BUILD' } } },
    { application: 'cancelled' }, { application: 'applied', error: { code: 'operation-error' } },
    { ok: 'false', value: { application: 'applied' } },
    { ok: true, value: { ok: false, application: 'applied' } },
    { ok: true, value: { application: 'applied', stage: 'remove' } },
  ]) {
    const { report, calls, result } = await runInstall(() => value)
    assert.equal(calls.length, 1)
    assert.equal(report.application, null, JSON.stringify(value))
    assert.ok(report.error?.trim())
    assert.equal(result.status, 'failed')
    if (value?.application === 'cancelled') assert.match(report.error, /cancelled/)
    if (value?.value?.application === 'failed') assert.match(report.error, /ERR_BUILD/)
  }
})

test('raw and wrapped change results preserve all three outcomes and only applied gets a success check', async () => {
  for (const application of ['applied', 'restart-required', 'overridden']) {
    for (const value of [{ application }, { ok: true, value: { application, stage: 'install' } }]) {
      const { report, calls, plugin, result } = await runInstall(() => value)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].length, 2)
      assert.deepEqual(report, { id: job.id, application, error: null })
      const event = plugin.eventLine(t, { type: 'installed', ...report })
      assert.equal(event.icon === '✓', application === 'applied')
      assert.equal(plugin.statusText(t, result) === 'dockInstalled', application === 'applied')
    }
  }
})

test('only explicit review approval can apply a repair, and repeated clicks cannot install it twice', async () => {
  const review = { ...job, status: 'review' }
  let changes = 0
  const { plugin } = client((_, init) => {
    const installed = JSON.parse(init.body)
    return reply({ ok: true, value: { id: job.id, status: 'installed', installed, events: [{ type: 'installed', ...installed }] } })
  }, () => { changes++; return { application: 'overridden' } })
  await plugin.installReady(review)
  await plugin.installReady({ ...job, status: 'running' }, true)
  assert.equal(changes, 0)
  await plugin.installReady(review, true)
  await plugin.installReady(review, true)
  assert.equal(changes, 1)
  assert.equal(plugin.statusText(t, plugin.jobs()[0]), 'dockOverridden')
  assert.equal(plugin.eventLine(t, plugin.jobs()[0].events[0]).text, 'overridden')
  assert.notEqual(plugin.eventLine(t, { type: 'installed' }).icon, '✓')
})

test('arity fallback is limited to one explicit pre-dispatch rejection and never catches its own retry', async () => {
  const message = 'expected 1 argument(s), got 2'
  for (const reject of [() => { throw Error(message) }, () => ({ ok: false, error: { message } })]) {
    const { report, calls } = await runInstall((...args) => args.length === 2 ? reject() : { application: 'applied' })
    assert.equal(report.application, 'applied')
    assert.deepEqual(calls.map(c => c.length), [2, 1])
  }
  const { report, calls } = await runInstall((...args) => {
    if (args.length === 2) return { ok: false, error: { message } }
    throw Error(message)
  })
  assert.deepEqual(calls.map(c => c.length), [2, 1])
  assert.ok(report.error)
  for (const reject of [
    () => { throw Error('pnpm postinstall: expected 1 argument(s), got 2') },
    () => ({ ok: false, error: { message: 'expected 1 argument but install has already started' } }),
    () => ({ ok: false, error: { code: 'operation-error', message } }),
    () => ({ ok: false, error: { code: 'package-error', message } }),
    () => ({ ok: false, value: { application: 'failed' }, error: { message } }),
  ]) {
    const outcome = await runInstall(reject)
    assert.equal(outcome.calls.length, 1)
    assert.ok(outcome.report.error)
  }
})

test('manual repair uses the failed pin and does not retry a native version rejection', async () => {
  function find(tree, label) {
    if (tree?.type === 'button' && tree.children.includes(label)) return tree.props
    return tree?.children?.map(child => find(child, label)).find(Boolean)
  }
  for (const [verdict, repairSpec, expected] of [
    ['fail', 'tool@1.0.0', ['tool@1.0.0']],
    ['fail', null, []],
    ['incompatible', undefined, []],
  ]) {
    const calls = []
    const { mount, plugin } = client((url, opts) => {
      if (url.endsWith('/fix')) calls.push(JSON.parse(opts.body).spec)
      return reply({ ok: true, value: { verdict, requestedSpec: 'tool@latest', repairSpec } })
    })
    const render = mount(plugin.AutofitDialog)
    const props = { initialSpec: 'tool@latest' }
    find(render(props), 'checkOnly').onClick()
    await flush()
    const btn = find(render(props), 'tryFix')
    assert.equal(!!btn, !!expected.length)
    btn?.onClick()
    await flush()
    assert.deepEqual(calls, expected)
  }
})
