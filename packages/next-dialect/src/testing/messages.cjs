const { findBrokenMessages, describeBrokenMessages } = require('../compiler/broken-messages.cjs')
const { loadResolved } = require('../compiler/catalog.cjs')
const { analyze } = require('../compiler/icu.cjs')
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

const currentLocale = (serializedSettings) => documentLocale(catalogsFor(serializedSettings).settings)

function currentCatalog(serializedSettings) {
  const { settings, catalogs } = catalogsFor(serializedSettings)
  const { messages, messagesPattern, defaultLocale } = settings
  const locale = documentLocale(settings)
  if (!catalogs.has(locale)) catalogs.set(locale, loadResolved(messages, locale, defaultLocale, messagesPattern))
  return catalogs.get(locale)
}

function assertNotBroken(key, message, serializedSettings) {
  const entry = catalogsFor(serializedSettings)
  if (message === undefined || !analyze(message, documentLocale(entry.settings)).problem) return
  const { defaultLocale, locales } = entry.settings
  const buildSettings = { ...entry.settings, locales: [defaultLocale, ...locales] }
  entry.brokenKeys ||= new Set(findBrokenMessages(buildSettings).map((broken) => broken.key))
  if (entry.brokenKeys.has(key)) throw new Error(describeBrokenMessages(buildSettings))
}

const hasMessage = (key, serializedSettings) => currentCatalog(serializedSettings)[key] !== undefined

function readMessage(key, serializedSettings) {
  process.env.DIALECT_TIME_ZONE = catalogsFor(serializedSettings).settings.timeZone
  const catalog = currentCatalog(serializedSettings)
  assertNotBroken(key, catalog[key], serializedSettings)
  const { value, error } = resolveToken(key, {
    catalog,
    locale: currentLocale(serializedSettings),
  })
  if (error) throw new Error(`[next-dialect] ${error}`)
  return value
}

module.exports = { currentLocale, hasMessage, readMessage }
