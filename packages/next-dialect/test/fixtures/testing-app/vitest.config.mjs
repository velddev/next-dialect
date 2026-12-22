import { defineConfig } from 'vitest/config'
import { dialectVitest } from 'next-dialect/testing'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [dialectVitest()],
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['components/basket.test.jsx'],
    fsModuleCachePath: process.env.TESTING_APP_CACHE,
  },
})
