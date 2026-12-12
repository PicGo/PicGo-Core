import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { Context, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ILocalesKey } from '../../i18n/zh-CN'
import type { IGuiUploader, IPicGo, IStringKeyMap, UploadOptions } from '../../types'
import type { IServerUploadAdapter } from '../../types/internal'
import { PageErrorCode, PageFileStatus } from '../../types/page'
import type { IPageSaveOptions, IPageSaveResult, IPageScanResult } from '../../types/page'
import { isPageError } from '../Cloud/services/page/errors'
import { BuiltinRoutePath } from '../Routes/routePath'
import { UploadOptionError } from '../UploadOption'

/**
 * PicGo Cloud Page routes of the local server: the HTTP form of `picgo cloud page scan|save|publish|withdraw|list|status`.
 *
 * Success: `{ success: true, result }`, where `result` is what the CLI prints as JSON. Failure:
 * `{ success: false, code, message, details? }`, where `code` is a `PageErrorCode`, an `UploadOptionErrorCode` or a
 * `PageRouteErrorCode`. `ServerManager` refuses these routes for requests with an `Origin` header before CORS runs.
 */

/** Error codes the page routes add to `PageErrorCode` and `UploadOptionErrorCode`. */
export enum PageRouteErrorCode {
  /** Missing or malformed request parameter (same code as the CLI's usage errors). */
  InvalidArguments = 'INVALID_ARGUMENTS',
  /** The request came from a browser page (it has an `Origin` header). */
  OriginNotAllowed = 'ORIGIN_NOT_ALLOWED',
  UnknownError = 'UNKNOWN_ERROR'
}

interface IPageRouteErrorBody {
  success: false
  code: string
  message: string
  details?: unknown
}

type GetUploadAdapter = () => IServerUploadAdapter | undefined

type Translate = (key: ILocalesKey, args?: IStringKeyMap<string>) => string

/** Extensions `POST /page/scan`, `POST /page/save` and `GET /page/status` accept. `.html`/`.htm` are HTML pages, the rest Markdown. */
const PAGE_SOURCE_EXTENSIONS: readonly string[] = ['.md', '.markdown', '.html', '.htm']

const PAGE_ERROR_STATUS: Record<PageErrorCode, ContentfulStatusCode> = {
  [PageErrorCode.LoginRequired]: 401,
  [PageErrorCode.AuthoringDisabled]: 403,
  [PageErrorCode.SourceUnreadable]: 422,
  [PageErrorCode.SourceTooLarge]: 413,
  [PageErrorCode.CoverNotFound]: 400,
  [PageErrorCode.CoverUnsupported]: 400,
  [PageErrorCode.NotBound]: 404,
  [PageErrorCode.InvalidPageId]: 400,
  [PageErrorCode.NotFound]: 404,
  [PageErrorCode.DraftConflict]: 409,
  [PageErrorCode.PublicationConflict]: 409,
  [PageErrorCode.LocalChanged]: 409,
  [PageErrorCode.SourceTypeMismatch]: 409,
  [PageErrorCode.HtmlTooLarge]: 413,
  [PageErrorCode.OperationPending]: 409,
  [PageErrorCode.Locked]: 409,
  [PageErrorCode.CountLimit]: 409,
  [PageErrorCode.PublishingUnavailable]: 503,
  [PageErrorCode.Cancelled]: 400,
  [PageErrorCode.ConfirmationRequired]: 400,
  [PageErrorCode.RequestFailed]: 502
}

/** A request parameter that failed validation; answered with 400 `INVALID_ARGUMENTS`. */
class PageRouteArgumentError extends Error {
  readonly code = PageRouteErrorCode.InvalidArguments
}

/** `appLoginMessage` replaces the CLI's "run `picgo login`" hint when the desktop app runs the server. */
const toErrorResponse = (error: unknown, appLoginMessage?: string): { status: ContentfulStatusCode, body: IPageRouteErrorBody } => {
  if (isPageError(error)) {
    const message = error.code === PageErrorCode.LoginRequired && appLoginMessage !== undefined ? appLoginMessage : error.message
    const body: IPageRouteErrorBody = { success: false, code: error.code, message }
    if (error.details !== undefined) body.details = error.details
    return { status: PAGE_ERROR_STATUS[error.code] ?? 500, body }
  }
  if (error instanceof UploadOptionError || error instanceof PageRouteArgumentError) {
    return { status: 400, body: { success: false, code: error.code, message: error.message } }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { status: 500, body: { success: false, code: PageRouteErrorCode.UnknownError, message } }
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads a JSON object body. An empty body counts as `{}`. */
const readJsonBody = async (c: Context, t: Translate): Promise<Record<string, unknown>> => {
  const text = await c.req.raw.text().catch(() => '')
  if (text.trim() === '') return {}
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new PageRouteArgumentError(t('SERVER_INVALID_JSON_BODY'))
  }
  if (!isRecord(body)) throw new PageRouteArgumentError(t('SERVER_INVALID_JSON_BODY'))
  return body
}

const invalidParameter = (t: Translate, parameter: string): PageRouteArgumentError => {
  return new PageRouteArgumentError(t('SERVER_PAGE_INVALID_PARAMETER', { parameter }))
}

const optionalBoolean = (body: Record<string, unknown>, name: string, t: Translate): boolean | undefined => {
  const value = body[name]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw invalidParameter(t, name)
  return value
}

const optionalString = (body: Record<string, unknown>, name: string, t: Translate): string | undefined => {
  const value = body[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') throw invalidParameter(t, name)
  return value
}

const requireString = (body: Record<string, unknown>, name: string, t: Translate): string => {
  const value = optionalString(body, name, t)
  if (value === undefined) throw invalidParameter(t, name)
  return value
}

const optionalVersion = (body: Record<string, unknown>, name: string, t: Translate): number | undefined => {
  const value = body[name]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalidParameter(t, name)
  return value
}

/** `null` removes the cover; a string is a URL or a local path (relative paths resolve against the page file). Omitted keeps it. */
const optionalCover = (body: Record<string, unknown>, t: Translate): string | null | undefined => {
  const value = body.cover
  if (value === undefined || value === null) return value
  if (typeof value !== 'string' || value.trim() === '') throw invalidParameter(t, 'cover')
  return value
}

const optionalQueryInteger = (c: Context, name: string, t: Translate): number | undefined => {
  const value = c.req.query(name)
  if (value === undefined || value.trim() === '') return undefined
  if (!/^\d+$/.test(value.trim())) throw invalidParameter(t, name)
  return Number(value)
}

/** The page source must be an existing Markdown or HTML file given by absolute path: the server has no working directory to resolve against. */
const requireSourcePath = async (value: unknown, t: Translate): Promise<string> => {
  const invalid = new PageRouteArgumentError(t('SERVER_PAGE_INVALID_PATH'))
  if (typeof value !== 'string' || value.trim() === '' || !path.isAbsolute(value)) throw invalid
  if (!PAGE_SOURCE_EXTENSIONS.includes(path.extname(value).toLowerCase())) throw invalid
  const stats = await stat(value).catch(() => null)
  if (!stats?.isFile()) throw invalid
  return value
}

/** Uploads page media through the desktop app's upload flow (rename, album, notifications, clipboard). */
const createAdapterGuiUploader = (adapter: IServerUploadAdapter): IGuiUploader => ({
  upload: async (inputs: string[], options?: UploadOptions) => {
    const output = options ? await adapter.uploadPaths(inputs, options) : await adapter.uploadPaths(inputs)
    if (output instanceof Error) throw output
    return output
  }
})

/** Like `picgo cloud page save --yes`: every ready file is approved. */
const approveReadyFiles = (scan: IPageScanResult): string[] => {
  return scan.files.filter(file => file.status === PageFileStatus.Ready).map(file => file.path)
}

/** ID of the page the file is bound to, or `null` when it is not bound. */
const getBoundPageId = async (ctx: IPicGo, sourcePath: string): Promise<string | null> => {
  try {
    return (await ctx.cloud.page.getStatus(sourcePath)).page.id
  } catch (error) {
    if (isPageError(error) && error.code === PageErrorCode.NotBound) return null
    throw error
  }
}

const registerPageRoutes = (app: Hono<any, any, any>, ctx: IPicGo, getUploadAdapter?: GetUploadAdapter): void => {
  const t: Translate = (key, args) => ctx.i18n?.translate<ILocalesKey>(key, args) ?? String(key)

  const respond = async (c: Context, action: () => Promise<unknown>): Promise<Response> => {
    try {
      return c.json({ success: true, result: await action() }, 200)
    } catch (error) {
      const appLoginMessage = getUploadAdapter?.() ? t('SERVER_PAGE_LOGIN_REQUIRED_IN_APP') : undefined
      const { status, body } = toErrorResponse(error, appLoginMessage)
      if (status >= 500) ctx.log.error(error instanceof Error ? error : body.message)
      return c.json(body, status)
    }
  }

  /** `path`, `pageId` and `newPage`, shared by scan and save so a client can send the same body to both. */
  const readPageTarget = async (body: Record<string, unknown>): Promise<{ sourcePath: string, pageId?: string, newPage?: boolean }> => {
    const sourcePath = await requireSourcePath(body.path, t)
    const pageId = optionalString(body, 'pageId', t)
    const newPage = optionalBoolean(body, 'newPage', t)
    if (pageId !== undefined && newPage === true) throw new PageRouteArgumentError(t('SERVER_PAGE_NEW_PAGE_WITH_ID'))
    return { sourcePath, pageId, newPage }
  }

  // Read-only: reports what a save with the same body would upload. Never uploads, binds or saves.
  app.post(BuiltinRoutePath.PAGE_SCAN, async (c) => await respond(c, async () => {
    const body = await readJsonBody(c, t)
    // `pageId`/`newPage` are validated like save but do not change the scan: it does not depend on the binding.
    const { sourcePath } = await readPageTarget(body)
    const cover = optionalCover(body, t)
    return await ctx.cloud.page.scan(sourcePath, {
      cover: cover ?? undefined,
      forceUpload: optionalBoolean(body, 'forceUpload', t),
      uploader: optionalString(body, 'uploader', t),
      configName: optionalString(body, 'configName', t),
      configId: optionalString(body, 'configId', t)
    })
  }))

  // Scans the file, uploads its local media and saves the draft. Never publishes.
  app.post(BuiltinRoutePath.PAGE_SAVE, async (c) => await respond(c, async () => {
    const body = await readJsonBody(c, t)
    const { sourcePath, pageId, newPage } = await readPageTarget(body)
    const adapter = getUploadAdapter?.()
    const options: IPageSaveOptions = {
      approvedFiles: approveReadyFiles,
      title: optionalString(body, 'title', t),
      cover: optionalCover(body, t),
      newPage,
      replaceCloudDraft: optionalBoolean(body, 'replaceCloudDraft', t),
      forceUpload: optionalBoolean(body, 'forceUpload', t),
      localCopy: optionalBoolean(body, 'localCopy', t),
      uploader: optionalString(body, 'uploader', t),
      configName: optionalString(body, 'configName', t),
      configId: optionalString(body, 'configId', t),
      guiApi: adapter ? createAdapterGuiUploader(adapter) : undefined
    }
    const save = async (): Promise<IPageSaveResult> => {
      // `pageId` saves into an existing page: like `picgo cloud page bind --page <id>` followed by `save`. The file is
      // only rebound when it is bound to another page (or none), so the draft conflict check still applies otherwise.
      if (pageId !== undefined) {
        const boundPageId = await getBoundPageId(ctx, sourcePath)
        if (boundPageId?.toLowerCase() !== pageId.toLowerCase()) await ctx.cloud.page.bind(sourcePath, pageId)
      }
      return await ctx.cloud.page.save(sourcePath, options)
    }
    // PageService uploads one file per `uploadPaths` call; the batch lets the desktop app report them as one upload.
    return adapter?.runBatch ? await adapter.runBatch(save) : await save()
  }))

  app.post(BuiltinRoutePath.PAGE_PUBLISH, async (c) => await respond(c, async () => {
    const body = await readJsonBody(c, t)
    const pageId = requireString(body, 'pageId', t)
    return await ctx.cloud.page.publishPage(pageId, {
      expectedDraftVersion: optionalVersion(body, 'expectedDraftVersion', t),
      expectedPublicationVersion: optionalVersion(body, 'expectedPublicationVersion', t)
    })
  }))

  app.post(BuiltinRoutePath.PAGE_WITHDRAW, async (c) => await respond(c, async () => {
    const body = await readJsonBody(c, t)
    const pageId = requireString(body, 'pageId', t)
    return await ctx.cloud.page.withdrawPage(pageId, {
      expectedPublicationVersion: optionalVersion(body, 'expectedPublicationVersion', t)
    })
  }))

  app.get(BuiltinRoutePath.PAGE_LIST, async (c) => await respond(c, async () => {
    return await ctx.cloud.page.list({
      limit: optionalQueryInteger(c, 'limit', t),
      offset: optionalQueryInteger(c, 'offset', t),
      search: c.req.query('search')
    })
  }))

  app.get(BuiltinRoutePath.PAGE_STATUS, async (c) => await respond(c, async () => {
    const sourcePath = await requireSourcePath(c.req.query('path'), t)
    return await ctx.cloud.page.getStatus(sourcePath)
  }))
}

export { registerPageRoutes }
