import { test, expect } from '@playwright/test'

const base = 'http://localhost:4740'
const TABLE = /^\/_next\/static\/dialect\/(en|nl)\.[0-9a-f]+\/[0-9a-f-]+\.js$/

function trackConsole(page) {
  const errors = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  return errors
}

function trackResponses(page) {
  const seen = []
  page.on('response', async (r) => {
    const { pathname } = new URL(r.url())
    if (!pathname.endsWith('.js')) return
    let body = ''
    try {
      body = await r.text()
    } catch {}
    seen.push({ pathname, body, table: TABLE.test(pathname) })
  })
  return seen
}

async function watchText(page, testId) {
  await page.evaluate((id) => {
    window.__seen = []
    new MutationObserver(() => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      if (el) window.__seen.push(el.textContent)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  }, testId)
  return () => page.evaluate(() => window.__seen)
}

test('switching locales by URL alone, against a cookie and Accept-Language that disagree', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en-US' })
  await context.addCookies([
    { name: 'DIALECT_LOCALE', value: 'en', url: base },
    { name: 'NEXT_LOCALE', value: 'en', url: base },
  ])
  const page = await context.newPage()
  const errors = trackConsole(page)
  const seen = trackResponses(page)

  await page.goto(base + '/nl')
  await expect(page.locator('h1')).toHaveText('Lever elke taal als zijn eigen bundel')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await page.getByLabel('name').fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  expect(seen.filter((r) => r.table).every((r) => r.pathname.includes('/dialect/nl.'))).toBe(true)

  await page.goto(base + '/en')
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  expect(errors).toEqual([])
  await context.close()
})

test('a page names only the tables of its own chunks', async ({ page, request }) => {
  const html = await (await request.get(base + '/nl')).text()
  const tables = [...html.matchAll(/<script src="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((src) => TABLE.test(src))
  expect(tables.length).toBe(1)
  const body = await (await request.get(base + tables[0])).text()
  expect(body).toContain('Hallo, {name}!')
  expect(body).not.toContain('Lazy geladen')
  expect(body).not.toContain('Winkeltoonbank')
  const seen = trackResponses(page)
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  expect(seen.some((r) => r.body.includes('Lazy geladen'))).toBe(false)
})

test('the locale switch link moves between locales and the strings follow', async ({ page }) => {
  const errors = trackConsole(page)
  await page.goto(base + '/en')
  await page.getByRole('link', { name: 'View in Dutch' }).click()
  await expect(page).toHaveURL(/\/nl\/?$/)
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await page.getByRole('button', { name: 'Wissel status' }).click()
  await expect(page.getByTestId('status-template')).toHaveText('Pending')
  await page.getByRole('link', { name: 'View in English' }).click()
  await expect(page).toHaveURL(/\/en\/?$/)
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
  expect(errors).toEqual([])
})

test('nl: a lazy chunk fetches its own table on demand, without a flash', async ({ page }) => {
  const errors = trackConsole(page)
  const seen = trackResponses(page)
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  const before = seen.length
  const texts = await watchText(page, 'lazy-panel')
  await page.getByRole('button', { name: 'Laad lazy paneel' }).click()
  await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')
  await expect(page.getByTestId('lazy-panel')).toContainText(
    'De strings van dit paneel leven alleen in zijn eigen lazy chunk.'
  )
  const after = seen.slice(before)
  const chunks = after.filter((r) => !r.table)
  const tables = after.filter((r) => r.table)
  expect(chunks.some((r) => r.body.includes('__DIALECT__.g('))).toBe(true)
  expect(chunks.some((r) => r.body.includes('Lazy geladen') || r.body.includes('Lazily loaded'))).toBe(false)
  const lazyTables = tables.filter((r) => r.body.includes('Lazy geladen'))
  expect(lazyTables.map((r) => r.pathname)).toEqual([expect.stringMatching(/\/dialect\/nl\./)])
  expect(seen.slice(0, before).some((r) => r.body.includes('Lazy geladen'))).toBe(false)
  for (const text of await texts()) expect(text).toContain('Lazy geladen')
  expect(errors).toEqual([])
})

test('nl: client-side navigation to a route with other strings brings its table, no flash', async ({
  page,
}) => {
  const errors = trackConsole(page)
  const seen = trackResponses(page)
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await page.evaluate(() => (window.__softNav = true))
  const texts = await watchText(page, 'shop-heading')
  await page.getByTestId('shop-link').click()
  await expect(page).toHaveURL(/\/nl\/shop$/)
  await expect(page.getByTestId('shop-title')).toHaveText('Winkel')
  await expect(page.getByTestId('shop-heading')).toHaveText('Winkeltoonbank')
  await expect(page.getByTestId('shop-greeting')).toHaveText('Welkom in de winkel, Ada!')
  await expect(page.getByTestId('shop-items')).toHaveText('3 producten')
  await expect(page.getByTestId('shop-fallback')).toHaveText('Only in English')
  await page.getByRole('button', { name: 'Wissel voorraad' }).click()
  await expect(page.getByTestId('shop-stock')).toHaveText('Uitverkocht')
  expect(await page.evaluate(() => window.__softNav)).toBe(true)
  const shopTables = seen.filter((r) => r.table && r.body.includes('Winkeltoonbank'))
  expect(shopTables.length).toBe(1)
  for (const text of await texts()) expect(text).toBe('Winkeltoonbank')
  expect(errors).toEqual([])
})

for (const [locale, texts] of [
  ['en', ['Your cart is empty', '1 item in your cart', '2 items in your cart']],
  ['nl', ['Je winkelwagen is leeg', '1 artikel in je winkelwagen', '2 artikelen in je winkelwagen']],
]) {
  test(`${locale}: ICU plural, rich text and t.dynamic resolve from the table`, async ({ page }) => {
    const errors = trackConsole(page)
    await page.goto(`${base}/${locale}`)
    await expect(page.getByTestId('cart')).toHaveText(texts[0])
    await page.getByTestId('cart-add').click()
    await expect(page.getByTestId('cart')).toHaveText(texts[1])
    await page.getByTestId('cart-add').click()
    await expect(page.getByTestId('cart')).toHaveText(texts[2])
    await expect(page.getByTestId('rich').locator('a[href="/terms"]')).toHaveCount(1)
    await page.getByTestId('error-next').click()
    await page.getByTestId('error-next').click()
    await expect(page.getByTestId('dynamic')).toHaveText('Something went wrong.')
    await expect(page.getByTestId('escapes')).toHaveText(
      'He said: "don\'t `break` \\ <this> & that" — 100% $done'
    )
    expect(errors).toEqual([])
  })
}

test('force-dynamic page hydrates in the URL locale and switches by link', async ({ page }) => {
  const errors = trackConsole(page)
  await page.goto(base + '/nl/dynamic')
  await expect(page.locator('h1')).toHaveText('Per verzoek gerenderd')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await page.getByRole('link', { name: 'View in English' }).click()
  await expect(page).toHaveURL(/\/en\/dynamic$/)
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
  expect(errors).toEqual([])
})

test('no sentinel tokens or raw keys in the rendered DOM', async ({ page }) => {
  await page.goto(base + '/nl')
  const body = await page.evaluate(() => document.body.innerText)
  expect(body).not.toMatch(/\u0001/)
  expect(body).not.toContain('home.')
  expect(body).not.toContain('status.')
})
