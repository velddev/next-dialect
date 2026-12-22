import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default withDialect(
  {
    turbopack: { root: path.join(here, '..', '..') },
    distDir: process.env.EXAMPLE_DIST_DIR || '.next',
    deploymentId: process.env.EXAMPLE_DEPLOYMENT_ID || undefined,
    assetPrefix: process.env.EXAMPLE_ASSET_PREFIX || undefined,
  },
  {
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: '../app/messages',
    messagesPattern: '{locale}/messages.json',
    localePrefix: 'always',
    localeSource: 'url',
  }
)
