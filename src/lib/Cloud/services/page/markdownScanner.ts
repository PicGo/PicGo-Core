import { PageReferenceSyntax } from '../../../../types/page'

/**
 * A dependency-free scanner for the local file references a PicGo Cloud Page needs.
 *
 * It does not build a Markdown AST. Instead it blanks out the regions that can never hold a reference (front matter,
 * fenced and indented code blocks, inline code spans, HTML comments) with spaces of the same length, then looks for
 * images, reference definitions, links to media files and media HTML tags in what is left. Because blanking keeps
 * every offset, each match points at the exact bytes of its path in the original text, which lets the rewrite replace
 * only those bytes.
 */

/** How a destination is delimited in the source. The rewrite encodes the new URL so it stays valid in that slot. */
enum DestinationDelimiter {
  /** Markdown destination written without brackets: `](path)` */
  Bare = 'bare',
  /** Markdown destination in angle brackets: `](<path with spaces>)` */
  Angle = 'angle',
  DoubleQuote = 'double-quote',
  SingleQuote = 'single-quote',
  /** HTML attribute without quotes: `src=path` */
  Unquoted = 'unquoted',
  /** One URL of an HTML `srcset` attribute */
  Srcset = 'srcset',
  /** CSS `url()` value in a `<style>` element or a stylesheet */
  CssUrl = 'css-url',
  /** CSS `url()` value inside a `style="..."` attribute */
  CssUrlInAttribute = 'css-url-in-attribute',
  /** Contents of a JavaScript string literal */
  ScriptString = 'script-string'
}

interface IMarkdownReference {
  syntax: PageReferenceSyntax
  /** Destination text exactly as written. */
  raw: string
  /** Destination after removing Markdown backslash escapes and decoding HTML character references. */
  value: string
  /** Offset of `raw` in the source. */
  start: number
  end: number
  delimiter: DestinationDelimiter
  line: number
  column: number
  tagName?: string
  /** A link (not an image) only counts when its target is audio or video; the caller checks the extension. */
  requiresPlayableMedia: boolean
}

/** A `[start, end)` range of the Markdown source. */
interface ISourceRange {
  start: number
  end: number
}

interface IMaskedText {
  text: string
  ranges: ISourceRange[]
}

/** What every reference scanner gets besides the source. */
interface IMarkdownAnalysis {
  /** The source with skipped ranges replaced by spaces (line breaks kept), so offsets match the source. */
  maskedSource: string
  /** Front matter, code blocks, inline code, HTML comments and a leading BOM, sorted and merged. */
  skippedRanges: ISourceRange[]
  /** 1-based line and column of an offset. */
  position: (offset: number) => { line: number, column: number }
}

interface IMarkdownScan {
  references: IMarkdownReference[]
  suggestedTitle: string
}

interface ILine {
  start: number
  /** End of the line content, before the line ending. */
  end: number
  text: string
}

interface IDestination {
  start: number
  end: number
  delimiter: DestinationDelimiter
  /** Offset just after the construct (after `)` for inline links). */
  after: number
}

interface IReferenceDefinition extends IDestination {
  used: boolean
  syntax: PageReferenceSyntax
}

const MAX_TITLE_LENGTH = 240
const ASCII_PUNCTUATION = /\\([!-/:-@[-`{-~])/g
const BLANK_LINE = /\r?\n[ \t]*\r?\n|\r[ \t]*\r/
const CONTAINER_PREFIX = /^(?: {0,3}>[ \t]?)*/
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const MEDIA_TAG = /<(img|video|audio|source)(?=[\s/>])/gi

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  nbsp: ' '
}

const splitLines = (source: string): ILine[] => {
  const lines: ILine[] = []
  const pattern = /\r\n|\r|\n/g
  let start = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    lines.push({ start, end: match.index, text: source.slice(start, match.index) })
    start = match.index + match[0].length
  }
  lines.push({ start, end: source.length, text: source.slice(start) })
  return lines
}

/** Replaces everything but line breaks with spaces so offsets and line numbers survive. */
const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ')

class Mask {
  private readonly ranges: Array<[number, number]> = []

  add (start: number, end: number): void {
    if (end > start) this.ranges.push([start, end])
  }

  /** Sorted, merged `[start, end)` ranges. */
  getRanges (): ISourceRange[] {
    const merged: ISourceRange[] = []
    for (const [start, end] of [...this.ranges].sort((a, b) => a[0] - b[0])) {
      const last = merged[merged.length - 1]
      if (last && start <= last.end) {
        last.end = Math.max(last.end, end)
      } else {
        merged.push({ start, end })
      }
    }
    return merged
  }

  apply (source: string): string {
    if (this.ranges.length === 0) return source
    const sorted = [...this.ranges].sort((a, b) => a[0] - b[0])
    let result = ''
    let cursor = 0
    for (const [start, end] of sorted) {
      if (end <= cursor) continue
      const from = Math.max(start, cursor)
      result += source.slice(cursor, from) + blank(source.slice(from, end))
      cursor = end
    }
    return result + source.slice(cursor)
  }
}

const columnWidth = (indent: string): number => {
  let width = 0
  for (const char of indent) {
    width = char === '\t' ? width + 4 - (width % 4) : width + 1
  }
  return width
}

const stripContainers = (text: string): string => text.slice(CONTAINER_PREFIX.exec(text)?.[0].length ?? 0)

const isBlankText = (text: string): boolean => /^[ \t]*$/.test(text)

/**
 * Blanks front matter, fenced code blocks and indented code blocks.
 *
 * Indented code is recognised only after a blank line and outside lists, because list continuation lines are indented
 * the same way. Fences are recognised behind blockquote markers, list markers and any indentation.
 */
const maskBlocks = (source: string, lines: ILine[]): IMaskedText => {
  const mask = new Mask()
  let index = 0

  if (lines.length > 1 && /^ ?---[ \t]*$/.test(lines[0].text)) {
    const close = lines.findIndex((line, lineIndex) => lineIndex > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line.text))
    if (close > 0) {
      mask.add(lines[0].start, lines[close].end)
      index = close + 1
    }
  }

  let fence: { char: string, length: number } | null = null
  let previousBlank = true
  let inList = false
  let inIndentedCode = false

  for (; index < lines.length; index++) {
    const line = lines[index]
    const content = stripContainers(line.text)

    if (fence) {
      mask.add(line.start, line.end)
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(content)
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null
        previousBlank = true
      }
      continue
    }

    const open = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(content)
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      mask.add(line.start, line.end)
      fence = { char: open[1][0], length: open[1].length }
      inIndentedCode = false
      continue
    }

    if (isBlankText(content)) {
      previousBlank = true
      continue
    }

    const indent = columnWidth(/^[ \t]*/.exec(content)?.[0] ?? '')
    if (indent >= 4 && !inList && (previousBlank || inIndentedCode)) {
      mask.add(line.start, line.end)
      inIndentedCode = true
      previousBlank = false
      continue
    }

    inIndentedCode = false
    if (LIST_ITEM.test(content) && !THEMATIC_BREAK.test(content)) {
      inList = true
    } else if (indent === 0 && previousBlank) {
      inList = false
    }
    previousBlank = false
  }

  // An unclosed fence runs to the end of the document, which the loop above already blanked.
  return { text: mask.apply(source), ranges: mask.getRanges() }
}

const isEscaped = (text: string, index: number): boolean => {
  let count = 0
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor--) count++
  return count % 2 === 1
}

/** Blanks inline code spans and HTML comments in text whose code blocks are already blanked. */
const maskInline = (text: string): IMaskedText => {
  const mask = new Mask()
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '`') {
      let runEnd = index
      while (text[runEnd] === '`') runEnd++
      const run = runEnd - index
      const paragraphEnd = (() => {
        const match = BLANK_LINE.exec(text.slice(runEnd))
        return match ? runEnd + match.index : text.length
      })()
      let search = runEnd
      let closed = -1
      while (search < paragraphEnd) {
        const next = text.indexOf('`', search)
        if (next < 0 || next >= paragraphEnd) break
        let closeEnd = next
        while (text[closeEnd] === '`') closeEnd++
        if (closeEnd - next === run) {
          closed = closeEnd
          break
        }
        search = closeEnd
      }
      if (closed > 0) {
        mask.add(index, closed)
        index = closed
      } else {
        index = runEnd
      }
      continue
    }
    if (char === '<' && text.startsWith('<!--', index)) {
      const close = text.indexOf('-->', index + 4)
      const end = close < 0 ? text.length : close + 3
      mask.add(index, end)
      index = end
      continue
    }
    index++
  }
  return { text: mask.apply(text), ranges: mask.getRanges() }
}

const decodeEntities = (value: string): string => {
  return value.replace(/&(#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z]+);/g, (entity: string, body: string) => {
    if (body[0] === '#') {
      const codePoint = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity
    }
    return NAMED_ENTITIES[body] ?? entity
  })
}

const decodeMarkdownDestination = (raw: string): string => decodeEntities(raw.replace(ASCII_PUNCTUATION, '$1'))

/** Finds the `]` that closes the bracket at `open`, honouring escapes and nesting, within one paragraph. */
const findClosingBracket = (text: string, open: number): number => {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    const char = text[index]
    if (char === '\\') {
      index++
      continue
    }
    if (char === '\n' || char === '\r') {
      const rest = text.slice(index)
      if (/^(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n|$)/.test(rest)) return -1
      continue
    }
    if (char === '[') depth++
    if (char === ']') {
      depth--
      if (depth === 0) return index
    }
  }
  return -1
}

const skipSpaces = (text: string, index: number, allowNewline: boolean): number => {
  let cursor = index
  let newlines = 0
  while (cursor < text.length) {
    const char = text[cursor]
    if (char === ' ' || char === '\t') {
      cursor++
    } else if (allowNewline && (char === '\n' || char === '\r') && newlines === 0) {
      cursor += text.startsWith('\r\n', cursor) ? 2 : 1
      newlines++
    } else {
      break
    }
  }
  return cursor
}

/** Parses a link destination starting at `index` (after optional spaces). */
const parseDestination = (text: string, index: number): IDestination | null => {
  if (text[index] === '<') {
    for (let cursor = index + 1; cursor < text.length; cursor++) {
      const char = text[cursor]
      if (char === '\\') {
        cursor++
        continue
      }
      if (char === '\n' || char === '\r' || char === '<') return null
      if (char === '>') {
        return { start: index + 1, end: cursor, delimiter: DestinationDelimiter.Angle, after: cursor + 1 }
      }
    }
    return null
  }
  let depth = 0
  let cursor = index
  for (; cursor < text.length; cursor++) {
    const char = text[cursor]
    if (char === '\\' && cursor + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[cursor + 1])) {
      cursor++
      continue
    }
    if (/[\s\u0000-\u001f\u007f]/.test(char)) break
    if (char === '(') depth++
    if (char === ')') {
      if (depth === 0) break
      depth--
    }
  }
  if (cursor === index || depth !== 0) return null
  return { start: index, end: cursor, delimiter: DestinationDelimiter.Bare, after: cursor }
}

/** Parses an optional title, then requires `)`. Returns the offset after `)`. */
const parseTitleAndClose = (text: string, index: number): number => {
  let cursor = skipSpaces(text, index, true)
  const opener = text[cursor]
  if (cursor > index && (opener === '"' || opener === '\'' || opener === '(')) {
    const closer = opener === '(' ? ')' : opener
    cursor++
    for (; cursor < text.length; cursor++) {
      if (text[cursor] === '\\') {
        cursor++
        continue
      }
      if (text[cursor] === closer) break
      if (opener === '(' && text[cursor] === '(') return -1
    }
    if (cursor >= text.length) return -1
    cursor = skipSpaces(text, cursor + 1, true)
  }
  return text[cursor] === ')' ? cursor + 1 : -1
}

/** Parses `(destination "title")` starting at the `(`. */
const parseInlineDestination = (text: string, open: number): IDestination | null => {
  const start = skipSpaces(text, open + 1, true)
  if (text[start] === ')') return null
  const destination = parseDestination(text, start)
  if (!destination) return null
  const after = parseTitleAndClose(text, destination.after)
  return after < 0 ? null : { ...destination, after }
}

const normalizeLabel = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase()

const collectDefinitions = (text: string, lines: ILine[]): Map<string, IReferenceDefinition> => {
  const definitions = new Map<string, IReferenceDefinition>()
  for (const line of lines) {
    const prefixLength = CONTAINER_PREFIX.exec(line.text)?.[0].length ?? 0
    const content = text.slice(line.start + prefixLength, line.end)
    const match = /^ {0,3}\[((?:[^[\]\\]|\\.){1,999})\]:[ \t]*/.exec(content)
    if (!match || isBlankText(match[1])) continue
    const offset = line.start + prefixLength + match[0].length
    const destination = parseDestination(text, offset)
    if (!destination || destination.after > line.end) continue
    const rest = text.slice(destination.after, line.end)
    if (!/^(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/.test(rest)) continue
    const label = normalizeLabel(match[1])
    if (!definitions.has(label)) {
      definitions.set(label, { ...destination, used: false, syntax: PageReferenceSyntax.ReferenceDefinition })
    }
  }
  return definitions
}

const lineIndexAt = (lines: ILine[], offset: number): number => {
  let low = 0
  let high = lines.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (lines[middle].start <= offset) low = middle
    else high = middle - 1
  }
  return low
}

/** Resolves `[label][ref]`, `[label][]` and `[label]` after the closing bracket at `close`. */
const resolveReference = (
  text: string,
  labelStart: number,
  close: number,
  definitions: Map<string, IReferenceDefinition>
): { definition: IReferenceDefinition, after: number } | null => {
  if (text[close + 1] === '[') {
    const refClose = findClosingBracket(text, close + 1)
    if (refClose < 0) return null
    const ref = text.slice(close + 2, refClose)
    const definition = definitions.get(normalizeLabel(ref === '' ? text.slice(labelStart, close) : ref))
    return definition ? { definition, after: refClose + 1 } : null
  }
  const definition = definitions.get(normalizeLabel(text.slice(labelStart, close)))
  return definition ? { definition, after: close + 1 } : null
}

const parseHtmlSource = (text: string, tagStart: number, nameEnd: number): { start: number, end: number, delimiter: DestinationDelimiter } | null => {
  let cursor = nameEnd
  const limit = Math.min(text.length, tagStart + 8192)
  let source: { start: number, end: number, delimiter: DestinationDelimiter } | null = null
  while (cursor < limit) {
    while (cursor < limit && /\s/.test(text[cursor])) cursor++
    if (text[cursor] === '>' || text.startsWith('/>', cursor)) return source
    const name = /^[^\s"'>/=]+/.exec(text.slice(cursor, limit))
    if (!name) {
      if (text[cursor] === '/') {
        cursor++
        continue
      }
      return null
    }
    cursor += name[0].length
    while (cursor < limit && /\s/.test(text[cursor])) cursor++
    if (text[cursor] !== '=') continue
    cursor++
    while (cursor < limit && /\s/.test(text[cursor])) cursor++
    let value: { start: number, end: number, delimiter: DestinationDelimiter }
    const quote = text[cursor]
    if (quote === '"' || quote === '\'') {
      const close = text.indexOf(quote, cursor + 1)
      if (close < 0 || close >= limit) return null
      value = {
        start: cursor + 1,
        end: close,
        delimiter: quote === '"' ? DestinationDelimiter.DoubleQuote : DestinationDelimiter.SingleQuote
      }
      cursor = close + 1
    } else {
      const unquoted = /^[^\s"'=<>`]+/.exec(text.slice(cursor, limit))
      if (!unquoted) return null
      value = { start: cursor, end: cursor + unquoted[0].length, delimiter: DestinationDelimiter.Unquoted }
      cursor = value.end
    }
    if (name[0].toLowerCase() === 'src' && source === null) source = value
  }
  return null
}

const stripInlineMarkup = (text: string): string => {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__|~~|\*|_|`)/g, '')
    .replace(ASCII_PUNCTUATION, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

const findTitle = (text: string, lines: ILine[]): string => {
  for (let index = 0; index < lines.length; index++) {
    const content = text.slice(lines[index].start, lines[index].end)
    const atx = /^ {0,3}#(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(content)
    if (atx) return decodeEntities(stripInlineMarkup(atx[1] ?? '')).slice(0, MAX_TITLE_LENGTH)
    const next = lines[index + 1]
    if (next && !isBlankText(content) && /^ {0,3}=+[ \t]*$/.test(text.slice(next.start, next.end))
      && (index === 0 || isBlankText(text.slice(lines[index - 1].start, lines[index - 1].end)))
      && !LIST_ITEM.test(content) && !/^ {0,3}>/.test(content) && columnWidth(/^[ \t]*/.exec(content)?.[0] ?? '') < 4) {
      return decodeEntities(stripInlineMarkup(content)).slice(0, MAX_TITLE_LENGTH)
    }
  }
  return ''
}

/** Finds every local-file candidate reference in Markdown source. Filtering by URL scheme happens in the caller. */
const prepareMarkdown = (source: string): { lines: ILine[], blockMasked: string, analysis: IMarkdownAnalysis } => {
  // A byte order mark is not content; blank it so the first line can still be front matter or a heading.
  const hasBom = source.startsWith('\uFEFF')
  const prepared = hasBom ? ' ' + source.slice(1) : source
  const lines = splitLines(prepared)
  const blocks = maskBlocks(prepared, lines)
  const inline = maskInline(blocks.text)
  const mask = new Mask()
  if (hasBom) mask.add(0, 1)
  for (const range of [...blocks.ranges, ...inline.ranges]) mask.add(range.start, range.end)
  const position = (offset: number): { line: number, column: number } => {
    const index = lineIndexAt(lines, offset)
    return { line: index + 1, column: offset - lines[index].start + 1 }
  }
  return { lines, blockMasked: blocks.text, analysis: { maskedSource: inline.text, skippedRanges: mask.getRanges(), position } }
}

/** Text of the first level-1 heading outside code and front matter, or `''`. */
const suggestTitle = (source: string): string => {
  const { lines, blockMasked } = prepareMarkdown(source)
  return findTitle(blockMasked, lines)
}

/** Skipped ranges and the masked text handed to reference scanners. */
const analyzeMarkdown = (source: string): IMarkdownAnalysis => prepareMarkdown(source).analysis

const scanMarkdown = (source: string): IMarkdownScan => {
  const { lines, blockMasked, analysis } = prepareMarkdown(source)
  const text = analysis.maskedSource
  const { position } = analysis
  const definitions = collectDefinitions(text, lines)
  const references: IMarkdownReference[] = []

  const pushDestination = (
    syntax: PageReferenceSyntax,
    destination: { start: number, end: number, delimiter: DestinationDelimiter },
    requiresPlayableMedia: boolean,
    tagName?: string
  ): void => {
    const raw = source.slice(destination.start, destination.end)
    const isHtml = syntax === PageReferenceSyntax.HtmlAttribute
    references.push({
      syntax,
      raw,
      value: (isHtml ? decodeEntities(raw) : decodeMarkdownDestination(raw)).trim(),
      start: destination.start,
      end: destination.end,
      delimiter: destination.delimiter,
      ...position(destination.start),
      ...(tagName ? { tagName } : {}),
      requiresPlayableMedia
    })
  }

  const useDefinition = (definition: IReferenceDefinition, requiresPlayableMedia: boolean): void => {
    // A definition used by an image is always a candidate; one used only by links must point at audio or video.
    const existing = references.find(item => item.start === definition.start && item.syntax === PageReferenceSyntax.ReferenceDefinition)
    if (existing) {
      existing.requiresPlayableMedia = existing.requiresPlayableMedia && requiresPlayableMedia
      return
    }
    definition.used = true
    pushDestination(PageReferenceSyntax.ReferenceDefinition, definition, requiresPlayableMedia)
  }

  // Images and links, in document order.
  for (let index = text.indexOf('['); index >= 0; index = text.indexOf('[', index + 1)) {
    if (isEscaped(text, index)) continue
    const isImage = index > 0 && text[index - 1] === '!' && !isEscaped(text, index - 1)
    const close = findClosingBracket(text, index)
    if (close < 0) continue
    // `[label]: dest` lines are definitions, not links.
    if (!isImage && text[close + 1] === ':') continue

    if (text[close + 1] === '(') {
      const destination = parseInlineDestination(text, close + 1)
      if (destination) {
        if (isImage) {
          pushDestination(PageReferenceSyntax.MarkdownImage, destination, false)
        } else {
          // Links to local audio/video files are uploaded wherever they are, so they work on the page.
          pushDestination(PageReferenceSyntax.MediaLink, destination, true)
        }
        if (isImage) index = close
        continue
      }
    }

    const reference = resolveReference(text, index + 1, close, definitions)
    if (!reference) continue
    if (isImage) {
      useDefinition(reference.definition, false)
    } else {
      useDefinition(reference.definition, true)
    }
  }

  // Raw HTML media tags.
  MEDIA_TAG.lastIndex = 0
  let tag: RegExpExecArray | null
  while ((tag = MEDIA_TAG.exec(text)) !== null) {
    if (isEscaped(text, tag.index)) continue
    const sourceAttribute = parseHtmlSource(text, tag.index, tag.index + tag[0].length)
    if (sourceAttribute) {
      pushDestination(PageReferenceSyntax.HtmlAttribute, sourceAttribute, false, tag[1].toLowerCase())
    }
  }

  references.sort((a, b) => a.start - b.start)
  return { references, suggestedTitle: findTitle(blockMasked, lines) }
}

interface IMarkdownReplacement {
  start: number
  end: number
  /** Text that replaces `[start, end)`. */
  text: string
}

const percentEncode = (char: string): string => {
  return Array.from(new TextEncoder().encode(char)).map(byte => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('')
}

/** Encodes the characters that would end or break the destination slot. Everything else is kept as returned. */
const encodeDestination = (url: string, delimiter: DestinationDelimiter): string => {
  switch (delimiter) {
    case DestinationDelimiter.Angle:
      return url.replace(/[<>\r\n]/g, percentEncode)
    case DestinationDelimiter.Bare:
      return url.replace(/[\s()<>\u0000-\u001f\u007f]/g, percentEncode)
    case DestinationDelimiter.DoubleQuote:
      return url.replace(/[\r\n"]/g, percentEncode).replace(/&/g, '&amp;')
    case DestinationDelimiter.SingleQuote:
      return url.replace(/[\r\n']/g, percentEncode).replace(/&/g, '&amp;')
    case DestinationDelimiter.Unquoted:
      return url.replace(/[\s"'=<>`]/g, percentEncode).replace(/&/g, '&amp;')
    case DestinationDelimiter.Srcset:
      return url.replace(/[\s,"'<>`]/g, percentEncode).replace(/&/g, '&amp;')
    case DestinationDelimiter.CssUrl:
      return url.replace(/[\s"'()\\<>]/g, percentEncode)
    case DestinationDelimiter.CssUrlInAttribute:
      return url.replace(/[\s"'()\\<>]/g, percentEncode).replace(/&/g, '&amp;')
    case DestinationDelimiter.ScriptString:
      return url.replace(/[\s"'`\\<>]/g, percentEncode)
  }
}

/** Replaces the given ranges; every other byte of `source` is kept. Overlapping replacements after the first are ignored. */
const rewriteMarkdown = (source: string, replacements: IMarkdownReplacement[]): string => {
  const sorted = [...replacements].sort((a, b) => a.start - b.start)
  let result = ''
  let cursor = 0
  for (const replacement of sorted) {
    if (replacement.start < cursor) continue
    result += source.slice(cursor, replacement.start) + replacement.text
    cursor = replacement.end
  }
  return result + source.slice(cursor)
}

export { analyzeMarkdown, decodeEntities, DestinationDelimiter, encodeDestination, rewriteMarkdown, scanMarkdown, suggestTitle }
export type { IMarkdownAnalysis, IMarkdownReference, IMarkdownReplacement, IMarkdownScan, ISourceRange }
