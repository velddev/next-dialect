import path from 'node:path'
import { fileURLToPath } from 'node:url'
import createNextIntlPlugin from 'next-intl/plugin'

const here = path.dirname(fileURLToPath(import.meta.url))

export default createNextIntlPlugin('../next-intl-i18n/request.js')({
  turbopack: { root: path.join(here, '..', '..', '..') },
})
