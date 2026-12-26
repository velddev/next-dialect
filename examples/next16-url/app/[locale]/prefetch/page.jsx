'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { t } from 'next-dialect'
import Demo from '../../../../app/components/Demo'

export default function PrefetchPage() {
  const { locale } = useParams()
  const other = locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <Link href={`/${other}/prefetch`} data-testid="locale-switch">
        {t('nav.switch')}
      </Link>
      <Demo />
    </main>
  )
}
