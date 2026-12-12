/*
 * Pure JavaScript scanning for the page workflow: string literals (with exact offsets of their contents), module
 * specifiers of static `import`/`export ... from` and literal `import()`, and places where a path is built at runtime.
 * A small tokenizer skips comments, template expressions and regular expression literals. No parser dependency.
 */

enum JsTokenType {
  Identifier = 'identifier',
  Punctuator = 'punctuator',
  String = 'string',
  Template = 'template',
  Number = 'number',
  Regex = 'regex'
}

interface IJsToken {
  type: JsTokenType
  start: number
  end: number
  /** Identifier or punctuator text. */
  text: string
}

interface IJsString {
  /** Offsets of the literal contents, without quotes. */
  start: number
  end: number
  raw: string
  /** Contents with simple escapes resolved. */
  value: string
  quote: string
  /** A template literal with `${}`; `value` then holds only the static parts joined by `*`. */
  dynamic: boolean
  /** Part of a `+` concatenation. */
  concatenated: boolean
}

interface IJsSpecifier extends IJsString {
  /** `import('x')` rather than a static import or re-export. */
  dynamicImport: boolean
}

interface IJsScan {
  strings: IJsString[]
  /** Module specifiers; their literals are not repeated in `strings`. */
  specifiers: IJsSpecifier[]
  /** Offsets of `import(` calls whose argument is not a single string literal. */
  dynamicImports: number[]
}

const REGEX_AFTER_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])
const REGEX_AFTER_PUNCTUATORS = new Set(['(', '[', '{', '}', ',', ';', '!', '&', '|', '?', ':', '=', '+', '-', '*', '%', '<', '>', '~', '^'])

const decodeJsEscapes = (raw: string): string => {
  return raw.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g,
    (_match, brace?: string, unicode?: string, hex?: string, char?: string) => {
      const code = brace ?? unicode ?? hex
      if (code) {
        const codePoint = parseInt(code, 16)
        return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : ''
      }
      switch (char) {
        case 'n': return '\n'
        case 't': return '\t'
        case 'r': return '\r'
        case '0': return '\0'
        case '\n': case '\r\n': case '\r': return ''
        default: return char ?? ''
      }
    })
}

/** Skips a template literal starting at the backtick; returns the offset after it and whether it has `${}`. */
const skipTemplate = (code: string, start: number): { end: number, dynamic: boolean, parts: string[] } => {
  let dynamic = false
  const parts: string[] = []
  let partStart = start + 1
  let index = start + 1
  while (index < code.length) {
    const char = code[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '`') {
      parts.push(code.slice(partStart, index))
      return { end: index + 1, dynamic, parts }
    }
    if (char === '$' && code[index + 1] === '{') {
      dynamic = true
      parts.push(code.slice(partStart, index))
      index = skipExpression(code, index + 2)
      partStart = index
      continue
    }
    index++
  }
  return { end: code.length, dynamic, parts }
}

/** Skips a `${ ... }` expression body; returns the offset after the closing brace. */
const skipExpression = (code: string, start: number): number => {
  let depth = 1
  let index = start
  while (index < code.length) {
    const char = code[index]
    if (char === '"' || char === '\'') {
      index = skipQuoted(code, index)
      continue
    }
    if (char === '`') {
      index = skipTemplate(code, index).end
      continue
    }
    if (char === '/' && code[index + 1] === '/') {
      const newline = code.indexOf('\n', index)
      index = newline < 0 ? code.length : newline
      continue
    }
    if (char === '/' && code[index + 1] === '*') {
      const close = code.indexOf('*/', index + 2)
      index = close < 0 ? code.length : close + 2
      continue
    }
    if (char === '{') depth++
    if (char === '}') {
      depth--
      if (depth === 0) return index + 1
    }
    index++
  }
  return code.length
}

/** Skips a quoted string; returns the offset after the closing quote (or the line end when unterminated). */
const skipQuoted = (code: string, start: number): number => {
  const quote = code[start]
  for (let index = start + 1; index < code.length; index++) {
    const char = code[index]
    if (char === '\\') {
      index++
      continue
    }
    if (char === quote) return index + 1
    if (char === '\n' || char === '\r') return index
  }
  return code.length
}

const skipRegex = (code: string, start: number): number => {
  let inClass = false
  for (let index = start + 1; index < code.length; index++) {
    const char = code[index]
    if (char === '\\') {
      index++
      continue
    }
    if (char === '\n' || char === '\r') return index
    if (char === '[') inClass = true
    else if (char === ']') inClass = false
    else if (char === '/' && !inClass) {
      let end = index + 1
      while (/[a-z]/i.test(code[end] ?? '')) end++
      return end
    }
  }
  return code.length
}

const tokenize = (code: string): IJsToken[] => {
  const tokens: IJsToken[] = []
  let index = 0
  const previous = (): IJsToken | undefined => tokens[tokens.length - 1]
  while (index < code.length) {
    const char = code[index]
    if (/\s/.test(char)) {
      index++
      continue
    }
    if (char === '/' && code[index + 1] === '/') {
      const newline = code.slice(index).search(/[\n\r]/)
      index = newline < 0 ? code.length : index + newline
      continue
    }
    if (char === '/' && code[index + 1] === '*') {
      const close = code.indexOf('*/', index + 2)
      index = close < 0 ? code.length : close + 2
      continue
    }
    if (char === '"' || char === '\'') {
      const end = skipQuoted(code, index)
      tokens.push({ type: JsTokenType.String, start: index, end, text: char })
      index = end
      continue
    }
    if (char === '`') {
      const { end } = skipTemplate(code, index)
      tokens.push({ type: JsTokenType.Template, start: index, end, text: char })
      index = end
      continue
    }
    if (char === '/') {
      const last = previous()
      const regexAllowed = !last
        || (last.type === JsTokenType.Punctuator && REGEX_AFTER_PUNCTUATORS.has(last.text))
        || (last.type === JsTokenType.Identifier && REGEX_AFTER_KEYWORDS.has(last.text))
      if (regexAllowed) {
        const end = skipRegex(code, index)
        tokens.push({ type: JsTokenType.Regex, start: index, end, text: '/' })
        index = end
        continue
      }
    }
    const identifier = /^[A-Za-z_$\u0080-\uFFFF][\w$\u0080-\uFFFF]*/.exec(code.slice(index, index + 256))
    if (identifier) {
      tokens.push({ type: JsTokenType.Identifier, start: index, end: index + identifier[0].length, text: identifier[0] })
      index += identifier[0].length
      continue
    }
    const number = /^(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+)n?/i.exec(code.slice(index, index + 64))
    if (number) {
      tokens.push({ type: JsTokenType.Number, start: index, end: index + number[0].length, text: number[0] })
      index += number[0].length
      continue
    }
    tokens.push({ type: JsTokenType.Punctuator, start: index, end: index + 1, text: char })
    index++
  }
  return tokens
}

const scanJs = (code: string): IJsScan => {
  const tokens = tokenize(code)
  const strings: IJsString[] = []
  const specifiers: IJsSpecifier[] = []
  const dynamicImports: number[] = []

  const isPunctuator = (token: IJsToken | undefined, text: string): boolean => token?.type === JsTokenType.Punctuator && token.text === text
  const isIdentifier = (token: IJsToken | undefined, text: string): boolean => token?.type === JsTokenType.Identifier && token.text === text

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    const before = tokens[index - 1]
    const after = tokens[index + 1]

    if (isIdentifier(token, 'import') && isPunctuator(after, '(') && !isPunctuator(before, '.')) {
      const argument = tokens[index + 2]
      const close = tokens[index + 3]
      if (!(argument?.type === JsTokenType.String && (isPunctuator(close, ')') || isPunctuator(close, ',')))) {
        dynamicImports.push(token.start)
      }
      continue
    }
    if (token.type !== JsTokenType.String && token.type !== JsTokenType.Template) continue

    const start = token.start + 1
    const end = Math.max(start, code[token.end - 1] === token.text ? token.end - 1 : token.end)
    const raw = code.slice(start, end)
    const concatenated = isPunctuator(before, '+') || isPunctuator(after, '+')
    if (token.type === JsTokenType.Template) {
      const { dynamic, parts } = skipTemplate(code, token.start)
      strings.push({
        start, end, raw, quote: '`', dynamic, concatenated,
        value: dynamic ? parts.map(decodeJsEscapes).join('*') : decodeJsEscapes(raw)
      })
      continue
    }
    const value = decodeJsEscapes(raw)
    const isStaticSpecifier = (isIdentifier(before, 'from') && !isPunctuator(tokens[index - 2], '.'))
      || (isIdentifier(before, 'import') && !isPunctuator(tokens[index - 2], '.'))
    const isDynamicSpecifier = isPunctuator(before, '(') && isIdentifier(tokens[index - 2], 'import') && !isPunctuator(tokens[index - 3], '.')
      && (isPunctuator(after, ')') || isPunctuator(after, ','))
    if (isStaticSpecifier || isDynamicSpecifier) {
      specifiers.push({ start, end, raw, value, quote: token.text, dynamic: false, concatenated, dynamicImport: isDynamicSpecifier })
      continue
    }
    strings.push({ start, end, raw, value, quote: token.text, dynamic: false, concatenated })
  }
  return { strings, specifiers, dynamicImports }
}

export { scanJs }
export type { IJsScan, IJsSpecifier, IJsString }
