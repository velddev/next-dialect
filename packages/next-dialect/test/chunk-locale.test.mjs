import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const CHUNK = '/_next/static/chunks/a.js?dpl=1'
const replaced = ['self', 'document', 'performance', 'location'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
afterEach(() => {
  for (const [name, descriptor] of replaced) {
    delete globalThis[name]
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
  }
})

const chunkScript = (src) =>
  Object.assign(new EventTarget(), {
    src,
    nonce: 'n1',
    crossOrigin: null,
    getAttribute(name) {
      return this[name]
    },
    setAttribute(name, value) {
      this[name] = value
    },
  })

let documents = 0
async function openDocument({ navigation = 'navigate', loaded = [] } = {}) {
  const reloads = []
  const requested = []
  const browser = {
    self: { __DIALECT__: loaded },
    performance: { getEntriesByType: () => [{ type: navigation }] },
    location: { reload: () => reloads.push(navigation) },
    document: {
      currentScript: null,
      createElement: () => Object.assign(chunkScript(''), { remove() {} }),
      head: { append: (script) => requested.push(script) },
    },
  }
  for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  const { useChunkLocale } = await import(`../src/runtime/use-chunk-locale.js?document=${documents++}`)
  const Provider = ({ locale }) => (useChunkLocale(locale), 'hydrated')
  return {
    reloads,
    requested,
    hydrate: (locale) => renderToStaticMarkup(createElement(Provider, { locale })),
    runChunk(locale, script = chunkScript(CHUNK)) {
      document.currentScript = script
      const isAccepted = Boolean(self.__DIALECT__.push(locale))
      document.currentScript = null
      return { isAccepted, script }
    },
  }
}

test('a document restored from history with chunks of another locale reloads instead of hydrating', async () => {
  const page = await openDocument({ navigation: 'back_forward', loaded: ['en', 'nl'] })
  for (const attempt of ['first', 'retried']) assert.throws(() => page.hydrate('en'), /suspended/, attempt)
  assert.deepEqual(page.reloads, ['back_forward'])
})

test('a document whose chunks match hydrates, and one already reloaded never reloads again', async () => {
  for (const state of [{ navigation: 'back_forward', loaded: ['en'] }, { navigation: 'reload', loaded: ['nl'] }]) {
    const page = await openDocument(state)
    assert.equal(page.hydrate('en'), 'hydrated')
    assert.deepEqual(page.reloads, [])
  }
})

test('a later chunk of another locale is refused and requested again for the locale of the document', async () => {
  const page = await openDocument()
  page.hydrate('en')
  assert.equal(page.runChunk('en').isAccepted, true)
  const { isAccepted, script } = page.runChunk('nl')
  assert.equal(isAccepted, false)
  const [again] = page.requested
  assert.equal(again.src, CHUNK + '&dialect=en')
  assert.equal(again.nonce, 'n1')

  const seen = []
  for (const type of ['load', 'error']) script.addEventListener(type, () => seen.push(type))
  script.dispatchEvent(new Event('load'))
  assert.deepEqual(seen, [], 'the bundler must not see the refused chunk as loaded')
  again.onerror()
  assert.deepEqual(seen, ['error'])
})

test('the chunk requested again registers under the URL the bundler waits for, and cannot start a loop', async () => {
  for (const answered of ['en', 'nl']) {
    const page = await openDocument()
    page.hydrate('en')
    page.runChunk('nl')
    const [again] = page.requested
    assert.equal(page.runChunk(answered, again).isAccepted, true, answered)
    assert.equal(again.getAttribute('src'), CHUNK)
    assert.equal(page.requested.length, 1)
  }
})
