import { test, expect } from '@playwright/test'

const SERVERS = [
  { name: 'next-dialect start', base: 'http://localhost:4620' },
  { name: 'next start + createDialectProxy', base: 'http://localhost:4631' },
]

for (const { name, base } of SERVERS) {
  test(`${name}: switching en -> nl -> en in one cached context hydrates each locale's own chunks`, async ({ page }) => {
    const errors = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    page.on('pageerror', (e) => errors.push(String(e)))

    await page.goto(base + '/en')
    await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
    await page.getByRole('button', { name: 'Load lazy panel' }).click()
    await expect(page.getByTestId('lazy-panel')).toContainText('Lazily loaded')

    await page.goto(base + '/nl')
    await expect(page.getByTestId('greeting')).toHaveText('Hallo, Ada!')
    await page.getByLabel('name').fill('Grace')
    await expect(page.getByTestId('greeting')).toHaveText('Hallo, Grace!')
    await page.getByRole('button', { name: 'Laad lazy paneel' }).click()
    await expect(page.getByTestId('lazy-panel')).toContainText('Lazy geladen')

    await page.goto(base + '/en')
    await page.getByLabel('name').fill('Ada')
    await expect(page.getByTestId('greeting')).toHaveText('Hello, Ada!')
    expect(errors).toEqual([])
  })
}
