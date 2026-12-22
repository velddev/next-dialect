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
const TABLE_SRC = /<script src="([^"]*\/dialect\/[^"]+)"/g

const NOT_FOUND = {
  '/none.png': 'There is nothing at this address.',
  '/en/nope': 'There is nothing at this address.',
  '/nl/nope': 'Op dit adres staat niets.',
}

const OPENS = { en: /Opens January 1, 2026 at 1:00\sAM/, nl: /Opent op 1 januari 2026 om 01:00/ }

const standalone = moveStandalone(root)
const manifestFile = path.join(standalone.distDir, 'dialect-url-locale.json')
const catalogFile = path.join(standalone.app, '..', 'app', 'messages', 'nl', 'messages.json')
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
    await run((urlPath) => fetch(server.url + urlPath))
  } finally {
    await server.stop()
  }
}

console.log('url mode, .next-standalone/standalone moved out of the repository')
try {
  await withServer('moved standalone, url mode', async (get) => {
    for (const [locale, pages] of Object.entries(TITLES)) {
      for (const [page, title] of Object.entries(pages)) {
        await test(`/${locale}${page} answers in ${locale}, and every table it names is served`, async () => {
          const response = await get(`/${locale}${page}`)
          const html = await response.text()
          assert.equal(response.status, 200)
          assert.equal(response.headers.get('content-language'), locale)
          assert.ok(html.includes(title), title)
          assert.match(html, OPENS[locale], 'date outside the configured time zone')
          const tables = [...html.matchAll(TABLE_SRC)].map(([, src]) => src)
          assert.ok(tables.length > 0, 'no table script')
          for (const src of tables) {
            assert.ok(src.includes(`/dialect/${locale}.`), src)
            assert.equal((await get(src)).status, 200, src)
          }
        })
      }
    }
    for (const [url, text] of Object.entries(NOT_FOUND)) {
      await test(`${url} is a 404 with the not-found text of the app`, async () => {
        const response = await get(url)
        assert.equal(response.status, 404)
        assert.ok((await response.text()).includes(text), text)
      })
    }
  })

  const manifest = fs.readFileSync(manifestFile, 'utf8')
  fs.writeFileSync(manifestFile, manifest.replaceAll('/dialect/nl.', '/dialect/nl.moved-'))
  fs.writeFileSync(catalogFile, fs.readFileSync(catalogFile, 'utf8').replace(TITLES.nl['/dynamic'], 'Uit de verplaatste map'))
  await withServer('moved standalone with edited files', async (get) => {
    await test('a page rendered at runtime reads the catalog and the manifest of the moved folder', async () => {
      const html = await (await get('/nl/dynamic')).text()
      assert.ok(html.includes('Uit de verplaatste map'))
      assert.match(html, /\/dialect\/nl\.moved-/)
    })
  })
} finally {
  standalone.remove()
}
process.exit(failures.length ? 1 : 0)
