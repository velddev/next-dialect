import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import transform from '../src/compiler/transform.cjs'
import { loadResolved } from '../src/compiler/catalog.cjs'
import { replaceTokens } from '../src/compiler/tokens.cjs'
import { analyze } from '../src/compiler/icu.cjs'
import { __icu } from '../src/runtime/format.js'

const require = createRequire(import.meta.url)
const babel = require('next/dist/compiled/babel/core')
const swc = require('next/dist/build/swc')
const settings = {
  messages: fileURLToPath(new URL('./fixtures', import.meta.url)),
  locales: ['en', 'nl'],
  defaultLocale: 'en',
  localeParam: 'locale',
}

function compile(source, isServer = false) {
  return babel.transformSync("import { t } from 'next-dialect'\n" + source, {
    filename: '/app/Compare.jsx',
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ['jsx'] },
    plugins: [(api) => transform(api, { isServer, isProduction: true, settings })],
  }).code
}

test('direct JSX children stay bare literals', () => {
  const code = compile("const node = <p title={ok ? t('plain') : t.locale}>{t('plain')}</p>")
  assert.match(code, /<p title=\{ok \? "[^"]+" : "[^"]+"\}>\{"[^"]+"\}<\/p>/)
})

for (const isServer of [false, true]) {
  test(`minified ${isServer ? 'server' : 'client'} expressions use the resolved values`, async () => {
    const source = compile(`
      function compare() {
        const locale = t.locale
        const text = t('plain')
        let direct, indirect
        switch (t.locale) { case 'en': direct = 1; break; case 'nl': direct = 2 }
        switch (locale) { case 'en': indirect = 1; break; case 'nl': indirect = 2 }
        return {
          comparison: t.locale === 'en',
          constComparison: locale === 'en',
          direct, indirect,
          lookup: ({en: 1, nl: 2})[t.locale],
          constLookup: ({en: 1, nl: 2})[locale],
          message: t('plain') === 'Hello world',
          constMessage: text === 'Hello world',
          truthy: t('plain') ? 1 : 2,
          length: t('plain').length,
          constLength: text.length,
          paramsLength: t('plain', {}).length,
          ordinal: t('ordinal', {place: 2})
        }
      }
      globalThis.result = compare()
    `, isServer)
    await swc.loadBindings()
    const { code } = await swc.minify(source.replace(/^import .*$/gm, ''), {
      compress: { passes: 2 },
      mangle: true,
    })
    for (const locale of settings.locales) {
      const catalog = loadResolved(settings.messages, locale, 'en')
      if (locale === 'nl') catalog.plain = ''
      const { out, errors } = replaceTokens(code, { catalog, locale })
      assert.deepEqual(errors, [])
      const t = Object.assign((key, params) => {
        const { kind, ast, text } = analyze(catalog[key], locale)
        return kind === 'icu' ? __icu(JSON.stringify(ast), params, locale) : text
      }, { locale })
      const context = {
        t,
        __dialect_icu(value, params, language) {
          assert.equal(language, locale)
          return __icu(value, params, language)
        },
      }
      vm.runInNewContext(out, context)
      const en = locale === 'en'
      const index = en ? 1 : 2
      const length = catalog.plain.length
      assert.deepEqual({ ...context.result }, {
        comparison: en,
        constComparison: en,
        direct: index,
        indirect: index,
        lookup: index,
        constLookup: index,
        message: en,
        constMessage: en,
        truthy: en ? 1 : 2,
        length,
        constLength: length,
        paramsLength: length,
        ordinal: en ? '2nd' : '2e',
      })
    }
  })
}
