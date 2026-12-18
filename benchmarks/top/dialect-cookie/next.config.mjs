import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'
import { LOCALES, DEFAULT_LOCALE } from '../locales.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

export default withDialect(
  { turbopack: { root: path.join(here, '..', '..', '..') } },
  {
    locales: LOCALES,
    defaultLocale: DEFAULT_LOCALE,
    messages: '../messages',
    messagesPattern: '{locale}/messages.json',
    localePrefix: 'always',
    localeSource: 'cookie',
  }
)
