// Message runtimes. Static messages compile to bare literals and never touch
// this file. Parameterized messages use __fmt. ICU messages arrive as
// precompiled ASTs — the evaluator below walks them with native Intl, so no
// ICU parser ever ships to a browser.
export function __fmt(pattern, params) {
  if (pattern == null) return ''
  if (!params) return pattern
  return pattern.replace(/\{(\w+)\}/g, (m, k) => (k in params && !isBuiltIn(params, k) ? String(params[k] ?? '') : m))
}

export const isBuiltIn = (values, name) => name in {} && values[name] === {}[name]

export function __lookup(table, name, prefix, suffix = '') {
  return table[name] ?? (prefix == null ? name : `${prefix}${name}${suffix}`)
}

const MAX_REPORTED_KEYS = 1000

export function reportMissingKey(key, locale) {
  const reported = (globalThis.__DIALECT_MISSING__ = globalThis.__DIALECT_MISSING__ || new Set())
  if (reported.has(key) || reported.size >= MAX_REPORTED_KEYS) return
  reported.add(key)
  console.error(
    `[next-dialect] MISSING_MESSAGE: no message for key "${key}" (locale "${locale}", default locale included); showing the key instead.`
  )
}

const astCache = new Map()
const fmtCache = new Map()

// Compiled call sites pass the inlined per-locale AST JSON; dev/runtime
// lookups may pass a raw pattern instead.
export function parseAst(serialized) {
  if (astCache.has(serialized)) return astCache.get(serialized)
  let ast
  try {
    ast = JSON.parse(serialized)
  } catch {
    ast = null
  }
  if (!Array.isArray(ast)) ast = null
  astCache.set(serialized, ast)
  return ast
}

export function __icu(serialized, params, locale) {
  if (serialized == null) return ''
  if (Array.isArray(serialized)) return evalNodes(serialized, params, locale)
  const ast = parseAst(serialized)
  return ast ? evalNodes(ast, params, locale) : __fmt(serialized, params)
}

export function formatter(intl, locale, options) {
  const key = intl + locale + JSON.stringify(options)
  let f = fmtCache.get(key)
  if (!f) fmtCache.set(key, (f = new Intl[intl](locale, options)))
  return f
}

// Branch selection, shared with the rich evaluator so both agree on ICU
// semantics (exact =n matches against the raw value; rule selection and #
// against the offset-adjusted value).
export function selectChoice(node, params) {
  const v = params ? params[node.value] : undefined
  return Object.hasOwn(node.options, v) ? node.options[v] : node.options.other
}

export function pluralChoice(node, params, locale) {
  const raw = Number(params ? params[node.value] : NaN)
  const num = raw - (node.offset || 0)
  const opt =
    node.options['=' + raw] ||
    node.options[formatter('PluralRules', locale, { type: node.pluralType }).select(num)] ||
    node.options.other
  return { opt, pound: num }
}

// formatjs AST node types: 0 literal, 1 argument, 2 number, 3 date,
// 4 time, 5 select, 6 plural, 7 pound (#), 8 tag.
export function evalNodes(nodes, params, locale, pound) {
  let out = ''
  for (const n of nodes) {
    switch (n.type) {
      case 0:
        out += n.value
        break
      case 1: {
        const v = params && !isBuiltIn(params, n.value) ? params[n.value] : undefined
        out += v == null ? '' : String(v)
        break
      }
      case 2: {
        const v = params ? params[n.value] : undefined
        const scale = n.style && n.style.scale
        out += formatter('NumberFormat', locale, n.style).format(scale ? v * scale : v)
        break
      }
      case 3:
      case 4:
        out += formatter('DateTimeFormat', locale, n.style).format(new Date(params ? params[n.value] : 0))
        break
      case 5: {
        const opt = selectChoice(n, params)
        if (opt) out += evalNodes(opt.value, params, locale, pound)
        break
      }
      case 6: {
        const { opt, pound: num } = pluralChoice(n, params, locale)
        if (opt) out += evalNodes(opt.value, params, locale, num)
        break
      }
      case 7:
        out += formatter('NumberFormat', locale).format(pound)
        break
      case 8:
        if (n.children) out += evalNodes(n.children, params, locale, pound)
        break
    }
  }
  return out
}
