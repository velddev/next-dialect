import Link from 'next/link'
import { t } from 'next-dialect'
import PlainMessages from '../../../../app/components/PlainMessages'

export function generateMetadata() {
  return { title: t('notFound.title'), robots: { index: false } }
}

export default function NotFoundPage() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <h1 data-testid="not-found-title">{t('notFound.title')}</h1>
      <p>{t('notFound.body')}</p>
      <PlainMessages />
      <p>
        <Link href={`/${t.locale}/shop`} data-testid="shop-link">
          {t('nav.shop')}
        </Link>{' '}
        <Link href={`/${other}`} prefetch={false} data-testid="locale-switch">
          {t('nav.switch')}
        </Link>
      </p>
    </main>
  )
}
