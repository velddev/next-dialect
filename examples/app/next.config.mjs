import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withDialect } from 'next-dialect/config'

const standalone = process.env.STANDALONE === '1'
const ssr = standalone || process.env.DIALECT_SSR === '1'
const locales = ['en', 'nl']
const here = path.dirname(fileURLToPath(import.meta.url))
const FLAT_MESSAGES = './.dialect/flat-messages'

function writeFlatCatalogs() {
  const out = path.join(here, FLAT_MESSAGES)
  fs.mkdirSync(out, { recursive: true })
  for (const locale of locales) {
    const source = fs.readFileSync(path.join(here, 'messages', locale, 'messages.json'), 'utf8')
    const target = path.join(out, locale + '.json')
    if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== source) fs.writeFileSync(target, source)
  }
}

if (ssr) writeFlatCatalogs()

export default withDialect(
  {
    // Two flows from one app:
    //  - default: static export -> per-locale trees in dist/
    //  - DIALECT_SSR=1: server build + `next-dialect start` (bundle proxy);
    //    the *.ssr.jsx pages (force-dynamic, ISR) exist only in this flow.
    output: standalone ? 'standalone' : ssr ? undefined : 'export',
    ...(standalone && { distDir: '.next-standalone', env: { DIALECT_SSR: '1', DIALECT_NEXT_PROXY: '1' } }),
    pageExtensions: ssr ? ['ssr.jsx', 'jsx', 'js'] : ['jsx', 'js'],
  },
  {
    locales,
    defaultLocale: 'en',
    messages: ssr ? FLAT_MESSAGES : './messages',
    messagesPattern: ssr ? '{locale}.json' : '{locale}/messages.json',
    localePrefix: 'always',
    timeZone: 'Europe/Amsterdam',
    compiler: 'loader', // keeps Next on SWC; 'babel' also available
  }
)
