import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require_ = createRequire(import.meta.url)
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')
const RELATIVE_IMPORT = /\b(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g

function importGraph(entry, seen = new Set()) {
  if (seen.has(entry)) return seen
  seen.add(entry)
  for (const [, specifier] of fs.readFileSync(entry, 'utf8').matchAll(RELATIVE_IMPORT)) {
    importGraph(path.resolve(path.dirname(entry), specifier), seen)
  }
  return seen
}

test('require() loads every module the config imports, statically or on demand, as next.config.ts does', () => {
  const graph = [...importGraph(path.join(SRC, 'config.mjs'))]
  const names = graph.map((file) => path.relative(SRC, file))
  for (const name of ['production-compile.mjs', 'url-locale-build.mjs', 'url-locale-measure.mjs']) {
    assert.ok(names.includes(name), `${name} is missing from ${names}`)
  }
  for (const file of graph) assert.doesNotThrow(() => require_(file), path.relative(SRC, file))
})

test('the runtime is measured minified', async () => {
  const { measureRuntimeBytes } = await import('../src/url-locale-measure.mjs')
  const { minify } = require_('next/dist/compiled/terser')
  const source = fs.readFileSync(path.join(SRC, 'runtime', 'url-tables.js'), 'utf8')
  const { code } = await minify(source, { module: true, compress: true, mangle: true })
  const measured = await measureRuntimeBytes()
  assert.equal(measured.raw, Buffer.byteLength(code))
  assert.ok(measured.raw < Buffer.byteLength(source))
})
