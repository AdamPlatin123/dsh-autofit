# 通过 Autofit 试装市场插件

在 DSH 插件页选择 **Autofit → 来源**。先核对市场地址，添加后可只浏览。确认信任时，先选中对应来源，再核对安装目标和版本。选中来源没有兼容版本时按钮会停用。市场页面也可以通过[安装按钮](market-button.md)交接一个精确版本的请求。网站维护者需要主动接入。

## 官方市场与当前安装

- 对接 [DSH 官方市场](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/user/guide/plugin-market.zh.md)的索引服务，读取宿主提供的索引、搜索结果与安装目标。支持宿主已经配置的 Git 索引。宿主负责网络和凭据，Autofit 不把原生搜索结果另存为公共目录。Autofit 不替换原生「发现」页的安装操作。
- 已安装插件的详情里可选择 **Autofit 检查**。先核对包名、版本、配置和宿主条目状态。若运行时没有提供插件版本，显示匹配的活动条目数，并将 `runtimeVersion` 保留为 `null`。升级后可能需要重启，网页挂载和插件功能需另行验证。确认来源、同一版本和清单指纹后才给出另一次试装的入口。无法复现的来源只报告能确认的信息。
- [Radar](https://github.com/AdamPlatin123/dsh-plugin-radar) 的日期和历史检测用于发现问题。本机启用状态、临时配置试装、其他设备的结论各自独立。不会把本地检查自动回传给 Radar。
- 运行 `npm pack --ignore-scripts` 后，使用 `node scripts/check-market.mjs <生成的.tgz>` 核对包内入口、补丁、图标、双语详情、宿主范围和官方安装目标。脚本需本机安装带市场读取器的 DSH。测试索引只用于本机，不会推送给[官方生成器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/apps/plugin-market-generator/README.zh.md)。

## 预设市场前十

2026-12-29（北京时间）的[仓库星数快照](../lib/sources/market-stars.json)包含 22 个可计星的预设仓库。按独立目录上游统计，共用上游的客户端不重复计入。例如 [dsh-market](https://github.com/dsh-market/dsh-market) 共用 awesome 数据源。未计入没有可核实仓库的目录，也未把检测报告当成独立市场。榜单覆盖已接入的候选集。

| # | 仓库 | 星数 | presetId | 读取范围 |
|---:|---|---:|---|---|
| 1 | [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) | 27,227 | `awesome-plugins` | 全量目录，另有内置 format 1 索引 |
| 2 | [dsh-plugin-hub](https://github.com/dshplugin/dsh-plugin-hub) | 622 | `hub-catalog` | 中文目录数组 |
| 3 | [dsh-plugin-shop](https://github.com/LivXue/dsh-plugin-shop) | 615 | `shop-pointer` | 指针和经校验的数据文件 |
| 4 | [awesome-dsh-plugin-pro](https://github.com/bruc3van/awesome-dsh-plugin-pro) | 550 | `bruc3van` | format 1 |
| 5 | [dsh-plugin-index](https://github.com/polang233/dsh-plugin-index) | 478 | `dshopen` | format 1 |
| 6 | [1024Store](https://github.com/imsai-sh/awesome-deepseek-harness-plugins) | 441 | `store1024-registry` | 公开快照至多 500 项 |
| 7 | [dshfind](https://github.com/hikariming/dshfind) | 432 | `dshfind` | format 1 |
| 8 | [dsh-go-market](https://github.com/ccch1mneyyy/dsh-go-market) | 374 | `ccch1mneyyy` | format 1，保留显式公共 npm 来源 |
| 9 | [dsh-market](https://github.com/2BingLing/dsh-market) | 242 | `bingling-market` | 精简目录 |
| 10 | [DSH-Plugins-Marketplace](https://github.com/bradeGithub/DSH-Plugins-Marketplace) | 212 | `brade-registry` | 仅接受有对应扫描记录和 npm 版本证据的插件 |

本地用小样本核对新增市场，PR 的 Market watch 任务读取完整的公开索引。显式公共 npm 源只在用户选定可信条目后查询版本元数据。包名、版本、归档地址或原生市场安装目标不一致都会停止。当前不支持第三方私有 registry 和通过公共归档修复原包。可读条目数、宿主允许的版本数、逐包实装通过数是三个不同的指标。星数不参与信任或安装判断。

BingLing 目录中，Web 与 Desktop 重复提供相同的安装目标时只保留一条。GitHub 发布包须与所列仓库、包名和版本匹配。试装时核对含版本归档的实际清单。Shop 直接目录、指针和旧缓存都遵循已知宿主的版本限制。只有明确来自 `engines` 的版本范围才用于判断宿主兼容性。

## 动态更新

- 打开来源列表直接读快照。主动刷新星数才请求 GitHub 的公开仓库元数据，最多三个并发，成功后缓存 24 小时。有仓库请求失败则保留完整的上次排名。只拉取已启用的插件目录，可以单独刷新一个来源。
- [Market watch](../.github/workflows/market-watch.yml) 在本仓索引相关 PR 上进行只读核验，默认分支启用后每天 UTC 03:37 重算预设排名，最多同时解析两个市场，用 ETag 和名称、版本摘要发现变化。Actions 摘要显示条目数、新增或更新目标示例、跳过原因和失败原因。缺少排名、读取失败、可读条目清零，或相对上次成功记录减少至少 20 条且降幅达到三分之一，都会使巡检失败并保留受影响来源的基线。首次比较使用[已核验的计数](../scripts/market-baseline.json)，读取器变化后重新解析完整索引。临时跌出前十的预设会保留最近一次成功记录，仓库、目录地址或格式改变时重新建立基线。PR 只读历史数据。巡检不执行插件、不写仓库，也不会自动安装、升级或授予信任。
- 可运行 `node scripts/monitor-markets.mjs --stars-only` 单独取星数，或 `node scripts/monitor-markets.mjs --cache /tmp/autofit-market-watch.json` 执行完整巡检。后者可能下载多个大型目录。新市场先核对来源和授权，加入预设与最小测试样本后参与排名。
