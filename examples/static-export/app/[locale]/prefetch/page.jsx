import Link from 'next/link'
import { t } from 'next-dialect'
import Demo from '../../../../app/components/Demo'

export function generateMetadata() {
  return { title: t('home.title') }
}

export default function PrefetchPage() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <Link href={`/${other}/prefetch`} data-testid="locale-switch">
        {t('nav.switch')}
      </Link>
      <Demo />
    </main>
  )
}
