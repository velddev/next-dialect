'use client'

import Link from 'next/link'
import { t } from 'next-dialect'

export default function Compare() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  const locale = t.locale
  let language
  switch (locale) {
    case 'en':
      language = 'English'
      break
    case 'nl':
      language = 'Dutch'
      break
  }
  return (
    <main>
      <Link href={`/${other}/compare`} data-testid="switch">{other}</Link>
      <p>{language} / {{ en: 'EN', nl: 'NL' }[t.locale]}</p>
      <p>{t('status.active') === 'Active' ? 'yes' : 'no'} / {t('status.active').length}</p>
    </main>
  )
}
