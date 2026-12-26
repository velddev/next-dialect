import { summary } from './summary.cjs'
import { t } from 'next-dialect'

test('CommonJS helpers and TypeScript callers agree under fake timers', () => {
  const runner = typeof vi === 'undefined' ? jest : vi
  runner.useFakeTimers()
  try {
    runner.setSystemTime(0)
    expect(t('basket.picked', { when: Date.now() })).toMatch(/^Picked at 9:00\sAM$/)
    expect(summary(2)).toMatchInlineSnapshot(`
      [
        "en",
        "2 apples",
        "Added",
      ]
    `)
  } finally {
    runner.useRealTimers()
  }
})

test('a local require stays under the caller’s control', () => {
  const load = (require: (name: string) => string) => require('next-dialect')
  expect(load((name) => name)).toBe('next-dialect')
})
