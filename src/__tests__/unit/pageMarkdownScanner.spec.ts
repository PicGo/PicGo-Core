import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getAssetKind, resolveLocalFile, toDisplayPath, toLocalTarget } from '../../lib/Cloud/services/page/localFiles'
import { DestinationDelimiter, encodeDestination, rewriteMarkdown, scanMarkdown } from '../../lib/Cloud/services/page/markdownScanner'
import { PageAssetKind, PageReferenceSyntax } from '../../types'

const paths = (markdown: string): string[] => scanMarkdown(markdown).references.map(reference => reference.value)

describe('scanMarkdown', () => {
  it('finds inline images with titles, angle brackets and nested parentheses', () => {
    const markdown = '![a](./a.png "Title") ![b](<my pic.png> \'t\') ![c](img(1).png) ![d]( spaced.png )'
    const references = scanMarkdown(markdown).references
    expect(references.map(reference => reference.raw)).toEqual(['./a.png', 'my pic.png', 'img(1).png', 'spaced.png'])
    expect(references.map(reference => reference.delimiter)).toEqual([
      DestinationDelimiter.Bare, DestinationDelimiter.Angle, DestinationDelimiter.Bare, DestinationDelimiter.Bare
    ])
    expect(references.every(reference => reference.syntax === PageReferenceSyntax.MarkdownImage)).toBe(true)
    expect(markdown.slice(references[1].start, references[1].end)).toBe('my pic.png')
  })

  it('finds images inside links, lists, blockquotes and tables', () => {
    const markdown = [
      '[![badge](./badge.svg)](https://example.com)',
      '- ![item](./item.png)',
      '> ![quote](./quote.png)',
      '| a | ![cell](./cell.png) |'
    ].join('\n')
    // The outer link is a link candidate too; the caller drops it because it is remote.
    expect(paths(markdown)).toEqual(['./badge.svg', 'https://example.com', './item.png', './quote.png', './cell.png'])
  })

  it('resolves reference-style images through their definitions', () => {
    const markdown = [
      '![full][Logo] ![collapsed][] ![shortcut] ![missing][nope]',
      '',
      '[logo]: ./logo.png "Logo"',
      '[collapsed]: <./with space.png>',
      '  [shortcut]: shortcut.webp',
      '[unused]: ./unused.png',
      '[link-only]: ./doc.pdf'
    ].join('\n')
    const references = scanMarkdown(markdown).references
    expect(references.map(reference => [reference.syntax, reference.value, reference.line])).toEqual([
      [PageReferenceSyntax.ReferenceDefinition, './logo.png', 3],
      [PageReferenceSyntax.ReferenceDefinition, './with space.png', 4],
      [PageReferenceSyntax.ReferenceDefinition, 'shortcut.webp', 5]
    ])
  })

  it('reports a definition shared by several images once', () => {
    const markdown = '![a][x] ![b][x]\n\n[x]: ./same.png\n'
    expect(scanMarkdown(markdown).references).toHaveLength(1)
  })

  it('finds links to media files, standalone or inside a sentence', () => {
    const markdown = [
      '[clip](./clip.mp4)',
      '',
      'Watch the [demo](./demo.mp4 "Demo") here, or [listen](<./talk audio.mp3>).',
      '',
      '- see [listed](./listed.webm) for details',
      '',
      'Text before',
      '[glued](./glued.mp4)',
      '',
      'Inline [reference clip][clip] and [shortcut] links.',
      '',
      '[![poster](./poster.png)](./video.mov)',
      '',
      '[clip]: ./ref.webm',
      '[shortcut]: ./short.ogg'
    ].join('\n')
    const references = scanMarkdown(markdown).references
    expect(references.map(reference => [reference.syntax, reference.value, reference.line])).toEqual([
      [PageReferenceSyntax.MediaLink, './clip.mp4', 1],
      [PageReferenceSyntax.MediaLink, './demo.mp4', 3],
      [PageReferenceSyntax.MediaLink, './talk audio.mp3', 3],
      [PageReferenceSyntax.MediaLink, './listed.webm', 5],
      [PageReferenceSyntax.MediaLink, './glued.mp4', 8],
      [PageReferenceSyntax.MarkdownImage, './poster.png', 12],
      [PageReferenceSyntax.MediaLink, './video.mov', 12],
      [PageReferenceSyntax.ReferenceDefinition, './ref.webm', 14],
      [PageReferenceSyntax.ReferenceDefinition, './short.ogg', 15]
    ])
    // Links are candidates only for audio/video targets; the caller checks the extension.
    expect(references.filter(reference => reference.syntax !== PageReferenceSyntax.MarkdownImage)
      .every(reference => reference.requiresPlayableMedia)).toBe(true)
  })

  it('reports ordinary links as link candidates that need a media target', () => {
    const references = scanMarkdown('Read [the docs](./guide.pdf) and [home](https://picgo.app).').references
    expect(references.map(reference => [reference.value, reference.requiresPlayableMedia])).toEqual([
      ['./guide.pdf', true], ['https://picgo.app', true]
    ])
  })

  it('rewrites an inline media link and leaves the sentence intact', () => {
    const markdown = 'See the [demo](./a.mp4 "t") here.\r\n'
    const [reference] = scanMarkdown(markdown).references
    expect(rewriteMarkdown(markdown, [{ start: reference.start, end: reference.end, text: encodeDestination('https://cdn.test/a.mp4', reference.delimiter) }]))
      .toBe('See the [demo](https://cdn.test/a.mp4 "t") here.\r\n')
  })

  it('finds src of img, video, audio and source tags with any quoting', () => {
    const markdown = [
      '<img alt="a > b" src="./double.png">',
      '<IMG SRC=\'./single.png\' />',
      '<video controls src=./unquoted.mp4 poster="poster.png"></video>',
      '<audio\n  src="./multi line.mp3"\n></audio>',
      '<video><source src="./source.webm" type="video/webm"></video>',
      '<image src="./not-a-tag.png"> <imgx src="./nope.png">',
      '<img src="./a&amp;b.png">'
    ].join('\n')
    const references = scanMarkdown(markdown).references
    expect(references.map(reference => [reference.tagName, reference.value, reference.delimiter])).toEqual([
      ['img', './double.png', DestinationDelimiter.DoubleQuote],
      ['img', './single.png', DestinationDelimiter.SingleQuote],
      ['video', './unquoted.mp4', DestinationDelimiter.Unquoted],
      ['audio', './multi line.mp3', DestinationDelimiter.DoubleQuote],
      ['source', './source.webm', DestinationDelimiter.DoubleQuote],
      ['img', './a&b.png', DestinationDelimiter.DoubleQuote]
    ])
    expect(references[3].line).toBe(5)
  })

  it('skips fenced code, indented code, inline code, comments, front matter and escapes', () => {
    const markdown = [
      '---',
      'cover: ![front](front.png)',
      '---',
      '```md',
      '![fenced](fenced.png)',
      '```',
      '~~~~',
      '<img src="tilde.png">',
      '```',
      '~~~~',
      '> ```',
      '> ![quoted fence](quoted.png)',
      '> ```',
      '',
      '    ![indented](indented.png)',
      '',
      'Use `![inline](inline.png)` or ``code with ` ![double](double.png)``.',
      '<!-- ![comment](comment.png)',
      '<img src="comment.png"> -->',
      '\\![escaped](escaped.png) \\<img src="escaped.png">',
      '![kept](kept.png)',
      '```',
      '![unclosed](unclosed.png)'
    ].join('\n')
    // `\![escaped](escaped.png)` is a plain link, kept only if it points at audio or video.
    expect(scanMarkdown(markdown).references.map(reference => [reference.value, reference.requiresPlayableMedia]))
      .toEqual([['escaped.png', true], ['kept.png', false]])
  })

  it('keeps list continuation lines that look like indented code', () => {
    const markdown = '1. Step\n\n    ![nested](nested.png)\n\nParagraph\n\n    ![code](code.png)\n'
    expect(paths(markdown)).toEqual(['nested.png'])
  })

  it('treats a lone backtick as text', () => {
    expect(paths('A ` tick ![a](a.png)')).toEqual(['a.png'])
  })

  it('decodes backslash escapes and character references but keeps Windows separators', () => {
    const references = scanMarkdown('![a](a\\_b&#32;c.png) ![w](C:\\Users\\me\\pic.png) ![r](.\\img\\r.png)').references
    expect(references.map(reference => reference.value)).toEqual(['a_b c.png', 'C:\\Users\\me\\pic.png', '.\\img\\r.png'])
  })

  it('reports duplicates as separate references', () => {
    const references = scanMarkdown('![a](a.png)\n![b](a.png)\n<img src="a.png">').references
    expect(references.map(reference => reference.line)).toEqual([1, 2, 3])
  })

  it('reports positions with CRLF line endings', () => {
    const references = scanMarkdown('# T\r\n\r\ntext ![a](x.png)\r\n').references
    expect(references[0]).toMatchObject({ line: 3, column: 11 })
  })

  it('suggests the first level-1 heading as title', () => {
    expect(scanMarkdown('---\ntitle: front\n---\n```\n# code\n```\n## Sub\n# The `real` **title** #\n# Later').suggestedTitle)
      .toBe('The real title')
    expect(scanMarkdown('Setext *title*\n===\n').suggestedTitle).toBe('Setext title')
    expect(scanMarkdown('no heading').suggestedTitle).toBe('')
  })

  it('ignores unclosed and malformed constructs', () => {
    expect(paths('![a](a.png ![b](<b\n.png>) ![c](c.png "unclosed)\n\n![d](d.png')).toEqual([])
  })
})

describe('rewriteMarkdown', () => {
  it('replaces only destination bytes and keeps everything else', () => {
    const markdown = '\uFEFF# Title\r\n\r\n![alt *x*](./a.png "keep \\"me\\"") and ![b](<b c.png>)\r\n<img class="x" src=\'d.png\' width=10>\r\n[r]: ./r.png  "t"\r\n![r][r]\r\n'
    const references = scanMarkdown(markdown).references
    const result = rewriteMarkdown(markdown, references.map(reference => ({
      start: reference.start, end: reference.end, text: encodeDestination(`https://cdn.test/${reference.value}`, reference.delimiter)
    })))
    expect(result).toBe('\uFEFF# Title\r\n\r\n![alt *x*](https://cdn.test/./a.png "keep \\"me\\"") and ![b](<https://cdn.test/b c.png>)\r\n<img class="x" src=\'https://cdn.test/d.png\' width=10>\r\n[r]: https://cdn.test/./r.png  "t"\r\n![r][r]\r\n')
  })

  it('leaves unreplaced references untouched', () => {
    const markdown = '![a](a.png) ![b](b.png)'
    const [first] = scanMarkdown(markdown).references
    expect(rewriteMarkdown(markdown, [{ start: first.start, end: first.end, text: encodeDestination('https://x/a.png', first.delimiter) }]))
      .toBe('![a](https://x/a.png) ![b](b.png)')
  })

  it('encodes characters that would break the destination slot', () => {
    const url = 'https://x.test/a b(1)<2>"\'&q=1'
    const rewrite = (markdown: string): string => {
      const [reference] = scanMarkdown(markdown).references
      return rewriteMarkdown(markdown, [{ start: reference.start, end: reference.end, text: encodeDestination(url, reference.delimiter) }])
    }
    expect(rewrite('![a](a.png)')).toBe('![a](https://x.test/a%20b%281%29%3C2%3E"\'&q=1)')
    expect(rewrite('![a](<a.png>)')).toBe('![a](<https://x.test/a b(1)%3C2%3E"\'&q=1>)')
    expect(rewrite('<img src="a.png">')).toBe('<img src="https://x.test/a b(1)<2>%22\'&amp;q=1">')
    expect(rewrite('<img src=\'a.png\'>')).toBe('<img src=\'https://x.test/a b(1)<2>"%27&amp;q=1\'>')
    expect(rewrite('<img src=a.png>')).toBe('<img src=https://x.test/a%20b(1)%3C2%3E%22%27&amp;q%3D1>')
  })
})

describe('local file resolution', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'picgo-page-files-'))
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('ignores remote URLs and anchors', () => {
    for (const value of ['https://a.test/x.png', 'HTTP://a.test/x.png', 'data:image/png;base64,AA', '//cdn.test/x.png', '#anchor', 'mailto:me@test', '']) {
      expect(toLocalTarget(value, directory)).toBeNull()
    }
  })

  it('resolves relative, encoded, absolute and file URL paths', async () => {
    await mkdir(path.join(directory, 'img'))
    await writeFile(path.join(directory, 'img', 'my pic.png'), 'x')
    await writeFile(path.join(directory, 'a%20b.png'), 'x')
    const resolve = async (value: string): Promise<string | null> => {
      const target = toLocalTarget(value, directory)
      if (!target) return null
      const file = await resolveLocalFile(target)
      return file.exists ? path.relative(directory, file.path) : null
    }
    const real = path.join('img', 'my pic.png')
    expect(await resolve('img/my%20pic.png')).toBe(real)
    expect(await resolve('./img/my pic.png')).toBe(real)
    expect(await resolve('img/my%20pic.png?raw=1#frag')).toBe(real)
    expect(await resolve(path.join(directory, 'img', 'my pic.png'))).toBe(real)
    expect(await resolve(pathToFileURL(path.join(directory, 'img', 'my pic.png')).href)).toBe(real)
    // A file literally named with `%20` still resolves.
    expect(await resolve('a%20b.png')).toBe('a%20b.png')
    expect(await resolve('img/missing.png')).toBeNull()
  })

  it('accepts Windows separators on any platform', async () => {
    await mkdir(path.join(directory, 'img'))
    await writeFile(path.join(directory, 'img', 'w.png'), 'x')
    const target = toLocalTarget('.\\img\\w.png', directory)
    expect(target).not.toBeNull()
    expect((await resolveLocalFile(target!)).exists).toBe(true)
  })

  it('resolves Windows drive, UNC and relative paths with win32 rules', () => {
    expect(toLocalTarget('C:\\Users\\me\\a%20b.png', 'D:\\notes', 'win32')?.path).toBe('C:\\Users\\me\\a b.png')
    expect(toLocalTarget('\\\\server\\share\\a.png', 'D:\\notes', 'win32')?.path).toBe('\\\\server\\share\\a.png')
    expect(toLocalTarget('img\\a.png', 'D:\\notes', 'win32')?.path).toBe('D:\\notes\\img\\a.png')
    expect(toLocalTarget('C:/Users/me/a.png', '/notes', 'linux')?.path).toBe('C:/Users/me/a.png')
  })

  it('reports directories and symlinks by their real path', async () => {
    await writeFile(path.join(directory, 'real.png'), 'x')
    await symlink(path.join(directory, 'real.png'), path.join(directory, 'link.png'))
    await mkdir(path.join(directory, 'folder.png'))
    const link = await resolveLocalFile(toLocalTarget('link.png', directory)!)
    expect(path.basename(link.path)).toBe('real.png')
    const folder = await resolveLocalFile(toLocalTarget('folder.png', directory)!)
    expect(folder).toMatchObject({ exists: true, isFile: false, size: null })
  })

  it('classifies media kinds by extension', () => {
    expect(getAssetKind('a.PNG')).toBe(PageAssetKind.Image)
    expect(getAssetKind('a.svg')).toBe(PageAssetKind.Image)
    expect(getAssetKind('a.mp4')).toBe(PageAssetKind.Video)
    expect(getAssetKind('a.webm')).toBe(PageAssetKind.Video)
    expect(getAssetKind('a.mp3')).toBe(PageAssetKind.Audio)
    expect(getAssetKind('a.m4a')).toBe(PageAssetKind.Audio)
    expect(getAssetKind('.env')).toBe(PageAssetKind.Other)
    expect(getAssetKind('a.pdf')).toBe(PageAssetKind.Other)
  })

  it('shows paths relative to the Markdown directory', () => {
    expect(toDisplayPath(path.join(directory, 'img', 'a.png'), directory)).toBe('./img/a.png')
    expect(toDisplayPath('/elsewhere/a.png', directory)).toBe('/elsewhere/a.png')
  })
})
