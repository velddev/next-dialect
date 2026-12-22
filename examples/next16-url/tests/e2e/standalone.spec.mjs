import { test, expect } from '@playwright/test'

const base = `http://localhost:${process.env.E2E_STANDALONE_PORT}`

async function hydrated(locator) {
  await expect
    .poll(() => locator.evaluate((el) => Object.keys(el).some((key) => key.startsWith('__reactProps'))), {
      message: 'element was never hydrated',
    })
    .toBe(true)
  return locator
}

for (const { kind, path } of [
  { kind: 'prerendered', path: '' },
  { kind: 'rendered at runtime', path: '/dynamic' },
]) {
  test(`moved standalone server, page ${kind}: hydrates and switches en -> nl -> en by link`, async ({ page }) => {
    const errors = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    page.on('pageerror', (e) => errors.push(String(e)))

    await page.goto(`${base}/en${path}`)
    await (await hydrated(page.getByLabel('name'))).fill('Grace')
    await expect(page.getByTestId('greeting')).toHaveText('Hello, Grace!')

    await (await hydrated(page.getByRole('link', { name: 'View in Dutch' }))).click()
    await expect(page).toHaveURL(`${base}/nl${path}`)
    await (await hydrated(page.getByLabel('name'))).fill('Grace')
    await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
    await (await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))).click()
    await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')

    await (await hydrated(page.getByRole('link', { name: 'View in English' }))).click()
    await expect(page).toHaveURL(`${base}/en${path}`)
    await (await hydrated(page.getByLabel('name'))).fill('Grace')
    await expect(page.getByTestId('greeting')).toHaveText('Hello, Grace!')
    expect(errors).toEqual([])
  })
}
