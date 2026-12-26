import { expect } from '@playwright/test'

export async function hydrated(locator) {
  await expect
    .poll(() => locator.evaluate((el) => Object.keys(el).some((key) => key.startsWith('__reactProps'))), {
      message: 'element was never hydrated',
    })
    .toBe(true)
  return locator
}
