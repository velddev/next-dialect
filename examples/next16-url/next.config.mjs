import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const here = path.dirname(fileURLToPath(import.meta.url))
const shim = path.join(here, 'turbopack-loader-shim.cjs')
const appSource = { all: [{ not: 'foreign' }, { not: { path: /node_modules/ } }] }
const rule = (target, bundle) => ({
  condition: { all: [appSource, bundle] },
  loaders: [{ loader: shim, options: { target } }],
})

export default withDialect(
  {
    turbopack: {
      root: path.join(here, '..', '..'),
      rules: { '*.{js,jsx}': [rule('client', 'browser'), rule('server', { not: 'browser' })] },
    },
  },
  {
    locales: ['en', 'nl'],
    defaultLocale: 'en',
    messages: '../app/messages',
    localePrefix: 'always',
    localeSource: 'url',
  }
)
