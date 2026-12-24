import { use, useEffect } from 'react'

const srcAwaitedByBundler = new WeakMap()
let documentLocale
let reloading

const loadedLocales = () => (self.__DIALECT__ = self.__DIALECT__ || [])

const isRestoredFromHistory = () => performance.getEntriesByType('navigation')[0]?.type === 'back_forward'

function loadInstead(foreign) {
  const script = document.createElement('script')
  const src = foreign.getAttribute('src')
  script.src = src + (src.includes('?') ? '&' : '?') + 'dialect=' + documentLocale
  srcAwaitedByBundler.set(script, src)
  script.nonce = foreign.nonce
  script.crossOrigin = foreign.crossOrigin
  foreign.addEventListener('load', (e) => e.stopImmediatePropagation(), true)
  script.onerror = () => foreign.dispatchEvent(new Event('error'))
  document.head.append(script)
  script.remove()
}

function claimDocument(locale) {
  documentLocale = locale
  const loaded = loadedLocales()
  if (isRestoredFromHistory() && loaded.some((l) => l !== locale)) {
    reloading = new Promise(() => {})
    location.reload()
  }
  loaded.push = (l) => {
    const script = document.currentScript
    const awaitedSrc = srcAwaitedByBundler.get(script)
    if (l !== documentLocale && script && !awaitedSrc) {
      loadInstead(script)
      return 0
    }
    if (awaitedSrc) script.setAttribute('src', awaitedSrc)
    return Array.prototype.push.call(loaded, l)
  }
}

export function useChunkLocale(locale) {
  if (!documentLocale) claimDocument(locale)
  if (reloading) use(reloading)
  useEffect(() => {
    if (locale === documentLocale) return
    if (loadedLocales().some((l) => l !== locale)) location.reload()
    else documentLocale = locale
  }, [locale])
}
