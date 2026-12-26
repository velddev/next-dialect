export function __fmt(pattern, params) {
  if (pattern == null) return ''
  if (!params) return pattern
  return pattern.replace(/\{(\w+)\}/g, (m, k) => argument(params, k, m))
}

export const isBuiltIn = (values, name) => name in {} && values[name] === {}[name]

export function argument(params, name, missing = '') {
  const value = params && name in params && !isBuiltIn(params, name) ? params[name] : missing
  return value === false ? '' : value ?? ''
}

export function __lookup(table, name, prefix, suffix = '') {
  return table[name] ?? (prefix == null ? name : `${prefix}${name}${suffix}`)
}
