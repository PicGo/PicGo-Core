import { randomUUID } from 'node:crypto'
import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import type { ILocalesKey } from '../../../../i18n/zh-CN'
import type { IImgInfo, IPicGo, IStringKeyMap, IUploaderConfigItem, UploadOption } from '../../../../types'
import {
  PageAssetKind,
  PageErrorCode,
  PageFileStatus,
  PageOperationAction,
  PageReferenceSyntax,
  PageScanWarningCode,
  PageSkipReason,
  PageStatus,
  PageUploadStage
} from '../../../../types/page'
import type {
  ICloudPageManager,
  IPageAccess,
  IPageFailedFile,
  IPageFileResult,
  IPageInfo,
  IPageListQuery,
  IPageListResult,
  IPageLocalFile,
  IPagePendingOperation,
  IPagePublicationResult,
  IPagePublishOptions,
  IPageReference,
  IPageReferenceScannerRegistry,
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
import { analyzeMarkdown, rewriteMarkdown, suggestTitle } from './markdownScanner'
import type { IMarkdownReplacement } from './markdownScanner'
import { PageReferenceScanners, rewriteReference, runReferenceScanners } from './referenceScanners'
import type { IMergedReference } from './referenceScanners'
import { hashFile, PageUploadCache, sha256 } from './uploadCache'

/** Config key of the `<name>.picgo.md` switch. Shared with the PicGo desktop app. */
const PAGE_LOCAL_COPY_CONFIG_KEY = 'settings.picgoCloud.pageLocalCopy'
const LOCAL_COPY_SUFFIX = '.picgo.md'
/** Local allocation guard. Hub enforces the real Markdown limit. */
const MAX_SOURCE_BYTES = 16 * 1024 * 1024
const DEFAULT_LIST_LIMIT = 20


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
  title: string
  markdown: string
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
    title: typeof draftData.title === 'string' ? draftData.title : summary.title,
    markdown: typeof draftData.markdown === 'string' ? draftData.markdown : '',
    coverUrl: toNullableString(draftData.coverUrl)
  }
  return {
    page: {
      ...summary,
      title: summary.title || draft.title,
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

const digestDraft = (draft: IHubDraft): string => sha256(JSON.stringify([draft.title, draft.markdown, draft.coverUrl]))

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

const getLocalCopyPath = (markdownPath: string): string | null => {
  const base = path.basename(markdownPath)
  if (base.toLowerCase().endsWith(LOCAL_COPY_SUFFIX)) return null
  const extension = path.extname(base)
  const name = extension ? base.slice(0, -extension.length) : base
  return path.join(path.dirname(markdownPath), name + LOCAL_COPY_SUFFIX)
}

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
  private fallbackScanners?: PageReferenceScanners

  constructor (ctx: IPicGo, client: AuthRequestClient = new AuthRequestClient(ctx)) {
    this.ctx = ctx
    this.client = client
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
    return await this.withBinding(access.userId, sourcePath, async (existing, write) => {
      if (existing?.pending) throw this.error(PageErrorCode.OperationPending, {}, { details: this.toPending(existing.pending) })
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
      const server = await this.ensurePage(binding, existing, options.newPage === true, write)
      if (server.page.draftVersion !== binding.draftVersion && digestDraft(server.draft) !== binding.acknowledgedDraft
        && options.replaceCloudDraft !== true) {
        throw this.error(PageErrorCode.DraftConflict, {}, {
          details: { draftVersion: server.page.draftVersion, savedDraftVersion: binding.draftVersion }
        })
      }

      const outcome = await this.uploadFiles(scanned, approved, options.forceUpload === true)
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
      const rewritten = rewriteMarkdown(scanned.source.text, replacements)

      const localCopy = options.localCopy ?? this.ctx.getConfig<boolean | undefined>(PAGE_LOCAL_COPY_CONFIG_KEY) !== false
      const localCopyPath = localCopy ? getLocalCopyPath(sourcePath) : null
      if (localCopyPath) await writeFileAtomic(localCopyPath, rewritten, { encoding: 'utf8' })

      const coverFile = [...outcome.uploaded, ...outcome.cached].find(file => file.isCover)
      const coverUrl = options.cover === undefined
        ? server.draft.coverUrl
        : options.cover === null ? null : scanned.scan.coverUrl ?? coverFile?.url ?? server.draft.coverUrl
      const draft: IHubDraft = {
        title: options.title?.trim() || scanned.scan.suggestedTitle,
        markdown: rewritten.replace(/^\uFEFF/, ''),
        coverUrl
      }
      binding.acknowledgedDraft = digestDraft(draft)
      await write(binding)
      const saved = parseDetail(await this.api('PUT', `/${binding.pageId}/draft`, {
        draftVersion: server.page.draftVersion,
        title: draft.title,
        markdown: draft.markdown,
        coverUrl: draft.coverUrl
      }))
      binding.draftVersion = saved.page.draftVersion
      binding.acknowledgedDraft = digestDraft(saved.draft)
      binding.sourceHash = scanned.source.hash
      await write(binding)

      return {
        markdownPath: sourcePath,
        page: saved.page,
        localCopyPath,
        coverUrl: saved.draft.coverUrl,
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
      const base = state?.pageId === current.page.id ? state : createPageBinding()
      const binding: IPageBinding = {
        ...base,
        pageId: current.page.id,
        created: true,
        draftVersion: current.page.draftVersion,
        acknowledgedDraft: digestDraft(current.draft)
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
      if (current.draftVersion !== binding.draftVersion
        || (options.expectedDraftVersion !== undefined && options.expectedDraftVersion !== current.draftVersion)) {
        throw this.error(PageErrorCode.DraftConflict, {}, {
          details: { draftVersion: current.draftVersion, savedDraftVersion: binding.draftVersion }
        })
      }
      if (options.expectedPublicationVersion !== undefined && options.expectedPublicationVersion !== current.publicationVersion) {
        throw this.error(PageErrorCode.PublicationConflict, {}, { details: { publicationVersion: current.publicationVersion } })
      }
      if (options.ignoreLocalChanges !== true && await this.hasLocalChanges(sourcePath, binding) === true) {
        throw this.error(PageErrorCode.LocalChanged, { path: sourcePath })
      }
      return await this.runOperation(sourcePath, binding, {
        action: PageOperationAction.Publish,
        key: randomUUID(),
        draftVersion: current.draftVersion,
        publicationVersion: current.publicationVersion
      }, current, write)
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
      if (options.expectedPublicationVersion !== undefined && options.expectedPublicationVersion !== current.publicationVersion) {
        throw this.error(PageErrorCode.PublicationConflict, {}, { details: { publicationVersion: current.publicationVersion } })
      }
      if (!current.online) return { markdownPath: sourcePath, page: current, cacheWindowSeconds: null }
      return await this.runOperation(sourcePath, binding, {
        action: PageOperationAction.Withdraw,
        key: randomUUID(),
        publicationVersion: current.publicationVersion
      }, current, write)
    })
  }

  async list (query: IPageListQuery = {}): Promise<IPageListResult> {
    await this.requireAccess()
    const limit = query.limit ?? DEFAULT_LIST_LIMIT
    const offset = query.offset ?? 0
    const raw = await this.api('GET', '', undefined, { limit, offset })
    const data = isRecord(raw) ? raw : {}
    const items = Array.isArray(data.items) ? data.items.map(parseSummary) : []
    return {
      items,
      total: toInteger(data.total, items.length),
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
    const analysis = analyzeMarkdown(source.text)
    const { references, warnings } = await runReferenceScanners(this.getScannerRegistry(), {
      markdown: source.text,
      maskedMarkdown: analysis.maskedMarkdown,
      skippedRanges: analysis.skippedRanges,
      markdownPath: source.markdownPath,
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
      scan: {
        markdownPath: source.markdownPath,
        suggestedTitle: suggestTitle(source.text) || path.basename(source.markdownPath, path.extname(source.markdownPath)),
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
    forceUpload: boolean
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
      const attempt = await this.uploadOne(file.path, scanned.identity.option)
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

  /** Uploads one file through the normal `ctx.upload` pipeline so transformers and plugins apply. */
  private async uploadOne (filePath: string, option: UploadOption | undefined): Promise<{ url: string, reason: string }> {
    let lastError: unknown
    const onFailed = (error: unknown): void => {
      lastError = error
    }
    this.ctx.on(IBuildInEvent.FAILED, onFailed)
    try {
      const result = await this.ctx.upload([filePath], option)
      const item: IImgInfo | undefined = Array.isArray(result) ? result.find(output => typeof output.imgUrl === 'string' && output.imgUrl !== '') : undefined
      if (item?.imgUrl) return { url: item.imgUrl, reason: '' }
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

  /** `ctx.helper.pageReferenceScanner`, or the built-in scanner alone for contexts without it. */
  private getScannerRegistry (): IPageReferenceScannerRegistry {
    const registry = this.ctx.helper?.pageReferenceScanner
    if (registry) return registry
    this.fallbackScanners = this.fallbackScanners ?? new PageReferenceScanners()
    return this.fallbackScanners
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
    return { markdownPath: resolved, directory: path.dirname(resolved), text, hash: sha256(bytes) }
  }

  private async resolveMarkdownPath (markdownPath: string): Promise<string> {
    const absolute = path.resolve(markdownPath)
    return await realpath(absolute).catch(() => absolute)
  }

  private async hasLocalChanges (sourcePath: string, binding: IPageBinding): Promise<boolean | null> {
    if (!binding.sourceHash) return null
    try {
      return (await this.readSource(sourcePath)).hash !== binding.sourceHash
    } catch {
      return true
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
      created = parseDetail(await this.api('POST', '', { id: binding.pageId }))
    } catch (error) {
      // Keep the old binding when a new page is refused, so the file stays connected to its page.
      if (previous && newPage && error instanceof PageError && error.code === PageErrorCode.CountLimit) await write(previous)
      throw error
    }
    binding.created = true
    await write(binding)
    return created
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
    const body = operation.action === PageOperationAction.Publish
      ? { key: operation.key, publicationVersion: operation.publicationVersion, draftVersion: operation.draftVersion }
      : { key: operation.key, publicationVersion: operation.publicationVersion }
    try {
      const result = parsePublication(await this.api('POST', `/${binding.pageId}/${operation.action}`, body))
      delete binding.pending
      await write(binding)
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
      return { markdownPath: sourcePath, page, cacheWindowSeconds: result.cacheWindowSeconds }
    } catch (error) {
      // A definite rejection ends the operation. Network errors, 401, 429 and 5xx keep it for a retry with the same key.
      const status = error instanceof PageError ? error.status : undefined
      if (status === 400 || status === 403 || status === 404 || status === 409 || status === 413) {
        delete binding.pending
        await write(binding)
      }
      throw error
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

  private async api (method: 'GET' | 'POST' | 'PUT', pathname: string, data?: unknown, params?: IStringKeyMap<number>): Promise<unknown> {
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

export { getLocalCopyPath, PAGE_LOCAL_COPY_CONFIG_KEY, PageService }
