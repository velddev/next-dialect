import { useLayoutEffect } from 'react'
import { chunkForLocale } from '../chunk-name.mjs'

const RELOAD_WAIT_MS = 5000
let documentLocale

const chunkLocales = (process.env.DIALECT_CHUNK_LOCALES || '').split(',')

const inDocumentLocale = (chunk) =>
  typeof chunk === 'string' ? chunkForLocale(chunk, documentLocale, chunkLocales) : { ...chunk, path: chunkForLocale(chunk.path, documentLocale, chunkLocales) }

function mapFirstArgument(loader, method) {
  const load = loader[method]
  loader[method] = function (chunk) {
    return load.call(this, inDocumentLocale(chunk))
  }
}

function loadChunksInDocumentLocale() {
  if (process.env.TURBOPACK) {
    const loader = Object.getPrototypeOf(__turbopack_context__)
    mapFirstArgument(loader, 'l')
    mapFirstArgument(loader, 'L')
  } else {
    const nameOf = __webpack_require__.u
    __webpack_require__.u = (id) => inDocumentLocale(nameOf(id))
  }
}

function hideUntilReload() {
  const root = document.documentElement
  const { style } = document.body
  const display = style.display
  if (display === 'none') return
  const minHeight = root.style.minHeight
  root.style.minHeight = root.scrollHeight + 'px'
  style.display = 'none'
  setTimeout(() => {
    style.display = display
    root.style.minHeight = minHeight
  }, RELOAD_WAIT_MS)
}

function hideOnLocaleTraversal() {
  const base = process.env.__NEXT_ROUTER_BASEPATH || ''
  const prefix = location.pathname.slice(base.length + 1).split('/', 1)[0]
  const target = process.env.DIALECT_PATH_LOCALES?.split(',').includes(prefix) ? prefix : process.env.DIALECT_UNPREFIXED
  if (target && target !== documentLocale) hideUntilReload()
}

export function useDocumentLocale(locale) {
  if (!documentLocale) {
    documentLocale = locale
    loadChunksInDocumentLocale()
  }
  useLayoutEffect(() => {
    if (locale !== documentLocale) {
      hideUntilReload()
      location.reload()
      return
    }
    window.addEventListener('popstate', hideOnLocaleTraversal, true)
    return () => window.removeEventListener('popstate', hideOnLocaleTraversal, true)
  }, [locale])
}
