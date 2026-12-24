import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { register } from 'node:module'

register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, n) { return n(s === 'next/navigation' ? 'next/navigation.js' : s, c) }`
    )
)

const { bind, bindMetadata, bindPage, bindPageMetadata, notFoundDigest, withBoundLocale } = await import('../src/runtime/internal.server.js')

const { __compiled } = await import('../src/runtime/t.server.js')
const { default: icu } = await import('../src/compiler/icu.cjs')
const { default: DialectProvider } = await import('../src/runtime/provider.js')
const { t: clientT } = await import('../src/runtime/t.client.js')
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')

beforeEach(() => {
  Object.assign(process.env, {
    DIALECT_MESSAGES: path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures'),
    DIALECT_MESSAGES_PATTERN: '{locale}.json',
    DIALECT_DEFAULT: 'nl',
    DIALECT_LOCALES: 'en,nl',
    DIALECT_PARAM: 'lang',
    NODE_ENV: 'production',
  })
  delete process.env.NEXT_PHASE
})

const isNotFound = (error) => error.digest === 'NEXT_HTTP_ERROR_FALLBACK;404'

test('an unknown segment binds the default locale in a layout and is a 404 in a page', () => {
  assert.equal(bind('none.png'), 'nl')
  assert.throws(() => bindPage('none.png'), isNotFound)
  assert.equal(bind('en'), 'en')
  assert.equal(bindPage('en'), 'en')
})

test('metadata of an unknown segment is still generated, so a not-found page keeps its head tags', async () => {
  const parent = Promise.resolve({})
  const generate = bindMetadata(async (props, received) => ({ props, received }), 'lang')
  const props = { params: Promise.resolve({ lang: 'none.png' }) }
  const result = await generate(props, parent)
  assert.deepEqual(await result.props.params, { lang: 'nl' })
  assert.equal(result.received, parent)
  const known = { params: Promise.resolve({ lang: 'en' }) }
  assert.equal((await generate(known, parent)).props, known)
})

test('metadata of a page under an unknown segment is a 404, so Next resolves the not-found metadata for hydration too', async () => {
  const generated = []
  const generate = bindPageMetadata(async (props) => generated.push(props), 'lang')
  await assert.rejects(generate({ params: Promise.resolve({ lang: 'none.png' }) }), isNotFound)
  assert.deepEqual(generated, [])
  const known = { params: Promise.resolve({ lang: 'en' }) }
  await generate(known)
  assert.deepEqual(generated, [known])
})

test('a layout of an unknown segment receives the bound locale, so its own locale check passes', async () => {
  const params = { lang: 'none.png', slug: 'a' }
  const props = { params: Promise.resolve(params), children: 'page' }
  const bound = withBoundLocale(props, params, 'lang', 'nl')
  assert.equal(bound.children, 'page')
  assert.deepEqual(await bound.params, { lang: 'nl', slug: 'a' })
  assert.deepEqual(withBoundLocale({ params }, params, 'lang', 'nl').params, { lang: 'nl', slug: 'a' })
  assert.equal(withBoundLocale(props, { lang: 'nl' }, 'lang', 'nl'), props)
})

test('the server render of an unknown segment fails with the 404 digest before anything streams', () => {
  const digest = notFoundDigest('none.png', 'nl')
  assert.throws(() => DialectProvider({ locale: 'nl', notFoundDigest: digest }), isNotFound)
  assert.equal(notFoundDigest('en', 'en'), undefined)
  assert.ok(DialectProvider({ locale: 'en' }))
})

test('a localeParam naming a segment below the real locale segment is an error in production', () => {
  assert.throws(
    () => bindPage('my-post', { locale: 'en', lang: 'my-post' }),
    /Unknown locale "my-post" from the \[lang\] segment, while \[locale\] above it holds "en".*localeParam/
  )
  assert.throws(() => bindPage('none.png', { lang: 'none.png', slug: 'en' }), isNotFound)
})

test('a cached metadata function reaches Next unwrapped', () => {
  const cached = Object.assign(async () => ({}), { $$typeof: Symbol.for('react.server.reference') })
  assert.equal(bindMetadata(cached, 'lang'), cached)
})

test('cached metadata of a page stays a cached function for Next, and is a 404 under an unknown segment', async () => {
  const calls = []
  const cached = Object.assign(async (...args) => calls.push(args), { $$typeof: Symbol.for('react.server.reference'), $$id: 'id' })
  const bound = bindPageMetadata(cached, 'lang')
  assert.deepEqual([bound.$$typeof, bound.$$id], [cached.$$typeof, 'id'])
  await assert.rejects(bound.bind(null, { params: Promise.resolve({ lang: 'none.png' }) })(), isNotFound)
  assert.deepEqual(calls, [])
  const known = { params: Promise.resolve({ lang: 'en' }) }
  await bound.bind(null, known)()
  assert.deepEqual(calls, [[known]])
})

test('a missing param names the segment and the settings to check', () => {
  assert.throws(() => bind(undefined), /no \[lang\] segment.*localeParam/)
})

test('prerendering an unknown locale fails the build with the value and the segment', () => {
  process.env.NEXT_PHASE = 'phase-production-build'
  assert.throws(() => bindPage('my-post'), /Unknown locale "my-post" from the \[lang\] segment.*localeParam/)
})

test('development explains each unknown segment once', (t) => {
  process.env.NODE_ENV = 'development'
  const warn = t.mock.method(console, 'warn', () => {})
  bind('dev.png')
  bind('dev.png')
  assert.equal(warn.mock.callCount(), 1)
  assert.match(warn.mock.calls[0].arguments[0], /"dev\.png" from the \[lang\] segment.*localeParam/)
})

test('binding a locale compiles no message, and each message compiles once, on its first use in either server render', (t) => {
  const compile = t.mock.method(icu, 'compileMessage')
  const keptForever = t.mock.method(icu, 'analyze')
  bind('en')
  assert.equal(compile.mock.callCount(), 0)
  const forClientComponents = globalThis.__DIALECT_MSGS__.en
  assert.ok(Array.isArray(__compiled('en').plural))
  assert.equal(forClientComponents.plural, __compiled('en').plural)
  assert.equal(forClientComponents.plain, 'Hello world')
  assert.equal(__compiled('en').plain, 'Hello world')
  assert.equal(__compiled('en').absent, undefined)
  assert.equal(__compiled('en').toString, undefined)
  assert.equal(compile.mock.callCount(), 2)
  assert.equal(keptForever.mock.callCount(), 0)
})

test('t in a client component reads the locale of the provider around it while the server renders', () => {
  const Greeting = () => `${clientT.locale}: ${clientT('plain')}`
  const render = (locale) => {
    bind(locale)
    return renderToStaticMarkup(createElement(DialectProvider, { locale }, createElement(Greeting)))
  }
  assert.equal(render('en'), 'en: Hello world')
  assert.equal(render('nl'), 'nl: Hallo wereld')
  assert.throws(() => renderToStaticMarkup(createElement(Greeting)), /outside a locale-bound tree/)
})

test('messages compiled on first use equal the whole catalog development compiles', () => {
  for (const locale of ['en', 'nl']) {
    const onFirstUse = { ...__compiled(locale) }
    process.env.NODE_ENV = 'development'
    const upFront = __compiled(locale)
    process.env.NODE_ENV = 'production'
    assert.ok(Object.keys(upFront).length)
    assert.deepEqual(onFirstUse, upFront)
  }
})
