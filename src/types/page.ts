import type { IGuiUploader } from './index'

/**
 * Public types of the PicGo Cloud Page workflow (`ctx.cloud.page`).
 *
 * The workflow turns a local Markdown file into a PicGo Cloud Page: local media referenced by the Markdown is
 * uploaded with the user's current uploader, the references are replaced with the returned URLs, and the result
 * is saved as the page draft. Callers (CLI, PicGo desktop app) confirm the files to upload themselves.
 */

/** Kind of page source. Fixed when the page is created. `.html`/`.htm` files are HTML; everything else is Markdown. */
export enum PageSourceType {
  Markdown = 'markdown',
  Html = 'html'
}

/** Media kind of a local file, derived from its extension. Only image, video and audio files are uploaded. */
export enum PageAssetKind {
  Image = 'image',
  Video = 'video',
  Audio = 'audio',
  Other = 'other'
}

/** Syntax IDs of the built-in Markdown scanner. Scanners registered by plugins use their own IDs. */
export enum PageReferenceSyntax {
  /** `![alt](path "title")` */
  MarkdownImage = 'markdown-image',
  /** `[ref]: path` used by `![alt][ref]` or by a link `[label][ref]` to an audio/video file */
  ReferenceDefinition = 'reference-definition',
  /**
   * A link to an audio/video file, standalone (`[label](./clip.mp4)` alone in its paragraph, which Hub renders as a
   * player) or inside a sentence (rendered as an ordinary link)
   */
  MediaLink = 'media-link',
  /** `src` of a raw HTML `<img>`, `<video>`, `<audio>` or `<source>` tag */
  HtmlAttribute = 'html-attribute',
  /** The page cover passed in the save options */
  Cover = 'cover',
  /** One URL of an HTML `srcset` */
  HtmlSrcset = 'html-srcset',
  /** CSS `url()` in a `<style>`, a `style` attribute or an inlined stylesheet */
  CssUrl = 'css-url',
  /** A string literal in a script that names a local file */
  ScriptLiteral = 'script-literal'
}

/** Whether a local file found by a scan can be uploaded. */
export enum PageFileStatus {
  Ready = 'ready',
  Missing = 'missing',
  /** Exists but is not an image, video or audio file, or is not a regular file. */
  Unsupported = 'unsupported'
}

/** Why a ready file was left out of a save. */
export enum PageSkipReason {
  NotApproved = 'not-approved',
  Unsupported = 'unsupported'
}

/** Stage reported by `IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS`. */
export enum PageUploadStage {
  Uploading = 'uploading',
  Uploaded = 'uploaded',
  Cached = 'cached',
  Failed = 'failed'
}

/** Visitor-facing state of a page. */
export enum PageStatus {
  /** Never published. */
  Draft = 'draft',
  Online = 'online',
  /** Published before, currently withdrawn. */
  Offline = 'offline',
  TakenDown = 'taken-down'
}

export enum PageOperationAction {
  Publish = 'publish',
  Withdraw = 'withdraw'
}

/** Stable codes of `PageError`. Branch on these, never on the message. */
export enum PageErrorCode {
  LoginRequired = 'PAGE_LOGIN_REQUIRED',
  /** The account cannot author pages (Hub returned 403 FORBIDDEN or `pageAuthoringEnabled: false`). */
  AuthoringDisabled = 'PAGE_AUTHORING_DISABLED',
  SourceUnreadable = 'PAGE_SOURCE_UNREADABLE',
  SourceTooLarge = 'PAGE_SOURCE_TOO_LARGE',
  CoverNotFound = 'PAGE_COVER_NOT_FOUND',
  CoverUnsupported = 'PAGE_COVER_UNSUPPORTED',
  /** The Markdown file has not been saved as a page with the current account. */
  NotBound = 'PAGE_NOT_BOUND',
  InvalidPageId = 'PAGE_INVALID_ID',
  NotFound = 'PAGE_NOT_FOUND',
  /** The cloud draft changed since this file last saved or bound it. */
  DraftConflict = 'PAGE_DRAFT_CONFLICT',
  /** The publication state changed since it was read. */
  PublicationConflict = 'PAGE_PUBLICATION_CONFLICT',
  /** The local Markdown changed since the last save; save before publishing. */
  LocalChanged = 'PAGE_LOCAL_CHANGED',
  /** The file's source type (Markdown/HTML) differs from the bound page's; save it as a new page. */
  SourceTypeMismatch = 'PAGE_SOURCE_TYPE_MISMATCH',
  /** The self-contained HTML is larger than the HTML page limit. */
  HtmlTooLarge = 'PAGE_HTML_TOO_LARGE',
  /** A publish or withdraw is still pending; retry it or forget it first. */
  OperationPending = 'PAGE_OPERATION_PENDING',
  /** Another process holds the lock of this Markdown file's binding. */
  Locked = 'PAGE_LOCKED',
  CountLimit = 'PAGE_COUNT_LIMIT',
  PublishingUnavailable = 'PAGE_PUBLISHING_UNAVAILABLE',
  /** The caller declined the confirmation. */
  Cancelled = 'PAGE_CANCELLED',
  /** A confirmation is needed but cannot be asked (CLI without a TTY and without `--yes`). */
  ConfirmationRequired = 'PAGE_CONFIRMATION_REQUIRED',
  RequestFailed = 'PAGE_REQUEST_FAILED'
}

/** One place a local file is referenced from. */
export interface IPageReference {
  /** ID the reference scanner was registered with; `markdown` for the built-in scanner, `cover` for the cover. */
  scanner: string
  /** Syntax ID reported by the scanner, e.g. a `PageReferenceSyntax` value. */
  syntax: string
  /** The path exactly as written in the Markdown (without `<>` or quotes). */
  rawPath: string
  /** 1-based line of the path in the Markdown. 0 for the cover. */
  line: number
  /** 1-based column of the path in the Markdown. 0 for the cover. */
  column: number
  /** Lower-case tag name for `HtmlAttribute` references. */
  tagName?: string
  /** For HTML pages: the inlined stylesheet or script the reference is in, when it is not the page itself. */
  file?: string
}

/** Codes of `IPageScanWarning`. */
export enum PageScanWarningCode {
  /** A reference scanner threw; its references were left out. */
  ScannerFailed = 'SCANNER_FAILED',
  /** A scanner returned a reference with an invalid range or path; it was left out. */
  InvalidReference = 'INVALID_REFERENCE',
  /** A scanner's rewrite hook threw; the reference kept its original text. */
  RewriteFailed = 'REWRITE_FAILED',
  /** HTML pages: a path is built at runtime (concatenation, template, computed `import()`) and cannot be resolved. */
  DynamicPath = 'DYNAMIC_PATH',
  /** HTML pages: a local stylesheet, script, module, font or data file could not be inlined. */
  InlineFailed = 'INLINE_FAILED'
}

/** A problem with a reference scanner. The scan or save continues without the affected references. */
export interface IPageScanWarning {
  code: PageScanWarningCode
  scanner: string
  message: string
  /** File the problem is in, when known. */
  file?: string
  /** 1-based line in `file`. */
  line?: number
}

/** `[start, end)` offsets in the Markdown text. */
export interface IPageSourceRange {
  start: number
  end: number
}

/** Input of `IPageReferenceScanner.scan`. */
export interface IPageReferenceScanContext {
  sourceType: PageSourceType
  /** The page source (Markdown or HTML), exactly as read (a leading BOM included). */
  source: string
  /**
   * `source` with every skipped range replaced by spaces (line breaks kept), so offsets are the same. Match on this
   * text to ignore code and comments for free.
   */
  maskedSource: string
  /**
   * References inside are dropped. Markdown: front matter, fenced and indented code, inline code, HTML comments.
   * HTML: comments, declarations and the contents of `textarea`, `title` and `xmp`. A leading BOM. In HTML, `script`
   * and `style` contents are blanked in `maskedSource` but not skipped, because the built-in scanner finds string
   * literals and `url()`s there.
   */
  skippedRanges: readonly IPageSourceRange[]
  /** Absolute path of the source file. */
  sourcePath: string
  /** Directory relative paths resolve against. */
  directory: string
}

/** A reference found by a scanner. */
export interface IPageScannedReference {
  /** Range that `rewrite` replaces. `raw` must equal `source.slice(start, end)`. */
  start: number
  end: number
  raw: string
  /** Path to resolve: relative to `directory`, absolute, or a `file:` URL. Remote URLs are ignored. */
  path: string
  /** Syntax ID shown to users, e.g. `obsidian-embed`. */
  syntax: string
  /** File kinds this reference accepts; files of other kinds are ignored. Omit to accept any file (non-media files are reported as unsupported). */
  kinds?: PageAssetKind[]
  tagName?: string
  /** Scanner-private data for `rewrite`. */
  data?: unknown
}

/**
 * Finds local file references in Markdown. Register one with `ctx.cloud.page.referenceScanners.register(id, scanner)`
 * from a plugin to support another syntax, e.g. Obsidian embeds.
 */
export interface IPageReferenceScanner {
  /** Source types the scanner applies to. Defaults to Markdown only. */
  sourceTypes?: PageSourceType[]
  scan: (context: IPageReferenceScanContext) => IPageScannedReference[] | Promise<IPageScannedReference[]>
  /**
   * Returns the text that replaces `[reference.start, reference.end)` once the file is uploaded to `url`. It must be
   * Markdown or HTML that Pages renders. Defaults to `url` itself.
   */
  rewrite?: (reference: IPageScannedReference, url: string) => string
}

/**
 * `ctx.cloud.page.referenceScanners`. Scanners run in registration order; the built-in `markdown` scanner is always
 * first. Registering needs no login or network, so plugins can register at load time.
 */
export interface IPageReferenceScannerRegistry {
  /** Registers a scanner. Inside a plugin's `register`, the scanner is owned by that plugin and removed with it. */
  register: (id: string, scanner: IPageReferenceScanner) => void
  /** Removes the scanner with this ID. The built-in scanner cannot be removed. */
  unregister: (id: string) => void
  /** Removes every scanner registered by this plugin. `PluginLoader.unregisterPlugin` calls it. */
  unregisterPlugin: (pluginName: string) => void
  get: (id: string) => IPageReferenceScanner | undefined
  getList: () => IPageReferenceScanner[]
  getIdList: () => string[]
}

export interface IPageLocalFile {
  /** Absolute path. This is the value to put in `approvedFiles`. */
  path: string
  /** Path relative to the Markdown directory (`./images/a.png`), or the absolute path for files outside it. */
  displayPath: string
  kind: PageAssetKind
  status: PageFileStatus
  /** Size in bytes, `null` when missing. */
  size: number | null
  isCover: boolean
  references: IPageReference[]
  /** URL from the upload cache for the current uploader; the file will not be uploaded again unless forced. */
  cachedUrl: string | null
}

export interface IPageUploaderInfo {
  type: string
  configId: string | null
  configName: string | null
}

/** A local file an HTML page inlines instead of uploading. */
export interface IPageInlineFile {
  path: string
  displayPath: string
  size: number
}

/** What an HTML save inlines into the page. */
export interface IPageInlinePlan {
  stylesheets: IPageInlineFile[]
  scripts: IPageInlineFile[]
  modules: IPageInlineFile[]
  fonts: IPageInlineFile[]
  dataFiles: IPageInlineFile[]
}

export interface IPageScanResult {
  /** Path of the source file (Markdown or HTML). */
  markdownPath: string
  sourceType: PageSourceType
  /** Markdown: first level-1 heading, or the file name. HTML: `<title>`. The title a save gives a new page. */
  suggestedTitle: string
  /** HTML pages: local stylesheets, scripts, modules, fonts and data files that will be inlined. `null` for Markdown. */
  inline: IPageInlinePlan | null
  /** Every local file referenced by the Markdown (and the cover), including missing and unsupported ones. */
  files: IPageLocalFile[]
  /** The cover URL when the cover option is a remote URL. */
  coverUrl: string | null
  /** The uploader that `save` will use. */
  uploader: IPageUploaderInfo
  /** Reference scanners that failed or returned invalid references. */
  warnings: IPageScanWarning[]
}

/**
 * Lets the caller confirm the files to upload. Receives the fresh scan made by `save` and returns the approved
 * absolute paths, or `false` to cancel the save.
 */
export type PageFileApprover = (scan: IPageScanResult) => Promise<string[] | false> | string[] | false

export interface IPageScanOptions {
  /** Cover image: an http(s) URL, or a local path (relative paths resolve against the Markdown directory). */
  cover?: string
  /** Report cached files as needing upload. */
  forceUpload?: boolean
  /** Uploader type, configuration name or ID to use instead of the current uploader (same as `picgo upload`). */
  uploader?: string
  configName?: string
  configId?: string
}

export interface IPageSaveOptions extends Omit<IPageScanOptions, 'cover'> {
  /**
   * Files the user approved for upload (absolute paths from a previous `scan`), or a callback that is given the
   * scan made by this save. Files not approved keep their local path in the Markdown.
   */
  approvedFiles: string[] | PageFileApprover
  /**
   * Cover: URL or local path as in `IPageScanOptions.cover`. Omit to keep the page's current cover; a new HTML page
   * takes `og:image`. `null` removes the cover, even when an HTML page declares `og:image`.
   */
  cover?: string | null
  /**
   * Page title. Omit to keep the page's current title; a new page takes the first level-1 heading (then the file name)
   * of Markdown, or the `<title>` of HTML. A changed heading or `<title>` therefore only changes the title when given.
   */
  title?: string
  /** Bind the file to a new page instead of updating the bound one. */
  newPage?: boolean
  /** Overwrite a cloud draft that was edited elsewhere since this file last saved it. */
  replaceCloudDraft?: boolean
  /** Write `<name>.picgo.md` next to the Markdown. Defaults to `settings.picgoCloud.pageLocalCopy` (default true). */
  localCopy?: boolean
  /**
   * The PicGo desktop app's upload API. When given, each approved file is uploaded with `guiApi.upload([path])`, so it
   * behaves like a normal GUI upload (rename, album, clipboard, notifications); otherwise `ctx.upload([path])` is
   * used. A requested `uploader`/`configName`/`configId` is passed as `guiApi.upload([path], option)` (and keys the
   * upload cache); without one the app uses its current uploader.
   */
  guiApi?: IGuiUploader
}

export interface IPageFileResult {
  path: string
  displayPath: string
  kind: PageAssetKind
  isCover: boolean
  references: IPageReference[]
}

export interface IPageUploadedFile extends IPageFileResult {
  url: string
}

export interface IPageFailedFile extends IPageFileResult {
  /** Upload error message from the uploader. */
  reason: string
}

export interface IPageSkippedFile extends IPageFileResult {
  reason: PageSkipReason
}

export interface IPageSummary {
  id: string
  sourceType: PageSourceType
  title: string
  status: PageStatus
  draftVersion: number
  publicationVersion: number
  lastPublishedDraftVersion: number | null
  online: boolean
  takenDown: boolean
  /** The saved draft differs from the published version. */
  hasUnpublishedChanges: boolean
  /** Public address; set once the page has been published. */
  publicUrl: string | null
  updatedAt: string | null
}

export interface IPageInfo extends IPageSummary {
  /** Owner-only read-only preview of the saved draft. */
  previewUrl: string | null
  /** Portal editor of the draft. */
  draftUrl: string | null
  coverUrl: string | null
}

export interface IPageSaveResult {
  markdownPath: string
  page: IPageInfo
  /** The cloud draft already had this content, so nothing was saved and the draft version did not change. */
  unchanged: boolean
  /** `<name>.picgo.md` written next to the Markdown, or `null`. */
  localCopyPath: string | null
  coverUrl: string | null
  uploaded: IPageUploadedFile[]
  /** Reused from the upload cache without uploading. */
  cached: IPageUploadedFile[]
  /** Upload failed; references keep their local path. */
  failed: IPageFailedFile[]
  /** Referenced files that do not exist; references keep their local path. */
  missing: IPageFileResult[]
  skipped: IPageSkippedFile[]
  /** Scanner problems from the scan and the rewrite. */
  warnings: IPageScanWarning[]
}

export interface IPagePendingOperation {
  action: PageOperationAction
  key: string
  publicationVersion: number
  draftVersion?: number
}

export interface IPageStatusResult {
  markdownPath: string
  page: IPageInfo
  pending: IPagePendingOperation | null
  /** The cloud draft changed elsewhere since this file last saved or bound it; `publish` would be refused. */
  draftChanged: boolean
  /** The Markdown changed since the last save from this machine; `null` when unknown (bound without saving). */
  localChanged: boolean | null
}

export interface IPagePublishOptions {
  /** Publish only if the cloud draft still has this version. */
  expectedDraftVersion?: number
  /** Publish only if the publication state still has this version. */
  expectedPublicationVersion?: number
  /** Publish the saved draft even if the local Markdown changed since it was saved. */
  ignoreLocalChanges?: boolean
}

export interface IPageWithdrawOptions {
  expectedPublicationVersion?: number
}

/** Version checks of `publishPage`. */
export interface IPagePublishByIdOptions {
  /** Publish only if the cloud draft still has this version. */
  expectedDraftVersion?: number
  /** Publish only if the publication state still has this version. */
  expectedPublicationVersion?: number
}

export interface IPagePublicationResult {
  /** The local file for `publish`/`withdraw`; `null` for `publishPage`/`withdrawPage`. */
  markdownPath: string | null
  page: IPageInfo
  /** Seconds before caches serve the new state everywhere, when Hub reports it. */
  cacheWindowSeconds: number | null
}

export interface IPageListQuery {
  limit?: number
  offset?: number
  /** Case-insensitive substring of the page title. Trimmed; empty lists all pages. `total` and `pageLimit` still count every page. */
  search?: string
}

export interface IPageListResult {
  items: IPageSummary[]
  /** All pages of the account, ignoring `search`. */
  total: number
  /** Pages matching `search` (equals `total` without one). `null` when an older Hub did not report it for a search. */
  matchedTotal: number | null
  hasMore: boolean
  pageLimit: number | null
  limit: number
  offset: number
}

export interface IPageAccess {
  userId: string
  pageAuthoringEnabled: boolean
}

/** Payload of `IBuildInEvent.CLOUD_PAGE_UPLOAD_PROGRESS`. Byte progress still comes from `FILE_UPLOAD_PROGRESS`. */
export interface IPageUploadProgress {
  markdownPath: string
  file: IPageFileResult
  /** 1-based position among the files of this save. */
  index: number
  total: number
  stage: PageUploadStage
  url?: string
  reason?: string
}

/** `ctx.cloud.page`: the Markdown page workflow. Never prints or prompts; callers confirm uploads. */
export interface ICloudPageManager {
  /** Markdown reference scanners used by `scan` and `save`. */
  readonly referenceScanners: IPageReferenceScannerRegistry
  getAccess: () => Promise<IPageAccess>
  scan: (markdownPath: string, options?: IPageScanOptions) => Promise<IPageScanResult>
  save: (markdownPath: string, options: IPageSaveOptions) => Promise<IPageSaveResult>
  getStatus: (markdownPath: string) => Promise<IPageStatusResult>
  forgetPending: (markdownPath: string, key: string) => Promise<IPageStatusResult>
  bind: (markdownPath: string, pageId: string) => Promise<IPageStatusResult>
  publish: (markdownPath: string, options?: IPagePublishOptions) => Promise<IPagePublicationResult>
  withdraw: (markdownPath: string, options?: IPageWithdrawOptions) => Promise<IPagePublicationResult>
  /** Publishes the saved cloud draft of a page by ID, without a local file. */
  publishPage: (pageId: string, options?: IPagePublishByIdOptions) => Promise<IPagePublicationResult>
  /** Takes a page offline by ID, without a local file. */
  withdrawPage: (pageId: string, options?: IPageWithdrawOptions) => Promise<IPagePublicationResult>
  list: (query?: IPageListQuery) => Promise<IPageListResult>
  get: (pageId: string) => Promise<IPageInfo>
}
