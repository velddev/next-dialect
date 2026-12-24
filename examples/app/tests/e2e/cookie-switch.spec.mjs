import { test, expect } from '@playwright/test'
import { trackNetwork } from '../../../shared/network.mjs'

async function hydrated(locator) {
  await expect
    .poll(() => locator.evaluate((el) => Object.keys(el).some((key) => key.startsWith('__reactProps'))), {
      message: 'element was never hydrated',
    })
    .toBe(true)
  return locator
}

async function readCacheUse(req) {
  const res = await req.response()
  const { 'if-none-match': sentEtag } = await req.allHeaders()
  const { 'cache-control': cacheControl = '' } = await res.allHeaders()
  const { responseBodySize } = await req.sizes()
  const bodiless = responseBodySize <= 0
  return {
    pathname: new URL(req.url()).pathname,
    cacheControl,
    use: !bodiless ? 'downloaded' : sentEtag ? 'revalidated' : 'reused without asking',
  }
}

const base = `http://localhost:${process.env.E2E_SSR_PORT}`

test("next start: switching en -> nl -> en in one cached context hydrates each locale's own chunks", async ({ page }) => {
  const errors = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))

  await page.goto(base + '/en')
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
  await (await hydrated(page.getByRole('button', { name: 'Load lazy panel' }))).click()
  await expect(page.getByTestId('lazy-panel')).toContainText('Lazily loaded')

  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
  await (await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))).click()
  await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')

  await page.goto(base + '/en')
  await (await hydrated(page.getByLabel('name'))).fill('Ada')
  await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
  expect(errors).toEqual([])
})

test('next start: a same-locale repeat visit only revalidates the chunks that carry messages, with bodiless 304s', async ({ page }) => {
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  const reads = []
  const record = (req) => {
    if (new URL(req.url()).pathname.includes('/_next/static/')) reads.push(readCacheUse(req))
  }
  page.on('requestfinished', record)
  const network = trackNetwork(page)
  await page.goto(base + '/nl')
  await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
  await network.untilQuietAfterLoad()
  page.off('requestfinished', record)
  const seen = await Promise.all(reads)
  const revalidated = seen.filter((s) => s.use === 'revalidated')
  expect(revalidated.length).toBeGreaterThan(0)
  for (const s of revalidated) expect(s.cacheControl, s.pathname).toBe('private, no-cache')
  const byCookie = seen.filter((s) => s.cacheControl === 'private, no-cache')
  expect(byCookie.filter((s) => s.use !== 'revalidated')).toEqual([])
})

const TEXT = {
  en: { greeting: 'Hello, Grace!', lazyToggle: 'Load lazy panel', lazyPanel: 'Lazily loaded', visitor: 'Good to see you, Ada!', opened: 'The note is open' },
  nl: { greeting: 'Hallo, Grace!', lazyToggle: 'Laad lazy paneel', lazyPanel: 'Lazy geladen', visitor: 'Fijn je te zien, Ada!', opened: 'De notitie is open' },
}

function trackErrors(page) {
  const errors = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  return errors
}

function trackChunkUrls(page) {
  const urls = new Map()
  page.on('request', (req) => {
    const { origin, pathname, href } = new URL(req.url())
    if (pathname.includes('/_next/static/')) urls.set(origin + pathname, (urls.get(origin + pathname) || new Set()).add(href))
  })
  return { requestedUnderTwoUrls: () => [...urls.values()].filter((hrefs) => hrefs.size > 1).map((hrefs) => [...hrefs]) }
}

function recordShownGreetings(page) {
  return page.addInitScript(() => {
    window.shownGreetings = new Set()
    const record = () => {
      const greeting = document.querySelector('[data-testid=greeting]')
      if (greeting) window.shownGreetings.add(greeting.textContent.split(',')[0])
    }
    new MutationObserver(record).observe(document, { childList: true, subtree: true, characterData: true })
  })
}

async function showsLocale(page, locale) {
  await (await hydrated(page.getByLabel('name'))).fill('Grace')
  await expect(page.getByTestId('greeting')).toHaveText(TEXT[locale].greeting)
}

async function opensLazyPanel(page, locale) {
  await (await hydrated(page.getByRole('button', { name: TEXT[locale].lazyToggle }))).click()
  await expect(page.getByTestId('lazy-panel')).toContainText(TEXT[locale].lazyPanel)
}

for (const { kind, path } of [
  { kind: 'prerendered', path: '' },
  { kind: 'rendered per request', path: '/dynamic' },
]) {
  test(`next start, page ${kind}: Back and Forward across a locale switch show each document's own language`, async ({ page }) => {
    const errors = trackErrors(page)
    await recordShownGreetings(page)
    const shownGreetings = () => page.evaluate(() => [...window.shownGreetings])

    await page.goto(`${base}/en${path}`)
    await showsLocale(page, 'en')
    await opensLazyPanel(page, 'en')
    await page.goto(`${base}/nl${path}`)
    await showsLocale(page, 'nl')
    await opensLazyPanel(page, 'nl')

    await page.goBack()
    await expect(page).toHaveURL(`${base}/en${path}`)
    await showsLocale(page, 'en')
    await opensLazyPanel(page, 'en')
    expect(await shownGreetings()).toEqual(['Hello'])

    await page.goForward()
    await expect(page).toHaveURL(`${base}/nl${path}`)
    await showsLocale(page, 'nl')
    await opensLazyPanel(page, 'nl')
    expect(await shownGreetings()).toEqual(['Hallo'])
    expect(errors).toEqual([])
  })
}

test('next start: Back over two entries finds a chunk of another locale beside chunks of its own', async ({ page }) => {
  const errors = trackErrors(page)
  await page.goto(`${base}/en`)
  await showsLocale(page, 'en')
  await page.goto(`${base}/nl`)
  await showsLocale(page, 'nl')
  await page.goto(`${base}/en/plain`)
  await expect(page.getByTestId('plain-visitor')).toHaveText(TEXT.en.visitor)
  await hydrated(page.getByTestId('plain-toggle'))
  await page.evaluate(() => void setTimeout(() => history.go(-2)))
  await expect(page).toHaveURL(`${base}/en`)
  await showsLocale(page, 'en')
  expect(errors).toEqual([])
})

for (const { kind, sendsReferer } of [
  { kind: 'with the page address in the Referer', sendsReferer: true },
  { kind: 'with no Referer', sendsReferer: false },
]) {
  test(`next start: two tabs in different locales each load later chunks in their own language, ${kind}`, async ({ page, context }) => {
    const errors = trackErrors(page)
    const chunks = trackChunkUrls(page)
    await page.goto(`${base}/en`)
    await showsLocale(page, 'en')
    if (!sendsReferer) {
      await page.evaluate(() => {
        const policy = document.createElement('meta')
        policy.name = 'referrer'
        policy.content = 'no-referrer'
        document.head.append(policy)
      })
    }

    const secondTab = await context.newPage()
    const secondTabErrors = trackErrors(secondTab)
    await secondTab.goto(`${base}/nl`)
    await showsLocale(secondTab, 'nl')

    await opensLazyPanel(page, 'en')
    await showsLocale(page, 'en')
    await opensLazyPanel(secondTab, 'nl')
    if (sendsReferer) expect(chunks.requestedUnderTwoUrls()).toEqual([])
    expect(errors).toEqual([])
    expect(secondTabErrors).toEqual([])
  })
}

test('next start: no chunk is requested under two URLs over a first page, prefetches and client navigations', async ({ page }) => {
  const chunks = trackChunkUrls(page)
  const network = trackNetwork(page)
  await page.goto(`${base}/en/plain`)
  await hydrated(page.getByTestId('plain-toggle'))
  await network.untilQuietAfterLoad()
  await page.evaluate(() => (window.sameDocument = true))
  await page.getByTestId('formatted-link').click()
  await showsLocale(page, 'en')
  await opensLazyPanel(page, 'en')
  await page.goBack()
  await expect(page.getByTestId('plain-visitor')).toHaveText(TEXT.en.visitor)
  await page.goForward()
  await showsLocale(page, 'en')
  await network.untilQuietAfterLoad()
  expect(await page.evaluate(() => window.sameDocument)).toBe(true)
  expect(chunks.requestedUnderTwoUrls()).toEqual([])
})

test('next start: switching locale with next/link, and Back from it, ends in the language of the address', async ({ page }) => {
  const errors = trackErrors(page)
  const showsPlainPage = async (locale) => {
    await expect(page).toHaveURL(`${base}/${locale}/plain`)
    await expect(page.getByTestId('plain-visitor')).toHaveText(TEXT[locale].visitor)
    await expect(async () => {
      await page.getByTestId('plain-toggle').click()
      await expect(page.getByTestId('plain-toggle')).toHaveText(TEXT[locale].opened, { timeout: 1_000 })
    }).toPass()
  }
  await page.goto(`${base}/en/plain`)
  await showsPlainPage('en')
  await page.getByTestId('switch-link').click()
  await showsPlainPage('nl')
  await page.goBack()
  await showsPlainPage('en')
  expect(errors).toEqual([])
})
