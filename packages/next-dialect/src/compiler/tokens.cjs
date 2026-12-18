// Sentinel tokens and the locale-substitution pass.
//
// The compiler emits `<key>` in place of message text. Whatever
// consumes the build later — the on-disk fork (postbuild) or the request-time
// bundle proxy — replaces those tokens with one locale's content using
// replaceTokens() below, so there is exactly one implementation of the
// substitution rules.
const { analyze } = require('./icu.cjs')

const TOKEN_CHAR = '\u0001'
const TOK = (key) => TOKEN_CHAR + key + TOKEN_CHAR
const LOCALE_KEY = '@locale'
const LOCALE_TOK = TOK(LOCALE_KEY)
const RAW_PREFIX = '@raw.'
const RAW_TOK = (key) => TOK(RAW_PREFIX + key)

// Minifiers re-emit the sentinel as an escape sequence, so match the raw
// control character and both textual spellings.
const TOKEN_RE = /(?:\\u0001|\\x01|\u0001)([@A-Za-z0-9_.$-]+)(?:\\u0001|\\x01|\u0001)/g

function jsEscape(s) {
  // Valid inside double-quoted, single-quoted, and template literals alike.
  return JSON.stringify(s)
    .slice(1, -1)
    .replace(/'/g, "\\'")
    .replace(/`/g, '\\`')
    .replace(/\$/g, '\\$')
    .replace(/</g, '\\u003c')
}

function htmlEscape(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function hasTokens(content) {
  TOKEN_RE.lastIndex = 0
  return TOKEN_RE.test(content)
}

// Replaces every token with `catalog`'s content for `locale`. ICU messages
// are emitted as precompiled AST JSON (consumed by __icu/__icuRich);
// everything else is emitted as the message text.
function resolveToken(key, { catalog, locale, allowIcu = true }) {
  if (key === LOCALE_KEY) return { value: locale }
  if (key.startsWith(RAW_PREFIX)) {
    const raw = catalog[key.slice(RAW_PREFIX.length)]
    if (raw === undefined) return { error: `unknown message key "${key.slice(RAW_PREFIX.length)}"` }
    return { value: raw }
  }
  const msg = catalog[key]
  if (msg === undefined) return { error: `unknown message key "${key}"` }
  const { kind, ast } = analyze(msg)
  if (kind === 'icu' && !allowIcu) return { error: `ICU token "${key}" in a text-only context` }
  return { value: kind === 'icu' ? JSON.stringify(ast) : msg }
}

function replaceTokens(content, { catalog, locale, escape = jsEscape, allowIcu = true }) {
  const errors = []
  let count = 0
  const out = content.replace(TOKEN_RE, (match, key) => {
    const { value, error } = resolveToken(key, { catalog, locale, allowIcu })
    if (error) {
      errors.push(error)
      return match
    }
    count++
    return escape(value)
  })
  return { out, count, errors }
}

const TOKEN_SPELLING = '(?:\\\\u0001|\\\\x01|\u0001)'
const WHOLE_LITERAL_RE = new RegExp(
  '(?<!\\\\)(["\'`])' + TOKEN_SPELLING + '([@A-Za-z0-9_.$-]+)' + TOKEN_SPELLING + '\\1',
  'g'
)

function neutralizeTokens(content, lookup) {
  const keys = new Set()
  const out = content.replace(WHOLE_LITERAL_RE, (match, quote, key) => {
    keys.add(key)
    return lookup(key)
  })
  const errors = []
  TOKEN_RE.lastIndex = 0
  for (const m of out.matchAll(TOKEN_RE)) {
    errors.push(`token "${m[1]}" is part of a larger literal and cannot become a lookup`)
  }
  return { out, keys, errors }
}

module.exports = {
  TOKEN_CHAR,
  TOKEN_RE,
  TOK,
  LOCALE_KEY,
  LOCALE_TOK,
  RAW_PREFIX,
  RAW_TOK,
  jsEscape,
  htmlEscape,
  hasTokens,
  resolveToken,
  replaceTokens,
  neutralizeTokens,
}
