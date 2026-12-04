import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const hubPath = process.argv[2]
if (!hubPath) throw new Error('Usage: node scripts/sync-page-renderer.mjs <picgo-hub checkout>')

const hub = resolve(hubPath)
const source = join(hub, 'packages/shared/src/page-markdown.ts')
const portalRequire = createRequire(join(hub, 'packages/portal/package.json'))
const esbuildRequire = createRequire(portalRequire.resolve('vite/package.json'))
const { build } = esbuildRequire('esbuild')
const target = fileURLToPath(new URL('../src/plugins/commander/cloud/page/renderer.mjs', import.meta.url))
const licenses = fileURLToPath(new URL('../PAGE-RENDERER-LICENSES.txt', import.meta.url))
const hash = createHash('sha256').update(readFileSync(source, 'utf8').replace(/\r\n/g, '\n')).digest('hex')

const result = await build({
  absWorkingDir: hub,
  entryPoints: [source],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  minify: true,
  metafile: true,
  write: false,
  legalComments: 'none',
  banner: { js: `// Generated from PicGo Hub's page-markdown.ts. SHA-256: ${hash}\n// Regenerate using scripts/sync-page-renderer.mjs. See PAGE-RENDERER-LICENSES.txt.` }
})

const packages = new Set()
for (const input of Object.keys(result.metafile.inputs)) {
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
writeFileSync(target, result.outputFiles[0].text)
writeFileSync(licenses, notices.join('\n' + '-'.repeat(72) + '\n\n').replace(/[ \t]+$/gm, ''))
