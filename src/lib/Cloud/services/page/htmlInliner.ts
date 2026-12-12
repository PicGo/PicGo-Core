import { PageAssetKind, PageReferenceSyntax, PageScanWarningCode } from '../../../../types/page'
import type { IPageScanWarning } from '../../../../types/page'
import { scanCss } from './cssScanner'
import { analyzeHtml, attribute, getMediaKind, isJavaScript } from './htmlScanner'
import type { IHtmlAttribute, IHtmlTag } from './htmlScanner'
import { scanJs } from './jsScanner'
import { DestinationDelimiter, encodeDestination, rewriteMarkdown } from './markdownScanner'
import type { IMarkdownReplacement } from './markdownScanner'
import { dirnameOf, extensionOf, isAbsolutePath, relativePath, resolvePath, toSlashes } from './purePath'

/*
 * Turns a local HTML file into one self-contained HTML string. Pure: files are read through the injected host, so
 * non-Node clients can use it through `picgo/page-scanner`.
 *
 * - `<link rel="stylesheet" href>` → `<style>`; `@import` of local CSS is inlined recursively (cycle-safe, media
 *   queries kept as `@media`). `url()` paths inside inlined CSS are re-based on the HTML directory, or replaced by the
 *   uploaded URL. Fonts referenced from CSS become `data:` URIs.
 * - Classic `<script src>` → inline `<script>` (`</script` escaped); with `defer`/`async` a `data:` URL keeps the timing.
 * - ES modules (`<script type="module" src>`, static `import`/`export from`, literal `import()`) → each local module
 *   becomes a `data:` URL under a bare name `picgo-local/<path>` in one `<script type="importmap">`.
 * - String literals in scripts that name existing local files: media is uploaded (via `mediaUrl`), JSON/text data
 *   files become `data:` URLs. Computed paths cannot be resolved and are reported as `DYNAMIC_PATH` warnings.
 */

/** Scanner ID used in warnings and references produced by the inliner. */
const HTML_INLINE_ID = 'html-inline'
const MODULE_PREFIX = 'picgo-local/'

enum InlineResourceKind {
  Stylesheet = 'stylesheet',
  Script = 'script',
  Module = 'module',
  Font = 'font',
  Data = 'data'
}

interface IInlineResource {
  kind: InlineResourceKind
  /** Absolute path with `/` separators. */
  path: string
  size: number
}

/** Media found inside inlined stylesheets and scripts. */
interface IInlineMediaReference {
  /** Absolute path with `/` separators (the file may not exist). */
  path: string
  rawPath: string
  /** File the reference is in. */
  file: string
  line: number
  column: number
  syntax: PageReferenceSyntax
}

interface IHtmlInlineHost {
  /** Reads a local file by absolute path; rejects when it cannot be read. */
  readFile: (path: string) => Promise<Uint8Array | string>
  /** Whether a regular file exists. Defaults to trying `readFile`. */
  exists?: (path: string) => Promise<boolean>
}

interface IHtmlInlineOptions extends IHtmlInlineHost {
  /** Absolute path of the HTML file. */
  htmlPath: string
  /** URL of an uploaded media file, by the `path` reported in `media`; `null`/`undefined` keeps the local path. */
  mediaUrl?: (path: string) => string | null | undefined
  /** More replacements on the top-level HTML (for example from reference scanners), applied in the same pass. */
  replacements?: IMarkdownReplacement[]
  /** File contents read by an earlier call, to assemble the result without reading again. */
  cache?: Map<string, Uint8Array>
}

interface IHtmlInlineResult {
  html: string
  resources: IInlineResource[]
  media: IInlineMediaReference[]
  warnings: IPageScanWarning[]
  cache: Map<string, Uint8Array>
}

const FONT_TYPES: Record<string, string> = {
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject'
}

const DATA_TYPES: Record<string, string> = {
  json: 'application/json',
  geojson: 'application/geo+json',
  txt: 'text/plain;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
  tsv: 'text/tab-separated-values;charset=utf-8',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  md: 'text/markdown;charset=utf-8'
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const encodeBase64 = (bytes: Uint8Array): string => {
  let output = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]
    const b = bytes[index + 1]
    const c = bytes[index + 2]
    output += BASE64[a >> 2] + BASE64[((a & 3) << 4) | ((b ?? 0) >> 4)]
    output += b === undefined ? '=' : BASE64[((b & 15) << 2) | ((c ?? 0) >> 6)]
    output += c === undefined ? '=' : BASE64[c & 63]
  }
  return output
}

const toBytes = (value: Uint8Array | string): Uint8Array => typeof value === 'string' ? new TextEncoder().encode(value) : value

const toText = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')

const dataUrl = (type: string, bytes: Uint8Array): string => `data:${type};base64,${encodeBase64(bytes)}`

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const lineAndColumn = (text: string, offset: number): { line: number, column: number } => {
  const before = text.slice(0, offset)
  const lines = before.split(/\r\n|\r|\n/)
  return { line: lines.length, column: lines[lines.length - 1].length + 1 }
}

/** Looks like a file path: no spaces, no URL scheme, ends with an extension. */
const isPathLike = (value: string): boolean => {
  if (value.length === 0 || value.length > 1024 || /\s/.test(value) || /^[#?]|^\/\//.test(value)) return false
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return false
  return /\.[a-z0-9]{1,8}$/i.test(value.replace(/[?#].*$/, ''))
}

/** Static text of a computed path such as `'img/' + name` or `` `${dir}/a.png` ``. */
const looksLikePathPart = (value: string): boolean => {
  if (/\s/.test(value) || value.includes('://')) return false
  return /^(?:\.{1,2}\/|[\w.-]+\/)/.test(value) || /^\.[a-z0-9]{2,5}$|[\w-]\.[a-z0-9]{2,5}$/i.test(value)
}

const escapeScript = (code: string): string => code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')

const escapeStyle = (css: string): string => css.replace(/<\/(style)/gi, '<\\/$1')

const escapeAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

const formatAttributes = (attributes: IHtmlAttribute[], omit: string[]): string => {
  return attributes.filter(item => !omit.includes(item.name)).map(item => {
    switch (item.delimiter) {
      case null: return ` ${item.name}`
      case DestinationDelimiter.SingleQuote: return ` ${item.name}='${item.raw}'`
      case DestinationDelimiter.Unquoted: return ` ${item.name}=${item.raw}`
      default: return ` ${item.name}="${item.raw}"`
    }
  }).join('')
}

class HtmlInliner {
  private readonly options: IHtmlInlineOptions
  private readonly htmlPath: string
  private readonly htmlDir: string
  private readonly cache: Map<string, Uint8Array>
  private readonly missing = new Set<string>()
  private readonly resources = new Map<string, IInlineResource>()
  private readonly media: IInlineMediaReference[] = []
  private readonly warnings: IPageScanWarning[] = []
  private readonly warned = new Set<string>()
  private readonly modules = new Map<string, string>()
  private readonly moduleUrls = new Map<string, string>()

  constructor (options: IHtmlInlineOptions) {
    this.options = options
    this.htmlPath = toSlashes(options.htmlPath)
    this.htmlDir = dirnameOf(this.htmlPath)
    this.cache = options.cache ?? new Map()
  }

  async run (html: string): Promise<IHtmlInlineResult> {
    const analysis = analyzeHtml(html)
    const replacements: IMarkdownReplacement[] = []
    let firstScript: number | null = null
    let importMap: IHtmlTag | null = null

    for (const tag of analysis.tags) {
      if (tag.name === 'script') {
        firstScript = firstScript ?? tag.start
        const type = (attribute(tag, 'type')?.value ?? '').trim().toLowerCase()
        if (type === 'importmap') {
          importMap = importMap ?? tag
          continue
        }
        const src = attribute(tag, 'src')
        if (src && isJavaScript(tag)) {
          const replacement = await this.inlineScriptElement(tag, src, type === 'module')
          if (replacement) replacements.push(replacement)
        } else if (tag.content && isJavaScript(tag)) {
          const code = html.slice(tag.content.start, tag.content.end)
          const found = await this.scriptReplacements(code, this.htmlPath, this.htmlDir, type === 'module', true)
          replacements.push(...found.map(item => ({ ...item, start: item.start + tag.content!.start, end: item.end + tag.content!.start })))
        }
      } else if (tag.name === 'link') {
        const rel = (attribute(tag, 'rel')?.value ?? '').toLowerCase().split(/\s+/)
        const href = attribute(tag, 'href')
        if (rel.includes('stylesheet') && href) {
          const replacement = await this.inlineStylesheetLink(tag, href, html)
          if (replacement) replacements.push(replacement)
        }
      } else if (tag.name === 'style' && tag.content) {
        const css = html.slice(tag.content.start, tag.content.end)
        const found = await this.cssReplacements(css, this.htmlPath, this.htmlDir, false, new Set())
        replacements.push(...found.map(item => ({ ...item, text: escapeStyle(item.text), start: item.start + tag.content!.start, end: item.end + tag.content!.start })))
      }
    }

    if (this.moduleUrls.size > 0) {
      const imports = Object.fromEntries(this.moduleUrls)
      let merged = false
      if (importMap?.content) {
        try {
          const existing = JSON.parse(html.slice(importMap.content.start, importMap.content.end)) as { imports?: Record<string, string> }
          const map = { ...existing, imports: { ...(existing.imports ?? {}), ...imports } }
          replacements.push({ start: importMap.content.start, end: importMap.content.end, text: JSON.stringify(map) })
          merged = true
        } catch {
          this.warn(PageScanWarningCode.InlineFailed, this.htmlPath, html, importMap.start, 'existing import map is not valid JSON; added a second one')
        }
      }
      if (!merged) {
        const position = firstScript ?? html.length
        replacements.unshift({ start: position, end: position, text: `<script type="importmap">${JSON.stringify({ imports })}</script>\n` })
      }
    }

    const all = [...replacements, ...(this.options.replacements ?? [])]
    return {
      html: rewriteMarkdown(html, all),
      resources: [...this.resources.values()],
      media: this.media,
      warnings: this.warnings,
      cache: this.cache
    }
  }

  private async inlineScriptElement (tag: IHtmlTag, src: IHtmlAttribute, isModule: boolean): Promise<IMarkdownReplacement | null> {
    const location = await this.locate(this.htmlDir, src.value, true)
    if (!location) return null
    const end = tag.elementEnd ?? tag.end
    if (!location.exists) {
      this.warnMissing(location.path, src.value)
      return null
    }
    if (isModule) {
      const name = await this.inlineModule(location.path)
      const rest = formatAttributes(tag.attributes, ['src', 'type'])
      return { start: tag.start, end, text: `<script type="module"${rest}>import ${JSON.stringify(name)}</script>` }
    }
    const bytes = await this.read(location.path)
    if (!bytes) return null
    this.addResource(InlineResourceKind.Script, location.path, bytes)
    const code = toText(bytes)
    const output = rewriteMarkdown(code, await this.scriptReplacements(code, location.path, dirnameOf(location.path), false, false))
    // Inline scripts run immediately; a data: URL keeps the timing of `defer` and `async`.
    if (tag.attributes.some(item => item.name === 'defer' || item.name === 'async')) {
      const rest = formatAttributes(tag.attributes, ['src'])
      return { start: tag.start, end, text: `<script${rest} src="${dataUrl('text/javascript', new TextEncoder().encode(output))}"></script>` }
    }
    const rest = formatAttributes(tag.attributes, ['src'])
    return { start: tag.start, end, text: `<script${rest}>${escapeScript(output)}</script>` }
  }

  private async inlineStylesheetLink (tag: IHtmlTag, href: IHtmlAttribute, html: string): Promise<IMarkdownReplacement | null> {
    const location = await this.locate(this.htmlDir, href.value, true)
    if (!location) return null
    if (!location.exists) {
      this.warnMissing(location.path, href.value)
      return null
    }
    const css = await this.inlineCssFile(location.path, new Set())
    if (css === null) {
      this.warn(PageScanWarningCode.InlineFailed, this.htmlPath, html, tag.start, `could not read ${href.value}`)
      return null
    }
    const media = attribute(tag, 'media')
    const mediaAttribute = media && media.value.trim() !== '' ? ` media="${escapeAttribute(media.value)}"` : ''
    return { start: tag.start, end: tag.end, text: `<style${mediaAttribute}>\n${escapeStyle(css)}\n</style>` }
  }

  private async inlineCssFile (path: string, stack: Set<string>): Promise<string | null> {
    const bytes = await this.read(path)
    if (!bytes) return null
    this.addResource(InlineResourceKind.Stylesheet, path, bytes)
    const css = toText(bytes)
    const nextStack = new Set(stack).add(path)
    return rewriteMarkdown(css, await this.cssReplacements(css, path, dirnameOf(path), true, nextStack))
  }

  /**
   * `@import` and fonts are handled everywhere. Media and other local `url()`s are handled only in inlined files
   * (`inlined`); in the page's own `<style>` the reference scanners handle media.
   */
  private async cssReplacements (css: string, file: string, baseDir: string, inlined: boolean, stack: Set<string>): Promise<IMarkdownReplacement[]> {
    const { urls, imports } = scanCss(css)
    const replacements: IMarkdownReplacement[] = []
    for (const rule of imports) {
      const location = await this.locate(baseDir, rule.url.value, false)
      if (!location) continue
      if (!location.exists) {
        this.warnMissing(location.path, rule.url.value, file, css, rule.start)
        continue
      }
      if (stack.has(location.path) || location.path === file) {
        this.warn(PageScanWarningCode.InlineFailed, file, css, rule.start, `circular @import of ${rule.url.value} removed`)
        replacements.push({ start: rule.start, end: rule.end, text: '' })
        continue
      }
      const nested = await this.inlineCssFile(location.path, new Set(stack).add(file))
      if (nested === null) continue
      replacements.push({ start: rule.start, end: rule.end, text: this.wrapConditions(rule.conditions, nested, file, css, rule.start) })
    }
    for (const url of urls) {
      const location = await this.locate(baseDir, url.value, false)
      if (!location) continue
      const extension = extensionOf(location.path)
      const fontType = FONT_TYPES[extension]
      if (fontType) {
        const bytes = location.exists ? await this.read(location.path) : null
        if (!bytes) {
          this.warnMissing(location.path, url.value, file, css, url.start)
          continue
        }
        this.addResource(InlineResourceKind.Font, location.path, bytes)
        replacements.push({ start: url.start, end: url.end, text: dataUrl(fontType, bytes) })
        continue
      }
      if (!inlined) continue
      if (getMediaKind(location.path) !== PageAssetKind.Other) {
        this.addMedia(location.path, url.raw, file, css, url.start, PageReferenceSyntax.CssUrl)
        const uploaded = this.options.mediaUrl?.(location.path)
        replacements.push({ start: url.start, end: url.end, text: encodeDestination(uploaded ?? this.fromHtml(location.path), DestinationDelimiter.CssUrl) })
      } else {
        // Keep other local files (cursors, SVG filters...) working after the CSS moves into the page.
        replacements.push({ start: url.start, end: url.end, text: encodeDestination(this.fromHtml(location.path), DestinationDelimiter.CssUrl) })
      }
    }
    return replacements
  }

  private wrapConditions (conditions: string, css: string, file: string, source: string, offset: number): string {
    if (conditions === '') return css
    if (/^(?:layer|supports)\b/i.test(conditions)) {
      this.warn(PageScanWarningCode.InlineFailed, file, source, offset, `@import condition "${conditions}" was dropped when inlining`)
      return css
    }
    return `@media ${conditions} {\n${css}\n}`
  }

  /**
   * Module specifiers, data-file literals and computed-path warnings. Media literals are recorded and replaced in
   * inlined files; in the page's own scripts (`topLevel`) the reference scanners handle them.
   */
  private async scriptReplacements (code: string, file: string, specifierDir: string, isModule: boolean, topLevel: boolean): Promise<IMarkdownReplacement[]> {
    const scan = scanJs(code)
    const replacements: IMarkdownReplacement[] = []
    for (const specifier of scan.specifiers) {
      if (!isModule && !specifier.dynamicImport) continue
      if (!/^(?:\.{1,2}\/|\/)/.test(specifier.value)) continue
      const location = await this.locate(specifierDir, specifier.value, true)
      if (!location) continue
      if (!location.exists) {
        this.warnMissing(location.path, specifier.value, file, code, specifier.start)
        continue
      }
      replacements.push({ start: specifier.start, end: specifier.end, text: await this.inlineModule(location.path) })
    }
    for (const offset of scan.dynamicImports) {
      this.warn(PageScanWarningCode.DynamicPath, file, code, offset, 'import() with a computed specifier cannot be inlined')
    }
    for (const literal of scan.strings) {
      if (literal.dynamic || literal.concatenated) {
        if (literal.value.split('*').some(looksLikePathPart)) {
          this.warn(PageScanWarningCode.DynamicPath, file, code, literal.start, `computed path near "${literal.value.slice(0, 80)}" cannot be resolved`)
        }
        continue
      }
      if (!isPathLike(literal.value)) continue
      // Runtime paths such as fetch() resolve against the page; fall back to the script's own directory.
      const location = await this.locate(this.htmlDir, literal.value, true) ?? null
      const resolved = location?.exists ? location : await this.locate(specifierDir, literal.value, true)
      if (!resolved?.exists) continue
      const extension = extensionOf(resolved.path)
      if (getMediaKind(resolved.path) !== PageAssetKind.Other) {
        if (topLevel) continue
        this.addMedia(resolved.path, literal.raw, file, code, literal.start, PageReferenceSyntax.ScriptLiteral)
        const uploaded = this.options.mediaUrl?.(resolved.path)
        if (uploaded) replacements.push({ start: literal.start, end: literal.end, text: encodeDestination(uploaded, DestinationDelimiter.ScriptString) })
        continue
      }
      const dataType = DATA_TYPES[extension]
      if (dataType) {
        const bytes = await this.read(resolved.path)
        if (!bytes) continue
        this.addResource(InlineResourceKind.Data, resolved.path, bytes)
        replacements.push({ start: literal.start, end: literal.end, text: dataUrl(dataType, bytes) })
      }
    }
    return replacements
  }

  /** Converts a local module to a `data:` URL under a bare name; cycles reuse the name. */
  private async inlineModule (path: string): Promise<string> {
    const existing = this.modules.get(path)
    if (existing) return existing
    const relative = relativePath(this.htmlDir, path)
    const name = MODULE_PREFIX + relative.split('/').map(part => encodeURIComponent(part)).join('/')
    this.modules.set(path, name)
    const bytes = await this.read(path)
    if (!bytes) return name
    this.addResource(InlineResourceKind.Module, path, bytes)
    const code = toText(bytes)
    const output = rewriteMarkdown(code, await this.scriptReplacements(code, path, dirnameOf(path), true, false))
    this.moduleUrls.set(name, dataUrl('text/javascript', new TextEncoder().encode(output)))
    return name
  }

  /** Resolves a reference to an absolute path; `null` for remote URLs. `/x` is tried against the page directory first. */
  private async locate (baseDir: string, value: string, siteRoot: boolean): Promise<{ path: string, exists: boolean } | null> {
    const trimmed = value.trim()
    if (trimmed === '' || /^[#?]/.test(trimmed) || trimmed.startsWith('//')) return null
    let candidates: string[]
    if (/^file:/i.test(trimmed)) {
      const filePath = safeDecode(trimmed.replace(/^file:(?:\/\/[^/]*)?/i, '').replace(/[?#].*$/, ''))
      candidates = [/^\/[a-zA-Z]:\//.test(filePath) ? filePath.slice(1) : filePath]
    } else if (/^[a-z][a-z\d+.-]*:/i.test(trimmed) && !/^[a-z]:[\\/]/i.test(trimmed)) {
      return null
    } else {
      const plain = trimmed.replace(/[?#].*$/, '')
      const variants = Array.from(new Set([safeDecode(plain), plain, safeDecode(trimmed), trimmed]))
      candidates = []
      for (const variant of variants) {
        if (variant.startsWith('/') && siteRoot) candidates.push(resolvePath(this.htmlDir, '.' + variant))
        candidates.push(isAbsolutePath(variant) ? resolvePath(variant, '.') : resolvePath(baseDir, variant))
      }
      candidates = Array.from(new Set(candidates))
    }
    for (const candidate of candidates) {
      if (await this.exists(candidate)) return { path: candidate, exists: true }
    }
    return { path: candidates[0], exists: false }
  }

  private fromHtml (path: string): string {
    return relativePath(this.htmlDir, path) || path
  }

  private async exists (path: string): Promise<boolean> {
    if (this.cache.has(path)) return true
    if (this.missing.has(path)) return false
    const exists = this.options.exists ? await this.options.exists(path).catch(() => false) : (await this.read(path)) !== null
    if (!exists) this.missing.add(path)
    return exists
  }

  private async read (path: string): Promise<Uint8Array | null> {
    const cached = this.cache.get(path)
    if (cached) return cached
    if (this.missing.has(path)) return null
    try {
      const bytes = toBytes(await this.options.readFile(path))
      this.cache.set(path, bytes)
      return bytes
    } catch {
      this.missing.add(path)
      return null
    }
  }

  private addResource (kind: InlineResourceKind, path: string, bytes: Uint8Array): void {
    if (!this.resources.has(path)) this.resources.set(path, { kind, path, size: bytes.length })
  }

  private addMedia (path: string, rawPath: string, file: string, text: string, offset: number, syntax: PageReferenceSyntax): void {
    this.media.push({ path, rawPath, file, ...lineAndColumn(text, offset), syntax })
  }

  private warnMissing (path: string, value: string, file = this.htmlPath, text = '', offset = 0): void {
    this.warn(PageScanWarningCode.InlineFailed, file, text, offset, `local file ${value} (${path}) was not found`)
  }

  private warn (code: PageScanWarningCode, file: string, text: string, offset: number, message: string): void {
    const { line } = lineAndColumn(text, offset)
    // One warning per line is enough, e.g. for `'img/' + name + '.png'`.
    const key = `${code}\n${file}\n${text ? line : message}`
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.warnings.push({ code, scanner: HTML_INLINE_ID, message, file, ...(text ? { line } : {}) })
  }
}

/** Inlines local stylesheets, scripts, modules, fonts and data files; see the module comment. */
const inlineHtml = async (html: string, options: IHtmlInlineOptions): Promise<IHtmlInlineResult> => {
  return await new HtmlInliner(options).run(html)
}

export { encodeBase64, HTML_INLINE_ID, inlineHtml, InlineResourceKind }
export type { IHtmlInlineHost, IHtmlInlineOptions, IHtmlInlineResult, IInlineMediaReference, IInlineResource }
