import { isPackageName, DEFAULT_REGISTRY } from './offer.js'
import { valid } from './semver.js'
import { fetchJson } from './store.js'

/** The package manager may use a different registry in a real profile than in a trial.
 * Bind an explicitly public npm offer to its verified archive before either operation. */
export async function publicNpmArchive(spec, registry, fetch = globalThis.fetch) {
  const at = spec.lastIndexOf('@')
  const name = spec.slice(0, at)
  const version = spec.slice(at + 1)
  if (registry !== DEFAULT_REGISTRY || at < 1 || !isPackageName(name) || !valid(version))
    throw Error('Expected a pinned package from the public npm registry')
  const metadata = DEFAULT_REGISTRY + encodeURIComponent(name) + '/' + version
  const { value } = await fetchJson(metadata, { fetch, redirect: 'error', maxBytes: 2 ** 20, timeoutMs: 12000 })
  const archive = DEFAULT_REGISTRY + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz'
  if (value?.name !== name || value.version !== version || value.dist?.tarball !== archive)
    throw Error('Public npm metadata or archive does not match the exact market offer')
  return { spec: archive, expected: { name, version } }
}
