export function hrefForLocale(href, locale, currentLocale) {
  if (!href.startsWith('/') || href.startsWith('//') || href.startsWith('/\\')) return href
  const paths = process.env.DIALECT_PATH_LOCALES
  if (!paths) return href
  const locales = paths.split(',')

  const target = locale ?? currentLocale()
  if (!locales.includes(target)) return href
  function prefixLength(path) {
    if (!path.startsWith('/')) return 0
    const first = path.slice(1).split(/[/?#]/, 1)[0]
    const lower = first.toLowerCase()
    return locales.some((code) => code.toLowerCase() === lower) ? first.length + 1 : 0
  }
  const rest = href.slice(prefixLength(href))
  const explicitCookieLocale = locale !== undefined && !process.env.DIALECT_URL_TABLES
  if (target === process.env.DIALECT_UNPREFIXED && !explicitCookieLocale) {
    if (rest.startsWith('//') || rest.startsWith('/\\')) return href
    if (!prefixLength(rest)) return rest.startsWith('/') ? rest : '/' + rest
  }
  const normalized = rest.includes('//') ? rest.replace(/^[^?#]+/, (path) => path.replace(/\/{2,}/g, '/')) : rest
  return '/' + target + normalized.replace(/^\/(?=[?#]|$)/, '')
}
