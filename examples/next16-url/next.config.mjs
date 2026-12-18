import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default withDialect(
  { turbopack: { root: path.join(here, '..', '..') } },
  {
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: '../app/messages',
    localePrefix: 'always',
    localeSource: 'url',
  }
)
