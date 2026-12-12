import { describe, expect, it } from 'vitest'
import { scanCss } from '../../lib/Cloud/services/page/cssScanner'
import { analyzeHtml, findHtmlTitle, scanHtml } from '../../lib/Cloud/services/page/htmlScanner'
import { scanJs } from '../../lib/Cloud/services/page/jsScanner'
import { DestinationDelimiter, rewriteMarkdown } from '../../lib/Cloud/services/page/markdownScanner'
import { dirnameOf, relativePath, resolvePath } from '../../lib/Cloud/services/page/purePath'
import { builtInHtmlScanner, createScanContext, rewriteReference, runReferenceScanners } from '../../lib/Cloud/services/page/scannerMerge'
import { PageAssetKind, PageReferenceSyntax, PageSourceType } from '../../types'

const values = (html: string): Array<[string, string]> => scanHtml(html).map(reference => [reference.syntax, reference.value])

describe('analyzeHtml', () => {
  it('parses attributes with any quoting and skips comments, declarations and raw text', () => {
    const html = '<!DOCTYPE html>\n<!-- <img src="c.png"> -->\n<img alt=\'a > b\' src="x.png" data-x=y hidden>\n<textarea><img src="t.png"></textarea><title>T &amp; U</title>'
    const analysis = analyzeHtml(html)
    const img = analysis.tags.find(tag => tag.name === 'img')!
    expect(img.attributes.map(item => [item.name, item.value, item.delimiter])).toEqual([
      ['alt', 'a > b', DestinationDelimiter.SingleQuote],
      ['src', 'x.png', DestinationDelimiter.DoubleQuote],
      ['data-x', 'y', DestinationDelimiter.Unquoted],
      ['hidden', '', null]
    ])
    expect(analysis.tags.map(tag => tag.name)).toEqual(['img', 'textarea', 'title'])
    expect(analysis.maskedSource).toHaveLength(html.length)
    expect(analysis.maskedSource).not.toContain('c.png')
    expect(analysis.maskedSource).not.toContain('t.png')
    expect(findHtmlTitle(html)).toBe('T & U')
  })

  it('treats script and style contents as raw text up to their end tag', () => {
    const html = '<script>const s = "<img src=\'in-script.png\'>"; // </scrip\n</script><style>a::after { content: "</div>" }</STYLE><p>'
    const analysis = analyzeHtml(html)
    expect(analysis.tags.map(tag => tag.name)).toEqual(['script', 'style', 'p'])
    expect(analysis.tags.find(tag => tag.name === 'img')).toBeUndefined()
  })
})

describe('scanHtml', () => {
  it('finds media attributes, srcset candidates, icons, og:image and CSS urls', () => {
    const html = [
      '<img src="a.png" srcset="a-1x.png 1x, a%202x.png 2x,a3.png 3x">',
      '<video src=v.mp4 poster="poster.jpg"><source src="v.webm" srcset="s.png"></video>',
      '<audio src="a.mp3"></audio><input type="image" src="btn.png"><input type="text" src="no.png">',
      '<link rel="icon" href="favicon.ico"><link rel="apple-touch-icon" href="touch.png"><link rel="stylesheet" href="s.css">',
      '<meta property="og:image" content="og.png"><meta name="description" content="x.png">',
      '<div style="background: url(&quot;bg.png&quot;) no-repeat"></div>',
      '<style>body { background: url(\'body.png\') } @font-face { src: url(f.woff2) }</style>',
      '<script>const img = "./hero.webp"; const label = "x.json"; const t = `a/${x}.png`</script>',
      '<script type="application/ld+json">{"image": "ld.png"}</script>',
      '<a href="clip.mp4">clip</a>'
    ].join('\n')
    expect(values(html)).toEqual([
      [PageReferenceSyntax.HtmlAttribute, 'a.png'],
      [PageReferenceSyntax.HtmlSrcset, 'a-1x.png'],
      [PageReferenceSyntax.HtmlSrcset, 'a%202x.png'],
      [PageReferenceSyntax.HtmlSrcset, 'a3.png'],
      [PageReferenceSyntax.HtmlAttribute, 'v.mp4'],
      [PageReferenceSyntax.HtmlAttribute, 'poster.jpg'],
      [PageReferenceSyntax.HtmlAttribute, 'v.webm'],
      [PageReferenceSyntax.HtmlSrcset, 's.png'],
      [PageReferenceSyntax.HtmlAttribute, 'a.mp3'],
      [PageReferenceSyntax.HtmlAttribute, 'btn.png'],
      [PageReferenceSyntax.HtmlAttribute, 'favicon.ico'],
      [PageReferenceSyntax.HtmlAttribute, 'touch.png'],
      [PageReferenceSyntax.HtmlAttribute, 'og.png'],
      [PageReferenceSyntax.CssUrl, 'bg.png'],
      [PageReferenceSyntax.CssUrl, 'body.png'],
      [PageReferenceSyntax.CssUrl, 'f.woff2'],
      [PageReferenceSyntax.ScriptLiteral, './hero.webp']
    ])
    const css = scanHtml(html).filter(reference => reference.syntax === PageReferenceSyntax.CssUrl)
    expect(css.every(reference => reference.kinds?.includes(PageAssetKind.Image))).toBe(true)
    expect(css[0].delimiter).toBe(DestinationDelimiter.CssUrlInAttribute)
  })

  it('rewrites only the reference bytes through the built-in HTML scanner', async () => {
    const html = '<!doctype html>\r\n<img class=x src="a b.png" srcset="a.png 1x, b.png 2x">\r\n<div style="background:url(\'bg.png\')"></div>\r\n<script>load("hero.png")</script>\r\n'
    const context = createScanContext(html, { sourceType: PageSourceType.Html })
    const { references } = await runReferenceScanners([{ id: 'html', scanner: builtInHtmlScanner }], context)
    const output = rewriteMarkdown(html, references.map(item => ({
      start: item.reference.start, end: item.reference.end, text: rewriteReference(item, `https://cdn.test/${item.reference.path}?a=1&b=2`)
    })))
    expect(output).toBe('<!doctype html>\r\n<img class=x src="https://cdn.test/a b.png?a=1&amp;b=2" srcset="https://cdn.test/a.png?a=1&amp;b=2 1x, https://cdn.test/b.png?a=1&amp;b=2 2x">\r\n<div style="background:url(\'https://cdn.test/bg.png?a=1&amp;b=2\')"></div>\r\n<script>load("https://cdn.test/hero.png?a=1&b=2")</script>\r\n')
  })

  it('is not applied to Markdown, and the Markdown scanner is not applied to HTML', async () => {
    const context = createScanContext('<img src="a.png">', { sourceType: PageSourceType.Markdown })
    const { references } = await runReferenceScanners([{ id: 'html', scanner: builtInHtmlScanner }], context)
    expect(references).toEqual([])
  })
})

describe('scanCss', () => {
  it('finds url() values and @import rules, skipping comments and strings', () => {
    const css = [
      '@import "base.css";',
      '@import url(\'print.css\') print and (min-width: 1px);',
      '/* url(comment.png) */ a { content: "url(string.png)"; background: URL( "q u.png" ) }',
      'b { background-image: url(bare.png), url(data:image/png;base64,AA) }',
      '.e { background: url(es\\(c\\).png) }'
    ].join('\n')
    const scan = scanCss(css)
    expect(scan.imports.map(rule => [rule.url.value, rule.conditions, css.slice(rule.start, rule.end)])).toEqual([
      ['base.css', '', '@import "base.css";'],
      ['print.css', 'print and (min-width: 1px)', '@import url(\'print.css\') print and (min-width: 1px);']
    ])
    expect(scan.urls.map(url => url.value)).toEqual(['q u.png', 'bare.png', 'data:image/png;base64,AA', 'es(c).png'])
    expect(css.slice(scan.urls[0].start, scan.urls[0].end)).toBe('q u.png')
  })
})

describe('scanJs', () => {
  it('finds string literals, skipping comments, regular expressions and template expressions', () => {
    const code = [
      '// "commented.png"',
      '/* \'block.png\' */',
      'const re = /"not a string"/g; const half = a / 2 / b',
      'const s = \'a\\\'b.png\'',
      'const t = `static.png`; const d = `img/${name}.png`',
      'const c = "img/" + name'
    ].join('\n')
    const scan = scanJs(code)
    expect(scan.strings.map(item => [item.value, item.dynamic, item.concatenated])).toEqual([
      ['a\'b.png', false, false],
      ['static.png', false, false],
      ['img/*.png', true, false],
      ['img/', false, true]
    ])
  })

  it('finds module specifiers of imports, re-exports and literal dynamic imports', () => {
    const code = [
      'import a from "./a.js"',
      'import { b } from \'./b.js\'',
      'import "./side.js"',
      'export * from "./re.js"',
      'export { c } from "./c.js"',
      'const lazy = import("./lazy.js")',
      'const computed = import(base + "/x.js")',
      'console.log(import.meta.url, Array.from("ab"), obj.import("x"))'
    ].join('\n')
    const scan = scanJs(code)
    expect(scan.specifiers.map(item => [item.value, item.dynamicImport])).toEqual([
      ['./a.js', false], ['./b.js', false], ['./side.js', false], ['./re.js', false], ['./c.js', false], ['./lazy.js', true]
    ])
    expect(scan.dynamicImports).toHaveLength(1)
    expect(scan.strings.map(item => item.value)).toEqual(['/x.js', 'ab', 'x'])
  })
})

describe('pure paths', () => {
  it('resolves, relativizes and handles Windows roots', () => {
    expect(resolvePath('/site/css', '../img/./a.png')).toBe('/site/img/a.png')
    expect(resolvePath('C:\\site\\css', '..\\img\\a.png')).toBe('C:/site/img/a.png')
    expect(relativePath('/site', '/site/img/a.png')).toBe('img/a.png')
    expect(relativePath('/site/pages', '/site/img/a.png')).toBe('../img/a.png')
    expect(dirnameOf('C:/site/index.html')).toBe('C:/site')
    expect(relativePath('C:/a', 'D:/b/c.png')).toBe('D:/b/c.png')
  })
})
