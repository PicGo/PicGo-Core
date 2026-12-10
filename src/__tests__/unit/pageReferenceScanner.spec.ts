import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setCurrentPluginName } from '../../lib/LifecyclePlugins'
import { BUILT_IN_SCANNER_ID, PageReferenceScanners } from '../../lib/Cloud/services/page/referenceScanners'
import { PageAssetKind, PageFileStatus, PageReferenceSyntax, PageScanWarningCode } from '../../types'
import type { IPageReferenceScanContext, IPageReferenceScanner, IPageScannedReference } from '../../types'
import { createFakeContext, FakeHub } from './helpers/pageFixtures'
import type { IFakeContext } from './helpers/pageFixtures'

/** What an Obsidian plugin could register: `![[file]]` and `![[file|300]]` rewritten to syntax Pages renders. */
const obsidianScanner: IPageReferenceScanner = {
  scan: (context: IPageReferenceScanContext): IPageScannedReference[] => {
    const references: IPageScannedReference[] = []
    for (const match of context.maskedMarkdown.matchAll(/!\[\[([^\]|\n]+)(?:\|(\d+))?\]\]/g)) {
      const start = match.index ?? 0
      const end = start + match[0].length
      references.push({
        start,
        end,
        raw: context.markdown.slice(start, end),
        path: match[1].trim(),
        syntax: 'obsidian-embed',
        data: { width: match[2] ?? null }
      })
    }
    return references
  },
  rewrite: (reference: IPageScannedReference, url: string): string => {
    const { width } = reference.data as { width: string | null }
    if (/\.(mp4|webm|mov)$/i.test(reference.path)) return `<video src="${url}" controls></video>`
    return width ? `<img src="${url}" width="${width}">` : `![](${url})`
  }
}

/** Matches on the raw text, so it relies on the merge to drop references inside code. */
const rawEmbedScanner: IPageReferenceScanner = {
  scan: (context: IPageReferenceScanContext): IPageScannedReference[] => {
    return Array.from(context.markdown.matchAll(/!\[\[([^\]|\n]+)\]\]/g)).map(match => ({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      raw: match[0],
      path: match[1],
      syntax: 'raw-embed'
    }))
  }
}

let directory: string
let markdownPath: string
let fake: IFakeContext

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'picgo-page-scanners-'))
  await mkdir(path.join(directory, '.picgo'))
  await writeFile(path.join(directory, 'shot.png'), 'shot')
  await writeFile(path.join(directory, 'wide.png'), 'wide')
  await writeFile(path.join(directory, 'clip.mp4'), 'clip')
  await writeFile(path.join(directory, 'code.png'), 'code')
  markdownPath = path.join(directory, 'vault.md')
  fake = createFakeContext({ baseDir: path.join(directory, '.picgo'), hub: new FakeHub() })
})

afterEach(async () => {
  setCurrentPluginName(null)
  await rm(directory, { recursive: true, force: true })
})

describe('PageReferenceScanners', () => {
  it('starts with the built-in scanner, registers in order and refuses duplicates', () => {
    const registry = new PageReferenceScanners()
    expect(registry.getIdList()).toEqual([BUILT_IN_SCANNER_ID])
    registry.register('obsidian', obsidianScanner)
    expect(registry.getIdList()).toEqual([BUILT_IN_SCANNER_ID, 'obsidian'])
    expect(registry.get('obsidian')).toBe(obsidianScanner)
    expect(() => registry.register('obsidian', obsidianScanner)).toThrow(TypeError)
    expect(() => registry.register('broken', {} as IPageReferenceScanner)).toThrow(TypeError)
    expect(registry.getName()).toBe('pageReferenceScanner')
  })

  it('unregisters by owning plugin name or by ID, but keeps the built-in scanner', () => {
    const registry = new PageReferenceScanners()
    setCurrentPluginName('picgo-plugin-obsidian')
    registry.register('obsidian', obsidianScanner)
    registry.register('obsidian-raw', rawEmbedScanner)
    setCurrentPluginName(null)
    registry.register('standalone', rawEmbedScanner)

    registry.unregister('picgo-plugin-obsidian')
    expect(registry.getIdList()).toEqual([BUILT_IN_SCANNER_ID, 'standalone'])
    registry.unregister('standalone')
    registry.unregister(BUILT_IN_SCANNER_ID)
    expect(registry.getIdList()).toEqual([BUILT_IN_SCANNER_ID])
  })
})

describe('reference scanners in the page workflow', () => {
  it('detects, uploads and rewrites Obsidian embeds to syntax Pages renders', async () => {
    const markdown = [
      '# Vault note',
      '',
      '![[shot.png]] and ![[wide.png|300]]',
      '',
      '![[clip.mp4]] ![[missing.png]]',
      '',
      '```',
      '![[code.png]]',
      '```',
      '![std](./shot.png)'
    ].join('\r\n')
    await writeFile(markdownPath, markdown)
    fake.ctx.helper.pageReferenceScanner.register('obsidian', obsidianScanner)

    const scan = await fake.page.scan(markdownPath)
    expect(scan.warnings).toEqual([])
    const byPath = Object.fromEntries(scan.files.map(file => [file.displayPath, file]))
    expect(Object.keys(byPath).sort()).toEqual(['./clip.mp4', './missing.png', './shot.png', './wide.png'])
    expect(byPath['./shot.png'].references.map(reference => [reference.scanner, reference.syntax, reference.line])).toEqual([
      ['markdown', PageReferenceSyntax.MarkdownImage, 10],
      ['obsidian', 'obsidian-embed', 3]
    ].sort((a, b) => Number(a[2]) - Number(b[2])))
    expect(byPath['./clip.mp4']).toMatchObject({ kind: PageAssetKind.Video, status: PageFileStatus.Ready })
    expect(byPath['./missing.png'].status).toBe(PageFileStatus.Missing)

    const result = await fake.page.save(markdownPath, {
      approvedFiles: scan.files.filter(file => file.status === PageFileStatus.Ready).map(file => file.path)
    })
    const urls = Object.fromEntries([...result.uploaded, ...result.cached].map(file => [file.displayPath, file.url]))
    const expected = markdown
      .replace('![[shot.png]]', `![](${urls['./shot.png']})`)
      .replace('![[wide.png|300]]', `<img src="${urls['./wide.png']}" width="300">`)
      .replace('![[clip.mp4]]', `<video src="${urls['./clip.mp4']}" controls></video>`)
      .replace('![std](./shot.png)', `![std](${urls['./shot.png']})`)
    expect(await readFile(path.join(directory, 'vault.picgo.md'), 'utf8')).toBe(expected)
    expect(fake.upload).toHaveBeenCalledTimes(3)
  })

  it('drops references inside skipped ranges even when a scanner ignores the mask', async () => {
    await writeFile(markdownPath, 'Use `![[code.png]]` like this:\n\n```\n![[code.png]]\n```\n\n![[shot.png]]\n')
    fake.ctx.helper.pageReferenceScanner.register('raw', rawEmbedScanner)
    const scan = await fake.page.scan(markdownPath)
    expect(scan.files.map(file => file.displayPath)).toEqual(['./shot.png'])
  })

  it('lets the earlier scanner win overlapping references', async () => {
    await writeFile(markdownPath, '![a](./shot.png)\n')
    const greedy: IPageReferenceScanner = {
      scan: (context) => [{ start: 0, end: 16, raw: context.markdown.slice(0, 16), path: './wide.png', syntax: 'greedy' }],
      rewrite: () => 'REPLACED'
    }
    fake.ctx.helper.pageReferenceScanner.register('greedy', greedy)
    const scan = await fake.page.scan(markdownPath)
    expect(scan.files.map(file => [file.displayPath, file.references[0].scanner])).toEqual([['./shot.png', 'markdown']])
  })

  it('isolates failing scanners, invalid references and failing rewrites', async () => {
    await writeFile(markdownPath, '![a](./shot.png) ![[wide.png]]\n')
    fake.ctx.helper.pageReferenceScanner.register('throws', { scan: () => { throw new Error('scanner exploded') } })
    fake.ctx.helper.pageReferenceScanner.register('invalid', {
      scan: () => [{ start: 0, end: 3, raw: 'nope', path: './shot.png', syntax: 'invalid' }]
    })
    fake.ctx.helper.pageReferenceScanner.register('bad-rewrite', {
      scan: (context) => obsidianScanner.scan(context),
      rewrite: () => { throw new Error('rewrite exploded') }
    })

    const scan = await fake.page.scan(markdownPath)
    expect(scan.warnings).toEqual([
      { code: PageScanWarningCode.ScannerFailed, scanner: 'throws', message: 'scanner exploded' },
      expect.objectContaining({ code: PageScanWarningCode.InvalidReference, scanner: 'invalid' })
    ])
    expect(scan.files.map(file => file.displayPath)).toEqual(['./shot.png', './wide.png'])

    const result = await fake.page.save(markdownPath, { approvedFiles: scan.files.map(file => file.path) })
    expect(result.warnings).toEqual(expect.arrayContaining([
      { code: PageScanWarningCode.RewriteFailed, scanner: 'bad-rewrite', message: 'rewrite exploded' }
    ]))
    const saved = await readFile(path.join(directory, 'vault.picgo.md'), 'utf8')
    expect(saved).toMatch(/^!\[a\]\(https:\/\/img\.example\.test\/.+shot\.png\) !\[\[wide\.png\]\]\n$/)
  })

  it('stops finding a syntax once its scanner is unregistered', async () => {
    await writeFile(markdownPath, '![[shot.png]]\n')
    setCurrentPluginName('picgo-plugin-obsidian')
    fake.ctx.helper.pageReferenceScanner.register('obsidian', obsidianScanner)
    setCurrentPluginName(null)
    expect((await fake.page.scan(markdownPath)).files).toHaveLength(1)
    fake.ctx.helper.pageReferenceScanner.unregister('picgo-plugin-obsidian')
    expect((await fake.page.scan(markdownPath)).files).toEqual([])
  })
})
