function assertEveryLocale(rows, param, locales) {
  if (!Array.isArray(rows)) return
  const exported = new Set(rows.map((row) => row && row[param]).filter((value) => value !== undefined))
  if (!exported.size) return
  const missing = locales.filter((locale) => !exported.has(locale))
  if (!missing.length) return
  throw new Error(
    `[next-dialect] output: 'export' needs a page for every locale, but generateStaticParams for the [${param}] ` +
      `segment leaves out ${missing.join(', ')}. Return every locale passed to withDialect, or remove the locale there.`
  )
}

export function staticParams(generate, param) {
  if (process.env.DIALECT_STATIC_EXPORT !== '1' || typeof generate !== 'function') return generate
  const locales = (process.env.DIALECT_LOCALES || '').split(',').filter(Boolean)
  return async function generateStaticParams(input) {
    const rows = await generate(input)
    assertEveryLocale(rows, param, locales)
    return rows
  }
}
