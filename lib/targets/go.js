/** DSH Go is a client and, in local mode, a DSH host. Neither an app name nor the
 * Web client entry proves that the current profile has a usable native bridge. */
const SURFACES = ['composer.actions', 'message.actions', 'composer.strip', 'panels', 'composer.tools', 'session.actions', 'turn.note']
const text = value => typeof value === 'string' && !!value.trim()
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const label = value => text(value) || (object(value) && Object.values(value).some(text))

// Only inspect shared v1 declarations. Rendering still depends on bridge registration,
// per-surface switches, app version, profile, and actual host capabilities.
function nativeSupport(native) {
  if (!native) return { status: 'undeclared', surfaces: [] }
  if (native.v !== 1) return { status: 'unknown-protocol', surfaces: [] }
  const contributions = native.contributes
  const surfaces = []
  const seen = new Set()
  if (object(contributions)) {
    for (const key of SURFACES) {
      const rows = contributions[key]
      if (!Array.isArray(rows)) continue
      for (const row of rows) {
        if (!text(row?.id) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(row.id) || seen.has(row.id)) continue
        if (key === 'panels' && !label(row.title)) continue
        if (key.endsWith('.actions') && !label(row.label)) continue
        seen.add(row.id)
        if (!surfaces.includes(key)) surfaces.push(key)
      }
    }
  }
  return { status: surfaces.length ? 'declared' : 'unconfirmed', surfaces,
    ...(text(native.minApp) && { minApp: native.minApp }) }
}

/** Static, no dynamic imports or host probing. "conditional" never implies an installation or a passing test. */
export function goTargets(manifest = {}) {
  const bundle = manifest?.dsh?.bundle
  const patches = Array.isArray(bundle?.patch) ? bundle.patch : [bundle?.patch]
  const usable = !!(object(bundle) && patches.length && patches.every(text))
  const native = nativeSupport(manifest?.dshGo)
  const hasWeb = !!manifest?.dsh?.client && (manifest.dsh.client.platform ?? 'web') === 'web'
  const invalid = '缺少可识别的 dsh.bundle.patch 声明，无法确认可安装的插件层。'
  const mobile = native.status === 'declared'
    ? '检测到 DSH Go 原生声明，需在本机引擎启用插件与桥接。逐项核对 App 版本、宿主平台和可用工具。'
    : '未确认 DSH Go 原生入口。请在本机引擎核实宿主功能，网页入口需另行检查。'
  const info = { native, hasWeb, deviceValidated: false }
  return [
    { id: 'go-local', label: 'DSH Go · 本机引擎', ...info,
      status: usable ? 'conditional' : 'blocked', reason: usable ? mobile : invalid },
    { id: 'go-ssh', label: 'DSH Go · SSH', ...info,
      status: usable ? 'conditional' : 'blocked', reason: usable
        ? '请在 SSH 所连主机的实际 DSH 配置中安装与验证。原生界面还要求该主机提供兼容桥接。' : invalid },
    { id: 'go-remote', label: 'DSH Go · DSHarness Remote', hasWeb: false, deviceValidated: false,
      status: 'unsupported', reason: '此连接仅支持开关已装插件，无法直接安装、卸载、显示原生面板或在 App 内打开 DSH Web。请到目标主机操作。' },
  ]
}

// The SDK budgets three seconds per view. Never block the app on slow profile I/O.
async function readCounts(listChecks) {
  if (typeof listChecks !== 'function') return null
  let timer
  try {
    const results = await Promise.race([
      listChecks(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1200) }),
    ])
    if (!object(results)) return null
    const counts = { installed: 0, incompatible: 0, other: 0 }
    for (const check of Object.values(results)) {
      if (check?.verdict === 'installed') counts.installed++
      else if (check?.verdict === 'incompatible') counts.incompatible++
      else counts.other++
    }
    return counts
  } catch { return null } finally { clearTimeout(timer) }
}

/** Build a compact v1 panel. Never include paths, logs, package names, session data, or install specs. */
export async function goStatusView({ hostVersion, listChecks } = {}, caps = {}) {
  const english = caps?.locale && !/^zh(?:[-_]|$)/i.test(caps.locale)
  const tr = (zh, en) => english ? en : zh
  const counts = await readCounts(listChecks)
  const title = tr('Autofit 安装检查', 'Autofit checks')
  const rows = [
    ['DSH', hostVersion || tr('版本未知', 'Unknown')],
    ['Node', process.versions.node],
    [tr('宿主平台', 'Host'), process.platform + ' / ' + process.arch],
  ]
  if (counts) rows.push(
    [tr('试装成功', 'Installed in trial'), counts.installed],
    [tr('版本冲突', 'Version conflicts'), counts.incompatible],
    [tr('其他结果', 'Other results'), counts.other],
  )
  const note = !counts ? tr('暂时无法读取后台检查记录。', 'Background checks are unavailable.')
    : counts.installed + counts.incompatible + counts.other === 0
      ? tr('当前配置还没有匹配的后台检查记录。', 'No matching checks for the current profile.')
      : tr('仅统计当前配置的 L1 试装记录。宿主启动和界面功能需单独验证。',
        'Only matching L1 checks for this profile are counted. Verify startup and UI separately.')
  const hint = tr('如需完整试装，请在当前主机使用 DSH Web 或命令行。', 'Use DSH Web or the CLI on this host for a full trial.')
  if (Array.isArray(caps?.components) && (!caps.components.includes('stack') || !caps.components.includes('keyValue'))) {
    return { type: 'text', title, text: [...rows.map(row => row.join('  ')), note, hint].join('\n') }
  }
  return { type: 'stack', title, children: [
    { type: 'keyValue', items: rows },
    { type: 'text', text: note },
    { type: 'text', text: hint, tone: 'muted' },
  ] }
}

/** An optional nested Cordis subscription keeps non-Go DSH hosts independent of dshGo. */
export function applyGoStatus(ctx, options = {}) {
  if (typeof ctx?.inject !== 'function') return
  try {
    ctx.inject(['dshGo'], scope => {
      if (typeof scope?.dshGo?.panel !== 'function') return
      const register = () => scope.dshGo.panel('autofit-status', {
        view: (_scope, caps) => goStatusView(options, caps),
      })
      if (typeof scope.effect === 'function') scope.effect(register, 'dsh-autofit: DSH Go status')
      else register()
    })
  } catch {
    // Some older optional service registries reject unknown names. No native panel on those hosts.
  }
}
