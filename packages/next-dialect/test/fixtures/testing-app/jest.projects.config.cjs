const nextJest = require('next/jest')
const { dialectJest } = require('next-dialect/testing')

const project = nextJest({ dir: __dirname })({
  rootDir: __dirname,
  testEnvironment: 'jsdom',
  cacheDirectory: process.env.TESTING_APP_CACHE,
})

module.exports = dialectJest({ rootDir: __dirname, projects: [project] }, { dir: __dirname })
