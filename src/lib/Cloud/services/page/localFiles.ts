import mime from 'mime-types'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PageAssetKind } from '../../../../types/page'

/**
 * Decides whether a reference points at a local file and where that file is.
 *
 * Accepted forms: paths relative to the Markdown directory, absolute paths, Windows drive and UNC paths, and
 * `file:` URLs. URL-encoded paths (`a%20b.png`) are decoded. Anything with another URL scheme (`https:`, `data:`,
 * `mailto:` ...), protocol-relative URLs (`//host/x`) and `#anchors` are remote and ignored.
 */

const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i
const WINDOWS_ABSOLUTE = /^(?:[a-z]:[\\/]|\\\\)/i

interface ILocalTarget {
  /** Absolute path used for display and approval when no candidate exists. */
  path: string
  /** Absolute paths to try in order. */
  candidates: string[]
}

interface IResolvedFile {
  /** Path the reference resolved to (realpath when the file exists). */
  path: string
  exists: boolean
  isFile: boolean
  size: number | null
}

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const unique = (values: string[]): string[] => Array.from(new Set(values))

/** Returns `null` for remote references. */
const toLocalTarget = (value: string, baseDir: string, platform: NodeJS.Platform = process.platform): ILocalTarget | null => {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.startsWith('#')) return null
  const pathApi = platform === 'win32' ? path.win32 : path.posix

  if (/^file:/i.test(trimmed)) {
    try {
      const filePath = fileURLToPath(trimmed)
      return { path: filePath, candidates: [filePath] }
    } catch {
      return null
    }
  }

  if (WINDOWS_ABSOLUTE.test(trimmed)) {
    const decoded = safeDecode(trimmed)
    return { path: decoded, candidates: unique([decoded, trimmed]) }
  }

  if (URL_SCHEME.test(trimmed) || trimmed.startsWith('//')) return null

  const decoded = safeDecode(trimmed)
  const withoutSuffix = (input: string): string => input.replace(/[?#].*$/, '')
  const variants = [decoded, trimmed, withoutSuffix(decoded), withoutSuffix(trimmed)]
  // Paths written on Windows (`images\a.png`) still resolve on macOS and Linux.
  if (platform !== 'win32') variants.push(...variants.filter(item => item.includes('\\')).map(item => item.replace(/\\/g, '/')))
  const candidates = unique(variants.filter(item => item !== '').map(item => pathApi.resolve(baseDir, item)))
  return { path: candidates[0], candidates }
}

const resolveLocalFile = async (target: ILocalTarget): Promise<IResolvedFile> => {
  for (const candidate of target.candidates) {
    try {
      const stats = await stat(candidate)
      const real = await realpath(candidate).catch(() => candidate)
      return { path: real, exists: true, isFile: stats.isFile(), size: stats.isFile() ? stats.size : null }
    } catch {
      // try the next candidate
    }
  }
  return { path: target.path, exists: false, isFile: false, size: null }
}

const getAssetKind = (filePath: string): PageAssetKind => {
  const type = mime.lookup(filePath)
  if (typeof type !== 'string') return PageAssetKind.Other
  if (type.startsWith('image/')) return PageAssetKind.Image
  if (type.startsWith('video/')) return PageAssetKind.Video
  if (type.startsWith('audio/')) return PageAssetKind.Audio
  return PageAssetKind.Other
}

const isPlayable = (kind: PageAssetKind): boolean => kind === PageAssetKind.Audio || kind === PageAssetKind.Video

/** `./images/a.png` for files inside `baseDir`, otherwise the absolute path. */
const toDisplayPath = (filePath: string, baseDir: string): string => {
  const relative = path.relative(baseDir, filePath)
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return filePath
  return `./${relative.split(path.sep).join('/')}`
}

const isRemoteUrl = (value: string): boolean => /^https?:\/\//i.test(value.trim())

export { getAssetKind, isPlayable, isRemoteUrl, resolveLocalFile, toDisplayPath, toLocalTarget }
export type { ILocalTarget, IResolvedFile }
