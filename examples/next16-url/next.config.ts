import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const standalone = process.env.STANDALONE === '1'

export default withDialect(
  {
    turbopack: { root: repoRoot },
    outputFileTracingRoot: repoRoot,
    ...(standalone && { output: 'standalone', distDir: '.next-standalone' }),
  },
  {
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: '../app/messages',
    messagesPattern: '{locale}/messages.json',
    localePrefix: 'always',
    localeSource: 'url',
    timeZone: 'Europe/Amsterdam',
  }
)
