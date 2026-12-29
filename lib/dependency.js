import { validRange } from './sources/semver.js'

// Keep the profile key separate from a package's real name. A broken npm alias cannot
// fall back to the key, even if a same-named package happens to be installed there.
export function dependencyTarget(key, declaration) {
  if (typeof declaration !== 'string' || !declaration.startsWith('npm:')) {
    return { name: key, alias: false, target: declaration }
  }
  const match = /^npm:((?:@[\w-][\w.-]*\/)?[\w~][\w.~-]*)(?:@([^@:/\r\n]+))?$/.exec(declaration)
  if (!match) return null
  const [, name, target = '*'] = match
  if (!target.trim() || (!validRange(target) && !/^[a-z][\w.-]*$/i.test(target))) return null
  return { name, alias: true, target }
}
