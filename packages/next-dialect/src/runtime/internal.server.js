// Imported only by the compiler-injected layout wrapper (RSC layer).
// Not public API.
import { createElement } from 'react'
import { preinit } from 'react-dom'
import { currentUrlLocaleState, segmentTableUrls } from '../url-locale.mjs'
import { __bind, __compiled } from './t.server.js'

export { createElement as el }
export { default as Provider } from './provider.js'
export { staticParams } from './static-params.js'

export function bind(locale) {
  return __bind(locale)
}

// Dev only: the catalog crosses to the client for HMR runtime lookup.
// Prod client bundles get their strings inlined and ship no catalog.
export function dev(locale) {
  return process.env.NODE_ENV === 'development' ? __compiled(locale) : undefined
}

const urlMode = () => process.env.DIALECT_LOCALE_SOURCE === 'url' && process.env.NODE_ENV !== 'development'

export function assets(locale, segment) {
  if (!urlMode()) return
  for (const src of segmentTableUrls(currentUrlLocaleState(), locale, segment)) {
    preinit(src, { as: 'script' })
  }
}

export function base(locale) {
  if (!urlMode()) return undefined
  const state = currentUrlLocaleState()
  return (state && state.bases[locale]) || undefined
}
