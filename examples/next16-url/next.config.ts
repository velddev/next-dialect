import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const standalone = process.env.STANDALONE === '1'

export default withDialect(
  {
    turbopack: { root: repoRoot },
    outputFileTracingRoot: repoRoot,
    output: standalone ? 'standalone' : undefined,
    distDir: process.env.EXAMPLE_DIST_DIR || (standalone ? '.next-standalone' : '.next'),
    deploymentId: process.env.EXAMPLE_DEPLOYMENT_ID || undefined,
    assetPrefix: process.env.EXAMPLE_ASSET_PREFIX || undefined,
  },
  {
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: path.join(repoRoot, 'examples', 'app', 'messages'),
    messagesPattern: '{locale}/messages.json',
    localePrefix: 'always',
    localeSource: 'url',
    compiler: process.env.EXAMPLE_COMPILER as 'babel' | undefined,
    timeZone: 'Europe/Amsterdam',
  }
)
