import { test, expect } from '@playwright/test'
import { hydrated } from '../../../shared/hydrated.mjs'
import { ROOT_404_SITES, serveSite, SITES, TRAILING_SLASH_SITE } from '../sites.mjs'
import { localeNavigationTests } from '../../../next16-url/tests/locale-navigation.mjs'

const TABLE = /\/_next\/static\/dialect\/(en|nl)\.[0-9a-f]+(?:\/[0-9a-f]+)?\.js$/
const FALLBACK_TABLE = /\/dialect\/(en|nl)\.[0-9a-f]+\//
const TEXT = {
  en: {
    greeting: 'Hello, Grace!',
    lazyToggle: 'Load lazy panel',
    lazy: 'Lazily loaded',
    shop: 'Shop counter',
    items: '3 products',
    notFound: 'Page not found',
  },
  nl: {
    greeting: 'Hallo, Grace!',
    lazyToggle: 'Laad lazy paneel',
    lazy: 'Lazy geladen',
    shop: 'Winkeltoonbank',
    items: '3 producten',
    notFound: 'Pagina niet gevonden',
  },
}
const OTHER = { en: 'nl', nl: 'en' }

function track(page, missingUrl) {
  const problems = []
  const tables = []
  page.on('console', (message) => {
    if (message.type() === 'error' && message.location().url !== missingUrl) problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(String(error)))
  page.on('response', async (response) => {
    const { pathname } = new URL(response.url())
    if (response.status() >= 400 && response.url() !== missingUrl) problems.push(`${response.status()} ${pathname}`)
    const match = TABLE.exec(pathname)
    if (match) tables.push({ locale: match[1], pathname, body: response.text().catch(() => '') })
  })
  const tablesHolding = async (text) => {
    const bodies = await Promise.all(tables.map((table) => table.body))
    return tables.filter((_, i) => bodies[i].includes(text)).map((table) => table.locale)
  }
  const tableLocales = () => [...new Set(tables.map((table) => table.locale))].sort()
  const fallbacks = () => tables.map((table) => table.pathname).filter((pathname) => FALLBACK_TABLE.test(pathname))
  return { problems, tableLocales, tablesHolding, fallbacks }
}

async function greets(page, locale) {
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText(TEXT[locale].greeting)
}

const siteUrl = ({ mount, portVariable }) => `http://localhost:${process.env[portVariable]}${mount}`

async function leavesNotFoundPageInItsLanguage(page, { url, landsOn = url, locale, shopUrl, navigatesInPlace = false }) {
  const { problems, tableLocales, tablesHolding } = track(page, url)
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => candidate.url() === url),
    page.goto(url, { waitUntil: 'commit' }),
  ])
  expect(response.status()).toBe(404)
  await expect(page).toHaveURL(landsOn)
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
  await expect(page).toHaveTitle(TEXT[locale].notFound)
  await expect(page.getByTestId('not-found-title')).toHaveText(TEXT[locale].notFound)
  const toggle = await hydrated(page.getByTestId('plain-toggle'))
  const closed = await toggle.textContent()
  await toggle.click()
  await expect(toggle).not.toHaveText(closed)
  await expect(page).toHaveURL(landsOn)
  await page.evaluate(() => (window.__sameDocument = true))
  await (await hydrated(page.getByTestId('shop-link'))).click()
  await expect(page).toHaveURL(shopUrl)
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
  await expect(page.getByTestId('shop-heading')).toHaveText(TEXT[locale].shop)
  await expect(page.getByTestId('shop-items')).toHaveText(TEXT[locale].items)
  if (navigatesInPlace) expect(await page.evaluate(() => window.__sameDocument)).toBe(true)
  expect([...new Set(await tablesHolding(TEXT[locale].shop))]).toEqual([locale])
  if (landsOn === url) expect(tableLocales()).toEqual([locale])
  expect(problems).toEqual([])
}

for (const site of ROOT_404_SITES) {
  test(`${site.name}: a missing nl address opens the nl not-found page and leads on in nl`, async ({ page }) => {
    const nl = siteUrl(site) + '/nl'
    await leavesNotFoundPageInItsLanguage(page, {
      url: nl + '/missing',
      landsOn: nl + '/404',
      locale: 'nl',
      shopUrl: nl + '/shop',
      navigatesInPlace: true,
    })
  })

  test(`${site.name}: a site without an nl not-found page stays on the default one`, async ({ page }) => {
    const nl = siteUrl(site) + '/nl'
    const rootPage = await (await page.request.get(siteUrl(site) + '/missing')).text()
    let visits = 0
    await page.route(nl + '/404', (route) => {
      visits += 1
      return route.fulfill({ status: 404, contentType: 'text/html', body: rootPage })
    })
    await page.goto(nl + '/missing', { waitUntil: 'commit' })
    await expect(page).toHaveURL(nl + '/404')
    await (await hydrated(page.getByTestId('plain-toggle'))).click()
    await expect(page.getByTestId('not-found-title')).toHaveText(TEXT.en.notFound)
    expect(visits).toBe(1)
  })
}

test.describe(TRAILING_SLASH_SITE.name, () => {
  let server
  test.beforeAll(async () => {
    server = await serveSite(TRAILING_SLASH_SITE)
  })
  test.afterAll(() => server?.stop())

  test('a missing nl address opens the nl not-found page and leads on in nl', async ({ page }) => {
    const nl = server.url + '/nl'
    await leavesNotFoundPageInItsLanguage(page, {
      url: nl + '/missing/',
      landsOn: new RegExp(`^${nl}/404/?$`),
      locale: 'nl',
      shopUrl: nl + '/shop/',
      navigatesInPlace: true,
    })
  })

  test('a missing address outside every locale shows the default language and leads on in it', async ({ page }) => {
    const { url } = server
    await leavesNotFoundPageInItsLanguage(page, { url: url + '/missing/', locale: 'en', shopUrl: url + '/en/shop/' })
  })
})

for (const site of SITES) {
  const { name } = site
  const home = (locale) => `${siteUrl(site)}/${locale}`

  test.describe(name, { tag: '@cross-browser' }, () => {
    localeNavigationTests(home, (response) => TABLE.exec(new URL(response.url()).pathname)?.[1] === 'nl')

    test('a missing address outside every locale shows the default language and leads on in it', async ({ page }) => {
      await leavesNotFoundPageInItsLanguage(page, { url: siteUrl(site) + '/missing', locale: 'en', shopUrl: home('en') + '/shop' })
    })

    for (const locale of ['en', 'nl']) {
      const text = TEXT[locale]

      test(`${locale}: a missing address shows the not-found page and leads on in the same language`, async ({ page }) => {
        await leavesNotFoundPageInItsLanguage(page, {
          url: home(locale) + '/missing',
          locale,
          shopUrl: home(locale) + '/shop',
          navigatesInPlace: true,
        })
      })

      test(`${locale}: hydrates from its own table`, async ({ page }) => {
        const { problems, tableLocales, tablesHolding } = track(page)
        await page.goto(home(locale))
        await greets(page, locale)
        await (await hydrated(page.getByTestId('cart-add'))).click()
        await expect(page.getByTestId('cart')).toHaveText(locale === 'en' ? '1 item in your cart' : '1 artikel in je winkelwagen')
        expect(tableLocales()).toEqual([locale])
        expect(await tablesHolding(text.lazy)).toEqual([])
        expect(problems).toEqual([])
      })

      test(`${locale}: a lazy chunk fetches only its own table`, async ({ page }) => {
        const { problems, tableLocales, tablesHolding, fallbacks } = track(page)
        await page.goto(home(locale))
        const toggle = await hydrated(page.getByRole('button', { name: text.lazyToggle }))
        expect(await tablesHolding(text.lazy)).toEqual([])
        await toggle.click()
        await expect(page.getByTestId('lazy-panel')).toContainText(text.lazy)
        expect(await tablesHolding(text.lazy)).toEqual([locale])
        expect(fallbacks()).toEqual([])
        expect(tableLocales()).toEqual([locale])
        expect(problems).toEqual([])
      })

      test(`${locale}: client navigation brings the next page's table and nothing of the other locale`, async ({ page }) => {
        const { problems, tableLocales, tablesHolding } = track(page)
        await page.goto(home(locale))
        await page.evaluate(() => (window.__sameDocument = true))
        await (await hydrated(page.getByTestId('shop-link'))).click()
        await expect(page).toHaveURL(home(locale) + '/shop')
        await expect(page.getByTestId('shop-heading')).toHaveText(text.shop)
        await expect(page.getByTestId('shop-items')).toHaveText(text.items)
        expect(await page.evaluate(() => window.__sameDocument)).toBe(true)
        expect(await tablesHolding(text.shop)).toEqual([locale])
        expect(tableLocales()).toEqual([locale])
        expect(problems).toEqual([])
      })

      test(`${locale}: a prefetched ${OTHER[locale]} table never reaches this page's text`, async ({ page }) => {
        const { problems, tableLocales, tablesHolding } = track(page)
        await page.goto(home(locale) + '/prefetch')
        await expect(page.getByTestId('locale-switch')).toBeInViewport()
        await expect.poll(tableLocales).toEqual(['en', 'nl'])
        await greets(page, locale)
        await (await hydrated(page.getByRole('button', { name: text.lazyToggle }))).click()
        await expect(page.getByTestId('lazy-panel')).toContainText(text.lazy)
        expect(await tablesHolding(TEXT[OTHER[locale]].lazy)).toEqual([])
        await (await hydrated(page.getByTestId('locale-switch'))).click()
        await expect(page).toHaveURL(home(OTHER[locale]) + '/prefetch')
        await greets(page, OTHER[locale])
        expect(problems).toEqual([])
      })

      test(`${locale}: switching to ${OTHER[locale]} and back shows each page in its own locale`, async ({ page }) => {
        const { problems } = track(page)
        await page.goto(home(locale))
        await greets(page, locale)
        for (const next of [OTHER[locale], locale]) {
          await (await hydrated(page.getByTestId('locale-switch'))).click()
          await expect(page).toHaveURL(home(next))
          await expect(page.locator('html')).toHaveAttribute('lang', next)
          await greets(page, next)
        }
        expect(problems).toEqual([])
      })
    }
  })
}
