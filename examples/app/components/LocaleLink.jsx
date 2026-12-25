'use client'

import Link from 'next/link'
import { localeHref, t } from 'next-dialect'

export default function LocaleLink() {
  const locale = t.locale
  return (
    <Link href={localeHref('/plain?from=locale#top')} lang={locale}>
      {new Intl.NumberFormat(locale).format(1234.5)}
    </Link>
  )
}
