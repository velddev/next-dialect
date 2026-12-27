import { test, expect } from '@playwright/test'
import { hydrated } from '../../../shared/hydrated.mjs'
import { trackNetwork } from '../../../shared/network.mjs'
import { localeNavigationTests } from '../locale-navigation.mjs'

const base = `http://localhost:${process.env.E2E_PORT}`
const TABLE = /^\/_next\/static\/dialect\/(en|nl)\.[0-9a-f]+(?:\/[0-9a-f]+)?\.js$/
const FALLBACK_TABLE = /\/dialect\/(en|nl)\.[0-9a-f]+\//
const withoutChunkIds = (url) => url.split('#')[0]

function trackConsole(page) {
  const errors = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    const { url } = message.location()
    if (
      url === base + '/site.webmanifest' &&
      text === 'Failed to load resource: the server responded with a status of 404 (Not Found)'
    ) return
    errors.push(url && text.startsWith('Failed to load resource:') ? `${text} (${url})` : text)
  })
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

test('switching locales by URL alone, against a cookie and Accept-Language that disagree', { tag: '@cross-browser' }, async ({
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
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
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
    .map((m) => withoutChunkIds(m[1]))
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

test('the locale switch link moves between locales and the strings follow', { tag: '@cross-browser' }, async ({ page }) => {
  const errors = trackConsole(page)
  async function switchLocale(name) {
    const link = await hydrated(page.getByRole('link', { name }))
    const network = trackNetwork(page)
    await page.getByTestId('shop-link').scrollIntoViewIfNeeded()
    await network.untilQuietAfterLoad()
    await link.click()
  }

  await page.goto(base + '/en')
  await switchLocale('View in Dutch')
  await expect(page).toHaveURL(/\/nl\/?$/)
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await (await hydrated(page.getByRole('button', { name: 'Wissel status' }))).click()
  await expect(page.getByTestId('status-template')).toHaveText('Pending')
  await switchLocale('View in English')
  await expect(page).toHaveURL(/\/en\/?$/)
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
  expect(errors).toEqual([])
})

test('nl: a lazy chunk fetches its own table on demand, without a flash', { tag: '@cross-browser' }, async ({ page }) => {
  const errors = trackConsole(page)
  const seen = trackResponses(page)
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  const before = seen.length
  const texts = await watchText(page, 'lazy-panel')
  await (await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))).click()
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

test('nl: client-side navigation to a route with other strings brings its table, no flash', { tag: '@cross-browser' }, async ({
  page,
}) => {
  const errors = trackConsole(page)
  const seen = trackResponses(page)
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await page.evaluate(() => (window.__softNav = true))
  const texts = await watchText(page, 'shop-heading')
  await (await hydrated(page.getByTestId('shop-link'))).click()
  await expect(page).toHaveURL(/\/nl\/shop$/)
  await expect(page.getByTestId('shop-title')).toHaveText('Winkel')
  await expect(page.getByTestId('shop-heading')).toHaveText('Winkeltoonbank')
  await expect(page.getByTestId('shop-greeting')).toHaveText('Welkom in de winkel, Ada!')
  await expect(page.getByTestId('shop-items')).toHaveText('3 producten')
  await expect(page.getByTestId('shop-fallback')).toHaveText('Only in English')
  await (await hydrated(page.getByRole('button', { name: 'Wissel voorraad' }))).click()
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
    await (await hydrated(page.getByTestId('cart-add'))).click()
    await expect(page.getByTestId('cart')).toHaveText(texts[1])
    await (await hydrated(page.getByTestId('cart-add'))).click()
    await expect(page.getByTestId('cart')).toHaveText(texts[2])
    await expect(page.getByTestId('rich').locator('a[href="/terms"]')).toHaveCount(1)
    await (await hydrated(page.getByTestId('error-next'))).click()
    await (await hydrated(page.getByTestId('error-next'))).click()
    await expect(page.getByTestId('dynamic')).toHaveText('Something went wrong.')
    await expect(page.getByTestId('escapes')).toHaveText(
      'He said: "don\'t `break` \\ <this> & that" — 100% $done'
    )
    expect(errors).toEqual([])
  })
}

test('nl: a passed t, an alias and a missing dynamic key show what the server rendered', async ({ page, request }) => {
  const errors = trackConsole(page)
  const html = await (await request.get(base + '/nl')).text()
  const texts = {
    'passed-t': 'Het verzoek duurde te lang.',
    'passed-t-key': '1 artikel in je winkelwagen',
    'alias-t': 'Gesloten',
    'missing-key': 'errors.unlisted',
    'missing-dynamic': 'errors.unlisted',
  }
  for (const [id, text] of Object.entries(texts)) expect(html).toContain(`data-testid="${id}">${text}<`)
  await page.goto(base + '/nl')
  await (await hydrated(page.getByTestId('reason-next'))).click()
  await expect(page.getByTestId('missing-key')).toHaveText('Je hebt daar geen toegang toe.')
  await expect(page.getByTestId('missing-dynamic')).toHaveText('Je hebt daar geen toegang toe.')
  await expect(page.getByTestId('passed-t-key')).toHaveText('2 artikelen in je winkelwagen')
  await page.getByTestId('reason-next').click()
  await expect(page.getByTestId('missing-key')).toHaveText('errors.unlisted')
  for (const id of ['passed-t', 'alias-t', 'missing-dynamic']) await expect(page.getByTestId(id)).toHaveText(texts[id])
  expect(errors).toEqual([])
})

for (const route of ['shop', 'stand']) {
  test(`${route}: hydrates although another page renders the same client component`, async ({ page }) => {
    const errors = trackConsole(page)
    await page.goto(`${base}/nl/${route}`)
    await (await hydrated(page.getByRole('button', { name: 'Wissel voorraad' }))).click()
    await expect(page.getByTestId('shop-stock')).toHaveText('Uitverkocht')
    expect(errors).toEqual([])
  })
}

for (const [locale, { title, inStock, soldOut }] of Object.entries({
  en: { title: 'Shop', inStock: 'In stock', soldOut: 'Sold out' },
  nl: { title: 'Winkel', inStock: 'Op voorraad', soldOut: 'Uitverkocht' },
})) {
  test(`${locale}: messages work in every literal position and next to other text`, async ({ page }) => {
    const errors = trackConsole(page)
    await page.goto(`${base}/${locale}/literals`)
    const button = await hydrated(page.getByTestId('literal-title'))
    await expect(button).toHaveAttribute('title', `${title} (1)`)
    await button.click()
    await expect(button).toHaveAttribute('title', `${title} (2)`)
    await expect(page.getByTestId('literal-link')).toHaveAttribute('href', `/${locale}/shop`)
    for (const side of ['server', 'client']) await expect(page.getByTestId(`outside-prefix-${side}`)).toHaveText('template.section')
    expect(JSON.parse(await page.getByTestId('literal-positions').textContent())).toEqual({
      returned: title,
      cases: 'first,second,string',
      of: [...title].join('-'),
      in: 'true',
      key: `${inStock},${soldOut} (x)`,
      single: `it's "${title}"`,
      double: '`${' + title + '}` \\ \n\t</script>é\u2028\u00001',
      several: `${inStock} / ${soldOut} [${locale}]`,
      leading: `${title}: 2 ${inStock}.`,
    })
    expect(errors).toEqual([])
  })
}

test('force-dynamic page hydrates in the URL locale and switches by link', async ({ page }) => {
  const errors = trackConsole(page)
  await page.goto(base + '/nl/dynamic')
  await expect(page.locator('h1')).toHaveText('Per verzoek gerenderd')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await (await hydrated(page.getByRole('link', { name: 'View in English' }))).click()
  await expect(page).toHaveURL(/\/en\/dynamic$/)
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
  expect(errors).toEqual([])
})

for (const [locale, quoted, rich, opens] of [
  ['en', "It's Ada's {turn}", "It's Ada's turn", /^Opens January 1, 2026 at 1:00\sAM$/],
  ['nl', "Nu is 't Ada's {beurt}", "Nu is 't Ada's beurt", /^Opent op 1 januari 2026 om 01:00$/],
]) {
  test(`${locale}: a browser and a server in different time zones hydrate the same dates and quoting`, async ({ browser }) => {
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' })
    const page = await context.newPage()
    const errors = trackConsole(page)
    for (const path of ['', '/dynamic']) {
      await page.goto(`${base}/${locale}${path}`)
      expect(await page.evaluate(() => new Date(1767225600000).getDate())).toBe(31)
      await (await hydrated(page.getByTestId('cart-add'))).click()
      await expect(page.getByTestId('cart')).toHaveText(/^1 /)
      await expect(page.getByTestId('quoted')).toHaveText(quoted)
      await expect(page.getByTestId('quoted-rich')).toHaveText(rich)
      await expect(page.getByTestId('opens')).toHaveText(opens)
    }
    expect(errors).toEqual([])
    await context.close()
  })
}

test('no sentinel tokens or raw keys in the rendered DOM', async ({ page }) => {
  await page.goto(base + '/nl')
  const body = await page.evaluate(() => document.body.innerText)
  expect(body).not.toMatch(/\u0001/)
  expect(body).not.toContain('home.')
  expect(body).not.toContain('status.')
})

const HOME_TABLE = /\/_next\/static\/dialect\/nl\.[0-9a-f]+\.js$/

async function homeTableUrl(request) {
  const html = await (await request.get(base + '/nl')).text()
  return [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => withoutChunkIds(m[1])).find((src) => HOME_TABLE.test(src))
}

const isTable = (url) => TABLE.test(url.pathname)

async function failTables(page, { fails = () => true } = {}) {
  const requested = []
  await page.route(isTable, (route) => {
    const url = route.request().url()
    requested.push(url)
    return fails(url, requested.length - 1) ? route.fulfill({ status: 404, body: '' }) : route.continue()
  })
  return requested
}

const ownErrors = (errors) => errors.filter((e) => !/404/.test(e))
const FAILED_TABLE = /\[next-dialect\] messages for chunk [0-9a-f]+: .*\/dialect\/.* failed to load/

for (const path of ['/nl', '/nl/notices']) {
  test(`${path}: a table that fails once is fetched again from another address and the page works`, async ({ page }) => {
    const requested = await failTables(page, { fails: (url, index) => index === 0 })
    const errors = trackConsole(page)
    await page.goto(base + path)
    await (await hydrated(page.getByLabel('name'))).fill('Grace')
    await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
    expect(requested.length).toBeGreaterThanOrEqual(2)
    expect(new Set(requested).size).toBe(requested.length)
    expect(ownErrors(errors)).toEqual([])
  })
}

for (const path of ['/en', '/en/notices', '/en/dynamic']) {
  test(`${path}: when no table ever loads, the server text stays and the console says why`, async ({ page }) => {
    const requested = await failTables(page)
    const errors = trackConsole(page)
    const network = trackNetwork(page)
    await page.goto(base + path)
    const rendered = await page.locator('main').innerText()
    await expect.poll(() => errors.some((e) => FAILED_TABLE.test(e))).toBe(true)
    await network.untilQuietAfterLoad()
    await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
    expect(await page.locator('main').innerText()).toBe(rendered)
    await expect(page.getByTestId('dialect-error')).toHaveCount(0)
    expect(new Set(requested).size).toBe(requested.length)
  })
}

async function holdTables(page) {
  let release
  const released = new Promise((resolve) => (release = resolve))
  const held = []
  await page.route(isTable, async (route) => {
    held.push(route.request().url())
    await released
    await route.continue()
  })
  return { held, release }
}

for (const [locale, text] of [['en', 'Back home'], ['nl', 'Terug naar home']]) {
  test(`${locale}: t works on the first click in a lazily imported module that is not a component`, async ({ page }) => {
    const errors = trackConsole(page)
    const network = trackNetwork(page)
    await page.goto(`${base}/${locale}/notices`)
    const button = await hydrated(page.getByTestId('notify'))
    await network.untilQuietAfterLoad()
    const { held, release } = await holdTables(page)
    await button.click()
    await expect.poll(() => held.length).toBe(1)
    await button.click()
    await expect(page.getByTestId('notice')).toHaveText('')
    release()
    await expect(page.getByTestId('notice')).toHaveText(text)
    expect(errors).toEqual([])
  })
}

test('a repeated lazy import waits for the new locale on the first click after switching', async ({ page }) => {
  const errors = trackConsole(page)
  await page.goto(base + '/en/notices')
  const button = await hydrated(page.getByTestId('notify'))
  await button.click()
  const notice = page.getByTestId('notice')
  await expect(notice).toHaveText('Back home')
  await page.evaluate(() => (window.__softNav = true))
  await page.getByTestId('soft-switch').click()
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  expect(await page.evaluate(() => window.__softNav)).toBe(true)
  const { held, release } = await holdTables(page)
  try {
    await button.click()
    await expect.poll(() => held.length).toBe(1)
    expect(errors).toEqual([])
    await expect(notice).toHaveText('')
  } finally {
    release()
  }
  await expect(notice).toHaveText('Terug naar home')
  expect(errors).toEqual([])
})

test('nl: a lazily imported module whose table never loads rejects with the reason, and the page stays usable', async ({ page }) => {
  await page.goto(base + '/nl/notices')
  const button = await hydrated(page.getByTestId('notify'))
  await failTables(page)
  const uncaught = page.waitForEvent('pageerror')
  await button.click()
  expect((await uncaught).message).toMatch(FAILED_TABLE)
  await page.getByLabel('name').fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  await expect(page.getByTestId('notice')).toHaveText('')
})

test('nl: a lazy component whose table never loads stays absent, and the page stays usable', async ({ page }) => {
  const errors = trackConsole(page)
  await page.goto(base + '/nl')
  const button = await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))
  await failTables(page)
  await button.click()
  await expect.poll(() => errors.some((e) => FAILED_TABLE.test(e))).toBe(true)
  await page.getByLabel('name').fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  await expect(page.getByTestId('lazy-panel')).toHaveCount(0)
  await expect(page.getByTestId('dialect-error')).toHaveCount(0)
})

for (const [target, link] of [['a page', 'shop-link'], ['another locale', 'soft-switch']]) {
  test(`en: navigating to ${target} whose table never loads keeps the current page readable, usable and in its own locale`, async ({ page }) => {
    const errors = trackConsole(page)
    await page.goto(base + '/en/notices')
    await hydrated(page.getByLabel('name'))
    await page.evaluate(() => (window.__softNav = true))
    await failTables(page)
    await page.getByTestId(link).click()
    await expect.poll(() => errors.some((e) => FAILED_TABLE.test(e))).toBe(true)
    for (const name of ['Grace', 'Edsger']) {
      await page.getByLabel('name').fill(name)
      await expect(page.getByTestId('greeting')).toHaveText(`Hello, ${name}!`)
      await expect(page.getByTestId('shop')).toHaveAttribute('href', '/en/shop')
    }
    await expect(page.getByTestId('notices-title')).toHaveText('Page not found')
    await expect(page).toHaveURL(/\/en\/notices$/)
    await page.getByTestId('browse-link').click()
    await expect(page.getByTestId('browse-title')).toHaveText('Visit the shop')
    expect(await page.evaluate(() => window.__softNav)).toBe(true)
  })
}

test('en: a page with a loading state keeps its server text when opened directly and its table never loads', async ({ page }) => {
  await failTables(page)
  const errors = trackConsole(page)
  const network = trackNetwork(page)
  await page.goto(base + '/en/waiting')
  await expect.poll(() => errors.some((e) => FAILED_TABLE.test(e))).toBe(true)
  await network.untilQuietAfterLoad()
  await expect(page.getByTestId('waiting-title')).toBeVisible()
  await expect(page.getByTestId('shop-heading')).toBeVisible()
  await expect(page.getByTestId('shop-heading')).toHaveText('Shop counter')
  await expect(page.getByTestId('waiting')).toHaveCount(0)
  await expect(page.getByTestId('dialect-error')).toHaveCount(0)
})

test('en: navigating to a page with a loading state whose table never loads shows that state, and going back works', async ({ page }) => {
  const errors = trackConsole(page)
  await page.goto(base + '/en/notices')
  await hydrated(page.getByLabel('name'))
  await page.evaluate(() => (window.__softNav = true))
  await failTables(page)
  await page.getByTestId('waiting-link').click()
  await expect.poll(() => errors.some((e) => FAILED_TABLE.test(e))).toBe(true)
  await expect(page).toHaveURL(/\/en\/waiting$/)
  await expect(page.getByTestId('waiting')).toBeVisible()
  await expect(page.getByTestId('template')).toHaveText('You are browsing in English')
  await expect(page.getByTestId('dialect-error')).toHaveCount(0)
  await page.goBack()
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Grace!')
  expect(await page.evaluate(() => window.__softNav)).toBe(true)
})

test('en: while a locale switch waits for its table the page keeps its locale, then changes completely', async ({ page }) => {
  const errors = trackConsole(page)
  await page.goto(base + '/en/notices')
  await hydrated(page.getByLabel('name'))
  await page.evaluate(() => (window.__softNav = true))
  const { held, release } = await holdTables(page)
  await page.getByTestId('soft-switch').click()
  await expect.poll(() => held.length).toBeGreaterThan(0)
  await page.getByLabel('name').fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Grace!')
  await expect(page.getByTestId('shop')).toHaveAttribute('href', '/en/shop')
  release()
  await expect(page.getByTestId('shop')).toHaveAttribute('href', '/nl/shop')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await page.getByLabel('name').fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  await page.getByTestId('notify').click()
  await expect(page.getByTestId('notice')).toHaveText('Terug naar home')
  expect(await page.evaluate(() => window.__softNav)).toBe(true)
  expect(errors).toEqual([])
})

const TABLE_TIMEOUT_REASON = 'timed out'
const LATE_ANSWER_MS = 60_000

async function holdTableTimeouts(page, { expireUpToMs = 0 } = {}) {
  await page.addInitScript(({ reason, expireUpToMs }) => {
    const schedule = window.setTimeout.bind(window)
    const held = []
    window.setTimeout = (fn, ms, ...args) => {
      if (!String(fn).includes(reason)) return schedule(fn, ms, ...args)
      return ms <= expireUpToMs ? schedule(fn, 0) : -held.push(fn)
    }
    window.__heldTableTimeouts = () => held.length
    window.__expireTableTimeouts = () => held.splice(0).map((fn) => fn()).length
  }, { reason: TABLE_TIMEOUT_REASON, expireUpToMs })
}

test('nl: a malformed table is reported in the console and the server text stays', async ({ page }) => {
  let served = 0
  const errors = trackConsole(page)
  await page.route(isTable, (route) => {
    served++
    return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'void "not a table"' })
  })
  await holdTableTimeouts(page)
  await page.goto(base + '/nl', { waitUntil: 'commit' })
  await expect.poll(() => errors.some((e) => e.includes('registered no messages')), { timeout: 0 }).toBe(true)
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await expect(page.getByTestId('dialect-error')).toHaveCount(0)
  expect(served).toBeGreaterThanOrEqual(1)
})

test('nl: a malformed page table is replaced by the fallback copies of its chunks', async ({ page, request }) => {
  const table = await homeTableUrl(request)
  const errors = trackConsole(page)
  const seen = trackResponses(page)
  await page.route('**' + table, (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: 'void "not a table"' })
  )
  await page.goto(base + '/nl')
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  await (await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))).click()
  await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')
  await expect.poll(() => seen.some((r) => FALLBACK_TABLE.test(r.pathname) && r.body.includes('Lazy geladen'))).toBe(true)
  expect(errors).toEqual([])
})

for (const locale of ['en', 'nl']) {
  test(`${locale}: pages, lazy chunks and navigation use hashed tables only, each fetched once`, { tag: '@cross-browser' }, async ({ page }) => {
    const requested = []
    page.on('request', (r) => isTable(new URL(r.url())) && requested.push(new URL(r.url()).pathname))
    const network = trackNetwork(page)
    await page.goto(`${base}/${locale}`)
    await (await hydrated(page.getByRole('button', { name: locale === 'nl' ? 'Laad lazy paneel' : 'Load lazy panel' }))).click()
    await expect(page.getByTestId('lazy-panel')).toBeVisible()
    await (await hydrated(page.getByTestId('shop-link'))).click()
    await expect(page.getByTestId('shop-title')).toBeVisible()
    await network.untilQuietAfterLoad()
    expect(requested.length).toBeGreaterThanOrEqual(3)
    expect(requested.filter((url) => FALLBACK_TABLE.test(url))).toEqual([])
    expect(new Set(requested).size).toBe(requested.length)
  })
}

test('nl: a table that never answers is reported as a timeout and the server text stays', async ({ page, request }) => {
  const table = await homeTableUrl(request)
  let requested = 0
  await page.route('**' + table, () => void requested++)
  await holdTableTimeouts(page)
  const errors = trackConsole(page)
  await page.goto(base + '/nl', { waitUntil: 'commit' })
  const error = page.getByTestId('dialect-error')
  await expect.poll(() => page.evaluate(() => window.__heldTableTimeouts()), { timeout: 0 }).toBeGreaterThan(0)
  await expect(error).toHaveCount(0)
  await page.evaluate(() => window.__expireTableTimeouts())
  await expect.poll(() => errors.some((e) => e.includes(TABLE_TIMEOUT_REASON)), { timeout: 0 }).toBe(true)
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await expect(error).toHaveCount(0)
  expect(requested).toBe(1)
})

test('nl: a table that answers late still gives a working page, without an error', async ({ page, request }) => {
  const table = await homeTableUrl(request)
  let requested = 0
  let answer
  const answered = new Promise((resolve) => (answer = resolve))
  await page.route('**' + table, async (route) => {
    requested++
    await answered
    await route.continue()
  })
  await holdTableTimeouts(page, { expireUpToMs: LATE_ANSWER_MS })
  const errors = trackConsole(page)
  await page.goto(base + '/nl', { waitUntil: 'commit' })
  const error = page.getByTestId('dialect-error')
  const stillWaiting = () => page.evaluate(() => window.__heldTableTimeouts() > 0)
  await expect.poll(async () => (await stillWaiting()) || (await error.count()) > 0, { timeout: 0 }).toBe(true)
  await expect(error).toHaveCount(0)
  answer()
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  await expect(error).toHaveCount(0)
  expect(requested).toBe(1)
  expect(errors).toEqual([])
})

test('nl: what the browser really downloads is what the build wrote', async ({ page }) => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { gzipSync } = await import('node:zlib')
  const dist = path.join(process.cwd(), '.next')
  const { servedAs } = JSON.parse(fs.readFileSync(path.join(dist, 'dialect-url-locale.json'), 'utf8'))
  const rewritten = Object.values(servedAs).map((rel) => '/_next/static/' + rel)
  const built = (pathname) => {
    if (!TABLE.test(pathname) && !rewritten.includes(decodeURI(pathname))) return null
    const body = fs.readFileSync(path.join(dist, decodeURI(pathname).replace('/_next/', '')))
    return { raw: body.length, gzip: gzipSync(body, { level: 9 }).length }
  }
  const reads = []
  const record = (req) => {
    const { pathname } = new URL(req.url())
    if (!built(pathname)) return
    reads.push(
      (async () => {
        const res = await req.response()
        const [sizes, body] = await Promise.all([req.sizes(), res.body()])
        return { pathname, raw: body.length, wire: sizes.responseBodySize, encoding: res.headers()['content-encoding'] }
      })()
    )
  }
  page.on('requestfinished', record)
  const network = trackNetwork(page)
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await (await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))).click()
  await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')
  await network.untilQuietAfterLoad()
  page.off('requestfinished', record)
  const seen = await Promise.all(reads)
  expect(seen.filter((s) => HOME_TABLE.test(s.pathname)).length).toBeGreaterThanOrEqual(2)
  for (const s of seen) {
    const p = built(s.pathname)
    expect(s.raw, s.pathname).toBe(p.raw)
    if (s.encoding === 'gzip') expect(Math.abs(s.wire - p.gzip), `${s.pathname} ${s.wire} vs ${p.gzip}`).toBeLessThanOrEqual(Math.max(64, p.gzip * 0.1))
  }
  expect(seen.some((s) => !HOME_TABLE.test(s.pathname))).toBe(true)
})

for (const [path, title, body, retry, searched] of [
  ['/none.png', 'Page not found', 'There is nothing at this address.', 'Search again', 'Still nothing'],
  ['/none.png/streamed', 'Page not found', 'There is nothing at this address.', 'Search again', 'Still nothing'],
  ['/none.png/gone', 'Page not found', 'There is nothing at this address.', 'Search again', 'Still nothing'],
  ['/none.png/literals', 'Page not found', 'There is nothing at this address.', 'Search again', 'Still nothing'],
  ['/pictures/none.png', 'Page not found', 'There is nothing at this address.', 'Search again', 'Still nothing'],
  ['/en/nope', 'Page not found', 'There is nothing at this address.', 'Search again', 'Still nothing'],
  ['/en/gone', 'Page not found', 'There is nothing at this address.', 'Search again', 'Still nothing'],
  ['/nl/gone', 'Pagina niet gevonden', 'Op dit adres staat niets.', 'Zoek opnieuw', 'Nog steeds niets'],
  ['/nl/nope', 'Pagina niet gevonden', 'Op dit adres staat niets.', 'Zoek opnieuw', 'Nog steeds niets'],
]) {
  test(`${path} renders the app's not-found page with working strings`, { tag: '@cross-browser' }, async ({ page }) => {
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const network = trackNetwork(page)
    const response = await page.goto(base + path)
    expect(response.status()).toBe(404)
    await expect(page.getByTestId('not-found')).toHaveText(title)
    await expect(page.locator('html')).toHaveAttribute('lang', path.startsWith('/nl/') ? 'nl' : 'en')
    await expect(page.getByText(body)).toBeVisible()
    await expect(page.getByTestId('search-again')).toHaveText(retry)
    await (await hydrated(page.getByTestId('search-again'))).click()
    await expect(page.getByTestId('search-again')).toHaveText(searched)
    await network.untilQuietAfterLoad()
    expect(await page.title()).toBe(`${title} | next-dialect`)
    expect(pageErrors).toEqual([])
  })
}

for (const [locale, { section, streamed, title, browse }] of Object.entries({
  en: { section: 'You are browsing in English', streamed: 'Loaded while you wait', title: 'Shop', browse: 'Visit the shop' },
  nl: { section: 'Je bekijkt de site in het Nederlands', streamed: 'Geladen terwijl je wacht', title: 'Winkel', browse: 'Naar de winkel' },
})) {
  test(`${locale}: templates keep their server text while navigating between pages`, async ({ page }) => {
    const errors = trackConsole(page)
    await page.goto(`${base}/${locale}/browse`)
    await expect(page.getByTestId('template')).toHaveText(section)
    await page.evaluate(() => (window.__softNav = true))
    await (await hydrated(page.getByTestId('streamed-link'))).click()
    await expect(page.getByTestId('streamed-template')).toHaveText(streamed)
    await expect(page.getByTestId('streamed-title')).toHaveText(title)
    await expect(page.getByTestId('template')).toHaveText(section)
    await (await hydrated(page.getByTestId('back-link'))).click()
    await expect(page.getByTestId('browse-title')).toHaveText(browse)
    await expect(page.getByTestId('template')).toHaveText(section)
    expect(await page.evaluate(() => window.__softNav)).toBe(true)
    expect(errors).toEqual([])
  })
}

test.describe('URL mode', { tag: '@cross-browser' }, () => {
  localeNavigationTests(
    (locale) => `${base}/${locale}`,
    (response) => new URL(response.url()).pathname === '/nl/prefetch'
  )
})
