import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { withDialect } from 'next-dialect/config'
import { localeHref, t as translate } from 'next-dialect'
import { localeHref as serverHref } from '../src/runtime/t.server.js'
import DialectProvider from '../src/runtime/provider.js'
import { __setClientState } from '../src/runtime/client-state.js'

function configure(localePrefix, localeSource = 'cookie') {
  const { define } = withDialect({}, { locales: ['en', 'nl', 'pt-BR'], localePrefix, localeSource, types: false }).compiler
  for (const [key, value] of Object.entries(define)) process.env[key.slice('process.env.'.length)] = value
}

beforeEach(() => configure('always'))

test('localized paths replace only a complete leading locale and preserve the suffix', () => {
  for (const href of [localeHref, serverHref]) {
    assert.equal(href('/', 'nl'), '/nl')
    assert.equal(href('/?x=1#title', 'nl'), '/nl?x=1#title')
    assert.equal(href('/news/', 'nl'), '/nl/news/')
    assert.equal(href('/nl/news', 'nl'), '/nl/news')
    assert.equal(href('/en?next=/en#nl', 'nl'), '/nl?next=/en#nl')
    assert.equal(href('/nl#top', 'pt-BR'), '/pt-BR#top')
    assert.equal(href('/pt-BR/a%2Fb?x=%23&x=2#top', 'nl'), '/nl/a%2Fb?x=%23&x=2#top')
    assert.equal(href('/PT-br/news?x#top', 'nl'), '/nl/news?x#top')
    assert.equal(href('/english/en', 'nl'), '/nl/english/en')
    assert.equal(href('/shop', 'unknown'), '/shop')
  }
})

test('as-needed keeps an explicit switch to the default visible to the cookie proxy', () => {
  configure('as-needed')
  const links = () => [localeHref('/news'), localeHref('/nl/news?x#y', 'en')].join(' ')
  const render = (locale) => renderToStaticMarkup(createElement(DialectProvider, { locale }, createElement(links)))
  assert.equal(render('en'), '/news /en/news?x#y')
  assert.equal(render('nl'), '/nl/news /en/news?x#y')
  assert.equal(serverHref('/nl', 'en'), '/en')
  for (const href of [localeHref, serverHref]) {
    assert.equal(href('/nl//news///café%2Ftea/?url=https://a.test#//top', 'en'), '/en/news/café%2Ftea/?url=https://a.test#//top')
  }
})

test('as-needed in URL mode omits the default prefix without cookie negotiation', () => {
  configure('as-needed', 'url')
  assert.equal(localeHref('/news', 'en'), '/news')
  assert.equal(localeHref('/en/news', 'en'), '/news')
  assert.equal(localeHref('/nl/news?x#y', 'en'), '/news?x#y')
  assert.equal(localeHref('/nl#top', 'en'), '/#top')
  assert.equal(localeHref('/nl', 'en'), '/')
  assert.equal(localeHref('/en/news', 'nl'), '/nl/news')
  assert.equal(localeHref('/nl/pt-BR/news', 'en'), '/en/pt-BR/news')
  assert.equal(localeHref('/nl//outside.test', 'en'), '/nl//outside.test')
})

test('non-path references and unconfigured paths pass through without needing a bound locale', () => {
  for (const href of ['', 'https://example.org/en', '//example.org', '/\\example.org', 'mailto:a@b', 'tel:123', '#top', '?a', '../path', 'path']) {
    assert.equal(localeHref(href), href)
    assert.equal(serverHref(href), href)
  }
  configure('never')
  assert.equal(localeHref('/news', 'nl'), '/news')
  delete process.env.DIALECT_PATH_LOCALES
  assert.equal(localeHref('/news'), '/news')
})

test('client render and browser read the same bound locale without messages', (t) => {
  const example = () => [translate.locale, localeHref('/news'), localeHref('/en/news', 'nl')].join(' ')
  const render = (locale) => renderToStaticMarkup(createElement(DialectProvider, { locale }, createElement(example)))
  const en = render('en')
  const nl = render('nl')
  assert.equal(en, 'en /en/news /nl/news')
  assert.equal(nl, 'nl /nl/news /nl/news')
  globalThis.window = {}
  t.after(() => delete globalThis.window)
  __setClientState('nl')
  assert.equal(example(), nl)
  __setClientState('en')
  assert.equal(example(), en)
})

test('URL links follow the rendering tree and fall back to the committed locale after interruption', (t) => {
  configure('always', 'url')
  let rendering
  globalThis.window = globalThis.self = { __DIALECT__: { L: () => rendering || 'en' } }
  t.after(() => {
    delete globalThis.window
    delete globalThis.self
  })
  __setClientState('nl')
  rendering = 'nl'
  assert.equal(localeHref('/shop'), '/nl/shop')
  rendering = 'en'
  assert.equal(localeHref('/shop'), '/en/shop')
  rendering = undefined
  assert.equal(localeHref('/shop'), '/en/shop')
  assert.equal(localeHref('/shop', 'nl'), '/nl/shop')
})
