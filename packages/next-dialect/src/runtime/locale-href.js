export function hrefForLocale(href, locale, currentLocale) {
  if (!href.startsWith('/') || href.startsWith('//') || href.startsWith('/\\')) return href
  const paths = process.env.DIALECT_PATH_LOCALES
  if (!paths) return href
  const locales = paths.split(',')

  const target = locale ?? currentLocale()
  if (!locales.includes(target)) return href
  const first = href.slice(1).split(/[/?#]/, 1)[0]
  const rest = locales.includes(first) ? href.slice(first.length + 1) : href
  const explicitCookieLocale = locale !== undefined && !process.env.DIALECT_URL_TABLES
  if (target === process.env.DIALECT_UNPREFIXED && !explicitCookieLocale) {
    if (rest.startsWith('//') || rest.startsWith('/\\')) return href
    const segment = rest.startsWith('/') && rest.slice(1).split(/[/?#]/, 1)[0].toLowerCase()
    if (!locales.some((code) => code.toLowerCase() === segment)) {
      return rest.startsWith('/') ? rest : '/' + rest
    }
  }
  return '/' + target + rest.replace(/^\/(?=[?#]|$)/, '')
}
