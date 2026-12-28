/**
 * Browser-safe hand-off for a community catalog. An intent describes an exact
 * offer. It grants no trust or installation rights. The Host rechecks both.
 */
import { valid } from './sources/semver.js'

const PREFIX = 'autofit:v1:'
const SPEC_MAX = 2000
const ID_MAX = 64
const MAX_ENCODED = PREFIX.length + ID_MAX + 1 + SPEC_MAX * 3
const PRESET = /^[a-z0-9][a-z0-9._-]*$/
const PACKAGE = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/
const SEGMENT = /^[a-zA-Z0-9_@+~.-]+$/

function safeSegments(parts) {
  return parts.length > 0 && parts.every(part => SEGMENT.test(part) && part !== '.' && part !== '..')
}

// Keep the exact URL, rejecting spellings that URL would silently normalize.
// Percent-encoding belongs only to the outer envelope, never to path segments.
function httpsPath(value) {
  if (!value.startsWith('https://') || /[?#%\\]/.test(value)) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.href !== value || url.username || url.password || !url.hostname) return null
  if (!url.hostname.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return null
  const parts = url.pathname.slice(1).split('/')
  return parts.length >= 2 && safeSegments(parts) ? parts : null
}

function pinned(spec) {
  if (typeof spec !== 'string' || !spec || spec.length > SPEC_MAX || /[^\x21-\x7e]/.test(spec)) return false
  if (spec.startsWith('git+https://')) {
    const match = /^git\+(https:\/\/[^#]+)#([0-9a-fA-F]{40})(?:&path:\/(.+))?$/.exec(spec)
    if (!match || !httpsPath(match[1]) || /\.(?:tgz|tar\.gz)$/i.test(match[1])) return false
    return match[3] === undefined || safeSegments(match[3].split('/'))
  }
  if (spec.startsWith('https://')) {
    const parts = httpsPath(spec)
    if (!parts || parts.length < 6) return false
    const [releases, download, tag, file] = parts.slice(-4)
    return releases === 'releases' && download === 'download' && !!valid(tag.replace(/^v/, '')) &&
      /^[a-zA-Z0-9_@+~-][a-zA-Z0-9_@+~.-]*\.(?:tgz|tar\.gz)$/.test(file)
  }
  const at = spec.lastIndexOf('@')
  const name = spec.slice(0, at)
  return at > 0 && name.length <= 214 && PACKAGE.test(name) && !['node_modules', 'favicon.ico'].includes(name) &&
    !!valid(spec.slice(at + 1))
}

/** Serialize a pinned catalog target. Existence of a preset is checked by the Host. */
export function formatMarketIntent(presetId, spec) {
  if (typeof presetId !== 'string' || presetId.length > ID_MAX || !PRESET.test(presetId) || presetId.includes('..'))
    throw new TypeError('Invalid Autofit market preset ID')
  if (!pinned(spec)) throw new TypeError('Expected an exact npm, HTTPS Git commit or versioned HTTPS release target')
  return PREFIX + presetId + ':' + encodeURIComponent(spec)
}

/** Non-intents remain ordinary user input. Invalid intents never fall back to a raw install spec. */
export function parseMarketIntent(text) {
  if (typeof text !== 'string' || !text.startsWith('autofit:')) return null
  if (!text.startsWith(PREFIX) || text.length > MAX_ENCODED) throw new TypeError('Unsupported Autofit intent')
  const end = text.indexOf(':', PREFIX.length)
  if (end < 0) throw new TypeError('Incomplete Autofit intent')
  const presetId = text.slice(PREFIX.length, end)
  let spec
  try { spec = decodeURIComponent(text.slice(end + 1)) } catch { throw new TypeError('Invalid Autofit intent encoding') }
  if (formatMarketIntent(presetId, spec) !== text) throw new TypeError('Non-canonical Autofit intent')
  return { presetId, spec }
}

/**
 * Create an unattached button. No clipboard or application access until a
 * trusted activation. An explicit owner callback receives the same envelope
 * as the copy path. A rejection never falls through to a second hand-off.
 */
export function createMarketButton({ presetId, spec, openAutofit, onError, locale = 'zh', document = globalThis.document } = {}) {
  const intent = formatMarketIntent(presetId, spec)
  if (typeof document?.createElement !== 'function') throw new TypeError('A DOM document is required')
  if (openAutofit !== undefined && typeof openAutofit !== 'function') throw new TypeError('Invalid openAutofit callback')
  if (onError !== undefined && typeof onError !== 'function') throw new TypeError('Invalid onError callback')
  const tr = (zh, en) => /^zh(?:[-_]|$)/i.test(locale) ? zh : en
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = tr('用 Autofit 安装', 'Install with Autofit')
  button.title = presetId + ' · ' + spec
  button.setAttribute('aria-live', 'polite')
  button.addEventListener('click', async event => {
    if (event.isTrusted !== true || button.disabled) return
    button.disabled = true
    try {
      if (openAutofit) {
        await openAutofit(intent)
        button.textContent = tr('已交给 Autofit，等待确认', 'Review in Autofit')
      } else {
        const clipboard = document.defaultView?.navigator?.clipboard
        if (typeof clipboard?.writeText !== 'function') throw new Error('Clipboard unavailable')
        await clipboard.writeText(intent)
        button.textContent = tr('已复制，请粘贴到 Autofit', 'Copied. Paste in Autofit')
      }
    } catch (error) {
      button.textContent = openAutofit ? tr('未能交接，点击重试', 'Could not open. Try again')
        : tr('复制失败，点击重试', 'Copy failed. Try again')
      if (onError) await onError(error, intent)
    } finally { button.disabled = false }
  })
  return button
}
