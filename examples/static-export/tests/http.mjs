import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chunkPathsIn, runtimePartsIn } from '../../shared/client-runtime.mjs'
import { root, ROOT_404_SITES, serveSite, SITES } from './sites.mjs'

const { hasTokens } = createRequire(import.meta.url)('../../../packages/next-dialect/src/compiler/tokens.cjs')
const LOCALES = ['en', 'nl']
const DEFAULT_LOCALE = 'en'
const PAGES = ['', '/shop']
const TEXT = {
  en: { home: 'Hello, {name}!', lazy: 'Lazily loaded', shop: 'Shop counter', title: 'Ship every locale', notFound: 'Page not found' },
  nl: { home: 'Hallo, {name}!', lazy: 'Lazy geladen', shop: 'Winkeltoonbank', title: 'Lever elke taal', notFound: 'Pagina niet gevonden' },
}
const ASSET_URL = /[^"'\\\s(]*\/_next\/static\/[^"'\\?\s)]+\.(?:js|css)/g
const CHUNK_PATH = /static\/chunks\/[^"'\\?\s)]+\.(?:js|css)/g

function walk(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
}

function assertNotFoundPage(html, locale) {
  assert.deepEqual(html.match(/<html[^>]*>/g), [`<html lang="${locale}">`])
  assert.deepEqual([...html.matchAll(/<title>([^<]*)<\/title>/g)].map(([, title]) => title), [TEXT[locale].notFound])
  assert.ok(html.includes(`<h1 data-testid="not-found-title">${TEXT[locale].notFound}</h1>`))
  assert.match(html, /<meta name="robots" content="noindex"/)
}

async function assertMissing(server, url, locale) {
  const response = await fetch(server.url + url)
  assert.equal(response.status, 404, url)
  assertNotFoundPage(await response.text(), locale)
}

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push([name, null])
    console.log('  ok  ' + name)
  } catch (e) {
    results.push([name, e])
    console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n')[0])
  }
}

async function checkSite(site) {
  const { folder, mount } = site
  const exported = path.join(root, folder)
  const read = (rel) => fs.readFileSync(path.join(exported, rel), 'utf8')
  const files = walk(exported)
    .map((file) => path.relative(exported, file).split(path.sep).join('/'))
    .filter((rel) => /\.(html|txt|js|css|json)$/.test(rel))
  const pages = files.filter((rel) => /\.(html|txt)$/.test(rel))
  const scripts = files.filter((rel) => rel.endsWith('.js'))
  const tables = scripts.filter((rel) => rel.startsWith('_next/static/dialect/'))
  const chunks = scripts.filter((rel) => !tables.includes(rel))
  const tablesOf = (locale) => tables.filter((rel) => rel.startsWith(`_next/static/dialect/${locale}.`))
  const assetUrls = (rel) => [...new Set([...read(rel).matchAll(ASSET_URL)].map(([url]) => url))]
  const localeOfPage = (rel) => LOCALES.find((locale) => rel.split(/[/.]/)[0] === locale) ?? DEFAULT_LOCALE
  const tableUrls = (rel) => assetUrls(rel).filter((url) => url.includes('/_next/static/dialect/'))
  const label = (name) => `${site.name}: ${name}`

  await test(label('server and client components prerender localized dates, numbers and links'), () => {
    for (const [locale, month, number] of [['en', 'January', '1,234.5'], ['nl', 'januari', '1.234,5']]) {
      const html = read(locale + '/locale.html')
      const href = `/${locale}/plain?from=locale#top`
      assert.ok(html.includes(`<main lang="${locale}" data-href="${href}"><h1>${month}</h1>`))
      assert.ok(html.includes(` href="${mount}${href}"`))
      assert.ok(html.includes(`>${number}</a>`))
    }
  })

  await test(label('one folder holds every locale, and nothing decides what / is'), () => {
    for (const locale of LOCALES) for (const page of PAGES) assert.ok(pages.includes(locale + page + '.html'), locale + page)
    assert.ok(pages.includes('404.html'))
    assert.ok(!pages.includes('index.html'))
    for (const locale of LOCALES) assert.ok(tablesOf(locale).length > 1, locale)
  })

  await test(label("every 404.html is the app's own page, in the language of its folder"), () => {
    assertNotFoundPage(read('404.html'), DEFAULT_LOCALE)
    for (const locale of LOCALES) assertNotFoundPage(read(locale + '/404.html'), locale)
    for (const rel of files.filter((rel) => /(^|\/)404\.html$/.test(rel))) {
      const html = read(rel)
      assert.ok(html.includes(` href="${mount}/${localeOfPage(rel)}/shop"`), rel)
      assert.ok(tableUrls(rel).length > 0, rel)
    }
  })

  await test(label('only the root 404 page carries the script that opens the page of another language'), () => {
    const carriers = files.filter((rel) => read(rel).includes('openNotFoundPageOfAddress'))
    assert.ok(carriers.includes('404.html'))
    for (const rel of carriers) assert.match(rel, /^(404|_not-found)\.(html|txt)$|^_not-found\//)
  })

  await test(label('a page loads rich-text and ICU code only when one of its messages needs it'), () => {
    const runtimeOf = (page) => runtimePartsIn(chunkPathsIn(read(page)).map((chunk) => read('_next/' + chunk)).join('\n'))
    assert.deepEqual(runtimeOf('en/plain.html'), ['urlTables'])
    assert.deepEqual(runtimeOf('en/shop.html'), ['icu', 'urlTables'])
    assert.deepEqual(runtimeOf('en.html'), ['icu', 'rich', 'urlTables'])
  })

  await test(label('no exported file carries a message token'), () => {
    for (const rel of files) assert.ok(!hasTokens(read(rel)), rel)
  })

  await test(label('every asset an exported file names is in the folder'), () => {
    for (const rel of files) {
      for (const url of assetUrls(rel)) {
        assert.ok(url.startsWith(mount + '/_next/static/'), `${rel} names ${url}`)
        assert.ok(fs.existsSync(path.join(exported, decodeURI(url.slice(mount.length)))), `${rel} names missing ${url}`)
      }
      for (const [chunk] of read(rel).matchAll(CHUNK_PATH)) {
        assert.ok(fs.existsSync(path.join(exported, '_next', decodeURI(chunk))), `${rel} names missing ${chunk}`)
      }
    }
  })

  await test(label('HTML and RSC payloads name tables of their own locale only'), () => {
    for (const locale of LOCALES) {
      for (const page of PAGES) {
        for (const ext of ['.html', '.txt']) {
          assert.ok(tableUrls(locale + page + ext).length > 0, `${locale}${page}${ext} names no table`)
        }
      }
    }
    for (const rel of pages) {
      const locale = localeOfPage(rel)
      for (const url of tableUrls(rel)) assert.ok(url.includes(`/dialect/${locale}.`), `${rel} names ${url}`)
    }
  })

  await test(label('a page names only the strings of its own chunks'), () => {
    for (const locale of LOCALES) {
      const strings = (rel) => tableUrls(rel).map((url) => read(url.slice(mount.length + 1))).join('\n')
      const [home, shop] = PAGES.map((page) => strings(locale + page + '.html'))
      assert.ok(home.includes(TEXT[locale].home) && shop.includes(TEXT[locale].shop))
      assert.ok(!home.includes(TEXT[locale].shop) && !home.includes(TEXT[locale].lazy))
      assert.ok(!shop.includes(TEXT[locale].home) && !shop.includes(TEXT[locale].lazy))
      assert.ok(tablesOf(locale).some((rel) => read(rel).includes(TEXT[locale].lazy)))
    }
  })

  await test(label('pages name hashed tables, which point at the hashed table of the lazy chunk'), () => {
    for (const locale of LOCALES) {
      const home = tableUrls(locale + '.html')
      for (const url of home) assert.match(url, new RegExp(`/dialect/${locale}\\.[0-9a-f]{12}\\.js$`))
      const pointed = home.flatMap((url) => [...read(url.slice(mount.length + 1)).matchAll(/"\.\.\/([^"/]+)"/g)].map(([, name]) => `_next/static/dialect/${name}.js`))
      for (const rel of pointed) assert.ok(tables.includes(rel), rel)
      assert.ok(pointed.some((rel) => read(rel).includes(TEXT[locale].lazy)))
    }
  })

  await test(label('chunks are shared by every locale and hold lookups, not text'), () => {
    const chunkUrls = (rel) => assetUrls(rel).filter((url) => !url.includes('/dialect/')).sort()
    for (const page of PAGES) assert.deepEqual(chunkUrls(`en${page}.html`), chunkUrls(`nl${page}.html`))
    assert.ok(chunks.filter((rel) => read(rel).includes('self.__DIALECT__.g(')).length >= 3)
    for (const rel of chunks) {
      for (const { home, lazy, shop } of Object.values(TEXT)) {
        for (const text of [home, lazy, shop]) assert.ok(!read(rel).includes(text), `${rel} holds ${text}`)
      }
    }
  })

  await test(label('server-only strings reach no script, so there is no client catalog'), () => {
    for (const rel of scripts) {
      for (const { title } of Object.values(TEXT)) assert.ok(!read(rel).includes(title), rel)
    }
  })

  const server = await serveSite(site)
  try {
    for (const locale of LOCALES) {
      await test(label(`/${locale} is served translated, with every asset it names`), async () => {
        const page = await fetch(server.url + mount + '/' + locale)
        const html = await page.text()
        assert.equal(page.status, 200)
        assert.ok(html.includes(`<html lang="${locale}"`))
        assert.ok(html.includes(TEXT[locale].title))
        for (const url of assetUrls(locale + '.html')) {
          const asset = await fetch(server.url + url)
          assert.equal(asset.status, 200, url)
          assert.equal(await asset.text(), read(decodeURI(url.slice(mount.length + 1))), url)
        }
      })
    }
    await test(label('/ and unknown paths stay with the host'), async () => {
      for (const url of ['/', '/de']) assert.equal((await fetch(server.url + mount + url)).status, 404, url)
    })
    await test(label('a missing address is answered in the language of its folder, or the default one'), async () => {
      for (const locale of LOCALES) {
        for (const rest of ['/missing', '/missing/deeper', '/shop/missing', '/missing.html', '/missing?from=mail']) {
          await assertMissing(server, `${mount}/${locale}${rest}`, locale)
        }
      }
      for (const url of ['/missing', '/de/missing', '/nlx/missing']) await assertMissing(server, mount + url, DEFAULT_LOCALE)
    })
  } finally {
    await server.stop()
  }
}

async function checkRoot404Site(site) {
  const server = await serveSite(site)
  try {
    await test(`${site.name}: without scripts every missing address gets the whole page in the default language`, async () => {
      for (const url of ['/missing', '/en/missing', '/nl/missing']) await assertMissing(server, site.mount + url, DEFAULT_LOCALE)
    })
  } finally {
    await server.stop()
  }
}

for (const site of SITES) await checkSite(site)
for (const site of ROOT_404_SITES) await checkRoot404Site(site)

const failed = results.filter(([, e]) => e)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
for (const [name, e] of failed) console.error(`\nFAIL ${name}\n${e.stack}`)
process.exit(failed.length ? 1 : 0)
