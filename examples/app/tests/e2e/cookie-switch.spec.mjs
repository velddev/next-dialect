import { test, expect } from '@playwright/test'

async function hydrated(locator) {
  await expect
    .poll(() => locator.evaluate((el) => Object.keys(el).some((key) => key.startsWith('__reactProps'))), {
      message: 'element was never hydrated',
    })
    .toBe(true)
  return locator
}

const headerOf = (headers, name) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1] ?? ''

async function recordStaticReads(page) {
  const cdp = await page.context().newCDPSession(page)
  const received = new Map()
  const onWire = new Map()
  const fromMemoryCache = new Set()
  cdp.on('Network.requestServedFromCache', ({ requestId }) => fromMemoryCache.add(requestId))
  cdp.on('Network.responseReceivedExtraInfo', ({ requestId, statusCode, headers }) =>
    onWire.set(requestId, { status: statusCode, headers })
  )
  cdp.on('Network.responseReceived', ({ requestId, response, hasExtraInfo }) => {
    const { pathname } = new URL(response.url)
    if (pathname.includes('/_next/static/')) received.set(requestId, { pathname, headers: response.headers, hasExtraInfo })
  })
  await cdp.send('Network.enable')
  return async function finish() {
    const awaitingWire = () =>
      [...received]
        .filter(([id, { hasExtraInfo }]) => hasExtraInfo && !fromMemoryCache.has(id) && !onWire.has(id))
        .map(([, { pathname }]) => pathname)
    await expect.poll(awaitingWire, { message: 'responses whose status on the wire is unknown' }).toEqual([])
    await cdp.detach()
    return [...received].map(([id, { pathname, headers }]) => {
      const wire = onWire.get(id)
      return {
        pathname,
        wireStatus: wire ? wire.status : 'none, reused from cache',
        cacheControl: headerOf(wire ? wire.headers : headers, 'cache-control'),
      }
    })
  }
}

const SERVERS = [
  { name: 'next-dialect start', base: `http://localhost:${process.env.E2E_SSR_PORT}`, entryChunksByCookie: false },
  { name: 'next start + createDialectProxy', base: `http://localhost:${process.env.E2E_NEXT_PROXY_PORT}`, entryChunksByCookie: true },
]

for (const { name, base } of SERVERS) {
  test(`${name}: switching en -> nl -> en in one cached context hydrates each locale's own chunks`, async ({ page }) => {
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
}

for (const { name, base, entryChunksByCookie } of SERVERS) {
  test(`${name}: a same-locale repeat visit only revalidates the chunks that carry messages, with bodiless 304s`, async ({ page }) => {
    await page.goto(base + '/nl')
    await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
    const finishRecording = await recordStaticReads(page)
    await page.goto(base + '/nl')
    await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
    await page.waitForLoadState('networkidle')
    const seen = await finishRecording()
    const revalidated = seen.filter((s) => s.wireStatus === 304)
    if (entryChunksByCookie) expect(revalidated.length).toBeGreaterThan(0)
    else expect(revalidated).toEqual([])
    for (const s of revalidated) expect(s.cacheControl, s.pathname).toBe('private, no-cache')
    const byCookie = seen.filter((s) => s.cacheControl === 'private, no-cache')
    expect(byCookie.filter((s) => s.wireStatus !== 304)).toEqual([])
  })
}
