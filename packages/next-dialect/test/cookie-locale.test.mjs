import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { markLocalizedChunks } from '../src/cookie-locale-build.mjs'
import { scratchParent } from './scratch.mjs'

globalThis.AsyncLocalStorage ??= AsyncLocalStorage
const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external.js')
const { workUnitAsyncStorage } = await import('next/dist/server/app-render/work-unit-async-storage.external.js')
const { localeOfRequest, preloadLazyChunksOf, serveChunksOfLocale } = await import('../src/runtime/chunk-urls.server.js')

const MANIFESTS = Symbol.for('next.server.manifests')
const settings = { param: 'locale', locales: ['en', 'nl'] }
afterEach(() => delete globalThis[MANIFESTS])

const inRequest = ({ route = '/[locale]/shop', ...unit }, run) =>
  workAsyncStorage.run({ route }, () => workUnitAsyncStorage.run(unit, run))

test('the build marks message chunks in their names and in every reference to them, once, leaving the report of an earlier build alone', () => {
  const parent = scratchParent()
  fs.mkdirSync(parent, { recursive: true })
  const distDir = fs.mkdtempSync(path.join(parent, 'marked-'))
  const checked = new Map([['en', { 'a.b': 'Hi' }]])
  const read = () =>
    Object.fromEntries(
      fs
        .readdirSync(distDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
        .map((file) => [path.relative(distDir, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')])
    )
  try {
    const files = {
      'static/chunks/0v9_2wy0teiwn.js': 'x("\u0001a.b\u0001")',
      'static/chunks/515.6344d95d6f45f2b8.js': 'x("\u0001a.b\u0001")',
      'static/chunks/1shared4rpq9.js': 'l("static/chunks/0v9_2wy0teiwn.js");u={515:"6344d95d6f45f2b8"}',
      'server/manifest.json': '["/_next/static/chunks/0v9_2wy0teiwn.js","/_next/static/chunks/1shared4rpq9.js"]',
      'diagnostics/route-bundle-stats.json': '["static/chunks/0v9_2wy0teiwn~en.js"]',
    }
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(distDir, name)), { recursive: true })
      fs.writeFileSync(path.join(distDir, name), content)
    }
    markLocalizedChunks(distDir, checked, { locales: ['en'], defaultLocale: 'en' })
    const marked = read()
    assert.deepEqual(marked, {
      'static/chunks/0v9_2wy0teiwn~locale.js': files['static/chunks/0v9_2wy0teiwn.js'],
      'static/chunks/515.6344d95d6f45f2b8~locale.js': files['static/chunks/515.6344d95d6f45f2b8.js'],
      'static/chunks/1shared4rpq9.js': 'l("static/chunks/0v9_2wy0teiwn~locale.js");u={515:"6344d95d6f45f2b8~locale"}',
      'diagnostics/route-bundle-stats.json': files['diagnostics/route-bundle-stats.json'],
      'server/manifest.json': '["/_next/static/chunks/0v9_2wy0teiwn~locale.js","/_next/static/chunks/1shared4rpq9.js"]',
    })
    markLocalizedChunks(distDir, checked, { locales: ['en'], defaultLocale: 'en' })
    assert.deepEqual(read(), marked)
  } finally {
    fs.rmSync(distDir, { recursive: true, force: true })
  }
})

for (const [kind, unit, locale] of [
  ['the root params', { rootParams: { locale: 'nl' } }, 'nl'],
  ['the address, when the root layout lies above the locale segment', { rootParams: {}, implicitTags: { tags: ['_N_T_/layout', '_N_T_/nl/shop'] } }, 'nl'],
  ['nothing, for a value that is not a locale', { rootParams: { locale: 'xx' }, implicitTags: { tags: ['_N_T_/xx/shop'] } }, null],
  ['nothing, on a route without the locale segment', { route: '/nl', implicitTags: { tags: ['_N_T_/nl'] } }, null],
]) {
  test(`the locale of a render comes from ${kind}`, () => assert.equal(inRequest(unit, () => localeOfRequest(settings)), locale))
}

for (const [version, register, manifestOf] of [
  ['16.1 and 16.2', (manifest) => manifest, (registered) => registered],
  ['16.3 and later', (clientReferenceManifest) => ({ page: 'p', clientReferenceManifest }), (registered) => registered.clientReferenceManifest],
]) test(`Next ${version} reads chunk files of the locale being rendered, also for routes registered later`, () => {
  const routes = new Map()
  globalThis[MANIFESTS] = { clientReferenceManifestsPerRoute: routes }
  serveChunksOfLocale(settings)
  const reference = { id: 1, name: '*', chunks: ['/_next/static/chunks/a~locale.js', 7, '/_next/static/chunks/b.js'], async: false }
  const shared = { id: 2, name: '*', chunks: ['/_next/static/chunks/b.js'], async: false }
  const clientReferenceManifest = Object.freeze({
    moduleLoading: { prefix: '' },
    clientModules: Object.freeze({ Shop: Object.freeze(reference), Shared: shared }),
    entryJSFiles: Object.freeze({ page: ['static/chunks/a~locale.js'], layout: ['static/chunks/b~en.js', 'static/chunks/vendors~common-1234567890abcdef.js'] }),
  })
  routes.set('/[locale]/shop', register(clientReferenceManifest))
  const read = () => manifestOf(routes.get('/[locale]/shop'))
  for (const locale of ['en', 'nl', 'en']) {
    inRequest({ rootParams: { locale } }, () => {
      assert.deepEqual(read().clientModules.Shop, { ...reference, chunks: [`/_next/static/chunks/a~${locale}.js`, 7, '/_next/static/chunks/b.js'] })
      assert.equal(read().clientModules.Shared, shared)
      assert.deepEqual(read().entryJSFiles.page, [`static/chunks/a~${locale}.js`])
      assert.deepEqual(read().entryJSFiles.layout, [`static/chunks/b~${locale}.js`, 'static/chunks/vendors~common-1234567890abcdef.js'])
      assert.deepEqual(read().moduleLoading, { prefix: '' })
    })
  }
  assert.deepEqual(read().clientModules.Shop, reference)
  assert.equal(routes.get('/other'), undefined)
})

test('a lazy component preloads the chunk of the bound locale, and the shared manifest stays as built', () => {
  const manifest = Object.freeze({ 5: { id: 5, files: ['static/chunks/a~locale.js', 'static/a.css'] } })
  for (const locale of ['en', 'nl']) {
    const work = { reactLoadableManifest: manifest }
    workAsyncStorage.run(work, () => {
      preloadLazyChunksOf(locale)
      preloadLazyChunksOf(locale)
    })
    assert.deepEqual(work.reactLoadableManifest[5].files, [`static/chunks/a~${locale}.js`, 'static/a.css'])
  }
})
