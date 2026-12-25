'use client'

import Link from 'next/link'
import { getLocale, localeHref } from 'next-dialect'

export default function LocaleLink() {
  const locale = getLocale()
  return (
    <Link href={localeHref('/plain?from=locale#top')} lang={locale}>
      {new Intl.NumberFormat(locale).format(1234.5)}
    </Link>
  )
}
