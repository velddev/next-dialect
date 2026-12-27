import RootLayout from './[locale]/layout'
import NotFoundPage, { generateMetadata as notFoundMetadata } from './[locale]/404/page'

const params = Promise.resolve({ locale: 'en' })

export function generateMetadata(_, parent) {
  return notFoundMetadata({ params }, parent)
}

export default function GlobalNotFound() {
  return (
    <RootLayout params={params}>
      <NotFoundPage params={params} />
    </RootLayout>
  )
}
