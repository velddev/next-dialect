// Build-time / server-side ICU analysis. The formatjs parser runs here
// only — clients receive precompiled ASTs (or plain strings) and never
// ship a parser.
const { parse } = require('@formatjs/icu-messageformat-parser')

const LITERAL = 0
const ARGUMENT = 1
const NUMBER = 2
const DATE = 3
const TIME = 4

const DAY_OF_YEAR = { day: 'numeric', year: 'numeric' }
const TO_THE_MINUTE = { hour: 'numeric', minute: 'numeric' }
const TO_THE_SECOND = { ...TO_THE_MINUTE, second: 'numeric' }
const WITH_ZONE_NAME = { ...TO_THE_SECOND, timeZoneName: 'short' }

const NEXT_INTL_STYLES = {
  [NUMBER]: { integer: { maximumFractionDigits: 0 }, percent: { style: 'percent' } },
  [DATE]: {
    short: { month: 'numeric', day: 'numeric', year: '2-digit' },
    medium: { month: 'short', ...DAY_OF_YEAR },
    long: { month: 'long', ...DAY_OF_YEAR },
    full: { weekday: 'long', month: 'long', ...DAY_OF_YEAR },
  },
  [TIME]: { short: TO_THE_MINUTE, medium: TO_THE_SECOND, long: WITH_ZONE_NAME, full: WITH_ZONE_NAME },
}

const RUNTIME_PLACEHOLDER = /\{(\w+)\}/g

const cache = new Map()

const parserLocales = new Map()

function createParserLocale(locale) {
  try {
    return new Intl.Locale(locale)
  } catch {
    return new Intl.Locale('en')
  }
}

function parserLocale(locale) {
  if (!parserLocales.has(locale)) parserLocales.set(locale, createParserLocale(locale))
  return parserLocales.get(locale)
}

function parseMessage(msg, locale) {
  return parse(msg, { requiresOtherClause: false, shouldParseSkeletons: true, locale: parserLocale(locale) })
}

function intlOptions({ type, style }, timeZone) {
  const options =
    style && typeof style === 'object'
      ? style.parsedOptions
      : NEXT_INTL_STYLES[type][style || (type === TIME ? 'medium' : undefined)]
  return timeZone && type !== NUMBER ? { ...options, timeZone } : options
}

function runtimePattern(ast) {
  if (ast.some((n) => n.type !== LITERAL && n.type !== ARGUMENT)) return null
  const names = ast.filter((n) => n.type === ARGUMENT).map((n) => n.value)
  const text = ast.map((n) => (n.type === ARGUMENT ? `{${n.value}}` : n.value)).join('')
  const substituted = [...text.matchAll(RUNTIME_PLACEHOLDER)].map((m) => m[1])
  return substituted.join() === names.join() ? { kind: names.length ? 'params' : 'static', text } : null
}

function compileMessage(msg, locale, timeZone) {
  let ast
  try {
    ast = parseMessage(msg, locale)
  } catch {
    return { kind: 'static', ast: null, text: msg, formatsDates: false }
  }
  let formatsDates = false
  ;(function walk(nodes) {
    for (const n of nodes) {
      if (n.type === NUMBER || n.type === DATE || n.type === TIME) n.style = intlOptions(n, timeZone)
      if (n.type === DATE || n.type === TIME) formatsDates = true
      if (n.options) for (const o of Object.values(n.options)) walk(o.value)
      if (n.children) walk(n.children)
    }
  })(ast)
  return { ...(runtimePattern(ast) || { kind: 'icu', text: msg }), ast, formatsDates }
}

// kind: 'static' (pure text) | 'params' (only simple {arg}) | 'icu'
// (plural/select/number/date/time/tag — needs the AST evaluator)
function analyze(msg, locale) {
  const timeZone = process.env.DIALECT_TIME_ZONE
  const id = [locale, timeZone, msg].join('\0')
  if (!cache.has(id)) cache.set(id, compileMessage(msg, locale, timeZone))
  return cache.get(id)
}

module.exports = { parseMessage, analyze }
