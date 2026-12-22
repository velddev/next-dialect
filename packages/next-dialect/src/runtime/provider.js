'use client'
// Internal context provider, injected by the compiler around the [locale]
// layout. Carries the locale (a tiny string) into the client tree; in dev
// it also carries the precompiled catalog for HMR-friendly runtime lookup.
import { createElement } from 'react'
import { __Ctx, __setClientState } from './t.client.js'
import { installUrlTables } from './url-tables.js'

export default function DialectProvider({ locale, messages, base, notFoundDigest, children }) {
  if (typeof window === 'undefined' && notFoundDigest) {
    throw Object.assign(new Error(notFoundDigest), { digest: notFoundDigest })
  }
  if (typeof window !== 'undefined') {
    __setClientState(locale, messages)
    if (base) installUrlTables(locale, base)
  }
  return createElement(__Ctx.Provider, { value: { locale, messages: messages || null } }, children)
}
