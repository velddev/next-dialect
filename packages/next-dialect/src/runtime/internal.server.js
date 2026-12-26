// Imported only by the compiler-injected layout wrapper (RSC layer).
// Not public API.
import { createElement } from 'react'
import { preinit } from 'react-dom'
import { notFound } from 'next/navigation'
import { currentUrlLocaleState, segmentTableUrls } from '../url-locale.mjs'
import { preloadLazyChunksOf, serveChunksOfLocale } from './chunk-urls.server.js'
import { __bind, __boundLocale, __compiled } from './t.server.js'

export { createElement as el }
export { __boundLocale as boundLocale }
export { staticParams } from './static-params.js'

const localeInChunkUrls = () => process.env.DIALECT_LOCALE_SOURCE !== 'url' && process.env.NODE_ENV === 'production'

function followLocaleInChunkUrls() {
  if (!localeInChunkUrls()) return
  serveChunksOfLocale({
    param: process.env.DIALECT_PARAM || 'locale',
    locales: (process.env.DIALECT_LOCALES || '').split(','),
  })
}
followLocaleInChunkUrls()

export function bind(locale, params) {
  const bound = __bind(locale, params)
  followLocaleInChunkUrls()
  if (localeInChunkUrls()) preloadLazyChunksOf(bound)
  return bound
}

export function bindPage(locale, params) {
  const bound = bind(locale, params)
  if (bound !== locale) notFound()
  return bound
}

const isServerReference = (value) => value.$$typeof !== undefined

const metadataBoundBy = (bindLocale) => (generate, param) => {
  if (typeof generate !== 'function' || isServerReference(generate)) return generate
  return async (props, parent) => {
    const params = await props.params
    const bound = bindLocale(params && params[param], params)
    return generate(withBoundLocale(props, params, param, bound), parent)
  }
}

export const bindMetadata = metadataBoundBy(bind)
const bindUncachedPageMetadata = metadataBoundBy(bindPage)

const checkLocaleBeforeCache = (cached, param) =>
  new Proxy(cached, {
    async apply(target, self, args) {
      const params = await args[0].params
      bindPage(params && params[param], params)
      return Reflect.apply(target, self, args)
    },
  })

export function bindPageMetadata(generate, param) {
  const isCached = typeof generate === 'function' && isServerReference(generate)
  return isCached ? checkLocaleBeforeCache(generate, param) : bindUncachedPageMetadata(generate, param)
}

export function withBoundLocale(props, params, param, bound) {
  if (!params || params[param] === bound) return props
  const boundParams = { ...params, [param]: bound }
  const boundProps = { ...props, params: typeof props.params.then === 'function' ? Promise.resolve(boundParams) : boundParams }
  const router = props.children?.props
  if (router?.parallelRouterKey === 'children') {
    if (router.notFound == null) notFound()
    boundProps.children = router.notFound
  }
  return boundProps
}

export function notFoundDigest(locale, bound) {
  if (locale === bound) return undefined
  try {
    notFound()
  } catch (error) {
    return error.digest
  }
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
