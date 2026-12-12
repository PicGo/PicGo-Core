import { getCurrentPluginName } from '../../../LifecyclePlugins'
import type { IPageReferenceScanner, IPageReferenceScannerRegistry } from '../../../../types/page'
import { BUILT_IN_HTML_SCANNER_ID, BUILT_IN_SCANNER_ID, builtInHtmlScanner, builtInScanner } from './scannerMerge'
import type { IPageScannerEntry } from './scannerMerge'

const BUILT_IN_IDS = new Set([BUILT_IN_SCANNER_ID, BUILT_IN_HTML_SCANNER_ID])

/**
 * `ctx.cloud.page.referenceScanners`: the registry of Markdown reference scanners. A scanner registered while a
 * plugin's `register` runs belongs to that plugin, and `PluginLoader.unregisterPlugin` removes it with the plugin.
 * Registering is purely local, so it works before any Cloud login.
 */
class PageReferenceScanners implements IPageReferenceScannerRegistry {
  private readonly list = new Map<string, IPageReferenceScanner>()
  private readonly pluginIdMap = new Map<string, string[]>()

  constructor () {
    this.list.set(BUILT_IN_SCANNER_ID, builtInScanner)
    this.list.set(BUILT_IN_HTML_SCANNER_ID, builtInHtmlScanner)
  }

  register (id: string, scanner: IPageReferenceScanner): void {
    if (!id) throw new TypeError('id is required!')
    if (typeof scanner?.scan !== 'function') throw new TypeError('scanner.scan must be a function!')
    if (this.list.has(id)) throw new TypeError(`referenceScanners duplicate id: ${id}!`)
    this.list.set(id, scanner)
    const pluginName = getCurrentPluginName()
    if (pluginName) this.pluginIdMap.set(pluginName, [...(this.pluginIdMap.get(pluginName) ?? []), id])
  }

  unregister (id: string): void {
    if (BUILT_IN_IDS.has(id)) return
    this.list.delete(id)
    for (const [pluginName, ids] of this.pluginIdMap) {
      const rest = ids.filter(item => item !== id)
      if (rest.length > 0) this.pluginIdMap.set(pluginName, rest)
      else this.pluginIdMap.delete(pluginName)
    }
  }

  unregisterPlugin (pluginName: string): void {
    for (const id of this.pluginIdMap.get(pluginName) ?? []) {
      if (!BUILT_IN_IDS.has(id)) this.list.delete(id)
    }
    this.pluginIdMap.delete(pluginName)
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

  /** Scanners with their IDs, in run order. */
  getEntries (): IPageScannerEntry[] {
    return [...this.list.entries()].map(([id, scanner]) => ({ id, scanner }))
  }
}

export { PageReferenceScanners }
