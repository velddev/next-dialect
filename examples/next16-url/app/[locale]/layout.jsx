import { DialectScript } from 'next-dialect/url-locale'

export function generateStaticParams() {
  return [{ locale: 'en' }, { locale: 'nl' }]
}
export const dynamicParams = false

export default async function RootLayout({ children, params }) {
  const { locale } = await params
  return (
    <html lang={locale}>
      <head>
        <DialectScript locale={locale} />
      </head>
      <body>{children}</body>
    </html>
  )
}
