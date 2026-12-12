import { describe, expect, it } from 'vitest'
import { encodeBase64, inlineHtml, InlineResourceKind } from '../../lib/Cloud/services/page/htmlInliner'
import { PageReferenceSyntax, PageScanWarningCode } from '../../types'

const ROOT = '/site'

/** In-memory host: absolute paths with `/` separators. */
const host = (files: Record<string, string | Uint8Array>): { readFile: (path: string) => Promise<string | Uint8Array>, reads: string[] } => {
  const reads: string[] = []
  return {
    reads,
    readFile: async (path: string) => {
      reads.push(path)
      const file = files[path]
      if (file === undefined) throw new Error(`ENOENT ${path}`)
      return file
    }
  }
}

const decodeDataUrl = (url: string): string => {
  const base64 = url.slice(url.indexOf(',') + 1)
  return Buffer.from(base64, 'base64').toString('utf8')
}

const importMap = (html: string): Record<string, string> => {
  const match = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)
  if (!match) throw new Error('no import map')
  return (JSON.parse(match[1]) as { imports: Record<string, string> }).imports
}

describe('inlineHtml', () => {
  it('inlines stylesheets, re-bases their url()s, inlines @import recursively and turns fonts into data URIs', async () => {
    const files = {
      '/site/css/site.css': '@import "parts/base.css" screen;\n.hero { background: url(../img/hero.png) }\n.cursor { cursor: url("../cur/x.cur"), auto }',
      '/site/css/parts/base.css': '@font-face { font-family: F; src: url(../../fonts/f.woff2) format("woff2") }\nbody { background: url(\'bg.png\') }',
      '/site/fonts/f.woff2': new Uint8Array([1, 2, 3, 4]),
      '/site/img/hero.png': 'png',
      '/site/css/parts/bg.png': 'png',
      '/site/cur/x.cur': 'cur'
    }
    const html = '<!doctype html>\n<head>\n  <link rel="stylesheet" href="css/site.css" media="screen and (min-width: 1px)">\n</head>\n<body>Hi</body>\n'
    const result = await inlineHtml(html, { htmlPath: `${ROOT}/index.html`, ...host(files) })
    expect(result.warnings).toEqual([])
    expect(result.html).toBe([
      '<!doctype html>',
      '<head>',
      '  <style media="screen and (min-width: 1px)">',
      '@media screen {',
      `@font-face { font-family: F; src: url(data:font/woff2;base64,${encodeBase64(new Uint8Array([1, 2, 3, 4]))}) format("woff2") }`,
      'body { background: url(\'css/parts/bg.png\') }',
      '}',
      '.hero { background: url(img/hero.png) }',
      '.cursor { cursor: url("cur/x.cur"), auto }',
      '</style>',
      '</head>',
      '<body>Hi</body>',
      ''
    ].join('\n'))
    expect(result.resources.map(item => [item.kind, item.path])).toEqual([
      [InlineResourceKind.Stylesheet, '/site/css/site.css'],
      [InlineResourceKind.Stylesheet, '/site/css/parts/base.css'],
      [InlineResourceKind.Font, '/site/fonts/f.woff2']
    ])
    expect(result.media.map(item => [item.path, item.file, item.line, item.syntax])).toEqual([
      ['/site/css/parts/bg.png', '/site/css/parts/base.css', 2, PageReferenceSyntax.CssUrl],
      ['/site/img/hero.png', '/site/css/site.css', 2, PageReferenceSyntax.CssUrl]
    ])

    const uploaded = await inlineHtml(html, {
      htmlPath: `${ROOT}/index.html`, ...host({}), cache: result.cache,
      mediaUrl: path => path === '/site/img/hero.png' ? 'https://cdn.test/hero (1).png' : null
    })
    expect(uploaded.html).toContain('.hero { background: url(https://cdn.test/hero%20%281%29.png) }')
    expect(uploaded.html).toContain('url(\'css/parts/bg.png\')')
  })

  it('removes circular @import rules with a warning', async () => {
    const files = { '/site/a.css': '@import "b.css";\na {}', '/site/b.css': '@import url(a.css);\nb {}' }
    const result = await inlineHtml('<link rel=stylesheet href=a.css>', { htmlPath: '/site/index.html', ...host(files) })
    expect(result.html).toBe('<style>\n\nb {}\na {}\n</style>')
    expect(result.warnings).toEqual([expect.objectContaining({ code: PageScanWarningCode.InlineFailed, file: '/site/b.css', line: 1 })])
  })

  it('handles @import and fonts in the page\'s own <style>, leaving media to the reference scanners', async () => {
    const files = { '/site/base.css': 'p { color: red }', '/site/f.ttf': 'ttf' }
    const html = '<style>@import "base.css"; @font-face { src: url(f.ttf) } body { background: url(bg.png) }</style>'
    const result = await inlineHtml(html, { htmlPath: '/site/index.html', ...host(files) })
    expect(result.html).toBe(`<style>p { color: red } @font-face { src: url(data:font/ttf;base64,${encodeBase64(new TextEncoder().encode('ttf'))}) } body { background: url(bg.png) }</style>`)
    expect(result.media).toEqual([])
  })

  it('inlines classic scripts, escaping </script, and keeps defer timing with a data URL', async () => {
    const files = {
      '/site/js/app.js': 'document.body.innerHTML = "</script><!-- x";\nfetch("data/info.json")',
      '/site/js/late.js': 'init()',
      '/site/data/info.json': '{"a":1}'
    }
    const html = '<script src="js/app.js" data-x="1"></script>\n<script defer src="js/late.js"></script>\n<script src="https://cdn.test/lib.js"></script>'
    const result = await inlineHtml(html, { htmlPath: '/site/index.html', ...host(files) })
    const json = encodeBase64(new TextEncoder().encode('{"a":1}'))
    expect(result.html).toBe([
      `<script data-x="1">document.body.innerHTML = "<\\/script><\\!-- x";`,
      `fetch("data:application/json;base64,${json}")</script>`,
      `<script defer src="data:text/javascript;base64,${encodeBase64(new TextEncoder().encode('init()'))}"></script>`,
      '<script src="https://cdn.test/lib.js"></script>'
    ].join('\n'))
    expect(result.resources.map(item => item.kind)).toEqual([InlineResourceKind.Script, InlineResourceKind.Data, InlineResourceKind.Script])
  })

  it('turns an ES module graph into data URLs in one import map, cycles included', async () => {
    const files = {
      '/site/js/main.js': 'import { util } from "./util.js"\nexport * from \'../shared/re.js\'\nconst lazy = () => import("./lazy.js")\nimport("https://cdn.test/x.js")',
      '/site/js/util.js': 'import { main } from "./main.js"\nimport "lodash"\nexport const util = 1',
      '/site/shared/re.js': 'export const re = 2',
      '/site/js/lazy.js': 'export default 3'
    }
    const html = '<head><title>T</title></head><body><script type="module" src="js/main.js" nonce="n"></script><script type="module">import { re } from "./shared/re.js"</script></body>'
    const result = await inlineHtml(html, { htmlPath: '/site/index.html', ...host(files) })
    expect(result.warnings).toEqual([])
    const map = importMap(result.html)
    expect(Object.keys(map).sort()).toEqual(['picgo-local/js/lazy.js', 'picgo-local/js/main.js', 'picgo-local/js/util.js', 'picgo-local/shared/re.js'])
    expect(decodeDataUrl(map['picgo-local/js/main.js'])).toBe('import { util } from "picgo-local/js/util.js"\nexport * from \'picgo-local/shared/re.js\'\nconst lazy = () => import("picgo-local/js/lazy.js")\nimport("https://cdn.test/x.js")')
    expect(decodeDataUrl(map['picgo-local/js/util.js'])).toBe('import { main } from "picgo-local/js/main.js"\nimport "lodash"\nexport const util = 1')
    // The import map comes before the first script; module scripts import their entry by name.
    expect(result.html.replace(/<script type="importmap">[\s\S]*?<\/script>\n/, '<IMPORTMAP>')).toBe(
      '<head><title>T</title></head><body><IMPORTMAP><script type="module" nonce="n">import "picgo-local/js/main.js"</script><script type="module">import { re } from "picgo-local/shared/re.js"</script></body>'
    )
    expect(result.resources.filter(item => item.kind === InlineResourceKind.Module)).toHaveLength(4)
  })

  it('merges into an existing import map', async () => {
    const files = { '/site/m.js': 'export {}' }
    const html = '<script type="importmap">{"imports":{"vue":"https://cdn.test/vue.js"}}</script><script type="module" src="m.js"></script>'
    const result = await inlineHtml(html, { htmlPath: '/site/index.html', ...host(files) })
    expect(Object.keys(importMap(result.html))).toEqual(['vue', 'picgo-local/m.js'])
    expect(result.html.match(/importmap/g)).toHaveLength(1)
  })

  it('reports media literals in inlined scripts, replaces them when uploaded and warns about computed paths', async () => {
    const files = {
      '/site/js/app.js': 'const hero = "img/hero.png"\nconst icon = \'img/\' + name + \'.png\'\nconst tpl = `img/${name}.png`\nconst api = "/api/" + id\nimport(moduleName)',
      '/site/img/hero.png': 'png'
    }
    const html = '<script src="js/app.js"></script>'
    const plan = await inlineHtml(html, { htmlPath: '/site/index.html', ...host(files) })
    expect(plan.media).toEqual([expect.objectContaining({ path: '/site/img/hero.png', rawPath: 'img/hero.png', file: '/site/js/app.js', line: 1, syntax: PageReferenceSyntax.ScriptLiteral })])
    expect(plan.warnings.map(warning => [warning.code, warning.file, warning.line])).toEqual([
      [PageScanWarningCode.DynamicPath, '/site/js/app.js', 5],
      [PageScanWarningCode.DynamicPath, '/site/js/app.js', 2],
      [PageScanWarningCode.DynamicPath, '/site/js/app.js', 3]
    ])
    const uploaded = await inlineHtml(html, { htmlPath: '/site/index.html', ...host({}), cache: plan.cache, mediaUrl: () => 'https://cdn.test/hero.png' })
    expect(uploaded.html).toContain('const hero = "https://cdn.test/hero.png"')
  })

  it('applies extra replacements in the same pass and keeps every other byte', async () => {
    const files = { '/site/s.css': 'a{}' }
    const html = '<!-- keep <link rel=stylesheet href=s.css> -->\r\n<img src="a.png">\r\n<link rel="stylesheet" href="s.css">\r\n<p>&amp;</p>'
    const start = html.indexOf('a.png')
    const result = await inlineHtml(html, {
      htmlPath: '/site/index.html', ...host(files), replacements: [{ start, end: start + 5, text: 'https://cdn.test/a.png' }]
    })
    expect(result.html).toBe('<!-- keep <link rel=stylesheet href=s.css> -->\r\n<img src="https://cdn.test/a.png">\r\n<style>\na{}\n</style>\r\n<p>&amp;</p>')
  })

  it('keeps tags whose local file is missing and reports them', async () => {
    const html = '<link rel="stylesheet" href="missing.css"><script src="missing.js"></script>'
    const result = await inlineHtml(html, { htmlPath: '/site/index.html', ...host({}) })
    expect(result.html).toBe(html)
    expect(result.warnings.map(warning => warning.code)).toEqual([PageScanWarningCode.InlineFailed, PageScanWarningCode.InlineFailed])
  })

  it('reads each file once and resolves site-root paths against the page directory', async () => {
    const files = { '/site/s.css': 'a{}' }
    const io = host(files)
    const result = await inlineHtml('<link rel=stylesheet href="/s.css"><link rel=stylesheet href="./s.css?v=1">', { htmlPath: '/site/index.html', ...io })
    expect(result.html).toBe('<style>\na{}\n</style><style>\na{}\n</style>')
    expect(io.reads.filter(path => path === '/site/s.css')).toHaveLength(1)
  })
})
