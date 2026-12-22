import Link from 'next/link'
import { t } from 'next-dialect'
import Demo from '../../../app/components/Demo'

export default function Page() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <h1>{t('home.title')}</h1>
      <p>{t('home.subtitle')}</p>
      <Demo />
      <p>
        <Link href={`/${other}`} prefetch={false} data-testid="locale-switch">
          {t('nav.switch')}
        </Link>{' '}
        <Link href={`/${t.locale}/shop`} data-testid="shop-link">
          {t('nav.shop')}
        </Link>
      </p>
    </main>
  )
}
