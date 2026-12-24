import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { staticParams } from '../src/runtime/static-params.js'

const require_ = createRequire(import.meta.url)
const babel = require_('next/dist/compiled/babel/core')
const createDialectTransform = require_('../src/compiler/transform.cjs')
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

const settings = { messages: FIXTURES, locales: ['en', 'nl'], defaultLocale: 'en', localeParam: 'locale' }
const LAYOUT = 'export default function Layout({ children }) { return children }\n'

function compileEntry(source, filename = '/repo/app/[locale]/layout.jsx', presets = []) {
  const plugin = (api) => createDialectTransform(api, { isServer: true, filename, settings })
  const options = { filename, configFile: false, babelrc: false, parserOpts: { plugins: ['jsx'] }, plugins: [plugin, ...presets] }
  return babel.transformSync(source, options).code
}

function evaluateEntry(source) {
  const commonjs = require_.resolve('next/dist/compiled/babel/plugin-transform-modules-commonjs')
  const code = compileEntry(source, undefined, [require_(commonjs)])
  const module = { exports: {} }
  const shared = { rows: async () => [{ locale: 'en' }] }
  const load = (id) => (id === 'next-dialect/internal' ? { staticParams, bindMetadata: (generate) => generate, bindPageMetadata: (generate) => generate } : shared)
  new Function('module', 'exports', 'require', code)(module, module.exports, load)
  return module.exports
}

async function duringExport(locales, run) {
  const { DIALECT_STATIC_EXPORT, DIALECT_LOCALES } = process.env
  Object.assign(process.env, { DIALECT_STATIC_EXPORT: '1', DIALECT_LOCALES: locales.join(',') })
  try {
    return await run()
  } finally {
    Object.assign(process.env, { DIALECT_STATIC_EXPORT: DIALECT_STATIC_EXPORT || '', DIALECT_LOCALES: DIALECT_LOCALES || '' })
  }
}

const EXPORT_FORMS = {
  'function declaration': "export async function generateStaticParams() { return [{ locale: 'en' }] }",
  'const next to another export': "export const generateStaticParams = () => [{ locale: 'en' }], other = 1",
  'local specifier under another name': "const rows = () => [{ locale: 'en' }]\nexport { rows as generateStaticParams }",
  're-export from a module': "export { rows as generateStaticParams } from './params'",
}

for (const [form, source] of Object.entries(EXPORT_FORMS)) {
  test(`an export that leaves out a locale fails and names it: ${form}`, async () => {
    await duringExport(['en', 'nl', 'de'], async () => {
      const entry = evaluateEntry(source + '\n' + LAYOUT)
      await assert.rejects(entry.generateStaticParams({ params: {} }), /\[locale\] segment leaves out nl, de\./)
      if (source.includes('other')) assert.equal(entry.other, 1)
    })
    await duringExport(['en'], async () => {
      assert.deepEqual(await evaluateEntry(source + '\n' + LAYOUT).generateStaticParams({ params: {} }), [{ locale: 'en' }])
    })
  })
}

test('only the layout imports the client provider, so no other entry pulls it into its own chunks', () => {
  const importsProvider = (name) => /from ["']next-dialect\/provider["']/.test(compileEntry(LAYOUT, `/repo/app/[locale]/${name}.jsx`))
  assert.ok(importsProvider('layout'))
  for (const name of ['page', 'template', 'not-found']) assert.ok(!importsProvider(name), name)
})

test('params are checked only for the [locale] segment itself, so a nested route may be partial', () => {
  const source = EXPORT_FORMS['function declaration'] + '\n' + LAYOUT
  for (const file of ['/repo/app/[locale]/page.jsx', '/repo/src/app/(site)/[locale]/layout.jsx']) {
    assert.match(compileEntry(source, file), /\.staticParams\(generateStaticParams, "locale"\)/)
  }
  assert.doesNotMatch(compileEntry(source, '/repo/app/[locale]/blog/[slug]/page.jsx'), /staticParams\(generate/)
  assert.doesNotMatch(compileEntry(LAYOUT), /staticParams/)
})

test('a layout keeps its checked params, its bound metadata and its other exports side by side', async () => {
  const source = "export const generateStaticParams = () => [{ locale: 'en' }], metadata = { title: 'Fixed' }, other = 1\n"
  await duringExport(['en', 'nl'], async () => {
    const entry = evaluateEntry(source + LAYOUT)
    await assert.rejects(entry.generateStaticParams({}), /leaves out nl\./)
    assert.deepEqual(entry.generateMetadata(), { title: 'Fixed' })
    assert.equal(entry.other, 1)
    assert.equal(entry.metadata, undefined)
  })
})

test('outside a static export generateStaticParams is left as the app wrote it', () => {
  const generate = () => [{ locale: 'en' }]
  assert.equal(staticParams(generate, 'locale'), generate)
})

test("rows without the locale, or that are no rows at all, are left to Next's own errors", async () => {
  await duringExport(['en', 'nl'], async () => {
    for (const rows of [[], [{ slug: 'a' }], null, 'rows']) {
      assert.equal(await staticParams(() => rows, 'locale')({}), rows)
    }
  })
})
