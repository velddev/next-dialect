// Catalog loading: flatten nested JSON to dot-keys and resolve locale
// fallbacks at build time (missing keys are baked in from the default
// locale, so no fallback logic ever runs at runtime).
const fs = require('node:fs')
const path = require('node:path')

function flatten(obj, prefix, out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? prefix + '.' + k : k
    if (v && typeof v === 'object') flatten(v, full, out)
    else out[full] = String(v)
  }
  return out
}

const LOCALE_PLACEHOLDER = '{locale}'
const DEFAULT_PATTERN = LOCALE_PLACEHOLDER + '.json'

function messagesPattern(pattern) {
  const p = (pattern || process.env.DIALECT_MESSAGES_PATTERN || DEFAULT_PATTERN).split('\\').join('/')
  if (!p.includes(LOCALE_PLACEHOLDER)) {
    throw new Error(
      `[next-dialect] messages pattern "${p}" must contain ${LOCALE_PLACEHOLDER} (e.g. "{locale}.json" or "{locale}/messages.json").`
    )
  }
  return p
}

function localeFile(messagesDir, locale, pattern) {
  return path.join(messagesDir, ...messagesPattern(pattern).split(LOCALE_PLACEHOLDER).join(locale).split('/'))
}

function loadLocale(messagesDir, locale, pattern) {
  return flatten(JSON.parse(fs.readFileSync(localeFile(messagesDir, locale, pattern), 'utf8')), '')
}

// The compiler marks messages with U+0001. If message text itself contains
// that character — or the spellings a minifier emits for it — substitution
// would match translator content and corrupt the bundle. Fail the build
// instead of silently producing garbage.
const SENTINEL_FORMS = ['', '\\u0001', '\\x01']

function assertNoSentinel(catalog, locale) {
  for (const [key, value] of Object.entries(catalog)) {
    const text = String(value)
    for (const form of SENTINEL_FORMS) {
      if (text.includes(form)) {
        throw new Error(
          `[next-dialect] ${locale}: message "${key}" contains the compiler sentinel ` +
            `(${JSON.stringify(form)}). Remove it — that character is reserved for marking ` +
            `message positions during compilation.`
        )
      }
    }
  }
  return catalog
}

function loadResolved(messagesDir, locale, defaultLocale, pattern) {
  const base = loadLocale(messagesDir, defaultLocale, pattern)
  if (locale === defaultLocale) return assertNoSentinel(base, locale)
  return assertNoSentinel({ ...base, ...loadLocale(messagesDir, locale, pattern) }, locale)
}

// Keys that fell back to the default locale — surfaced as a build report so
// build-time fallback resolution does not mean silent invisibility.
function missingKeys(messagesDir, locale, defaultLocale) {
  if (locale === defaultLocale) return []
  const base = loadLocale(messagesDir, defaultLocale)
  const own = loadLocale(messagesDir, locale)
  return Object.keys(base).filter((k) => own[k] === undefined)
}

function listLocales(messagesDir, pattern) {
  const segments = messagesPattern(pattern).split('/')
  const first = segments[0]
  const parts = first.split(LOCALE_PLACEHOLDER)
  if (parts.length !== 2) {
    throw new Error(
      `[next-dialect] messages pattern "${segments.join('/')}" must put exactly one ${LOCALE_PLACEHOLDER} in its first path segment.`
    )
  }
  const [before, after] = parts
  return fs
    .readdirSync(messagesDir)
    .filter(
      (name) =>
        name.length > before.length + after.length && name.startsWith(before) && name.endsWith(after)
    )
    .map((name) => name.slice(before.length, name.length - after.length))
    .filter((locale) => fs.statSync(localeFile(messagesDir, locale, pattern), { throwIfNoEntry: false })?.isFile())
}

module.exports = {
  flatten,
  messagesPattern,
  localeFile,
  loadLocale,
  loadResolved,
  assertNoSentinel,
  missingKeys,
  listLocales,
}
