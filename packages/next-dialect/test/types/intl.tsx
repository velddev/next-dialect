import type { ReactNode } from 'react'
import { useTranslations, getTranslations } from 'next-dialect/intl'

export function Widget() {
  const t = useTranslations('home')
  const greeting: string = t('greeting', { name: 'Ada' })
  t('cart.items', { count: 1 })
  // @ts-expect-error
  t('home.greeting', { name: 'Ada' })
  // @ts-expect-error
  t('greeting')
  // @ts-expect-error
  t('title')
  const raw: string = t.raw('greeting')
  const subtree: Record<string, unknown> = t.raw('cart')
  // @ts-expect-error
  t.raw('missing')
  const exists: boolean = t.has('anything.at.all')
  return [greeting, raw, subtree, exists]
}

export function Nested() {
  const t = useTranslations('home.cart')
  t('items', { count: 2 })
  // @ts-expect-error
  t('items', { count: 'two' })
  // @ts-expect-error
  useTranslations('home.greeting')
  // @ts-expect-error
  useTranslations('nope')
}

export function Root() {
  const t = useTranslations()
  t('title')
  t('home.greeting', { name: 'x' })
}

export async function Server({ locale }: { locale: string }) {
  const t = await getTranslations('legal')
  const node: ReactNode = t.rich('terms', { name: 'Ada', link: (c) => <a>{c}</a> })
  // @ts-expect-error
  t('plain')
  const meta = await getTranslations({ locale, namespace: 'plan' })
  meta('current', { tier: 'team' })
  // @ts-expect-error
  meta('strict', { tier: 'x' })
  const root = await getTranslations({ locale })
  root('title')
  // @ts-expect-error
  await getTranslations({ locale, namespace: 'nope' })
  return node
}

export function Bounded({ key }: { key: string }) {
  const t = useTranslations('plan')
  t(key, { tier: 'pro', n: 1 })
  t(`cu${key}`, { tier: 'pro' })
  t.raw(key)
  const c = useTranslations('home.cart')
  // @ts-expect-error
  c(`nope.${key}`)
  // @ts-expect-error
  c(key)
}
