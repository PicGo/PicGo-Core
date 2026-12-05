import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const hubPath = process.argv[2]
if (!hubPath) throw new Error('Usage: node scripts/sync-page-assets.mjs <picgo-hub checkout>')

const hub = resolve(hubPath)
const portalRequire = createRequire(join(hub, 'packages/portal/package.json'))
const esbuildRequire = createRequire(portalRequire.resolve('vite/package.json'))
const { build } = esbuildRequire('esbuild')
const target = fileURLToPath(new URL('../src/plugins/commander/cloud/page/markdown-assets.mjs', import.meta.url))
const licenses = fileURLToPath(new URL('../PAGE-MARKDOWN-LICENSES.txt', import.meta.url))

const result = await build({
  absWorkingDir: hub,
  stdin: {
    contents: `export { MAX_PAGE_MARKDOWN_BYTES, readPageSourceAssets }
      from './packages/shared/src/page-markdown.ts';`,
    resolveDir: hub,
    sourcefile: 'picgo-page-assets.mjs'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  target: 'node20',
  supported: { 'template-literal': false },
  minify: true,
  metafile: true,
  write: false,
  legalComments: 'none'
})

const packages = new Set()
for (const [input, { bytesInOutput }] of Object.entries(Object.values(result.metafile.outputs)[0].inputs)) {
  if (!bytesInOutput) continue
  let directory = dirname(resolve(hub, input))
  while (basename(directory) !== 'node_modules' && directory !== dirname(directory)) directory = dirname(directory)
  if (basename(directory) !== 'node_modules') continue
  const relative = resolve(hub, input).slice(directory.length + 1).split(/[/\\]/)
  const root = join(directory, ...relative.slice(0, relative[0].startsWith('@') ? 2 : 1))
  packages.add(root)
}

const notices = [...packages].map((root) => {
  const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const license = readdirSync(root).find((file) => /^(license|copying)([.-].*)?$/i.test(file))
  if (!license) throw new Error(`Missing license for ${name}@${version}`)
  return `${name}@${version}\n\n${readFileSync(join(root, license), 'utf8').trim()}\n`
}).sort()
const bundle = result.outputFiles[0].text
const hash = createHash('sha256').update(bundle).digest('hex')
writeFileSync(target, `// Generated from the PicGo Hub Markdown asset parser. SHA-256: ${hash}\n// Regenerate using scripts/sync-page-assets.mjs. See PAGE-MARKDOWN-LICENSES.txt.\n${bundle}`)
writeFileSync(licenses, notices.join('\n' + '-'.repeat(72) + '\n\n').replace(/[ \t]+$/gm, ''))
