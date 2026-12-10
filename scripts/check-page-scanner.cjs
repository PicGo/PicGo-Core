/**
 * Checks the `picgo/page-scanner` bundles after a build: they must not import anything (no Node built-ins, no
 * dependencies), and the subpath must load through the package `exports` with its public API.
 */
const fs = require('node:fs')
const path = require('node:path')

const files = ['dist/page-scanner.cjs.js', 'dist/page-scanner.esm.js']
const importPattern = /\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)|\bfrom\s*["'`]([^"'`]+)["'`]|\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)|\bimport\s*["'`]([^"'`]+)["'`]/g
const nodeGlobals = /\b(?:Buffer|process|__dirname|__filename)\b/
const failures = []

for (const file of files) {
  const code = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  for (const match of code.matchAll(importPattern)) {
    failures.push(`${file} imports "${match[1] || match[2] || match[3] || match[4]}"`)
  }
  if (nodeGlobals.test(code)) failures.push(`${file} uses a Node.js global`)
}

const run = async () => {
  const required = require('picgo/page-scanner')
  const imported = await import('picgo/page-scanner')
  for (const name of ['scanMarkdown', 'analyzeMarkdown', 'rewriteMarkdown', 'runReferenceScanners', 'createScanContext', 'builtInScanner']) {
    if (required[name] === undefined) failures.push(`require('picgo/page-scanner').${name} is missing`)
    if (imported[name] === undefined) failures.push(`import('picgo/page-scanner').${name} is missing`)
  }
  if (failures.length > 0) {
    console.error(failures.join('\n'))
    process.exit(1)
  }
  console.log('page-scanner bundles are dependency-free and load through picgo/page-scanner')
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
