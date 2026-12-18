import { getRequestConfig } from 'next-intl/server'
import { hasLocale } from 'next-intl'
import { routing } from './routing.js'

function withFallback(fallback, own) {
  const out = { ...fallback }
  for (const [key, value] of Object.entries(own)) {
    out[key] = value && typeof value === 'object' && fallback[key] ? withFallback(fallback[key], value) : value
  }
  return out
}

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale
  const fallback = (await import(`../messages/${routing.defaultLocale}/messages.json`)).default
  if (locale === routing.defaultLocale) return { locale, messages: fallback }
  const own = (await import(`../messages/${locale}/messages.json`)).default
  return { locale, messages: withFallback(fallback, own) }
})
