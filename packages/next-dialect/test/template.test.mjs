import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./template-render.mjs', import.meta.url))
const { status, stdout, stderr } = spawnSync(process.execPath, ['--conditions=react-server', script], { encoding: 'utf8' })
assert.equal(status, 0, stderr)
const { navigations, prefetches, dynamicWithPrefix, builtInKeysIn, reportedKeys, unbound, waits } = JSON.parse(stdout)
const TEXT = ['template: Hello world', 'template: Hallo wereld']

test('templates that render before the page of the same request wait for its locale, per request', () => {
  assert.deepEqual(navigations, TEXT.map((text) => ({ shown: [text, text], errors: [] })))
})

test('a template rendered without any layout or page gets the locale from the layout metadata', () => {
  assert.deepEqual(prefetches, TEXT.map((text) => ({ shown: [text], errors: [] })))
})

test('t.dynamic on the server treats a key outside its prefix as missing, and reports it', () => {
  assert.deepEqual(dynamicWithPrefix, { shown: ['template: Hallo wereld|Hallo wereld|plain'], errors: [] })
  assert.equal(reportedKeys.length, 1)
  assert.match(reportedKeys[0], /MISSING_MESSAGE.*"plain".*"nl"/)
})

test('t.dynamic on the server reports keys named like built-in object properties as missing', () => {
  const expected = { shown: ['template: |constructor|toString|__proto__'], errors: [], reported: 3 }
  assert.deepEqual(builtInKeysIn, { production: expected, development: expected })
})

test('a template that no locale can reach fails with the clear error after a bounded wait', () => {
  assert.equal(waits.length, 1)
  assert.equal(unbound.shown, null)
  assert.equal(unbound.errors.length, 1)
  assert.match(unbound.errors[0], /t used before a locale was bound.*\[locale\] segment.*localeParam/)
})
