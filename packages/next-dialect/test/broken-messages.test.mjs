import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import broken from '../src/compiler/broken-messages.cjs'
import { __compiled } from '../src/runtime/t.server.js'
import { scratchParent } from './scratch.mjs'

const SCRATCH = scratchParent()

function catalogs(t, byLocale) {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const messages = fs.mkdtempSync(path.join(SCRATCH, 'icu-'))
  t.after(() => fs.rmSync(messages, { recursive: true, force: true }))
  const save = (locale, catalog) => fs.writeFileSync(path.join(messages, `${locale}.json`), JSON.stringify(catalog))
  for (const [locale, catalog] of Object.entries(byLocale)) save(locale, catalog)
  return { messages, save, locales: Object.keys(byLocale) }
}

const reported = (settings) => [...(broken.describeBrokenMessages(settings) || '').matchAll(/\((\w+)\) "([^"]+)"/g)].map(([, locale, key]) => `${locale} ${key}`)

const VALID = [
  "It''s '{'",
  "'{two words}'",
  "'<'br>",
  'a } b',
  'a < b',
  'I <3 it',
  '{n, plural, one {#}}',
  '{day, date, ::yyyyMMMdd}',
  '<b>{name}</b>',
]
const PLAIN_TEXT = ['Press <Enter>', 'One<br>two', 'Save & close</script>', '<a href="/terms">terms</a>', "It's <this> & that"]
const BROKEN = {
  '{count, plural, one {# appel} other {# appels}': /"\{" has no matching "\}" at character 1/,
  'Hi {two words}': /"\{" is not followed by an argument name at character 4/,
  'Hi {{name}}': /"\{" is not followed by an argument name/,
  '{}': /names no argument/,
  '{n, plurals, other {#}}': /invalid argument type at character 5/,
  '{n, plural, other {a} other {b}}': /duplicate plural argument selector/,
  '{day, date, ::YYYY}': /patterns are not supported, use `y`/,
  'Read the <link>terms, {name}': /a tag is never closed at character 10 in/,
  '<a{': /a tag is malformed at character 1, and a "\{" has no matching "\}" at character 3 in/,
  'Hi </{}': /closing tag does not match an opening tag at character 4, and "\{\}" names no argument at character 6 in/,
}

test('valid ICU, quoting included, and text with unpaired tags are not reported', (t) => {
  const settings = catalogs(t, { en: { valid: VALID, text: PLAIN_TEXT } })
  assert.equal(broken.describeBrokenMessages(settings), null)
})

for (const [message, problem] of Object.entries(BROKEN)) {
  test(`reported: ${message}`, (t) => {
    const settings = catalogs(t, { en: { message } })
    assert.match(broken.describeBrokenMessages(settings), problem)
    assert.throws(() => broken.assertNoBrokenMessages(settings), problem)
  })
}

test('a malformed tag with a broken argument is listed with its file and key beside the other broken messages', (t) => {
  const settings = catalogs(t, { en: { tag: 'Hi <a{', bye: 'Bye {', fine: 'Hi' } })
  assert.deepEqual(reported(settings), ['en tag', 'en bye'])
  assert.throws(() => broken.assertNoBrokenMessages(settings), /en\.json \(en\) "tag": a tag is malformed at character 4, and a "\{" has no matching "\}" at character 6 in "Hi <a\{"/)
})

for (const environment of ['production', 'development']) {
  test(`${environment} renders the source of a malformed tag with a broken argument, like any broken message`, (t) => {
    const { messages } = catalogs(t, { en: { tag: 'Hi <a{', bye: 'Bye {' } })
    const previous = { ...process.env }
    t.after(() => (process.env = previous))
    Object.assign(process.env, { NODE_ENV: environment, DIALECT_MESSAGES: messages, DIALECT_DEFAULT: 'en' })
    delete process.env.DIALECT_MESSAGES_PATTERN
    t.mock.method(console, 'error', () => {})
    const locale = `en-${environment}`
    fs.copyFileSync(path.join(messages, 'en.json'), path.join(messages, `${locale}.json`))
    const compiled = __compiled(locale)
    assert.equal(compiled.tag, 'Hi <a{')
    assert.equal(compiled.bye, 'Bye {')
    assert.equal(compiled.absent, undefined)
  })
}

test('a quoted brace beside a tag fault is not named as a second fault', (t) => {
  const settings = catalogs(t, { en: { terms: "Set '<{' {name}</b>" } })
  assert.match(broken.describeBrokenMessages(settings), /"terms": a closing tag does not match an opening tag at character 16 in/)
})

test('an unpaired tag is broken where another locale has the message as rich text', (t) => {
  const settings = catalogs(t, {
    en: { terms: 'Read the <link>terms</link>', keyboard: 'Press <Enter>' },
    nl: { terms: 'Lees de <link>voorwaarden', keyboard: 'Druk op <Enter>' },
  })
  assert.deepEqual(reported(settings), ['nl terms'])
})

test('a broken message counts once, in the file that holds it, not in the locales that fall back to it', (t) => {
  const settings = catalogs(t, { en: { bye: 'Bye {' }, nl: {}, de: {} })
  assert.deepEqual(reported(settings), ['en bye'])
})

test('development reports broken messages when a catalog changes, and still renders', (t) => {
  const { messages, save } = catalogs(t, { en: { bye: 'Bye' }, nl: { bye: 'Dag {' } })
  const previous = { ...process.env }
  t.after(() => (process.env = previous))
  Object.assign(process.env, { NODE_ENV: 'development', DIALECT_MESSAGES: messages, DIALECT_DEFAULT: 'en' })
  delete process.env.DIALECT_MESSAGES_PATTERN
  const logged = t.mock.method(console, 'error', () => {})
  let edits = 0
  const edit = (catalog) => {
    save('nl', catalog)
    fs.utimesSync(path.join(messages, 'nl.json'), ++edits, edits)
  }
  const lines = () => logged.mock.calls.map((call) => call.arguments[0])

  assert.equal(__compiled('nl').bye, 'Dag {')
  __compiled('nl')
  assert.equal(lines().length, 1)
  assert.match(lines()[0], /nl\.json \(nl\) "bye"/)
  edit({ bye: 'Dag {', hi: 'Hoi' })
  assert.equal(__compiled('nl').hi, 'Hoi')
  assert.equal(lines().length, 1)
  edit({ bye: 'Dag' })
  assert.equal(__compiled('nl').bye, 'Dag')
  edit({ bye: 'Dag {' })
  __compiled('nl')
  assert.equal(lines().length, 2)
})

test('development reloads a replacement fallback catalog with the same modification time', (t) => {
  const { messages, save } = catalogs(t, { en: { bye: 'Bye' }, nl: {} })
  const previous = { ...process.env }
  t.after(() => (process.env = previous))
  Object.assign(process.env, { NODE_ENV: 'development', DIALECT_MESSAGES: messages, DIALECT_DEFAULT: 'en' })
  delete process.env.DIALECT_MESSAGES_PATTERN
  const file = path.join(messages, 'en.json')
  fs.utimesSync(file, 1, 1)
  assert.equal(__compiled('nl').bye, 'Bye')
  save('replacement', { bye: 'Cya' })
  const replacement = path.join(messages, 'replacement.json')
  fs.utimesSync(replacement, 1, 1)
  fs.renameSync(replacement, file)
  assert.equal(__compiled('nl').bye, 'Cya')
})

test('development names the invalid JSON catalog and recovers after repair', (t) => {
  const { messages, save } = catalogs(t, { en: {}, nl: {} })
  const previous = { ...process.env }
  t.after(() => (process.env = previous))
  Object.assign(process.env, { NODE_ENV: 'development', DIALECT_MESSAGES: messages, DIALECT_DEFAULT: 'en' })
  delete process.env.DIALECT_MESSAGES_PATTERN
  const file = path.join(messages, 'nl.json')
  fs.writeFileSync(file, '{')
  assert.throws(() => __compiled('nl'), (error) => error instanceof SyntaxError && error.message.includes(file))
  save('nl', { bye: 'Dag' })
  assert.equal(__compiled('nl').bye, 'Dag')
})
