import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import v8 from 'node:v8'
import { fileURLToPath } from 'node:url'
import { register } from 'node:module'
import { scratchParent } from './scratch.mjs'

register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, n) { return n(s === 'next/navigation' ? 'next/navigation.js' : s, c) }`
    )
)

const { bind, bindMetadata, bindPage, bindPageMetadata, notFoundDigest, withBoundLocale } = await import('../src/runtime/internal.server.js')

const { __compiled } = await import('../src/runtime/t.server.js')
const { default: icu } = await import('../src/compiler/icu.cjs')
const { __icu } = await import('../src/runtime/format.js')
const { __icuRich } = await import('../src/runtime/rich.js')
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

test('an unknown locale gives the layout its not-found content even when the page hydrates on the client', () => {
  const missing = createElement('h1', null, 'Niet gevonden')
  const children = createElement('div', { parallelRouterKey: 'children', notFound: missing })
  const params = { lang: 'none.png' }
  const props = { params, children }
  assert.equal(withBoundLocale(props, params, 'lang', 'nl').children, missing)
  assert.equal(props.children, children)
  const known = { params: { lang: 'en' }, children }
  assert.equal(withBoundLocale(known, known.params, 'lang', 'en'), known)
})

test('an unknown locale without a local not-found boundary falls through to the parent', () => {
  const params = { lang: 'none.png' }
  const children = createElement('div', { parallelRouterKey: 'children' })
  assert.throws(() => withBoundLocale({ params, children }, params, 'lang', 'nl'), isNotFound)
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
  assert.equal(compile.mock.callCount(), 1)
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
    const production = __compiled(locale)
    process.env.NODE_ENV = 'development'
    const upFront = __compiled(locale)
    process.env.NODE_ENV = 'production'
    assert.ok(Object.keys(upFront).length)
    for (const [key, entry] of Object.entries(upFront)) assert.deepEqual(production[key], entry, key)
  }
})

function useMessages(t, files) {
  fs.mkdirSync(scratchParent(), { recursive: true })
  const dir = fs.mkdtempSync(path.join(scratchParent(), 'messages-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content))
  }
  Object.assign(process.env, { DIALECT_MESSAGES: dir, DIALECT_DEFAULT: 'xa', DIALECT_LOCALES: '' })
  const read = t.mock.method(fs, 'readFileSync')
  return () => read.mock.calls.map((call) => path.relative(dir, call.arguments[0])).filter((file) => !file.startsWith('..'))
}

test('the default catalog is read once per process, and only when a locale lacks a key', (t) => {
  const reads = useMessages(t, {
    'xa/messages.json': { nested: { both: 'default', onlyDefault: 'from {name}' } },
    'xb/messages.json': { nested: { both: 'b' } },
    'xc/messages.json': { nested: { both: 'c' } },
  })
  process.env.DIALECT_MESSAGES_PATTERN = '{locale}/messages.json'
  bind('xb')
  bind('xc')
  assert.equal(__compiled('xb')['nested.both'], 'b')
  assert.equal(globalThis.__DIALECT_MSGS__.xc['nested.both'], 'c')
  assert.deepEqual(reads(), ['xb/messages.json', 'xc/messages.json'])
  assert.equal(__compiled('xb')['nested.onlyDefault'], 'from {name}')
  assert.equal(globalThis.__DIALECT_MSGS__.xc['nested.onlyDefault'], 'from {name}')
  assert.equal(__compiled('xb').absent, undefined)
  bind('xa')
  assert.equal(__compiled('xa')['nested.both'], 'default')
  assert.deepEqual(reads(), ['xb/messages.json', 'xc/messages.json', 'xa/messages.json'])
})

test('inherited names and symbols are not messages, and messages without ICU syntax skip the parser', (t) => {
  useMessages(t, { 'xa.json': {}, 'xd.json': '{"constructor":"own","__proto__":"hidden","plain":"a > b # c","quoted":"it\'\'s","broken":"Hi {","n":5,"off":null,"list":["x",false]}' })
  const compile = t.mock.method(icu, 'compileMessage')
  const messages = __compiled('xd')
  assert.equal(messages.constructor, 'own')
  assert.equal(messages.plain, 'a > b # c')
  assert.deepEqual([messages.n, messages.off, messages['list.0'], messages['list.1']], ['5', 'null', 'x', 'false'])
  for (const key of ['__proto__', 'toString', 'hasOwnProperty', 'list', 'list.length', Symbol.iterator]) assert.equal(messages[key], undefined)
  assert.equal(compile.mock.callCount(), 0)
  assert.equal(messages.quoted, "it's")
  assert.equal(messages.broken, 'Hi {')
  assert.equal(compile.mock.callCount(), 2)
})

function outcome(run) {
  try {
    return run()
  } catch (error) {
    return { thrown: error.message }
  }
}

test('skipping the parser never changes a message', (t) => {
  const alphabet = ['a', "'", '{', '}', '<', '>', '#', '\ud800']
  const longer = (texts) => texts.flatMap((text) => alphabet.map((char) => text + char))
  const texts = ['']
  for (let last = texts, length = 1; length <= 4; length++) texts.push(...(last = longer(last)))
  useMessages(t, { 'xa.json': {}, 'xg.json': texts })
  const messages = __compiled('xg')
  texts.forEach((text, i) => {
    const parsed = outcome(() => icu.compileMessage(text, 'xg'))
    const expected = parsed.kind === 'icu' ? parsed.ast : parsed.text
    assert.deepEqual(outcome(() => messages[i]), parsed.thrown ? parsed : expected, JSON.stringify(text))
  })
})

const ICU_MESSAGES = {
  plural: '{count, plural, =0 {None} one {# item} other {# items}}',
  offset: '{count, plural, offset:1 =0 {Nobody} =1 {{name}} one {{name} and # other} other {{name} and # others}}',
  selectordinal: '{count, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}',
  select: '{kind, select, cat {Meow} other {Hello {name}}}',
  nested: '{kind, select, cat {{count, plural, one {# cat of <b>{name}</b>} other {# cats}}} other {{when, date, short}}}',
  rich: 'Read <link>the <b>{name}</b> terms</link> now<br></br>',
  number: '{count, number}',
  percent: '{count, number, percent}',
  numberSkeleton: '{count, number, ::currency/EUR .00}',
  scaledSkeleton: '{count, number, ::percent scale/100}',
  date: '{when, date}',
  dateSkeleton: '{when, date, ::yyyyMMMdd}',
  time: '{when, time, short}',
  timeSkeleton: '{when, time, ::Hmm}',
  quoted: "It''s '{literal}' for {count, plural, one {'#' #} other {'{'#'}'}}",
}

const isObject = (value) => value !== null && typeof value === 'object'

function withoutUndefined(value) {
  if (Array.isArray(value)) return value.map(withoutUndefined)
  if (!isObject(value)) return value
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (v === undefined ? [] : [[k, withoutUndefined(v)]])))
}

const objectsWithin = (value) => (isObject(value) ? [value, ...Object.values(value).flatMap(objectsWithin)] : [])

function isCompactCheck() {
  v8.setFlagsFromString('--allow-natives-syntax')
  const check = new Function('object', 'return %HasFastProperties(object)')
  v8.setFlagsFromString('--no-allow-natives-syntax')
  const emptied = { a: 1, b: 2 }
  delete emptied.a
  assert.deepEqual([check({ a: 1 }), check(emptied)], [true, false])
  return check
}

for (const { timeZone, locales } of [{ locales: ['ar', 'de'] }, { timeZone: 'Asia/Tokyo', locales: ['ar-EG', 'de-AT'] }]) {
  test(`every kind of ICU message is kept compact and formats as compiled, with ${timeZone || 'no'} time zone`, (t) => {
    if (timeZone) process.env.DIALECT_TIME_ZONE = timeZone
    t.after(() => delete process.env.DIALECT_TIME_ZONE)
    useMessages(t, { 'xa.json': {}, ...Object.fromEntries(locales.map((locale) => [`${locale}.json`, ICU_MESSAGES])) })
    const isCompact = isCompactCheck()
    const rich = { link: (kids) => ['link', kids], b: (kids) => ['b', kids], br: () => 'br' }
    for (const locale of locales) {
      const messages = __compiled(locale)
      for (const [key, message] of Object.entries(ICU_MESSAGES)) {
        const { ast, ...compiled } = icu.compileMessage(message, locale)
        assert.equal(compiled.kind, 'icu', key)
        assert.deepEqual(messages[key], withoutUndefined(ast), key)
        assert.deepEqual(objectsWithin(messages[key]).filter((object) => !isCompact(object)), [], key)
        for (const count of [0, 1, 2, 3, 11, 0.5]) {
          for (const kind of ['cat', 'dog']) {
            const params = { count, kind, name: 'Ada', when: Date.UTC(2026, 0, 2, 20, 4) }
            assert.equal(__icu(messages[key], params, locale), __icu(ast, params, locale), key)
            assert.deepEqual(__icuRich(messages[key], { ...params, ...rich }, locale), __icuRich(ast, { ...params, ...rich }, locale), key)
          }
        }
      }
    }
  })
}

const BUILT_IN_NAMES = ['constructor', 'toString', '__proto__']

for (const [i, name] of BUILT_IN_NAMES.entries()) {
  test(`select given "${name}" picks other, unless the message declares that option`, (t) => {
    const undeclared = '{kind, select, a {A} other {Other}}'
    const declared = `{kind, select, a {A} ${name} {Declared} other {Other}}`
    const ordinal = '{kind, selectordinal, one {#st} other {Other}}'
    const locale = `xs-${i}`
    useMessages(t, { 'xa.json': {}, [`${locale}.json`]: { undeclared, declared, ordinal } })
    const onServer = __compiled(locale)
    const text = (entry, kind) => {
      const plain = __icu(entry, { kind }, 'en')
      assert.deepEqual([__icuRich(entry, { kind }, 'en').props.children].flat().join(''), plain)
      return plain
    }
    for (const compiled of [(key, message) => JSON.stringify(icu.analyze(message, 'en').ast), (key) => onServer[key]]) {
      assert.equal(text(compiled('undeclared', undeclared), name), 'Other')
      assert.equal(text(compiled('undeclared', undeclared), 'a'), 'A')
      assert.equal(text(compiled('declared', declared), name), 'Declared')
      assert.equal(text(compiled('declared', declared), 'b'), 'Other')
      assert.equal(text(compiled('ordinal', ordinal), name), 'Other')
    }
  })
}

function textsInMemoryEndingWith(marker) {
  const file = path.join(process.env.DIALECT_MESSAGES, 'memory.heapsnapshot')
  v8.writeHeapSnapshot(file)
  const { snapshot, nodes, strings } = JSON.parse(fs.readFileSync(file, 'utf8'))
  const { node_fields: fields, node_types: types } = snapshot.meta
  const [type, name] = [fields.indexOf('type'), fields.indexOf('name')]
  const found = []
  for (let node = 0; node < nodes.length; node += fields.length) {
    const text = strings[nodes[node + name]]
    if (types[0][nodes[node + type]].includes('string') && text !== marker && text.endsWith(marker)) found.push(text)
  }
  return found
}

test('a message with only simple parameters is kept in memory once, unless unquoting changes its text', (t) => {
  const marker = ['only', 'once', process.pid].join('~')
  const write = (file, content) => fs.writeFileSync(path.join(process.env.DIALECT_MESSAGES, file), JSON.stringify(content))
  useMessages(t, { 'xa.json': {} })
  write('xh.json', { greeting: `Hello {name}, ${marker}`, quoted: `It''s {name}, ${marker}` })
  const messages = __compiled('xh')
  assert.ok(messages.greeting.startsWith('Hello {name}, '))
  assert.ok(messages.quoted.startsWith("It's {name}, "))
  assert.deepEqual(textsInMemoryEndingWith(marker).sort(), [`Hello {name}, ${marker}`, `It''s {name}, ${marker}`, `It's {name}, ${marker}`].sort())
})

test("a locale's own missing or invalid file fails when it is bound, and again on the next request", (t) => {
  useMessages(t, { 'xa.json': {}, 'xe.json': '{ "a": ' })
  for (let request = 0; request < 2; request++) {
    assert.throws(() => bind('xe'), SyntaxError)
    assert.throws(() => bind('xf'), { code: 'ENOENT' })
  }
})
