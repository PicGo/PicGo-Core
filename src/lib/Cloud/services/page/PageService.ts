import { randomUUID } from 'node:crypto'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import type { ILocalesKey } from '../../../../i18n/zh-CN'
import type { IGuiUploader, IImgInfo, IPicGo, IStringKeyMap, IUploaderConfigItem, UploadOption } from '../../../../types'
import {
  PageAssetKind,
  PageErrorCode,
  PageFileStatus,
  PageOperationAction,
  PageReferenceSyntax,
  PageScanWarningCode,
  PageSkipReason,
  PageSourceType,
  PageStatus,
  PageUploadStage
} from '../../../../types/page'
import type {
  ICloudPageManager,
  IPageAccess,
  IPageFailedFile,
  IPageFileResult,
  IPageInfo,
  IPageInlineFile,
  IPageInlinePlan,
  IPageListQuery,
  IPageListResult,
  IPageLocalFile,
  IPagePendingOperation,
  IPagePublicationResult,
  IPagePublishByIdOptions,
  IPagePublishOptions,
  IPageReference,
  IPageSaveOptions,
  IPageSaveResult,
  IPageScanOptions,
  IPageScanResult,
  IPageScanWarning,
  IPageSkippedFile,
  IPageStatusResult,
  IPageSummary,
  IPageUploadedFile,
  IPageUploaderInfo,
  IPageUploadProgress,
  IPageWithdrawOptions
} from '../../../../types/page'
import { IBuildInEvent } from '../../../../utils/enum'
import { PICGO_CLOUD, PICGO_CLOUD_PAGE_UPLOAD_CACHE_FILE } from '../../../../utils/static'
import { resolveUploadOptions } from '../../../UploadOption'
import { API_BASE_URL } from '../../../utils'
import { ApiErrorCode } from '../../ApiErrorCode'
import { AuthRequestClient, getCloudErrorCode, getCloudErrorData, getCloudErrorMessage, getCloudErrorStatus } from '../../Request'
import { isRecord } from '../../utils'
import { createPageBinding, isPageId, withPageBinding } from './binding'
import type { IBindingWriter, IPageBinding, IPageOperation } from './binding'
import { createPageError, PageError } from './errors'
import type { IPageErrorOptions } from './errors'
import { getAssetKind, isRemoteUrl, resolveLocalFile, toDisplayPath, toLocalTarget } from './localFiles'
import { analyzeHtml, findHtmlTitle } from './htmlScanner'
import { HTML_INLINE_ID, inlineHtml, InlineResourceKind } from './htmlInliner'
import type { IHtmlInlineResult } from './htmlInliner'
import { analyzeMarkdown, rewriteMarkdown, suggestTitle } from './markdownScanner'
import type { IMarkdownReplacement } from './markdownScanner'
import { PageReferenceScanners } from './referenceScanners'
import { rewriteReference, runReferenceScanners } from './scannerMerge'
import type { IMergedReference } from './scannerMerge'
import { hashFile, PageUploadCache, sha256 } from './uploadCache'

/** Config key of the `<name>.picgo.md` switch. Shared with the PicGo desktop app. */
const PAGE_LOCAL_COPY_CONFIG_KEY = 'settings.picgoCloud.pageLocalCopy'
/** Hub accepts at most min(plan per-file limit, 20 MiB) of UTF-8 HTML. */
const MAX_HTML_BYTES = 20 * 1024 * 1024
/** Local allocation guard. Hub enforces the real Markdown limit. */
const MAX_SOURCE_BYTES = 16 * 1024 * 1024
const DEFAULT_LIST_LIMIT = 20


/** Waits before retrying an interrupted publish or withdraw with the same key. */
const DEFAULT_OPERATION_RETRY_DELAYS: readonly number[] = [500, 2000]

interface IPageServiceOptions {
  /** Delays (ms) of the automatic retries of a publish/withdraw that failed without a definite answer. */
  operationRetryDelays?: readonly number[]
}

/** Hub `{ success: true, data }` envelope. */
interface IHubResponse<T> {
  success: boolean
  data: T
}

interface IHubProfile {
  success?: boolean
  pageAuthoringEnabled?: boolean
  user?: { id?: string }
}

interface IHubDraft {
  /** HTML pages may have no title; Hub then extracts it from `<title>`. */
  title: string | null
  /** Markdown pages. */
  markdown: string
  /** HTML pages: lowercase hex SHA-256 of the UTF-8 HTML. */
  contentHash: string | null
  /** HTML saves send `''` to remove the cover; Hub then reports `null`. */
  coverUrl: string | null
}

interface IHubPageDetail {
  page: IPageInfo
  draft: IHubDraft
}

interface IHubPublication {
  id: string
  online: boolean
  publicationVersion: number
  publicUrl: string | null
  cacheWindowSeconds: number | null
}

interface IUploaderIdentity {
  info: IPageUploaderInfo
  /** Stable hash used as the upload cache namespace. */
  key: string
  option: UploadOption | undefined
}

interface ISource {
  markdownPath: string
  sourceType: PageSourceType
  directory: string
  /** Decoded text, BOM included, so the local copy keeps it. */
  text: string
  hash: string
}

interface IScannedSource {
  source: ISource
  scan: IPageScanResult
  /** Scanner references that resolved to each local file, keyed by `IPageLocalFile.path`. */
  referencesByFile: Map<string, IMergedReference[]>
  warnings: IPageScanWarning[]
  identity: IUploaderIdentity
  contentHashes: Map<string, string>
  /** Markdown bytes, or for HTML the page and every inlined file, at scan time. */
  sourceHash: string
  /** HTML pages: the inline plan and, for each media path it reported, the local file it resolved to. */
  html?: {
    plan: IHtmlInlineResult
    fileByPlanPath: Map<string, string>
  }
}

const toInteger = (value: unknown, fallback: number): number => {
  return typeof value === 'number' && Number.isInteger(value) ? value : fallback
}

const toNullableString = (value: unknown): string | null => typeof value === 'string' ? value : null

const toNullableInteger = (value: unknown): number | null => typeof value === 'number' && Number.isInteger(value) ? value : null

const getPageStatus = (summary: Pick<IPageSummary, 'online' | 'takenDown' | 'lastPublishedDraftVersion'>): PageStatus => {
  if (summary.takenDown) return PageStatus.TakenDown
  if (summary.online) return PageStatus.Online
  return summary.lastPublishedDraftVersion === null ? PageStatus.Draft : PageStatus.Offline
}

const parseSummary = (raw: unknown): IPageSummary => {
  const data = isRecord(raw) ? raw : {}
  const draftVersion = toInteger(data.draftVersion, 0)
  const lastPublishedDraftVersion = toNullableInteger(data.lastPublishedDraftVersion)
  const online = data.online === true
  const takenDown = data.takenDown === true
  return {
    id: typeof data.id === 'string' ? data.id : '',
    sourceType: data.sourceType === PageSourceType.Html ? PageSourceType.Html : PageSourceType.Markdown,
    title: typeof data.title === 'string' ? data.title : '',
    status: getPageStatus({ online, takenDown, lastPublishedDraftVersion }),
    draftVersion,
    publicationVersion: toInteger(data.publicationVersion, 0),
    lastPublishedDraftVersion,
    online,
    takenDown,
    hasUnpublishedChanges: lastPublishedDraftVersion === null || lastPublishedDraftVersion !== draftVersion,
    publicUrl: toNullableString(data.publicUrl),
    updatedAt: toNullableString(data.updatedAt)
  }
}

const parseDetail = (raw: unknown): IHubPageDetail => {
  const data = isRecord(raw) ? raw : {}
  const draftData = isRecord(data.draft) ? data.draft : {}
  const summary = parseSummary(raw)
  const draft: IHubDraft = {
    title: typeof draftData.title === 'string' ? draftData.title : summary.sourceType === PageSourceType.Html ? null : summary.title,
    markdown: typeof draftData.markdown === 'string' ? draftData.markdown : '',
    contentHash: toNullableString(draftData.contentHash),
    coverUrl: toNullableString(draftData.coverUrl) || null
  }
  return {
    page: {
      ...summary,
      title: summary.title || (draft.title ?? ''),
      previewUrl: toNullableString(data.previewUrl),
      draftUrl: toNullableString(data.draftUrl),
      coverUrl: draft.coverUrl
    },
    draft
  }
}

const parsePublication = (raw: unknown): IHubPublication => {
  const data = isRecord(raw) ? raw : {}
  return {
    id: typeof data.id === 'string' ? data.id : '',
    online: data.online === true,
    publicationVersion: toInteger(data.publicationVersion, 0),
    publicUrl: toNullableString(data.publicUrl),
    cacheWindowSeconds: toNullableInteger(data.cacheWindowSeconds)
  }
}

/**
 * The content this file last sent or accepted, to tell a lost save response from an edit elsewhere. Title and cover
 * are left out: a save without them keeps the cloud ones, so changing them elsewhere is not a conflict.
 */
const digestDraft = (sourceType: PageSourceType, draft: IHubDraft): string => {
  return sourceType === PageSourceType.Html
    ? sha256(JSON.stringify(['html', draft.contentHash]))
    : sha256(JSON.stringify(['markdown', draft.markdown]))
}

/** The cloud draft is the one this file last sent or accepted. Also accepts Markdown digests of bindings written before 3.3.4. */
const isAcknowledgedDraft = (sourceType: PageSourceType, draft: IHubDraft, acknowledged: string | undefined): boolean => {
  if (acknowledged === undefined) return false
  if (digestDraft(sourceType, draft) === acknowledged) return true
  return sourceType === PageSourceType.Markdown && sha256(JSON.stringify([draft.title, draft.markdown, draft.coverUrl])) === acknowledged
}

/** Everything a save sends except the version; HTML content by its hash. */
const digestSentDraft = (draft: IHubDraft): string => {
  return sha256(JSON.stringify([draft.title, draft.coverUrl, draft.contentHash ?? draft.markdown]))
}

/** The server draft already equals the draft a save would send. An empty cover (removed) equals no cover. */
const isSameDraft = (sourceType: PageSourceType, draft: IHubDraft, server: IHubDraft): boolean => {
  if ((draft.coverUrl || null) !== (server.coverUrl || null) || (draft.title ?? null) !== (server.title ?? null)) return false
  return sourceType === PageSourceType.Html
    ? draft.contentHash !== null && draft.contentHash === server.contentHash
    : draft.markdown === server.markdown
}

/** `.html`/`.htm` files are HTML pages; every other file is Markdown. */
const getSourceType = (filePath: string): PageSourceType => /\.html?$/i.test(filePath) ? PageSourceType.Html : PageSourceType.Markdown

/** Sorted-key JSON so the uploader identity does not depend on key order in the config file. */
const stableStringify = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

const toFileResult = (file: IPageLocalFile): IPageFileResult => ({
  path: file.path,
  displayPath: file.displayPath,
  kind: file.kind,
  isCover: file.isCover,
  references: file.references
})

/** `<name>.picgo.md` / `<name>.picgo.html` next to the source; `null` when the source already is such a copy. */
const getLocalCopyPath = (sourcePath: string, sourceType: PageSourceType = getSourceType(sourcePath)): string | null => {
  const suffix = sourceType === PageSourceType.Html ? '.picgo.html' : '.picgo.md'
  const base = path.basename(sourcePath)
  if (base.toLowerCase().endsWith(suffix)) return null
  const extension = path.extname(base)
  const name = extension ? base.slice(0, -extension.length) : base
  return path.join(path.dirname(sourcePath), name + suffix)
}

const toPosixPath = (value: string): string => value.replace(/\\/g, '/')

/**
 * The Markdown page workflow behind `ctx.cloud.page`.
 *
 * It never prints or prompts. Callers confirm the files to upload (`scan` → `save({ approvedFiles })`, or an approver
 * callback), listen to `IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS` for progress, and receive typed results or
 * `PageError`s with stable codes.
 */
class PageService implements ICloudPageManager {
  private readonly ctx: IPicGo
  private readonly client: AuthRequestClient
  private readonly operationRetryDelays: readonly number[]
  /** By-ID operations that failed without a definite answer, by page ID and action (this process only). */
  private readonly pageOperations = new Map<string, IPageOperation>()
  /** Markdown reference scanners; the built-in `markdown` scanner is always registered. */
  readonly referenceScanners: PageReferenceScanners = new PageReferenceScanners()

  constructor (ctx: IPicGo, client: AuthRequestClient = new AuthRequestClient(ctx), options: IPageServiceOptions = {}) {
    this.ctx = ctx
    this.client = client
    this.operationRetryDelays = options.operationRetryDelays ?? DEFAULT_OPERATION_RETRY_DELAYS
  }

  async getAccess (): Promise<IPageAccess> {
    this.requireToken()
    let profile: IHubProfile
    try {
      profile = await this.client.request<IHubProfile>({ method: 'GET', url: '/api/profile/me' })
    } catch (error) {
      throw this.fromRequestError(error)
    }
    const userId = profile.user?.id
    if (!userId) throw this.error(PageErrorCode.RequestFailed, { reason: 'missing user id' })
    // Older Hub versions do not report the flag; their page routes answer 403 by themselves.
    return { userId, pageAuthoringEnabled: profile.pageAuthoringEnabled !== false }
  }

  async scan (markdownPath: string, options: IPageScanOptions = {}): Promise<IPageScanResult> {
    const { scan } = await this.scanSource(markdownPath, options)
    return scan
  }

  async save (markdownPath: string, options: IPageSaveOptions): Promise<IPageSaveResult> {
    const access = await this.requireAccess()
    const sourcePath = await this.resolveMarkdownPath(markdownPath)
    const sourceType = getSourceType(sourcePath)
    return await this.withBinding(access.userId, sourcePath, async (existing, write) => {
      if (existing?.pending) throw this.error(PageErrorCode.OperationPending, {}, { details: this.toPending(existing.pending) })
      if (existing?.created && options.newPage !== true) this.requireSourceType(existing.sourceType ?? PageSourceType.Markdown, sourceType)
      // Upload options apply with `guiApi` too: they are passed to `guiApi.upload`, and the cache key uses them.
      const scanned = await this.scanSource(sourcePath, {
        cover: typeof options.cover === 'string' ? options.cover : undefined,
        forceUpload: options.forceUpload,
        uploader: options.uploader,
        configName: options.configName,
        configId: options.configId
      }, access.userId)
      const approved = await this.resolveApproval(scanned.scan, options.approvedFiles)

      // Create or read the page before uploading so a conflict fails before any upload.
      const binding = !existing || options.newPage ? createPageBinding() : existing
      binding.sourceType = binding.created ? binding.sourceType : sourceType
      const server = await this.ensurePage(binding, existing, options.newPage === true, write)
      this.requireSourceType(server.page.sourceType, sourceType)
      if (server.page.draftVersion !== binding.draftVersion && !isAcknowledgedDraft(sourceType, server.draft, binding.acknowledgedDraft)
        && options.replaceCloudDraft !== true) {
        throw this.error(PageErrorCode.DraftConflict, {}, {
          details: { draftVersion: server.page.draftVersion, savedDraftVersion: binding.draftVersion }
        })
      }

      const outcome = await this.uploadFiles(scanned, approved, options.forceUpload === true, options.guiApi)
      const replacements: IMarkdownReplacement[] = []
      const warnings: IPageScanWarning[] = [...scanned.warnings]
      for (const file of [...outcome.uploaded, ...outcome.cached]) {
        for (const merged of scanned.referencesByFile.get(file.path) ?? []) {
          try {
            replacements.push({ start: merged.reference.start, end: merged.reference.end, text: rewriteReference(merged, file.url) })
          } catch (error) {
            // A broken rewrite hook keeps the original text instead of failing the save.
            warnings.push({
              code: PageScanWarningCode.RewriteFailed,
              scanner: merged.scannerId,
              message: error instanceof Error ? error.message : String(error)
            })
          }
        }
      }
      let rewritten: string
      if (scanned.html) {
        const urlByFile = new Map([...outcome.uploaded, ...outcome.cached].map(file => [file.path, file.url]))
        const { fileByPlanPath, plan } = scanned.html
        const assembled = await inlineHtml(scanned.source.text, {
          ...this.htmlHost(),
          htmlPath: toPosixPath(sourcePath),
          mediaUrl: (planPath: string) => urlByFile.get(fileByPlanPath.get(planPath) ?? ''),
          replacements,
          cache: plan.cache
        })
        rewritten = assembled.html
      } else {
        rewritten = rewriteMarkdown(scanned.source.text, replacements)
      }

      const localCopy = options.localCopy ?? this.ctx.getConfig<boolean | undefined>(PAGE_LOCAL_COPY_CONFIG_KEY) !== false
      const localCopyPath = localCopy ? getLocalCopyPath(sourcePath, sourceType) : null
      if (localCopyPath) await writeFileAtomic(localCopyPath, rewritten, { encoding: 'utf8' })

      const content = rewritten.replace(/^\uFEFF/, '')
      const coverFile = [...outcome.uploaded, ...outcome.cached].find(file => file.isCover)
      const givenCover = typeof options.cover === 'string' ? scanned.scan.coverUrl ?? coverFile?.url ?? null : null
      const givenTitle = options.title?.trim() || null
      // A title or cover that is not given keeps the page's current one, so only the content decides whether a save is
      // a change. A new page takes them from the document instead: an HTML page whose HTML was never saved (as Hub
      // decides it), or a Markdown page at draft version 0 without a title (a copy of a page starts at version 0 too,
      // but carries its source's title, so it keeps it).
      const isNewPage = sourceType === PageSourceType.Html
        ? server.draft.contentHash === null
        : server.page.draftVersion === 0 && !server.draft.title
      let draft: IHubDraft
      let body: Record<string, unknown>
      if (sourceType === PageSourceType.Html) {
        const size = new TextEncoder().encode(content).length
        if (size > MAX_HTML_BYTES) {
          throw this.error(PageErrorCode.HtmlTooLarge, { limit: String(MAX_HTML_BYTES) }, { details: { size, limitBytes: MAX_HTML_BYTES } })
        }
        // On a new page Hub reads a null title or cover from <title> and og:image. An empty cover removes it, even
        // when the document has og:image; it is also what the `sentDraft` digest records, unlike "from the document".
        const coverUrl = options.cover === null ? '' : givenCover ?? (isNewPage ? null : server.draft.coverUrl)
        draft = { title: givenTitle ?? (isNewPage ? null : server.draft.title), markdown: '', contentHash: sha256(content), coverUrl }
        body = { draftVersion: server.page.draftVersion, title: draft.title, html: content, coverUrl: draft.coverUrl }
      } else {
        const coverUrl = options.cover === null ? null : givenCover ?? server.draft.coverUrl
        const title = givenTitle ?? (isNewPage ? scanned.scan.suggestedTitle : server.draft.title ?? scanned.scan.suggestedTitle)
        draft = { title, markdown: content, contentHash: null, coverUrl }
        body = { draftVersion: server.page.draftVersion, title: draft.title, markdown: draft.markdown, coverUrl: draft.coverUrl }
      }
      // Nothing to save when the cloud draft already is what this save would send: the same draft as on the server,
      // or the draft this file last sent, with no edits elsewhere since. The draft version is then not bumped. Both
      // compare the resolved draft, so a title or cover that is not given never counts as a change.
      const sentDraft = digestSentDraft(draft)
      const unchanged = isSameDraft(sourceType, draft, server.draft)
        || (server.page.draftVersion === binding.draftVersion && binding.sentDraft === sentDraft)
      if (unchanged) {
        binding.draftVersion = server.page.draftVersion
        binding.acknowledgedDraft = digestDraft(sourceType, server.draft)
        binding.sentDraft = sentDraft
        binding.sourceHash = scanned.sourceHash
        binding.sourceType = sourceType
        await write(binding)
        return { markdownPath: sourcePath, page: server.page, localCopyPath, coverUrl: server.draft.coverUrl, unchanged: true, ...outcome, warnings }
      }

      binding.acknowledgedDraft = digestDraft(sourceType, draft)
      await write(binding)
      const saved = parseDetail(await this.api('PUT', `/${binding.pageId}/draft`, body))
      binding.draftVersion = saved.page.draftVersion
      binding.acknowledgedDraft = digestDraft(sourceType, saved.draft)
      binding.sentDraft = sentDraft
      binding.sourceHash = scanned.sourceHash
      binding.sourceType = sourceType
      await write(binding)

      return {
        markdownPath: sourcePath,
        page: saved.page,
        localCopyPath,
        coverUrl: saved.draft.coverUrl,
        unchanged: false,
        ...outcome,
        warnings
      }
    })
  }

  async getStatus (markdownPath: string): Promise<IPageStatusResult> {
    const access = await this.requireAccess()
    const sourcePath = await this.resolveMarkdownPath(markdownPath)
    return await this.withBinding(access.userId, sourcePath, async (state) => {
      const binding = this.requireBinding(state)
      return await this.buildStatus(sourcePath, binding)
    })
  }

  async forgetPending (markdownPath: string, key: string): Promise<IPageStatusResult> {
    const access = await this.requireAccess()
    const sourcePath = await this.resolveMarkdownPath(markdownPath)
    return await this.withBinding(access.userId, sourcePath, async (state, write) => {
      const binding = this.requireBinding(state)
      if (binding.pending?.key !== key) {
        throw this.error(PageErrorCode.OperationPending, {}, { details: binding.pending ? this.toPending(binding.pending) : null })
      }
      delete binding.pending
      await write(binding)
      return await this.buildStatus(sourcePath, binding)
    })
  }

  async bind (markdownPath: string, pageId: string): Promise<IPageStatusResult> {
    if (!isPageId(pageId)) throw this.error(PageErrorCode.InvalidPageId, { id: pageId })
    const access = await this.requireAccess()
    const sourcePath = await this.resolveMarkdownPath(markdownPath)
    return await this.withBinding(access.userId, sourcePath, async (state, write) => {
      if (state?.pending) throw this.error(PageErrorCode.OperationPending, {}, { details: this.toPending(state.pending) })
      const current = parseDetail(await this.api('GET', `/${pageId.toLowerCase()}`))
      this.requireSourceType(current.page.sourceType, getSourceType(sourcePath))
      const base = state?.pageId === current.page.id ? state : createPageBinding()
      const binding: IPageBinding = {
        ...base,
        pageId: current.page.id,
        created: true,
        sourceType: current.page.sourceType,
        draftVersion: current.page.draftVersion,
        acknowledgedDraft: digestDraft(current.page.sourceType, current.draft)
      }
      // The local file was not saved into this draft, so local changes are unknown.
      delete binding.sourceHash
      await write(binding)
      return { markdownPath: sourcePath, page: current.page, pending: null, draftChanged: false, localChanged: null }
    })
  }

  async publish (markdownPath: string, options: IPagePublishOptions = {}): Promise<IPagePublicationResult> {
    const access = await this.requireAccess()
    const sourcePath = await this.resolveMarkdownPath(markdownPath)
    return await this.withBinding(access.userId, sourcePath, async (state, write) => {
      const binding = this.requireBinding(state)
      const current = parseDetail(await this.api('GET', `/${binding.pageId}`)).page
      if (binding.pending) {
        if (binding.pending.action !== PageOperationAction.Publish) {
          throw this.error(PageErrorCode.OperationPending, {}, { details: this.toPending(binding.pending) })
        }
        return await this.runOperation(sourcePath, binding, binding.pending, current, write)
      }
      if (current.draftVersion !== binding.draftVersion) {
        throw this.error(PageErrorCode.DraftConflict, {}, {
          details: { draftVersion: current.draftVersion, savedDraftVersion: binding.draftVersion }
        })
      }
      this.checkPublishVersions(current, options)
      if (options.ignoreLocalChanges !== true && await this.hasLocalChanges(sourcePath, binding) === true) {
        throw this.error(PageErrorCode.LocalChanged, { path: sourcePath })
      }
      return await this.runOperation(sourcePath, binding, this.createOperation(PageOperationAction.Publish, current), current, write)
    })
  }

  async withdraw (markdownPath: string, options: IPageWithdrawOptions = {}): Promise<IPagePublicationResult> {
    const access = await this.requireAccess()
    const sourcePath = await this.resolveMarkdownPath(markdownPath)
    return await this.withBinding(access.userId, sourcePath, async (state, write) => {
      const binding = this.requireBinding(state)
      const current = parseDetail(await this.api('GET', `/${binding.pageId}`)).page
      if (binding.pending) {
        if (binding.pending.action !== PageOperationAction.Withdraw) {
          throw this.error(PageErrorCode.OperationPending, {}, { details: this.toPending(binding.pending) })
        }
        return await this.runOperation(sourcePath, binding, binding.pending, current, write)
      }
      this.checkPublicationVersion(current, options.expectedPublicationVersion)
      if (!current.online) return { markdownPath: sourcePath, page: current, cacheWindowSeconds: null }
      return await this.runOperation(sourcePath, binding, this.createOperation(PageOperationAction.Withdraw, current), current, write)
    })
  }

  async publishPage (pageId: string, options: IPagePublishByIdOptions = {}): Promise<IPagePublicationResult> {
    return await this.runPageOperation(pageId, PageOperationAction.Publish, (current) => this.checkPublishVersions(current, options))
  }

  async withdrawPage (pageId: string, options: IPageWithdrawOptions = {}): Promise<IPagePublicationResult> {
    return await this.runPageOperation(pageId, PageOperationAction.Withdraw, (current) => {
      this.checkPublicationVersion(current, options.expectedPublicationVersion)
    })
  }

  async list (query: IPageListQuery = {}): Promise<IPageListResult> {
    await this.requireAccess()
    const limit = query.limit ?? DEFAULT_LIST_LIMIT
    const offset = query.offset ?? 0
    const search = query.search?.trim() ?? ''
    const raw = await this.api('GET', '', undefined, { limit, offset, ...(search === '' ? {} : { q: search }) })
    const data = isRecord(raw) ? raw : {}
    const items = Array.isArray(data.items) ? data.items.map(parseSummary) : []
    const total = toInteger(data.total, items.length)
    return {
      items,
      total,
      matchedTotal: toNullableInteger(data.matchedTotal) ?? (search === '' ? total : null),
      hasMore: data.hasMore === true,
      pageLimit: toNullableInteger(data.pageLimit),
      limit: toInteger(data.limit, limit),
      offset: toInteger(data.offset, offset)
    }
  }

  async get (pageId: string): Promise<IPageInfo> {
    if (!isPageId(pageId)) throw this.error(PageErrorCode.InvalidPageId, { id: pageId })
    await this.requireAccess()
    return parseDetail(await this.api('GET', `/${pageId.toLowerCase()}`)).page
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Local scan and upload

  private async scanSource (markdownPath: string, options: IPageScanOptions, cloudUserId?: string): Promise<IScannedSource> {
    const source = await this.readSource(markdownPath)
    const identity = await this.resolveUploaderIdentity(options, cloudUserId)
    const isHtml = source.sourceType === PageSourceType.Html
    const analysis = isHtml ? analyzeHtml(source.text) : analyzeMarkdown(source.text)
    const { references, warnings } = await runReferenceScanners(this.referenceScanners.getEntries(), {
      sourceType: source.sourceType,
      source: source.text,
      maskedSource: analysis.maskedSource,
      skippedRanges: analysis.skippedRanges,
      sourcePath: source.markdownPath,
      directory: source.directory
    })
    const files = new Map<string, IPageLocalFile>()
    const referencesByFile = new Map<string, IMergedReference[]>()
    const contentHashes = new Map<string, string>()
    const cache = new PageUploadCache(this.getCachePath())

    const addFile = async (
      value: string, reference: IPageReference, isCover: boolean, scanReference?: IMergedReference
    ): Promise<IPageLocalFile | null> => {
      const target = toLocalTarget(value, source.directory)
      if (!target) return null
      const resolved = await resolveLocalFile(target)
      const kind = getAssetKind(resolved.path)
      const kinds = scanReference?.reference.kinds
      if (kinds && !kinds.includes(kind)) return null
      let file = files.get(resolved.path)
      if (!file) {
        file = {
          path: resolved.path,
          displayPath: toDisplayPath(resolved.path, source.directory),
          kind,
          status: !resolved.exists
            ? PageFileStatus.Missing
            : resolved.isFile && kind !== PageAssetKind.Other ? PageFileStatus.Ready : PageFileStatus.Unsupported,
          size: resolved.size,
          isCover: false,
          references: [],
          cachedUrl: null
        }
        files.set(resolved.path, file)
      }
      file.isCover = file.isCover || isCover
      file.references.push(reference)
      if (scanReference) {
        referencesByFile.set(file.path, [...(referencesByFile.get(file.path) ?? []), scanReference])
      }
      return file
    }

    for (const merged of references) {
      const { reference } = merged
      await addFile(reference.path, {
        scanner: merged.scannerId,
        syntax: reference.syntax,
        rawPath: reference.raw,
        ...analysis.position(reference.start),
        ...(reference.tagName ? { tagName: reference.tagName } : {})
      }, false, merged)
    }

    let html: IScannedSource['html']
    let inline: IPageInlinePlan | null = null
    if (isHtml) {
      const plan = await inlineHtml(source.text, { ...this.htmlHost(), htmlPath: toPosixPath(source.markdownPath) })
      const fileByPlanPath = new Map<string, string>()
      for (const media of plan.media) {
        const file = await addFile(media.path, {
          scanner: HTML_INLINE_ID,
          syntax: media.syntax,
          rawPath: media.rawPath,
          line: media.line,
          column: media.column,
          file: toDisplayPath(path.resolve(media.file), source.directory)
        }, false)
        if (file) fileByPlanPath.set(media.path, file.path)
      }
      warnings.push(...plan.warnings.map(warning => ({
        ...warning,
        ...(warning.file ? { file: toDisplayPath(path.resolve(warning.file), source.directory) } : {})
      })))
      const group = (kind: InlineResourceKind): IPageInlineFile[] => plan.resources.filter(item => item.kind === kind).map(item => {
        const filePath = path.resolve(item.path)
        return { path: filePath, displayPath: toDisplayPath(filePath, source.directory), size: item.size }
      })
      inline = {
        stylesheets: group(InlineResourceKind.Stylesheet),
        scripts: group(InlineResourceKind.Script),
        modules: group(InlineResourceKind.Module),
        fonts: group(InlineResourceKind.Font),
        dataFiles: group(InlineResourceKind.Data)
      }
      html = { plan, fileByPlanPath }
    }

    let coverUrl: string | null = null
    if (options.cover !== undefined && options.cover.trim() !== '') {
      if (isRemoteUrl(options.cover)) {
        coverUrl = options.cover.trim()
      } else {
        const cover = await addFile(options.cover, {
          scanner: PageReferenceSyntax.Cover, syntax: PageReferenceSyntax.Cover, rawPath: options.cover, line: 0, column: 0
        }, true)
        if (!cover || cover.status === PageFileStatus.Missing) {
          throw this.error(PageErrorCode.CoverNotFound, { path: options.cover })
        }
        if (cover.status !== PageFileStatus.Ready || cover.kind !== PageAssetKind.Image) {
          throw this.error(PageErrorCode.CoverUnsupported, { path: options.cover })
        }
      }
    }

    for (const file of files.values()) {
      if (file.status !== PageFileStatus.Ready) continue
      const contentHash = await hashFile(file.path)
      contentHashes.set(file.path, contentHash)
      if (options.forceUpload === true) continue
      const entry = await cache.get(PageUploadCache.createKey(identity.key, contentHash))
      file.cachedUrl = entry?.url ?? null
    }

    return {
      source,
      sourceHash: this.computeSourceHash(source, html?.plan),
      ...(html ? { html } : {}),
      scan: {
        markdownPath: source.markdownPath,
        sourceType: source.sourceType,
        suggestedTitle: (isHtml ? findHtmlTitle(source.text) : suggestTitle(source.text))
          || path.basename(source.markdownPath, path.extname(source.markdownPath)),
        inline,
        files: Array.from(files.values()),
        coverUrl,
        uploader: identity.info,
        warnings
      },
      referencesByFile,
      warnings,
      identity,
      contentHashes
    }
  }

  private async resolveApproval (scan: IPageScanResult, approval: IPageSaveOptions['approvedFiles']): Promise<Set<string>> {
    const decision = typeof approval === 'function' ? await approval(scan) : approval
    if (decision === false) throw this.error(PageErrorCode.Cancelled)
    // Approved paths may come from an earlier scan; match them the way this scan resolved them.
    const approved = new Set<string>()
    for (const item of decision) {
      approved.add(item)
      approved.add(await realpath(item).catch(() => item))
    }
    return approved
  }

  private async uploadFiles (
    scanned: IScannedSource,
    approved: Set<string>,
    forceUpload: boolean,
    guiApi?: IGuiUploader
  ): Promise<Pick<IPageSaveResult, 'uploaded' | 'cached' | 'failed' | 'missing' | 'skipped'>> {
    const uploaded: IPageUploadedFile[] = []
    const cached: IPageUploadedFile[] = []
    const failed: IPageFailedFile[] = []
    const missing: IPageFileResult[] = []
    const skipped: IPageSkippedFile[] = []
    const queue: IPageLocalFile[] = []

    for (const file of scanned.scan.files) {
      if (file.status === PageFileStatus.Missing) {
        missing.push(toFileResult(file))
      } else if (file.status === PageFileStatus.Unsupported) {
        skipped.push({ ...toFileResult(file), reason: PageSkipReason.Unsupported })
      } else if (!approved.has(file.path)) {
        skipped.push({ ...toFileResult(file), reason: PageSkipReason.NotApproved })
      } else {
        queue.push(file)
      }
    }

    const cache = new PageUploadCache(this.getCachePath())
    for (const [position, file] of queue.entries()) {
      const result = toFileResult(file)
      const progress = (stage: PageUploadStage, extra: Pick<IPageUploadProgress, 'url' | 'reason'> = {}): void => {
        const payload: IPageUploadProgress = {
          markdownPath: scanned.source.markdownPath, file: result, index: position + 1, total: queue.length, stage, ...extra
        }
        this.ctx.emit(IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS, payload)
      }
      const contentHash = scanned.contentHashes.get(file.path) ?? await hashFile(file.path)
      const cacheKey = PageUploadCache.createKey(scanned.identity.key, contentHash)
      // Identical content earlier in this save is already in the cache, so it is not uploaded twice.
      const entry = forceUpload ? undefined : await cache.get(cacheKey)
      if (entry) {
        await cache.touch(cacheKey)
        cached.push({ ...result, url: entry.url })
        progress(PageUploadStage.Cached, { url: entry.url })
        continue
      }
      progress(PageUploadStage.Uploading)
      const attempt = await this.uploadOne(file.path, scanned.identity.option, guiApi)
      if (attempt.url) {
        await cache.set(cacheKey, attempt.url, file.size ?? 0)
        uploaded.push({ ...result, url: attempt.url })
        progress(PageUploadStage.Uploaded, { url: attempt.url })
      } else {
        failed.push({ ...result, reason: attempt.reason })
        progress(PageUploadStage.Failed, { reason: attempt.reason })
      }
    }
    await cache.flush()
    return { uploaded, cached, failed, missing, skipped }
  }

  /**
   * Uploads one file: with the desktop app's `guiApi` when given (a normal GUI upload), otherwise through `ctx.upload`,
   * so transformers and plugins apply either way. One file per call keeps progress per file and makes the result
   * unambiguous; the item is still matched by `origin` when the uploader reports it. No URL means failure.
   */
  private async uploadOne (filePath: string, option: UploadOption | undefined, guiApi?: IGuiUploader): Promise<{ url: string, reason: string }> {
    let lastError: unknown
    const onFailed = (error: unknown): void => {
      lastError = error
    }
    this.ctx.on(IBuildInEvent.FAILED, onFailed)
    try {
      // Without a requested option, `guiApi.upload` gets no second argument and the app uses its current uploader.
      const result = guiApi
        ? await (option ? guiApi.upload([filePath], option) : guiApi.upload([filePath]))
        : await this.ctx.upload([filePath], option)
      const items: IImgInfo[] = Array.isArray(result) ? result : []
      const item = items.find(output => output?.origin === filePath && typeof output.imgUrl === 'string' && output.imgUrl !== '')
        ?? (items.length === 1 ? items[0] : undefined)
      if (typeof item?.imgUrl === 'string' && item.imgUrl !== '') return { url: item.imgUrl, reason: '' }
      const reasonSource = result instanceof Error ? result : lastError
      return { url: '', reason: this.describeError(reasonSource) }
    } catch (error) {
      return { url: '', reason: this.describeError(error) }
    } finally {
      this.ctx.off(IBuildInEvent.FAILED, onFailed)
    }
  }

  private describeError (error: unknown): string {
    if (error === undefined) return this.ctx.i18n.translate<ILocalesKey>('CLOUD_PAGE_UPLOAD_NO_RESULT')
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : getCloudErrorMessage(error, '')
    return message.replace(/\s*\n\s*/g, ' ').trim() || this.ctx.i18n.translate<ILocalesKey>('CLOUD_PAGE_UPLOAD_NO_RESULT')
  }

  /**
   * `cloudUserId` is the signed-in PicGo Cloud account (`undefined`: look it up when needed). It only joins the key for
   * the PicGo Cloud uploader: Hub accepts references to the author's own media only, so another account's URLs must
   * not be reused. Keys of other uploaders do not depend on it.
   */
  private async resolveUploaderIdentity (options: UploadOption, cloudUserId: string | null | undefined): Promise<IUploaderIdentity> {
    const option: UploadOption | undefined = options.uploader || options.configName || options.configId
      ? { uploader: options.uploader, configName: options.configName, configId: options.configId }
      : undefined
    // Throws UploadOptionError for unknown uploaders or configurations, like `picgo upload` does.
    const resolved = resolveUploadOptions(this.ctx, option)
    const type = resolved?.uploader ?? (this.ctx.getConfig<string | undefined>('picBed.uploader') ||
      this.ctx.getConfig<string | undefined>('picBed.current') || PICGO_CLOUD)
    let config: IUploaderConfigItem | IStringKeyMap<unknown> | undefined = resolved?.config
    if (!config) {
      try {
        config = this.ctx.uploaderConfig.getActiveConfig(type)
      } catch {
        config = undefined
      }
    }
    config = config ?? this.ctx.getConfig<IStringKeyMap<unknown> | undefined>(`picBed.${type}`)
    const values = Object.fromEntries(Object.entries(config ?? {}).filter(([key]) => !key.startsWith('_')))
    const configId = typeof config?._id === 'string' ? config._id : null
    const configName = typeof config?._configName === 'string' ? config._configName : null
    const parts: unknown[] = [
      type,
      configId,
      values,
      this.ctx.getConfig<string | undefined>('picBed.transformer') ?? 'path',
      this.ctx.getConfig<unknown>('settings.urlRewrite.rules') ?? null
    ]
    if (type === PICGO_CLOUD) parts.push({ cloudUserId: cloudUserId === undefined ? await this.findCloudUserId() : cloudUserId })
    const key = sha256(stableStringify(parts))
    return { info: { type, configId, configName }, key, option }
  }

  /** The signed-in Cloud user, or `null` when signed out or unreachable (scan works offline). */
  private async findCloudUserId (): Promise<string | null> {
    try {
      return (await this.getAccess()).userId
    } catch {
      return null
    }
  }

  private async readSource (markdownPath: string): Promise<ISource> {
    const resolved = await this.resolveMarkdownPath(markdownPath)
    let bytes: Buffer
    try {
      const stats = await stat(resolved)
      if (!stats.isFile()) throw new Error('not a file')
      if (stats.size > MAX_SOURCE_BYTES) throw this.error(PageErrorCode.SourceTooLarge, { path: markdownPath })
      const handle = await open(resolved, 'r')
      try {
        bytes = await handle.readFile()
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error instanceof PageError) throw error
      throw this.error(PageErrorCode.SourceUnreadable, { path: markdownPath }, { cause: error })
    }
    if (bytes.length > MAX_SOURCE_BYTES) throw this.error(PageErrorCode.SourceTooLarge, { path: markdownPath })
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch (error) {
      throw this.error(PageErrorCode.SourceUnreadable, { path: markdownPath }, { cause: error })
    }
    return { markdownPath: resolved, sourceType: getSourceType(resolved), directory: path.dirname(resolved), text, hash: sha256(bytes) }
  }

  private async resolveMarkdownPath (markdownPath: string): Promise<string> {
    const absolute = path.resolve(markdownPath)
    return await realpath(absolute).catch(() => absolute)
  }

  private async hasLocalChanges (sourcePath: string, binding: IPageBinding): Promise<boolean | null> {
    if (!binding.sourceHash) return null
    try {
      const source = await this.readSource(sourcePath)
      const plan = source.sourceType === PageSourceType.Html
        ? await inlineHtml(source.text, { ...this.htmlHost(), htmlPath: toPosixPath(source.markdownPath) })
        : undefined
      return this.computeSourceHash(source, plan) !== binding.sourceHash
    } catch {
      return true
    }
  }

  /** Markdown: the file hash. HTML: the page and every inlined stylesheet, script, module, font and data file. */
  private computeSourceHash (source: ISource, plan?: IHtmlInlineResult): string {
    if (!plan) return source.hash
    const files = plan.resources.map(item => [item.path, sha256(Buffer.from(plan.cache.get(item.path) ?? new Uint8Array()))])
    return sha256(JSON.stringify([source.hash, files.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)]))
  }

  private htmlHost (): { readFile: (filePath: string) => Promise<Uint8Array>, exists: (filePath: string) => Promise<boolean> } {
    return {
      readFile: async (filePath: string) => await readFile(filePath),
      exists: async (filePath: string) => (await stat(filePath).catch(() => null))?.isFile() === true
    }
  }

  private requireSourceType (pageType: PageSourceType, fileType: PageSourceType): void {
    if (pageType !== fileType) {
      throw this.error(PageErrorCode.SourceTypeMismatch, { pageType, fileType }, { details: { pageSourceType: pageType, fileSourceType: fileType } })
    }
  }

  private getCachePath (): string {
    return path.join(this.ctx.baseDir, PICGO_CLOUD_PAGE_UPLOAD_CACHE_FILE)
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Hub

  private requireToken (): void {
    const token = this.ctx.getConfig<string | undefined>('settings.picgoCloud.token')?.trim()
    if (!token) throw this.error(PageErrorCode.LoginRequired)
  }

  private async requireAccess (): Promise<IPageAccess> {
    const access = await this.getAccess()
    if (!access.pageAuthoringEnabled) throw this.error(PageErrorCode.AuthoringDisabled)
    return access
  }

  private async withBinding<T>(
    userId: string,
    sourcePath: string,
    action: (binding: IPageBinding | null, write: IBindingWriter) => Promise<T>
  ): Promise<T> {
    return await withPageBinding(this.ctx.baseDir, `${API_BASE_URL}:${userId}`, sourcePath,
      (lockPath) => this.error(PageErrorCode.Locked, { path: lockPath }), action)
  }

  private requireBinding (binding: IPageBinding | null): IPageBinding {
    if (!binding?.created) throw this.error(PageErrorCode.NotBound)
    return binding
  }

  private async buildStatus (sourcePath: string, binding: IPageBinding): Promise<IPageStatusResult> {
    const current = parseDetail(await this.api('GET', `/${binding.pageId}`))
    return {
      markdownPath: sourcePath,
      page: current.page,
      pending: binding.pending ? this.toPending(binding.pending) : null,
      draftChanged: current.page.draftVersion !== binding.draftVersion,
      localChanged: await this.hasLocalChanges(sourcePath, binding)
    }
  }

  /** Creates the bound page if needed (idempotent by page ID) and returns the server draft. */
  private async ensurePage (
    binding: IPageBinding, previous: IPageBinding | null, newPage: boolean, write: IBindingWriter
  ): Promise<IHubPageDetail> {
    if (binding.created) return parseDetail(await this.api('GET', `/${binding.pageId}`))
    await write(binding)
    let created: IHubPageDetail
    try {
      // Hub defaults to Markdown; only HTML pages send the type.
      const body = binding.sourceType === PageSourceType.Html ? { id: binding.pageId, sourceType: PageSourceType.Html } : { id: binding.pageId }
      created = parseDetail(await this.api('POST', '', body))
    } catch (error) {
      // Keep the old binding when a new page is refused, so the file stays connected to its page.
      if (previous && newPage && error instanceof PageError && error.code === PageErrorCode.CountLimit) await write(previous)
      throw error
    }
    binding.created = true
    await write(binding)
    return created
  }

  private checkPublishVersions (current: IPageInfo, options: IPagePublishByIdOptions): void {
    if (options.expectedDraftVersion !== undefined && options.expectedDraftVersion !== current.draftVersion) {
      throw this.error(PageErrorCode.DraftConflict, {}, { details: { draftVersion: current.draftVersion, expectedDraftVersion: options.expectedDraftVersion } })
    }
    this.checkPublicationVersion(current, options.expectedPublicationVersion)
  }

  private checkPublicationVersion (current: IPageInfo, expected: number | undefined): void {
    if (expected !== undefined && expected !== current.publicationVersion) {
      throw this.error(PageErrorCode.PublicationConflict, {}, { details: { publicationVersion: current.publicationVersion } })
    }
  }

  /** A new publish/withdraw of the current page state, with a fresh idempotency key. */
  private createOperation (action: PageOperationAction, current: IPageInfo): IPageOperation {
    return action === PageOperationAction.Publish
      ? { action, key: randomUUID(), draftVersion: current.draftVersion, publicationVersion: current.publicationVersion }
      : { action, key: randomUUID(), publicationVersion: current.publicationVersion }
  }

  /** A definite rejection ends an operation; network errors, 401, 429 and 5xx leave it for a retry with the same key. */
  private isDefiniteFailure (error: unknown): boolean {
    const status = error instanceof PageError ? error.status : undefined
    return status === 400 || status === 403 || status === 404 || status === 409 || status === 413
  }

  /**
   * Publishes or withdraws a page by ID. There is no local file, so an operation that failed without a definite
   * answer is remembered in memory only: the next call for the same page and action in this process reuses its key.
   */
  private async runPageOperation (
    pageId: string,
    action: PageOperationAction,
    check: (current: IPageInfo) => void
  ): Promise<IPagePublicationResult> {
    if (!isPageId(pageId)) throw this.error(PageErrorCode.InvalidPageId, { id: pageId })
    await this.requireAccess()
    const id = pageId.toLowerCase()
    const current = parseDetail(await this.api('GET', `/${id}`)).page
    const pendingKey = `${id}\n${action}`
    let operation = this.pageOperations.get(pendingKey)
    if (!operation) {
      check(current)
      if (action === PageOperationAction.Withdraw && !current.online) return { markdownPath: null, page: current, cacheWindowSeconds: null }
      operation = this.createOperation(action, current)
      this.pageOperations.set(pendingKey, operation)
    }
    try {
      const result = await this.sendOperation(id, operation, current)
      this.pageOperations.delete(pendingKey)
      return { markdownPath: null, ...result }
    } catch (error) {
      if (this.isDefiniteFailure(error)) this.pageOperations.delete(pendingKey)
      throw error
    }
  }

  private async runOperation (
    sourcePath: string,
    binding: IPageBinding,
    operation: IPageOperation,
    current: IPageInfo,
    write: IBindingWriter
  ): Promise<IPagePublicationResult> {
    binding.pending = operation
    await write(binding)
    try {
      const result = await this.sendOperation(binding.pageId, operation, current)
      delete binding.pending
      await write(binding)
      return { markdownPath: sourcePath, ...result }
    } catch (error) {
      if (this.isDefiniteFailure(error)) {
        delete binding.pending
        await write(binding)
      }
      throw error
    }
  }

  /** Sends the operation (retrying with the same key when the answer is unknown) and merges the result into `current`. */
  private async sendOperation (
    pageId: string,
    operation: IPageOperation,
    current: IPageInfo
  ): Promise<Pick<IPagePublicationResult, 'page' | 'cacheWindowSeconds'>> {
    const body = operation.action === PageOperationAction.Publish
      ? { key: operation.key, publicationVersion: operation.publicationVersion, draftVersion: operation.draftVersion }
      : { key: operation.key, publicationVersion: operation.publicationVersion }
    const result = parsePublication(await this.postOperation(`/${pageId}/${operation.action}`, body))
    const lastPublishedDraftVersion = operation.action === PageOperationAction.Publish
      ? operation.draftVersion ?? current.draftVersion
      : current.lastPublishedDraftVersion
    const page: IPageInfo = {
      ...current,
      online: result.online,
      publicationVersion: result.publicationVersion,
      publicUrl: result.publicUrl ?? current.publicUrl,
      lastPublishedDraftVersion,
      hasUnpublishedChanges: lastPublishedDraftVersion !== current.draftVersion,
      status: getPageStatus({ online: result.online, takenDown: current.takenDown, lastPublishedDraftVersion })
    }
    return { page, cacheWindowSeconds: result.cacheWindowSeconds }
  }

  /**
   * Sends a publish/withdraw. Hub deduplicates by the operation key, so a request that failed without a definite
   * answer (network error, 429, 5xx) is retried with the same body; the operation may already have been applied.
   */
  private async postOperation (pathname: string, body: Record<string, unknown>): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.api('POST', pathname, body)
      } catch (error) {
        const status = error instanceof PageError ? error.status : undefined
        // Network errors carry no HTTP status (0).
        const retryable = status === undefined || status === 0 || status === 429 || status >= 500
        if (!retryable || attempt >= this.operationRetryDelays.length) throw error
        await new Promise<void>(resolve => setTimeout(resolve, this.operationRetryDelays[attempt]))
      }
    }
  }

  private toPending (operation: IPageOperation): IPagePendingOperation {
    return {
      action: operation.action,
      key: operation.key,
      publicationVersion: operation.publicationVersion,
      ...(operation.draftVersion === undefined ? {} : { draftVersion: operation.draftVersion })
    }
  }

  private async api (method: 'GET' | 'POST' | 'PUT', pathname: string, data?: unknown, params?: IStringKeyMap<number | string>): Promise<unknown> {
    try {
      const response = await this.client.request<IHubResponse<unknown>>({
        method,
        url: '/api/pages' + pathname,
        ...(data === undefined ? {} : { data }),
        ...(params === undefined ? {} : { params })
      })
      return response.data
    } catch (error) {
      throw this.fromRequestError(error)
    }
  }

  /** Maps Hub failures by HTTP status and backend code. */
  private fromRequestError (error: unknown): PageError {
    if (error instanceof PageError) return error
    const status = getCloudErrorStatus(error)
    const apiCode = getCloudErrorCode(error)
    const details = getCloudErrorData(error)?.details
    const options = { status, apiCode, details, cause: error }
    if (status === 401) return this.error(PageErrorCode.LoginRequired, {}, options)
    if (status === 403 && apiCode === ApiErrorCode.Forbidden) return this.error(PageErrorCode.AuthoringDisabled, {}, options)
    if (status === 404) return this.error(PageErrorCode.NotFound, {}, options)
    if (status === 409 && apiCode === ApiErrorCode.PageDraftConflict) return this.error(PageErrorCode.DraftConflict, {}, options)
    if (status === 409 && apiCode === ApiErrorCode.PagePublicationConflict) {
      return this.error(PageErrorCode.PublicationConflict, {}, options)
    }
    if (status === 409 && apiCode === ApiErrorCode.PageCountLimit) return this.error(PageErrorCode.CountLimit, {}, options)
    if (status === 413 && apiCode === ApiErrorCode.PageHtmlSize) {
      const limit = isRecord(details) && typeof details.limitBytes === 'number' ? details.limitBytes : MAX_HTML_BYTES
      return this.error(PageErrorCode.HtmlTooLarge, { limit: String(limit) }, options)
    }
    if (status === 413) return this.error(PageErrorCode.SourceTooLarge, { path: '' }, options)
    if (status === 503 && apiCode === ApiErrorCode.PagePublishingUnavailable) {
      return this.error(PageErrorCode.PublishingUnavailable, {}, options)
    }
    return this.error(PageErrorCode.RequestFailed, { reason: getCloudErrorMessage(error) }, options)
  }

  private error (code: PageErrorCode, args: IStringKeyMap<string> = {}, options: IPageErrorOptions = {}): PageError {
    return createPageError(this.ctx, code, args, options)
  }
}

export { getLocalCopyPath, getSourceType, PAGE_LOCAL_COPY_CONFIG_KEY, PageService }
