import { open, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import { compilePageMarkdown, escapePageHtml, getPageAssetReferences, MAX_PAGE_HTML_BYTES, MAX_PAGE_MARKDOWN_BYTES, renderPageMarkdown, startsWithPageTitle } from './renderer.mjs'

interface PageProjectFile {
  path: string
  source: string
  href: string
}

interface PageProject {
  source: string
  root: string
  title: string
  markdown: string
  coverPath: string | null
  files: PageProjectFile[]
  content: ReturnType<typeof compilePageMarkdown>
}

class PageProjectError extends Error {
  readonly issue: 'source' | 'asset' | 'limit' | 'preview'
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
    if (isAbsolute(filename) || filename.split('/').some(part => part === '..' || /[\\:?#\u0000-\u001f]/.test(part))) {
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

const readPageProject = async (input: string, options: { title?: string; cover?: string } = {}): Promise<PageProject> => {
  const requested = resolve(input)
  const root = await realpath(dirname(requested)).catch(error => { throw new PageProjectError('source', input, error) })
  const filename = relative(dirname(requested), requested)
  const source = await resolveProjectFile(root, filename, 'source')
  const handle = await open(source, 'r')
  let markdown: string
  try {
    const bytes = Buffer.alloc(MAX_PAGE_MARKDOWN_BYTES + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, null)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > MAX_PAGE_MARKDOWN_BYTES) throw new PageProjectError('limit', input)
    markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset))
  } finally {
    await handle.close()
  }
  const content = compilePageMarkdown(markdown)
  const title = (options.title?.trim() || markdown.match(/^#\s+([^\r\n]+)/m)?.[1]?.trim() || '').slice(0, 240)
  const references = getPageAssetReferences(content)
  const coverPath = options.cover ? options.cover.split(sep).join('/').replace(/^\.\//, '') : null
  if (coverPath && !references.some(({ path }) => path === coverPath)) references.push({ path: coverPath, kind: 'image' })
  if (references.length > 50) throw new PageProjectError('limit', input)
  const files = await Promise.all(references.map(async ({ path }) => {
    const resolved = await resolveProjectFile(root, path, 'asset')
    return { path, source: resolved, href: './' + relative(root, resolved).split(sep).map(encodeURIComponent).join('/') }
  }))
  return { source, root, title, markdown, coverPath, files, content }
}

const writePagePreview = async (project: PageProject): Promise<string> => {
  const marker = '<!-- PicGo Cloud local preview -->'
  const path = resolve(project.root, '.picgo-page-preview.html')
  const hrefs = new Map(project.files.map(file => [file.path, file.href]))
  const policy = "default-src 'none'; img-src file:; media-src file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
  const title = escapePageHtml(project.title)
  const cover = project.coverPath && hrefs.get(project.coverPath)
  const coverMeta = cover ? `<meta property="og:image" content="${escapePageHtml(cover)}">` : ''
  const heading = title && !startsWithPageTitle(project.content, project.title) ? `<h1>${title}</h1>` : ''
  const start = `${marker}\n<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>${title}</title>${coverMeta}<style>body{font:1rem/1.6 system-ui;max-width:46rem;margin:2rem auto;padding:0 1rem}img,video,audio{display:block;max-width:100%;margin:1rem 0}pre,table{overflow:auto;display:block}</style></head><body>${heading}`
  const end = '</body></html>\n'
  const html = start + renderPageMarkdown(project.content, ({ path }) => hrefs.get(path) ?? null, {
    maxBytes: MAX_PAGE_HTML_BYTES - Buffer.byteLength(start) - Buffer.byteLength(end)
  }) + end

  try {
    await writeFile(path, html, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (await realpath(path) !== path) throw new PageProjectError('preview', path)
    const file = await open(path, 'r+')
    try {
      const firstBytes = Buffer.alloc(Buffer.byteLength(marker))
      const { bytesRead } = await file.read(firstBytes, 0, firstBytes.length, 0)
      if (bytesRead !== firstBytes.length || firstBytes.toString('utf-8') !== marker) throw new PageProjectError('preview', path)
    } finally {
      await file.close()
    }
    await writeFileAtomic(path, html, { mode: 0o600 })
  }
  return path
}

export { PageProjectError, readPageProject, writePagePreview }
export type { PageProject }
