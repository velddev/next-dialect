import Link from 'next/link'
import { t } from 'next-dialect'
import PlainMessages from '../../../components/PlainMessages'

export default function PlainPage() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <h1>{t('plain.title')}</h1>
      <PlainMessages />
      <Link href={`/${other}/plain`} data-testid="switch-link">
        {t('nav.switch')}
      </Link>
    </main>
  )
}
