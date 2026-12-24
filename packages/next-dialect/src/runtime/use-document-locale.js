import { useLayoutEffect } from 'react'
import { chunkForLocale } from '../chunk-name.mjs'

const RELOAD_WAIT_MS = 5000
let documentLocale

const inDocumentLocale = (chunk) =>
  typeof chunk === 'string' ? chunkForLocale(chunk, documentLocale) : { ...chunk, path: chunkForLocale(chunk.path, documentLocale) }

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

function reloadHidden() {
  const { style } = document.documentElement
  style.visibility = 'hidden'
  setTimeout(() => (style.visibility = ''), RELOAD_WAIT_MS)
  location.reload()
}

export function useDocumentLocale(locale) {
  if (!documentLocale) {
    documentLocale = locale
    loadChunksInDocumentLocale()
  }
  useLayoutEffect(() => {
    if (locale !== documentLocale) reloadHidden()
  }, [locale])
}
