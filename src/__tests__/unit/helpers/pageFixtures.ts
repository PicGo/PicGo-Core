import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { vi } from 'vitest'
import { PageService } from '../../../lib/Cloud/services/page/PageService'
import type { IImgInfo, IPicGo } from '../../../types'
import { IBuildInEvent } from '../../../utils/enum'

interface IFakeRequest {
  method: string
  url: string
  data?: Record<string, unknown>
  params?: Record<string, unknown>
}

interface IFakePage {
  id: string
  sourceType: 'markdown' | 'html'
  html: string
  draftVersion: number
  publicationVersion: number
  lastPublishedDraftVersion: number | null
  online: boolean
  draft: { title: string, markdown: string, coverUrl: string | null }
}

const hubError = (status: number, code: string, message = code): unknown => ({
  response: { status, body: { success: false, code, message } }
})

/** In-memory Hub implementing the page author API contract. */
class FakeHub {
  pages = new Map<string, IFakePage>()
  calls: IFakeRequest[] = []
  userId = 'user-1'
  pageAuthoringEnabled: boolean | undefined = true
  forbidPages = false
  pageLimit = 100
  /** Answer page lists like a Hub without `matchedTotal`. */
  omitMatchedTotal = false
  /** Throw this once for the next request whose `method path` matches. */
  failures = new Map<string, unknown>()
  /** How many times a failure in `failures` is thrown (default once). */
  failureTimes = new Map<string, number>()
  /** Apply the next matching request, then fail it as if the response was lost. */
  lostResponses = new Set<string>()
  operations = new Map<string, unknown>()

  readonly request = vi.fn(async (input: IFakeRequest): Promise<unknown> => {
    const result = await this.handle(input)
    const key = `${input.method} ${new URL(input.url).pathname}`
    if (this.lostResponses.has(key)) {
      this.lostResponses.delete(key)
      throw new Error('socket hang up')
    }
    return result
  })

  private async handle (input: IFakeRequest): Promise<unknown> {
    const url = new URL(input.url)
    const pathname = url.pathname
    this.calls.push({ ...input, url: pathname })
    const failureKey = `${input.method} ${pathname}`
    if (this.failures.has(failureKey)) {
      const failure = this.failures.get(failureKey)
      const times = (this.failureTimes.get(failureKey) ?? 1) - 1
      if (times > 0) {
        this.failureTimes.set(failureKey, times)
      } else {
        this.failures.delete(failureKey)
        this.failureTimes.delete(failureKey)
      }
      throw failure
    }
    if (pathname === '/api/profile/me') {
      return { success: true, pageAuthoringEnabled: this.pageAuthoringEnabled, user: { id: this.userId } }
    }
    if (!pathname.startsWith('/api/pages')) throw new Error(`Unexpected request ${input.method} ${pathname}`)
    if (this.forbidPages) throw hubError(403, 'FORBIDDEN', 'Pages are not available for this account')
    const [, , , id, action] = pathname.split('/')

    if (!id && input.method === 'POST') {
      const pageId = String(input.data?.id)
      if (!this.pages.has(pageId)) {
        if (this.pages.size >= this.pageLimit) throw hubError(409, 'PAGE_COUNT_LIMIT')
        this.pages.set(pageId, {
          id: pageId, sourceType: input.data?.sourceType === 'html' ? 'html' : 'markdown', html: '', draftVersion: 0, publicationVersion: 0, lastPublishedDraftVersion: null, online: false,
          draft: { title: '', markdown: '', coverUrl: null }
        })
      }
      return { success: true, data: this.detail(pageId) }
    }
    if (!id && input.method === 'GET') {
      const all = Array.from(this.pages.keys()).map(pageId => this.summary(pageId))
      const q = typeof input.params?.q === 'string' ? input.params.q.toLowerCase() : ''
      const items = all.filter(item => String(item.title).toLowerCase().includes(q))
      return { success: true, data: { items, total: all.length, ...(this.omitMatchedTotal ? {} : { matchedTotal: items.length }), hasMore: false, pageLimit: this.pageLimit, limit: input.params?.limit, offset: input.params?.offset } }
    }
    const page = this.pages.get(id)
    if (!page) throw hubError(404, 'NOT_FOUND', 'Page not found')
    if (!action && input.method === 'GET') return { success: true, data: this.detail(id) }
    if (action === 'draft' && input.method === 'PUT') {
      const data = input.data ?? {}
      if (data.draftVersion !== page.draftVersion) throw hubError(409, 'PAGE_DRAFT_CONFLICT', 'Draft was changed')
      if ((page.sourceType === 'html') !== ('html' in data)) throw hubError(400, 'INVALID_REQUEST', 'Invalid page request')
      if (page.sourceType === 'html') {
        const coverUrl = data.coverUrl as string | null
        if (coverUrl && !coverUrl.startsWith('https:')) throw hubError(400, 'INVALID_REQUEST', 'Use an https URL for the cover')
        // Like Hub: a null title or cover is read from the document on the first save and kept after that; an empty
        // cover removes it.
        const hasContent = page.draftVersion > 0
        const html = String(data.html)
        const title = (data.title as string | null)
          ?? (hasContent ? page.draft.title : /<title>([^<]*)<\/title>/i.exec(html)?.[1].trim() ?? '')
        const declaredCover = /<meta property="og:image" content="(https:[^"]+)">/i.exec(html)?.[1] ?? null
        page.html = html
        page.draft = { title, markdown: '', coverUrl: coverUrl === null ? (hasContent ? page.draft.coverUrl : declaredCover) : coverUrl || null }
        page.draftVersion++
        return { success: true, data: this.detail(id) }
      }
      page.draft = { title: String(data.title), markdown: String(data.markdown), coverUrl: (data.coverUrl as string | null) }
      page.draftVersion++
      return { success: true, data: this.detail(id) }
    }
    if (action === 'publish' || action === 'withdraw') {
      const data = input.data ?? {}
      const key = String(data.key)
      if (this.operations.has(key)) return { success: true, data: this.operations.get(key) }
      if (data.publicationVersion !== page.publicationVersion) throw hubError(409, 'PAGE_PUBLICATION_CONFLICT')
      if (action === 'publish') {
        if (data.draftVersion !== page.draftVersion) throw hubError(409, 'PAGE_PUBLICATION_CONFLICT')
        page.online = true
        page.lastPublishedDraftVersion = page.draftVersion
      } else {
        page.online = false
      }
      page.publicationVersion++
      const result = { id, online: page.online, publicationVersion: page.publicationVersion, publicUrl: this.publicUrl(id), cacheWindowSeconds: 60 }
      this.operations.set(key, result)
      return { success: true, data: result }
    }
    throw new Error(`Unexpected request ${input.method} ${pathname}`)
  }

  /** Simulates an edit in the Portal. */
  editElsewhere (id: string, markdown: string): void {
    this.editDraftElsewhere(id, { markdown })
  }

  /** Simulates a Portal edit of any draft field, such as the title, the cover or the HTML. */
  editDraftElsewhere (id: string, changes: Partial<IFakePage['draft']> & { html?: string }): void {
    const page = this.pages.get(id)
    if (!page) throw new Error('missing page')
    const { html, ...draft } = changes
    if (html !== undefined) page.html = html
    page.draft = { ...page.draft, ...draft }
    page.draftVersion++
  }

  pathCalls (method: string, suffix = ''): IFakeRequest[] {
    return this.calls.filter(call => call.method === method && call.url.startsWith('/api/pages') && call.url.endsWith(suffix))
  }

  private publicUrl (id: string): string | null {
    return this.pages.get(id)?.lastPublishedDraftVersion !== null ? `https://pages.example.test/p/abcdefgh/${id}` : null
  }

  private summary (id: string): Record<string, unknown> {
    const page = this.pages.get(id)
    if (!page) throw new Error('missing page')
    return {
      id,
      sourceType: page.sourceType,
      title: page.draft.title,
      draftVersion: page.draftVersion,
      publicationVersion: page.publicationVersion,
      lastPublishedDraftVersion: page.lastPublishedDraftVersion,
      online: page.online,
      takenDown: false,
      publicUrl: this.publicUrl(id),
      updatedAt: '2026-12-01T00:00:00.000Z'
    }
  }

  private detail (id: string): Record<string, unknown> {
    const page = this.pages.get(id)
    if (!page) throw new Error('missing page')
    const draft = page.sourceType === 'html'
      ? {
          title: page.draft.title,
          coverUrl: page.draft.coverUrl,
          contentHash: page.draftVersion === 0 ? null : createHash('sha256').update(page.html, 'utf8').digest('hex'),
          size: Buffer.byteLength(page.html)
        }
      : { ...page.draft }
    return {
      ...this.summary(id),
      draft,
      draftUrl: `https://app.example.test/pages/${id}`,
      previewUrl: `https://app.example.test/pages/${id}/preview`
    }
  }
}

interface IFakeContextOptions {
  baseDir: string
  hub: FakeHub
  config?: Record<string, unknown>
  /** Files whose upload fails with this message. */
  failUploads?: Map<string, string>
}

interface IFakeContext {
  ctx: IPicGo
  upload: ReturnType<typeof vi.fn>
  config: Record<string, unknown>
  page: PageService
}

/** A minimal PicGo context: config, i18n (returns keys), events, a fake Hub and a fake `ctx.upload`. */
const createFakeContext = (options: IFakeContextOptions): IFakeContext => {
  const emitter = new EventEmitter()
  const config: Record<string, unknown> = {
    'settings.picgoCloud.token': 'token',
    'picBed.uploader': 'github',
    'picBed.github': { repo: 'me/images' },
    ...options.config
  }
  let uploads = 0
  const uploaderConfigs = [
    { type: 'smms', config: { _id: 'smms-1', _configName: 'Default', _createdAt: 0, _updatedAt: 0, token: 't' } }
  ]
  const ctx = {
    baseDir: options.baseDir,
    request: options.hub.request,
    getConfig: (name?: string) => (name ? config[name] : config),
    i18n: { translate: (key: string) => key },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
    uploaderConfig: {
      listUploaderTypes: () => ['github', 'smms', 'picgo-cloud'],
      getConfigList: (type: string) => uploaderConfigs.filter(item => item.type === type).map(item => item.config),
      getActiveConfig: (type: string) => uploaderConfigs.find(item => item.type === type)?.config
    },
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    emit: emitter.emit.bind(emitter),
    openUrl: vi.fn(async () => undefined)
  } as unknown as IPicGo
  const upload = vi.fn(async (input: string[] = []): Promise<IImgInfo[]> => {
    const file = input[0]
    const failure = options.failUploads?.get(path.basename(file))
    if (failure) {
      ctx.emit(IBuildInEvent.FAILED, new Error(failure))
      return [{ fileName: path.basename(file) }]
    }
    uploads++
    const uploader = String(config['picBed.uploader'])
    return [{ fileName: path.basename(file), imgUrl: `https://img.example.test/${uploader}/${uploads}/${encodeURIComponent(path.basename(file))}` }]
  })
  ctx.upload = upload
  const page = new PageService(ctx, undefined, { operationRetryDelays: [0, 0] })
  ctx.cloud = { page } as unknown as IPicGo['cloud']
  return { ctx, upload, config, page }
}

export { createFakeContext, FakeHub, hubError }
export type { IFakeContext, IFakeRequest }
