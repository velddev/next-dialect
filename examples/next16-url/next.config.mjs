import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default withDialect(
  { turbopack: { root: path.join(here, '..', '..') } },
  {
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: path.join(here, '..', 'app', 'messages'),
    messagesPattern: '{locale}/messages.json',
    localePrefix: 'always',
    localeSource: 'url',
    compiler: process.env.EXAMPLE_COMPILER,
  }
)
