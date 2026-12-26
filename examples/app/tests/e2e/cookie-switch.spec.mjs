import { test, expect } from '@playwright/test'
import { trackNetwork } from '../../../shared/network.mjs'
import { hydrated } from '../../../shared/hydrated.mjs'

async function readCacheUse(req) {
  const res = await req.response()
  const { 'if-none-match': sentEtag } = await req.allHeaders()
  const { 'cache-control': cacheControl = '' } = await res.allHeaders()
  const { responseBodySize } = await req.sizes()
  const revalidated = res.status() === 304 || (sentEtag && responseBodySize <= 0)
  return {
    pathname: new URL(req.url()).pathname,
    cacheControl,
    use: revalidated ? 'revalidated' : responseBodySize > 0 ? 'downloaded' : 'reused without asking',
  }
}

const base = `http://localhost:${process.env.E2E_SSR_PORT}`

test("next start: switching en -> nl -> en in one cached context hydrates each locale's own chunks", { tag: '@cross-browser' }, async ({ page }) => {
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

const LOCALE_IN_URL = /~([^~/]+)(?=\.js)/

function trackRequests(page) {
  const urls = []
  page.on('request', (req) => urls.push(req.url()))
  const chunks = () => urls.filter((url) => url.includes('/_next/static/'))
  return {
    documents: (path) => urls.filter((url) => url === base + path).length,
    localesOfChunks: () => [...new Set(chunks().flatMap((url) => url.match(LOCALE_IN_URL)?.[1] ?? []))],
    chunksUnderTwoUrls() {
      const urlsOf = Map.groupBy(new Set(chunks()), (url) => new URL(url).pathname.replace(LOCALE_IN_URL, ''))
      return [...urlsOf.values()].filter((same) => same.length > 1)
    },
    forget: () => urls.splice(0),
  }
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
  const name = await hydrated(page.getByLabel('name'))
  await name.clear()
  await name.fill('Grace')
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
  test(`next start, page ${kind}: Back and Forward across a locale switch show each document's own language`, { tag: '@cross-browser' }, async ({ page }) => {
    const errors = trackErrors(page)
    const requests = trackRequests(page)
    await recordShownGreetings(page)
    const shownGreetings = () => page.evaluate(() => [...window.shownGreetings])

    await page.goto(`${base}/en${path}`)
    await showsLocale(page, 'en')
    await opensLazyPanel(page, 'en')
    await page.goto(`${base}/nl${path}`)
    await showsLocale(page, 'nl')
    await opensLazyPanel(page, 'nl')

    requests.forget()
    await page.goBack()
    await expect(page).toHaveURL(`${base}/en${path}`)
    await showsLocale(page, 'en')
    await opensLazyPanel(page, 'en')
    expect(requests.documents(`/en${path}`)).toBe(1)
    expect(requests.localesOfChunks()).toEqual(['en'])
    expect(await shownGreetings()).toEqual(['Hello'])

    await page.goForward()
    await expect(page).toHaveURL(`${base}/nl${path}`)
    await showsLocale(page, 'nl')
    await opensLazyPanel(page, 'nl')
    expect(await shownGreetings()).toEqual(['Hallo'])
    expect(errors).toEqual([])
  })
}

test('next start: Back over two entries finds a chunk of another locale beside chunks of its own', { tag: '@cross-browser' }, async ({ page }) => {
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

test('next start: two tabs in different locales each load later chunks in their own language', { tag: '@cross-browser' }, async ({ page, context }) => {
  const errors = trackErrors(page)
  const requests = trackRequests(page)
  await page.goto(`${base}/en`)
  await showsLocale(page, 'en')

  const secondTab = await context.newPage()
  const secondTabErrors = trackErrors(secondTab)
  await secondTab.goto(`${base}/nl`)
  await showsLocale(secondTab, 'nl')

  await opensLazyPanel(page, 'en')
  await showsLocale(page, 'en')
  await opensLazyPanel(secondTab, 'nl')
  expect(requests.chunksUnderTwoUrls()).toEqual([])
  expect(requests.localesOfChunks()).toEqual(['en'])
  expect(errors).toEqual([])
  expect(secondTabErrors).toEqual([])
})

test('next start: no chunk is requested under two URLs over a first page, prefetches and client navigations', { tag: '@cross-browser' }, async ({ page }) => {
  const requests = trackRequests(page)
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
  expect(requests.chunksUnderTwoUrls()).toEqual([])
  expect(requests.localesOfChunks()).toEqual(['en'])
})

test('next start: prefetching another locale leaves the cookie with the current document', { tag: '@cross-browser' }, async ({ page, context }) => {
  const localeCookie = async () => (await context.cookies(base)).find(cookie => cookie.name === 'DIALECT_LOCALE')?.value
  const checkPage = async (locale) => {
    await expect(page).toHaveURL(`${base}/${locale}/plain`)
    await expect(page.getByTestId('plain-visitor')).toHaveText(TEXT[locale].visitor)
    await hydrated(page.getByTestId('plain-toggle'))
    expect(await localeCookie()).toBe(locale)
  }
  expect(await localeCookie()).toBeUndefined()
  const prefetch = page.waitForResponse(response =>
    response.request().resourceType() === 'fetch' && response.url().startsWith(`${base}/nl/plain?`) && response.ok()
  )
  await page.goto(`${base}/en/plain`)
  const response = await prefetch
  expect(await response.headerValue('set-cookie')).toBeNull()
  await checkPage('en')
  for (const locale of ['nl', 'en', 'nl', 'en']) {
    await page.getByTestId('switch-link').click()
    await checkPage(locale)
  }
  await page.goBack()
  await checkPage('nl')
})

test('next start: switching locale with next/link and Back shows only the language of the address', { tag: '@cross-browser' }, async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 180 })
  const errors = trackErrors(page)
  const shown = new Set()
  await page.exposeFunction('reportShown', (address, text) => shown.add(`${address} ${text}`))
  await page.addInitScript(() => {
    const report = () => {
      const visitor = document.querySelector('[data-testid=plain-visitor]')
      if (visitor?.getClientRects().length) window.reportShown(location.pathname, visitor.textContent)
    }
    window.recordVisibleLocale = report
    requestAnimationFrame(function frame() {
      report()
      requestAnimationFrame(frame)
    })
  })
  const showsPlainPage = async (locale, restoredScroll) => {
    await expect(page).toHaveURL(`${base}/${locale}/plain`)
    await expect(page.getByTestId('plain-visitor')).toHaveText(TEXT[locale].visitor)
    const toggle = await hydrated(page.getByTestId('plain-toggle'))
    if (restoredScroll !== undefined) await expect.poll(() => page.evaluate(() => scrollY)).toBe(restoredScroll)
    await toggle.click()
    await expect(toggle).toHaveText(TEXT[locale].opened)
  }
  await page.goto(`${base}/en/plain`)
  await showsPlainPage('en')
  const scroll = 30
  await page.evaluate(y => scrollTo(0, y), scroll)
  expect(await page.evaluate(() => scrollY)).toBe(scroll)
  await page.getByTestId('switch-link').click()
  await showsPlainPage('nl')
  const expected = [`/en/plain ${TEXT.en.visitor}`, `/nl/plain ${TEXT.nl.visitor}`]
  await expect.poll(() => [...shown].sort()).toEqual(expected)
  await page.evaluate(() => window.addEventListener('popstate', window.recordVisibleLocale))
  await page.goBack()
  await showsPlainPage('en', scroll)
  expect(errors).toEqual([])
  expect([...shown].sort()).toEqual(expected)
})
