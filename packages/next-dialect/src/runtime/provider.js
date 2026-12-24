'use client'
// Internal context provider, injected by the compiler around the [locale]
// layout. Carries the locale (a tiny string) into the client tree; in dev
// it also carries the precompiled catalog for HMR-friendly runtime lookup.
import { createElement } from 'react'
import { __Ctx, __setClientState } from './client-state.js'
import { useChunkLocale } from './use-chunk-locale.js'
import { useUrlTables } from './use-url-tables.js'

export default function DialectProvider({ locale, messages, base, notFoundDigest, children }) {
  if (typeof window === 'undefined' && notFoundDigest) {
    throw Object.assign(new Error(notFoundDigest), { digest: notFoundDigest })
  }
  if (typeof window !== 'undefined') {
    __setClientState(locale, messages)
    if (process.env.DIALECT_URL_TABLES) useUrlTables(locale, base)
    else useChunkLocale(locale)
  }
  return createElement(__Ctx.Provider, { value: { locale, messages: messages || null, base } }, children)
}
