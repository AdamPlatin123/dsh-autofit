# dsh-autofit

DSH 插件适配工具。升级前可以离线对比声明，安装前可以在临时配置中试装。能定位的错误会在副本中修复并复测。

[版本覆盖、证据与验证方法](docs/compatibility.md) · [逐标签记录](lib/contracts.json)

**当前源码为 0.6.0-rc.3 候选版**。直接从 npm 安装得到的是已发布版本。本文的跨版本预检、官方市场联动增强、安装后现场检查和 DSH Go 面板需使用候选包。组合包声明的 DSH 下限为 `0.1.5-0`，具体入口依赖宿主能力。更早版本仍可用离线命令分析。

[官方市场与前十个社区来源](docs/markets.md) · [网站接入「用 Autofit 安装」](docs/market-button.md) · [DSH Go](docs/DSH-Go.md)

### 与插件雷达配合使用

先在 [DSH Plugin Radar](https://adamplatin123.github.io/dsh-plugin-radar/) 查看插件的历史运行记录，再用 Autofit 对目标版本做本机检查。目录中显示的[雷达判定](https://github.com/AdamPlatin123/dsh-plugin-radar/blob/main/docs/api.md)带数据日期。已安装详情另外显示当前配置、宿主版本和活动条目数。升级后旧进程可能仍在运行，不能用活动条目数确认实际加载版本。检查不会向 Radar 上传本机记录。

### 功能

- **DSH 组合包（插件页内）**：
  - 「添加插件」菜单 →「Install with Autofit…」：任意来源（npm、git、tarball、本地路径）输入后点「Install with autofix」即可。右下角弹出小窗，先试装。通过后才提供安装，适合修复的失败会进入规则或 agent 修复（只有 npm 包和本地文件能修复；git、GitHub、远程 tarball 只做试装，见下文「信任模型」）；小窗可以最小化成角落里的胶囊，也可以关掉，任务在后台继续跑；
  - 「Autofit」标签页：awesome 索引、DSH 插件市场里配置的索引、你添加的索引等多个来源合并成的插件目录，叠加雷达判定，兼容且来源可信的条目可发起试装（见下文「插件来源」）；
  - 插件详情页：「Autofit check」区块 + 标题旁标签；可直接读取当前宿主激活情况。运行期间发现受支持的包新增或实际版本变化时，排队补做安装检查。
- **`dsh-autofit/compat`** 提供单包和整套 profile 的离线版本预检。
- **`dsh-autofit/probe`**：零依赖的 L1/L2 试装器（L1 真实安装 + L2 host/client 两端加载）；
- **`dsh-autofit/autofix`**：试装 → 套用修复规则 → 重新打包 → 再试装（最多 3 轮）；
- **`dsh-autofit/describe`**：L0 静态画像（类型、目标 profile、对 profile 的影响、运行要求）；
- **`scripts/build-index.mjs`**：把 DSH 插件雷达的运行级判定叠加到 format-1 市场索引上。

### 安装组合包

```sh
dsh plugin --profile web add dsh-autofit      # 或在 DSH 插件页「Add plugin」里输入 dsh-autofit
dsh --profile web                             # 插件页 → Add plugin 下拉 / Autofit 标签页
```

桌面版（官方 DeepSeek Harness，或社区的 DSH Desktop）：在应用的插件页「Add plugin」里输入 `dsh-autofit`（桌面版只允许通过自己的界面往 desktop profile 装插件）。

命令行单独使用：`npx dsh-autofit probe <插件>` / `npx dsh-autofit fix <插件>`。

### 针对实际安装环境检查

在候选版源码目录运行以下命令。它们只读取清单，列出 DSH Web、官方桌面端、社区 DSH Desktop，以及 DSH Go 本机、SSH 和 Remote 的适用条件。

```sh
node bin/dsh-autofit.js targets ./my-plugin --dsh 0.3.0-rc.3 --platform linux --arch arm64
node bin/dsh-autofit.js targets --profile "$HOME/.dsh/profiles/web" --dsh 0.3.0-rc.3 --json
```

到实际运行插件的主机，在「已安装 → 插件详情 → Autofit 检查」核对状态。若需要重新试装且能核实原来源，再单独发起试装。移动设备要另外确认原生入口，桌面配置的写入由应用管理。

### 升级前离线预检

在本仓源码目录运行以下命令。工具只读本地清单，不导入插件，不连接 npm，不改 profile。

```sh
# 单个插件，省略 --dsh 时列出快照中的全部标签
node bin/dsh-autofit.js compat ./my-plugin --dsh 0.1.7-rc.1,0.2.1-alpha.4,0.4.0-rc.1 --node 24.24.0
# 整套已安装依赖，以第一项为基线，列出升级后新增的声明冲突
node bin/dsh-autofit.js compat --profile "$HOME/.dsh/profiles/web" --dsh 0.3.0-rc.3,0.4.0-rc.1 --json
```

`range-match` 只表示版本范围匹配。缺少声明、未知版本、无组合包入口和读取失败应单独核验。退出码 0 表示没发现明确冲突，2 表示存在冲突，3 表示批量读取不完整且无其他冲突，64 表示调用或清单有误。脚本若要求全部可判定，还应检查 JSON 里的 `needsReview`、`unresolved` 或每行的 `status`。

整套配置预检保留 npm 别名，在 `blocked`、`newlyBlocked` 和 `needsReview` 中按配置键定位。若 DSH 接受预发布版而 npm 按常规范围排除它，会单独提示 `npm-peer-prerelease`。仅当同一个项目也安装了对应版本的 `@deepseek-ai/dsh` 时需要核对这个风险。提示不改变宿主判定和退出码。

### 旧版运行记录（2026-11-06，保留作参考）

| DSH | 入口 | 检查接口 |
|---|---|---|
| 0.2.1-rc.2 · 0.2.1-rc.5 · 0.2.2-alpha.3 · 0.2.2-rc.1 | 插件页 Autofit 标签 + 添加菜单 + 详情区块 | ✅ |
| 0.1.7 · 0.2.0 | 插件页 → Autofit Installer（组合包页面）+ 详情区块 | ✅ |
| 0.1.5 | 设置 → 插件 → Autofit 标签 | ✅ |

| 官方 DeepSeek Harness（深度求索） | 内置运行时 | 运行时实测（2026-11-09） |
|---|---|---|
| 0.2.2-rc.1（Windows x64，更新源当前最新） | 0.2.2-rc.1（`app.asar/dsh`），自带 Node 24.21、pnpm 11.28.5 | ✅ 完整 L1/L2；PATH 上没有 pnpm 时用自带的 |

| 社区 DSH Desktop（anywhere-labs，非官方） | 内置运行时 | 运行时实测 |
|---|---|---|
| 2.0.22-next / 2.0.22-beta.1 | 0.2.2-rc.1（app.asar） | ✅ 完整 L1/L2 |
| 2.0.18 | 0.2.1-rc.2 | ✅ 完整 L1/L2 |
| 2.0.12 | 0.1.5-rc.2 | 有系统 Node 时 ✅；否则仅 L1 |

桌面版界面层（菜单与标签页）尚未完成自动化验证：首次运行引导和"只能从应用内安装插件"的限制挡住了无头测试。

## probe：L1/L2 试装

```sh
npx dsh-autofit probe <插件 spec>            # npm 名[@版本]、git spec、tarball 或目录
npx dsh-autofit probe dsh-foo@1.2.0 --json
npx dsh-autofit probe dsh-foo --exempt        # 原生版本拒装时，在临时 home 内豁免后继续测
npx dsh-autofit probe dsh-foo --allow-builds node-pty
npx dsh-autofit probe dsh-foo --bin /path/to/other/dsh   # 对另一个 DSH 版本试装
npx dsh-autofit host                          # 当前 DSH 的版本、参数与能力分档
```

```js
import { probe } from 'dsh-autofit/probe'
const r = await probe('dsh-foo@1.2.0')
r.verdict          // pass | fail | incompatible | infra-fail | inconclusive | not-published
r.layers.L1        // 安装结果、版本要求、被拦的构建脚本
r.layers.L2.host   // clean | failed | timeout，附出错的条目和诊断码
r.layers.L2.client // clean | failed | unverified | not-executed
r.codes            // 诊断码，供修复阶梯使用：schema-additional-properties、native-build、legacy-patch-dialect …
```

**隔离方式：** 每次试装都用一个临时 `DSH_HOME` 和全新的 `web` profile，不会动用户自己的 profile。
- 安装阶段沿用调用方的环境（npm 源、代理），pnpm 默认不运行依赖的构建脚本。
- 加载阶段用最小化环境：`HOME` 指向临时目录，不带代理，也不带凭据。
- **这不是安全沙箱**：L2 阶段插件代码会在本机执行，和正式安装后一样。有容器时，可以用 `--home <目录> --phase install|boot` 把两阶段拆开：安装阶段联网，加载阶段放进断网容器。

**client 端检查：** 不依赖 puppeteer，通过 Node 内置的 WebSocket 走 Chrome DevTools 协议，使用本机已有的 Chrome / Edge / Chromium（可用 `DSH_AUTOFIT_BROWSER` 指定）。找不到浏览器时，client 端标为 `unverified`。

### 版本判定与后台检查

- 以 [DSH 源码快照](lib/contracts.json) 中的确切标签判断安装门槛。最早观察到 `0.1.7-rc.1` 检查 DSH peer，`0.2.1-alpha.4` 开始优先检查 `engines.dsh`。未收录版本保留未知状态。运行时的入口仍按实际可用服务和插槽注册。
- L1 要求目标包已经被选为 profile 里的插件层。宿主退出、目标不明或缺少必要的客户端验证时，不能认定已通过。旧格式分阶段试装记录需要重新执行安装阶段。
- 启动时只记基线，之后每 60 秒对比直接依赖的声明和实际版本。后台只对来源可复核的普通 npm 依赖和本地目录发起试装，使用实际安装版本或原目录。遇到自定义 registry、别名、Git、归档或工作区会跳过。后台只做 L1，可能产生下载。用 `DSH_AUTOFIT_BACKGROUND=off` 启动 DSH 可关闭。后台不主动查询新版本或自动升级。
- 在已安装详情里手动试装还支持可核实的 npm 别名、固定提交的 Git、精确的公共 npm 归档和本地压缩包。读取本地归档需要系统 `tar`，只读取 `package/package.json` 核对名称和版本。归档可能被同版本内容替换。无法核实时仍可查看现场状态。
- 结果按 profile、宿主、Node、平台和包身份隔离。换版后隐藏旧结果。新版客户端与宿主配合时，同一安装任务只允许一个窗口执行。认领时断网可点重试，客户端先核对原任务，已在安装的任务不会再次执行。若 15 分钟仍无确认，需先到插件管理页核对结果。

## autofix：修复阶梯

```sh
npx dsh-autofit fix <插件 spec> [--allow-builds node-pty] [--json]
```

| 层级 | 规则 | 来源（实测） |
|---|---|---|
| 版本冲突 | 停止自动修复，保留 `engines` 与 peer 声明，提示选择兼容版本 | 原生拒装 |
| A 机械 | 仅将可唯一确认的旧式单个 `insert` 映射包成列表 | insurance-actuary |
| B 规则 | 按宿主报错路径给 object schema 补 `additionalProperties: true`：只改 `properties: {…}` 里的那个键，或 `.register(…)` 里的根 schema | period-report |
| B 规则 | 工具补 `output { schema, render }` | insurance-actuary |
| B 规则 | 已知服务改名（`settingsScope → configForms`，卡片 DSH-0.1.7-J1-27）：只改 `inject` 声明和从插件上下文取服务的地方（`ctx.x`、`ctx.get('x')`），同名的存储键、日志文字、配置字段不动 | vision-router（实测不足以修好，见下） |
| C 需授权 | 被拦下的依赖构建脚本：提示并在用户批准后带 `allowBuilds` 重试 | vscode-workbench |
| D agent | 规则修不好时，用当前 DSH 的默认模型（`llm` 服务，不需要另配 key）开一个修复对话，见下 | lab-fx-agentfix |

修复版是 `<版本>+autofit.N` 的本地 tarball（文件名带内容哈希，后来的修复不会覆盖已安装的那个），`package.json` 的 `autofit` 字段记录来源（本地文件只记文件名）与每条改动；原包从不修改；仍未通过的修复版不提供安装。

历史实测（DSH 0.2.1-rc.2，隔离网络容器，本轮未复跑）：9 个真实插件中自动修好 5 个（period-report、insurance-actuary、voice-webspeech、dsh-web-access、dsh-tui 0.11.1）；vscode-workbench 在批准 `node-pty` 构建后修好；vision-router / codex-connect 改名后仍失败（新服务接口形状也变了），如实标为需 agent；harness-one 标为需 agent。

### 修复 agent

规则修不好时，组合包会用用户在 DSH 里设置的默认模型开一个修复对话（`lib/autofix/agent.js`）：

- agent 只拿到 6 个工具：`list_files` / `read_file` / `write_file` / `replace_in_file`（只能访问插件副本目录，拒绝绝对路径和 `..` 越界）、`run_trial`（打包 + 真实试装）、`finish`；没有 shell；
- 系统提示里附带实验室里发现的已知破坏性变更（peer 范围、patch 写法、schema、工具 output、服务改名……）；
- 只有最后一次 `run_trial` 通过才算修好，agent 自己说「修好了」不算数；
- 护栏（`lib/autofix/guard.js`）：每次 `run_trial` 前把副本和规则修复后的版本比对，下列改动会被拒绝试装，agent 得先改回去：改 `package.json` 的 `name` / `scripts` / `bin` / `dependencies` / `optionalDependencies` / `dsh.bundle`；改 bundle patch 文件；删掉 `.register(…)` 调用；清空文件；更改 peer 或 `engines` 范围；改动超过 8 个文件或 200 行；
- agent 的改动写进修复版：`autofit.changes` 按文件记录增删行数，完整 diff 在包内的 `autofit.diff`；
- agent 修好的版本不会自动安装：小窗显示 diff，你点「安装修复版」才装，点「放弃」则不装（刷新页面后也不会装）；规则修好的版本照旧直接安装；
- 下载源码不依赖 npm（直接请求 registry，依次尝试 npmjs、npmmirror），Desktop 等没有 npm 的环境也能用。

实测（DSH 0.2.1-rc.2 web，默认模型 deepseek-v4.1-flash）：一个 host 端调用了不存在的 API 的插件，在小窗里一键走完「原版失败 → agent 读代码并修改一处 → 试装通过 → 自动安装」，约 70 秒。加上护栏后重跑（2026-11-09）：agent 改了 `index.js` 6 行，任务停在「待你确认」，修复版带着 `autofit.diff`，profile 里没有装上；点放弃后任务变为已取消。

## 插件来源

「Autofit」标签页的目录由多个来源合并而成（`lib/sources/`，也可以 `import { mergeCatalog, loadSource, … } from 'dsh-autofit/sources'`）：

| 来源 | id | 读取的格式 | 默认 | 信任 |
|---|---|---|---|---|
| awesome 索引（jsDelivr，备用 awesome-dsh-plugin.com） | `awesome` | format 1 | 开 | builtin |
| 插件雷达 | `radar` | dsh-radar/v1，只叠加判定和星数，不单独出卡片 | 开 | builtin |
| DSH 插件市场里配置的索引 | `host-<哈希>` | 原生市场搜索与实际安装目标 | 宿主提供 `pluginMarket` 服务时 | browse，需单独信任 |
| 你添加的索引（包括预设市场） | `user-<哈希>` | format 1、dsh-plugin-shop（指针或数据文件）、npm 搜索结果、几种社区目录格式（见下文「预设市场」） | — | browse 或 trusted |
| 雷达收录的仓库 | `radar-repos` | dsh-radar/v1 | 关 | browse |
| npm 搜索（实验） | `npm` | npm search v1（`keywords:dsh-plugin`，最多 5,250 条） | 关 | browse |

**读成什么样：**
- format 1 的每个版本按 DSH 自己的规则（`marketInstallTarget`）得出安装标识：npm 来源是 `名字@版本`，git 来源是 `git+https://…/仓库.git#<40 位 commit>`，有子目录时再加 `&path:/<目录>`。不会把 git 来源的插件写成 `名字@版本`（那可能装到 npm 上同名的另一个包）。
- 条目属于哪个 GitHub 仓库，看的是实际安装的东西：git 来源取 git 地址（和 `path`），不取条目自己声明的 `repository`；dsh-plugin-shop 的 tarball 只有放在该仓库下（`github.com/<owner>/<repo>/…`）时才算这个仓库。这样一个条目不能借用别的仓库的雷达判定、星数和卡片。
- 对明确指定 `https://registry.npmjs.org/` 的 format 1 版本，确认信任后才向该站核对精确版本、名称和归档地址。试装及安装使用同一个公共归档地址，避免被本地同名包替换。此路径不执行自动修复。
- 版本选择：在当前 DSH 版本满足 `engines.dsh` 的版本里取最新的正式版（DSH 是预发布版时按 npm 的 `includePrerelease` 判断）；没有兼容版本时仅供浏览。原生市场提供选择结果时，遵守该来源的兼容结论。
- dsh-plugin-shop（schemaVersion 5）先读指针文件，再下载数据文件并核对 sha256，对不上就不用。
- 雷达收录的仓库装的是默认分支的最新代码（`github:<owner>/<repo>`），版本不固定。

**合并：** 同名且同一 GitHub 仓库的条目合成一张卡片，卡片上列出每个来源的报价；同名但仓库不同的分成几张卡片并标为冲突（不在 GitHub 上的 git / tarball 条目按安装地址单独成卡）；已经有别的来源收录的仓库，不再从「雷达收录的仓库」重复出现。来源按优先级排序（awesome 10、宿主市场 20 起、你添加的 30 起、雷达仓库 90、npm 95，可以改），卡片上安装的是优先级最高的来源给出的版本，标题、描述、分类也优先取它的。

选择一个市场后切换到「最近更新」，会按该来源提供的日期排序，日期按 UTC 显示。缺少日期的条目排在后面。排序不改变安装目标和信任规则。

仅在来源地址和宿主版本匹配时复用目录缓存。来源返回 304 且 ETag 没变时，复用内存里的索引，避免重复读写整个文件。npm 翻页中断时优先保留上一次完整结果。

**加载：** 原生市场复用宿主数据。其他来源单独加载、缓存在 `<DSH_HOME>/autofit/sources-cache/<id>.json`。成功后 30 分钟内不再请求；失败的来源（包括雷达）2 分钟后重试，期间继续用上次的缓存（状态 `stale`）。新版界面首次加载时给各来源 400 毫秒等待时间，先显示已有结果，再自动补全。多个窗口共享下载任务，最多同时加载 3 个来源。重启后读到的旧快照只供浏览，来源重新确认后才能发起安装。关掉的来源，数据立即从内存释放。只要有一个来源有数据，目录就能打开。普通下载限时 20 秒，用户索引限时 120 秒（含正文）、最大 128 MiB；你添加的索引不跟随重定向。来源设置保存在 `<DSH_HOME>/autofit/sources.json`。

### 信任模型

- **builtin / trusted**（内置可信来源和你确认过的索引）：卡片上可以直接「用 Autofit 安装」。
- **browse**（雷达收录的仓库、npm 搜索、新添加的索引和原生市场源默认如此）：只用来浏览。从这类来源的卡片发起安装会被拒绝（`409 autofit/untrusted-source`），要先把来源标为 trusted（`/api/autofit/sources/set { id, trust: 'trusted' }`，记录 `trustedAt`）。可以在「来源」中操作。内置的 browse 来源（雷达收录的仓库、npm 搜索）默认关闭，要用时通过 `/api/autofit/sources/set { id, enabled: true }` 打开。
- 旧客户端（0.4.0）按名字区分卡片、发起安装时只发 `{ spec }`，Host 无法替它做上面的信任检查。所以目录请求不带 `itemKeys: true` 时，按旧客户端处理：每个名字只返回一个条目（优先 `n:` 条目，再按来源优先级），并且不返回选中报价来自 browse 来源的条目。本版本的客户端会带 `itemKeys: true`。
- 目录卡片和 `autofit:` 请求在发起试装、排队执行和领取安装任务时核对来源、条目与版本。自行输入普通 spec 不引用目录来源。信任也不是安全沙箱：任何插件装上后都会在本机执行代码，试装同样如此（见上文 probe 的隔离说明）。
- **能修复的只有 npm 包和本地文件。** git、GitHub、远程 tarball 来源只做试装：试装通过就照原 spec 安装；不通过时任务以 `not-repairable` 结束，不进入规则修复和 agent。卡片上标「Git 来源只能试装」；装默认分支最新代码的条目标「版本不固定」，试装结果不代表以后再装的版本。
- 其他显式 npm 源暂不支持，此类版本不进目录。未指定源时沿用当前配置。

接口（都是 POST + JSON，仅本机所有者可调用）：

| 路径 | 请求 | 作用 |
|---|---|---|
| `/api/autofit/catalog` | `{ q?, offset?, limit?, sources?, category?, radar?, sort?, installed?, itemKeys?, progressive?, revision? }` | 开启 `itemKeys` 和 `progressive` 会返回待加载数量 `pending` 与目录版本 `revision`，翻页传回版本，若有变化则从首页重新读取。0.4.0 的字段全部保留，另有 `facets`、`sourceStatus`，每个条目另有 `key`、`sources`、`chosenSource`、`install`、`conflict`、`trust` 等；不带 `itemKeys: true` 时按 0.4.0 客户端处理（见上文） |
| `/api/autofit/sources/list` | `{}` | 来源列表与加载状态 |
| `/api/autofit/sources/probe` | `{ url }` | 添加前预览一个索引（格式、条目数、npm/git 数量、与现有目录重复/冲突的数量） |
| `/api/autofit/sources/presets` | `{ refreshStars? }` | 按星数排序的预设市场列表，每项带 `alreadyAdded` 和 `sourceId`（已添加时是对应来源的 id，否则 null） |
| `/api/autofit/sources/set` | `{ id, enabled?, trust?, priority? }` / `{ add: { url, trust?, title? } }` / `{ add: { presetId, trust? } }` / `{ remove: id }` | 修改来源；按 `presetId` 添加时地址和标题取自预设 |
| `/api/autofit/sources/refresh` | `{ id? }` | 立即重新加载一个或全部来源 |
| `/api/autofit/job/start` | `{ spec, allowBuilds?, key?, sourceId?, registry? }` | 目录卡片需传回当时的 `key`、`sourceId` 与 `install.registry`，未指定 registry 时传 `null`。若来源变化则要求刷新并重选。 |
| `/api/autofit/job/claim` | `{ id, approved? }` | 仅首次认领可执行安装，审核任务要求明确批准 |
| `/api/autofit/status` | `{ name?, version? }` | 当前安装版本对应的后台 L1 结果 |

### 预设市场

`lib/sources/presets.js`（`import { PRESETS, presetById } from 'dsh-autofit/sources'`）收录了一批社区插件市场，可以一键添加（`/api/autofit/sources/set { add: { presetId } }`）。下表数字为 2026-11-21 读取的历史条目数。新增目录只做过抽样，列在[市场跟踪说明](docs/markets.md)中。

| 市场 | presetId | 格式 | 条目 | 数据许可证 |
|---|---|---|---|---|
| DSH.SO 安装验证市场 | `dsh-so` | format 1 | 15,411 | CC-BY-4.0 |
| dsh.works awesome 插件 | `dsh-works` | format 1 | 12,780 | MIT |
| DSH Desk 插件目录 | `dshdesk` | format 1 | 20,428 | MIT |
| realguan 插件市场 | `realguan` | format 1 | 11,789 | CC0-1.0 |
| dshfind 插件目录 | `dshfind` | format 1 | 8,954 | 未声明 |
| 开放插件市场 | `dshopen` | format 1 | 1,341 | GPL-3.0 |
| Bruce 的精选插件 | `bruc3van` | format 1 | 2,553 | MIT |
| DSH Go 插件市场 | `ccch1mneyyy` | format 1 | 41 | AGPL-3.0 |
| vlln 的插件 | `vlln` | format 1 | 13 | MIT |
| DSH 插件索引（中文） | `jingjiangze` | format 1 | 13,854 | GPL-3.0 |
| DSH 插件索引（自建） | `xfish987` | format 1 | 13,971 | MIT |
| DSH 插件索引（dsh-plugin 标签） | `whoishuhu` | format 1 | 24,110 | 未声明 |
| awesome 全量目录 | `awesome-plugins` | awesome-plugins | 11,713 | CC0-1.0 |
| YELEBAI 插件市场 | `yelebai-registry` | yelebai-registry | 18,715 | MIT |
| Omni DSH 插件目录 | `omni-catalog` | omni-catalog | 3,626 | CC0-1.0 |
| Lanshu 插件中心 | `lanshu-api` | lanshu-api | 132 | MIT |
| web-casa 插件精选 | `webcasa-plugins` | webcasa-plugins | 331 | 未声明 |
| dshmk 插件市场 | `dshmk-api` | dshmk-api | 2,500 | MIT |
| w2112515 插件市场 | `w2112515-catalog` | w2112515-catalog | 26,553 | MIT |

- **预设默认不受信任。** 添加后和你自己输入的索引一样，是 `browse` 来源（只浏览，从卡片安装会被拒绝），要自己标为 trusted；也照样不跟随重定向，每个条目照样经过同样的安装标识规则。
- **许可证照实显示。** 列表里的许可证是发布方声明的数据许可证；`未声明` 表示没找到，转载或镜像前请自己确认。
- **dsh.so 要求署名**（CC-BY-4.0）：注明来自 dsh.so，保留它的时间标记（generatedAt/asOf/checkedAt），大批量导出或完整镜像前先联系对方。
- 社区目录格式由 `lib/sources/community/` 里的适配器读取，每种格式一个文件；只认得准的格式：一个文档同时像两种格式时不读。部分来源仅提供裸包名或默认分支，属于未锁定目标。外部市场按钮只接受精确目标。
- 没收录：qianyumeng0228/dsh-store（一半条目没有版本，DSH 自己的解析器拒绝整个索引）、Smart-DSH-Market（YELEBAI 注册表的旧副本）、brokep、DSH-Spicy、CatGuard35。

## 桌面版

桌面版内置自己的 DSH 运行时，版本可能和全局 CLI 不同。有两种桌面版：

- **官方 DeepSeek Harness**（深度求索发布，签名为 Hangzhou DeepSeek Artificial Intelligence Co., Ltd.，从 deepseek.com 下载）：运行时在 `resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`，0.2.2-rc.1 与应用版本号一致。运行时打在 asar 里，只有 Electron 读得到，所以 probe 用应用本身的 Electron-as-Node 运行它；0.2.1+ 在这种模式下能加载 profile 插件，L1/L2 完整。pnpm 在 asar 外的 `resources/runtime/primary-runtime/dependencies/pnpm`，PATH 上没有 pnpm 时自动用它。
- **社区 DSH Desktop**（anywhere-labs/deepseek-harness-desktop，版本号 2.0.x，非官方）：运行时在 `resources/app`（≤2.0.18）或 `resources/app.asar`（≥2.0.22）。未打包进 asar 的运行时优先用系统里能运行该版本 DSH 的 Node（≥22；使用 `import.meta.main` 的构建需 Node 22.18+ 的 22.x 或 24.2+，同时满足宿主的 `engines.node`）；没有 Node 且运行时低于 0.2.1（2.0.12 内置 0.1.5-rc.2）时，只做 L1（安装与版本检查），L2 标为 `unverified`，因为这些版本在 Electron-as-Node 下解析不到 profile 里的包。

## 开发

```sh
npm test                        # 单元测试（含官方 format-1 校验器，需要本机装有 dsh）
node scripts/build-index.mjs    # 生成雷达叠加索引
npm run check:release           # 检查 npm pack 会发出去的内容
node scripts/smoke-compat.mjs   # 真实 DSH 0.3.0-rc.3、pnpm 与本地样例
node --expose-gc scripts/bench-sources.mjs 60000 7  # 离线目录基准
```

### 发布

只由 CI 发布：`npm version` 改版本、提交并打 tag，推送 tag 后 `release.yml` 先在该 commit 上跑完整 CI，再经 npm trusted publishing（OIDC，无 token，自动附 provenance）发包，并创建 GitHub Release。

```sh
npm version patch               # 或 minor / prerelease --preid rc；生成 commit 和 vX.Y.Z tag
git push --follow-tags
```

- 带 `-` 的版本（`0.4.0-rc.1`）发到 `next`，其余发到 `latest`。
- tag 必须在 main 上；`prepublishOnly` 运行 `scripts/check-release.mjs --publish`：CI 里要求本次运行来自 `v<version>` tag，本地要求工作区干净且 HEAD 有这个 tag。它还检查 `bin`/`exports` 的目标都在包里、没有 `files` 以外的文件、没有 CRLF。
- 仓库的 `.gitattributes` 固定 LF：Windows 上 `core.autocrlf=true` 的检出会把 bin 的 shebang 写成 `node\r`，打出来的包在 macOS / Linux 上无法运行。

一次性设置（维护者在网页上完成）：

1. npmjs.com → dsh-autofit → Settings → Trusted publishing：GitHub Actions，仓库 `AdamPlatin123/dsh-autofit`，workflow `release.yml`，environment `npm`。
2. GitHub 仓库 → Settings → Environments → `npm`：添加 required reviewer，每次发布需批准。
3. 第一次经 CI 发布成功后，npmjs.com 包设置 → Publishing access 选 “Require two-factor authentication and disallow tokens”，此后只有 CI 能发。

### Windows 说明

- 命令行直接用 `dsh` 即可：会按 npm 的 `dsh.cmd` 找到它实际运行的 `bin.js`，并和 shim 一样优先用它旁边的 `node.exe`。当前 Node 太旧（缺 `import.meta.main`）时，自动换用 PATH 上能运行的 Node，找不到就明确报出所需版本，不再是一句「dsh not found」。
- 试装时设置 `npm_config_ignore_workspace_root_check=true`：pnpm 9 在 profile 工作区里不带 `-w` 会拒绝 `add`（`ERR_PNPM_ADDING_TO_ROOT`）。仍然出现时归为 `infra-fail`（诊断码 `package-manager`），不会进入修复和 agent。
- 打包和解包时，tar 只会收到相对路径，因此 Git Bash 里排在前面的 GNU tar 也能正常工作。
