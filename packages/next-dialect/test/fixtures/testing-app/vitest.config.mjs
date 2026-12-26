import { defineConfig } from 'vitest/config'
import { dialectVitest } from 'next-dialect/testing'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [dialectVitest()],
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    globals: true,
    projects: [
      { extends: true, test: { name: 'browser', environment: 'jsdom', include: ['components/basket.test.jsx'] } },
      { extends: true, test: { name: 'server', environment: 'node', include: ['components/summary.test.ts'] } },
    ],
    fsModuleCachePath: process.env.TESTING_APP_CACHE,
  },
})
