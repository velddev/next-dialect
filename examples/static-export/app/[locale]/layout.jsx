const routeLocales = (process.env.EXPORT_ROUTE_LOCALES || 'en,nl').split(',')

export function generateStaticParams() {
  return routeLocales.map((locale) => ({ locale }))
}
export const dynamicParams = false

export default async function RootLayout({ children, params }) {
  const { locale } = await params
  return (
    <html lang={locale}>
      <body>{children}</body>
    </html>
  )
}
