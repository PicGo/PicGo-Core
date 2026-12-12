import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import axios from 'axios'
import type { AxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PageError } from '../../lib/Cloud/services/page/errors'
import { getLocalCopyPath } from '../../lib/Cloud/services/page/PageService'
import {
  PageAssetKind,
  PageErrorCode,
  PageFileStatus,
  PageReferenceSyntax,
  PageSkipReason,
  PageStatus,
  PageUploadStage
} from '../../types'
import type { IImgInfo, IPageSaveResult, IPageUploadProgress } from '../../types'
import { IBuildInEvent } from '../../utils/enum'
import { createFakeContext, FakeHub, hubError } from './helpers/pageFixtures'
import type { IFakeContext } from './helpers/pageFixtures'

let directory: string
let baseDir: string
let markdownPath: string
let hub: FakeHub

type IFakeListRequest = AxiosRequestConfig & { method: string, url: string, params?: Record<string, unknown> }

const MARKDOWN = [
  '\uFEFF# Release notes',
  '',
  '![Shot *one*](./img/shot.png "The shot") and <img src="./img/logo.png" width=20>',
  '',
  '[clip](./media/clip.mp4)',
  '',
  '![missing](./img/missing.png) ![remote](https://cdn.test/r.png) ![doc](./notes.pdf)',
  '',
  '```',
  '![code](./img/code.png)',
  '```',
  '![again][shot]',
  '',
  '[shot]: ./img/shot.png'
].join('\r\n')

const writeFixture = async (): Promise<void> => {
  await mkdir(path.join(directory, 'img'))
  await mkdir(path.join(directory, 'media'))
  await writeFile(path.join(directory, 'img', 'shot.png'), 'shot')
  await writeFile(path.join(directory, 'img', 'logo.png'), 'logo')
  await writeFile(path.join(directory, 'img', 'code.png'), 'code')
  await writeFile(path.join(directory, 'media', 'clip.mp4'), 'clip')
  await writeFile(path.join(directory, 'notes.pdf'), 'pdf')
  await writeFile(path.join(directory, 'cover.jpg'), 'cover')
  await writeFile(markdownPath, MARKDOWN)
}

const setup = (options: Partial<Parameters<typeof createFakeContext>[0]> = {}): IFakeContext => {
  return createFakeContext({ baseDir, hub, ...options })
}

const approveAll = async (fake: IFakeContext): Promise<string[]> => {
  const scan = await fake.page.scan(markdownPath)
  return scan.files.filter(file => file.status === PageFileStatus.Ready).map(file => file.path)
}

const expectPageError = async (promise: Promise<unknown>, code: PageErrorCode): Promise<PageError> => {
  const error = await promise.catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(PageError)
  expect((error as PageError).code).toBe(code)
  return error as PageError
}

const lastDraft = (): Record<string, unknown> => {
  const calls = hub.pathCalls('PUT', '/draft')
  return calls[calls.length - 1].data ?? {}
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'picgo-page-service-'))
  baseDir = path.join(directory, '.picgo')
  await mkdir(baseDir)
  markdownPath = path.join(directory, 'notes.md')
  hub = new FakeHub()
  await writeFixture()
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('scan', () => {
  it('lists local files with kind, size, status and references', async () => {
    const scan = await setup().page.scan(markdownPath)
    expect(scan.suggestedTitle).toBe('Release notes')
    expect(scan.uploader).toEqual({ type: 'github', configId: null, configName: null })
    const byPath = Object.fromEntries(scan.files.map(file => [file.displayPath, file]))
    expect(Object.keys(byPath).sort()).toEqual(['./img/logo.png', './img/missing.png', './img/shot.png', './media/clip.mp4', './notes.pdf'])
    expect(byPath['./img/shot.png']).toMatchObject({ kind: PageAssetKind.Image, status: PageFileStatus.Ready, size: 4, cachedUrl: null })
    expect(byPath['./img/shot.png'].references.map(reference => reference.syntax)).toEqual([
      PageReferenceSyntax.MarkdownImage, PageReferenceSyntax.ReferenceDefinition
    ])
    expect(byPath['./img/logo.png'].references[0]).toMatchObject({ syntax: PageReferenceSyntax.HtmlAttribute, tagName: 'img', line: 3 })
    expect(byPath['./media/clip.mp4']).toMatchObject({ kind: PageAssetKind.Video, status: PageFileStatus.Ready })
    expect(byPath['./img/missing.png']).toMatchObject({ status: PageFileStatus.Missing, size: null })
    expect(byPath['./notes.pdf']).toMatchObject({ kind: PageAssetKind.Other, status: PageFileStatus.Unsupported })
    expect(hub.calls).toEqual([])
  })

  it('includes a local cover and rejects missing or non-image covers', async () => {
    const fake = setup()
    const scan = await fake.page.scan(markdownPath, { cover: './cover.jpg' })
    expect(scan.files.find(file => file.isCover)).toMatchObject({ displayPath: './cover.jpg', kind: PageAssetKind.Image })
    expect((await fake.page.scan(markdownPath, { cover: 'https://cdn.test/c.png' })).coverUrl).toBe('https://cdn.test/c.png')
    await expectPageError(fake.page.scan(markdownPath, { cover: './nope.png' }), PageErrorCode.CoverNotFound)
    await expectPageError(fake.page.scan(markdownPath, { cover: './notes.pdf' }), PageErrorCode.CoverUnsupported)
  })

  it('fails with a typed error for unreadable Markdown', async () => {
    await expectPageError(setup().page.scan(path.join(directory, 'nope.md')), PageErrorCode.SourceUnreadable)
    await writeFile(markdownPath, Buffer.from([0xff, 0xfe, 0x00]))
    await expectPageError(setup().page.scan(markdownPath), PageErrorCode.SourceUnreadable)
  })
})

describe('save', () => {
  it('uploads approved files with ctx.upload, rewrites references and saves the draft', async () => {
    const fake = setup()
    const progress: IPageUploadProgress[] = []
    fake.ctx.on(IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS, (payload: IPageUploadProgress) => progress.push(payload))
    const result = await fake.page.save(markdownPath, {
      approvedFiles: [...await approveAll(fake), path.join(directory, 'cover.jpg')], cover: './cover.jpg'
    })

    expect(fake.upload).toHaveBeenCalledTimes(4)
    expect(fake.upload.mock.calls.map(call => path.basename(call[0][0]))).toEqual(['shot.png', 'logo.png', 'clip.mp4', 'cover.jpg'])
    expect(fake.upload.mock.calls[0][1]).toBeUndefined()
    const urls = Object.fromEntries(result.uploaded.map(file => [file.displayPath, file.url]))
    expect(Object.keys(urls).sort()).toEqual(['./cover.jpg', './img/logo.png', './img/shot.png', './media/clip.mp4'])
    expect(result.missing.map(file => file.displayPath)).toEqual(['./img/missing.png'])
    expect(result.skipped).toEqual([expect.objectContaining({ displayPath: './notes.pdf', reason: PageSkipReason.Unsupported })])
    expect(result.failed).toEqual([])
    expect(result.coverUrl).toBe(urls['./cover.jpg'])

    const expected = MARKDOWN
      .replace('(./img/shot.png "The shot")', `(${urls['./img/shot.png']} "The shot")`)
      .replace('src="./img/logo.png"', `src="${urls['./img/logo.png']}"`)
      .replace('(./media/clip.mp4)', `(${urls['./media/clip.mp4']})`)
      .replace('[shot]: ./img/shot.png', `[shot]: ${urls['./img/shot.png']}`)
    const draft = lastDraft()
    expect(draft).toEqual({ draftVersion: 0, title: 'Release notes', markdown: expected.slice(1), coverUrl: urls['./cover.jpg'] })

    // The original file is untouched and the local copy keeps the BOM and CRLF line endings.
    expect(await readFile(markdownPath, 'utf8')).toBe(MARKDOWN)
    expect(result.localCopyPath).toBe(path.join(directory, 'notes.picgo.md'))
    expect(await readFile(path.join(directory, 'notes.picgo.md'), 'utf8')).toBe(expected)

    expect(result.page).toMatchObject({
      title: 'Release notes',
      status: PageStatus.Draft,
      draftVersion: 1,
      previewUrl: expect.stringMatching(/\/preview$/),
      draftUrl: expect.stringContaining('/pages/'),
      publicUrl: null,
      coverUrl: urls['./cover.jpg']
    })
    expect(progress.map(item => [item.index, item.total, item.stage])).toEqual([
      [1, 4, PageUploadStage.Uploading], [1, 4, PageUploadStage.Uploaded],
      [2, 4, PageUploadStage.Uploading], [2, 4, PageUploadStage.Uploaded],
      [3, 4, PageUploadStage.Uploading], [3, 4, PageUploadStage.Uploaded],
      [4, 4, PageUploadStage.Uploading], [4, 4, PageUploadStage.Uploaded]
    ])
  })

  it('uploads media behind inline links and leaves other links untouched', async () => {
    await writeFile(path.join(directory, 'media', 'talk.mp3'), 'talk')
    const markdown = [
      'See the [demo](./media/clip.mp4) here and read [the notes](./notes.pdf).',
      '',
      '- also [the talk][talk] and [home](https://picgo.app)',
      '',
      '[talk]: ./media/talk.mp3'
    ].join('\n')
    await writeFile(markdownPath, markdown)
    const fake = setup()
    const scan = await fake.page.scan(markdownPath)
    expect(scan.files.map(file => [file.displayPath, file.kind, file.references.map(reference => reference.syntax)])).toEqual([
      ['./media/clip.mp4', PageAssetKind.Video, [PageReferenceSyntax.MediaLink]],
      ['./media/talk.mp3', PageAssetKind.Audio, [PageReferenceSyntax.ReferenceDefinition]]
    ])
    const result = await fake.page.save(markdownPath, { approvedFiles: scan.files.map(file => file.path) })
    const urls = Object.fromEntries(result.uploaded.map(file => [file.displayPath, file.url]))
    expect(lastDraft().markdown).toBe(markdown
      .replace('(./media/clip.mp4)', `(${urls['./media/clip.mp4']})`)
      .replace('[talk]: ./media/talk.mp3', `[talk]: ${urls['./media/talk.mp3']}`))
    expect(fake.upload).toHaveBeenCalledTimes(2)
  })

  it('uploads through guiApi when the desktop app passes it, and never through ctx.upload', async () => {
    const fake = setup({ config: { 'picBed.uploader': 'smms' } })
    const approved = await approveAll(fake)
    let count = 0
    const guiApi = {
      upload: vi.fn(async (inputs: string[]): Promise<IImgInfo[]> => {
        const name = path.basename(inputs[0])
        if (name === 'logo.png') return [{ fileName: name, origin: inputs[0] }]
        if (name === 'clip.mp4') throw new Error('GUI upload cancelled')
        count++
        // A GUI may return more than one item; the one whose origin is the input wins.
        return [{ fileName: 'other', origin: '/elsewhere.png', imgUrl: 'https://wrong.test/x' }, { fileName: name, origin: inputs[0], imgUrl: `https://gui.test/${count}/${name}` }]
      })
    }
    const result = await fake.page.save(markdownPath, { approvedFiles: approved, guiApi })
    expect(fake.upload).not.toHaveBeenCalled()
    expect(guiApi.upload.mock.calls.map(call => call[0].map(input => path.basename(input)))).toEqual([['shot.png'], ['logo.png'], ['clip.mp4']])
    // No option was requested, so the app gets none and uses its current uploader.
    expect(guiApi.upload.mock.calls.every(call => call.length === 1)).toBe(true)
    expect(result.uploaded).toEqual([expect.objectContaining({ displayPath: './img/shot.png', url: 'https://gui.test/1/shot.png' })])
    expect(result.failed.map(file => [file.displayPath, file.reason])).toEqual([
      ['./img/logo.png', 'CLOUD_PAGE_UPLOAD_NO_RESULT'],
      ['./media/clip.mp4', 'GUI upload cancelled']
    ])
    expect(String(lastDraft().markdown)).toContain('(https://gui.test/1/shot.png "The shot")')
    // The cache key uses the current uploader, and later saves reuse it.
    expect((await fake.page.scan(markdownPath)).uploader.type).toBe('smms')
    const again = await fake.page.save(markdownPath, { approvedFiles: [path.join(directory, 'img', 'shot.png')], guiApi })
    expect(again.cached.map(file => file.url)).toEqual(['https://gui.test/1/shot.png'])
    expect(guiApi.upload).toHaveBeenCalledTimes(3)
  })

  it('passes a requested uploader to guiApi and keys the cache with it', async () => {
    const fake = setup()
    const shot = path.join(directory, 'img', 'shot.png')
    const guiApi = {
      upload: vi.fn(async (inputs: string[]): Promise<IImgInfo[]> => [{ origin: inputs[0], imgUrl: `https://gui.test/${path.basename(inputs[0])}` }])
    }
    expect((await fake.page.scan(markdownPath, { uploader: 'smms' })).uploader).toEqual({ type: 'smms', configId: 'smms-1', configName: 'Default' })
    const result = await fake.page.save(markdownPath, { approvedFiles: [shot], guiApi, uploader: 'smms' })
    expect(result.uploaded.map(file => file.url)).toEqual(['https://gui.test/shot.png'])
    expect(guiApi.upload).toHaveBeenCalledWith([shot], { uploader: 'smms', configName: undefined, configId: undefined })
    expect(fake.upload).not.toHaveBeenCalled()
    // The URL is cached for the requested uploader, not for the current one.
    expect((await fake.page.scan(markdownPath, { uploader: 'smms' })).files.find(file => file.path === shot)?.cachedUrl).toBe('https://gui.test/shot.png')
    expect((await fake.page.scan(markdownPath)).files.find(file => file.path === shot)?.cachedUrl).toBeNull()
    // Unknown options fail before anything is uploaded, as without guiApi.
    await expect(fake.page.save(markdownPath, { approvedFiles: [shot], guiApi, uploader: 'nope' })).rejects.toMatchObject({ code: 'UNKNOWN_UPLOADER' })
    expect(guiApi.upload).toHaveBeenCalledTimes(1)
  })

  it('keeps local paths for files that were not approved', async () => {
    const fake = setup()
    const result = await fake.page.save(markdownPath, { approvedFiles: [path.join(directory, 'img', 'logo.png')] })
    expect(result.uploaded.map(file => file.displayPath)).toEqual(['./img/logo.png'])
    expect(result.skipped.filter(file => file.reason === PageSkipReason.NotApproved).map(file => file.displayPath).sort())
      .toEqual(['./img/shot.png', './media/clip.mp4'])
    const markdown = String(lastDraft().markdown)
    expect(markdown).toContain('![Shot *one*](./img/shot.png "The shot")')
    expect(markdown).not.toContain('./img/logo.png')
  })

  it('saves the page when some uploads fail and reports them', async () => {
    const fake = setup({ failUploads: new Map([['shot.png', 'Bucket is full']]) })
    const result = await fake.page.save(markdownPath, { approvedFiles: await approveAll(fake) })
    expect(result.failed).toEqual([expect.objectContaining({ displayPath: './img/shot.png', reason: 'Bucket is full' })])
    expect(result.uploaded.map(file => file.displayPath).sort()).toEqual(['./img/logo.png', './media/clip.mp4'])
    const markdown = String(lastDraft().markdown)
    expect(markdown).toContain('(./img/shot.png "The shot")')
    expect(markdown).toContain('[shot]: ./img/shot.png')
    expect(result.page.draftVersion).toBe(1)
  })

  it('asks an approver callback with the fresh scan and cancels on false', async () => {
    const fake = setup()
    const approver = vi.fn(() => false as const)
    await expectPageError(fake.page.save(markdownPath, { approvedFiles: approver }), PageErrorCode.Cancelled)
    expect(approver).toHaveBeenCalledWith(expect.objectContaining({ markdownPath: expect.stringMatching(/notes\.md$/) }))
    expect(fake.upload).not.toHaveBeenCalled()
    expect(hub.pathCalls('POST')).toEqual([])
  })

  it('reuses cached URLs on later saves and uploads again when forced or the uploader changes', async () => {
    const fake = setup()
    const approved = await approveAll(fake)
    const first = await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(3)

    const scan = await fake.page.scan(markdownPath)
    expect(scan.files.filter(file => file.cachedUrl !== null)).toHaveLength(3)
    const second = await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(3)
    expect(second.uploaded).toEqual([])
    expect(second.cached.map(file => file.url).sort()).toEqual(first.uploaded.map(file => file.url).sort())
    // An unchanged draft is not saved again, so its version stays.
    expect(second).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })

    await fake.page.save(markdownPath, { approvedFiles: approved, forceUpload: true })
    expect(fake.upload).toHaveBeenCalledTimes(6)

    fake.config['picBed.uploader'] = 'smms'
    const switched = await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(9)
    expect(switched.uploaded.every(file => file.url.includes('/smms/'))).toBe(true)

    // Back on GitHub, but with another repository: a different configuration uploads again.
    fake.config['picBed.uploader'] = 'github'
    fake.config['picBed.github'] = { repo: 'me/other' }
    await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(12)
    fake.config['picBed.github'] = { repo: 'me/images' }
    await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(12)
  })

  it('keys the PicGo Cloud cache by the signed-in Cloud account', async () => {
    const fake = setup({ config: { 'picBed.uploader': 'picgo-cloud' } })
    const approved = await approveAll(fake)
    await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(3)

    // Same account, same files and uploader configuration: cache hit.
    expect((await fake.page.scan(markdownPath)).files.filter(file => file.cachedUrl !== null)).toHaveLength(3)
    const again = await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(3)
    expect(again.cached).toHaveLength(3)

    // Another Cloud account must not reuse the first account's media URLs.
    hub.userId = 'user-2'
    expect((await fake.page.scan(markdownPath)).files.every(file => file.cachedUrl === null)).toBe(true)
    const other = await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(6)
    expect(other.uploaded).toHaveLength(3)
    expect(other.cached).toEqual([])

    // Switching back finds the first account's entries again.
    hub.userId = 'user-1'
    await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(6)
  })

  it('does not tie other uploaders to the Cloud account', async () => {
    const fake = setup()
    const approved = await approveAll(fake)
    await fake.page.save(markdownPath, { approvedFiles: approved })
    hub.userId = 'user-2'
    const result = await fake.page.save(markdownPath, { approvedFiles: approved })
    expect(fake.upload).toHaveBeenCalledTimes(3)
    expect(result.cached).toHaveLength(3)
  })

  it('uploads identical content once within a save', async () => {
    await writeFile(path.join(directory, 'img', 'copy.png'), 'shot')
    await writeFile(markdownPath, '![a](img/shot.png) ![b](img/copy.png)')
    const fake = setup()
    const result = await fake.page.save(markdownPath, { approvedFiles: await approveAll(fake) })
    expect(fake.upload).toHaveBeenCalledTimes(1)
    expect(result.uploaded).toHaveLength(1)
    expect(result.cached).toEqual([expect.objectContaining({ displayPath: './img/copy.png', url: result.uploaded[0].url })])
  })

  it('does not write the local copy when the config switch is off or for a .picgo.md source', async () => {
    const fake = setup({ config: { 'settings.picgoCloud.pageLocalCopy': false } })
    const result = await fake.page.save(markdownPath, { approvedFiles: [] })
    expect(result.localCopyPath).toBeNull()
    await expect(access(path.join(directory, 'notes.picgo.md'))).rejects.toThrow()
    expect((await fake.page.save(markdownPath, { approvedFiles: [], localCopy: true })).localCopyPath).not.toBeNull()
    expect(getLocalCopyPath('/a/post.markdown')).toBe(path.join('/a', 'post.picgo.md'))
    expect(getLocalCopyPath('/a/post.picgo.md')).toBeNull()
  })

  it('keeps the cover unless a new one is given or it is removed', async () => {
    const fake = setup()
    await fake.page.save(markdownPath, { approvedFiles: [], cover: 'https://cdn.test/cover.png' })
    expect(lastDraft().coverUrl).toBe('https://cdn.test/cover.png')
    expect(await fake.page.save(markdownPath, { approvedFiles: [] })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })
    await writeFile(markdownPath, '# Release notes\n\nMore')
    await fake.page.save(markdownPath, { approvedFiles: [] })
    expect(lastDraft().coverUrl).toBe('https://cdn.test/cover.png')
    await fake.page.save(markdownPath, { approvedFiles: [], cover: null })
    expect(lastDraft().coverUrl).toBeNull()
  })

  it('passes the uploader option to ctx.upload and keys the cache by it', async () => {
    const fake = setup()
    const scan = await fake.page.scan(markdownPath, { uploader: 'smms' })
    expect(scan.uploader).toEqual({ type: 'smms', configId: 'smms-1', configName: 'Default' })
    await fake.page.save(markdownPath, { approvedFiles: [path.join(directory, 'img', 'logo.png')], uploader: 'smms' })
    expect(fake.upload).toHaveBeenCalledWith([path.join(directory, 'img', 'logo.png')], { uploader: 'smms', configName: undefined, configId: undefined })
    expect((await fake.page.scan(markdownPath)).files.find(file => file.displayPath === './img/logo.png')?.cachedUrl).toBeNull()
    await expect(fake.page.scan(markdownPath, { uploader: 'nope' })).rejects.toMatchObject({ code: 'UNKNOWN_UPLOADER' })
  })

  it('uses the title option over the heading', async () => {
    const fake = setup()
    await fake.page.save(markdownPath, { approvedFiles: [], title: '  Custom  ' })
    expect(lastDraft().title).toBe('Custom')
  })

  it('does not count an omitted title as a change after a save that gave it', async () => {
    const fake = setup()
    const saved = await fake.page.save(markdownPath, { approvedFiles: [], title: 'Release notes' })
    expect(await fake.page.save(markdownPath, { approvedFiles: [] })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })
    // Another client, such as the desktop app, with its own binding to the same page.
    const other = setup({ baseDir: path.join(directory, '.other') })
    await other.page.bind(markdownPath, saved.page.id)
    expect(await other.page.save(markdownPath, { approvedFiles: [] })).toMatchObject({ unchanged: true, page: { draftVersion: 1 } })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(1)
  })

  it('keeps the page title on updates unless one is given', async () => {
    const fake = setup()
    await fake.page.save(markdownPath, { approvedFiles: [], title: 'Custom' })
    // A changed first heading does not change the title of an existing page.
    await writeFile(markdownPath, '# Renamed\n\nMore')
    const updated = await fake.page.save(markdownPath, { approvedFiles: [] })
    expect(updated).toMatchObject({ unchanged: false, page: { draftVersion: 2, title: 'Custom' } })
    expect(lastDraft().title).toBe('Custom')
    // The same title given again is not a change; a different one is.
    expect(await fake.page.save(markdownPath, { approvedFiles: [], title: ' Custom ' })).toMatchObject({ unchanged: true, page: { draftVersion: 2 } })
    expect(await fake.page.save(markdownPath, { approvedFiles: [], title: 'Renamed' })).toMatchObject({ unchanged: false, page: { draftVersion: 3, title: 'Renamed' } })
    // A new page takes the title from the document again.
    expect((await fake.page.save(markdownPath, { approvedFiles: [], newPage: true })).page).toMatchObject({ draftVersion: 1, title: 'Renamed' })
    await writeFile(markdownPath, '# Fresh\n')
    expect((await fake.page.save(markdownPath, { approvedFiles: [], newPage: true })).page.title).toBe('Fresh')
  })

  it('keeps a title or cover changed elsewhere without a conflict', async () => {
    const fake = setup()
    const saved = await fake.page.save(markdownPath, { approvedFiles: [] })
    hub.editDraftElsewhere(saved.page.id, { title: 'Portal title', coverUrl: 'https://cdn.test/portal.png' })
    const again = await fake.page.save(markdownPath, { approvedFiles: [] })
    expect(again).toMatchObject({ unchanged: true, coverUrl: 'https://cdn.test/portal.png', page: { draftVersion: 2, title: 'Portal title' } })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(1)
    expect((await fake.page.getStatus(markdownPath)).draftChanged).toBe(false)
  })

  it('refuses to overwrite a draft edited elsewhere before uploading anything', async () => {
    const fake = setup()
    const saved = await fake.page.save(markdownPath, { approvedFiles: [] })
    hub.editElsewhere(saved.page.id, 'portal edit')
    const error = await expectPageError(fake.page.save(markdownPath, { approvedFiles: await approveAll(fake) }), PageErrorCode.DraftConflict)
    expect(error.details).toEqual({ draftVersion: 2, savedDraftVersion: 1 })
    expect(fake.upload).not.toHaveBeenCalled()
    const replaced = await fake.page.save(markdownPath, { approvedFiles: [], replaceCloudDraft: true })
    expect(replaced.page.draftVersion).toBe(3)
  })

  it('treats a save whose response was lost as its own, not as a conflict', async () => {
    const fake = setup()
    const saved = await fake.page.save(markdownPath, { approvedFiles: [] })
    await writeFile(markdownPath, '# Release notes\n\nMore')
    // Hub stores the draft, but the response never arrives.
    hub.lostResponses.add(`PUT /api/pages/${saved.page.id}/draft`)
    await expectPageError(fake.page.save(markdownPath, { approvedFiles: [] }), PageErrorCode.RequestFailed)
    const again = await fake.page.save(markdownPath, { approvedFiles: [] })
    expect(again).toMatchObject({ unchanged: true, page: { draftVersion: 2 } })
    expect(hub.pathCalls('PUT', '/draft')).toHaveLength(2)
    expect((await fake.page.getStatus(markdownPath)).draftChanged).toBe(false)
  })

  it('accepts the draft digest of a binding written by an older version', async () => {
    const fake = setup()
    const saved = await fake.page.save(markdownPath, { approvedFiles: [] })
    await writeFile(markdownPath, '# Release notes\n\nMore')
    hub.lostResponses.add(`PUT /api/pages/${saved.page.id}/draft`)
    await expectPageError(fake.page.save(markdownPath, { approvedFiles: [] }), PageErrorCode.RequestFailed)
    // Before 3.3.4 the Markdown digest also covered the title and cover.
    const bindings = path.join(baseDir, 'cloud-pages')
    const file = path.join(bindings, (await readdir(bindings)).find(name => name.endsWith('.json')) ?? '')
    const binding = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    const legacy = createHash('sha256').update(JSON.stringify(['Release notes', '# Release notes\n\nMore', null]), 'utf8').digest('hex')
    await writeFile(file, JSON.stringify({ ...binding, acknowledgedDraft: legacy }))
    expect(await fake.page.save(markdownPath, { approvedFiles: [] })).toMatchObject({ unchanged: true, page: { draftVersion: 2 } })
  })

  it('creates pages idempotently and keeps the old binding when a new page hits the limit', async () => {
    const fake = setup()
    const first = await fake.page.save(markdownPath, { approvedFiles: [] })
    hub.pageLimit = 1
    await expectPageError(fake.page.save(markdownPath, { approvedFiles: [], newPage: true }), PageErrorCode.CountLimit)
    expect((await fake.page.getStatus(markdownPath)).page.id).toBe(first.page.id)
  })

  it('refuses accounts without page authoring before uploading', async () => {
    hub.pageAuthoringEnabled = false
    const fake = setup()
    await expectPageError(fake.page.save(markdownPath, { approvedFiles: await approveAll(fake) }), PageErrorCode.AuthoringDisabled)
    expect(fake.upload).not.toHaveBeenCalled()

    hub.pageAuthoringEnabled = undefined
    hub.forbidPages = true
    const error = await expectPageError(fake.page.save(markdownPath, { approvedFiles: [] }), PageErrorCode.AuthoringDisabled)
    expect(error).toMatchObject({ status: 403, apiCode: 'FORBIDDEN' })
  })

  it('requires a login token', async () => {
    const fake = setup({ config: { 'settings.picgoCloud.token': '' } })
    await expectPageError(fake.page.save(markdownPath, { approvedFiles: [] }), PageErrorCode.LoginRequired)
    expect(hub.calls).toEqual([])
  })

  it('keeps bindings per account', async () => {
    const fake = setup()
    await fake.page.save(markdownPath, { approvedFiles: [] })
    hub.userId = 'user-2'
    await expectPageError(fake.page.getStatus(markdownPath), PageErrorCode.NotBound)
  })
})

describe('status, publish and withdraw', () => {
  let fake: IFakeContext
  let saved: IPageSaveResult

  beforeEach(async () => {
    fake = setup()
    saved = await fake.page.save(markdownPath, { approvedFiles: [] })
  })

  it('reports status with local and remote changes', async () => {
    expect(await fake.page.getStatus(markdownPath)).toMatchObject({
      page: { id: saved.page.id, draftVersion: 1 }, pending: null, draftChanged: false, localChanged: false
    })
    await writeFile(markdownPath, '# changed')
    hub.editElsewhere(saved.page.id, 'portal')
    expect(await fake.page.getStatus(markdownPath)).toMatchObject({ draftChanged: true, localChanged: true })
  })

  it('publishes the saved draft with version checks', async () => {
    const result = await fake.page.publish(markdownPath, { expectedDraftVersion: 1, expectedPublicationVersion: 0 })
    expect(hub.pathCalls('POST', '/publish')[0].data).toEqual({
      key: expect.stringMatching(/^[0-9a-f-]{36}$/), publicationVersion: 0, draftVersion: 1
    })
    expect(result.page).toMatchObject({
      status: PageStatus.Online, online: true, publicationVersion: 1, lastPublishedDraftVersion: 1, hasUnpublishedChanges: false,
      publicUrl: `https://pages.example.test/p/abcdefgh/${saved.page.id}`
    })
    expect(result.cacheWindowSeconds).toBe(60)

    const withdrawn = await fake.page.withdraw(markdownPath, { expectedPublicationVersion: 1 })
    expect(withdrawn.page).toMatchObject({ status: PageStatus.Offline, online: false, publicationVersion: 2 })
    // Withdrawing an offline page is a no-op.
    await fake.page.withdraw(markdownPath)
    expect(hub.pathCalls('POST', '/withdraw')).toHaveLength(1)
  })

  it('refuses stale or concurrently edited drafts', async () => {
    await expectPageError(fake.page.publish(markdownPath, { expectedDraftVersion: 0 }), PageErrorCode.DraftConflict)
    await expectPageError(fake.page.publish(markdownPath, { expectedPublicationVersion: 5 }), PageErrorCode.PublicationConflict)
    await writeFile(markdownPath, '# local edit')
    await expectPageError(fake.page.publish(markdownPath), PageErrorCode.LocalChanged)
    hub.editElsewhere(saved.page.id, 'portal')
    await expectPageError(fake.page.publish(markdownPath, { ignoreLocalChanges: true }), PageErrorCode.DraftConflict)
    expect(hub.pathCalls('POST', '/publish')).toEqual([])
  })

  it('retries an interrupted publish with the same key and lets the caller forget it', async () => {
    // Fails on the first try and on both automatic retries.
    hub.failures.set(`POST /api/pages/${saved.page.id}/publish`, new Error('connection reset'))
    hub.failureTimes.set(`POST /api/pages/${saved.page.id}/publish`, 3)
    await expectPageError(fake.page.publish(markdownPath), PageErrorCode.RequestFailed)
    const status = await fake.page.getStatus(markdownPath)
    expect(status.pending).toMatchObject({ action: 'publish', publicationVersion: 0, draftVersion: 1 })
    await expectPageError(fake.page.save(markdownPath, { approvedFiles: [] }), PageErrorCode.OperationPending)
    await expectPageError(fake.page.withdraw(markdownPath), PageErrorCode.OperationPending)
    await expectPageError(fake.page.forgetPending(markdownPath, 'other-key'), PageErrorCode.OperationPending)

    const retried = await fake.page.publish(markdownPath)
    const keys = hub.pathCalls('POST', '/publish').map(call => call.data?.key)
    expect(keys).toEqual(Array(4).fill(status.pending!.key))
    expect(retried.page.online).toBe(true)
    expect((await fake.page.getStatus(markdownPath)).pending).toBeNull()

    hub.failures.set(`POST /api/pages/${saved.page.id}/withdraw`, new Error('timeout'))
    hub.failureTimes.set(`POST /api/pages/${saved.page.id}/withdraw`, 3)
    await expectPageError(fake.page.withdraw(markdownPath), PageErrorCode.RequestFailed)
    const pending = (await fake.page.getStatus(markdownPath)).pending
    expect((await fake.page.forgetPending(markdownPath, pending!.key)).pending).toBeNull()
  })

  it('retries a publish whose response was lost, with the same key, and returns its result', async () => {
    hub.lostResponses.add(`POST /api/pages/${saved.page.id}/publish`)
    const result = await fake.page.publish(markdownPath)
    const calls = hub.pathCalls('POST', '/publish')
    expect(calls).toHaveLength(2)
    expect(calls[1].data?.key).toBe(calls[0].data?.key)
    expect(result.page).toMatchObject({ online: true, publicationVersion: 1 })
    expect(hub.pages.get(saved.page.id)!.publicationVersion).toBe(1)
    expect((await fake.page.getStatus(markdownPath)).pending).toBeNull()
  })

  it('retries 5xx and 429 but not definite rejections', async () => {
    hub.failures.set(`POST /api/pages/${saved.page.id}/publish`, hubError(503, 'INTERNAL_ERROR'))
    expect((await fake.page.publish(markdownPath)).page.online).toBe(true)
    expect(hub.pathCalls('POST', '/publish')).toHaveLength(2)

    hub.failures.set(`POST /api/pages/${saved.page.id}/withdraw`, hubError(429, 'RATE_LIMITED'))
    expect((await fake.page.withdraw(markdownPath)).page.online).toBe(false)
    expect(hub.pathCalls('POST', '/withdraw')).toHaveLength(2)

    hub.failures.set(`POST /api/pages/${saved.page.id}/publish`, hubError(401, 'UNAUTHORIZED'))
    await expectPageError(fake.page.publish(markdownPath), PageErrorCode.LoginRequired)
    expect(hub.pathCalls('POST', '/publish')).toHaveLength(3)
  })

  it('drops the pending operation when Hub rejects it', async () => {
    hub.failures.set(`POST /api/pages/${saved.page.id}/publish`, hubError(409, 'PAGE_PUBLICATION_CONFLICT'))
    await expectPageError(fake.page.publish(markdownPath), PageErrorCode.PublicationConflict)
    expect(hub.pathCalls('POST', '/publish')).toHaveLength(1)
    expect((await fake.page.getStatus(markdownPath)).pending).toBeNull()
  })

  it('binds a file to an existing page and lists pages', async () => {
    const other = path.join(directory, 'moved.md')
    await writeFile(other, '# moved')
    await expectPageError(fake.page.bind(other, 'not-an-id'), PageErrorCode.InvalidPageId)
    const bound = await fake.page.bind(other, saved.page.id.toUpperCase())
    expect(bound).toMatchObject({ page: { id: saved.page.id }, localChanged: null })
    expect((await fake.page.getStatus(other)).localChanged).toBeNull()
    await expectPageError(fake.page.bind(other, '00000000-0000-4000-8000-000000000000'), PageErrorCode.NotFound)

    const list = await fake.page.list({ limit: 5 })
    expect(list).toMatchObject({ total: 1, matchedTotal: 1, hasMore: false, pageLimit: 100, limit: 5, offset: 0 })
    expect(list.items[0]).toMatchObject({ id: saved.page.id, title: 'Release notes', status: PageStatus.Draft })
    expect(hub.calls.find(call => call.method === 'GET' && call.url === '/api/pages')?.params).toEqual({ limit: 5, offset: 0 })
    expect(await fake.page.get(saved.page.id)).toMatchObject({ id: saved.page.id, previewUrl: expect.any(String) })
  })

  it('sends a trimmed title search as q and omits it when empty', async () => {
    const listCalls = (): IFakeListRequest[] => hub.request.mock.calls
      .map(([input]) => input as IFakeListRequest)
      .filter(input => input.method === 'GET' && new URL(input.url).pathname === '/api/pages')

    const found = await fake.page.list({ search: '  RELEASE  ' })
    expect(found).toMatchObject({ total: 1, matchedTotal: 1, items: [expect.objectContaining({ id: saved.page.id })] })
    const missing = await fake.page.list({ search: 'a&b c/100%' })
    expect(missing).toMatchObject({ total: 1, matchedTotal: 0, items: [] })
    await fake.page.list({ search: '   ' })
    await fake.page.list({ search: '' })

    expect(listCalls().map(call => call.params)).toEqual([
      { limit: 20, offset: 0, q: 'RELEASE' },
      { limit: 20, offset: 0, q: 'a&b c/100%' },
      { limit: 20, offset: 0 },
      { limit: 20, offset: 0 }
    ])
    const url = new URL(axios.getUri(listCalls()[1]))
    expect(url.search).toBe('?limit=20&offset=0&q=a%26b+c%2F100%25')
    expect(url.searchParams.get('q')).toBe('a&b c/100%')
  })

  it('falls back for matchedTotal when an older Hub omits it', async () => {
    hub.omitMatchedTotal = true
    expect(await fake.page.list()).toMatchObject({ total: 1, matchedTotal: 1 })
    expect(await fake.page.list({ search: ' ' })).toMatchObject({ total: 1, matchedTotal: 1 })
    expect(await fake.page.list({ search: 'release' })).toMatchObject({ total: 1, matchedTotal: null, items: [expect.anything()] })
  })

  it('requires a binding', async () => {
    const other = path.join(directory, 'other.md')
    await writeFile(other, 'x')
    await expectPageError(fake.page.publish(other), PageErrorCode.NotBound)
    await expectPageError(fake.page.getStatus(other), PageErrorCode.NotBound)
  })
})
