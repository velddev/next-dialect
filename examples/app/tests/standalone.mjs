import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { moveStandalone, startStandalone } from '../../shared/standalone.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TITLES = {
  en: { '': 'Ship every locale as its own bundle', '/dynamic': 'Rendered per request' },
  nl: { '': 'Lever elke taal als zijn eigen bundel', '/dynamic': 'Per verzoek gerenderd' },
}
const GREETINGS = { en: 'Hello, {name}!', nl: 'Hallo, {name}!' }
const CHUNK_SRC = /<script src="(\/_next\/static\/[^"]+\.js)"/g

const OPENS = { en: /Opens January 1, 2026 at 1:00\sAM/, nl: /Opent op 1 januari 2026 om 01:00/ }

const standalone = moveStandalone(root)
const catalogFile = path.join(standalone.app, '.dialect', 'flat-messages', 'nl.json')
const failures = []

async function test(name, run) {
  try {
    await run()
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push(name)
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

async function withServer(name, run) {
  const server = await startStandalone({ name, standalone, readyPath: '/en' })
  try {
    await run((urlPath, headers = {}) => fetch(server.url + urlPath, { headers, redirect: 'manual' }))
  } finally {
    await server.stop()
  }
}

async function chunksOf(get, page, locale) {
  const html = await (await get(page)).text()
  const bodies = []
  for (const [, src] of html.matchAll(CHUNK_SRC)) {
    const response = await get(src, { cookie: `DIALECT_LOCALE=${locale}` })
    assert.equal(response.status, 200, src)
    bodies.push(await response.text())
  }
  return bodies.join('\n')
}

console.log('cookie mode through createDialectProxy, .next-standalone/standalone moved out of the repository')
try {
  await withServer('moved standalone, cookie mode', async (get) => {
    for (const [locale, pages] of Object.entries(TITLES)) {
      for (const [page, title] of Object.entries(pages)) {
        await test(`/${locale}${page} answers in ${locale} with chunks in ${locale}`, async () => {
          const response = await get(`/${locale}${page}`)
          assert.equal(response.status, 200)
          assert.match(response.headers.get('set-cookie') || '', new RegExp(`DIALECT_LOCALE=${locale}`))
          const html = await response.text()
          assert.ok(html.includes(title), title)
          assert.match(html, OPENS[locale], 'date outside the configured time zone')
          const chunks = await chunksOf(get, `/${locale}${page}`, locale)
          assert.ok(chunks.includes(GREETINGS[locale]), GREETINGS[locale])
          assert.doesNotMatch(chunks, /(\\u0001|\\x01|\u0001)home\.greeting/)
        })
      }
    }
    await test('/ negotiates the locale from Accept-Language', async () => {
      const response = await get('/', { 'accept-language': 'nl' })
      assert.equal(response.status, 307)
      assert.match(response.headers.get('location'), /\/nl$/)
    })
  })

  fs.writeFileSync(catalogFile, fs.readFileSync(catalogFile, 'utf8').replace(TITLES.nl['/dynamic'], 'Uit de verplaatste map').replace('Hallo, {name}!', 'Dag, {name}!'))
  await withServer('moved standalone with an edited catalog', async (get) => {
    await test('the page and the proxy read the catalog of the moved folder', async () => {
      assert.ok((await (await get('/nl/dynamic')).text()).includes('Uit de verplaatste map'))
      assert.ok((await chunksOf(get, '/nl/dynamic', 'nl')).includes('Dag, {name}!'))
    })
  })
} finally {
  standalone.remove()
}
process.exit(failures.length ? 1 : 0)
