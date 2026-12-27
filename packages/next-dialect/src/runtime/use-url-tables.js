import { use, useInsertionEffect, useLayoutEffect } from 'react'
import { holdTurbopackChunks, holdWebpackChunks } from './chunk-tables.js'
import { __Ctx } from './client-state.js'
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
    holdTurbopackChunks(Object.getPrototypeOf(__turbopack_context__), announcedSettled)
  } else if (__webpack_require__.f) {
    holdWebpackChunks(__webpack_require__.f, announcedSettled, __webpack_require__.u)
  }
}

export function useUrlTables(locale, base) {
  const tables = base && installUrlTables(locale, base, currentTree)
  if (tables) holdChunksUntilTablesSettle(tables)
  const commitLocale = () => {
    if (tables) tables.committed = tables.rendering = { locale, base }
  }
  useInsertionEffect(commitLocale, [locale, base])
  useLayoutEffect(commitLocale, [locale, base])
}
