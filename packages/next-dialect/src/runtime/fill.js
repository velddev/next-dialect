export function __fmt(pattern, params) {
  if (pattern == null) return ''
  if (!params) return pattern
  return pattern.replace(/\{(\w+)\}/g, (m, k) => (k in params && !isBuiltIn(params, k) ? String(params[k] ?? '') : m))
}

export const isBuiltIn = (values, name) => name in {} && values[name] === {}[name]

export function __lookup(table, name, prefix, suffix = '') {
  return table[name] ?? (prefix == null ? name : `${prefix}${name}${suffix}`)
}
