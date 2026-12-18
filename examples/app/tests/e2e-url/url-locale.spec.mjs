import { test, expect } from '@playwright/test'

const base = 'http://localhost:4730'

function trackConsole(page) {
  const errors = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  return errors
}

function trackScripts(page) {
  const urls = []
  page.on('request', (r) => r.resourceType() === 'script' && urls.push(new URL(r.url()).pathname))
  return urls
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
  const scripts = trackScripts(page)

  await page.goto(base + '/nl')
  await expect(page.locator('h1')).toHaveText('Lever elke taal als zijn eigen bundel')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await page.getByLabel('name').fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  expect(scripts.some((u) => /^\/_next\/static\/dialect\/nl\.[0-9a-f]+\.js$/.test(u))).toBe(true)

  await page.goto(base + '/en')
  await expect(page.locator('h1')).not.toHaveText('Lever elke taal als zijn eigen bundel')
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')

  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  expect(errors).toEqual([])
  await context.close()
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
  await page.getByRole('button', { name: 'Cycle status' }).click()
  await expect(page.getByTestId('status-template')).toHaveText('Pending')
  expect(errors).toEqual([])
})

test('nl: the lazy chunk is locale-neutral and still renders Dutch', async ({ page }) => {
  const errors = trackConsole(page)
  const lazyBodies = []
  let capture = false
  page.on('response', async (r) => {
    if (!capture || !r.url().endsWith('.js')) return
    try {
      lazyBodies.push(await r.text())
    } catch {}
  })
  await page.goto(base + '/nl')
  capture = true
  await page.getByRole('button', { name: 'Laad lazy paneel' }).click()
  await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')
  expect(lazyBodies.length).toBeGreaterThan(0)
  expect(lazyBodies.some((b) => b.includes('__DIALECT_TABLE__["lazy.title"]'))).toBe(true)
  expect(lazyBodies.some((b) => b.includes('Lazy geladen') || b.includes('Lazily loaded'))).toBe(false)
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
