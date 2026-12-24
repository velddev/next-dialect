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
