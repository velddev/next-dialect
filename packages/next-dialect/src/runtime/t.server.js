// Server-components implementation of t (react-server export condition).
// The locale is bound per request by the compiler-injected segment wrapper;
// catalogs are read from disk and precompiled (ICU -> AST) once.
import { cache } from 'react'
import fs from 'node:fs'
import path from 'node:path'
import catalogs_ from '../compiler/catalog.cjs'
import icu from '../compiler/icu.cjs'
import brokenMessages from '../compiler/broken-messages.cjs'
import { hrefForLocale } from './locale-href.js'
import { isBuiltIn } from './fill.js'
import { __fmt, __icu, reportMissingKey } from './format.js'
import { __icuRich } from './rich.js'

const BIND_WAIT_MS = 10_000
const store = cache(() => ({ locale: null, arrival: null, arrive: null }))
const catalogs = new Map()

function messagesDir() {
  return process.env.DIALECT_MESSAGES || path.join(process.cwd(), 'messages')
}
function defaultLocale() {
  return process.env.DIALECT_DEFAULT || 'en'
}
function knownLocales() {
  return (process.env.DIALECT_LOCALES || '').split(',').filter(Boolean)
}

function catalogVersion(locale) {
  if (process.env.NODE_ENV === 'production') return 'build'
  return [locale, defaultLocale()]
    .map((l) => fs.statSync(catalogs_.localeFile(messagesDir(), l), { throwIfNoEntry: false })?.mtimeMs)
    .join(':')
}

const reportedAsBroken = new Map()

function reportBrokenInDev(locale) {
  if (process.env.NODE_ENV !== 'development') return
  const description = brokenMessages.describeBrokenMessages({ messages: messagesDir(), locales: [defaultLocale(), locale] })
  if (description && description !== reportedAsBroken.get(locale)) console.error(description)
  reportedAsBroken.set(locale, description)
}

const runtimeEntry = ({ kind, ast, text }) => (kind === 'icu' ? ast : text)

function compileAll(raw, locale) {
  return Object.fromEntries(Object.entries(raw).map(([key, msg]) => [key, runtimeEntry(icu.analyze(msg, locale))]))
}

const messageTrees = new Map()

function messageTree(dir, locale) {
  const file = catalogs_.localeFile(dir, locale)
  if (!messageTrees.has(file)) messageTrees.set(file, catalogs_.readMessageTree(dir, locale))
  return messageTrees.get(file)
}

const MAY_USE_ICU_SYNTAX = /[{}<]|'[>']/

const asCompactObjects = (ast) => JSON.parse(JSON.stringify(ast))
const withoutSecondCopy = (text, original) => (text === original ? original : text)

function compileForServer(msg, locale) {
  if (!MAY_USE_ICU_SYNTAX.test(msg)) return msg
  const entry = runtimeEntry(icu.compileMessage(msg, locale))
  return typeof entry === 'string' ? withoutSecondCopy(entry, msg) : asCompactObjects(entry)
}

function compileOnFirstUse(dir, locale, fallbackLocale) {
  const own = messageTree(dir, locale)
  const compiled = new Map()
  return new Proxy(Object.create(null), {
    get(_, key) {
      if (compiled.has(key)) return compiled.get(key)
      if (typeof key !== 'string') return undefined
      const msg = catalogs_.findMessage(own, key) ?? catalogs_.findMessage(messageTree(dir, fallbackLocale), key)
      if (msg === undefined) return undefined
      const entry = compileForServer(msg, locale)
      compiled.set(key, entry)
      return entry
    },
  })
}

export function __compiled(locale) {
  const version = catalogVersion(locale)
  const cached = catalogs.get(locale)
  if (cached && cached.version === version) return cached.messages
  const messages =
    process.env.NODE_ENV === 'development'
      ? compileAll(catalogs_.loadResolved(messagesDir(), locale, defaultLocale()), locale)
      : compileOnFirstUse(messagesDir(), locale, defaultLocale())
  catalogs.set(locale, { version, messages })
  reportBrokenInDev(locale)
  return messages
}

const CONFIG_HINT = 'Check `locales` and `localeParam` in withDialect.'
const warned = new Set()

function warnUnknownInDev(locale, segment) {
  if (process.env.NODE_ENV !== 'development' || warned.has(locale)) return
  warned.add(locale)
  console.warn(
    `[next-dialect] "${locale}" from the ${segment} segment is not a configured locale, so its page is not found. ${CONFIG_HINT}`
  )
}

const localeSegment = () => `[${process.env.DIALECT_PARAM || 'locale'}]`

function assertLocaleParamIsNotNested(locale, params, known) {
  for (const [name, value] of Object.entries(params || {})) {
    if (name === process.env.DIALECT_PARAM) return
    if (!known.includes(value)) continue
    throw new Error(
      `[next-dialect] Unknown locale "${locale}" from the ${localeSegment()} segment, while [${name}] above it holds "${value}". ${CONFIG_HINT}`
    )
  }
}

export function __bind(locale, params) {
  const segment = localeSegment()
  if (!locale) throw new Error(`[next-dialect] No locale in the route params: there is no ${segment} segment. ${CONFIG_HINT}`)
  const known = knownLocales()
  const isKnown = !known.length || known.includes(locale)
  if (!isKnown) {
    if (process.env.NEXT_PHASE === 'phase-production-build') {
      throw new Error(`[next-dialect] Unknown locale "${locale}" from the ${segment} segment. ${CONFIG_HINT}`)
    }
    assertLocaleParamIsNotNested(locale, params, known)
    warnUnknownInDev(locale, segment)
  }
  const bound = isKnown ? locale : defaultLocale()
  const request = store()
  request.locale = bound
  if (request.arrive) request.arrive(bound)
  // Registry for SSR of client components (separate module graph).
  const reg = (globalThis.__DIALECT_MSGS__ = globalThis.__DIALECT_MSGS__ || {})
  reg[bound] = __compiled(bound)
  return bound
}

const unboundError = () =>
  new Error(
    `[next-dialect] t used before a locale was bound — is this route under the ${localeSegment()} segment? ${CONFIG_HINT}`
  )

export function __boundLocale() {
  const request = store()
  if (request.locale) return Promise.resolve(request.locale)
  request.arrival ||= new Promise((resolve, reject) => {
    const expiry = setTimeout(() => reject(unboundError()), BIND_WAIT_MS)
    request.arrive = (locale) => {
      clearTimeout(expiry)
      resolve(locale)
    }
  })
  return request.arrival
}

function currentLocale() {
  const locale = store().locale
  if (!locale) throw unboundError()
  return locale
}

export { currentLocale as getLocale }

export function localeHref(href, locale) {
  return hrefForLocale(href, locale, currentLocale)
}

function messageFor(locale, key) {
  const messages = __compiled(locale)
  return isBuiltIn(messages, key) ? undefined : messages[key]
}

export function t(key, params) {
  const locale = currentLocale()
  const entry = messageFor(locale, key)
  if (entry == null) {
    reportMissingKey(key, locale)
    return key
  }
  return Array.isArray(entry) ? __icu(entry, params, locale) : __fmt(entry, params)
}

t.rich = (key, params) => {
  const locale = currentLocale()
  const entry = messageFor(locale, key)
  if (entry == null) {
    reportMissingKey(key, locale)
    return key
  }
  return __icuRich(entry, params, locale)
}

t.dynamic = (key, params, prefix = '') => {
  if (String(key).startsWith(prefix)) return t(key, params)
  reportMissingKey(key, currentLocale())
  return key
}

Object.defineProperty(t, 'locale', { get: currentLocale })
