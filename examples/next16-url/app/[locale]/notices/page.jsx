import Link from 'next/link'
import { t } from 'next-dialect'
import Notices from '../../../components/Notices'

export default function NoticesPage() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <h1 data-testid="notices-title">{t('notFound.title')}</h1>
      <Notices />
      <Link href={`/${other}/notices`} prefetch={false} data-testid="soft-switch">
        {t('nav.switch')}
      </Link>
      <Link href={`/${t.locale}/shop`} prefetch={false} data-testid="shop-link">
        {t('nav.shop')}
      </Link>
      <Link href={`/${t.locale}/browse`} prefetch={false} data-testid="browse-link">
        {t('nav.dynamic')}
      </Link>
      <Link href={`/${t.locale}/waiting`} prefetch={false} data-testid="waiting-link">
        {t('nav.shop')}
      </Link>
    </main>
  )
}
