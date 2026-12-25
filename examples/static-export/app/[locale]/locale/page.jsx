import { getLocale, localeHref } from 'next-dialect'
import LocaleLink from '../../../../app/components/LocaleLink'

export default function LocalePage() {
  const locale = getLocale()
  const month = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(0)
  return (
    <main lang={locale} data-href={localeHref('/plain?from=locale#top')}>
      <h1>{month}</h1>
      <LocaleLink />
    </main>
  )
}
