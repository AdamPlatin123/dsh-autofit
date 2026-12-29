/**
 * Client half of the dsh-autofit bundle.
 *
 * Contributes two entries to the Plugins page:
 *  - `plugins.add.actions`: "Install with Autofit…", which opens a spec dialog, calls the Host
 *    `check` endpoint, shows the verdict/profile impact, and offers install only on `pass`.
 *  - `plugins.detail.section`: an "Autofit check" section for an installed bundle, which checks
 *    its actual profile dependency through the same endpoint without guessing an npm origin.
 *
 * The dialog itself lives in `shell.overlay` so closing the add-plugin menu does not unmount it.
 */
window.__ModuleLoader__.load({
  id: 'dsh-autofit',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const CHECK_PATH = '/api/autofit/check'
    const LOCALE_NS = 'dshAutofit'
    /** The plugin context, kept for slot components whose props do not carry it. */
    let pluginCtx = null
    /** DSH 0.4 uses a colon in the injection token. Both generations expose ctx.remote.pluginManager. */
    let pluginManagerRemote = null

    // Older remotes reject (spec, options) before dispatch. A package or script
    // error after dispatch must never trigger a second installation.
    function rejectsOptions(r) {
      const e = r && (r.error || r)
      if (!e || r.value || r.application || e.application || e.diagnostic) return false
      const code = e.code || r.code
      return (!code || /^(?:invalid-arguments|invalid-params)$/i.test(code)) &&
        /^expected 1 argument(?:\(s\))?, got 2$/i.test(String(e.message || '').trim())
    }

    const savedApplication = (v) => v === 'applied' || v === 'restart-required' || v === 'overridden'

    async function installBundleCompat(manager, spec) {
      let response
      let retry
      try {
        response = await manager.installBundle(spec, {})
        retry = response && response.ok === false && rejectsOptions(response)
      } catch (e) {
        if (!rejectsOptions(e)) throw e
        retry = true
      }
      if (retry) response = await manager.installBundle(spec)
      // DSH returns a ChangeResult directly or in an RPC envelope. ok alone
      // only confirms transport. Keep failed/cancelled payloads for diagnostics.
      if (response && response.ok === false) return response
      const value = response && (response.value === undefined ? response : response.value)
      if (value && (response.ok === undefined || response.ok === true) &&
          (value === response || (value.ok === undefined && !response.error && !response.application)) &&
          (value.application === 'failed' || value.application === 'cancelled' ||
            (savedApplication(value.application) && !value.error && value.stage !== 'remove'))) {
        return { ok: true, value }
      }
      return { ok: false, error: (response && response.error) || (value && value.error) ||
        { code: 'autofit/install-unconfirmed', message: pluginCtx.locale.bind(LOCALE_NS)('installUnconfirmed') } }
    }

    /* ------------------------------------------------------------------ locale */

    const DICTIONARY = {
      zh: {
        dockTitle: 'Autofit 安装',
        dockMinimize: '收起',
        dockClose: '关闭（后台继续）',
        dockCancel: '取消',
        dockExpand: '展开',
        dockQueued: '排队中…',
        dockRunning: '进行中…',
        dockInstalling: '正在安装…',
        dockInstalled: '已安装',
        dockRestart: '待重启',
        dockOverridden: '已被覆盖',
        dockFailed: '未能安装',
        dockCancelled: '已取消',
        dockStageTrial: '试装原版…',
        dockStageUnpack: '取得源码…',
        dockStageRules: '套用修复规则（第 {n} 轮）',
        dockStageAgent: '修复 agent 接手（{model}）',
        dockTrialOriginal: '原版试装：{v}',
        dockTrialRules: '规则修复后试装：{v}',
        dockAgentTrial: 'agent 试装：{v}',
        dockAgentTrialStart: 'agent 正在试装修改后的版本…',
        dockPass: '试装通过，开始安装',
        dockFixed: '已修复（{by}），开始安装修复版',
        dockByRules: '规则',
        dockByAgent: 'agent',
        dockUnfixed: '修不好：{reason}',
        dockNotRepairable: '这个来源只能试装，不能修复（只有 npm 包和本地文件能修复）',
        dockApproval: '需要你批准：{why}',
        dockApprove: '允许并重试',
        dockReview: '待你确认',
        dockFixedReview: 'agent 修好了，改了 {n} 行。确认改动后才会安装',
        dockReviewHint: '这是 agent 对插件代码的改动（相对规则修复后的版本）。确认没问题再安装；放弃则不会安装。',
        dockInstallReviewed: '安装修复版',
        dockDecline: '放弃',
        dockTrialRefused: '试装被拒：{why}',
        dockCountReview: '{n} 个待确认',
        dockRetry: '重试',
        dockDismiss: '移除',
        dockCountBusy: '{n} 个进行中',
        dockCountInstalled: '{n} 个已安装',
        dockCountRestart: '{n} 个待重启',
        dockCountOverridden: '{n} 个已被覆盖',
        dockCountFailed: '{n} 个未装上',
        installWithAutofix: '用 Autofit 安装',
        checkOnly: '只检查',
        nextStep: '下一步',
        tryFix: '尝试自动修复',
        fixing: '正在自动修复…',
        fixingHint: '逐轮：套用修复规则 → 重新打包 → 再次试装（每轮约 30–60 秒，最多 3 轮）。',
        fixTitle: '自动修复',
        fixRound: '第 {n} 轮',
        fixRoundInitial: '原版',
        fixChanges: '修改内容',
        fixNoChanges: '没有可以自动套用的修复规则。',
        fixFixed: '已修复：修复版通过了试装。',
        fixNotFixed: '自动修复后仍未通过。',
        fixArtifact: '修复版',
        installFixed: '安装修复版',
        needsApproval: '需要你批准',
        allowBuildsRetry: '允许这些构建脚本并重试',
        unresolvedTitle: '无法自动修复',
        tierA: '机械',
        tierB: '规则',
        tabLabel: 'Autofit',
        tabSearch: '搜索插件（名称、描述、分类）',
        tabSource: '来源',
        tabAllSources: '全部来源',
        tabUnavailable: '该来源已停用或移除，请重新选择。',
        tabIncompatible: '当前 DSH 无兼容版本',
        tabStale: '请先在「来源」中刷新索引',
        tabInvalidOffer: '无法核实安装来源',
        tabTrustHint: '请在「来源」中核对网址，确认信任后再安装。',
        tabRadar: '雷达',
        tabLoading: '正在加载目录…',
        tabPending: '还有 {count} 个来源在更新，已显示可用结果。',
        tabSort: '目录排序',
        tabSortStars: '星数最多',
        tabSortRecent: '最近更新',
        tabSortName: '按名称',
        tabDateMissing: '更新日期未知',
        tabRefreshPages: '重新加载第一页',
        tabEmpty: '没有匹配的插件。',
        tabMore: '加载更多',
        detailOpen: '详情',
        detailClose: '关闭',
        detailVersion: '所选版本',
        detailEngines: '要求的 DSH 版本',
        detailSpec: '安装标识',
        detailRadar: '雷达判定',
        detailRadarNone: '雷达还没有测过',
        detailRepo: '源码仓库',
        detailHomepage: '主页',
        detailHow: 'Autofit 会先在临时配置中试装，必要时尝试修复。只有通过复测的版本才能安装。试装会在本机执行插件代码。',
        tabInstall: '用 Autofit 安装',
        tabOf: '共 {total} 个',
        hintTrialOnly: 'Git 来源只能试装',
        hintTarballTrialOnly: 'tarball 来源只能试装',
        hintUnpinned: '版本不固定',
        radarOk: '雷达实测通过',
        radarIncompatible: '雷达实测不兼容',
        radarPending: '雷达待测',
        badgePass: 'Autofit 通过',
        badgeFail: 'Autofit 未通过',
        badgeOther: 'Autofit：{v}',
        backgroundTitle: '装后自动检查',
        backgroundAt: '检查于 {at}',
        menuTitle: '使用 Autofit 安装…',
        menuDescription: '先在临时 profile 中试装并检查，再决定是否安装',
        dialogTitle: '使用 Autofit 安装',
        dialogSubtitle: '在临时 profile 中真实安装并加载插件；当前 profile 不会被改动。通常需要 30–60 秒。',
        specLabel: '插件 spec',
        specPlaceholder: 'npm 名[@版本]、git、压缩包、路径或 autofit: 请求',
        check: '开始检查',
        recheck: '重新检查',
        checking: '正在试装…',
        checkingHint: 'L1 真实安装 + L2 启动加载；请让此窗口保持打开。',
        close: '关闭',
        install: '安装',
        installing: '正在安装…',
        installed: '已安装',
        installHint: '试装通过。安装将调用 DSH 原生的插件安装入口。',
        installBlocked: '只有结论为「通过」时才能安装。',
        installDone: '已通过 DSH 原生安装入口完成。',
        installFailed: '安装失败',
        installUnconfirmed: 'DSH 未确认安装结果。重试前请先检查已安装的插件。',
        installRunning: '正在调用 DSH 原生安装入口…',
        restartRequired: '安装已保存，需要重启 DSH 后才会生效。',
        overridden: '安装已保存，但被更高优先级的层覆盖。',
        pendingBuilds: '这些依赖的构建脚本需要单独批准：',
        pendingBuildsHint: '本界面不会自动批准构建脚本。请在插件页的安装对话框中批准后重试。',
        installWarnings: '安装警告',
        installErrorCode: '错误码',
        verdict: '结论',
        verdictPass: '通过',
        verdictInstallOnly: '可安装（后台只做了安装检查）',
        verdictFixed: '已修复',
        verdictFail: '未通过',
        verdictIncompatible: '不兼容',
        verdictInfraFail: '环境失败',
        verdictInconclusive: '无法判定',
        verdictNotPublished: '未发布',
        layerL1: 'L1 安装',
        layerL2Host: 'L2 Host 加载',
        layerL2Client: 'L2 Client 加载',
        statusInstalled: '已安装',
        statusClean: '正常',
        statusFailed: '失败',
        statusTimeout: '超时',
        statusUnverified: '未验证',
        statusNotExecuted: '未执行',
        statusIncompatible: '不兼容',
        statusNotPublished: '未发布',
        statusInfraFail: '环境失败',
        statusError: '错误',
        codes: '诊断码',
        none: '无',
        profile: '插件画像',
        kind: '类型',
        targetProfile: '目标 profile',
        impact: 'Profile 影响',
        impactLow: '低',
        impactMedium: '中',
        impactHigh: '高',
        impactHighWarning: '高影响：安装会停用或重配现有 profile 的核心行，可能改变安全相关设置。请先确认影响范围。',
        impactAck: '我已了解上述影响，仍要继续安装',
        impactDisables: '停用核心行',
        impactReconfigures: '重配核心行',
        impactSecurity: '安全相关行',
        impactRemoves: '移除行',
        impactOther: '其他行',
        impactInserts: '新增行',
        notes: '备注',
        logTail: '日志尾部',
        failures: '失败项',
        reason: '未通过原因',
        notPassHint: '暂时无法确认兼容性。请查看上方的安装和加载结果。',
        gateHint: '插件声明与当前 DSH 版本冲突。请换用兼容的插件版本，或调整 DSH 版本。',
        pinHint: '未能确认插件版本。请指定准确版本后重新试装。',
        errorEmpty: '请填写插件 spec。',
        errorBusy: '已有一次 Autofit 检查正在运行，请稍后再试。',
        errorRpc: '无法调用宿主检查。',
        errorNativeInstall: 'DSH 原生安装入口不可用。',
        errorUnexpected: '发生未预期的错误。',
        specChanged: 'spec 已修改，请重新检查后再安装。',
        bundleSectionTitle: 'Autofit 检查',
        bundleSectionDescription: '先读取当前配置中的包和宿主加载状态，不重新下载。可复现来源还可单独试装。',
        installedTrial: '在临时 Web 环境复测（会执行插件代码）',
        liveHint: '当前宿主 · {profile} · {state} · 活动条目 {count} · 版本声明 {gate}。客户端和业务功能需另行验证。',
        liveActive: '匹配条目活动，运行版本未确认', liveFailed: '加载失败', liveMissing: '包缺失', liveDisabled: '未启用', livePartial: '部分条目未加载', liveUnknown: '无法确认加载状态',
        bundleUnknownOrigin: '无法核实这个包的安装来源或版本。请在 Autofit 中手动指定原始安装地址。',
        bundleCheck: 'Autofit 检查',
        bundleChecking: '正在检查…',
        bundleSpec: '检查对象',
        duration: '耗时',
        hostVersion: '宿主版本',
        spec: 'Spec',
        sourcesOpen: '来源',
        sourcesTitle: '目录来源',
        sourcesHint: '目录由下面这些来源合并而成。「仅浏览」来源的插件可以查看，但要先标为「信任」才能试装和安装。',
        sourcesLoading: '正在读取来源…',
        sourcesEnabled: '启用',
        sourcesCount: '{n} 个插件',
        sourcesStateOk: '正常',
        sourcesStateStale: '使用缓存',
        sourcesStateFailed: '加载失败',
        sourcesStateDisabled: '已停用',
        sourcesStatePending: '等待加载',
        sourcesTrustBuiltin: '内置',
        sourcesTrustHost: 'DSH 市场',
        sourcesTrustBrowse: '仅浏览',
        sourcesTrustTrusted: '信任',
        sourcesKindBuiltinIndex: '内置索引',
        sourcesKindRadarOverlay: '雷达',
        sourcesKindRadarRepos: '雷达仓库',
        sourcesKindNpmSearch: 'npm 搜索',
        sourcesKindHostMarket: 'DSH 市场',
        sourcesKindUserIndex: '自行添加',
        sourcesMarkTrusted: '标为信任',
        sourcesRefresh: '刷新此索引',
        sourcesMarkBrowse: '改回仅浏览',
        sourcesTrustConfirm: '标为信任后，就能直接从「{name}」试装并安装插件，插件代码会在你的电脑上运行。只信任你了解的市场。',
        sourcesRemove: '移除',
        sourcesRemoveConfirm: '把「{name}」从来源中移除？以后可以再添加。',
        sourcesConfirm: '确认',
        sourcesCancel: '取消',
        presetsTitle: '推荐市场',
        presetsHint: '前十按预设市场的 GitHub 星数排列（{at}）。星数仅表示热度。添加后仅浏览，安装前请核对并信任来源。',
        starsRefresh: '刷新星数',
        starsHint: '仅请求 GitHub 公开仓库信息，成功后缓存 24 小时。',
        starsFailed: '部分仓库暂时不可用，已保留上次完整排名。',
        intentHelp: '市场请求将按来源和精确版本匹配。请先在「来源」添加并信任目标市场，刷新目录后再安装。',
        presetsEntries: '{n} 个条目',
        presetsLicense: '许可证：{v}',
        presetsLicenseUnknown: '许可证不明',
        presetsLicenseUnknownHint: '发布者没有说明数据的许可证，使用前请自行确认。',
        presetsAttribution: '署名要求',
        presetsAdd: '添加（仅浏览）',
        presetsAdded: '已添加',
      },
      en: {
        dockTitle: 'Autofit install',
        dockMinimize: 'Minimize',
        dockClose: 'Close (keeps running)',
        dockCancel: 'Cancel',
        dockExpand: 'Expand',
        dockQueued: 'Queued…',
        dockRunning: 'Working…',
        dockInstalling: 'Installing…',
        dockInstalled: 'Installed',
        dockRestart: 'Restart required',
        dockOverridden: 'Overridden',
        dockFailed: 'Not installed',
        dockCancelled: 'Cancelled',
        dockStageTrial: 'Trialling the original…',
        dockStageUnpack: 'Fetching the source…',
        dockStageRules: 'Applying repair rules (round {n})',
        dockStageAgent: 'Repair agent takes over ({model})',
        dockTrialOriginal: 'Original trial: {v}',
        dockTrialRules: 'Trial after rules: {v}',
        dockAgentTrial: 'Agent trial: {v}',
        dockAgentTrialStart: 'Agent is trialling its edit…',
        dockPass: 'Trial passed — installing',
        dockFixed: 'Fixed by {by} — installing the repaired build',
        dockByRules: 'rules',
        dockByAgent: 'the agent',
        dockUnfixed: 'Could not fix: {reason}',
        dockNotRepairable: 'This source can only be trialled, not repaired (only npm packages and local files can be)',
        dockApproval: 'Needs your approval: {why}',
        dockApprove: 'Allow and retry',
        dockReview: 'Needs your review',
        dockFixedReview: 'The agent fixed it ({n} lines changed). Nothing is installed until you approve the changes',
        dockReviewHint: 'These are the agent\'s edits to the plugin code (relative to the rule-repaired copy). Install only if they look right; Discard installs nothing.',
        dockInstallReviewed: 'Install repaired build',
        dockDecline: 'Discard',
        dockTrialRefused: 'Trial refused: {why}',
        dockCountReview: '{n} awaiting review',
        dockRetry: 'Retry',
        dockDismiss: 'Dismiss',
        dockCountBusy: '{n} working',
        dockCountInstalled: '{n} installed',
        dockCountRestart: '{n} need restart',
        dockCountOverridden: '{n} overridden',
        dockCountFailed: '{n} not installed',
        installWithAutofix: 'Install with autofix',
        checkOnly: 'Check only',
        nextStep: 'Next step',
        tryFix: 'Try autofix',
        fixing: 'Autofixing…',
        fixingHint: 'Round by round: apply repair rules → repack → trial again (about 30–60 s per round, at most 3 rounds).',
        fixTitle: 'Autofix',
        fixRound: 'Round {n}',
        fixRoundInitial: 'Original',
        fixChanges: 'Changes',
        fixNoChanges: 'No repair rule applies automatically.',
        fixFixed: 'Fixed: the repaired build passed the trial.',
        fixNotFixed: 'Still not passing after autofix.',
        fixArtifact: 'Repaired build',
        installFixed: 'Install repaired build',
        needsApproval: 'Needs your approval',
        allowBuildsRetry: 'Allow these build scripts and retry',
        unresolvedTitle: 'Cannot be fixed automatically',
        tierA: 'mechanical',
        tierB: 'rule',
        tabLabel: 'Autofit',
        tabSearch: 'Search plugins (name, description, category)',
        tabSource: 'Source',
        tabAllSources: 'All sources',
        tabUnavailable: 'Source disabled or removed. Select another source.',
        tabIncompatible: 'No version for this DSH',
        tabStale: 'Refresh this index in Sources',
        tabInvalidOffer: 'Unconfirmed source',
        tabTrustHint: 'Check the URL in Sources and mark this source trusted before installing.',
        tabRadar: 'Radar',
        tabLoading: 'Loading catalog…',
        tabPending: 'Updating {count} more sources. Showing available results.',
        tabSort: 'Sort catalog',
        tabSortStars: 'Most stars',
        tabSortRecent: 'Recently updated',
        tabSortName: 'By name',
        tabDateMissing: 'Update date unknown',
        tabRefreshPages: 'Reload first page',
        tabEmpty: 'No matching plugins.',
        tabMore: 'Load more',
        detailOpen: 'Details',
        detailClose: 'Close',
        detailVersion: 'Selected version',
        detailEngines: 'Requires DSH',
        detailSpec: 'Install spec',
        detailRadar: 'Radar verdict',
        detailRadarNone: 'Not measured by the radar yet',
        detailRepo: 'Source',
        detailHomepage: 'Homepage',
        detailHow: 'Autofit runs a trial in a temporary profile and attempts repairs when possible. Only a verified build can be installed. Trials run plugin code on this device.',
        tabInstall: 'Install with autofix',
        tabOf: '{total} plugins',
        hintTrialOnly: 'Git source: trial only',
        hintTarballTrialOnly: 'Tarball source: trial only',
        hintUnpinned: 'Version not pinned',
        radarOk: 'Radar: runs',
        radarIncompatible: 'Radar: incompatible',
        radarPending: 'Radar: not yet tested',
        badgePass: 'Autofit: pass',
        badgeFail: 'Autofit: fail',
        badgeOther: 'Autofit: {v}',
        backgroundTitle: 'Post-install check',
        backgroundAt: 'Checked at {at}',
        menuTitle: 'Install with Autofit…',
        menuDescription: 'Trial-install and inspect in a throwaway profile before deciding',
        dialogTitle: 'Install with Autofit',
        dialogSubtitle: 'Really installs and loads the plugin in a throwaway profile; your current profile is untouched. Usually 30–60 seconds.',
        specLabel: 'Plugin spec',
        specPlaceholder: 'npm name[@version], Git URL, tarball, path or autofit: request',
        check: 'Run check',
        recheck: 'Check again',
        checking: 'Trial-installing…',
        checkingHint: 'L1 real install + L2 boot load. Keep this window open.',
        close: 'Close',
        install: 'Install',
        installing: 'Installing…',
        installed: 'Installed',
        installHint: 'The trial passed. Install uses DSH’s native plugin installation entry point.',
        installBlocked: 'Install is available only when the verdict is Pass.',
        installDone: 'Completed through DSH’s native installation entry point.',
        installFailed: 'Install failed',
        installUnconfirmed: 'DSH did not confirm the install result. Check installed plugins before retrying.',
        installRunning: 'Calling DSH’s native installation entry point…',
        restartRequired: 'The installation was saved and takes effect after DSH restarts.',
        overridden: 'The installation was saved but a higher-priority layer overrides it.',
        pendingBuilds: 'These dependencies need explicit build-script approval:',
        pendingBuildsHint: 'This UI does not approve build scripts. Approve them in the Plugins install dialog and retry.',
        installWarnings: 'Install warnings',
        installErrorCode: 'Error code',
        verdict: 'Verdict',
        verdictPass: 'Pass',
        verdictInstallOnly: 'Installs (background check: install only)',
        verdictFixed: 'Fixed',
        verdictFail: 'Fail',
        verdictIncompatible: 'Incompatible',
        verdictInfraFail: 'Infra failure',
        verdictInconclusive: 'Inconclusive',
        verdictNotPublished: 'Not published',
        layerL1: 'L1 install',
        layerL2Host: 'L2 Host load',
        layerL2Client: 'L2 Client load',
        statusInstalled: 'Installed',
        statusClean: 'Clean',
        statusFailed: 'Failed',
        statusTimeout: 'Timed out',
        statusUnverified: 'Unverified',
        statusNotExecuted: 'Not executed',
        statusIncompatible: 'Incompatible',
        statusNotPublished: 'Not published',
        statusInfraFail: 'Infra failure',
        statusError: 'Error',
        codes: 'Diagnostic codes',
        none: 'None',
        profile: 'Plugin profile',
        kind: 'Kind',
        targetProfile: 'Target profile',
        impact: 'Profile impact',
        impactLow: 'Low',
        impactMedium: 'Medium',
        impactHigh: 'High',
        impactHighWarning: 'High impact: installation disables or reconfigures core rows of the existing profile and may change security-relevant settings. Review the impact first.',
        impactAck: 'I understand the impact above and still want to install',
        impactDisables: 'Disables core rows',
        impactReconfigures: 'Reconfigures core rows',
        impactSecurity: 'Security rows',
        impactRemoves: 'Removes rows',
        impactOther: 'Other rows',
        impactInserts: 'Inserts rows',
        notes: 'Notes',
        logTail: 'Log tail',
        failures: 'Failures',
        reason: 'Why it did not pass',
        notPassHint: 'Compatibility is unconfirmed. Check the install and load results above.',
        gateHint: 'The plugin requires a different DSH version. Choose a compatible plugin or DSH release.',
        pinHint: 'Could not confirm this plugin version. Retry with an exact version.',
        errorEmpty: 'Enter a plugin spec.',
        errorBusy: 'Another Autofit check is already running. Try again shortly.',
        errorRpc: 'Could not reach the Host check.',
        errorNativeInstall: 'DSH’s native installation entry point is unavailable.',
        errorUnexpected: 'An unexpected error occurred.',
        specChanged: 'The spec changed. Run the check again before installing.',
        bundleSectionTitle: 'Autofit check',
        bundleSectionDescription: 'Check this profile and Host without downloading or reinstalling. Reproducible sources offer a separate trial.',
        installedTrial: 'Retest in a temporary Web profile (executes plugin code)',
        liveHint: 'Current Host · {profile} · {state} · active rows {count} · version declarations {gate}. Client and features still need verification.',
        liveActive: 'Matching entries active, running version unverified', liveFailed: 'Load failed', liveMissing: 'Missing', liveDisabled: 'Disabled', livePartial: 'Not fully loaded', liveUnknown: 'Unconfirmed',
        bundleUnknownOrigin: 'Cannot verify the installed source or version. Specify the original install target manually in Autofit.',
        bundleCheck: 'Autofit check',
        bundleChecking: 'Checking…',
        bundleSpec: 'Subject',
        duration: 'Duration',
        hostVersion: 'Host version',
        spec: 'Spec',
        sourcesOpen: 'Sources',
        sourcesTitle: 'Catalog sources',
        sourcesHint: 'The catalog merges the sources below. Plugins from a browse-only source can be viewed, but the source must be marked trusted before they can be trialled or installed.',
        sourcesLoading: 'Reading sources…',
        sourcesEnabled: 'Enabled',
        sourcesCount: '{n} plugins',
        sourcesStateOk: 'OK',
        sourcesStateStale: 'Using cache',
        sourcesStateFailed: 'Failed to load',
        sourcesStateDisabled: 'Disabled',
        sourcesStatePending: 'Not loaded yet',
        sourcesTrustBuiltin: 'Built-in',
        sourcesTrustHost: 'DSH market',
        sourcesTrustBrowse: 'Browse only',
        sourcesTrustTrusted: 'Trusted',
        sourcesKindBuiltinIndex: 'Built-in index',
        sourcesKindRadarOverlay: 'Radar',
        sourcesKindRadarRepos: 'Radar repositories',
        sourcesKindNpmSearch: 'npm search',
        sourcesKindHostMarket: 'DSH market',
        sourcesKindUserIndex: 'Added by you',
        sourcesMarkTrusted: 'Mark trusted',
        sourcesRefresh: 'Refresh this index',
        sourcesMarkBrowse: 'Back to browse only',
        sourcesTrustConfirm: 'Once trusted, plugins from "{name}" can be trial-installed and installed directly, and their code runs on your computer. Only trust markets you know.',
        sourcesRemove: 'Remove',
        sourcesRemoveConfirm: 'Remove "{name}" from your sources? You can add it again later.',
        sourcesConfirm: 'Confirm',
        sourcesCancel: 'Cancel',
        presetsTitle: 'Recommended markets',
        presetsHint: 'Top 10 by GitHub stars among presets ({at}). Popularity does not imply trust. New sources are browse-only until you trust them.',
        starsRefresh: 'Refresh stars',
        starsHint: 'Fetch public GitHub repo metadata only. A successful refresh is cached for 24 hours.',
        starsFailed: 'Some repositories are unavailable. Showing the last complete ranking.',
        intentHelp: 'Market requests must match an exact offer. Add and trust its market in Sources, then refresh the catalog before installing.',
        presetsEntries: '{n} entries',
        presetsLicense: 'License: {v}',
        presetsLicenseUnknown: 'License unknown',
        presetsLicenseUnknownHint: 'The publisher states no license for this data; check before relying on it.',
        presetsAttribution: 'Attribution',
        presetsAdd: 'Add (browse only)',
        presetsAdded: 'Added',
      },
    }

    /* ------------------------------------------------------------------ styles */

    const CSS = `
.dsh-autofit-dock{transform-origin:100% 100%;width:380px;max-width:calc(100vw - 32px);max-height:min(520px,calc(100vh - 32px - var(--dsh-frame-chrome-top,0px)));display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 12px 40px rgba(0,0,0,.18);overflow:hidden;font-size:12.5px}
.dsh-autofit-dock-head{display:flex;align-items:center;gap:8px;padding:10px 10px 8px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dsh-autofit-dock-title{flex:1;min-width:0;display:flex;flex-direction:column}
.dsh-autofit-dock-title code{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-autofit-icon-btn{width:26px;height:26px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:16px;line-height:1}
.dsh-autofit-icon-btn:hover{background:var(--dsw-alias-bg-layer-3)}
.dsh-autofit-dock-jobs{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column}
.dsh-autofit-job{border-bottom:1px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column;min-height:0}
.dsh-autofit-job:last-child{border-bottom:0}
.dsh-autofit-job.is-open{flex:1}
.dsh-autofit-job-row{display:flex;align-items:center;gap:8px;width:100%;padding:8px 12px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-autofit-job-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dsh-autofit-job-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-autofit-job-chev{flex:none;color:var(--dsw-alias-label-tertiary)}
.dsh-autofit-dock-log{flex:1;min-height:80px;max-height:300px;overflow:auto;padding:4px 12px 8px;display:flex;flex-direction:column;gap:6px}
.dsh-autofit-dock-line{display:flex;gap:8px;align-items:flex-start;line-height:1.5;word-break:break-word}
.dsh-autofit-dock-line.is-dim{color:var(--dsw-alias-label-tertiary);font-size:11.5px}
.dsh-autofit-dock-line.is-agent{background:var(--dsw-alias-bg-layer-2);border-radius:8px;padding:6px 8px}
.dsh-autofit-dock-icon{flex:none;width:16px;text-align:center}
.dsh-autofit-dock-detail{display:block;white-space:pre-wrap;color:var(--dsw-alias-label-tertiary);font-size:11px;margin-top:2px}
.dsh-autofit-dock-review{display:flex;flex-direction:column;gap:4px}
.dsh-autofit-diff{margin:0;max-height:220px;overflow:auto;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;color:var(--dsw-alias-label-secondary)}
.dsh-autofit-diff .is-add{color:var(--dsw-alias-state-success-primary)}
.dsh-autofit-diff .is-del{color:var(--dsw-alias-state-error-primary)}
.dsh-autofit-diff .is-hunk{color:var(--dsw-alias-label-tertiary)}
.dsh-autofit-dock-foot{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-autofit-pill{display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 6px 24px rgba(0,0,0,.16);cursor:pointer;font-size:12px;color:var(--dsw-alias-label-primary)}
.dsh-autofit-list{margin:4px 0 0;padding-left:18px;font-size:12px;line-height:1.7}
.dsh-autofit-tab{display:flex;flex-direction:column;gap:12px;padding:4px 0 24px}
.dsh-autofit-tab-head{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-autofit-tab-head input{flex:1;min-width:240px}
.dsh-autofit-tab-head select{width:auto;max-width:min(260px,100%);cursor:pointer}
.dsh-autofit-src-url{overflow-wrap:anywhere;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--dsw-alias-label-secondary)}
.dsh-autofit-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px}
.dsh-autofit-card{display:flex;flex-direction:column;gap:6px;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.dsh-autofit-card-title{font-weight:600;font-size:13.5px;line-height:1.35;word-break:break-word}
.dsh-autofit-card-desc{font-size:12px;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.dsh-autofit-card-meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsh-autofit-card-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:auto}
.dsh-autofit-overlay{position:fixed;inset:var(--dsh-frame-chrome-top,0px) 0 0 0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.45);pointer-events:auto}
.dsh-autofit-dialog{width:min(760px,100%);max-height:86vh;overflow:auto;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 18px 48px rgba(0,0,0,.35);font:inherit}
.dsh-autofit-head{display:flex;align-items:flex-start;gap:12px;padding:18px 20px 0}
.dsh-autofit-head-copy{flex:1;min-width:0}
.dsh-autofit-title{margin:0;font-size:16px;font-weight:600;line-height:1.4}
.dsh-autofit-subtitle{margin:6px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.dsh-autofit-body{display:flex;flex-direction:column;gap:14px;padding:16px 20px 20px}
.dsh-autofit-close{flex:none;width:28px;height:28px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;cursor:pointer}
.dsh-autofit-close:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-autofit-close:disabled{opacity:.4;cursor:default}
.dsh-autofit-field{display:flex;flex-direction:column;gap:6px}
.dsh-autofit-label{color:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:500}
.dsh-autofit-input{width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;outline:none}
.dsh-autofit-input:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,transparent)}
.dsh-autofit-input:disabled{opacity:.65}
.dsh-autofit-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-autofit-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:30px;padding:5px 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dsh-autofit-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-autofit-btn:disabled{opacity:.5;cursor:not-allowed}
.dsh-autofit-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground)}
.dsh-autofit-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.dsh-autofit-spinner{display:inline-block;width:13px;height:13px;border:2px solid var(--dsw-alias-border-l3);border-top-color:var(--dsw-alias-brand-primary);border-radius:50%;animation:dsh-autofit-spin .9s linear infinite}
@keyframes dsh-autofit-spin{to{transform:rotate(360deg)}}
.dsh-autofit-pill.is-alert{border-color:var(--dsw-alias-state-error,#d33)}
.dsh-autofit-card-open{all:unset;cursor:pointer;display:block;border-radius:4px}
.dsh-autofit-card-open:hover .dsh-autofit-card-title{text-decoration:underline}
.dsh-autofit-card-open:focus-visible{outline:2px solid var(--dsw-alias-border-focus,#4c8bf5);outline-offset:2px}
.dsh-autofit-detail-backdrop{position:fixed;inset:var(--dsh-frame-chrome-top,0px) 0 0 0;z-index:2147482990;background:rgba(0,0,0,.28);display:flex;justify-content:flex-end}
.dsh-autofit-detail{width:min(440px,100vw);height:100%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);box-shadow:-12px 0 40px rgba(0,0,0,.18);font-size:13px}
.dsh-autofit-detail-head{display:flex;gap:8px;align-items:flex-start;padding:16px 16px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dsh-autofit-detail-head code{font-size:11.5px;color:var(--dsw-alias-label-tertiary);word-break:break-all}
.dsh-autofit-detail-title{font-size:16px;font-weight:600;line-height:1.35;word-break:break-word}
.dsh-autofit-detail-body{flex:1;overflow:auto;padding:12px 16px;display:flex;flex-direction:column;gap:12px}
.dsh-autofit-detail-desc{margin:0;line-height:1.6;white-space:pre-wrap;color:var(--dsw-alias-label-secondary)}
.dsh-autofit-detail-rows{display:flex;flex-direction:column;gap:6px}
.dsh-autofit-detail-row{display:grid;grid-template-columns:120px 1fr;gap:8px;font-size:12.5px}
.dsh-autofit-detail-row>span:first-child{color:var(--dsw-alias-label-tertiary)}
.dsh-autofit-detail-row a{color:var(--dsw-alias-label-link,#2f6fe4);word-break:break-all}
.dsh-autofit-detail-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l2)}
.dsh-autofit-progress{display:flex;align-items:flex-start;gap:10px;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2)}
.dsh-autofit-progress-title{font-size:13px;font-weight:600}
.dsh-autofit-progress-text{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.dsh-autofit-summary{display:flex;flex-direction:column;gap:12px}
.dsh-autofit-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-autofit-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;line-height:1.6;white-space:nowrap}
.dsh-autofit-badge-success{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 16%,transparent);color:var(--dsw-alias-state-success-primary)}
.dsh-autofit-badge-warn{background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-primary)}
.dsh-autofit-badge-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 16%,transparent);color:var(--dsw-alias-state-error-primary)}
.dsh-autofit-badge-neutral{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary)}
.dsh-autofit-box{padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:1.6}
.dsh-autofit-box-warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 40%,var(--dsw-alias-border-l2));background:var(--dsw-alias-state-warn-tertiary)}
.dsh-autofit-box-error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l2))}
.dsh-autofit-grid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 14px;align-items:start;font-size:12px;line-height:1.55}
.dsh-autofit-grid .dsh-autofit-label{padding-top:1px}
.dsh-autofit-value{color:var(--dsw-alias-label-primary);word-break:break-word}
.dsh-autofit-value-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.dsh-autofit-chips{display:flex;gap:6px;flex-wrap:wrap}
.dsh-autofit-chip{display:inline-flex;padding:1px 7px;border:1px solid var(--dsw-alias-border-l2);border-radius:5px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10.5px;line-height:1.7}
.dsh-autofit-pre{margin:6px 0 0;padding:8px;max-height:180px;overflow:auto;border-radius:6px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.dsh-autofit-details{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-autofit-details summary{cursor:pointer;user-select:none}
.dsh-autofit-check-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
.dsh-autofit-checkbox{display:flex;align-items:flex-start;gap:7px;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dsh-autofit-checkbox input{margin:2px 0 0;accent-color:var(--dsw-alias-brand-primary)}
.dsh-autofit-menu-item{display:flex;align-items:flex-start;gap:10px;width:100%;height:72px;box-sizing:border-box;padding:10px 12px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;font:inherit;cursor:pointer}
.dsh-autofit-menu-item:hover,.dsh-autofit-menu-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dsh-autofit-menu-icon{flex:none;display:flex;align-items:center;justify-content:center;width:22px;height:22px;margin-top:2px;color:var(--dsw-alias-brand-primary)}
.dsh-autofit-menu-copy{display:flex;flex-direction:column;gap:3px;min-width:0}
.dsh-autofit-menu-title{font-size:13px;font-weight:600;line-height:1.4}
.dsh-autofit-menu-desc{color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsh-autofit-section{margin-top:16px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column;gap:8px;font-size:12px}
.dsh-autofit-section-title{margin:0;font-size:13px;font-weight:600}
.dsh-autofit-section-desc{margin:0;color:var(--dsw-alias-label-secondary);line-height:1.6}
.dsh-autofit-src-list{display:flex;flex-direction:column;gap:8px}
.dsh-autofit-src{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);font-size:12px}
.dsh-autofit-src.is-off{opacity:.7}
.dsh-autofit-src-head{display:flex;align-items:center;gap:8px}
.dsh-autofit-src-name{flex:1;min-width:0;font-weight:600;font-size:12.5px;word-break:break-word}
.dsh-autofit-src-meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center;color:var(--dsw-alias-label-tertiary);font-size:11px}
.dsh-autofit-src-meta a{color:var(--dsw-alias-label-link,#2f6fe4)}
.dsh-autofit-src-err{color:var(--dsw-alias-state-error-primary);font-size:11px;word-break:break-word}
`.trim()

    function StyleTag() {
      return h('style', { 'data-dsh-autofit': 'style' }, CSS)
    }

    /* ------------------------------------------------------------------ icons */

    function ShieldCheckIcon({ size = 18 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M12 3.2 18.8 6v5.1c0 4.3-2.9 7.8-6.8 9.7-3.9-1.9-6.8-5.4-6.8-9.7V6L12 3.2Z' }),
        h('path', { d: 'm8.7 11.9 2.2 2.2 4.5-4.7' }),
        h('path', { d: 'M18.7 2.8l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5.5-1.2Z' }),
      )
    }

    /* ------------------------------------------------------------------ dialog store */

    let dialogState = { open: false, initialSpec: '' }
    const dialogListeners = new Set()

    function emitDialog() {
      for (const listener of dialogListeners) listener()
    }

    function openAutofitDialog(spec) {
      dialogState = { open: true, initialSpec: typeof spec === 'string' ? spec : '' }
      emitDialog()
    }

    function closeAutofitDialog() {
      dialogState = { open: false, initialSpec: '' }
      emitDialog()
    }

    function useAutofitDialog() {
      const [, force] = useState(0)
      useEffect(() => {
        const listener = () => force((value) => value + 1)
        dialogListeners.add(listener)
        return () => {
          dialogListeners.delete(listener)
        }
      }, [])
      return dialogState
    }

    /* ------------------------------------------------------------------ shared helpers */

    function statusLabel(t, status) {
      if (!status) return t('statusNotExecuted')
      const key = {
        installed: 'statusInstalled',
        clean: 'statusClean',
        failed: 'statusFailed',
        timeout: 'statusTimeout',
        unverified: 'statusUnverified',
        'not-executed': 'statusNotExecuted',
        incompatible: 'statusIncompatible',
        'not-published': 'statusNotPublished',
        'infra-fail': 'statusInfraFail',
        error: 'statusError',
      }[status]
      return key ? t(key) : String(status)
    }

    function verdictLabel(t, verdict) {
      const key = {
        pass: 'verdictPass',
        installed: 'verdictInstallOnly',
        fixed: 'verdictFixed',
        fail: 'verdictFail',
        incompatible: 'verdictIncompatible',
        'infra-fail': 'verdictInfraFail',
        inconclusive: 'verdictInconclusive',
        'not-published': 'verdictNotPublished',
      }[verdict]
      return key ? t(key) : String(verdict ?? '—')
    }

    function toneFor(verdict) {
      if (verdict === 'pass' || verdict === 'fixed') return 'success'
      if (verdict === 'fail') return 'error'
      if (verdict === 'incompatible' || verdict === 'not-published' || verdict === 'infra-fail' || verdict === 'inconclusive') return 'warn'
      return 'neutral'
    }


    /**
     * Call the Host's exact Connection Fetch route. The browser sends the same-origin session
     * cookie; Connection admits it as the owner Peer before dispatching the route.
     */
    async function callCheck(spec, signal) {
      let response
      try {
        response = await fetch(CHECK_PATH, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spec }),
          signal,
        })
      } catch (error) {
        return { ok: false, error: { code: 'autofit/network', message: error && error.message ? String(error.message) : 'request failed' } }
      }
      let result
      try {
        result = await response.json()
      } catch {
        return { ok: false, error: { code: 'autofit/bad-response', message: `HTTP ${response.status}` } }
      }
      if (!result || typeof result.ok !== 'boolean') {
        return { ok: false, error: { code: 'autofit/bad-response', message: `HTTP ${response.status}` } }
      }
      return result
    }

    const FIX_PATH = '/api/autofit/fix'
    const CATALOG_PATH = '/api/autofit/catalog'
    const STATUS_PATH = '/api/autofit/status'

    async function callJson(url, init) {
      let response
      try {
        response = await fetch(url, { credentials: 'same-origin', ...init })
      } catch (error) {
        return { ok: false, error: { code: 'autofit/network', message: error && error.message ? String(error.message) : 'request failed' } }
      }
      // A restarted Host can lose a job and answer 404 without a JSON body.
      if (url === JOB.poll) {
        if (response.status === 404) return { ok: false, error: { code: 'autofit/no-job' } }
        if (response.status >= 500) return { ok: false, error: { code: 'autofit/bad-response' } }
      }
      if (url === JOB.claim && response.status >= 400) return { ok: false, error: { code: 'autofit/bad-response' } }
      try {
        const body = await response.json()
        return body && typeof body.ok === 'boolean' ? body : { ok: false, error: { code: 'autofit/bad-response', message: `HTTP ${response.status}` } }
      } catch {
        return { ok: false, error: { code: 'autofit/bad-response', message: `HTTP ${response.status}` } }
      }
    }

    const callFix = (spec, allowBuilds) => callJson(FIX_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ spec, allowBuilds: allowBuilds || [] }) })

    function fmt(t, key, vars) {
      let s = t(key)
      for (const [k, v] of Object.entries(vars || {})) s = String(s).split(`{${k}}`).join(String(v))
      return s
    }

    function FixSummary({ t, fix, busy, onAllowBuilds }) {
      const rows = []
      for (const r of fix.rounds || []) {
        rows.push(h('div', { key: `r${r.round}`, className: 'dsh-autofit-row' },
          h('span', { className: 'dsh-autofit-label' }, r.round === 0 ? t('fixRoundInitial') : fmt(t, 'fixRound', { n: r.round })),
          h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${toneFor(r.verdict)}` }, verdictLabel(t, r.verdict)),
          r.codes && r.codes.length ? h('code', { className: 'dsh-autofit-value-mono' }, r.codes.join(', ')) : null))
      }
      const changes = (fix.changes || []).map((c, i) => h('li', { key: i },
        h('span', { className: 'dsh-autofit-chip' }, c.tier === 'A' ? t('tierA') : t('tierB')), ' ',
        h('code', null, c.rule), ' · ', h('code', null, c.file), ' — ', c.detail))
      return h('div', { className: `dsh-autofit-box ${fix.verdict === 'fixed' ? '' : 'dsh-autofit-box-warn'}` },
        h('strong', null, t('fixTitle')),
        h('div', { style: { marginTop: 6 } }, rows),
        h('div', { style: { marginTop: 8 } }, h('div', { className: 'dsh-autofit-label' }, t('fixChanges')),
          changes.length ? h('ul', { className: 'dsh-autofit-list' }, changes) : h('div', null, t('fixNoChanges'))),
        fix.verdict === 'fixed'
          ? h('div', { style: { marginTop: 8 } }, t('fixFixed'), fix.artifact ? h('div', null, h('span', { className: 'dsh-autofit-label' }, t('fixArtifact')), ' ', h('code', { className: 'dsh-autofit-value-mono' }, fix.artifact.version)) : null)
          : h('div', { style: { marginTop: 8 } }, t('fixNotFixed')),
        (fix.needsApproval || []).length
          ? h('div', { style: { marginTop: 8 } }, h('strong', null, t('needsApproval')),
              (fix.needsApproval || []).map((a, i) => h('div', { key: i }, `${a.why} · `, h('code', null, (a.packages || []).join(', ')),
                a.kind === 'allow-builds' ? h('button', { type: 'button', className: 'dsh-autofit-btn', style: { marginLeft: 8 }, disabled: busy, onClick: () => onAllowBuilds(a.packages || []) }, t('allowBuildsRetry')) : null)))
          : null,
        (fix.unresolved || []).length
          ? h('div', { style: { marginTop: 8 } }, h('strong', null, t('unresolvedTitle')),
              h('ul', { className: 'dsh-autofit-list' }, (fix.unresolved || []).map((u, i) => h('li', { key: i }, h('code', null, u.code), ' — ', u.hint))))
          : null,
        fix.error ? h(ErrorBox, { t, message: fix.error }) : null)
    }

    function ErrorBox({ t, message, code }) {
      return h(
        'div',
        { className: 'dsh-autofit-box dsh-autofit-box-error' },
        h('strong', null, message || t('errorUnexpected')),
        code ? h('div', { className: 'dsh-autofit-label', style: { marginTop: 4 } }, `${t('installErrorCode')}: ${code}`) : null,
      )
    }

    function CheckSummary({ t, result }) {
      if (!result) return null
      const describe = result.L1 && result.L1.describe ? result.L1.describe : null
      const impact = describe && describe.profileImpact ? describe.profileImpact : null
      const high = Boolean(impact && impact.level === 'high')
      const codes = Array.isArray(result.codes) ? result.codes : []
      const failures = []
      const hostFailures = result.L2 && result.L2.host && Array.isArray(result.L2.host.failures) ? result.L2.host.failures : []
      const clientFailures = result.L2 && result.L2.client && Array.isArray(result.L2.client.failures) ? result.L2.client.failures : []
      for (const item of hostFailures) failures.push(item)
      for (const item of clientFailures) failures.push(item)

      const impactRows = []
      if (impact) {
        if (impact.disablesCore && impact.disablesCore.length) impactRows.push([t('impactDisables'), impact.disablesCore])
        if (impact.reconfiguresCore && impact.reconfiguresCore.length) impactRows.push([t('impactReconfigures'), impact.reconfiguresCore])
        if (impact.security && impact.security.length) impactRows.push([t('impactSecurity'), impact.security])
        if (impact.removes && impact.removes.length) impactRows.push([t('impactRemoves'), impact.removes])
        if (impact.touchesOther && impact.touchesOther.length) impactRows.push([t('impactOther'), impact.touchesOther])
        if (impact.inserts && impact.inserts.length) impactRows.push([t('impactInserts'), impact.inserts])
      }

      return h(
        'div',
        { className: 'dsh-autofit-summary' },
        h(
          'div',
          { className: 'dsh-autofit-row' },
          h('span', { className: 'dsh-autofit-label' }, t('verdict')),
          h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${toneFor(result.verdict)}` }, verdictLabel(t, result.verdict)),
          result.host && result.host.version
            ? h('span', { className: 'dsh-autofit-label' }, `${t('hostVersion')} ${result.host.version}`)
            : null,
          Number.isFinite(result.durationMs)
            ? h('span', { className: 'dsh-autofit-label' }, `${t('duration')} ${Math.max(0, Math.round(result.durationMs / 1000))}s`)
            : null,
        ),
        result.requestedSpec || result.spec ? h('div', { className: 'dsh-autofit-check-row' }, h('span', { className: 'dsh-autofit-label' }, t('spec')), h('code', { className: 'dsh-autofit-value-mono' }, result.requestedSpec || result.spec)) : null,
        high ? h('div', { className: 'dsh-autofit-box dsh-autofit-box-warn' }, h('strong', null, t('impactHigh')), ' — ', t('impactHighWarning')) : null,
        describe
          ? h(
              'div',
              { className: 'dsh-autofit-grid' },
              h('span', { className: 'dsh-autofit-label' }, t('profile')),
              h('span', { className: 'dsh-autofit-value' }, `${describe.name ?? '—'}${describe.version ? `@${describe.version}` : ''}`),
              h('span', { className: 'dsh-autofit-label' }, t('kind')),
              h('span', { className: 'dsh-autofit-value' }, describe.kind ?? '—'),
              h('span', { className: 'dsh-autofit-label' }, t('targetProfile')),
              h('span', { className: 'dsh-autofit-value' }, describe.targetProfile ?? '—'),
              h('span', { className: 'dsh-autofit-label' }, t('impact')),
              h(
                'span',
                { className: 'dsh-autofit-value' },
                h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${high ? 'error' : impact && impact.level === 'medium' ? 'warn' : 'neutral'}` }, impact && impact.level ? t(`impact${impact.level[0].toUpperCase()}${impact.level.slice(1)}`) : '—'),
              ),
            )
          : null,
        impactRows.length
          ? h(
              'div',
              { className: 'dsh-autofit-grid' },
              ...impactRows.flatMap(([label, values], index) => [
                h('span', { className: 'dsh-autofit-label', key: `impact-label-${index}` }, label),
                h('span', { className: 'dsh-autofit-value dsh-autofit-value-mono', key: `impact-value-${index}` }, values.join(', ')),
              ]),
            )
          : null,
        describe && describe.notes && describe.notes.length
          ? h(
              'div',
              { className: 'dsh-autofit-grid' },
              h('span', { className: 'dsh-autofit-label' }, t('notes')),
              h('span', { className: 'dsh-autofit-value' }, ...describe.notes.map((note, index) => h('div', { key: `note-${index}` }, note))),
            )
          : null,
        h(
          'div',
          { className: 'dsh-autofit-grid' },
          h('span', { className: 'dsh-autofit-label' }, t('layerL1')),
          h('span', { className: 'dsh-autofit-value' }, statusLabel(t, result.L1 && result.L1.status)),
          h('span', { className: 'dsh-autofit-label' }, t('layerL2Host')),
          h('span', { className: 'dsh-autofit-value' }, statusLabel(t, result.L2 && result.L2.host && result.L2.host.status)),
          h('span', { className: 'dsh-autofit-label' }, t('layerL2Client')),
          h(
            'span',
            { className: 'dsh-autofit-value' },
            statusLabel(t, result.L2 && result.L2.client && result.L2.client.status),
            result.L2 && result.L2.client && result.L2.client.reason ? h('span', { className: 'dsh-autofit-label' }, ` — ${result.L2.client.reason}`) : null,
          ),
        ),
        h(
          'div',
          { className: 'dsh-autofit-grid' },
          h('span', { className: 'dsh-autofit-label' }, t('codes')),
          h(
            'span',
            { className: 'dsh-autofit-chips' },
            codes.length ? codes.map((code) => h('span', { className: 'dsh-autofit-chip', key: code }, code)) : h('span', { className: 'dsh-autofit-value' }, t('none')),
          ),
        ),
        failures.length
          ? h(
              'div',
              { className: 'dsh-autofit-box dsh-autofit-box-error' },
              h('strong', null, t('failures')),
              ...failures.map((item, index) =>
                h(
                  'div',
                  { key: `failure-${index}`, style: { marginTop: 6 } },
                  h('code', { className: 'dsh-autofit-value-mono' }, item.package || item.entry || '—'),
                  item.error ? h('div', { className: 'dsh-autofit-label' }, item.error) : null,
                ),
              ),
            )
          : null,
        result.L1 && result.L1.error ? h('div', { className: 'dsh-autofit-box dsh-autofit-box-error' }, h('strong', null, t('reason')), h('div', { style: { marginTop: 4 } }, result.L1.error)) : null,
        result.L1 && result.L1.describeError ? h('div', { className: 'dsh-autofit-box' }, result.L1.describeError) : null,
        result.L1 && result.L1.logTail
          ? h(
              'details',
              { className: 'dsh-autofit-details' },
              h('summary', null, t('logTail')),
              h('pre', { className: 'dsh-autofit-pre' }, result.L1.logTail),
            )
          : null,
      )
    }

    /* ------------------------------------------------------------------ install outcome */

    function InstallOutcome({ t, state }) {
      if (!state) return null
      if (state.status === 'running') {
        return h(
          'div',
          { className: 'dsh-autofit-progress' },
          h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }),
          h('div', { className: 'dsh-autofit-progress-text' }, t('installRunning')),
        )
      }
      if (state.status === 'error') {
        return h(ErrorBox, { t, message: state.message || t('installFailed'), code: state.code })
      }
      const value = state.value || {}
      const application = value.application
      const pending = Array.isArray(value.pendingBuilds) ? value.pendingBuilds : []
      const warnings = Array.isArray(value.warnings) ? value.warnings : []
      const isError = application === 'failed' || application === 'cancelled'
      const tone = isError ? 'error' : application === 'applied' ? 'success' : 'warn'
      return h(
        'div',
        { className: `dsh-autofit-box ${isError ? 'dsh-autofit-box-error' : application === 'applied' ? '' : 'dsh-autofit-box-warn'}` },
        h('div', { className: 'dsh-autofit-row' }, h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${tone}` }, application || t('installFailed'))),
        application === 'applied' ? h('div', { style: { marginTop: 6 } }, t('installDone')) : null,
        application === 'restart-required' ? h('div', { style: { marginTop: 6 } }, t('restartRequired')) : null,
        application === 'overridden' ? h('div', { style: { marginTop: 6 } }, t('overridden')) : null,
        value.error
          ? h(
              'div',
              { style: { marginTop: 6 } },
              h('strong', null, value.error.diagnostic || value.error.code || t('installFailed')),
              value.error.code ? h('span', { className: 'dsh-autofit-label' }, ` (${value.error.code})`) : null,
            )
          : null,
        pending.length
          ? h(
              'div',
              { style: { marginTop: 8 } },
              h('strong', null, t('pendingBuilds')),
              h('div', { className: 'dsh-autofit-value-mono', style: { marginTop: 4 } }, pending.join(', ')),
              h('div', { className: 'dsh-autofit-label', style: { marginTop: 4 } }, t('pendingBuildsHint')),
            )
          : null,
        warnings.length
          ? h(
              'div',
              { style: { marginTop: 8 } },
              h('strong', null, t('installWarnings')),
              ...warnings.map((warning, index) => h('div', { key: `warning-${index}`, className: 'dsh-autofit-label' }, warning)),
            )
          : null,
        value.bundle || value.version
          ? h('div', { className: 'dsh-autofit-label', style: { marginTop: 6 } }, `${value.bundle || ''}${value.version ? `@${value.version}` : ''}`)
          : null,
      )
    }

    /* ------------------------------------------------------------------ menu action */

    function AutofitAddMenuItem({ t, onDismiss }) {
      return h(
        React.Fragment,
        null,
        h(StyleTag),
        h(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            className: 'dsh-autofit-menu-item',
            onClick: () => {
              onDismiss()
              openAutofitDialog('')
            },
          },
          h('span', { className: 'dsh-autofit-menu-icon' }, h(ShieldCheckIcon, { size: 20 })),
          h(
            'span',
            { className: 'dsh-autofit-menu-copy' },
            h('span', { className: 'dsh-autofit-menu-title' }, t('menuTitle')),
            h('span', { className: 'dsh-autofit-menu-desc' }, t('menuDescription')),
          ),
        ),
      )
    }

    /* ------------------------------------------------------------------ dialog */

    function AutofitDialog({ t, ctx, initialSpec, onClose }) {
      const [spec, setSpec] = useState(initialSpec || '')
      const [phase, setPhase] = useState('idle')
      const [result, setResult] = useState(null)
      const [error, setError] = useState(null)
      const [installState, setInstallState] = useState(null)
      const [ackHigh, setAckHigh] = useState(false)
      const [fix, setFix] = useState(null)
      const inputRef = useRef(null)
      const alive = useRef(true)
      const busy = phase === 'checking' || phase === 'installing' || phase === 'fixing'

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])

      useEffect(() => {
        if (initialSpec) setSpec(initialSpec)
      }, [initialSpec])

      useEffect(() => {
        const timer = setTimeout(() => {
          if (inputRef.current) inputRef.current.focus()
        }, 30)
        return () => clearTimeout(timer)
      }, [])

      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && !busy) onClose()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [busy, onClose])

      const runCheck = useCallback(async () => {
        const value = spec.trim()
        if (!value) {
          setError(t('errorEmpty'))
          return
        }
        setPhase('checking')
        setResult(null)
        setError(null)
        setInstallState(null)
        setAckHigh(false)
        setFix(null)
        try {
          const response = await callCheck(value)
          if (!alive.current) return
          if (!response.ok) {
            const code = response.error && response.error.code
            setError(code === 'autofit/busy' ? t('errorBusy') : code === 'autofit/invalid-spec' ? t('errorEmpty') : (response.error && response.error.message) || t('errorRpc'))
            setPhase('error')
            return
          }
          setResult(response.value)
          setPhase('result')
        } catch (caught) {
          if (!alive.current) return
          setError(caught && caught.message ? String(caught.message) : t('errorRpc'))
          setPhase('error')
        }
      }, [ctx, spec, t])

      const runInstall = useCallback(async () => {
        if (!result || result.verdict !== 'pass') return
        if (result.L1 && result.L1.describe && result.L1.describe.profileImpact && result.L1.describe.profileImpact.level === 'high' && !ackHigh) return
        // Compare the input with the request, then apply the exact target resolved by the Host.
        const requested = typeof result.requestedSpec === 'string' && result.requestedSpec ? result.requestedSpec : typeof result.spec === 'string' && result.spec ? result.spec : spec.trim()
        if (!requested || requested !== spec.trim()) return
        const value = result.install === undefined ? requested : result.install
        if (typeof value !== 'string' || !value.trim()) {
          setInstallState({ status: 'error', message: t('installUnconfirmed') })
          return
        }
        const manager = pluginManagerRemote
        if (!manager || typeof manager.installBundle !== 'function') {
          setInstallState({ status: 'error', message: t('errorNativeInstall') })
          return
        }
        setPhase('installing')
        setInstallState({ status: 'running' })
        try {
          const response = await installBundleCompat(manager, value)
          if (!alive.current) return
          if (!response.ok) {
            setInstallState({
              status: 'error',
              message: (response.error && response.error.message) || t('installFailed'),
              code: response.error && response.error.code,
            })
            setPhase('result')
            return
          }
          setInstallState({ status: 'done', value: response.value })
          setPhase(savedApplication(response.value.application) ? 'installed' : 'result')
        } catch (caught) {
          if (!alive.current) return
          setInstallState({ status: 'error', message: caught && caught.message ? String(caught.message) : t('installFailed') })
          setPhase('result')
        }
      }, [ackHigh, ctx, result, spec, t])


      const runFix = useCallback(async (allowBuilds) => {
        if (!result || result.verdict !== 'fail' || (result.requestedSpec || result.spec) !== spec.trim()) return
        const value = result.repairSpec === undefined ? spec.trim() : result.repairSpec
        if (!value) return
        setPhase('fixing')
        setError(null)
        setInstallState(null)
        try {
          const response = await callFix(value, allowBuilds)
          if (!alive.current) return
          if (!response.ok) {
            setError(response.error && response.error.code === 'autofit/busy' ? t('errorBusy') : (response.error && response.error.message) || t('errorRpc'))
            setPhase('result')
            return
          }
          setFix(response.value)
          setPhase('result')
        } catch (caught) {
          if (!alive.current) return
          setError(caught && caught.message ? String(caught.message) : t('errorRpc'))
          setPhase('result')
        }
      }, [spec, t, result])

      const installFixed = useCallback(async () => {
        if (!result || (result.requestedSpec || result.spec) !== spec.trim()) return
        if (!fix || fix.verdict !== 'fixed' || !fix.artifact || !fix.artifact.usable) return
        const manager = pluginManagerRemote
        if (!manager || typeof manager.installBundle !== 'function') {
          setInstallState({ status: 'error', message: t('errorNativeInstall') })
          return
        }
        setPhase('installing')
        setInstallState({ status: 'running' })
        try {
          const response = await installBundleCompat(manager, fix.artifact.file)
          if (!alive.current) return
          if (!response.ok) {
            setInstallState({ status: 'error', message: (response.error && response.error.message) || t('installFailed'), code: response.error && response.error.code })
            setPhase('result')
            return
          }
          setInstallState({ status: 'done', value: response.value })
          setPhase(savedApplication(response.value.application) ? 'installed' : 'result')
        } catch (caught) {
          if (!alive.current) return
          setInstallState({ status: 'error', message: caught && caught.message ? String(caught.message) : t('installFailed') })
          setPhase('result')
        }
      }, [ctx, fix, t, spec, result])

      const high = Boolean(result && result.L1 && result.L1.describe && result.L1.describe.profileImpact && result.L1.describe.profileImpact.level === 'high')
      const pass = Boolean(result && result.verdict === 'pass')
      const checkedSpec = result && typeof result.requestedSpec === 'string' ? result.requestedSpec : result && typeof result.spec === 'string' ? result.spec : ''
      const isIntent = spec.trim().startsWith('autofit:')
      const specChanged = Boolean(checkedSpec && checkedSpec !== spec.trim())
      const installDone = Boolean(installState && installState.status === 'done' && savedApplication(installState.value.application))

      return h(
        'div',
        {
          className: 'dsh-autofit-overlay',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && !busy) onClose()
          },
        },
        h(
          'div',
          { className: 'dsh-autofit-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('dialogTitle') },
          h(
            'div',
            { className: 'dsh-autofit-head' },
            h(
              'div',
              { className: 'dsh-autofit-head-copy' },
              h('h2', { className: 'dsh-autofit-title' }, t('dialogTitle')),
              h('p', { className: 'dsh-autofit-subtitle' }, t('dialogSubtitle')),
            ),
            h(
              'button',
              { type: 'button', className: 'dsh-autofit-close', 'aria-label': t('close'), title: t('close'), disabled: busy, onClick: onClose },
              '×',
            ),
          ),
          h(
            'div',
            { className: 'dsh-autofit-body' },
            h(
              'div',
              { className: 'dsh-autofit-field' },
              h('label', { className: 'dsh-autofit-label', htmlFor: 'dsh-autofit-spec' }, t('specLabel')),
              h('input', {
                id: 'dsh-autofit-spec',
                ref: inputRef,
                className: 'dsh-autofit-input',
                type: 'text',
                value: spec,
                disabled: busy,
                placeholder: t('specPlaceholder'),
                spellCheck: false,
                autoComplete: 'off',
                onChange: (event) => setSpec(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !event.nativeEvent?.isComposing && !busy && spec.trim()) {
                    event.preventDefault()
                    void startAutofitJob(isIntent ? spec : spec.trim(), null, { from: rectOf(event.currentTarget) })
                    onClose()
                  }
                },
              }),
            ),
            isIntent ? h('p', { className: 'dsh-autofit-section-desc' }, t('intentHelp')) : null,
            phase === 'checking'
              ? h(
                  'div',
                  { className: 'dsh-autofit-progress' },
                  h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }),
                  h(
                    'div',
                    null,
                    h('div', { className: 'dsh-autofit-progress-title' }, t('checking')),
                    h('div', { className: 'dsh-autofit-progress-text' }, t('checkingHint')),
                  ),
                )
              : null,
            h(
              'div',
              { className: 'dsh-autofit-actions' },
              h(
                'button',
                { type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', disabled: busy || !spec.trim(), onClick: (event) => { void startAutofitJob(isIntent ? spec : spec.trim(), null, { from: rectOf(event.currentTarget) }); onClose() } },
                t('installWithAutofix'),
              ),
              h(
                'button',
                { type: 'button', className: 'dsh-autofit-btn', disabled: busy || isIntent || !spec.trim(), onClick: () => void runCheck() },
                busy ? t('checking') : result ? t('recheck') : t('checkOnly'),
              ),
            ),
            error ? h(ErrorBox, { t, message: error }) : null,
            result ? h(CheckSummary, { t, result }) : null,
            result && !pass ? h('div', { className: 'dsh-autofit-box' }, h('strong', null, t('nextStep')), h('div', { style: { marginTop: 4 } }, t(result.verdict === 'incompatible' ? 'gateHint' : result.repairSpec === null ? 'pinHint' : 'notPassHint')),
              !fix && result.verdict === 'fail' && result.repairSpec !== null
                ? h('div', { className: 'dsh-autofit-actions', style: { marginTop: 10 } }, h('button', { type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', disabled: busy || specChanged, onClick: () => void runFix([]) }, t('tryFix')))
                : null) : null,
            phase === 'fixing'
              ? h('div', { className: 'dsh-autofit-progress' }, h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }),
                  h('div', null, h('div', { className: 'dsh-autofit-progress-title' }, t('fixing')), h('div', { className: 'dsh-autofit-progress-text' }, t('fixingHint'))))
              : null,
            fix ? h(FixSummary, { t, fix, busy, onAllowBuilds: (pkgs) => void runFix(pkgs) }) : null,
            fix && fix.verdict === 'fixed' && fix.artifact && fix.artifact.usable
              ? h('div', { className: 'dsh-autofit-actions', style: { marginTop: 10 } },
                  h('button', { type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', disabled: busy || installDone || specChanged, onClick: () => void installFixed() },
                    installDone ? t('installed') : phase === 'installing' ? t('installing') : t('installFixed')))
              : null,
            pass && specChanged ? h('div', { className: 'dsh-autofit-box dsh-autofit-box-warn' }, t('specChanged')) : null,
            pass
              ? h(
                  'div',
                  { className: 'dsh-autofit-box' },
                  h('div', null, t('installHint')),
                  high ? h('label', { className: 'dsh-autofit-checkbox', style: { marginTop: 8 } }, h('input', { type: 'checkbox', checked: ackHigh, onChange: (event) => setAckHigh(event.target.checked) }), h('span', null, t('impactAck'))) : null,
                  h(
                    'div',
                    { className: 'dsh-autofit-actions', style: { marginTop: 10 } },
                    h(
                      'button',
                      { type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', disabled: busy || specChanged || installDone || (high && !ackHigh), onClick: () => void runInstall() },
                      installDone ? t('installed') : phase === 'installing' ? t('installing') : t('install'),
                    ),
                  ),
                )
              : null,
            phase === 'installing' ? h(InstallOutcome, { t, state: { status: 'running' } }) : null,
            installState && phase !== 'installing' ? h(InstallOutcome, { t, state: installState }) : null,
          ),
        ),
      )
    }

    /** Hosts without `shell.overlay` (DSH 0.1.5) never mount the overlay; the tab then shows the dialog inline. */
    let overlayHosts = 0

    function AutofitOverlayHost({ t, ctx }) {
      const state = useAutofitDialog()
      useEffect(() => {
        overlayHosts += 1
        return () => { overlayHosts -= 1 }
      }, [])
      return h(
        React.Fragment,
        null,
        h(StyleTag),
        state.open ? h(AutofitDialog, { t, ctx, initialSpec: state.initialSpec, onClose: closeAutofitDialog }) : null,
        h(AutofitDock, { t }),
      )
    }

    /* ------------------------------------------------------------------ detail section */

    function AutofitDetailSection({ t, ctx, subject }) {
      const installed = Boolean(subject && subject.kind === 'bundle' && subject.pkg && subject.pkg.installed)
      const pkg = installed ? subject.pkg : null
      const spec = pkg ? (pkg.version ? `${pkg.name}@${pkg.version}` : pkg.name) : ''
      const canCheck = !!(pkg && pkg.name && pkg.version && pkg.availability !== 'missing')
      const [record, setRecord] = useState(null)
      const { phase, result, error } = canCheck && record && record.spec === spec ? record : {}
      const runId = useRef(0)

      useEffect(() => {
        setRecord(null)
        return () => { runId.current += 1 }
      }, [spec, canCheck])

      const run = useCallback(async (trial = false) => {
        if (!canCheck || !spec) return
        const token = ++runId.current
        setRecord({ spec, phase: 'checking' })
        // A detail subject has no origin. Even a precise name@version could be a
        // different package on npm. A legacy Host rejecting this request is safe.
        const response = await postJson(CHECK_PATH, { installed: { name: pkg.name, version: pkg.version }, ...(trial && { trial: true }) })
        if (token !== runId.current) return
        if (!response.ok || !response.value) {
          const code = response.error && response.error.code
          const error = code === 'autofit/busy' ? t('errorBusy')
            : code === 'autofit/unknown-origin' || code === 'autofit/invalid-spec' ? t('bundleUnknownOrigin')
              : (response.error && response.error.message) || t('errorRpc')
          setRecord({ spec, phase: 'error', error })
          return
        }
        setRecord({ spec, phase: 'result', result: response.value })
      }, [canCheck, spec, pkg, t])

      if (!installed) return null

      return h(
        'section',
        { className: 'dsh-autofit-section' },
        h(StyleTag),
        h('h3', { className: 'dsh-autofit-section-title' }, t('bundleSectionTitle')),
        h('p', { className: 'dsh-autofit-section-desc' }, t(canCheck ? 'bundleSectionDescription' : 'bundleUnknownOrigin')),
        h(
          'div',
          { className: 'dsh-autofit-check-row' },
          h('span', { className: 'dsh-autofit-label' }, t('bundleSpec')),
          h('code', { className: 'dsh-autofit-value-mono' }, spec),
          h(
            'button',
            { type: 'button', className: 'dsh-autofit-btn', disabled: !canCheck || phase === 'checking', onClick: () => void run() },
            phase === 'checking' ? t('bundleChecking') : t('bundleCheck'),
          ),
        ),
        phase === 'checking'
          ? h(
              'div',
              { className: 'dsh-autofit-progress' },
              h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }),
              h('div', { className: 'dsh-autofit-progress-text' }, t('checkingHint')),
            )
          : null,
        error ? h(ErrorBox, { t, message: error }) : null,
        result && result.current
          ? h('div', { className: 'dsh-autofit-box' },
              h('div', null, fmt(t, 'liveHint', {
                state: t(({active: 'liveActive', failed: 'liveFailed', missing: 'liveMissing', disabled: 'liveDisabled', partial: 'livePartial'})[result.current.state] || 'liveUnknown'),
                profile: [result.current.profile, result.current.dsh].filter(Boolean).join(' ') || '—',
                count: result.current.total ? result.current.active + '/' + result.current.total : '—', gate: result.current.gate || '—',
              })),
              result.codes && result.codes.length ? h('code', null, result.codes.join(' · ')) : null,
              result.canTrial ? h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => void run(true) }, t('installedTrial')) : null)
          : result ? h(CheckSummary, { t, result }) : null,
        !result && pkg ? h(BackgroundResult, { t, name: pkg.name, version: pkg.version }) : null,
      )
    }


    /* ------------------------------------------------------------------ Autofit tab */

    function pickText(v) {
      if (!v) return ''
      if (typeof v === 'string') return v
      const lang = (document.documentElement.lang || navigator.language || 'en').toLowerCase()
      return (lang.startsWith('zh') ? v.zh || v.en : v.en || v.zh) || Object.values(v)[0] || ''
    }

    function radarChip(t, radar) {
      if (!radar) return null
      const key = radar === 'ok' ? 'radarOk' : radar === 'incompatible' ? 'radarIncompatible' : 'radarPending'
      const tone = radar === 'ok' ? 'success' : radar === 'incompatible' ? 'error' : 'neutral'
      return h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${tone}` }, t(key))
    }

    // The first source is not necessarily the one that supplies the install target.
    // A source filter on an older Host can match an item but still return the wrong offer.
    function catalogBlock(item, sourceId, source) {
      if (item.compatible === false) return 'tabIncompatible'
      if (item.stale === true || (source && ['stale', 'failed'].includes(source.state))) return 'tabStale'
      if (!item.spec || (sourceId && item.chosenSource !== sourceId)) return 'tabInvalidOffer'
      if (item.trust === 'browse' || item.trust === 'host') return 'sourcesTrustBrowse'
      if (item.key != null || item.chosenSource != null || item.sources || item.install || item.trust != null) {
        if (!item.key || !item.chosenSource || !item.install ||
            !source || source.id !== item.chosenSource || source.trust !== item.trust ||
            !Array.isArray(item.sources) || !item.sources.includes(item.chosenSource) ||
            !['trusted', 'builtin'].includes(item.trust)) return 'tabInvalidOffer'
      }
      return null
    }

    function catalogInstall(t, item, sourceId, source, close) {
      const block = catalogBlock(item, sourceId, source)
      return h('button', {
        type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', disabled: !!block,
        title: block === 'sourcesTrustBrowse' ? t('tabTrustHint') : undefined,
        onClick: (event) => {
          if (block) return
          const from = rectOf(event.currentTarget)
          if (close) close()
          void startAutofitJob(item.spec, null, { from, key: item.key, sourceId: item.chosenSource, registry: item.install && item.install.registry })
        },
      }, t(block || 'tabInstall'))
    }

    function sourceChips(t, it, sources) {
      const out = []
      const chosen = sources && sources.get(it.chosenSource)
      if (it.chosenSource) out.push(h('span', { key: 'src', className: 'dsh-autofit-chip', title: chosen && chosen.url || it.chosenSource }, chosen ? sourceName(chosen) : it.chosenSource))
      if (it.install && it.install.registry) out.push(h('span', { key: 'npmjs', className: 'dsh-autofit-chip' }, 'registry.npmjs.org · ' + t('hintTarballTrialOnly')))
      const kind = it.install && it.install.kind
      if (kind && kind !== 'npm') out.push(h('span', { key: 'kind', className: 'dsh-autofit-chip' }, t(kind === 'tarball' ? 'hintTarballTrialOnly' : 'hintTrialOnly')))
      if (it.install && it.install.pinned === false) out.push(h('span', { key: 'pin', className: 'dsh-autofit-chip' }, t('hintUnpinned')))
      return out
    }

    function AutofitTab({ t, ctx }) {
      const dialog = useAutofitDialog()
      const [q, setQ] = useState('')
      const [items, setItems] = useState([])
      const [total, setTotal] = useState(0)
      const [meta, setMeta] = useState(null)
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState(null)
      const [detail, setDetail] = useState(null)
      const [sourcesOpen, setSourcesOpen] = useState(false)
      const [sourceId, setSourceId] = useState('')
      const [sort, setSort] = useState('stars')
      const revision = useRef(null)
      const seq = useRef(0)
      const qRef = useRef(q)
      qRef.current = q

      const load = useCallback(async (query, offset, quiet = false) => {
        const token = ++seq.current
        if (!offset && !quiet) setDetail(null)
        if (!quiet) setLoading(true)
        setError(null)
        const r = await postJson(CATALOG_PATH, { q: query, offset, limit: 30, itemKeys: true,
          sort, progressive: true, revision: revision.current, sources: sourceId ? [sourceId] : undefined })
        if (token !== seq.current) return
        setLoading(false)
        if (!r.ok || !r.value || !Array.isArray(r.value.items)) {
          if (!offset) { setItems([]); setTotal(0) }
          setError((r.error && r.error.message) || t('errorRpc'))
          return
        }
        const sources = new Map()
        for (const s of r.value.sourceStatus || []) if (s && s.id && s.enabled !== false && s.kind !== 'radar-overlay') sources.set(s.id, s)
        revision.current = r.value.revision ?? null
        setMeta({ radarAt: r.value.radarAt, sources, pending: r.value.pending || 0, paged: !!offset && r.value.offset !== 0 })
        if (sourceId && !sources.has(sourceId)) {
          setItems([])
          setTotal(0)
          setError(t('tabUnavailable'))
          return
        }
        setTotal(r.value.total)
        setItems((prev) => (offset && r.value.offset !== 0 ? prev.concat(r.value.items) : r.value.items))
      }, [t, sourceId, sort])

      useEffect(() => {
        const timer = setTimeout(() => void load(q, 0), q ? 300 : 0)
        return () => { clearTimeout(timer); seq.current++ }
      }, [q, load])

      // Follow the first page only while the Host is finishing a load. Pause while
      // inspecting a particular offer so a refresh cannot change the clicked version.
      useEffect(() => {
        if (!meta || !meta.pending || meta.paged || detail || sourcesOpen || loading || error) return
        const token = seq.current
        const timer = setTimeout(() => {
          if (seq.current === token) void load(q, 0, true)
        }, items.length ? 2500 : 750)
        return () => clearTimeout(timer)
      }, [meta, detail, sourcesOpen, loading, error, q, load, items.length])

      // A source change reloads the catalog from the top with the current query.
      // returns the load promise so the sources panel can refresh its states once the catalog has settled
      const reloadCatalog = useCallback(() => load(qRef.current, 0), [load])
      const closeSources = useCallback(() => setSourcesOpen(false), [])
      useEffect(() => {
        // Discover owns its own page. Older DSH versions may not declare this event.
        try {
          const remote = pluginCtx && pluginCtx.remote
          if (!remote || typeof remote.$on !== 'function') return
          const off = remote.$on('plugin-market/changed', () => {
            setItems([])
            setTotal(0)
            void reloadCatalog()
          })
          if (typeof off === 'function') return off
        } catch { /* manual source management remains available */ }
      }, [reloadCatalog])
      const chooseSource = (event) => {
        seq.current++
        setItems([])
        setTotal(0)
        setError(null)
        setDetail(null)
        setSourceId(event.target.value)
      }
      const sources = meta && meta.sources
      const dateLabel = timestamp => {
        const date = new Date(timestamp * 1000)
        return timestamp > 0 && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : t('tabDateMissing')
      }

      return h('div', { className: 'dsh-autofit-tab' }, h(StyleTag),
        dialog.open && overlayHosts === 0 ? h(AutofitDialog, { t, ctx, initialSpec: dialog.initialSpec, onClose: closeAutofitDialog }) : null,
        h(AutofitDock, { t, inline: true }),  // shows only when no overlay dock owns the page
        h('div', { className: 'dsh-autofit-tab-head' },
          sources && (sources.size || sourceId) ? h('select', { className: 'dsh-autofit-input', 'aria-label': t('tabSource'), value: sourceId, onChange: chooseSource },
            h('option', { value: '' }, t('tabAllSources')),
            sourceId && !sources.has(sourceId) ? h('option', { value: sourceId, disabled: true }, t('tabUnavailable')) : null,
            [...sources.values()].map((s) => h('option', { key: s.id, value: s.id, title: s.url || s.id },
              (s.kind === 'host-market' ? t('sourcesKindHostMarket') + ' · ' : '') + sourceName(s)))) : null,
          h('input', { className: 'dsh-autofit-input', type: 'search', value: q, placeholder: t('tabSearch'), onChange: (e) => setQ(e.target.value) }),
          h('select', { className: 'dsh-autofit-input', 'aria-label': t('tabSort'), value: sort,
            onChange: e => { seq.current++; setItems([]); setTotal(0); setDetail(null); setSort(e.target.value) } },
            h('option', { value: 'stars' }, t('tabSortStars')),
            h('option', { value: 'updated' }, t('tabSortRecent')),
            h('option', { value: 'name' }, t('tabSortName'))),
          h('span', null, fmt(t, 'tabOf', { total })),
          meta && meta.radarAt ? h('a', { href: 'https://github.com/AdamPlatin123/dsh-plugin-radar', target: '_blank', rel: 'noreferrer noopener' }, `${t('tabRadar')} ${String(meta.radarAt).slice(0, 10)}`) : null,
          h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => setSourcesOpen(true) }, t('sourcesOpen'))),
        error ? h(ErrorBox, { t, message: error }) : null,
        !error && meta && meta.pending ? h('div', { className: 'dsh-autofit-section-desc', role: 'status' }, fmt(t, 'tabPending', { count: meta.pending }),
          meta.paged ? h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => void reloadCatalog() }, t('tabRefreshPages')) : null) : null,
        detail ? h(CatalogDetail, { t, item: detail, sourceId, source: sources && sources.get(detail.chosenSource), onClose: () => setDetail(null) }) : null,
        sourcesOpen ? h(SourcesPanel, { t, onClose: closeSources, onChanged: reloadCatalog }) : null,
        h('div', { className: 'dsh-autofit-cards' }, items.map((it) => h('div', { key: it.key ?? it.name, className: 'dsh-autofit-card' },
          h('button', { type: 'button', className: 'dsh-autofit-card-open', title: t('detailOpen'), onClick: () => setDetail(it) },
            h('span', { className: 'dsh-autofit-card-title' }, pickText(it.title) || it.name)),
          h('div', { className: 'dsh-autofit-card-meta' }, h('code', null, it.spec), it.category ? h('span', { className: 'dsh-autofit-chip' }, it.category) : null,
            sort === 'updated' ? h('span', null, dateLabel(it.updatedAt)) : null,
            it.stars != null ? h('span', null, `★ ${it.stars}`) : null, radarChip(t, it.radar), ...sourceChips(t, it, sources)),
          h('div', { className: 'dsh-autofit-card-desc' }, pickText(it.description)),
          h('div', { className: 'dsh-autofit-card-foot' },
            h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => setDetail(it) }, t('detailOpen')),
            catalogInstall(t, it, sourceId, sources && sources.get(it.chosenSource)))))),
        loading ? h('div', { className: 'dsh-autofit-progress' }, h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }), h('div', { className: 'dsh-autofit-progress-text' }, t('tabLoading'))) : null,
        !loading && !error && !items.length && !(meta && meta.pending) ? h('div', { className: 'dsh-autofit-section-desc' }, t('tabEmpty')) : null,
        !loading && items.length < total ? h('div', { className: 'dsh-autofit-actions' }, h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => void load(q, items.length) }, t('tabMore'))) : null)
    }

    /** Catalog item detail: everything the index and the radar know, plus our own check if it is installed here. */
    function CatalogDetail({ t, item, sourceId, source, onClose }) {
      useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])
      const link = (href, label) => {
        if (!href) return null
        try {
          const url = new URL(String(href).replace(/^git\+/, '').replace(/\.git$/, ''))
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
          return h('a', { href: url.href, target: '_blank', rel: 'noreferrer noopener' }, label)
        } catch { return null }
      }
      const row = (k, v) => (v == null || v === '' ? null : h('div', { className: 'dsh-autofit-detail-row' }, h('span', null, k), h('span', null, v)))
      const block = catalogBlock(item, sourceId, source)
      return h('div', { className: 'dsh-autofit-detail-backdrop', onMouseDown: (e) => { if (e.target === e.currentTarget) onClose() } },
        h('aside', { className: 'dsh-autofit-detail', role: 'dialog', 'aria-modal': 'true', 'aria-label': pickText(item.title) || item.name },
          h('div', { className: 'dsh-autofit-detail-head' },
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { className: 'dsh-autofit-detail-title' }, pickText(item.title) || item.name),
              h('code', null, item.name)),
            h('button', { type: 'button', className: 'dsh-autofit-icon-btn', 'aria-label': t('detailClose'), title: t('detailClose'), onClick: onClose }, '×')),
          h('div', { className: 'dsh-autofit-detail-body' },
            h('div', { className: 'dsh-autofit-card-meta' }, radarChip(t, item.radar), item.category ? h('span', { className: 'dsh-autofit-chip' }, item.category) : null, item.stars != null ? h('span', null, `★ ${item.stars}`) : null),
            pickText(item.description) ? h('p', { className: 'dsh-autofit-detail-desc' }, pickText(item.description)) : null,
            h('div', { className: 'dsh-autofit-detail-rows' },
              row(t('tabSource'), source ? (source.url || sourceName(source)) : item.chosenSource),
              row(t('detailVersion'), item.version),
              row(t('detailEngines'), item.engines),
              row(t('detailSpec'), h('code', null, item.spec)),
              row(t('detailRadar'), item.radar ? radarChip(t, item.radar) : t('detailRadarNone')),
              row(t('detailRepo'), link(item.repository, String(item.repository || '').replace(/^git\+/, '').replace(/^https?:\/\//, '').replace(/\.git$/, ''))),
              row(t('detailHomepage'), link(item.homepage, String(item.homepage || '').replace(/^https?:\/\//, '')))),
            h(BackgroundResult, { t, name: item.name, version: item.version }),
            h('p', { className: 'dsh-autofit-section-desc' }, t(block === 'sourcesTrustBrowse' ? 'tabTrustHint' : block || 'detailHow'))),
          h('div', { className: 'dsh-autofit-detail-foot' },
            h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: onClose }, t('detailClose')),
            catalogInstall(t, item, sourceId, source, onClose))))
    }

    /* ------------------------------------------------------------------ sources panel */

    const SOURCES = { list: '/api/autofit/sources/list', presets: '/api/autofit/sources/presets', set: '/api/autofit/sources/set', refresh: '/api/autofit/sources/refresh' }
    const SOURCE_STATE = { ok: ['sourcesStateOk', 'success'], stale: ['sourcesStateStale', 'warn'], failed: ['sourcesStateFailed', 'error'], disabled: ['sourcesStateDisabled', 'neutral'], pending: ['sourcesStatePending', 'neutral'] }
    const SOURCE_KIND = { 'builtin-index': 'sourcesKindBuiltinIndex', 'radar-overlay': 'sourcesKindRadarOverlay', 'radar-repos': 'sourcesKindRadarRepos', 'npm-search': 'sourcesKindNpmSearch', 'host-market': 'sourcesKindHostMarket', 'user-index': 'sourcesKindUserIndex' }
    const SOURCE_TRUST = { builtin: 'sourcesTrustBuiltin', host: 'sourcesTrustHost', browse: 'sourcesTrustBrowse', trusted: 'sourcesTrustTrusted' }
    const num = (n) => { try { return Number(n).toLocaleString() } catch { return String(n) } }
    const sourceName = (s) => pickText(s.title) || String(s.url || s.id || '').replace(/^https?:\/\//, '')

    /**
     * The catalog's sources and the curated preset markets. Every change goes through `/sources/set` (one at a time;
     * the Host serializes them anyway); `onChanged` reloads the catalog. Trusting a source and removing one ask first.
     */
    function SourcesPanel({ t, onClose, onChanged }) {
      const [sources, setSources] = useState(null)
      const [presets, setPresets] = useState(null)
      const [starsAt, setStarsAt] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [confirm, setConfirm] = useState(null) // { id, action: 'trust' | 'remove' }
      const alive = useRef(true)
      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      const loadPresets = useCallback(async (refreshStars = false) => {
        if (refreshStars) { setBusy(true); setError(null) }
        const r = await postJson(SOURCES.presets, { refreshStars })
        if (!alive.current) return
        if (refreshStars) setBusy(false)
        if (r.ok && r.value) {
          setPresets(Array.isArray(r.value.presets) ? r.value.presets : [])
          setStarsAt(r.value.starsAsOf)
          if (r.value.failed) setError(t('starsFailed'))
        } else if (refreshStars) setError(t('starsFailed'))
      }, [t])

      const loadSources = useCallback(async ({ quiet } = {}) => {
        const r = await postJson(SOURCES.list, {})
        if (!alive.current) return
        if (r.ok) setSources(r.value.sources || []); else if (!quiet) setError((r.error && r.error.message) || t('errorRpc'))
      }, [t])

      useEffect(() => {
        void loadSources()
        void loadPresets()
      }, [loadPresets, loadSources])

      // A source just added or turned on stays 'pending' until its first load ends; /sources/set answers before
      // that, so poll the list while any enabled source is pending to show its count or its error.
      const pending = Array.isArray(sources) && sources.some((s) => s && s.enabled && s.state === 'pending')
      useEffect(() => {
        if (!pending) return undefined
        const timer = setInterval(() => void loadSources({ quiet: true }), 3000)
        return () => clearInterval(timer)
      }, [pending, loadSources])

      useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [busy, onClose])

      const change = useCallback(async (body, { presetsToo, refresh } = {}) => {
        if (refresh && (typeof body.id !== 'string' || !body.id)) return
        setBusy(true)
        setError(null)
        setConfirm(null)
        const r = await postJson(refresh ? SOURCES.refresh : SOURCES.set, body)
        if (!alive.current) return
        setBusy(false)
        if (!r.ok) { setError((r.error && r.error.message) || t('errorRpc')); return }
        setSources(r.value.sources || [])
        if (presetsToo) void loadPresets()
        // the catalog reload waits for the changed source; refresh the states it leaves behind
        const settled = () => void loadSources({ quiet: true })
        Promise.resolve(onChanged ? onChanged() : undefined).then(settled, settled)
      }, [loadPresets, loadSources, onChanged, t])

      const confirmBox = (s) => {
        if (!confirm || confirm.id !== s.id) return null
        const trust = confirm.action === 'trust'
        return h('div', { className: 'dsh-autofit-box dsh-autofit-box-warn' },
          fmt(t, trust ? 'sourcesTrustConfirm' : 'sourcesRemoveConfirm', { name: sourceName(s) }),
          trust && s.url ? h('div', { className: 'dsh-autofit-src-url' }, s.url) : null,
          h('div', { className: 'dsh-autofit-actions', style: { marginTop: 8 } },
            h('button', { type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', disabled: busy,
              onClick: () => void change(trust ? { id: s.id, trust: 'trusted' } : { remove: s.id }, { presetsToo: !trust }) }, t('sourcesConfirm')),
            h('button', { type: 'button', className: 'dsh-autofit-btn', disabled: busy, onClick: () => setConfirm(null) }, t('sourcesCancel'))))
      }

      const sourceRow = (s) => {
        const [stateKey, tone] = SOURCE_STATE[s.state] || [null, 'neutral']
        const settable = s.trust === 'browse' || s.trust === 'trusted'
        const refreshable = s.enabled && (s.kind === 'user-index' || s.kind === 'host-market' || s.state === 'failed' || s.state === 'stale')
        return h('div', { key: s.id, className: `dsh-autofit-src${s.enabled ? '' : ' is-off'}` },
          h('div', { className: 'dsh-autofit-src-head' },
            h('span', { className: 'dsh-autofit-src-name', title: s.url || s.id }, sourceName(s)),
            h('label', { className: 'dsh-autofit-checkbox' },
              h('input', { type: 'checkbox', checked: !!s.enabled, disabled: busy, onChange: (e) => void change({ id: s.id, enabled: e.target.checked }) }),
              h('span', null, t('sourcesEnabled')))),
          s.url && s.kind === 'host-market' ? h('div', { className: 'dsh-autofit-src-url' }, s.url) : null,
          h('div', { className: 'dsh-autofit-src-meta' },
            h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${tone}` }, stateKey ? t(stateKey) : String(s.state || '—')),
            h('span', { className: 'dsh-autofit-chip' }, SOURCE_KIND[s.kind] ? t(SOURCE_KIND[s.kind]) : String(s.kind || '—')),
            h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${s.trust === 'browse' ? 'warn' : 'neutral'}` }, SOURCE_TRUST[s.trust] ? t(SOURCE_TRUST[s.trust]) : String(s.trust || '—')),
            Number.isFinite(s.count) ? h('span', null, fmt(t, 'sourcesCount', { n: num(s.count) })) : null),
          s.error && (s.state === 'failed' || s.state === 'stale') ? h('div', { className: 'dsh-autofit-src-err' }, s.error.message || s.error.code) : null,
          settable || refreshable || s.kind === 'user-index'
            ? h('div', { className: 'dsh-autofit-actions' },
                refreshable ? h('button', { type: 'button', className: 'dsh-autofit-btn', disabled: busy, onClick: () => void change({ id: s.id }, { refresh: true }) }, t('sourcesRefresh')) : null,
                s.trust === 'browse' ? h('button', { type: 'button', className: 'dsh-autofit-btn', disabled: busy, onClick: () => setConfirm({ id: s.id, action: 'trust' }) }, t('sourcesMarkTrusted')) : null,
                s.trust === 'trusted' ? h('button', { type: 'button', className: 'dsh-autofit-btn', disabled: busy, onClick: () => void change({ id: s.id, trust: 'browse' }) }, t('sourcesMarkBrowse')) : null,
                s.kind === 'user-index' ? h('button', { type: 'button', className: 'dsh-autofit-btn', disabled: busy, onClick: () => setConfirm({ id: s.id, action: 'remove' }) }, t('sourcesRemove')) : null)
            : null,
          confirmBox(s))
      }

      const presetRow = (p) => h('div', { key: p.id, className: 'dsh-autofit-src' },
        h('div', { className: 'dsh-autofit-src-head' },
          p.rank ? h('span', { className: 'dsh-autofit-chip' }, '#' + p.rank + ' · ★ ' + num(p.stars)) : null,
          h('span', { className: 'dsh-autofit-src-name' }, pickText(p.title) || p.id),
          p.alreadyAdded
            ? h('span', { className: 'dsh-autofit-badge dsh-autofit-badge-success' }, t('presetsAdded'))
            : h('button', { type: 'button', className: 'dsh-autofit-btn', disabled: busy, onClick: () => void change({ add: { presetId: p.id } }, { presetsToo: true }) }, t('presetsAdd'))),
        h('div', { className: 'dsh-autofit-src-meta' },
          Number.isFinite(p.entries) ? h('span', null, fmt(t, 'presetsEntries', { n: num(p.entries) }) + ' · ' + p.checkedAt) : null,
          p.license
            ? h('span', { className: 'dsh-autofit-chip' }, fmt(t, 'presetsLicense', { v: p.license }))
            : h('span', { className: 'dsh-autofit-badge dsh-autofit-badge-warn', title: t('presetsLicenseUnknownHint') }, t('presetsLicenseUnknown')),
          p.homepage ? h('a', { href: p.homepage, target: '_blank', rel: 'noreferrer noopener' }, String(p.homepage).replace(/^https?:\/\//, '').replace(/\/$/, '')) : null),
        p.attribution ? h('div', { className: 'dsh-autofit-section-desc' }, h('strong', null, t('presetsAttribution')), ': ', pickText(p.attribution)) : null)

      return h('div', { className: 'dsh-autofit-detail-backdrop', onMouseDown: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('aside', { className: 'dsh-autofit-detail', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('sourcesTitle') },
          h('div', { className: 'dsh-autofit-detail-head' },
            h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { className: 'dsh-autofit-detail-title' }, t('sourcesTitle'))),
            busy ? h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }) : null,
            h('button', { type: 'button', className: 'dsh-autofit-icon-btn', 'aria-label': t('detailClose'), title: t('detailClose'), onClick: onClose }, '×')),
          h('div', { className: 'dsh-autofit-detail-body' },
            h('p', { className: 'dsh-autofit-section-desc' }, t('sourcesHint')),
            error ? h(ErrorBox, { t, message: error }) : null,
            sources
              ? h('div', { className: 'dsh-autofit-src-list' }, sources.map(sourceRow))
              : !error ? h('div', { className: 'dsh-autofit-progress' }, h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }), h('div', { className: 'dsh-autofit-progress-text' }, t('sourcesLoading'))) : null,
            presets && presets.length
              ? h('div', { className: 'dsh-autofit-src-list' },
                  h('h3', { className: 'dsh-autofit-section-title' }, t('presetsTitle')),
                  h('p', { className: 'dsh-autofit-section-desc' }, fmt(t, 'presetsHint', { at: starsAt || '—' })),
                  h('button', { type: 'button', className: 'dsh-autofit-btn', disabled: busy, title: t('starsHint'), onClick: () => void loadPresets(true) }, t('starsRefresh')),
                  presets.map(presetRow))
              : null)))
    }

    /* ------------------------------------------------------------------ background check (badge + section) */

    // Old hosts ignore version. Require evidence from the recorded spec or
    // the manifest they inspected before showing a check for a known version.
    function matchingCheck(value, name, version) {
      if (!value || typeof value.verdict !== 'string' || !value.verdict) return null
      const manifest = value.L1 && value.L1.describe
      if ((value.name && value.name !== name) || (manifest && manifest.name && manifest.name !== name)) return null
      const pinned = /^((?:@[^/]+\/)?[\w.-]+)@(\d+\.\d+\.\d+[\w.+-]*)$/.exec(value.spec)
      if (pinned && (pinned[1] !== name || (version && pinned[2] !== version))) return null
      if (!version) return value
      if ((value.version && value.version !== version) || (manifest && manifest.version && manifest.version !== version)) return null
      const matches = value.version === version || (manifest && manifest.version === version) || value.spec === `${name}@${version}`
      return matches ? value : null
    }

    const pendingChecks = new Map()
    function useBackgroundCheck(name, version) {
      const key = typeof name === 'string' && name ? JSON.stringify({ name, version: version || undefined }) : null
      const [record, setRecord] = useState(null)
      useEffect(() => {
        setRecord(null)
        if (!key) return undefined
        let live = true
        if (!pendingChecks.has(key)) {
          const request = callJson(STATUS_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: key })
          pendingChecks.set(key, request.finally(() => pendingChecks.delete(key)))
        }
        void pendingChecks.get(key).then((r) => {
          if (live && r.ok) setRecord({ key, check: matchingCheck(r.value, name, version) })
        })
        return () => { live = false }
      }, [key])
      // Effects run after paint. Guard the render itself on a subject change.
      return record && record.key === key ? record.check : null
    }

    function AutofitBadge({ t, subject }) {
      const pkg = subject && subject.kind === 'bundle' && subject.pkg && subject.pkg.installed ? subject.pkg : null
      const check = useBackgroundCheck(pkg && pkg.name, pkg && pkg.version)
      if (!check || !check.verdict) return null
      const label = check.verdict === 'pass' ? t('badgePass') : check.verdict === 'fail' ? t('badgeFail') : fmt(t, 'badgeOther', { v: verdictLabel(t, check.verdict) })
      return h(React.Fragment, null, h(StyleTag), h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${toneFor(check.verdict)}`, title: check.at }, label))
    }

    function BackgroundResult({ t, name, version }) {
      const check = useBackgroundCheck(name, version)
      if (!check) return null
      return h('div', { className: 'dsh-autofit-box', style: { marginTop: 8 } },
        h('strong', null, t('backgroundTitle')), ' ', h('span', { className: 'dsh-autofit-section-desc' }, fmt(t, 'backgroundAt', { at: String(check.at || '').replace('T', ' ').slice(0, 16) })),
        h(CheckSummary, { t, result: check }))
    }

    /* ------------------------------------------------------------------ "Install with autofix" jobs + dock */

    const JOB = { start: '/api/autofit/job/start', poll: '/api/autofit/job/poll', cancel: '/api/autofit/job/cancel', list: '/api/autofit/job/list', claim: '/api/autofit/job/claim', installed: '/api/autofit/job/installed' }
    const postJson = (url, body) => callJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })

    /** Module-level store shared by every mounted dock (overlay or inline tab fallback). */
    let dock = { jobs: [], focus: null, open: false, minimized: false, restored: false }
    const dockListeners = new Set()
    const emitDock = () => { for (const l of dockListeners) l() }
    function setDock(patch) { dock = { ...dock, ...patch }; emitDock() }
    function upsertJob(view, append) {
      const jobs = dock.jobs.slice()
      const i = jobs.findIndex((j) => j.id === view.id)
      const prev = i >= 0 ? jobs[i] : { events: [] }
      // A poll answers "events from `since` on" and says where the log now ends (`next`); keep only what is new to us,
      // so overlapping or repeated polls never duplicate lines.
      let events = view.events || prev.events
      if (append) {
        const have = prev.next || 0
        const fresh = view.events || []
        const skip = typeof view.next === 'number' ? Math.max(0, have - (view.next - fresh.length)) : 0
        events = prev.events.concat(fresh.slice(skip))
      }
      const next = { ...prev, ...view, events, next: Math.max(prev.next || 0, view.next || 0) }
      if (i >= 0) jobs[i] = next; else jobs.push(next)
      setDock({ jobs })
      if (prev.status && isBusy(prev) && !isBusy(next)) scheduleSettle(next)
      // The expanded job follows the work: when a queued job starts and the expanded one isn't running, switch to it.
      if (prev.status === 'queued' && next.status === 'running') {
        const cur = dock.jobs.find((j) => j.id === dock.focus)
        if (!cur || !(cur.status === 'running' || cur.status === 'installing')) setDock({ focus: next.id })
      }
      return next
    }

    // Auto-collapse: a job that installed folds away after a moment and the dock moves on to the next one that needs
    // attention; once nothing is running and nothing failed, the dock shrinks to the corner pill. Failures stay open.
    function scheduleSettle(job) {
      setTimeout(() => {
        const cur = dock.jobs.find((j) => j.id === job.id)
        if (!cur || isBusy(cur)) return
        const busy = dock.jobs.filter(isBusy)
        const failed = dock.jobs.filter((j) => j.status === 'failed')
        if (cur.status === 'installed' && dock.focus === cur.id) {
          const next = failed[failed.length - 1] || busy[busy.length - 1]
          setDock({ focus: next ? next.id : null })
        }
        if (!busy.length && !failed.length && !dock.minimized) collapseDock()
      }, 4000)
    }

    function dismissJob(id) {
      const jobs = dock.jobs.filter((j) => j.id !== id)
      setDock({ jobs, focus: dock.focus === id ? null : dock.focus, open: jobs.length ? dock.open : false })
    }
    function useDock() {
      const [, force] = useState(0)
      useEffect(() => { const l = () => force((v) => v + 1); dockListeners.add(l); return () => { dockListeners.delete(l) } }, [])
      return dock
    }

    /** A plugin-manager failure as one line: its code plus the line of the diagnostic (pnpm's output) that says why. */
    function installError(e) {
      if (!e) return null
      if (typeof e === 'string') return e.trim() || null
      const lines = String(e.diagnostic || '').split('\n').map((l) => l.trim()).filter(Boolean)
      const why = lines.find((l) => /ERR_|error/i.test(l)) || lines[lines.length - 1]
      return [e.message || e.code, why].filter(Boolean).join(': ').trim() || null
    }

    const canObserveInstall = (status) => ['installing', 'installed', 'failed', 'cancelled'].includes(status)

    // A lost claim reply may mean another page owns the job or this page's
    // claim succeeded. Neither case permits a local retry or a completion report.
    async function claimInstall(id, target, approved) {
      const r = await postJson(JOB.claim, { id, approved: approved === true })
      const value = r.ok && r.value
      const current = value && value.job
      if (current && current.id === id) {
        if (value.claimed === true && current.status === 'installing' && current.result && current.result.install === target) return true
        if (value.claimed === false && canObserveInstall(current.status)) {
          upsertJob(current, true)
          if (current.status === 'installing') ensurePolling()
          return false
        }
      }
      upsertJob({ id, status: 'failed', events: [{ type: 'claim-failed' }] }, true)
      return false
    }

    const attemptedInstalls = new Set()
    const localInstalls = new Set()
    async function installReady(job, approved) {
      // An agent repair (status `review`) installs only from the user's click on its diff, never from polling.
      const allowed = job.status === 'ready' || (approved === true && job.status === 'review')
      const target = job.result && job.result.install
      if (attemptedInstalls.has(job.id) || !allowed || typeof target !== 'string' || !target.trim()) return
      attemptedInstalls.add(job.id)
      localInstalls.add(job.id)
      upsertJob({ id: job.id, status: 'installing' })
      try {
        if (job.claimable && !(await claimInstall(job.id, target, approved))) return
        await applyJob(job, target)
      } finally { localInstalls.delete(job.id) }
    }

    async function retryJob(job) {
      const last = job.events[job.events.length - 1]
      if (!job.claimable || !last || last.type !== 'claim-failed') {
        return startAutofitJob(job.spec, null, { expand: true, key: job.key, sourceId: job.sourceId, registry: job.registry })
      }
      // A lost reply does not tell us whether a claim reached the Host. On an explicit
      // retry, recover this job only. Never start a second trial or replay a completed install.
      const r = await postJson(JOB.poll, { id: job.id, since: job.next || 0 })
      if (!dock.jobs.includes(job)) return
      if (!r.ok) {
        if (r.error && r.error.code === 'autofit/no-job') upsertJob({ id: job.id, status: 'failed', events: [{ type: 'job-lost' }] }, true)
        return
      }
      const current = r.value
      if (!current || current.id !== job.id) return
      if (current.status === 'ready' || current.status === 'review') {
        if (current.claimable !== true || !current.result || !job.result || current.result.install !== job.result.install) return
        attemptedInstalls.delete(job.id)
      } else if (!canObserveInstall(current.status)) return
      const next = upsertJob(current, true)
      if (next.status === 'ready') await installReady(next)
      else if (next.status === 'installing') ensurePolling()
    }

    async function cancelJob(id) {
      const r = await postJson(JOB.cancel, { id })
      if (!r.ok || !r.value || r.value.id !== id) return
      const next = upsertJob(r.value, true)
      if (next.status === 'installing') ensurePolling()
    }

    async function applyJob(job, target) {
      const manager = pluginManagerRemote
      let application = null
      let error = null
      try {
        if (!manager || typeof manager.installBundle !== 'function') throw new Error('DSH plugin manager is not available on this page')
        const r = await installBundleCompat(manager, target)
        const v = r.value
        if (r.ok && savedApplication(v.application)) application = v.application
        else {
          const reason = installError(r.error) || installError(v && v.error)
          const outcome = v && v.application === 'cancelled' ? 'install cancelled' : 'install failed'
          error = reason ? `${outcome}: ${reason}` : outcome
        }
      } catch (e) { error = installError(e) || 'install failed' }
      const res = await postJson(JOB.installed, { id: job.id, application, error })
      const status = error ? 'failed' : 'installed'
      if (res.ok && res.value && res.value.id === job.id && res.value.status === status) upsertJob(res.value, true)
      else upsertJob({ id: job.id, status, installed: { application, error }, events: [{ type: 'installed', application, error }] }, true)
    }

    let pollTimer = null
    function ensurePolling() {
      if (pollTimer) return
      let inFlight = false
      pollTimer = setInterval(async () => {
        if (inFlight) return  // a trial can keep the host slow; never let two ticks overlap
        inFlight = true
        try { await pollOnce() } finally { inFlight = false }
      }, 1500)
      async function pollOnce() {
        const live = dock.jobs.filter((j) => (j.status === 'queued' || j.status === 'running' ||
          (j.status === 'installing' && !localInstalls.has(j.id))) && !String(j.id).startsWith('pending-'))
        for (const j of live) {
          const r = await postJson(JOB.poll, { id: j.id, since: j.next || 0 })
          if (r.ok) {
            if (!r.value || r.value.id !== j.id || !dock.jobs.includes(j)) continue
            if (j.status === 'installing' && !canObserveInstall(r.value.status)) continue
            const v = upsertJob(r.value, true)
            if (v.status === 'ready') void installReady(v)
          } else if (r.error && r.error.code === 'autofit/no-job' && dock.jobs.includes(j)) {
            upsertJob({ id: j.id, status: 'failed', events: [{ type: 'job-lost' }] }, true)
          }
        }
        for (const j of dock.jobs) if (j.status === 'ready') void installReady(j)
        if (!dock.jobs.some(isBusy)) { clearInterval(pollTimer); pollTimer = null }
      }
    }

    // Motion is driven with the Web Animations API, not CSS keyframes: it runs wherever the element exists and does
    // not depend on the injected stylesheet. With "reduce motion" (Windows: Settings > Accessibility > Animation
    // effects off) nothing travels: the pill fades in and glows instead, so the hand-off is still visible.
    const reduceMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } }
    const canAnimate = (el) => !!(el && typeof el.animate === 'function')
    const rectOf = (el) => { try { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } } catch { return null } }
    const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

    function whenPresent(selector, cb, tries = 40) {
      const el = document.querySelector(selector)
      if (el) { cb(el); return }
      if (tries > 0) requestAnimationFrame(() => whenPresent(selector, cb, tries - 1))
    }

    function pulsePill(pill) {
      if (!canAnimate(pill)) return
      if (reduceMotion()) {
        pill.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' })
        pill.animate([{ boxShadow: '0 0 0 0 rgba(47,111,228,0)' }, { boxShadow: '0 0 0 6px rgba(47,111,228,.35)' }, { boxShadow: '0 0 0 0 rgba(47,111,228,0)' }], { duration: 700, iterations: 2 })
        return
      }
      pill.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(.96)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' })
    }

    /** A dot leaves the button that was clicked and lands on the corner pill, which then bounces. */
    function flyToPill(from) {
      whenPresent('.dsh-autofit-pill', (pill) => {
        const to = rectOf(pill)
        if (!from || !to || reduceMotion() || typeof document.body.animate !== 'function') { pulsePill(pill); return }
        const a = centre(from)
        const b = centre(to)
        const dot = document.createElement('div')
        dot.className = 'dsh-autofit-flight'
        dot.setAttribute('aria-hidden', 'true')
        Object.assign(dot.style, { position: 'fixed', left: `${a.x - 9}px`, top: `${a.y - 9}px`, width: '18px', height: '18px', borderRadius: '50%',
          background: 'var(--dsw-alias-label-link, #2f6fe4)', boxShadow: '0 4px 14px rgba(47,111,228,.45)', zIndex: '2147483001', pointerEvents: 'none' })
        document.body.appendChild(dot)
        const dx = b.x - a.x
        const dy = b.y - a.y
        const lift = Math.min(160, Math.abs(dx) * 0.25 + 60)
        const anim = dot.animate([
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: `translate(${dx * 0.45}px, ${dy * 0.45 - lift}px) scale(1.15)`, opacity: 1, offset: 0.45 },
          { transform: `translate(${dx}px, ${dy}px) scale(.55)`, opacity: 0.9 },
        ], { duration: 620, easing: 'cubic-bezier(.3,.7,.4,1)' })
        let fired = false
        const done = () => { if (fired) return; fired = true; dot.remove(); const p2 = document.querySelector('.dsh-autofit-pill'); if (p2) pulsePill(p2) }
        anim.onfinish = done
        anim.oncancel = done
        setTimeout(done, 1200)
      })
    }

    /** Fold the open dock into the pill: shrink toward the corner, then switch state. */
    function collapseDock() {
      const el = document.querySelector('.dsh-autofit-dock')
      if (!canAnimate(el) || el.style.position !== 'fixed') { setDock({ minimized: true }); return }
      const anim = reduceMotion()
        ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' })
        : el.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.35)', opacity: 0 }], { duration: 220, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' })
      let fired = false
      const done = () => { if (fired) return; fired = true; setDock({ minimized: true }); whenPresent('.dsh-autofit-pill', pulsePill) }
      anim.onfinish = done
      setTimeout(done, 400)
    }

    /** Start a job. From the catalog, detail or dialog the job lands in the corner pill (`pop` animates it);
     *  the dock's own retry/approve buttons pass { expand: true } and keep the dock open. */
    async function startAutofitJob(spec, allowBuilds, opts) {
      const expand = !!(opts && opts.expand)
      // The pill appears at the click, before the host answers: a placeholder row stands in until the job id arrives.
      const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      // A job from a catalog card names its item and source; the Host refuses browse-only sources (trust gate).
      const origin = { key: (opts && opts.key) || null, sourceId: (opts && opts.sourceId) || null, registry: (opts && opts.registry) || null }
      upsertJob({ id: tempId, spec, ...origin, status: 'queued', events: [] })
      setDock({ open: true, minimized: !expand, pop: expand ? dock.pop : Date.now() })
      if (!expand) flyToPill(opts && opts.from)
      const r = await postJson(JOB.start, { spec, allowBuilds: allowBuilds || [], ...(origin.sourceId ? origin : {}) })
      setDock({ jobs: dock.jobs.filter((j) => j.id !== tempId), focus: dock.focus === tempId ? null : dock.focus })
      if (!r.ok) { upsertJob({ id: `error-${Date.now()}`, spec, ...origin, status: 'failed', events: [{ type: 'done', outcome: 'error', reason: (r.error && r.error.message) || 'request failed' }] }); return }
      upsertJob(r.value)
      // Don't take the stage from a job that is running right now; the new one queues behind it, folded.
      const cur = dock.jobs.find((j) => j.id === dock.focus)
      if (!cur || !(cur.status === 'running' || cur.status === 'installing')) setDock({ focus: r.value.id })
      ensurePolling()
    }

    async function restoreJobs() {
      if (dock.restored) return
      dock.restored = true
      const r = await postJson(JOB.list, {})
      if (!r.ok || !Array.isArray(r.value)) return
      for (const v of r.value) upsertJob(v)
      const live = r.value.filter((v) => isBusy(v) || v.status === 'review')
      if (live.length) { setDock({ open: true, minimized: true, focus: live[live.length - 1].id }); ensurePolling() }
    }

    function eventLine(t, e) {
      switch (e.type) {
        case 'stage':
          if (e.stage === 'trial') return { icon: '◌', text: t('dockStageTrial') }
          if (e.stage === 'unpack') return { icon: '⇣', text: t('dockStageUnpack') }
          if (e.stage === 'rules') return { icon: '⚙', text: fmt(t, 'dockStageRules', { n: e.round }), detail: (e.changes || []).map((c) => `${c.rule} · ${c.file} — ${c.detail}`).join('\n') }
          if (e.stage === 'agent') return { icon: '✦', text: fmt(t, 'dockStageAgent', { model: e.model || '' }) }
          return null
        case 'trial':
          if (e.stage === 'original') return { icon: e.verdict === 'pass' ? '✓' : '✗', text: fmt(t, 'dockTrialOriginal', { v: verdictLabel(t, e.verdict) }), detail: (e.codes || []).join(', ') }
          if (e.stage && e.stage.startsWith('rules')) return { icon: e.verdict === 'pass' ? '✓' : '✗', text: fmt(t, 'dockTrialRules', { v: verdictLabel(t, e.verdict) }), detail: (e.codes || []).join(', ') }
          return { icon: e.verdict === 'pass' ? '✓' : '✗', text: fmt(t, 'dockAgentTrial', { v: verdictLabel(t, e.verdict) }), detail: (e.codes || []).join(', ') }
        case 'trial-start': return { icon: '◌', text: t('dockAgentTrialStart') }
        case 'job-lost': return { icon: '✗', text: t('dockFailed') }
        case 'claim-failed': return { icon: '✗', text: t('installUnconfirmed') }
        case 'trial-refused': return { icon: '!', text: fmt(t, 'dockTrialRefused', { why: (e.reasons || []).join('; ') }) }
        case 'say': return { icon: '›', text: e.text, agent: true }
        case 'think': return null
        case 'tool': return e.name === 'run_trial' ? null : { icon: '·', text: `${e.name} ${e.args || ''}`, dim: true }
        case 'tool-result': return e.ok ? null : { icon: '!', text: `${e.name}: ${e.text}`, dim: true }
        case 'done':
          if (e.outcome === 'pass') return { icon: '✓', text: t('dockPass') }
          if (e.outcome === 'fixed' && e.review) return { icon: '⚠', text: fmt(t, 'dockFixedReview', { n: e.lines == null ? '?' : e.lines }) }
          if (e.outcome === 'fixed') return { icon: '✓', text: fmt(t, 'dockFixed', { by: e.by === 'agent' ? t('dockByAgent') : t('dockByRules') }) }
          if (e.outcome === 'not-repairable') return { icon: '✗', text: t('dockNotRepairable') }
          if (e.outcome === 'needs-approval') return { icon: '⚠', text: fmt(t, 'dockApproval', { why: (e.needsApproval || []).map((a) => `${a.why} (${(a.packages || []).join(', ')})`).join('; ') }) }
          return { icon: '✗', text: fmt(t, 'dockUnfixed', { reason: e.reason || (e.unresolved || []).map((u) => u.hint).join('; ') || e.outcome }) }
        case 'installed':
          if (e.error) return { icon: '✗', text: `${t('installFailed')}: ${e.error}` }
          if (e.application === 'applied') return { icon: '✓', text: t('dockInstalled') }
          if (e.application === 'restart-required') return { icon: '⚠', text: t('restartRequired') }
          if (e.application === 'overridden') return { icon: '⚠', text: t('overridden') }
          return { icon: '✗', text: t('installFailed') }
        default: return null
      }
    }

    function displayStatus(job) {
      if (job.status !== 'installed') return job.status
      const value = job.installed
      return value && !value.error && savedApplication(value.application) ? value.application : 'failed'
    }

    function statusText(t, job) {
      const status = displayStatus(job)
      return { queued: t('dockQueued'), running: t('dockRunning'), ready: t('dockInstalling'), review: t('dockReview'), installing: t('dockInstalling'), applied: t('dockInstalled'), 'restart-required': t('dockRestart'), overridden: t('dockOverridden'), failed: t('dockFailed'), cancelled: t('dockCancelled') }[status] || status
    }

    const isBusy = (j) => j.status === 'queued' || j.status === 'running' || j.status === 'ready' || j.status === 'installing'
    const shortName = (spec) => String(spec).split('/').pop().slice(0, 40)

    // One dock per page. Several components may want to show it (the shell overlay on every host that has one, the
    // Autofit tab inline on hosts that don't); the first claimant owns it, and an overlay always wins over inline.
    let dockOwner = null
    function claimDock(me, inline) {
      if (!dockOwner || (dockOwner.inline && !inline)) { dockOwner = { me, inline }; emitDock() }
    }
    function releaseDock(me) { if (dockOwner && dockOwner.me === me) { dockOwner = null; emitDock() } }

    const DOCK_IDLE_MS = 5000

    function AutofitDock({ t, inline }) {
      const d = useDock()
      const me = useRef({}).current
      const logRef = useRef(null)
      // Idle collapse: once expanded, the dock folds back into the pill after 5 s without the pointer over it or any
      // input inside it. Hovering, scrolling the log, clicking or typing in it keeps it open.
      const lastTouch = useRef(Date.now())
      const hovering = useRef(false)
      const touch = () => { lastTouch.current = Date.now() }
      const expanded = d.open && !d.minimized && !inline
      const dockRef = useRef(null)
      // Grow out of the corner when the dock opens.
      useEffect(() => {
        const el = dockRef.current
        if (!expanded || !canAnimate(el)) return
        if (reduceMotion()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
        else el.animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.02)', opacity: 1, offset: 0.7 }, { transform: 'scale(1)', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.2,.8,.3,1)' })
      }, [expanded])
      useEffect(() => {
        if (!expanded) return undefined
        lastTouch.current = Date.now()
        const timer = setInterval(() => {
          if (!hovering.current && Date.now() - lastTouch.current >= DOCK_IDLE_MS) collapseDock()
        }, 500)
        return () => clearInterval(timer)
      }, [expanded])
      useEffect(() => { claimDock(me, !!inline); void restoreJobs(); return () => releaseDock(me) }, [])
      // Owner may have gone away (tab closed while the overlay never existed): reclaim on the next render.
      useEffect(() => { if (!dockOwner) claimDock(me, !!inline) })
      const focus = d.jobs.find((j) => j.id === d.focus) || null
      // Follow the newest line, and land there again whenever the dock reopens: a review's diff is the log's last block.
      useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight }, [focus && focus.events && focus.events.length, d.focus, expanded, focus && focus.status])
      if (!dockOwner || dockOwner.me !== me) return null
      if (!d.open || !d.jobs.length) return null
      const base = inline ? { position: 'relative' } : { position: 'fixed', right: 16, bottom: 16, zIndex: 2147483000 }
      const busyN = d.jobs.filter(isBusy).length
      const statuses = d.jobs.map(displayStatus)
      const count = (status) => statuses.filter((s) => s === status).length
      const badN = count('failed')
      const summary = [
        [busyN, 'dockCountBusy'], [count('review'), 'dockCountReview'], [count('applied'), 'dockCountInstalled'],
        [count('restart-required'), 'dockCountRestart'], [count('overridden'), 'dockCountOverridden'], [badN, 'dockCountFailed'],
      ].filter(([n]) => n).map(([n, key]) => fmt(t, key, { n })).join(' · ')
      if (d.minimized) {
        const one = d.jobs.length === 1 ? d.jobs[0] : null
        return h('button', { type: 'button', className: `dsh-autofit-pill${badN && !busyN ? ' is-alert' : ''}`, style: base, title: t('dockExpand'), onClick: () => setDock({ minimized: false }) },
          h(ShieldCheckIcon, { size: 16 }), busyN ? h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }) : null,
          h('span', null, one ? `${statusText(t, one)} · ${shortName(one.spec)}` : summary))
      }
      return h('div', { className: 'dsh-autofit-dock', style: base, role: 'dialog', 'aria-label': t('dockTitle'), ref: dockRef,
        onMouseEnter: () => { hovering.current = true; touch() }, onMouseLeave: () => { hovering.current = false; touch() },
        onPointerDown: touch, onKeyDown: touch, onWheel: touch, onFocus: touch },
        h('div', { className: 'dsh-autofit-dock-head' },
          h(ShieldCheckIcon, { size: 16 }),
          h('div', { className: 'dsh-autofit-dock-title' }, h('strong', null, t('dockTitle')), h('code', null, summary)),
          h('button', { type: 'button', className: 'dsh-autofit-icon-btn', title: t('dockMinimize'), 'aria-label': t('dockMinimize'), onClick: () => collapseDock() }, '–'),
          h('button', { type: 'button', className: 'dsh-autofit-icon-btn', title: t('dockClose'), 'aria-label': t('dockClose'), onClick: () => (busyN ? collapseDock() : setDock({ open: false })) }, '×')),
        h('div', { className: 'dsh-autofit-dock-jobs' },
          d.jobs.map((job) => h(DockJob, { key: job.id, t, job, open: job.id === d.focus, logRef: job.id === d.focus ? logRef : null }))))
    }

    /** The agent's edits, as a unified diff with added and removed lines coloured. */
    function DiffView({ t, diff }) {
      return h('div', { className: 'dsh-autofit-dock-review' },
        h('div', { className: 'dsh-autofit-dock-detail' }, t('dockReviewHint')),
        h('pre', { className: 'dsh-autofit-diff' }, String(diff || '').split('\n').map((l, i) =>
          h('span', { key: i, className: l.startsWith('@@') ? 'is-hunk' : l.startsWith('+') && !l.startsWith('+++') ? 'is-add' : l.startsWith('-') && !l.startsWith('---') ? 'is-del' : null }, l + '\n'))))
    }

    function DockJob({ t, job, open, logRef }) {
      const busy = isBusy(job)
      const status = displayStatus(job)
      const tone = status === 'applied' ? 'success' : status === 'failed' ? 'error' : status === 'cancelled' ? 'neutral' : 'warn'
      const row = h('button', { type: 'button', className: `dsh-autofit-job-row${open ? ' is-open' : ''}`, 'aria-expanded': open,
        onClick: () => setDock({ focus: open ? null : job.id }) },
        busy ? h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }) : h('span', { className: 'dsh-autofit-dock-icon' }, status === 'applied' ? '✓' : status === 'failed' ? '✗' : status === 'cancelled' ? '–' : '⚠'),
        h('span', { className: 'dsh-autofit-job-name', title: String(job.spec) }, shortName(job.spec)),
        h('span', { className: `dsh-autofit-badge dsh-autofit-badge-${tone}` }, statusText(t, job)),
        h('span', { className: 'dsh-autofit-job-chev', 'aria-hidden': 'true' }, open ? '▾' : '▸'))
      if (!open) return h('div', { className: 'dsh-autofit-job' }, row)
      const lines = (job.events || []).map((e) => eventLine(t, e)).filter(Boolean)
      const lastDone = [...(job.events || [])].reverse().find((e) => e.type === 'done')
      const approval = lastDone && lastDone.outcome === 'needs-approval' ? (lastDone.needsApproval || []).find((a) => a.kind === 'allow-builds') : null
      const review = job.status === 'review' && job.result
      return h('div', { className: 'dsh-autofit-job is-open' }, row,
        h('div', { className: 'dsh-autofit-dock-log', ref: logRef },
          lines.map((l, i) => h('div', { key: i, className: `dsh-autofit-dock-line${l.dim ? ' is-dim' : ''}${l.agent ? ' is-agent' : ''}` },
            h('span', { className: 'dsh-autofit-dock-icon' }, l.icon), h('span', null, l.text, l.detail ? h('span', { className: 'dsh-autofit-dock-detail' }, l.detail) : null))),
          busy ? h('div', { className: 'dsh-autofit-dock-line is-dim' }, h('span', { className: 'dsh-autofit-spinner', 'aria-hidden': 'true' }), h('span', null, statusText(t, job))) : null,
          review ? h(DiffView, { t, diff: job.result.diff }) : null),
        h('div', { className: 'dsh-autofit-dock-foot' },
          h('span', { style: { flex: 1 } }),
          job.status === 'queued' || job.status === 'running'
            ? h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => void cancelJob(job.id) }, t('dockCancel')) : null,
          approval ? h('button', { type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', onClick: () => void startAutofitJob(job.spec, approval.packages, { expand: true, key: job.key, sourceId: job.sourceId, registry: job.registry }) }, t('dockApprove')) : null,
          review ? h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => void cancelJob(job.id) }, t('dockDecline')) : null,
          review ? h('button', { type: 'button', className: 'dsh-autofit-btn dsh-autofit-btn-primary', onClick: () => void installReady(job, true) }, t('dockInstallReviewed')) : null,
          !busy && !approval && !review && job.status !== 'installed' ? h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => void retryJob(job) }, t('dockRetry')) : null,
          !busy ? h('button', { type: 'button', className: 'dsh-autofit-btn', onClick: () => dismissJob(job.id) }, t('dockDismiss')) : null))
    }

    /* ------------------------------------------------------------------ plugin */

    return {
      inject: ['slots', 'locale', 'connection', 'remote'],
      apply(ctx) {
        pluginCtx = ctx
        // Optional dependency: a hard inject would keep the whole client inactive on hosts without a plugin
        // manager (DSH 0.1.5); a nested inject activates only when the namespace exists.
        const managers = new Map()
        const selectManager = () => {
          pluginManagerRemote = managers.get('remote:pluginManager') || managers.get('remote.pluginManager') || null
        }
        for (const token of ['remote.pluginManager', 'remote:pluginManager']) {
          ctx.inject([token], (sub) => {
            const manager = sub.remote.pluginManager
            managers.set(token, manager)
            selectManager()
            sub.effect(() => () => {
              if (managers.get(token) === manager) managers.delete(token)
              selectManager()
            }, 'dsh-autofit: plugin manager remote')
          })
        }
        ctx.effect(() => ctx.locale.register(LOCALE_NS, DICTIONARY), 'dsh-autofit: locale dictionary')

        ctx.slots.inject('plugins.add.actions', () =>
          ctx.slots.register(
            {
              name: 'plugins.add.actions',
              id: 'dsh-autofit-install',
              order: 100,
              locale: LOCALE_NS,
            },
            AutofitAddMenuItem,
          ),
        )

        ctx.slots.inject('plugins.detail.section', () =>
          ctx.slots.register(
            {
              name: 'plugins.detail.section',
              id: 'dsh-autofit-check',
              order: 100,
              locale: LOCALE_NS,
            },
            AutofitDetailSection,
          ),
        )

        const tt = ctx.locale.bind(LOCALE_NS)

        // The bundle's own page (Plugins → Autofit Installer): the only Plugins-page entry DSH 0.1.7–0.2.0 offer,
        // since plugins.tab and plugins.add.actions arrive in 0.2.1.
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register({ name: 'plugins.bundle.config', key: 'dsh-autofit', locale: LOCALE_NS },
            ({ t, view }) => (view === 'summary' ? null : h(AutofitTab, { t, ctx: pluginCtx }))),
        )

        ctx.slots.inject('plugins.tab', () =>
          ctx.slots.register({ name: 'plugins.tab', id: 'dsh-autofit', label: () => tt('tabLabel'), order: 200, locale: LOCALE_NS }, AutofitTab),
        )

        // DSH 0.1.5–0.2.0 have no Plugins-page tabs; their plugin UI lives under Settings → Plugins.
        ctx.slots.inject('settings.plugins.tab', () =>
          ctx.slots.register({ name: 'settings.plugins.tab', id: 'dsh-autofit', label: () => tt('tabLabel'), order: 200, locale: LOCALE_NS }, AutofitTab),
        )

        ctx.slots.inject('plugins.detail.badge', () =>
          ctx.slots.register({ name: 'plugins.detail.badge', id: 'dsh-autofit-badge', order: 100, locale: LOCALE_NS }, AutofitBadge),
        )

        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'dsh-autofit.dialog',
              order: 100,
              locale: LOCALE_NS,
            },
            AutofitOverlayHost,
          ),
        )
      },
    }
  },
})
