/*
 * Minimal path helpers for the pure page modules (`picgo/page-scanner`), which cannot use `node:path`. Paths use `/`
 * separators; Windows drive (`C:/`) and UNC (`//server/share`) roots are kept. Backslashes are converted to `/`.
 */

const toSlashes = (value: string): string => value.replace(/\\/g, '/')

/** Root of an absolute path (`/`, `C:/`, `//server/share/`), or `''` for a relative one. */
const getRoot = (value: string): string => {
  const path = toSlashes(value)
  const drive = /^[a-zA-Z]:\//.exec(path)
  if (drive) return drive[0]
  const unc = /^\/\/[^/]+\/[^/]+\/?/.exec(path)
  if (unc) return unc[0].endsWith('/') ? unc[0] : unc[0] + '/'
  return path.startsWith('/') ? '/' : ''
}

const isAbsolutePath = (value: string): boolean => getRoot(value) !== ''

const normalizeSegments = (segments: string[]): string[] => {
  const result: string[] = []
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (result.length > 0 && result[result.length - 1] !== '..') result.pop()
      continue
    }
    result.push(segment)
  }
  return result
}

/** Resolves `relative` against the directory `base` (absolute). An absolute `relative` is normalized as is. */
const resolvePath = (base: string, relative: string): string => {
  const target = toSlashes(relative)
  const root = getRoot(target) || getRoot(base)
  const joined = getRoot(target) ? target.slice(root.length) : `${toSlashes(base).slice(root.length)}/${target}`
  return root + normalizeSegments(joined.split('/')).join('/')
}

const dirnameOf = (value: string): string => {
  const path = toSlashes(value)
  const root = getRoot(path)
  const rest = path.slice(root.length)
  const index = rest.lastIndexOf('/')
  return index < 0 ? root || '.' : root + rest.slice(0, index)
}

/** Relative path from directory `from` to `to` with `/` separators; `to` itself when the roots differ. */
const relativePath = (from: string, to: string): string => {
  const fromRoot = getRoot(from)
  const toRoot = getRoot(to)
  if (fromRoot.toLowerCase() !== toRoot.toLowerCase()) return toSlashes(to)
  const fromParts = normalizeSegments(toSlashes(from).slice(fromRoot.length).split('/'))
  const toParts = normalizeSegments(toSlashes(to).slice(toRoot.length).split('/'))
  let common = 0
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) common++
  return [...fromParts.slice(common).map(() => '..'), ...toParts.slice(common)].join('/')
}

const extensionOf = (value: string): string => {
  const name = toSlashes(value).split('/').pop() ?? ''
  const index = name.lastIndexOf('.')
  return index <= 0 ? '' : name.slice(index + 1).toLowerCase()
}

export { dirnameOf, extensionOf, isAbsolutePath, relativePath, resolvePath, toSlashes }
