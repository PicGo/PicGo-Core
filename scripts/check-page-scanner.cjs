/**
 * Checks the `picgo/page-scanner` bundles after a build: they must not import anything (no Node built-ins, no
 * dependencies), and the subpath must load through the package `exports` with its public API.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const files = ['dist/page-scanner.cjs.js', 'dist/page-scanner.esm.js']
// Module loading in the minified output: `require("x")`, `import ... from "x"`, `export ... from "x"`, `import("x")`.
const importPatterns = [
  /\brequire\(\s*(["'`])([^"'`]+)\1\s*\)/g,
  /(?:^|[;}\s])import\s*(?:[\w*{$][^;"'`]*?from\s*)?(["'])([^"']+)\1/g,
  /(?:^|[;}\s])export\s*[\w*{$][^;"'`]*?from\s*(["'])([^"']+)\1/g,
  /\bimport\(\s*(["'`])([^"'`]+)\1\s*\)/g
]
const nodeGlobals = /\b(?:Buffer|process|__dirname|__filename)\b/
const failures = []

for (const file of files) {
  const code = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  for (const pattern of importPatterns) {
    for (const match of code.matchAll(pattern)) failures.push(`${file} imports "${match[2]}"`)
  }
  if (nodeGlobals.test(code)) failures.push(`${file} uses a Node.js global`)
}

// Evaluate the CommonJS bundle where `require`, `process` and `Buffer` do not exist.
{
  const code = fs.readFileSync(path.join(__dirname, '..', 'dist/page-scanner.cjs.js'), 'utf8')
  const sandbox = { module: { exports: {} }, TextEncoder, TextDecoder }
  sandbox.exports = sandbox.module.exports
  try {
    vm.runInNewContext(code, sandbox)
    if (typeof sandbox.module.exports.scanHtml !== 'function') failures.push('sandboxed bundle has no scanHtml export')
  } catch (error) {
    failures.push(`bundle does not load without Node.js globals: ${error.message}`)
  }
}

const run = async () => {
  const required = require('picgo/page-scanner')
  const imported = await import('picgo/page-scanner')
  for (const name of ['scanMarkdown', 'analyzeMarkdown', 'rewriteMarkdown', 'runReferenceScanners', 'createScanContext', 'builtInScanner', 'scanHtml', 'inlineHtml', 'builtInHtmlScanner']) {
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
