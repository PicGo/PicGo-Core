/*
 * Pure CSS scanning for the page workflow: `url(...)` values and `@import` rules, with exact offsets. Comments and
 * strings outside `url()`/`@import` are skipped. No parser dependency.
 */

interface ICssUrl {
  /** Offsets of the URL text (inside quotes, if any). */
  start: number
  end: number
  raw: string
  /** `raw` with CSS escapes resolved. */
  value: string
}

interface ICssImport {
  /** Offsets of the whole rule, including the trailing `;` when present. */
  start: number
  end: number
  url: ICssUrl
  /** Media queries or other conditions after the URL, trimmed. */
  conditions: string
}

interface ICssScan {
  /** `url()` values that are not part of an `@import`. */
  urls: ICssUrl[]
  imports: ICssImport[]
}

const decodeCssEscapes = (raw: string): string => {
  return raw.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-fA-F])|\\\r?\n/g, (_match, hex: string | undefined, char: string | undefined) => {
    if (hex) {
      const codePoint = parseInt(hex, 16)
      return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '\uFFFD'
    }
    return char ?? ''
  })
}

/** Reads a quoted string starting at the quote; returns the offset after the closing quote, or -1. */
const skipString = (css: string, start: number): number => {
  const quote = css[start]
  for (let index = start + 1; index < css.length; index++) {
    const char = css[index]
    if (char === '\\') {
      index++
      continue
    }
    if (char === quote) return index + 1
    if (char === '\n') return -1
  }
  return -1
}

const isIdentChar = (char: string | undefined): boolean => char !== undefined && /[\w-]/.test(char)

/** Parses `url(` at `index` (pointing at `u`). Returns the URL and the offset after `)`. */
const parseUrl = (css: string, index: number): { url: ICssUrl, after: number } | null => {
  let cursor = index + 4
  while (/\s/.test(css[cursor] ?? '')) cursor++
  const quote = css[cursor]
  if (quote === '"' || quote === '\'') {
    const close = skipString(css, cursor)
    if (close < 0) return null
    const raw = css.slice(cursor + 1, close - 1)
    let after = close
    while (/\s/.test(css[after] ?? '')) after++
    if (css[after] !== ')') return null
    return { url: { start: cursor + 1, end: close - 1, raw, value: decodeCssEscapes(raw) }, after: after + 1 }
  }
  const start = cursor
  while (cursor < css.length && !/[\s"'()]/.test(css[cursor])) {
    cursor += css[cursor] === '\\' ? 2 : 1
  }
  const end = cursor
  while (/\s/.test(css[cursor] ?? '')) cursor++
  if (css[cursor] !== ')' || end === start) return null
  const raw = css.slice(start, end)
  return { url: { start, end, raw, value: decodeCssEscapes(raw) }, after: cursor + 1 }
}

/** Finds the end of a statement (`;` at depth 0, or a `{`/`}` / end of input) from `index`. */
const statementEnd = (css: string, index: number): { conditionsEnd: number, end: number } => {
  let depth = 0
  for (let cursor = index; cursor < css.length; cursor++) {
    const char = css[cursor]
    if (char === '"' || char === '\'') {
      const close = skipString(css, cursor)
      if (close < 0) break
      cursor = close - 1
      continue
    }
    if (char === '(') depth++
    if (char === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && char === ';') return { conditionsEnd: cursor, end: cursor + 1 }
    if (depth === 0 && (char === '{' || char === '}')) return { conditionsEnd: cursor, end: cursor }
  }
  return { conditionsEnd: css.length, end: css.length }
}

const scanCss = (css: string): ICssScan => {
  const urls: ICssUrl[] = []
  const imports: ICssImport[] = []
  let index = 0
  while (index < css.length) {
    const char = css[index]
    if (char === '/' && css[index + 1] === '*') {
      const close = css.indexOf('*/', index + 2)
      index = close < 0 ? css.length : close + 2
      continue
    }
    if (char === '"' || char === '\'') {
      const close = skipString(css, index)
      index = close < 0 ? index + 1 : close
      continue
    }
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '@' && /^@import\b/i.test(css.slice(index, index + 8))) {
      let cursor = index + 7
      while (/\s/.test(css[cursor] ?? '')) cursor++
      let url: ICssUrl | null = null
      let after = cursor
      if (/^url\(/i.test(css.slice(cursor, cursor + 4))) {
        const parsed = parseUrl(css, cursor)
        if (parsed) {
          url = parsed.url
          after = parsed.after
        }
      } else if (css[cursor] === '"' || css[cursor] === '\'') {
        const close = skipString(css, cursor)
        if (close > 0) {
          const raw = css.slice(cursor + 1, close - 1)
          url = { start: cursor + 1, end: close - 1, raw, value: decodeCssEscapes(raw) }
          after = close
        }
      }
      const { conditionsEnd, end } = statementEnd(css, after)
      if (url) imports.push({ start: index, end, url, conditions: css.slice(after, conditionsEnd).trim() })
      index = Math.max(end, index + 1)
      continue
    }
    if ((char === 'u' || char === 'U') && /^url\(/i.test(css.slice(index, index + 4)) && !isIdentChar(css[index - 1])) {
      const parsed = parseUrl(css, index)
      if (parsed) {
        urls.push(parsed.url)
        index = parsed.after
        continue
      }
    }
    index++
  }
  return { urls, imports }
}

export { decodeCssEscapes, scanCss }
export type { ICssImport, ICssScan, ICssUrl }
