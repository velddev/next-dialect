export function hrefForLocale(href, locale, getLocale) {
  if (!href.startsWith('/') || href.startsWith('//') || href.startsWith('/\\')) return href
  const paths = process.env.DIALECT_PATH_LOCALES
  if (!paths) return href
  const locales = paths.split(',')

  const target = locale ?? getLocale()
  if (!locales.includes(target)) return href
  const first = href.slice(1).split(/[/?#]/, 1)[0]
  const rest = locales.includes(first) ? href.slice(first.length + 1) : href
  if (target === process.env.DIALECT_UNPREFIXED) {
    if (rest.startsWith('//') || rest.startsWith('/\\')) return href
    return rest.startsWith('/') ? rest : '/' + rest
  }
  return '/' + target + rest.replace(/^\/(?=[?#]|$)/, '')
}
