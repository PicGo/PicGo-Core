import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as pageScanner from '../../page-scanner'

const SRC = path.join(__dirname, '..', '..')

/** Runtime imports of a source file (type-only imports and exports are erased and skipped). */
const runtimeImports = (file: string): string[] => {
  // Comments mention `import('x')` in prose; drop them first.
  const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const specifiers: string[] = []
  for (const match of code.matchAll(/^\s*(import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
    if (!match[2]) specifiers.push(match[3])
  }
  for (const match of code.matchAll(/\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.push(match[1])
  return specifiers
}

const resolveSource = (from: string, specifier: string): string => {
  const base = path.resolve(path.dirname(from), specifier)
  const candidate = [`${base}.ts`, path.join(base, 'index.ts')].find(file => existsSync(file))
  if (!candidate) throw new Error(`cannot resolve ${specifier} from ${from}`)
  return candidate
}

describe('picgo/page-scanner', () => {
  it('only reaches pure modules: no Node built-ins, dependencies or PicGo context', () => {
    const seen = new Set<string>()
    const external: string[] = []
    const visit = (file: string): void => {
      if (seen.has(file)) return
      seen.add(file)
      for (const specifier of runtimeImports(file)) {
        if (specifier.startsWith('.')) visit(resolveSource(file, specifier))
        else external.push(`${path.relative(SRC, file)} -> ${specifier}`)
      }
    }
    visit(path.join(SRC, 'page-scanner.ts'))
    expect(external).toEqual([])
    expect([...seen].map(file => path.relative(SRC, file)).sort()).toEqual([
      'lib/Cloud/services/page/cssScanner.ts',
      'lib/Cloud/services/page/htmlInliner.ts',
      'lib/Cloud/services/page/htmlScanner.ts',
      'lib/Cloud/services/page/jsScanner.ts',
      'lib/Cloud/services/page/markdownScanner.ts',
      'lib/Cloud/services/page/purePath.ts',
      'lib/Cloud/services/page/scannerMerge.ts',
      'page-scanner.ts',
      'types/page.ts'
    ].map(file => file.split('/').join(path.sep)))
    for (const file of seen) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/\bBuffer\.|\bprocess\.|\b__dirname\b/)
    }
  })

  it('scans, merges and rewrites with the same rules as ctx.cloud.page', async () => {
    const markdown = '# Note\n\n![a](./a%20b.png) ![[embed.png]] `![c](c.png)`\n'
    const embed: pageScanner.IPageReferenceScanner = {
      scan: context => Array.from(context.maskedSource.matchAll(/!\[\[([^\]]+)\]\]/g)).map(match => ({
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
        raw: match[0],
        path: match[1],
        syntax: 'embed'
      })),
      rewrite: (_reference, url) => `![](${url})`
    }
    const context = pageScanner.createScanContext(markdown, { sourcePath: "/notes/note.md", directory: '/notes' })
    expect(context.skippedRanges).toHaveLength(1)
    const { references, warnings } = await pageScanner.runReferenceScanners([
      { id: pageScanner.BUILT_IN_SCANNER_ID, scanner: pageScanner.builtInScanner },
      { id: 'embed', scanner: embed }
    ], context)
    expect(warnings).toEqual([])
    expect(references.map(item => [item.scannerId, item.reference.syntax, item.reference.path])).toEqual([
      ['markdown', pageScanner.PageReferenceSyntax.MarkdownImage, './a%20b.png'],
      ['embed', 'embed', 'embed.png']
    ])
    const rewritten = pageScanner.rewriteMarkdown(markdown, references.map(item => ({
      start: item.reference.start,
      end: item.reference.end,
      text: pageScanner.rewriteReference(item, `https://cdn.test/${item.reference.path}`)
    })))
    expect(rewritten).toBe('# Note\n\n![a](https://cdn.test/./a%20b.png) ![](https://cdn.test/embed.png) `![c](c.png)`\n')
    expect(pageScanner.suggestTitle(markdown)).toBe('Note')
  })
})
