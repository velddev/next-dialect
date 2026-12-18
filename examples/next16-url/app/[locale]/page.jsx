import Link from 'next/link'
import { t } from 'next-dialect'
import Demo from '../../../app/components/Demo'

export default function Page() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <h1>{t('home.title')}</h1>
      <Demo />
      <p>
        <a href={`/${other}`}>{t('nav.switch')}</a> <a href={`/${t.locale}/dynamic`}>{t('nav.dynamic')}</a>{' '}
        <Link href={`/${t.locale}/shop`} data-testid="shop-link">
          {t('nav.shop')}
        </Link>
      </p>
    </main>
  )
}
