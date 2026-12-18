import type { ReactNode } from 'react'
import { t } from 'next-dialect'

const title: string = t('title')
const greeting: string = t('home.greeting', { name: 'Ada' })
t('home.greeting', { name: 3 })
t('home.cart.items', { count: 2 })
t('home.cart.total', { amount: 9.5, due: new Date() })
t('home.cart.total', { amount: 9.5, due: Date.now() })
t('home.rank', { place: 2 })
t('plan.current', { tier: 'pro' })
t('plan.current', { tier: 'enterprise' })
t('plan.strict', { tier: 'team' })
t('plan.count', { n: 4 })

// @ts-expect-error
t('home.nope')
// @ts-expect-error
t('home')
// @ts-expect-error
t('title', { name: 'x' })
// @ts-expect-error
t('home.greeting')
// @ts-expect-error
t('home.greeting', {})
// @ts-expect-error
t('home.greeting', { nam: 'Ada' })
// @ts-expect-error
t('home.cart.items', { count: '2' })
// @ts-expect-error
t('home.cart.total', { amount: 1, due: '2026-01-01' })
// @ts-expect-error
t('plan.strict', { tier: 'free' })
// @ts-expect-error
t('legal.terms', { name: 'Ada' })
// @ts-expect-error
t('home.greeting', { name: 'Ada', link: (chunks: ReactNode) => chunks })

const rich: ReactNode = t.rich('legal.terms', {
  name: <em>Ada</em>,
  link: (chunks) => <a href="/terms">{chunks}</a>,
})
t.rich('legal.plain', { b: (chunks) => <b>{chunks}</b> })
t.rich('title')
t.rich('home.cart.items', { count: 1 })
// @ts-expect-error
t.rich('legal.terms', { name: 'Ada' })
// @ts-expect-error
t.rich('legal.nope')

const s = 'active' as string
t.dynamic(`status.${s}`)
const locale: string = t.locale

const plan = 'current' as 'current' | 'strict'
t(`plan.${plan}`, { tier: 'pro' })

export { title, greeting, rich, locale }

const anyStatus = 'active' as string
t(`plan.${anyStatus}`, { tier: 'pro', n: 1 })
// @ts-expect-error
t(`plan.${anyStatus}`, { tier: 'pro' })
t(`home.cart.${anyStatus}`, { count: 1, amount: 2, due: 0 })
t.rich(`legal.${anyStatus}`, { name: 'x', link: (c) => c, b: (c) => c })
// @ts-expect-error
t.rich(`legal.${anyStatus}`, { name: 'x', link: (c) => c })
t.dynamic(anyStatus, undefined, 'plan.')
// @ts-expect-error
t(`nope.${anyStatus}`)
// @ts-expect-error
t(anyStatus)
