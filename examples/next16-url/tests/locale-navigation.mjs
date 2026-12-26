import { expect, test } from '@playwright/test'
import { hydrated } from '../../shared/hydrated.mjs'

const titles = { en: 'Ship every locale as its own bundle', nl: 'Lever elke taal als zijn eigen bundel' }

export function localeNavigationTests(home, prefetched) {
  test('prefetch and history keep the language and scroll of each address', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 180 })
    const url = (locale) => home(locale) + '/prefetch'
    const link = page.getByTestId('locale-switch')
    const greeting = page.getByTestId('greeting')
    const check = async (locale, scroll) => {
      await expect(page).toHaveURL(url(locale))
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      await expect(page).toHaveTitle(titles[locale])
      await expect(greeting).toHaveText(locale === 'en' ? 'Hello, Ada!' : 'Hallo, Ada!')
      await hydrated(link)
      if (scroll !== undefined) await expect.poll(() => page.evaluate(() => scrollY)).toBe(scroll)
    }

    const prefetch = page.waitForResponse(prefetched)
    await page.goto(url('en'))
    const response = await prefetch
    expect(response.ok()).toBe(true)
    await response.finished()
    await page.addStyleTag({ content: '[data-testid=locale-switch] { position: fixed; top: 0; z-index: 1 }' })
    const entries = [['en', 30], ['nl', 60], ['en', 90], ['nl', 120]]
    for (const [index, [locale, scroll]] of entries.entries()) {
      if (index > 0) await link.click()
      await check(locale)
      await page.evaluate((y) => scrollTo(0, y), scroll)
      expect(await page.evaluate(() => scrollY)).toBe(scroll)
    }
    for (const [locale, scroll] of entries.slice(0, -1).reverse()) {
      await page.goBack()
      await check(locale, scroll)
    }
    for (const [locale, scroll] of entries.slice(1)) {
      await page.goForward()
      await check(locale, scroll)
    }
    await (await hydrated(page.getByLabel('name'))).fill('Grace')
    await expect(greeting).toHaveText('Hallo, Grace!')
    await page.getByRole('button', { name: 'Laad lazy paneel' }).click()
    await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')
  })

  for (const failure of [false, true]) {
    test(`a direct visit stays readable and the shop works after a ${failure ? 'failed' : 'late'} table`, async ({ page }) => {
      const table = /\/_next\/static\/dialect\/nl\./
      let release
      const held = new Promise((resolve) => (release = resolve))
      await page.route(table, async (route) => {
        await held
        return failure ? route.fulfill({ status: 404, body: '' }) : route.continue()
      })
      const requested = page.waitForRequest(table)
      const failed = failure && page.waitForEvent('console', (message) =>
        message.text().includes('[next-dialect] messages for chunk')
      )
      const greeting = page.getByTestId('greeting')
      try {
        await page.goto(home('nl'), { waitUntil: 'commit' })
        await requested
        await expect(greeting).toHaveText('Hallo, Ada!')
      } finally {
        release()
      }
      if (failure) {
        await failed
        await expect(greeting).toHaveText('Hallo, Ada!')
      } else {
        await (await hydrated(page.getByLabel('name'))).fill('Grace')
        await expect(greeting).toHaveText('Hallo, Grace!')
      }
      await page.unroute(table)
      await page.getByTestId('shop-link').click()
      await expect(page).toHaveURL(home('nl') + '/shop')
      await expect(page.getByTestId('shop-heading')).toHaveText('Winkeltoonbank')
      await (await hydrated(page.getByRole('button'))).click()
      await expect(page.getByTestId('shop-stock')).toHaveText('Uitverkocht')
    })
  }
}
