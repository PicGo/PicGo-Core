import { open, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

// A local allocation guard. Hub determines the actual Markdown and asset limits.
const MAX_LOCAL_SOURCE_BYTES = 16 * 1024 * 1024

interface PageSourceInput {
  markdown: string
  coverPath: string | null
}

interface PageSourceInspection {
  suggestedTitle: string
  assetPaths: string[]
}

interface PageProjectFile {
  path: string
  source: string
}

interface PageProject {
  source: string
  title: string
  markdown: string
  coverPath: string | null
  files: PageProjectFile[]
}

class PageProjectError extends Error {
  readonly issue: 'source' | 'asset' | 'limit'
  readonly path: string

  constructor (issue: PageProjectError['issue'], path: string, cause?: unknown) {
    super(path, { cause })
    this.issue = issue
    this.path = path
  }
}

const isInside = (root: string, source: string): boolean => {
  const path = relative(root, source)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

const resolveProjectFile = async (root: string, filename: string, issue: 'source' | 'asset'): Promise<string> => {
  try {
    if (isAbsolute(filename) || filename.split('/').some(part => !part || part === '.' || part === '..' || /[\\:?#\u0000-\u001f\u007f]/.test(part))) {
      throw new PageProjectError(issue, filename)
    }
    const resolved = await realpath(resolve(root, filename))
    if (!isInside(root, resolved) || !(await stat(resolved)).isFile()) throw new PageProjectError(issue, filename)
    return resolved
  } catch (error) {
    if (error instanceof PageProjectError) throw error
    throw new PageProjectError(issue, filename, error)
  }
}

const readPageProject = async (
  input: string,
  options: { title?: string; cover?: string },
  inspectSource: (source: PageSourceInput) => Promise<PageSourceInspection>
): Promise<PageProject> => {
  const requested = resolve(input)
  const root = await realpath(dirname(requested)).catch(error => { throw new PageProjectError('source', input, error) })
  const filename = relative(dirname(requested), requested)
  const source = await resolveProjectFile(root, filename, 'source')
  const handle = await open(source, 'r')
  let markdown: string
  try {
    const bytes = Buffer.alloc(MAX_LOCAL_SOURCE_BYTES + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > MAX_LOCAL_SOURCE_BYTES) throw new PageProjectError('limit', input)
    markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset))
  } finally {
    await handle.close()
  }
  const coverPath = options.cover ? options.cover.split(sep).join('/').replace(/^\.\//, '') : null
  if (coverPath) await resolveProjectFile(root, coverPath, 'asset')
  const { suggestedTitle, assetPaths } = await inspectSource({ markdown, coverPath })
  const title = (options.title?.trim() || suggestedTitle).slice(0, 240)
  const files = await Promise.all(assetPaths.map(async path => ({
    path, source: await resolveProjectFile(root, path, 'asset')
  })))
  return { source, title, markdown, coverPath, files }
}

export { PageProjectError, readPageProject }
export type { PageProject, PageSourceInspection }
