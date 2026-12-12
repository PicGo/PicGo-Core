import { PageAssetKind, PageReferenceSyntax } from '../../../../types/page'
import { scanCss } from './cssScanner'
import { scanJs } from './jsScanner'
import { decodeEntities, DestinationDelimiter } from './markdownScanner'
import type { IMarkdownAnalysis, ISourceRange } from './markdownScanner'
import { extensionOf } from './purePath'

/*
 * Pure HTML scanning for the page workflow. A small tokenizer finds tags, attributes (with exact value offsets),
 * comments and raw-text elements. No parser dependency.
 */

interface IHtmlAttribute {
  /** Lower-case name. */
  name: string
  /** Offsets of the raw value (inside quotes); both equal the name end when the attribute has no value. */
  start: number
  end: number
  raw: string
  /** Value with character references decoded. */
  value: string
  /** `null` for an attribute without a value. */
  delimiter: DestinationDelimiter | null
}

interface IHtmlTag {
  /** Lower-case tag name. */
  name: string
  /** Offsets of the start tag, `<` to `>`. */
  start: number
  end: number
  attributes: IHtmlAttribute[]
  /** Contents of raw-text elements (`script`, `style`, `textarea`, `title`, `xmp`). */
  content?: ISourceRange
  /** End of the element including its end tag, for raw-text elements. */
  elementEnd?: number
}

interface IHtmlAnalysis extends IMarkdownAnalysis {
  tags: IHtmlTag[]
}

/** A local-file candidate found by the built-in HTML scanner. */
interface IHtmlReference {
  start: number
  end: number
  raw: string
  value: string
  syntax: PageReferenceSyntax
  delimiter: DestinationDelimiter
  tagName: string
  /** Kinds accepted; `undefined` reports any other file as unsupported. */
  kinds?: PageAssetKind[]
}

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title', 'xmp'])
const ICON_RELS = new Set(['icon', 'apple-touch-icon', 'apple-touch-icon-precomposed', 'mask-icon'])
const IMAGE_META = new Set(['og:image', 'og:image:url', 'og:image:secure_url'])
const MEDIA_KINDS = [PageAssetKind.Image, PageAssetKind.Video, PageAssetKind.Audio]
const JS_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'text/ecmascript', 'application/ecmascript'])

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'pjpeg', 'pjp', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico', 'apng', 'heic', 'heif', 'tif', 'tiff'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'webm', 'mov', 'qt', 'ogv', 'mkv', 'avi', 'mpg', 'mpeg', '3gp', '3g2'])
const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'weba', 'aif', 'aiff'])

/** Media kind by extension, without `mime-types` so it stays usable outside Node. */
const getMediaKind = (path: string): PageAssetKind => {
  const extension = extensionOf(path.replace(/[?#].*$/, ''))
  if (IMAGE_EXTENSIONS.has(extension)) return PageAssetKind.Image
  if (VIDEO_EXTENSIONS.has(extension)) return PageAssetKind.Video
  if (AUDIO_EXTENSIONS.has(extension)) return PageAssetKind.Audio
  return PageAssetKind.Other
}

const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ')

const parseAttributes = (html: string, start: number): { attributes: IHtmlAttribute[], end: number } | null => {
  const attributes: IHtmlAttribute[] = []
  let cursor = start
  while (cursor < html.length) {
    while (cursor < html.length && /\s/.test(html[cursor])) cursor++
    if (html[cursor] === '>') return { attributes, end: cursor + 1 }
    if (html.startsWith('/>', cursor)) return { attributes, end: cursor + 2 }
    if (html[cursor] === '/') {
      cursor++
      continue
    }
    const name = /^[^\s"'>/=]+/.exec(html.slice(cursor, cursor + 512))
    if (!name) return null
    cursor += name[0].length
    const nameEnd = cursor
    while (cursor < html.length && /\s/.test(html[cursor])) cursor++
    if (html[cursor] !== '=') {
      attributes.push({ name: name[0].toLowerCase(), start: nameEnd, end: nameEnd, raw: '', value: '', delimiter: null })
      cursor = nameEnd
      continue
    }
    cursor++
    while (cursor < html.length && /\s/.test(html[cursor])) cursor++
    const quote = html[cursor]
    let valueStart: number
    let valueEnd: number
    let delimiter: DestinationDelimiter
    if (quote === '"' || quote === '\'') {
      const close = html.indexOf(quote, cursor + 1)
      if (close < 0) return null
      valueStart = cursor + 1
      valueEnd = close
      delimiter = quote === '"' ? DestinationDelimiter.DoubleQuote : DestinationDelimiter.SingleQuote
      cursor = close + 1
    } else {
      const unquoted = /^[^\s>]+/.exec(html.slice(cursor, cursor + 8192))
      if (!unquoted) return null
      valueStart = cursor
      valueEnd = cursor + unquoted[0].length
      delimiter = DestinationDelimiter.Unquoted
      cursor = valueEnd
    }
    const raw = html.slice(valueStart, valueEnd)
    attributes.push({ name: name[0].toLowerCase(), start: valueStart, end: valueEnd, raw, value: decodeEntities(raw), delimiter })
  }
  return null
}

/** Tags, attributes and skipped ranges (comments, declarations and raw-text element contents). */
const analyzeHtml = (html: string): IHtmlAnalysis => {
  const tags: IHtmlTag[] = []
  const skipped: ISourceRange[] = []
  const maskedOnly: ISourceRange[] = []
  if (html.startsWith('\uFEFF')) skipped.push({ start: 0, end: 1 })
  let index = 0
  while (index < html.length) {
    const open = html.indexOf('<', index)
    if (open < 0) break
    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4)
      const end = close < 0 ? html.length : close + 3
      skipped.push({ start: open, end })
      index = end
      continue
    }
    if (html[open + 1] === '!' || html[open + 1] === '?') {
      const close = html.indexOf('>', open)
      const end = close < 0 ? html.length : close + 1
      skipped.push({ start: open, end })
      index = end
      continue
    }
    if (html[open + 1] === '/') {
      const close = html.indexOf('>', open)
      index = close < 0 ? html.length : close + 1
      continue
    }
    const name = /^[a-zA-Z][^\s/>]*/.exec(html.slice(open + 1, open + 128))
    if (!name) {
      index = open + 1
      continue
    }
    const parsed = parseAttributes(html, open + 1 + name[0].length)
    if (!parsed) {
      index = open + 1
      continue
    }
    const tag: IHtmlTag = { name: name[0].toLowerCase(), start: open, end: parsed.end, attributes: parsed.attributes }
    tags.push(tag)
    index = parsed.end
    if (RAW_TEXT_ELEMENTS.has(tag.name) && !html.slice(open, parsed.end).endsWith('/>')) {
      const closePattern = new RegExp(`</${tag.name}(?=[\\s/>])`, 'ig')
      closePattern.lastIndex = parsed.end
      const close = closePattern.exec(html)
      const contentEnd = close ? close.index : html.length
      const closeEnd = close ? (html.indexOf('>', close.index) + 1 || html.length) : html.length
      tag.content = { start: parsed.end, end: contentEnd }
      tag.elementEnd = closeEnd
      // Script and style contents hold references (string literals, url()), so they are only masked, not skipped.
      ;(tag.name === 'script' || tag.name === 'style' ? maskedOnly : skipped).push({ start: parsed.end, end: contentEnd })
      index = closeEnd
    }
  }

  let masked = ''
  let cursor = 0
  for (const range of [...skipped, ...maskedOnly].sort((a, b) => a.start - b.start)) {
    masked += html.slice(cursor, range.start) + blank(html.slice(range.start, range.end))
    cursor = range.end
  }
  masked += html.slice(cursor)
  const lineStarts = [0]
  for (let offset = 0; offset < html.length; offset++) {
    if (html[offset] === '\n' || (html[offset] === '\r' && html[offset + 1] !== '\n')) lineStarts.push(offset + 1)
  }
  const position = (offset: number): { line: number, column: number } => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (lineStarts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return { line: low + 1, column: offset - lineStarts[low] + 1 }
  }
  return { tags, skippedRanges: skipped, maskedSource: masked, position }
}

const attribute = (tag: IHtmlTag, name: string): IHtmlAttribute | undefined => {
  return tag.attributes.find(item => item.name === name && item.delimiter !== null)
}

/** Script content that is JavaScript (classic or module). */
const isJavaScript = (tag: IHtmlTag): boolean => JS_TYPES.has((attribute(tag, 'type')?.value ?? '').trim().toLowerCase())

/** URL candidates of a `srcset` value, with offsets relative to the value. */
const parseSrcset = (raw: string): Array<{ start: number, end: number }> => {
  const candidates: Array<{ start: number, end: number }> = []
  let index = 0
  while (index < raw.length) {
    while (index < raw.length && /[\s,]/.test(raw[index])) index++
    if (index >= raw.length) break
    const start = index
    while (index < raw.length && !/\s/.test(raw[index])) index++
    let end = index
    while (end > start && raw[end - 1] === ',') end--
    if (end > start) candidates.push({ start, end })
    if (end < index) continue
    while (index < raw.length && raw[index] !== ',') index++
  }
  return candidates
}

const scanHtml = (html: string, analysis: IHtmlAnalysis = analyzeHtml(html)): IHtmlReference[] => {
  const references: IHtmlReference[] = []
  const addAttribute = (tag: IHtmlTag, item: IHtmlAttribute | undefined, kinds?: PageAssetKind[]): void => {
    if (!item?.delimiter || item.raw.trim() === '') return
    references.push({
      start: item.start, end: item.end, raw: item.raw, value: item.value.trim(), syntax: PageReferenceSyntax.HtmlAttribute,
      delimiter: item.delimiter, tagName: tag.name, ...(kinds ? { kinds } : {})
    })
  }
  const addSrcset = (tag: IHtmlTag, item: IHtmlAttribute | undefined): void => {
    if (!item?.delimiter) return
    for (const candidate of parseSrcset(item.raw)) {
      const raw = item.raw.slice(candidate.start, candidate.end)
      references.push({
        start: item.start + candidate.start, end: item.start + candidate.end, raw, value: decodeEntities(raw),
        syntax: PageReferenceSyntax.HtmlSrcset, delimiter: DestinationDelimiter.Srcset, tagName: tag.name
      })
    }
  }
  const addCss = (tag: IHtmlTag, offset: number, css: string, inAttribute: boolean): void => {
    for (const url of scanCss(css).urls) {
      let { start, end, raw } = url
      // `style="background: url(&quot;a.png&quot;)"`: the quotes are character references.
      const quoted = inAttribute ? /^(&quot;|&#0*34;|&#x0*22;|&apos;|&#0*39;|&#x0*27;)([\s\S]*)\1$/i.exec(raw) : null
      if (quoted) {
        start += quoted[1].length
        end -= quoted[1].length
        raw = quoted[2]
      }
      references.push({
        start: offset + start, end: offset + end, raw,
        value: (inAttribute ? decodeEntities(quoted ? raw : url.value) : url.value).trim(),
        syntax: PageReferenceSyntax.CssUrl,
        delimiter: inAttribute ? DestinationDelimiter.CssUrlInAttribute : DestinationDelimiter.CssUrl,
        tagName: tag.name,
        // Fonts and other files in CSS are inlined or left alone; only media is uploaded.
        kinds: MEDIA_KINDS
      })
    }
  }

  for (const tag of analysis.tags) {
    switch (tag.name) {
      case 'img':
        addAttribute(tag, attribute(tag, 'src'))
        addSrcset(tag, attribute(tag, 'srcset'))
        break
      case 'video':
        addAttribute(tag, attribute(tag, 'src'))
        addAttribute(tag, attribute(tag, 'poster'))
        break
      case 'audio':
        addAttribute(tag, attribute(tag, 'src'))
        break
      case 'source':
        addAttribute(tag, attribute(tag, 'src'))
        addSrcset(tag, attribute(tag, 'srcset'))
        break
      case 'input':
        if (attribute(tag, 'type')?.value.trim().toLowerCase() === 'image') addAttribute(tag, attribute(tag, 'src'))
        break
      case 'link': {
        const rel = (attribute(tag, 'rel')?.value ?? '').toLowerCase().split(/\s+/)
        if (rel.some(item => ICON_RELS.has(item))) addAttribute(tag, attribute(tag, 'href'))
        break
      }
      case 'meta': {
        const property = (attribute(tag, 'property') ?? attribute(tag, 'name'))?.value.trim().toLowerCase() ?? ''
        if (IMAGE_META.has(property)) addAttribute(tag, attribute(tag, 'content'), [PageAssetKind.Image])
        break
      }
      case 'style':
        if (tag.content) addCss(tag, tag.content.start, html.slice(tag.content.start, tag.content.end), false)
        break
      case 'script':
        if (tag.content && !attribute(tag, 'src') && isJavaScript(tag)) {
          const offset = tag.content.start
          for (const literal of scanJs(html.slice(tag.content.start, tag.content.end)).strings) {
            if (literal.dynamic || literal.concatenated || getMediaKind(literal.value) === PageAssetKind.Other) continue
            references.push({
              start: offset + literal.start, end: offset + literal.end, raw: literal.raw, value: literal.value,
              syntax: PageReferenceSyntax.ScriptLiteral, delimiter: DestinationDelimiter.ScriptString, tagName: 'script', kinds: MEDIA_KINDS
            })
          }
        }
        break
    }
    const style = attribute(tag, 'style')
    if (style) addCss(tag, style.start, style.raw, true)
  }
  return references.sort((a, b) => a.start - b.start)
}

/** Text of `<title>`, or `''`. */
const findHtmlTitle = (html: string, analysis: IHtmlAnalysis = analyzeHtml(html)): string => {
  const title = analysis.tags.find(tag => tag.name === 'title' && tag.content)
  if (!title?.content) return ''
  return decodeEntities(html.slice(title.content.start, title.content.end)).replace(/\s+/g, ' ').trim().slice(0, 240)
}

export { analyzeHtml, attribute, findHtmlTitle, getMediaKind, isJavaScript, MEDIA_KINDS, scanHtml }
export type { IHtmlAnalysis, IHtmlAttribute, IHtmlReference, IHtmlTag }
