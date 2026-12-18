import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'fixtures', 'types')
const COMMITTED = path.join(HERE, 'types', 'dialect-messages.d.ts')
const SCRATCH = fs.mkdtempSync(path.join(HERE, '.scratch-types-'))
after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }))

process.env.DIALECT_MESSAGES_PATTERN = '{locale}/messages.json'

const require_ = createRequire(import.meta.url)
const typegen = require_('../src/compiler/types.cjs')
const { loadResolved } = require_('../src/compiler/catalog.cjs')

function signature(message) {
  const { params, tags } = typegen.messageSignature(message)
  return {
    params: Object.fromEntries(
      [...params].map(([name, atoms]) => [name, atoms.map((a) => (a.kind === 'literal' ? a.value : a.kind))])
    ),
    tags,
  }
}

test('static messages have no params and no tags', () => {
  assert.deepEqual(signature('Plain text'), { params: {}, tags: [] })
  assert.deepEqual(signature("Escaped '{braces}' stay text"), { params: {}, tags: [] })
})

test('simple arguments accept strings and numbers', () => {
  assert.deepEqual(signature('{a}, {b}'), { params: { a: ['string', 'number'], b: ['string', 'number'] }, tags: [] })
})

test('number, plural and selectordinal take numbers; date and time take Date or timestamps', () => {
  assert.deepEqual(signature('{n, number, percent}').params, { n: ['number'] })
  assert.deepEqual(signature('{n, plural, one {#} other {#}}').params, { n: ['number'] })
  assert.deepEqual(signature('{n, selectordinal, one {#st} other {#th}}').params, { n: ['number'] })
  assert.deepEqual(signature('{d, date, medium}').params, { d: ['Date', 'number'] })
  assert.deepEqual(signature('{d, time, short}').params, { d: ['Date', 'number'] })
})

test('select is the union of its options, open to strings only with other', () => {
  assert.deepEqual(signature('{s, select, a {A} b {B} other {O}}').params, { s: ['a', 'b', 'string'] })
  assert.deepEqual(signature('{s, select, a {A} b {B}}').params, { s: ['a', 'b'] })
})

test('params nested in plural and select branches and tags are found', () => {
  const sig = signature(
    '{count, plural, =0 {<b>{name}</b> has none} other {{name} has # from {sender, select, me {me} other {them}}}}'
  )
  assert.deepEqual(sig.params, {
    count: ['number'],
    name: ['string', 'number'],
    sender: ['me', 'string'],
  })
  assert.deepEqual(sig.tags, ['b'])
})

test('a param used in several places takes the narrowest type', () => {
  assert.deepEqual(signature('{n} is {n, plural, one {one} other {many}}').params, { n: ['number'] })
  assert.deepEqual(signature('{d, date} {d, number}').params, { d: ['number'] })
  assert.deepEqual(signature('{s, select, a {A} other {O}} {s}').params, { s: ['a', 'string'] })
  assert.deepEqual(signature('{s, select, a {A} b {B}} {s, number}').params, { s: [] })
})

test('declarations list keys with params and tags, and namespaces without leaves', () => {
  const out = typegen.renderDeclarations({
    'home.title': 'Hi',
    'home.cart.items': '{count, plural, one {# item} other {# items}}',
    'plan.current': '{tier, select, pro {Pro} other {Free}}',
    'legal.terms': 'Read the <link>terms</link>, {name}.',
    root: 'Root',
  })
  assert.match(out, /^import 'next-dialect'\n/)
  assert.ok(out.includes(`declare module 'next-dialect' {`))
  assert.ok(out.includes(`"home.title": { params: {}; tags: never };`))
  assert.ok(out.includes(`"home.cart.items": { params: { "count": number }; tags: never };`))
  assert.ok(out.includes(`"plan.current": { params: { "tier": "pro" | (string & {}) }; tags: never };`))
  assert.ok(out.includes(`"legal.terms": { params: { "name": string | number }; tags: "link" };`))
  const namespaces = out.slice(out.indexOf('interface DialectNamespaces'))
  for (const ns of ['home', 'home.cart', 'plan', 'legal']) assert.ok(namespaces.includes(`"${ns}": true;`), ns)
  assert.ok(!namespaces.includes('"root"'))
  assert.ok(!namespaces.includes('"home.title"'))
  assert.ok(!out.includes('next-intl'))
})

test('the next-intl AppConfig augmentation carries literal messages, only when asked', () => {
  const out = typegen.renderDeclarations({ 'a.b': 'Hello, {name}!', c: 'Say "hi"' }, { nextIntlAppConfig: true })
  assert.ok(out.includes(`declare module 'next-intl' {`))
  assert.ok(out.includes('interface AppConfig {'))
  assert.ok(out.includes('"b": "Hello, {name}!";'))
  assert.ok(out.includes('"c": "Say \\"hi\\"";'))
})

test('the committed type-test declarations match the fixture catalog', () => {
  const catalog = loadResolved(FIXTURE, 'en', 'en')
  assert.equal(fs.readFileSync(COMMITTED, 'utf8'), typegen.renderDeclarations(catalog, { nextIntlAppConfig: true }))
})

test('generateTypes writes only when the content changes', () => {
  const output = path.join(SCRATCH, 'nested', 'dialect-messages.d.ts')
  const options = { messagesDir: FIXTURE, defaultLocale: 'en', output, nextIntlAppConfig: false }
  const first = typegen.generateTypes(options)
  assert.equal(first.changed, true)
  assert.equal(first.keys, 10)
  const stamp = new Date(2000, 0, 1)
  fs.utimesSync(output, stamp, stamp)
  assert.equal(typegen.generateTypes(options).changed, false)
  assert.equal(fs.statSync(output).mtime.getTime(), stamp.getTime())
  fs.appendFileSync(output, 'stale')
  assert.equal(typegen.generateTypes(options).changed, true)
  assert.ok(!fs.readFileSync(output, 'utf8').includes('stale'))
  assert.deepEqual(fs.readdirSync(path.dirname(output)), ['dialect-messages.d.ts'])
})

test('withDialect generates the declarations, honours output and types: false', async () => {
  const { withDialect, DIALECT_CONFIG } = await import('../src/config.mjs')
  const output = path.join(SCRATCH, 'from-config.d.ts')
  const cfg = withDialect(
    {},
    {
      locales: ['en', 'nl'],
      messages: FIXTURE,
      messagesPattern: '{locale}/messages.json',
      types: { output },
    }
  )
  assert.ok(fs.readFileSync(output, 'utf8').includes('"home.cart.items"'))
  assert.equal(typegen.resolveTypesOptions(cfg[DIALECT_CONFIG]).output, output)

  const defaultOutput = path.resolve(typegen.DEFAULT_OUTPUT)
  const existedBefore = fs.existsSync(defaultOutput)
  withDialect({}, { locales: ['en'], messages: FIXTURE, messagesPattern: '{locale}/messages.json', types: false })
  assert.equal(fs.existsSync(defaultOutput), existedBefore)
  assert.equal(typegen.resolveTypesOptions({ messages: FIXTURE, defaultLocale: 'en', types: false }), null)
  assert.equal(
    typegen.resolveTypesOptions({ messages: FIXTURE, defaultLocale: 'en' }).output,
    path.resolve(typegen.DEFAULT_OUTPUT)
  )
})

test('dev mode regenerates when the default-locale catalog changes', async () => {
  const messages = path.join(SCRATCH, 'watched')
  fs.mkdirSync(path.join(messages, 'en'), { recursive: true })
  const file = path.join(messages, 'en', 'messages.json')
  fs.writeFileSync(file, JSON.stringify({ a: 'A' }))
  const output = path.join(SCRATCH, 'watched.d.ts')
  typegen.setupTypes({ messages, defaultLocale: 'en', types: { output } }, { watch: true })
  assert.ok(!fs.readFileSync(output, 'utf8').includes('"b"'))
  fs.writeFileSync(file, JSON.stringify({ a: 'A', b: 'Hi {who}' }))
  const deadline = Date.now() + 5000
  while (!fs.readFileSync(output, 'utf8').includes('"b": { params: { "who": string | number }')) {
    assert.ok(Date.now() < deadline, 'declarations were not regenerated')
    await new Promise((r) => setTimeout(r, 25))
  }
})
