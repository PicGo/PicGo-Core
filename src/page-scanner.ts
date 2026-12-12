/**
 * `picgo/page-scanner`: the pure part of the Cloud Page workflow, for clients that cannot run PicGo itself (for
 * example an Obsidian mobile plugin). It finds local file references in Markdown and HTML with exact source ranges,
 * merges several scanners with the same rules as `ctx.cloud.page`, rewrites references byte-preservingly and inlines
 * the local stylesheets, scripts, modules, fonts and data files of an HTML page through an injected file reader. It
 * has no Node.js, file system, network or PicGo context dependencies.
 */
export {
  analyzeMarkdown,
  DestinationDelimiter,
  encodeDestination,
  rewriteMarkdown,
  scanMarkdown,
  suggestTitle
} from './lib/Cloud/services/page/markdownScanner'
export type {
  IMarkdownAnalysis,
  IMarkdownReference,
  IMarkdownReplacement,
  IMarkdownScan,
  ISourceRange
} from './lib/Cloud/services/page/markdownScanner'
export {
  BUILT_IN_HTML_SCANNER_ID,
  BUILT_IN_SCANNER_ID,
  builtInHtmlScanner,
  builtInScanner,
  createScanContext,
  getScannerSourceTypes,
  rewriteReference,
  runReferenceScanners
} from './lib/Cloud/services/page/scannerMerge'
export { analyzeHtml, findHtmlTitle, getMediaKind, scanHtml } from './lib/Cloud/services/page/htmlScanner'
export type { IHtmlAnalysis, IHtmlAttribute, IHtmlReference, IHtmlTag } from './lib/Cloud/services/page/htmlScanner'
export { scanCss } from './lib/Cloud/services/page/cssScanner'
export type { ICssImport, ICssScan, ICssUrl } from './lib/Cloud/services/page/cssScanner'
export { scanJs } from './lib/Cloud/services/page/jsScanner'
export type { IJsScan, IJsSpecifier, IJsString } from './lib/Cloud/services/page/jsScanner'
export { HTML_INLINE_ID, inlineHtml, InlineResourceKind } from './lib/Cloud/services/page/htmlInliner'
export type {
  IHtmlInlineHost,
  IHtmlInlineOptions,
  IHtmlInlineResult,
  IInlineMediaReference,
  IInlineResource
} from './lib/Cloud/services/page/htmlInliner'
export type { IMergedReference, IMergedScan, IPageScannerEntry } from './lib/Cloud/services/page/scannerMerge'
export { PageAssetKind, PageReferenceSyntax, PageScanWarningCode, PageSourceType } from './types/page'
export type {
  IPageReferenceScanContext,
  IPageReferenceScanner,
  IPageScannedReference,
  IPageScanWarning,
  IPageSourceRange
} from './types/page'
