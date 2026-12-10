/**
 * `picgo/page-scanner`: the pure part of the Cloud Page workflow, for clients that cannot run PicGo itself (for
 * example an Obsidian mobile plugin). It finds local file references in Markdown with exact source ranges, merges
 * several scanners with the same rules as `ctx.cloud.page`, and rewrites references byte-preservingly. It has no
 * Node.js, file system, network or PicGo context dependencies.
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
  BUILT_IN_SCANNER_ID,
  builtInScanner,
  createScanContext,
  rewriteReference,
  runReferenceScanners
} from './lib/Cloud/services/page/scannerMerge'
export type { IMergedReference, IMergedScan, IPageScannerEntry } from './lib/Cloud/services/page/scannerMerge'
export { PageAssetKind, PageReferenceSyntax, PageScanWarningCode } from './types/page'
export type {
  IPageReferenceScanContext,
  IPageReferenceScanner,
  IPageScannedReference,
  IPageScanWarning,
  IPageSourceRange
} from './types/page'
