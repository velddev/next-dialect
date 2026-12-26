import { test, expect } from '@playwright/test'
import { hydrated } from '../../../shared/hydrated.mjs'

const base = `http://localhost:${process.env.E2E_PORT}`

test('the compiled language switch agrees with the HTML after hydration', async ({ page }) => {
  const response = await page.goto(base + '/en/compare')
  expect(await response.text()).toContain('href="/nl/compare"')
  const link = await hydrated(page.getByTestId('switch'))
  await expect(link).toHaveAttribute('href', '/nl/compare')
  await expect(page.getByText('English / EN')).toBeVisible()
  await expect(page.getByText('yes / 6')).toBeVisible()
  await link.click()
  await expect(page).toHaveURL(base + '/nl/compare')
  await hydrated(link)
  await expect(link).toHaveAttribute('href', '/en/compare')
  await expect(page.getByText('Dutch / NL')).toBeVisible()
  await expect(page.getByText('no / 6')).toBeVisible()
})
