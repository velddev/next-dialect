const { getBabel } = require('./babel.cjs')
const { TOKEN_IN_VALUE, decodeKey, hasTokens, jsEscape, tokenKeys } = require('./tokens.cjs')

const MODULE_REFERENCES = new Set([
  'ImportDeclaration',
  'ImportAttribute',
  'ImportSpecifier',
  'ExportNamedDeclaration',
  'ExportAllDeclaration',
  'ExportSpecifier',
  'ExportNamespaceSpecifier',
])
const CLASS_MEMBERS = new Set(['ClassMethod', 'ClassProperty', 'ClassAccessorProperty'])
const KEYED_NODES = new Set([...CLASS_MEMBERS, 'ObjectMethod', 'ObjectProperty'])
const INERT_DIRECTIVE = '""'

function parseChunk(content) {
  const parse = (sourceType) =>
    getBabel().parseSync(content, {
      configFile: false,
      babelrc: false,
      browserslistConfigFile: false,
      parserOpts: { sourceType, ranges: false, attachComment: false, allowReturnOutsideFunction: true },
    })
  try {
    return parse('script')
  } catch (scriptError) {
    try {
      return parse('module')
    } catch {
      throw scriptError
    }
  }
}

function visitLiterals(root, visit) {
  const ancestors = []
  const enter = (node) => {
    if (node.type === 'StringLiteral' || node.type === 'DirectiveLiteral' || node.type === 'TemplateLiteral') {
      visit(node, ancestors)
    }
    ancestors.push(node)
    for (const field of getBabel().types.VISITOR_KEYS[node.type]) {
      const child = node[field]
      if (Array.isArray(child)) child.forEach((item) => item && enter(item))
      else if (child) enter(child)
    }
    ancestors.pop()
  }
  enter(root)
}

function splitTokens(value) {
  const parts = value.split(TOKEN_IN_VALUE)
  for (let i = 1; i < parts.length; i += 2) parts[i] = decodeKey(parts[i])
  return parts
}
const keysOf = (parts) => parts.filter((_, i) => i % 2)

function isConstructorTarget(node, ancestors) {
  let child = node
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const parent = ancestors[i]
    if (parent.type === 'NewExpression') return parent.callee === child
    if (parent.type !== 'MemberExpression' || parent.object !== child) return false
    child = parent
  }
  return false
}

const startsStatement = (node, ancestors) =>
  ancestors.some((parent) => parent.type === 'ExpressionStatement' && parent.start === node.start)

function literalSite(node, ancestors) {
  const parent = ancestors[ancestors.length - 1]
  const { start, end } = node
  if (node.type === 'DirectiveLiteral') {
    return hasTokens(node.value) ? [{ start, end, keys: [], write: () => INERT_DIRECTIVE }] : []
  }
  const quasis = node.type === 'TemplateLiteral' ? node.quasis.map((quasi) => quasi.value.cooked ?? '') : [node.value]
  const pieces = quasis.map(splitTokens)
  const keys = pieces.flatMap(keysOf)
  if (!keys.length) return []
  if (MODULE_REFERENCES.has(parent.type)) return [{ keys, unsupported: 'names a module or one of its exports' }]
  if (parent.type === 'TaggedTemplateExpression' && parent.quasi === node) {
    return [{ keys, unsupported: 'is part of a tagged template' }]
  }

  const interpolate = (parts, lookup) =>
    parts.map((part, i) => (i % 2 ? '${' + lookup(part) + '}' : jsEscape(part))).join('')
  if (quasis.length > 1) {
    return node.quasis.flatMap((quasi, i) => {
      const own = keysOf(pieces[i])
      if (!own.length) return []
      return [{ start: quasi.start, end: quasi.end, keys: own, write: (lookup) => interpolate(pieces[i], lookup) }]
    })
  }

  const [parts] = pieces
  const isWholeToken = parts.length === 3 && !parts[0] && !parts[2]
  const expression = (lookup) => (isWholeToken ? lookup(parts[1]) : '`' + interpolate(parts, lookup) + '`')
  if (KEYED_NODES.has(parent.type) && parent.key === node && !parent.computed) {
    const separator = CLASS_MEMBERS.has(parent.type) && parent.start === start ? ';' : ''
    return [{ start, end, keys, write: (lookup) => `${separator}[${expression(lookup)}]` }]
  }
  if (isWholeToken) {
    const wrap = isConstructorTarget(node, ancestors)
    return [{ start, end, keys, write: (lookup) => (wrap ? `(${expression(lookup)})` : expression(lookup)) }]
  }
  const guard = startsStatement(node, ancestors) ? '0,' : ''
  return [{ start, end, keys, write: (lookup) => guard + expression(lookup) }]
}

function splice(content, edits) {
  let out = ''
  let from = 0
  for (const { start, end, text } of edits) {
    out += content.slice(from, start)
    if (/[\w$]$/.test(out) && /^[\w$]/.test(text)) out += ' '
    out += text
    from = end
  }
  return out + content.slice(from)
}

function neutralizeTokens(content, createLookup) {
  let ast
  try {
    ast = parseChunk(content)
  } catch (error) {
    return { out: content, keys: new Set(), errors: [{ reason: `cannot be parsed as JavaScript: ${error.message}` }] }
  }
  const sites = []
  visitLiterals(ast.program, (node, ancestors) => sites.push(...literalSite(node, ancestors)))
  const supported = sites.filter((site) => !site.unsupported).sort((a, b) => a.start - b.start)
  const keys = new Set(supported.flatMap((site) => site.keys))
  const lookup = createLookup(keys)
  const out = splice(content, supported.map((site) => ({ ...site, text: site.write(lookup) })))

  const errors = sites
    .filter((site) => site.unsupported)
    .flatMap((site) => site.keys.map((key) => ({ key, reason: site.unsupported })))
  const reported = new Set(errors.map(({ key }) => key))
  for (const key of tokenKeys(out)) {
    if (!reported.has(key)) errors.push({ key, reason: 'is outside a string or template literal' })
  }
  return { out, keys, errors }
}

module.exports = { neutralizeTokens }
