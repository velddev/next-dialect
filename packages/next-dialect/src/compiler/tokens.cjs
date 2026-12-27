// Sentinel tokens and the locale-substitution pass.
//
// The compiler emits `<key>` in place of message text. The
// request-time proxy replaces those tokens with one locale's content using
// replaceTokens() below, so there is exactly one implementation of the
// substitution rules.
const { analyze } = require('./icu.cjs')

const TOKEN_CHAR = '\u0001'
const PLAIN_KEY = /[@A-Za-z0-9_.$-]+/
const IS_PLAIN = new RegExp('^' + PLAIN_KEY.source + '$')
const TOKEN_KEY = '(' + PLAIN_KEY.source + '|~[A-Za-z0-9_-]*)'
const TOKEN_IN_VALUE = new RegExp(TOKEN_CHAR + TOKEN_KEY + TOKEN_CHAR)
const encodeKey = (key) => IS_PLAIN.test(key) ? key : '~' + Buffer.from(key, 'utf16le').toString('base64url')
const decodeKey = (key) => key[0] === '~' ? Buffer.from(key.slice(1), 'base64url').toString('utf16le') : key
const TOK = (key) => TOKEN_CHAR + encodeKey(key) + TOKEN_CHAR
const LOCALE_KEY = '@locale'
const LOCALE_TOK = TOK(LOCALE_KEY)

// Minifiers re-emit the sentinel as an escape sequence, so match the raw
// control character and both textual spellings.
const TOKEN_RE = new RegExp(
  /(?:\\(?<=(?<!\\)(?:\\\\)*\\)(?:u0001|x01)|\u0001)/.source + TOKEN_KEY + /(?:\\u0001|\\x01|\u0001)/.source,
  'g'
)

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

function hasTokens(content) {
  return content.search(TOKEN_RE) !== -1
}

// Replaces every token with `catalog`'s content for `locale`. ICU messages
// are emitted as precompiled AST JSON (consumed by __icu/__icuRich);
// everything else is emitted as the message text.
function resolveToken(key, { catalog, locale, timeZone }) {
  if (key === LOCALE_KEY) return { value: locale }
  const msg = Object.hasOwn(catalog, key) ? catalog[key] : undefined
  if (msg === undefined) return { error: `unknown message key "${key}"` }
  const { kind, ast, text } = analyze(msg, locale, timeZone)
  return { value: kind === 'icu' ? JSON.stringify(ast) : text }
}

function replaceTokens(content, { catalog, locale, timeZone, escape = jsEscape }) {
  const errors = []
  let count = 0
  const out = content.replace(TOKEN_RE, (match, key, offset) => {
    const { value, error } = resolveToken(decodeKey(key), { catalog, locale, timeZone })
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
  return new Set([...content.matchAll(TOKEN_RE)].map(([, key]) => decodeKey(key)))
}

module.exports = {
  TOKEN_CHAR,
  TOKEN_RE,
  TOKEN_IN_VALUE,
  decodeKey,
  TOK,
  LOCALE_KEY,
  LOCALE_TOK,
  jsEscape,
  hasTokens,
  resolveToken,
  replaceTokens,
  tokenKeys,
}
