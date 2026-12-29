# 在 DSH Go 检查 Autofit

打开「设置 → 插件」，先核对顶部的安装目标。插件和后台记录属于当前 DSH 主机及其配置。切换主机后，请重新核对安装和启用情况。

## 查看安装后的状态

1. 在目标主机启用 Autofit。若管理器要求重启，请先留意当前任务，再选择合适的时间。
2. 从「全部功能 → 插件」或对话详情的「插件」页签打开 **Autofit 安装检查**。找不到时可先检查插件详情里的「原生界面」和对应位置开关。
3. 面板列出 DSH、Node、运行平台和匹配当前配置的后台 L1 检查数量，区分试装成功、版本冲突及其他结果。没有记录表示暂时没有匹配的数据，启动时已存在的依赖通常只建立基线。
4. L1 只验证安装。宿主启动、网页挂载及原生交互仍需分别检查。需要完整试装时，在目标主机使用 DSH Web 或命令行。

面板只读，不触发下载、试装或更新，不读取聊天、草稿或剪贴板，不展示插件名称、安装地址、路径或日志。原有后台 L1 和用户主动发起的试装仍可能下载软件包。用 `DSH_AUTOFIT_BACKGROUND=off` 启动宿主可关闭自动补测。

## 连接方式

| 连接方式 | 安装和使用 |
|---|---|
| 本机引擎 | 本机 DSH 运行插件。原生界面依赖兼容桥接。根据实际 Node、架构和包管理器判断能否试装，手机系统版本无法代替引擎平台。 |
| SSH | 在远端主机的实际 DSH 配置中安装。只有远端提供兼容桥接时才能使用原生面板。手机不会自动上传本地压缩包。 |
| DSHarness Remote | App 只能开关已装插件，不提供直接安装、卸载、内置网页版或原生面板。请到对应主机操作。 |

[DSH Go 市场](https://github.com/ccch1mneyyy/dsh-go-market) 属于 [ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)。该项目的 [插件指南](https://github.com/ccch1mneyyy/dsh-Go/blob/main/docs/guide/zh/08-plugins.md) 说明 Android 本机引擎支持从「已安装 → 从本地导入」选择 `.tgz`。需确认来源且不能覆盖同名包。iOS 没有此入口。其他平台和 [xian-Prototype/DSH-Go](https://github.com/xian-Prototype/DSH-Go/blob/main/docs/guide/zh/08-plugins.md) 的安装途径以实际应用为准。

两份指南都提示，更新可能先移除旧版本。请事先保留可恢复的可信版本和配置。安全模式下不能安装或卸载。

## 协议和验证边界

采用两套 SDK 共有的 v1 `dshGo.contributes.panels`，通过可选的 `ctx.inject(['dshGo'], ...)` 注册动态面板。无桥接时，普通 DSH Web 不依赖这个服务。静态提示随包保存在 `lib/targets/go-status.json`。设备只支持基础组件时可降级到纯文本。

- [ccch1mneyyy 的插槽协议](https://github.com/ccch1mneyyy/dsh-Go/blob/main/docs/plugins/slots.md) 与 [SDK](https://github.com/ccch1mneyyy/dsh-Go/blob/main/sdk/plugin-kit/README.md)
- [xian-Prototype 的插槽协议](https://github.com/xian-Prototype/DSH-Go/blob/main/docs/plugins/slots.md) 与 [SDK](https://github.com/xian-Prototype/DSH-Go/blob/main/sdk/plugin-kit/README.md)

在仓库执行 `node --test test/target-go.test.mjs` 可离线验证模拟桥接挂载与释放、计数、隐私边界及降级。本轮另用这两套 SDK 的 JSON Schema 分别校验了清单、静态提示及三种动态视图。未在真机或远程主机上实测。

对第三方包，`goTargets` 只检查组合包声明与常见 v1 插槽。`declared` 表示发现原生声明，`conditional` 表示需要核实环境。无清单的工具卡、较新协议与自定义桥接仍需另外检查。这些结果不能证明真机运行、市场审核通过或已经上架。
