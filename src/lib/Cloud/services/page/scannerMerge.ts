import { PageAssetKind, PageScanWarningCode, PageSourceType } from '../../../../types/page'
import type {
  IPageReferenceScanContext,
  IPageReferenceScanner,
  IPageScannedReference,
  IPageScanWarning
} from '../../../../types/page'
import { analyzeHtml, scanHtml } from './htmlScanner'
import { analyzeMarkdown, DestinationDelimiter, encodeDestination, scanMarkdown } from './markdownScanner'

/*
 * Pure scanning and merging, shared by `PageService` and the `picgo/page-scanner` entry. No Node APIs here.
 */

/** ID of the built-in Markdown scanner. */
const BUILT_IN_SCANNER_ID = 'markdown'
/** ID of the built-in HTML scanner. */
const BUILT_IN_HTML_SCANNER_ID = 'html'

const DELIMITERS = new Set<string>(Object.values(DestinationDelimiter))

const isDelimiter = (value: unknown): value is DestinationDelimiter => typeof value === 'string' && DELIMITERS.has(value)

/**
 * The built-in scanner: Markdown images and reference definitions, links to audio/video files, and HTML media tags.
 * It is registered like any other scanner so every reference goes through the same merge and rewrite.
 */
const builtInScanner: IPageReferenceScanner = {
  sourceTypes: [PageSourceType.Markdown],
  scan: (context: IPageReferenceScanContext): IPageScannedReference[] => {
    return scanMarkdown(context.source).references.map(reference => ({
      start: reference.start,
      end: reference.end,
      raw: reference.raw,
      path: reference.value,
      syntax: reference.syntax,
      ...(reference.requiresPlayableMedia ? { kinds: [PageAssetKind.Video, PageAssetKind.Audio] } : {}),
      ...(reference.tagName ? { tagName: reference.tagName } : {}),
      data: reference.delimiter
    }))
  },
  // Only the destination is replaced, so the URL is encoded for its slot.
  rewrite: (reference: IPageScannedReference, url: string): string => {
    return isDelimiter(reference.data) ? encodeDestination(url, reference.data) : url
  }
}

/**
 * The built-in HTML scanner: `img src/srcset`, `video src/poster`, `audio src`, `source src/srcset`, icon `link href`,
 * `input type=image src`, `og:image` meta, CSS `url()` in `<style>` and `style` attributes, and media paths in string
 * literals of inline scripts. Stylesheets, scripts and fonts are inlined separately (`inlineHtml`).
 */
const builtInHtmlScanner: IPageReferenceScanner = {
  sourceTypes: [PageSourceType.Html],
  scan: (context: IPageReferenceScanContext): IPageScannedReference[] => {
    return scanHtml(context.source).map(reference => ({
      start: reference.start,
      end: reference.end,
      raw: reference.raw,
      path: reference.value,
      syntax: reference.syntax,
      tagName: reference.tagName,
      ...(reference.kinds ? { kinds: reference.kinds } : {}),
      data: reference.delimiter
    }))
  },
  rewrite: (reference: IPageScannedReference, url: string): string => {
    return isDelimiter(reference.data) ? encodeDestination(url, reference.data) : url
  }
}

/** Source types a scanner applies to; Markdown when it does not say. */
const getScannerSourceTypes = (scanner: IPageReferenceScanner): PageSourceType[] => {
  return Array.isArray(scanner.sourceTypes) && scanner.sourceTypes.length > 0 ? scanner.sourceTypes : [PageSourceType.Markdown]
}

interface IMergedReference {
  scannerId: string
  scanner: IPageReferenceScanner
  reference: IPageScannedReference
}

interface IMergedScan {
  references: IMergedReference[]
  warnings: IPageScanWarning[]
}

const overlaps = (a: { start: number, end: number }, b: { start: number, end: number }): boolean => a.start < b.end && b.start < a.end

const describe = (error: unknown): string => error instanceof Error ? error.message : String(error)

/**
 * Runs every registered scanner and merges the results:
 *
 * 1. Scanners run in registration order (the built-in scanner first). A scanner that throws is reported as a
 *    warning and skipped.
 * 2. References with an invalid range, a `raw` that does not match the source, or an empty path are reported and
 *    dropped, and so are references that overlap a skipped range (code, front matter, comments).
 * 3. Overlapping references: the one from the earlier-registered scanner wins; within one scanner, the one that
 *    starts first wins. Exact duplicates are therefore dropped too.
 * 4. The result is sorted by position.
 */
interface IPageScannerEntry {
  id: string
  scanner: IPageReferenceScanner
}

const runReferenceScanners = async (
  scanners: readonly IPageScannerEntry[],
  context: IPageReferenceScanContext
): Promise<IMergedScan> => {
  const accepted: IMergedReference[] = []
  const warnings: IPageScanWarning[] = []
  const { source, skippedRanges } = context

  for (const { id: scannerId, scanner } of scanners) {
    if (!getScannerSourceTypes(scanner).includes(context.sourceType)) continue
    let found: IPageScannedReference[]
    try {
      const result = await scanner.scan(context)
      found = Array.isArray(result) ? result : []
    } catch (error) {
      warnings.push({ code: PageScanWarningCode.ScannerFailed, scanner: scannerId, message: describe(error) })
      continue
    }
    const ordered = [...found].sort((a, b) => (a?.start ?? 0) - (b?.start ?? 0))
    for (const reference of ordered) {
      const valid = typeof reference === 'object' && reference !== null
        && Number.isInteger(reference.start) && Number.isInteger(reference.end)
        && reference.start >= 0 && reference.start < reference.end && reference.end <= source.length
        && reference.raw === source.slice(reference.start, reference.end)
        && typeof reference.path === 'string' && reference.path.trim() !== '' && typeof reference.syntax === 'string'
      if (!valid) {
        warnings.push({
          code: PageScanWarningCode.InvalidReference,
          scanner: scannerId,
          message: `invalid reference ${JSON.stringify({ start: reference?.start, end: reference?.end, raw: reference?.raw })}`
        })
        continue
      }
      if (skippedRanges.some(range => overlaps(range, reference))) continue
      if (accepted.some(item => overlaps(item.reference, reference))) continue
      accepted.push({ scannerId, scanner, reference })
    }
  }

  accepted.sort((a, b) => a.reference.start - b.reference.start)
  return { references: accepted, warnings }
}

/** The replacement text for an uploaded reference, using the scanner's `rewrite` hook (default: the URL). */
const rewriteReference = (merged: IMergedReference, url: string): string => {
  return merged.scanner.rewrite ? merged.scanner.rewrite(merged.reference, url) : url
}

/** Builds the scanner context for Markdown text, computing the skipped ranges and masked text. */
const createScanContext = (
  source: string,
  options: { sourceType?: PageSourceType, sourcePath?: string, directory?: string } = {}
): IPageReferenceScanContext => {
  const sourceType = options.sourceType ?? PageSourceType.Markdown
  const { maskedSource, skippedRanges } = sourceType === PageSourceType.Html ? analyzeHtml(source) : analyzeMarkdown(source)
  return { sourceType, source, maskedSource, skippedRanges, sourcePath: options.sourcePath ?? '', directory: options.directory ?? '' }
}

export {
  BUILT_IN_HTML_SCANNER_ID,
  BUILT_IN_SCANNER_ID,
  builtInHtmlScanner,
  builtInScanner,
  createScanContext,
  getScannerSourceTypes,
  rewriteReference,
  runReferenceScanners
}
export type { IMergedReference, IMergedScan, IPageScannerEntry }
