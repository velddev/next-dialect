import RootLayout from './[locale]/layout'
import NotFoundPage, { generateMetadata as notFoundMetadata } from './[locale]/404/page'

const params = Promise.resolve({ locale: 'en' })
const otherLocales = ['nl']
const basePath = process.env.EXPORT_BASE_PATH || ''

const openNotFoundPageOfAddress = `(function openNotFoundPageOfAddress(basePath, locales) {
  const [locale, page] = location.pathname.slice(basePath.length + 1).split('/')
  if (locales.includes(locale) && page !== '404') location.replace(basePath + '/' + locale + '/404')
})(${JSON.stringify(basePath)}, ${JSON.stringify(otherLocales)})`

export function generateMetadata(_, parent) {
  return notFoundMetadata({ params }, parent)
}

export default function GlobalNotFound() {
  return (
    <RootLayout params={params}>
      <script dangerouslySetInnerHTML={{ __html: openNotFoundPageOfAddress }} />
      <NotFoundPage params={params} />
    </RootLayout>
  )
}
