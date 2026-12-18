import { useTranslations } from 'next-intl'

export function FromNextIntl() {
  const t = useTranslations('home')
  t('greeting', { name: 'Ada' })
  t('cart.items', { count: 3 })
  // @ts-expect-error
  t('nope')
  // @ts-expect-error
  t('greeting')
  // @ts-expect-error
  useTranslations('nope')
}
