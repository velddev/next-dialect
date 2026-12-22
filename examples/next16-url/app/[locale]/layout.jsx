import { t } from 'next-dialect'

export function generateStaticParams() {
  return [{ locale: 'en' }, { locale: 'nl' }]
}

export async function generateMetadata() {
  return { title: { default: t('home.title'), template: '%s | next-dialect' }, manifest: '/site.webmanifest' }
}

export default async function RootLayout({ children, params }) {
  const { locale } = await params
  return (
    <html lang={locale}>
      <body>{children}</body>
    </html>
  )
}
