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

function catalogVersion(files) {
  return files.map((file) => {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    return stat ? `${file}@${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}` : `${file}@missing`
  }).join('|')
}

function parseMessages(source, file) {
  try {
    return JSON.parse(source)
  } catch (error) {
    if (process.env.NODE_ENV === 'development') error.message = `[next-dialect] Invalid JSON in ${file}: ${error.message}`
    throw error
  }
}

function readMessageTree(messagesDir, locale, pattern) {
  const file = localeFile(messagesDir, locale, pattern)
  return parseMessages(fs.readFileSync(file, 'utf8'), file)
}

function loadLocale(messagesDir, locale, pattern) {
  return flatten(readMessageTree(messagesDir, locale, pattern), '')
}

const isListed = (node, name) => Object.hasOwn(node, name) && Object.prototype.propertyIsEnumerable.call(node, name)

function lastListed(node, found) {
  const names = Object.keys(node)
  return found.reduce((last, next) => (names.indexOf(next.name) > names.indexOf(last.name) ? next : last))
}

function findInBranch(node, key, isUnprefixed) {
  const found = []
  const add = (name, message) => message !== undefined && found.push({ name, message })
  const descend = (name, rest, staysUnprefixed) => {
    if (!isListed(node, name)) return
    const child = node[name]
    if (child && typeof child === 'object') add(name, findInBranch(child, rest, staysUnprefixed))
  }
  if (isListed(node, key) && !(node[key] && typeof node[key] === 'object')) add(key, String(node[key]))
  for (let dot = key.indexOf('.', isUnprefixed ? 1 : 0); dot !== -1; dot = key.indexOf('.', dot + 1)) {
    descend(key.slice(0, dot), key.slice(dot + 1), false)
  }
  if (isUnprefixed) descend('', key, true)
  return found.length > 1 ? lastListed(node, found).message : found[0]?.message
}

function findMessage(tree, key) {
  return key === '__proto__' ? undefined : findInBranch(tree, key, true)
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
function missingKeys(own, base) {
  return Object.keys(base).filter((k) => !Object.hasOwn(own, k) || own[k] === undefined)
}

module.exports = {
  flatten,
  messagesPattern,
  localeFile,
  catalogVersion,
  parseMessages,
  readMessageTree,
  findMessage,
  loadLocale,
  loadResolved,
  assertNoSentinel,
  missingKeys,
}
