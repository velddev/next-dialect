import { withDialect } from 'next-dialect/config'
import { createDialectProxy } from 'next-dialect/proxy'

const config = withDialect(
  { output: 'export' },
  {
    locales: ['en', 'nl'],
    messages: './messages',
    messagesPattern: '{locale}/messages.json',
    intlSources: ['next-intl', '@/i18n/translations'],
    types: { output: './types/dialect-messages.d.ts', nextIntlAppConfig: true },
  }
)
const output: 'export' = config.output

// @ts-expect-error
withDialect({}, {})

export const proxy = createDialectProxy({ localePrefix: 'as-needed' })
// @ts-expect-error
createDialectProxy({ localePrefix: 'never' })

export { output }
