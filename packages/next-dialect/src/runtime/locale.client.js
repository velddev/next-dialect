import { useContext } from 'react'
import { __Ctx, clientState } from './client-state.js'
import { hrefForLocale } from './locale-href.js'

export function localeState() {
  if (typeof window === 'undefined') {
    // SSR render: per-request locale from the injected provider.
    const ctx = useContext(__Ctx)
    if (!ctx.locale) {
      throw new Error('[next-dialect] t used outside a locale-bound tree.')
    }
    return ctx
  }
  if (clientState) return clientState
  const lang = typeof document !== 'undefined' ? document.documentElement.lang : ''
  return { locale: lang, messages: null }
}

export function currentLocale() {
  if (process.env.DIALECT_URL_TABLES && typeof window !== 'undefined' && self.__DIALECT__?.L) {
    return self.__DIALECT__.L()
  }
  return localeState().locale
}

export function localeHref(href, locale) {
  return hrefForLocale(href, locale, currentLocale)
}
