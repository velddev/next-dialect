// Browser + SSR-of-client-components implementation of t.
//
// In production browsers every t(...) call site is compiled away, so the
// lookup path below runs only in dev (catalog via provider) and during SSR
// (locale via context, catalog via the server-populated registry). In the
// browser the locale is invariant per document, so t needs no hooks and works
// in event handlers and plain functions.
import { useContext } from 'react'
import { __Ctx, clientState } from './client-state.js'
import { isBuiltIn } from './fill.js'
import { __fmt, __icu, reportMissingKey } from './format.js'
import { __icuRich } from './rich.js'

function env() {
  if (typeof window === 'undefined') {
    // SSR render: per-request locale from the injected provider.
    const ctx = useContext(__Ctx)
    if (!ctx.locale) {
      throw new Error('[next-dialect] t used outside a locale-bound tree.')
    }
    const reg = globalThis.__DIALECT_MSGS__
    return { locale: ctx.locale, messages: ctx.messages || (reg && reg[ctx.locale]) || null }
  }
  if (clientState) return clientState
  const lang = typeof document !== 'undefined' ? document.documentElement.lang : ''
  return { locale: lang, messages: null }
}

function lookup(key, prefix = '') {
  const { locale, messages } = env()
  if (process.env.NODE_ENV === 'production' && typeof window !== 'undefined' && !messages) {
    throw new Error("[next-dialect] Uncompiled browser translation. Use a static import from 'next-dialect'.")
  }
  const entry = messages && String(key).startsWith(prefix) && !isBuiltIn(messages, key) ? messages[key] : undefined
  if (typeof window === 'undefined' || process.env.NODE_ENV === 'development') {
    if (messages && entry == null) reportMissingKey(key, locale)
  }
  return { locale, entry }
}

function format({ locale, entry }, key, params) {
  if (entry == null) return key
  return Array.isArray(entry) ? __icu(entry, params, locale) : __fmt(entry, params)
}

export function t(key, params) {
  return format(lookup(key), key, params)
}

// Same message, evaluated into React children so tag callbacks can wrap them.
t.rich = (key, params) => {
  const { locale, entry } = lookup(key)
  if (entry == null) return key
  return __icuRich(entry, params, locale)
}

// Escape hatch for unbounded keys. At runtime it is just t(); the difference
// is at build time, where the compiler inlines the bounded catalog.
t.dynamic = (key, params, prefix) => format(lookup(key, prefix), key, params)

Object.defineProperty(t, 'locale', { get: () => env().locale })
