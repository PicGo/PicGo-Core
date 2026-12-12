import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PageError } from '../../lib/Cloud/services/page/errors'
import { getLocalCopyPath, getSourceType } from '../../lib/Cloud/services/page/PageService'
import { PageErrorCode, PageFileStatus, PageReferenceSyntax, PageScanWarningCode, PageSourceType } from '../../types'
import { createFakeContext, FakeHub, hubError } from './helpers/pageFixtures'
import type { IFakeContext } from './helpers/pageFixtures'

let directory: string
let htmlPath: string
let hub: FakeHub
let fake: IFakeContext

const HTML = [
  '<!doctype html>',
  '<html><head><title>Demo page</title>',
  '<meta property="og:image" content="img/og.png">',
  '<link rel="stylesheet" href="css/site.css">',
  '</head><body>',
  '<img src="img/a.png" srcset="img/a.png 1x, img/a@2x.png 2x" alt="A">',
  '<img src="img/missing.png">',
  '<script type="module" src="js/main.js"></script>',
  '</body></html>',
  ''
].join('\r\n')

const expectPageError = async (promise: Promise<unknown>, code: PageErrorCode): Promise<PageError> => {
  const error = await promise.catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(PageError)
  expect((error as PageError).code).toBe(code)
  return error as PageError
}

const lastPut = (): Record<string, unknown> => {
  const calls = hub.pathCalls('PUT', '/draft')
  return calls[calls.length - 1].data ?? {}
}

const approveAll = async (): Promise<string[]> => {
  const scan = await fake.page.scan(htmlPath)
  return scan.files.filter(file => file.status === PageFileStatus.Ready).map(file => file.path)
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'picgo-page-html-'))
  for (const dir of ['.picgo', 'img', 'css', 'js', 'fonts', 'data']) await mkdir(path.join(directory, dir))
  await writeFile(path.join(directory, 'img', 'og.png'), 'og')
  await writeFile(path.join(directory, 'img', 'a.png'), 'a')
  await writeFile(path.join(directory, 'img', 'a@2x.png'), 'a2')
  await writeFile(path.join(directory, 'img', 'bg.png'), 'bg')
  await writeFile(path.join(directory, 'fonts', 'f.woff2'), 'font')
  await writeFile(path.join(directory, 'css', 'site.css'), '@font-face { src: url(../fonts/f.woff2) }\nbody { background: url(../img/bg.png) }')
  await writeFile(path.join(directory, 'js', 'main.js'), 'import { x } from "./x.js"\nfetch("../data/d.json")\nconst pic = "img/a.png"')
  await writeFile(path.join(directory, 'js', 'x.js'), 'export const x = 1')
  await writeFile(path.join(directory, 'data', 'd.json'), '{"d":1}')
  htmlPath = path.join(directory, 'index.html')
  await writeFile(htmlPath, HTML)
  hub = new FakeHub()
  fake = createFakeContext({ baseDir: path.join(directory, '.picgo'), hub })
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('HTML pages', () => {
  it('detects the source type by extension', () => {
    expect(getSourceType('/a/index.html')).toBe(PageSourceType.Html)
    expect(getSourceType('/a/INDEX.HTM')).toBe(PageSourceType.Html)
    expect(getSourceType('/a/post.md')).toBe(PageSourceType.Markdown)
    expect(getSourceType('/a/notes.txt')).toBe(PageSourceType.Markdown)
    expect(getLocalCopyPath('/a/index.html')).toBe(path.join('/a', 'index.picgo.html'))
    expect(getLocalCopyPath('/a/index.picgo.html')).toBeNull()
  })

  it('scans media, the inline plan and warnings', async () => {
    const scan = await fake.page.scan(htmlPath)
    expect(scan.sourceType).toBe(PageSourceType.Html)
    expect(scan.suggestedTitle).toBe('Demo page')
    const byPath = Object.fromEntries(scan.files.map(file => [file.displayPath, file]))
    expect(Object.keys(byPath).sort()).toEqual(['./img/a.png', './img/a@2x.png', './img/bg.png', './img/missing.png', './img/og.png'])
    expect(byPath['./img/a.png'].references.map(reference => [reference.scanner, reference.syntax, reference.file ?? null])).toEqual([
      ['html', PageReferenceSyntax.HtmlAttribute, null],
      ['html', PageReferenceSyntax.HtmlSrcset, null],
      ['html-inline', PageReferenceSyntax.ScriptLiteral, './js/main.js']
    ])
    expect(byPath['./img/bg.png'].references[0]).toMatchObject({ scanner: 'html-inline', syntax: PageReferenceSyntax.CssUrl, file: './css/site.css', line: 2 })
    expect(byPath['./img/missing.png'].status).toBe(PageFileStatus.Missing)
    expect(scan.inline).toEqual({
      stylesheets: [expect.objectContaining({ displayPath: './css/site.css' })],
      scripts: [],
      modules: [expect.objectContaining({ displayPath: './js/main.js' }), expect.objectContaining({ displayPath: './js/x.js' })],
      fonts: [expect.objectContaining({ displayPath: './fonts/f.woff2', size: 4 })],
      dataFiles: [expect.objectContaining({ displayPath: './data/d.json' })]
    })
    expect(scan.warnings).toEqual([])
  })

  it('uploads media, inlines everything and saves one self-contained HTML draft', async () => {
    const result = await fake.page.save(htmlPath, { approvedFiles: await approveAll() })
    expect(hub.pathCalls('POST').find(call => call.url === '/api/pages')?.data).toMatchObject({ sourceType: 'html' })
    const urls = Object.fromEntries([...result.uploaded, ...result.cached].map(file => [file.displayPath, file.url]))
    expect(Object.keys(urls).sort()).toEqual(['./img/a.png', './img/a@2x.png', './img/bg.png', './img/og.png'])
    expect(result.missing.map(file => file.displayPath)).toEqual(['./img/missing.png'])

    const body = lastPut()
    expect(body).toMatchObject({ draftVersion: 0, title: null, coverUrl: null })
    expect(body).not.toHaveProperty('markdown')
    const html = String(body.html)
    expect(html).toContain(`<meta property="og:image" content="${urls['./img/og.png']}">`)
    expect(html).toContain(`<img src="${urls['./img/a.png']}" srcset="${urls['./img/a.png']} 1x, ${urls['./img/a@2x.png']} 2x" alt="A">`)
    expect(html).toContain('<img src="img/missing.png">')
    expect(html).toContain(`body { background: url(${urls['./img/bg.png']}) }`)
    expect(html).toContain('src: url(data:font/woff2;base64,')
    expect(html).toContain('<script type="module">import "picgo-local/js/main.js"</script>')
    expect(html).not.toContain('<link rel="stylesheet"')
    const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)![1]) as { imports: Record<string, string> }
    const main = Buffer.from(map.imports['picgo-local/js/main.js'].split(',')[1], 'base64').toString('utf8')
    expect(main).toContain('from "picgo-local/js/x.js"')
    expect(main).toContain('fetch("data:application/json;base64,')
    expect(main).toContain(`const pic = "${urls['./img/a.png']}"`)
    // Line endings outside the replaced parts are kept.
    expect(html.startsWith('<!doctype html>\r\n<html><head><title>Demo page</title>\r\n')).toBe(true)

    expect(result.localCopyPath).toBe(path.join(directory, 'index.picgo.html'))
    expect(await readFile(result.localCopyPath!, 'utf8')).toBe(html)
    expect(await readFile(htmlPath, 'utf8')).toBe(HTML)
    expect(result.page).toMatchObject({ sourceType: PageSourceType.Html, draftVersion: 1 })
  })

  it('does not save an unchanged HTML draft again', async () => {
    const approved = await approveAll()
    const first = await fake.page.save(htmlPath, { approvedFiles: approved })
    const second = await fake.page.save(htmlPath, { approvedFiles: approved })
    expect(first.unchanged).toBe(false)
    expect(second).toMatchObject({ unchanged: true, page: { draftVersion: 1, sourceType: PageSourceType.Html } })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(1)
    // A new title is a change.
    expect((await fake.page.save(htmlPath, { approvedFiles: approved, title: 'New' })).page.draftVersion).toBe(2)
  })

  it('does not count an omitted title as a change after a save that gave the <title>', async () => {
    // The desktop app sends the title prefilled with <title>; the CLI and `/page/save` send none.
    const approved = await approveAll()
    const saved = await fake.page.save(htmlPath, { approvedFiles: approved, title: 'Demo page' })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })
    // Another client with its own binding to the same page.
    const other = createFakeContext({ baseDir: path.join(directory, '.other'), hub })
    await other.page.bind(htmlPath, saved.page.id)
    expect(await other.page.save(htmlPath, { approvedFiles: approved })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(1)
  })

  it('keeps the page title and cover on updates unless they are given', async () => {
    const approved = await approveAll()
    await fake.page.save(htmlPath, { approvedFiles: approved, title: 'Custom', cover: 'https://cdn.test/c.png' })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })
    // A changed <title> does not change the title of an existing page.
    await writeFile(htmlPath, HTML.replace('<title>Demo page</title>', '<title>Renamed</title>'))
    const updated = await fake.page.save(htmlPath, { approvedFiles: approved })
    expect(updated).toMatchObject({ unchanged: false, coverUrl: 'https://cdn.test/c.png', page: { draftVersion: 2, title: 'Custom' } })
    expect(lastPut()).toMatchObject({ title: 'Custom', coverUrl: 'https://cdn.test/c.png' })
    // The same title given again is not a change; a different one is.
    expect(await fake.page.save(htmlPath, { approvedFiles: approved, title: 'Custom' })).toMatchObject({ unchanged: true, page: { draftVersion: 2 } })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved, title: 'Renamed' })).toMatchObject({ unchanged: false, page: { draftVersion: 3 } })
  })

  it('removes the cover with an empty cover URL, on the first save and on updates', async () => {
    const approved = await approveAll()
    // The first save: the removal beats og:image.
    const first = await fake.page.save(htmlPath, { approvedFiles: approved, cover: null })
    expect(lastPut()).toMatchObject({ draftVersion: 0, title: null, coverUrl: '' })
    expect(first).toMatchObject({ unchanged: false, coverUrl: null, page: { draftVersion: 1, title: 'Demo page' } })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved })).toMatchObject({ unchanged: true, coverUrl: null })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved, cover: null })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })

    // An update: after a save that kept og:image and sent the title, removing the cover is still a change.
    const created = await fake.page.save(htmlPath, { approvedFiles: approved, newPage: true, title: 'Demo page' })
    expect(created.coverUrl).toMatch(/^https:\/\/.*og\.png$/)
    const removed = await fake.page.save(htmlPath, { approvedFiles: approved, cover: null })
    expect(lastPut()).toMatchObject({ draftVersion: 1, title: 'Demo page', coverUrl: '' })
    expect(removed).toMatchObject({ unchanged: false, coverUrl: null, page: { draftVersion: 2 } })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved, cover: null })).toMatchObject({ unchanged: true, page: { draftVersion: 2 } })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved })).toMatchObject({ unchanged: true, coverUrl: null })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(3)
  })

  it('lets a new page take its title and cover from the document', async () => {
    const approved = await approveAll()
    await fake.page.save(htmlPath, { approvedFiles: approved, title: 'Custom', cover: 'https://cdn.test/c.png' })
    const created = await fake.page.save(htmlPath, { approvedFiles: approved, newPage: true })
    expect(lastPut()).toMatchObject({ draftVersion: 0, title: null, coverUrl: null })
    expect(created).toMatchObject({ unchanged: false, page: { draftVersion: 1, title: 'Demo page' } })
    expect(created.coverUrl).toMatch(/^https:\/\/.*og\.png$/)
    // Afterwards the title and cover Hub read are kept, so the next save is not a change.
    expect(await fake.page.save(htmlPath, { approvedFiles: approved })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })
  })

  it('keeps a title changed elsewhere and still refuses HTML edited elsewhere', async () => {
    const approved = await approveAll()
    const saved = await fake.page.save(htmlPath, { approvedFiles: approved })
    hub.editDraftElsewhere(saved.page.id, { title: 'Portal title' })
    expect(await fake.page.save(htmlPath, { approvedFiles: approved })).toMatchObject({ unchanged: true, page: { draftVersion: 2, title: 'Portal title' } })
    hub.editDraftElsewhere(saved.page.id, { html: '<p>edited</p>' })
    const error = await expectPageError(fake.page.save(htmlPath, { approvedFiles: approved }), PageErrorCode.DraftConflict)
    expect(error.details).toEqual({ draftVersion: 3, savedDraftVersion: 2 })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(1)
  })

  it('uploads HTML, CSS and script media through guiApi', async () => {
    const guiApi = { upload: async (inputs: string[]) => [{ origin: inputs[0], imgUrl: `https://gui.test/${path.basename(inputs[0])}` }] }
    const result = await fake.page.save(htmlPath, { approvedFiles: await approveAll(), guiApi })
    expect(fake.upload).not.toHaveBeenCalled()
    expect(result.uploaded.map(file => file.url).sort()).toEqual([
      'https://gui.test/a.png', 'https://gui.test/a@2x.png', 'https://gui.test/bg.png', 'https://gui.test/og.png'
    ])
    expect(String(lastPut().html)).toContain('body { background: url(https://gui.test/bg.png) }')
  })

  it('sends a given title and cover', async () => {
    await fake.page.save(htmlPath, { approvedFiles: await approveAll(), title: ' Custom ', cover: 'https://cdn.test/c.png' })
    expect(lastPut()).toMatchObject({ title: 'Custom', coverUrl: 'https://cdn.test/c.png' })
  })

  it('keeps local paths for failed uploads and still saves', async () => {
    fake = createFakeContext({ baseDir: path.join(directory, '.picgo'), hub, failUploads: new Map([['bg.png', 'denied']]) })
    const result = await fake.page.save(htmlPath, { approvedFiles: await approveAll() })
    expect(result.failed.map(file => [file.displayPath, file.reason])).toEqual([['./img/bg.png', 'denied']])
    expect(String(lastPut().html)).toContain('body { background: url(img/bg.png) }')
  })

  it('uses the content hash to recognise a lost save response', async () => {
    const approved = await approveAll()
    const saved = await fake.page.save(htmlPath, { approvedFiles: approved })
    await writeFile(path.join(directory, 'js', 'x.js'), 'export const x = 3')
    hub.lostResponses.add(`PUT /api/pages/${saved.page.id}/draft`)
    await expectPageError(fake.page.save(htmlPath, { approvedFiles: approved }), PageErrorCode.RequestFailed)
    const again = await fake.page.save(htmlPath, { approvedFiles: approved })
    expect(again).toMatchObject({ unchanged: true, page: { draftVersion: 2 } })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(2)
    expect(createHash('sha256').update(String(lastPut().html)).digest('hex')).toHaveLength(64)
  })

  it('refuses a page of the other source type', async () => {
    const saved = await fake.page.save(htmlPath, { approvedFiles: [] })
    hub.pages.get(saved.page.id)!.sourceType = 'markdown'
    const error = await expectPageError(fake.page.save(htmlPath, { approvedFiles: [] }), PageErrorCode.SourceTypeMismatch)
    expect(error.details).toEqual({ pageSourceType: 'markdown', fileSourceType: 'html' })
    expect((await fake.page.save(htmlPath, { approvedFiles: [], newPage: true })).page.sourceType).toBe(PageSourceType.Html)

    const markdownPath = path.join(directory, 'post.md')
    await writeFile(markdownPath, '# Post')
    const htmlPageId = (await fake.page.getStatus(htmlPath)).page.id
    await expectPageError(fake.page.bind(markdownPath, htmlPageId), PageErrorCode.SourceTypeMismatch)
  })

  it('checks the 20 MiB HTML limit before saving and maps Hub\'s PAGE_HTML_SIZE', async () => {
    await writeFile(path.join(directory, 'css', 'site.css'), `body { content: "${'x'.repeat(21 * 1024 * 1024)}" }`)
    const error = await expectPageError(fake.page.save(htmlPath, { approvedFiles: [] }), PageErrorCode.HtmlTooLarge)
    expect(error.details).toMatchObject({ limitBytes: 20 * 1024 * 1024 })
    expect(hub.pathCalls('PUT', '/draft')).toEqual([])

    await writeFile(path.join(directory, 'css', 'site.css'), 'body {}')
    const saved = await fake.page.save(htmlPath, { approvedFiles: [] })
    await writeFile(path.join(directory, 'css', 'site.css'), 'body { margin: 0 }')
    hub.failures.set(`PUT /api/pages/${saved.page.id}/draft`, hubError(413, 'PAGE_HTML_SIZE'))
    await expectPageError(fake.page.save(htmlPath, { approvedFiles: [] }), PageErrorCode.HtmlTooLarge)
  })

  it('counts inlined files as local changes before publishing', async () => {
    await fake.page.save(htmlPath, { approvedFiles: [] })
    expect((await fake.page.getStatus(htmlPath)).localChanged).toBe(false)
    await writeFile(path.join(directory, 'js', 'x.js'), 'export const x = 2')
    expect((await fake.page.getStatus(htmlPath)).localChanged).toBe(true)
    await expectPageError(fake.page.publish(htmlPath), PageErrorCode.LocalChanged)
  })

  it('reports computed paths and missing inlined files as warnings', async () => {
    await writeFile(path.join(directory, 'js', 'main.js'), 'const p = "img/" + name\nimport("./" + mod)')
    await writeFile(htmlPath, HTML.replace('css/site.css', 'css/none.css'))
    const scan = await fake.page.scan(htmlPath)
    expect(scan.warnings.map(warning => [warning.code, warning.file, warning.line])).toEqual([
      [PageScanWarningCode.InlineFailed, './index.html', undefined],
      [PageScanWarningCode.DynamicPath, './js/main.js', 2],
      [PageScanWarningCode.DynamicPath, './js/main.js', 1]
    ])
  })

  it('applies plugin scanners only to the source types they declare', async () => {
    const seen: string[] = []
    fake.page.referenceScanners.register('md-only', { scan: (context) => { seen.push(`md-only:${context.sourceType}`); return [] } })
    fake.page.referenceScanners.register('html-too', {
      sourceTypes: [PageSourceType.Html, PageSourceType.Markdown],
      scan: (context) => { seen.push(`html-too:${context.sourceType}`); return [] }
    })
    await fake.page.scan(htmlPath)
    expect(seen).toEqual(['html-too:html'])
  })
})
