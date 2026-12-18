import { test, expect } from '@playwright/test'
import { runPort } from '../ports.mjs'

async function hydrated(locator) {
  await expect
    .poll(() => locator.evaluate((el) => Object.keys(el).some((key) => key.startsWith('__reactProps'))), {
      message: 'element was never hydrated',
    })
    .toBe(true)
  return locator
}

const SERVERS = [
  { name: 'next-dialect start', base: `http://localhost:${runPort('SSR')}`, entryChunksByCookie: false },
  { name: 'next start + createDialectProxy', base: `http://localhost:${runPort('NEXT_PROXY')}`, entryChunksByCookie: true },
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
    const reads = []
    const record = (req) => {
      const { pathname } = new URL(req.url())
      if (!pathname.includes('/_next/static/')) return
      reads.push(
        req.response().then((res) => ({ pathname, status: res.status(), cacheControl: res.headers()['cache-control'] || '' }))
      )
    }
    page.on('requestfinished', record)
    await page.goto(base + '/nl')
    await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
    await page.waitForLoadState('networkidle')
    page.off('requestfinished', record)
    const seen = await Promise.all(reads)
    const revalidated = seen.filter((s) => s.status === 304)
    if (entryChunksByCookie) expect(revalidated.length).toBeGreaterThan(0)
    else expect(revalidated).toEqual([])
    for (const s of revalidated) expect(s.cacheControl, s.pathname).toBe('private, no-cache')
    const refetched = seen.filter((s) => s.status === 200 && s.cacheControl === 'private, no-cache')
    expect(refetched.map((s) => s.pathname)).toEqual([])
  })
}
