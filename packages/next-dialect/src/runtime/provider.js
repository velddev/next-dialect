'use client'
// Internal context provider, injected by the compiler around the [locale]
// layout. Carries the locale (a tiny string) into the client tree; in dev
// it also carries the precompiled catalog for HMR-friendly runtime lookup.
import { createElement, use, useInsertionEffect, useLayoutEffect } from 'react'
import { __Ctx, __setClientState } from './t.client.js'
import { holdTurbopackChunks, holdWebpackChunks } from './chunk-tables.js'
import { installUrlTables } from './url-tables.js'

function currentTree() {
  try {
    const bound = use(__Ctx)
    return bound.base && bound
  } catch {}
}

let holdsChunks = false
function holdChunksUntilTablesSettle({ announcedSettled }) {
  if (holdsChunks) return
  holdsChunks = true
  if (process.env.TURBOPACK) {
    const chunks = globalThis[process.env.DIALECT_TURBOPACK_CHUNKS]
    if (chunks) holdTurbopackChunks(chunks, announcedSettled)
  } else if (__webpack_require__.f) holdWebpackChunks(__webpack_require__.f, announcedSettled)
}

export default function DialectProvider({ locale, messages, base, notFoundDigest, children }) {
  if (typeof window === 'undefined' && notFoundDigest) {
    throw Object.assign(new Error(notFoundDigest), { digest: notFoundDigest })
  }
  if (typeof window !== 'undefined') {
    __setClientState(locale, messages)
    const tables = base && installUrlTables(locale, base, currentTree)
    if (tables) holdChunksUntilTablesSettle(tables)
    const commitLocale = () => {
      if (tables) tables.committed = tables.rendering = { locale, base }
    }
    useInsertionEffect(commitLocale, [locale, base])
    useLayoutEffect(commitLocale, [locale, base])
  }
  return createElement(__Ctx.Provider, { value: { locale, messages: messages || null, base } }, children)
}
