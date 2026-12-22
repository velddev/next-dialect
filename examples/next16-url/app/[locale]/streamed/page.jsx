import Link from 'next/link'
import { t } from 'next-dialect'

export const dynamic = 'force-dynamic'

export default function StreamedPage() {
  return (
    <main>
      <h1 data-testid="streamed-title">{t('shop.title')}</h1>
      <Link href={`/${t.locale}/browse`} data-testid="back-link">
        {t('nav.shop')}
      </Link>
    </main>
  )
}
