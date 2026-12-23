const nextJest = require('next/jest')
const { dialectJest } = require('next-dialect/testing')

const createJestConfig = nextJest({ dir: __dirname })

module.exports = dialectJest(
  createJestConfig({
    rootDir: __dirname,
    testEnvironment: 'jsdom',
    cacheDirectory: process.env.TESTING_APP_CACHE,
  }),
  { dir: __dirname }
)
