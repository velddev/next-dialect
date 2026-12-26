const { dialectJest } = require('next-dialect/testing')

module.exports = dialectJest(
  {
    rootDir: __dirname,
    testEnvironment: 'jsdom',
    cacheDirectory: process.env.TESTING_APP_CACHE,
    testMatch: ['**/basket.test.jsx', '**/summary.test.ts'],
    transform: { '\\.[jt]sx?$': ['babel-jest', { presets: ['next/babel'] }] },
  },
  { dir: __dirname }
)
