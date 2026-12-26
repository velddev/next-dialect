import { test, expect } from '@playwright/test'
import { hydrated } from '../../../shared/hydrated.mjs'
import { SITES } from '../sites.mjs'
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
  },
  nl: {
    greeting: 'Hallo, Grace!',
    lazyToggle: 'Laad lazy paneel',
    lazy: 'Lazy geladen',
    shop: 'Winkeltoonbank',
    items: '3 producten',
  },
}
const OTHER = { en: 'nl', nl: 'en' }

function track(page) {
  const problems = []
  const tables = []
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()))
  page.on('pageerror', (error) => problems.push(String(error)))
  page.on('response', async (response) => {
    const { pathname } = new URL(response.url())
    if (response.status() >= 400) problems.push(`${response.status()} ${pathname}`)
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

for (const { name, mount, portVariable } of SITES) {
  const home = (locale) => `http://localhost:${process.env[portVariable]}${mount}/${locale}`

  test.describe(name, { tag: '@cross-browser' }, () => {
    localeNavigationTests(home, (response) => TABLE.exec(new URL(response.url()).pathname)?.[1] === 'nl')

    for (const locale of ['en', 'nl']) {
      const text = TEXT[locale]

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
