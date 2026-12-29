# 在社区市场添加「用 Autofit 安装」

用户选好来源和版本，再点击按钮。静态网页只把一行文本复制到剪贴板。用户在 DSH 的 Autofit 输入框粘贴后，自行发起检查并确认后续操作。按钮不联网、不打开外部链接、不执行安装，也不读取剪贴板。

## 静态网页

将 [market-button.js](../lib/market-button.js) 与 [sources/semver.js](../lib/sources/semver.js) 按原相对路径放在同一站点。两者是浏览器 ES 模块，无需第三方依赖。使用打包工具的项目也可从 `dsh-autofit/market-button` 导入。

```html
<div id="actions"></div>
<pre id="manual"></pre>
<script type="module">
  import { createMarketButton } from './lib/market-button.js'

  // 示例占位值。上线前换成本站的 Autofit 预设 ID 和用户所选版本的完整安装目标。
  const button = createMarketButton({
    presetId: 'dsh-so',
    spec: 'example@1.2.3',
    onError(error, intent) {
      document.querySelector('#manual').textContent = '请手动复制到 Autofit\n' + intent
    },
  })
  document.querySelector('#actions').append(button)
</script>
```

- 用 [PRESETS](../lib/sources/presets.js) 中对应本站的 `id`，不要使用站名、自定义来源 URL 或其他市场的 ID。示例不代表该市场收录了此包。
- 仅对可解析的固定目标显示按钮。来源、版本或子目录变化时重建按钮，避免提交上一次的选择。无效参数会抛出 `TypeError`。
- 建议部署到 HTTPS 或 localhost。浏览器拒绝写入剪贴板时，`onError(error, intent)` 可用 `textContent` 提供手动复制。可传入 `locale: 'en'` 显示英文。
- 只有用户触发的可信点击才会交接。脚本调用 `button.click()` 无效。按钮在交接进行期间会禁用，避免重复操作。

## 已有宿主集成

若你的界面已具备打开 Autofit 输入框的能力，可提供回调来预填同一行文本。下面的 `showAutofitDialog` 由调用方提供，需保留用户确认步骤。按钮不会探测 DSH 接口，也不会在回调失败时再尝试复制。

```js
import { createMarketButton } from 'dsh-autofit/market-button'

export function offerAction(presetId, spec, showAutofitDialog) {
  return createMarketButton({
    presetId,
    spec,
    openAutofit(intent) {
      return showAutofitDialog({ initialSpec: intent })
    },
  })
}
```

## 交接文本

`formatMarketIntent(presetId, spec)` 生成 `autofit:v1:<presetId>:<encodeURIComponent(spec)>`。例如 `autofit:v1:dsh-so:example%401.2.3`。`parseMarketIntent(text)` 成功时仅返回 `{ presetId, spec }`。无 `autofit:` 前缀返回 `null`，版本、编码或目标无效则抛出 `TypeError`。不要把无效意图降级为普通安装输入。

| 目标 | 示例 |
| --- | --- |
| 精确 npm 版本，可含预发布标记 | `@team/tool@1.2.3-rc.1` |
| HTTPS Git 完整提交，可选子目录 | `git+https://github.com/team/repo.git#0123456789abcdef0123456789abcdef01234567&path:/packages/tool` |
| HTTPS 发布附件，标签为 SemVer，可带前缀 v | `https://github.com/team/repo/releases/download/v1.2.3/tool.tgz` |

预设 ID 最多 64 个字符，目标最多 2000 个可打印 ASCII 字符。禁止空白、控制字符、URL 凭据、路径回退、嵌套转义、可变引用和版本范围。发布附件仅接受 `.tgz` 或 `.tar.gz`。版本标签不保证内容不可变。

交接文本不携带授权。Autofit 仍需核对用户已配置并信任的来源，以及目录中的精确目标。若来源不可用或目标已变，先刷新并重新选择，避免替换成同名包。
