import { getCurrentPluginName } from '../../../LifecyclePlugins'
import { PageAssetKind, PageScanWarningCode } from '../../../../types/page'
import type {
  IPageReferenceScanContext,
  IPageReferenceScanner,
  IPageReferenceScannerRegistry,
  IPageScannedReference,
  IPageScanWarning
} from '../../../../types/page'
import { DestinationDelimiter, encodeDestination, scanMarkdown } from './markdownScanner'

/** ID of the built-in Markdown scanner. */
const BUILT_IN_SCANNER_ID = 'markdown'

const DELIMITERS = new Set<string>(Object.values(DestinationDelimiter))

const isDelimiter = (value: unknown): value is DestinationDelimiter => typeof value === 'string' && DELIMITERS.has(value)

/**
 * The built-in scanner: Markdown images and reference definitions, links to audio/video files, and HTML media tags.
 * It is registered like any other scanner so every reference goes through the same merge and rewrite.
 */
const builtInScanner: IPageReferenceScanner = {
  scan: (context: IPageReferenceScanContext): IPageScannedReference[] => {
    return scanMarkdown(context.markdown).references.map(reference => ({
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
 * `ctx.helper.pageReferenceScanner`: the registry of Markdown reference scanners, in the style of `ctx.helper`
 * lifecycle plugins. A scanner registered while a plugin's `register` runs belongs to that plugin and is removed when
 * the plugin is unregistered.
 */
class PageReferenceScanners implements IPageReferenceScannerRegistry {
  private readonly list = new Map<string, IPageReferenceScanner>()
  private readonly pluginIdMap = new Map<string, string[]>()

  constructor () {
    this.list.set(BUILT_IN_SCANNER_ID, builtInScanner)
  }

  register (id: string, scanner: IPageReferenceScanner): void {
    if (!id) throw new TypeError('id is required!')
    if (typeof scanner?.scan !== 'function') throw new TypeError('scanner.scan must be a function!')
    if (this.list.has(id)) throw new TypeError(`pageReferenceScanner duplicate id: ${id}!`)
    this.list.set(id, scanner)
    const pluginName = getCurrentPluginName()
    if (pluginName) this.pluginIdMap.set(pluginName, [...(this.pluginIdMap.get(pluginName) ?? []), id])
  }

  unregister (nameOrId: string): void {
    const ids = this.pluginIdMap.get(nameOrId) ?? [nameOrId]
    this.pluginIdMap.delete(nameOrId)
    for (const id of ids) {
      if (id !== BUILT_IN_SCANNER_ID) this.list.delete(id)
    }
  }

  getName (): string {
    return 'pageReferenceScanner'
  }

  get (id: string): IPageReferenceScanner | undefined {
    return this.list.get(id)
  }

  getList (): IPageReferenceScanner[] {
    return [...this.list.values()]
  }

  getIdList (): string[] {
    return [...this.list.keys()]
  }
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
const runReferenceScanners = async (
  registry: IPageReferenceScannerRegistry,
  context: IPageReferenceScanContext
): Promise<IMergedScan> => {
  const accepted: IMergedReference[] = []
  const warnings: IPageScanWarning[] = []
  const { markdown, skippedRanges } = context

  for (const scannerId of registry.getIdList()) {
    const scanner = registry.get(scannerId)
    if (!scanner) continue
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
        && reference.start >= 0 && reference.start < reference.end && reference.end <= markdown.length
        && reference.raw === markdown.slice(reference.start, reference.end)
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

export { BUILT_IN_SCANNER_ID, PageReferenceScanners, rewriteReference, runReferenceScanners }
export type { IMergedReference, IMergedScan }
