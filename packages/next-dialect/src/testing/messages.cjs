const { loadResolved } = require('../compiler/catalog.cjs')
const { resolveToken } = require('../compiler/tokens.cjs')

const loaded = new Map()

function catalogsFor(serializedSettings) {
  if (!loaded.has(serializedSettings)) {
    loaded.set(serializedSettings, { settings: JSON.parse(serializedSettings), catalogs: new Map() })
  }
  return loaded.get(serializedSettings)
}

function documentLocale({ locales, defaultLocale }) {
  const lang = typeof document === 'undefined' ? '' : document.documentElement.lang
  if (!lang) return defaultLocale
  if (locales.includes(lang)) return lang
  throw new Error(
    `[next-dialect] document.documentElement.lang is "${lang}", which is not one of the locales in withDialect: ${locales.join(', ')}.`
  )
}

function readMessage(key, serializedSettings) {
  const { settings, catalogs } = catalogsFor(serializedSettings)
  const { messages, messagesPattern, defaultLocale, timeZone } = settings
  const locale = documentLocale(settings)
  if (!catalogs.has(locale)) catalogs.set(locale, loadResolved(messages, locale, defaultLocale, messagesPattern))
  process.env.DIALECT_TIME_ZONE = timeZone
  const { value, error } = resolveToken(key, { catalog: catalogs.get(locale), locale })
  if (error) throw new Error(`[next-dialect] ${error}`)
  return value
}

module.exports = { readMessage }
