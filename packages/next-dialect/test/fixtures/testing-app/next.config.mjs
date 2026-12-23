import path from 'node:path'
import { withDialect } from 'next-dialect/config'

export default withDialect(
  {},
  {
    locales: ['en', 'nl'],
    messages: process.env.TESTING_APP_MESSAGES || path.join(import.meta.dirname, 'messages'),
    messagesPattern: '{locale}/messages.json',
    localeSource: 'url',
    timeZone: 'Asia/Tokyo',
    types: false,
  }
)
