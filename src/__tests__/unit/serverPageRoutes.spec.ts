import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs-extra'
import os from 'node:os'
import path from 'node:path'
import { get } from 'lodash'
import { ServerManager } from '../../lib/Server'
import { EN } from '../../i18n/en'
import { createPageError } from '../../lib/Cloud/services/page/errors'
import { UploadOptionError, UploadOptionErrorCode } from '../../lib/UploadOption'
import { PageErrorCode, PageFileStatus } from '../../types/page'
import type { II18nManager, IImgInfo, IPicGo, UploadOptions } from '../../types'
import type { IServerUploadAdapter } from '../../types/internal'
import type {
  ICloudPageManager,
  IPageInfo,
  IPageListResult,
  IPagePublicationResult,
  IPageSaveOptions,
  IPageSaveResult,
  IPageScanResult,
  IPageStatusResult
} from '../../types/page'

const originalEnvSecret = process.env.PICGO_SERVER_SECRET

const createMockI18n = (): II18nManager => ({
  translate: <T extends string>(key: T, args?: Record<string, string>) => {
    const template = EN[key as keyof typeof EN] ?? String(key)
    if (!args) return template
    return Object.entries(args).reduce((result, [name, value]) => result.replaceAll(`\${${name}}`, value), template)
  },
  addLocale: () => false,
  setLanguage: () => {},
  addLanguage: () => false,
  getLanguageList: () => []
})

const i18n = createMockI18n()

const PAGE_ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'

const pageInfo: IPageInfo = {
  id: PAGE_ID,
  sourceType: 'markdown' as IPageInfo['sourceType'],
  title: 'Hello',
  status: 'draft' as IPageInfo['status'],
  draftVersion: 2,
  publicationVersion: 0,
  lastPublishedDraftVersion: null,
  online: false,
  takenDown: false,
  hasUnpublishedChanges: true,
  publicUrl: null,
  updatedAt: null,
  previewUrl: 'https://cloud.example/preview',
  draftUrl: 'https://cloud.example/draft',
  coverUrl: null
}

type PageMocks = {
  [K in 'scan' | 'save' | 'getStatus' | 'bind' | 'publishPage' | 'withdrawPage' | 'list']: ReturnType<typeof vi.fn>
}

interface ITestContext {
  ctx: IPicGo
  page: PageMocks
  upload: ReturnType<typeof vi.fn>
  logError: ReturnType<typeof vi.fn>
  dir: string
  markdownPath: string
  imagePaths: string[]
}

const createSaveResult = (markdownPath: string): IPageSaveResult => ({
  markdownPath,
  page: pageInfo,
  unchanged: false,
  localCopyPath: null,
  coverUrl: null,
  uploaded: [],
  cached: [],
  failed: [],
  missing: [],
  skipped: [],
  warnings: []
})

const createScan = (markdownPath: string, readyPaths: string[], missingPath: string): IPageScanResult => ({
  markdownPath,
  sourceType: 'markdown' as IPageScanResult['sourceType'],
  suggestedTitle: 'Hello',
  inline: null,
  coverUrl: null,
  uploader: { type: 'github', configId: null, configName: null },
  warnings: [],
  files: [
    ...readyPaths.map(filePath => ({
      path: filePath,
      displayPath: `./${path.basename(filePath)}`,
      kind: 'image' as IPageScanResult['files'][number]['kind'],
      status: PageFileStatus.Ready,
      size: 1,
      isCover: false,
      references: [],
      cachedUrl: null
    })),
    {
      path: missingPath,
      displayPath: './missing.png',
      kind: 'image' as IPageScanResult['files'][number]['kind'],
      status: PageFileStatus.Missing,
      size: null,
      isCover: false,
      references: [],
      cachedUrl: null
    }
  ]
})

const setup = async (config: Record<string, unknown> = {}): Promise<ITestContext> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'picgo-core-page-server-'))
  const markdownPath = path.join(dir, 'post.md')
  await fs.writeFile(markdownPath, '# Hello\n\n![a](./a.png)\n![b](./b.png)\n')
  const imagePaths = [path.join(dir, 'a.png'), path.join(dir, 'b.png')]
  for (const imagePath of imagePaths) await fs.writeFile(imagePath, 'png')

  // Like PageService: approves the scan, then uploads every approved file with one `guiApi.upload` / `ctx.upload` call each.
  const upload = vi.fn(async (input?: string[], _options?: UploadOptions) => (input ?? []).map(item => ({ origin: item, imgUrl: `https://core.example/${path.basename(item)}` })))
  const page: PageMocks = {
    scan: vi.fn(async (filePath: string): Promise<IPageScanResult> => createScan(filePath, imagePaths, path.join(dir, 'missing.png'))),
    save: vi.fn(async (filePath: string, options: IPageSaveOptions): Promise<IPageSaveResult> => {
      const scan = createScan(filePath, imagePaths, path.join(dir, 'missing.png'))
      const approved = typeof options.approvedFiles === 'function' ? await options.approvedFiles(scan) : options.approvedFiles
      const result = createSaveResult(filePath)
      for (const item of approved === false ? [] : approved) {
        // Like PageService: a requested uploader goes to `guiApi.upload` as the second argument, otherwise none is given.
        const requested = options.uploader ?? options.configName ?? options.configId
        const option = requested === undefined ? undefined : { uploader: options.uploader, configName: options.configName, configId: options.configId }
        const output: IImgInfo[] = options.guiApi
          ? await (option ? options.guiApi.upload([item], option) : options.guiApi.upload([item]))
          : await upload([item], option)
        result.uploaded.push({ path: item, displayPath: item, kind: scan.files[0].kind, isCover: false, references: [], url: output[0].imgUrl ?? '' })
      }
      return result
    }),
    getStatus: vi.fn(async (filePath: string): Promise<IPageStatusResult> => ({
      markdownPath: filePath, page: pageInfo, pending: null, draftChanged: false, localChanged: false
    })),
    bind: vi.fn(async (filePath: string): Promise<IPageStatusResult> => ({
      markdownPath: filePath, page: pageInfo, pending: null, draftChanged: false, localChanged: null
    })),
    publishPage: vi.fn(async (): Promise<IPagePublicationResult> => ({
      markdownPath: null, page: { ...pageInfo, online: true, publicUrl: 'https://p.example/hello' }, cacheWindowSeconds: 60
    })),
    withdrawPage: vi.fn(async (): Promise<IPagePublicationResult> => ({ markdownPath: null, page: pageInfo, cacheWindowSeconds: null })),
    list: vi.fn(async (): Promise<IPageListResult> => ({
      items: [pageInfo], total: 3, matchedTotal: 1, hasMore: false, pageLimit: 10, limit: 20, offset: 0
    }))
  }
  const logError = vi.fn()
  const fullConfig = { settings: { server: { port: 0, host: '127.0.0.1' } }, ...config }
  const ctx = {
    baseDir: dir,
    log: { warn: vi.fn(), info: vi.fn(), success: vi.fn(), error: logError, debug: vi.fn() },
    getConfig: vi.fn(<T>(name?: string): T => (name ? get(fullConfig, name) : fullConfig) as T),
    saveConfig: vi.fn(),
    i18n,
    upload,
    cloud: { page: page as unknown as ICloudPageManager }
  } as unknown as IPicGo
  return { ctx, page, upload, logError, dir, markdownPath, imagePaths }
}

const toJson = async (res: Response): Promise<any> => JSON.parse(await res.text())

const postJson = async (url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> => {
  return await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
}

describe('ServerManager page routes', () => {
  let server: ServerManager | undefined
  let dir: string | undefined

  const start = async (test: ITestContext, adapter?: IServerUploadAdapter, secret?: string): Promise<string> => {
    dir = test.dir
    server = new ServerManager(test.ctx)
    if (adapter) server.setUploadAdapter(adapter)
    const port = await server.listen(0, '127.0.0.1', true, secret)
    return `http://127.0.0.1:${port as number}`
  }

  beforeEach(() => {
    process.env.PICGO_SERVER_SECRET = ''
  })

  afterEach(async () => {
    server?.shutdown()
    server = undefined
    if (dir) await fs.remove(dir)
    dir = undefined
    vi.restoreAllMocks()
    process.env.PICGO_SERVER_SECRET = originalEnvSecret
  })

  it('scans without uploading, binding or saving, with the CLI scan options', async () => {
    const test = await setup()
    const baseUrl = await start(test)

    const res = await postJson(`${baseUrl}/page/scan`, {
      path: test.markdownPath, pageId: PAGE_ID, cover: './a.png', forceUpload: true, uploader: 'github', configName: 'Work', title: 'ignored'
    })
    expect(res.status).toBe(200)
    const body = await toJson(res)
    expect(body.success).toBe(true)
    expect(body.result.files.map((file: { status: string }) => file.status)).toEqual(['ready', 'ready', 'missing'])
    expect(test.page.scan).toHaveBeenCalledWith(test.markdownPath, {
      cover: './a.png', forceUpload: true, uploader: 'github', configName: 'Work', configId: undefined
    })

    expect((await postJson(`${baseUrl}/page/scan`, { path: test.markdownPath, cover: null })).status).toBe(200)
    expect(test.page.scan).toHaveBeenLastCalledWith(test.markdownPath, {
      cover: undefined, forceUpload: undefined, uploader: undefined, configName: undefined, configId: undefined
    })

    expect(test.page.save).not.toHaveBeenCalled()
    expect(test.page.bind).not.toHaveBeenCalled()
    expect(test.page.getStatus).not.toHaveBeenCalled()
    expect(test.upload).not.toHaveBeenCalled()

    for (const bad of [{ path: 'post.md' }, { path: path.join(test.dir, 'missing.md') }, { path: test.markdownPath, pageId: PAGE_ID, newPage: true }]) {
      const invalid = await postJson(`${baseUrl}/page/scan`, bad)
      expect(invalid.status).toBe(400)
      expect((await toJson(invalid)).code).toBe('INVALID_ARGUMENTS')
    }
    expect(test.page.scan).toHaveBeenCalledTimes(2)
  })

  it('scans with the requested uploader when an adapter is installed, and reports invalid options as 400', async () => {
    const test = await setup()
    const uploadPaths = vi.fn(async () => [])
    const baseUrl = await start(test, { uploadClipboard: async () => [], uploadPaths })

    const res = await postJson(`${baseUrl}/page/scan`, { path: test.markdownPath, uploader: 'github', configId: 'abc' })
    expect(res.status).toBe(200)
    expect(test.page.scan).toHaveBeenCalledWith(test.markdownPath, {
      cover: undefined, forceUpload: undefined, uploader: 'github', configName: undefined, configId: 'abc'
    })
    expect(uploadPaths).not.toHaveBeenCalled()

    test.page.scan.mockRejectedValueOnce(new UploadOptionError(UploadOptionErrorCode.UnknownUploader, 'unknown uploader'))
    const invalid = await postJson(`${baseUrl}/page/scan`, { path: test.markdownPath, uploader: 'nope' })
    expect(invalid.status).toBe(400)
    expect(await toJson(invalid)).toEqual({ success: false, code: UploadOptionErrorCode.UnknownUploader, message: 'unknown uploader' })
  })

  it('saves a draft with the CLI options and uploads media through ctx.upload without an adapter', async () => {
    const test = await setup()
    const baseUrl = await start(test)

    const res = await postJson(`${baseUrl}/page/save`, {
      path: test.markdownPath,
      title: 'Custom',
      cover: './a.png',
      localCopy: false,
      replaceCloudDraft: true,
      forceUpload: true,
      uploader: 'github',
      configName: 'Work'
    })
    expect(res.status).toBe(200)
    const body = await toJson(res)
    expect(body.success).toBe(true)
    expect(body.result.page.id).toBe(PAGE_ID)
    expect(body.result.uploaded.map((file: { url: string }) => file.url)).toEqual(['https://core.example/a.png', 'https://core.example/b.png'])

    expect(test.page.save).toHaveBeenCalledTimes(1)
    const [savedPath, options] = test.page.save.mock.calls[0] as [string, IPageSaveOptions]
    expect(savedPath).toBe(test.markdownPath)
    expect(options).toMatchObject({
      title: 'Custom',
      cover: './a.png',
      localCopy: false,
      replaceCloudDraft: true,
      forceUpload: true,
      uploader: 'github',
      configName: 'Work',
      guiApi: undefined
    })
    expect(test.upload).toHaveBeenCalledTimes(2)
    expect(test.page.bind).not.toHaveBeenCalled()
    expect(test.page.publishPage).not.toHaveBeenCalled()

    // Approves every ready file (like `--yes`), never the missing one.
    const scan = createScan(test.markdownPath, test.imagePaths, '/missing.png')
    const approve = options.approvedFiles as (scan: IPageScanResult) => string[]
    expect(approve(scan)).toEqual(test.imagePaths)
  })

  it('uploads media through the adapter as guiApi inside one runBatch when the GUI adapter is installed', async () => {
    const test = await setup()
    const events: string[] = []
    const uploadPaths = vi.fn(async (paths: string[]) => {
      events.push(`upload:${path.basename(paths[0])}`)
      return paths.map(item => ({ origin: item, imgUrl: `https://gui.example/${path.basename(item)}` }))
    })
    const runBatchCalls = vi.fn()
    const runBatch = async <T>(run: () => Promise<T>): Promise<T> => {
      runBatchCalls()
      events.push('batch:start')
      try {
        return await run()
      } finally {
        events.push('batch:end')
      }
    }
    const baseUrl = await start(test, { uploadClipboard: async () => [], uploadPaths, runBatch })

    const res = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath })
    expect(res.status).toBe(200)
    const body = await toJson(res)
    expect(body.result.uploaded.map((file: { url: string }) => file.url)).toEqual(['https://gui.example/a.png', 'https://gui.example/b.png'])
    expect(test.upload).not.toHaveBeenCalled()
    expect(uploadPaths).toHaveBeenCalledTimes(2)
    expect(uploadPaths).toHaveBeenNthCalledWith(1, [test.imagePaths[0]])
    expect(runBatchCalls).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['batch:start', 'upload:a.png', 'upload:b.png', 'batch:end'])
    const [, options] = test.page.save.mock.calls[0] as [string, IPageSaveOptions]
    expect(options.guiApi).toBeDefined()
    // Without a requested uploader the adapter gets no options, so the app uses its current uploader.
    expect(uploadPaths.mock.calls.every(call => call.length === 1)).toBe(true)

    // A requested uploader reaches the app's upload flow.
    uploadPaths.mockClear()
    const withOption = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath, uploader: 'github', configName: 'Work' })
    expect(withOption.status).toBe(200)
    expect(uploadPaths).toHaveBeenCalledTimes(2)
    expect(uploadPaths).toHaveBeenNthCalledWith(1, [test.imagePaths[0]], { uploader: 'github', configName: 'Work', configId: undefined })
    expect(test.page.save).toHaveBeenLastCalledWith(test.markdownPath, expect.objectContaining({ uploader: 'github', configName: 'Work' }))
  })

  it('tells the user to sign in in the desktop app when the adapter is installed', async () => {
    const test = await setup()
    const baseUrl = await start(test, { uploadClipboard: async () => [], uploadPaths: async () => [] })

    test.page.save.mockRejectedValueOnce(createPageError(test.ctx, PageErrorCode.LoginRequired))
    const res = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath })
    expect(res.status).toBe(401)
    expect(await toJson(res)).toEqual({ success: false, code: 'PAGE_LOGIN_REQUIRED', message: EN.SERVER_PAGE_LOGIN_REQUIRED_IN_APP })
    expect(EN.SERVER_PAGE_LOGIN_REQUIRED_IN_APP).not.toContain('picgo login')
  })

  it('works with an adapter without runBatch and turns adapter errors into guiApi failures', async () => {
    const test = await setup()
    const uploadPaths = vi.fn(async (): Promise<IImgInfo[] | Error> => new Error('GUI upload failed'))
    const baseUrl = await start(test, { uploadClipboard: async () => [], uploadPaths })

    const res = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath })
    // The mock save does not catch upload errors, so the error surfaces as an unknown error.
    expect(res.status).toBe(500)
    expect(await toJson(res)).toEqual({ success: false, code: 'UNKNOWN_ERROR', message: 'GUI upload failed' })
    expect(uploadPaths).toHaveBeenCalledTimes(1)
    expect(test.upload).not.toHaveBeenCalled()
  })

  it('binds to pageId before saving unless the file is already bound to it', async () => {
    const test = await setup()
    const baseUrl = await start(test)

    test.page.getStatus.mockRejectedValueOnce(createPageError(test.ctx, PageErrorCode.NotBound, { path: test.markdownPath }))
    const unbound = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath, pageId: PAGE_ID })
    expect(unbound.status).toBe(200)
    expect(test.page.bind).toHaveBeenCalledWith(test.markdownPath, PAGE_ID)
    expect(test.page.bind.mock.invocationCallOrder[0]).toBeLessThan(test.page.save.mock.invocationCallOrder[0])

    test.page.bind.mockClear()
    const same = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath, pageId: PAGE_ID.toUpperCase() })
    expect(same.status).toBe(200)
    expect(test.page.bind).not.toHaveBeenCalled()

    const other = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath, pageId: '0193a1b2-c3d4-7e5f-8a9b-ffffffffffff' })
    expect(other.status).toBe(200)
    expect(test.page.bind).toHaveBeenCalledTimes(1)

    const conflicting = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath, pageId: PAGE_ID, newPage: true })
    expect(conflicting.status).toBe(400)
    expect((await toJson(conflicting)).code).toBe('INVALID_ARGUMENTS')
  })

  it('rejects invalid paths and parameters with 400 before calling the page service', async () => {
    const test = await setup()
    const textPath = path.join(test.dir, 'notes.txt')
    await fs.writeFile(textPath, 'x')
    const baseUrl = await start(test)

    const badBodies: unknown[] = [
      {},
      { path: 'post.md' },
      { path: textPath },
      { path: path.join(test.dir, 'missing.md') },
      { path: path.join(test.dir, 'folder.md') },
      { path: test.markdownPath, newPage: 'yes' },
      { path: test.markdownPath, title: 1 },
      { path: test.markdownPath, cover: 1 },
      ['array']
    ]
    await fs.ensureDir(path.join(test.dir, 'folder.md'))
    for (const body of badBodies) {
      const res = await postJson(`${baseUrl}/page/save`, body)
      expect(res.status).toBe(400)
      const json = await toJson(res)
      expect(json.success).toBe(false)
      expect(json.code).toBe('INVALID_ARGUMENTS')
    }

    const invalidJson = await fetch(`${baseUrl}/page/save`, { method: 'POST', body: '{' })
    expect(invalidJson.status).toBe(400)
    expect(await toJson(invalidJson)).toEqual({ success: false, code: 'INVALID_ARGUMENTS', message: 'Invalid JSON body' })

    const status = await fetch(`${baseUrl}/page/status?path=${encodeURIComponent(textPath)}`)
    expect(status.status).toBe(400)

    expect(test.page.save).not.toHaveBeenCalled()
    expect(test.page.getStatus).not.toHaveBeenCalled()
  })

  it('accepts HTML pages and .markdown files', async () => {
    const test = await setup()
    const htmlPath = path.join(test.dir, 'Page.HTML')
    const markdownPath = path.join(test.dir, 'post.markdown')
    await fs.writeFile(htmlPath, '<title>x</title>')
    await fs.writeFile(markdownPath, '# x')
    const baseUrl = await start(test)

    expect((await postJson(`${baseUrl}/page/save`, { path: htmlPath })).status).toBe(200)
    expect((await fetch(`${baseUrl}/page/status?path=${encodeURIComponent(markdownPath)}`)).status).toBe(200)
  })

  it('publishes and withdraws by page ID with the expected versions', async () => {
    const test = await setup()
    const baseUrl = await start(test)

    const published = await postJson(`${baseUrl}/page/publish`, { pageId: PAGE_ID, expectedDraftVersion: 2, expectedPublicationVersion: 0 })
    expect(published.status).toBe(200)
    expect((await toJson(published)).result).toMatchObject({ markdownPath: null, cacheWindowSeconds: 60, page: { online: true } })
    expect(test.page.publishPage).toHaveBeenCalledWith(PAGE_ID, { expectedDraftVersion: 2, expectedPublicationVersion: 0 })

    const withdrawn = await postJson(`${baseUrl}/page/withdraw`, { pageId: PAGE_ID, expectedPublicationVersion: 3 })
    expect(withdrawn.status).toBe(200)
    expect(test.page.withdrawPage).toHaveBeenCalledWith(PAGE_ID, { expectedPublicationVersion: 3 })

    expect((await postJson(`${baseUrl}/page/publish`, {})).status).toBe(400)
    expect((await postJson(`${baseUrl}/page/publish`, { pageId: PAGE_ID, expectedDraftVersion: -1 })).status).toBe(400)
    expect((await postJson(`${baseUrl}/page/withdraw`, { pageId: PAGE_ID, expectedPublicationVersion: '1' })).status).toBe(400)
    expect(test.page.publishPage).toHaveBeenCalledTimes(1)
    expect(test.page.withdrawPage).toHaveBeenCalledTimes(1)
  })

  it('lists pages with search, limit and offset, and reports file status', async () => {
    const test = await setup()
    const baseUrl = await start(test)

    const listed = await fetch(`${baseUrl}/page/list?search=hello&limit=5&offset=10`)
    expect(listed.status).toBe(200)
    expect((await toJson(listed)).result).toMatchObject({ total: 3, matchedTotal: 1, hasMore: false, pageLimit: 10 })
    expect(test.page.list).toHaveBeenCalledWith({ search: 'hello', limit: 5, offset: 10 })

    const all = await fetch(`${baseUrl}/page/list`)
    expect(all.status).toBe(200)
    expect(test.page.list).toHaveBeenLastCalledWith({ search: undefined, limit: undefined, offset: undefined })

    expect((await fetch(`${baseUrl}/page/list?limit=abc`)).status).toBe(400)

    const status = await fetch(`${baseUrl}/page/status?path=${encodeURIComponent(test.markdownPath)}`)
    expect(status.status).toBe(200)
    expect((await toJson(status)).result).toMatchObject({ markdownPath: test.markdownPath, draftChanged: false, localChanged: false })
  })

  it('maps page errors to HTTP status and stable codes', async () => {
    const test = await setup()
    const baseUrl = await start(test)

    test.page.list.mockRejectedValueOnce(createPageError(test.ctx, PageErrorCode.LoginRequired))
    const login = await fetch(`${baseUrl}/page/list`)
    expect(login.status).toBe(401)
    expect(await toJson(login)).toEqual({ success: false, code: 'PAGE_LOGIN_REQUIRED', message: EN.CLOUD_PAGE_ERROR_LOGIN_REQUIRED })

    test.page.getStatus.mockRejectedValueOnce(createPageError(test.ctx, PageErrorCode.NotBound, { path: test.markdownPath }))
    const notBound = await fetch(`${baseUrl}/page/status?path=${encodeURIComponent(test.markdownPath)}`)
    expect(notBound.status).toBe(404)
    expect(await toJson(notBound)).toMatchObject({ code: 'PAGE_NOT_BOUND', details: { path: test.markdownPath } })

    test.page.save.mockRejectedValueOnce(createPageError(test.ctx, PageErrorCode.DraftConflict, {}, { details: { draftVersion: 3, savedDraftVersion: 2 } }))
    const conflict = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath })
    expect(conflict.status).toBe(409)
    expect(await toJson(conflict)).toMatchObject({ code: 'PAGE_DRAFT_CONFLICT', details: { draftVersion: 3, savedDraftVersion: 2 } })

    test.page.publishPage.mockRejectedValueOnce(createPageError(test.ctx, PageErrorCode.AuthoringDisabled))
    expect((await postJson(`${baseUrl}/page/publish`, { pageId: PAGE_ID })).status).toBe(403)

    test.page.withdrawPage.mockRejectedValueOnce(createPageError(test.ctx, PageErrorCode.RequestFailed, { reason: 'boom' }))
    const failed = await postJson(`${baseUrl}/page/withdraw`, { pageId: PAGE_ID })
    expect(failed.status).toBe(502)
    expect((await toJson(failed)).code).toBe('PAGE_REQUEST_FAILED')

    test.page.save.mockRejectedValueOnce(new UploadOptionError(UploadOptionErrorCode.UnknownUploader, 'unknown uploader'))
    const option = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath, uploader: 'nope' })
    expect(option.status).toBe(400)
    expect(await toJson(option)).toEqual({ success: false, code: UploadOptionErrorCode.UnknownUploader, message: 'unknown uploader' })

    test.page.list.mockRejectedValueOnce(new Error('unexpected'))
    const unknown = await fetch(`${baseUrl}/page/list`)
    expect(unknown.status).toBe(500)
    expect(await toJson(unknown)).toEqual({ success: false, code: 'UNKNOWN_ERROR', message: 'unexpected' })
    expect(test.logError).toHaveBeenCalled()
  })

  it('refuses page requests with an Origin header, preflights included, and leaves other routes alone', async () => {
    const test = await setup()
    const baseUrl = await start(test)
    const origin = { Origin: 'https://evil.example' }

    const save = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath }, origin)
    expect(save.status).toBe(403)
    expect(save.headers.get('access-control-allow-origin')).toBeNull()
    expect(await toJson(save)).toEqual({ success: false, code: 'ORIGIN_NOT_ALLOWED', message: EN.SERVER_PAGE_ORIGIN_FORBIDDEN })

    // A "simple" cross-origin request (no preflight) is refused too.
    const simple = await fetch(`${baseUrl}/page/publish`, {
      method: 'POST', headers: { ...origin, 'Content-Type': 'text/plain' }, body: JSON.stringify({ pageId: PAGE_ID })
    })
    expect(simple.status).toBe(403)
    expect((await fetch(`${baseUrl}/page/list`, { headers: { Origin: 'null' } })).status).toBe(403)

    for (const route of ['/page/scan', '/page/save', '/page/publish', '/page/withdraw', '/page/list', '/page/status']) {
      const preflight = await fetch(`${baseUrl}${route}`, {
        method: 'OPTIONS',
        headers: { ...origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
      })
      expect(preflight.status).toBe(403)
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
      expect(preflight.headers.get('access-control-allow-methods')).toBeNull()
    }

    expect((await postJson(`${baseUrl}/page/scan`, { path: test.markdownPath }, origin)).status).toBe(403)
    expect(test.page.scan).not.toHaveBeenCalled()
    expect(test.page.save).not.toHaveBeenCalled()
    expect(test.page.publishPage).not.toHaveBeenCalled()
    expect(test.page.list).not.toHaveBeenCalled()

    // Existing routes keep their CORS behavior.
    const upload = await postJson(`${baseUrl}/upload`, { list: [test.imagePaths[0]] }, origin)
    expect(upload.status).toBe(200)
    expect(upload.headers.get('access-control-allow-origin')).toBe('*')
    const uploadPreflight = await fetch(`${baseUrl}/upload`, {
      method: 'OPTIONS', headers: { ...origin, 'Access-Control-Request-Method': 'POST' }
    })
    expect(uploadPreflight.status).toBe(204)
    expect(uploadPreflight.headers.get('access-control-allow-origin')).toBe('*')
    expect((await fetch(`${baseUrl}/heartbeat`, { method: 'POST', headers: origin })).status).toBe(200)
  })

  it('requires the server secret for page routes when one is set', async () => {
    const test = await setup()
    const baseUrl = await start(test, undefined, 'cli-secret')

    const noToken = await postJson(`${baseUrl}/page/save`, { path: test.markdownPath })
    expect(noToken.status).toBe(401)
    expect((await fetch(`${baseUrl}/page/list`)).status).toBe(401)
    expect((await fetch(`${baseUrl}/page/list`, { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401)
    expect((await postJson(`${baseUrl}/page/scan`, { path: test.markdownPath })).status).toBe(401)
    expect(test.page.scan).not.toHaveBeenCalled()
    expect(test.page.save).not.toHaveBeenCalled()
    expect(test.page.list).not.toHaveBeenCalled()

    const auth = { Authorization: 'Bearer cli-secret' }
    expect((await postJson(`${baseUrl}/page/save`, { path: test.markdownPath }, auth)).status).toBe(200)
    expect((await fetch(`${baseUrl}/page/list`, { headers: { 'X-PicGo-Secret': 'cli-secret' } })).status).toBe(200)
    // A valid secret does not lift the Origin rule.
    expect((await fetch(`${baseUrl}/page/list`, { headers: { ...auth, Origin: 'https://evil.example' } })).status).toBe(403)
    expect((await fetch(`${baseUrl}/heartbeat`, { method: 'POST' })).status).toBe(200)
  })

  it('does not let plugins override the page routes', async () => {
    const test = await setup()
    dir = test.dir
    server = new ServerManager(test.ctx)
    server.registerPost('/page/save', (c) => c.json({ success: true, result: 'plugin' }))
    const port = await server.listen(0, '127.0.0.1', true)

    const res = await postJson(`http://127.0.0.1:${port as number}/page/save`, { path: test.markdownPath })
    expect((await toJson(res)).result.page.id).toBe(PAGE_ID)
    expect(test.ctx.log.warn).toHaveBeenCalledWith('[PicGo Server] Plugin attempted to overwrite builtin route: /page/save. Action denied.')
  })
})
