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

const { bind, bindMetadata, bindPage } = await import('../src/runtime/internal.server.js')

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
  assert.equal(result.props, props)
  assert.equal(result.received, parent)
})

test('a cached metadata function reaches Next unwrapped', () => {
  const cached = Object.assign(async () => ({}), { $$typeof: Symbol.for('react.server.reference') })
  assert.equal(bindMetadata(cached, 'lang'), cached)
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
