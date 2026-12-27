import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default withDialect(
  {
    output: 'export',
    experimental: { globalNotFound: true },
    basePath: process.env.EXPORT_BASE_PATH || undefined,
    distDir: process.env.EXPORT_DIST_DIR || undefined,
    trailingSlash: process.env.EXPORT_TRAILING_SLASH === '1',
    turbopack: { root: path.join(here, '..', '..') },
  },
  {
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: '../app/messages',
    messagesPattern: '{locale}/messages.json',
  }
)
