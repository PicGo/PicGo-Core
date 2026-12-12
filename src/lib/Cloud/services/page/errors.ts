import type { ILocalesKey } from '../../../../i18n/zh-CN'
import type { IPicGo, IStringKeyMap } from '../../../../types'
import { PageErrorCode } from '../../../../types/page'

const ERROR_MESSAGE_KEYS: Record<PageErrorCode, ILocalesKey> = {
  [PageErrorCode.LoginRequired]: 'CLOUD_PAGE_ERROR_LOGIN_REQUIRED',
  [PageErrorCode.AuthoringDisabled]: 'CLOUD_PAGE_ERROR_AUTHORING_DISABLED',
  [PageErrorCode.SourceUnreadable]: 'CLOUD_PAGE_ERROR_SOURCE_UNREADABLE',
  [PageErrorCode.SourceTooLarge]: 'CLOUD_PAGE_ERROR_SOURCE_TOO_LARGE',
  [PageErrorCode.CoverNotFound]: 'CLOUD_PAGE_ERROR_COVER_NOT_FOUND',
  [PageErrorCode.CoverUnsupported]: 'CLOUD_PAGE_ERROR_COVER_UNSUPPORTED',
  [PageErrorCode.NotBound]: 'CLOUD_PAGE_ERROR_NOT_BOUND',
  [PageErrorCode.InvalidPageId]: 'CLOUD_PAGE_ERROR_INVALID_ID',
  [PageErrorCode.NotFound]: 'CLOUD_PAGE_ERROR_NOT_FOUND',
  [PageErrorCode.DraftConflict]: 'CLOUD_PAGE_ERROR_DRAFT_CONFLICT',
  [PageErrorCode.PublicationConflict]: 'CLOUD_PAGE_ERROR_PUBLICATION_CONFLICT',
  [PageErrorCode.LocalChanged]: 'CLOUD_PAGE_ERROR_LOCAL_CHANGED',
  [PageErrorCode.SourceTypeMismatch]: 'CLOUD_PAGE_ERROR_SOURCE_TYPE_MISMATCH',
  [PageErrorCode.HtmlTooLarge]: 'CLOUD_PAGE_ERROR_HTML_TOO_LARGE',
  [PageErrorCode.OperationPending]: 'CLOUD_PAGE_ERROR_OPERATION_PENDING',
  [PageErrorCode.Locked]: 'CLOUD_PAGE_ERROR_LOCKED',
  [PageErrorCode.CountLimit]: 'CLOUD_PAGE_ERROR_COUNT_LIMIT',
  [PageErrorCode.PublishingUnavailable]: 'CLOUD_PAGE_ERROR_PUBLISHING_UNAVAILABLE',
  [PageErrorCode.Cancelled]: 'CLOUD_PAGE_ERROR_CANCELLED',
  [PageErrorCode.ConfirmationRequired]: 'CLOUD_PAGE_ERROR_CONFIRMATION_REQUIRED',
  [PageErrorCode.RequestFailed]: 'CLOUD_PAGE_ERROR_REQUEST_FAILED'
}

interface IPageErrorOptions {
  /** HTTP status of the Hub response, when the error came from Hub. */
  status?: number
  /** Backend error code of the Hub response. */
  apiCode?: string
  /** Extra data, such as the Hub error details or the local path involved. */
  details?: unknown
  cause?: unknown
}

/** Typed error of the page workflow. `message` is localized; branch on `code`. */
class PageError extends Error {
  readonly code: PageErrorCode
  readonly status?: number
  readonly apiCode?: string
  readonly details?: unknown

  constructor (code: PageErrorCode, message: string, options: IPageErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'PageError'
    this.code = code
    this.status = options.status
    this.apiCode = options.apiCode
    this.details = options.details
  }
}

const isPageError = (error: unknown): error is PageError => error instanceof PageError

/** Creates a `PageError` with a localized message. `args.path` is also exposed as `details.path`. */
const createPageError = (
  ctx: Pick<IPicGo, 'i18n'>,
  code: PageErrorCode,
  args: IStringKeyMap<string> = {},
  options: IPageErrorOptions = {}
): PageError => {
  const message = ctx.i18n.translate<ILocalesKey>(ERROR_MESSAGE_KEYS[code], args)
  const details = options.details ?? (args.path !== undefined && args.path !== '' ? { path: args.path } : undefined)
  return new PageError(code, message, { ...options, details })
}

export { createPageError, isPageError, PageError }
export type { IPageErrorOptions }
