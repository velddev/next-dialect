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

// Minifiers re-emit the sentinel as an escape sequence, so match the raw
// control character and both textual spellings.
const TOKEN_RE = /(?:\\(?<=(?<!\\)(?:\\\\)*\\)(?:u0001|x01)|\u0001)([@A-Za-z0-9_.$-]+)(?:\\u0001|\\x01|\u0001)/g

function jsEscape(s) {
  // Valid inside double-quoted, single-quoted, and template literals alike.
  return JSON.stringify(s)
    .slice(1, -1)
    .replace(/'/g, "\\'")
    .replace(/`/g, '\\`')
    .replace(/\$/g, '\\$')
    .replace(/</g, '\\u003c')
}

const joinsPrecedingText = (content, offset, text) =>
  (/^\d/.test(text) && content.slice(Math.max(0, offset - 2), offset) === '\\0') || (text[0] === '{' && content[offset - 1] === '$')

const hexEscapeFirst = (text) => '\\x' + text.charCodeAt(0).toString(16) + text.slice(1)

function htmlEscape(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function hasTokens(content) {
  return content.search(TOKEN_RE) !== -1
}

// Replaces every token with `catalog`'s content for `locale`. ICU messages
// are emitted as precompiled AST JSON (consumed by __icu/__icuRich);
// everything else is emitted as the message text.
function resolveToken(key, { catalog, locale, allowIcu = true }) {
  if (key === LOCALE_KEY) return { value: locale }
  const msg = catalog[key]
  if (msg === undefined) return { error: `unknown message key "${key}"` }
  const { kind, ast, text } = analyze(msg, locale)
  if (kind === 'icu' && !allowIcu) return { error: `ICU token "${key}" in a text-only context` }
  return { value: kind === 'icu' ? JSON.stringify(ast) : text }
}

function replaceTokens(content, { catalog, locale, escape = jsEscape, allowIcu = true }) {
  const errors = []
  let count = 0
  const out = content.replace(TOKEN_RE, (match, key, offset) => {
    const { value, error } = resolveToken(key, { catalog, locale, allowIcu })
    if (error) {
      errors.push(error)
      return match
    }
    count++
    const text = escape(value)
    return escape === jsEscape && joinsPrecedingText(content, offset, text) ? hexEscapeFirst(text) : text
  })
  return { out, count, errors }
}

function tokenKeys(content) {
  return new Set([...content.matchAll(TOKEN_RE)].map(([, key]) => key))
}

module.exports = {
  TOKEN_CHAR,
  TOKEN_RE,
  TOK,
  LOCALE_KEY,
  LOCALE_TOK,
  jsEscape,
  htmlEscape,
  hasTokens,
  resolveToken,
  replaceTokens,
  tokenKeys,
}
