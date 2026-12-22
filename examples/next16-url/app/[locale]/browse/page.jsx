import Link from 'next/link'
import { t } from 'next-dialect'

export default function BrowsePage() {
  return (
    <main>
      <h1 data-testid="browse-title">{t('nav.shop')}</h1>
      <Link href={`/${t.locale}/streamed`} data-testid="streamed-link">
        {t('nav.dynamic')}
      </Link>
    </main>
  )
}
