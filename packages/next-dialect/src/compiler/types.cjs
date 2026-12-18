const fs = require('node:fs')
const path = require('node:path')
const { analyze } = require('./icu.cjs')
const { loadResolved, localeFile } = require('./catalog.cjs')

const DEFAULT_OUTPUT = 'dialect-messages.d.ts'
const NODE = { literal: 0, argument: 1, number: 2, date: 3, time: 4, select: 5, plural: 6, pound: 7, tag: 8 }
const STRING = { kind: 'string' }
const NUMBER = { kind: 'number' }
const DATE = { kind: 'Date' }

function select(options) {
  const names = Object.keys(options).filter((name) => name !== 'other')
  return [...names.map((value) => ({ kind: 'literal', value })), ...('other' in options ? [STRING] : [])]
}

function atomsFor(node) {
  switch (node.type) {
    case NODE.argument:
      return [STRING, NUMBER]
    case NODE.number:
    case NODE.plural:
      return [NUMBER]
    case NODE.date:
    case NODE.time:
      return [DATE, NUMBER]
    case NODE.select:
      return select(node.options)
    default:
      return null
  }
}

const has = (atoms, kind) => atoms.some((a) => a.kind === kind)

function intersect(a, b) {
  const shared = a.filter((x) => x.kind !== 'literal' && has(b, x.kind))
  const literals = [
    ...a.filter((x) => x.kind === 'literal' && (has(b, 'string') || b.some((y) => y.value === x.value))),
    ...b.filter((y) => y.kind === 'literal' && has(a, 'string') && !a.some((x) => x.value === y.value)),
  ]
  return [...literals, ...shared]
}

function messageSignature(message) {
  const { ast } = analyze(message)
  const params = new Map()
  const tags = new Set()
  ;(function walk(nodes) {
    for (const node of nodes || []) {
      const atoms = atomsFor(node)
      if (atoms) params.set(node.value, params.has(node.value) ? intersect(params.get(node.value), atoms) : atoms)
      if (node.type === NODE.tag) tags.add(node.value)
      if (node.options) for (const option of Object.values(node.options)) walk(option.value)
      if (node.children) walk(node.children)
    }
  })(ast)
  return { params, tags: [...tags] }
}

const quote = (s) => JSON.stringify(s)

function renderAtoms(atoms) {
  if (!atoms.length) return 'never'
  const literals = atoms.filter((a) => a.kind === 'literal').map((a) => quote(a.value))
  if (!literals.length) return atoms.map((a) => a.kind).join(' | ')
  const rest = atoms.filter((a) => a.kind !== 'literal')
  return [...literals, ...rest.map((a) => (a.kind === 'string' ? '(string & {})' : a.kind))].join(' | ')
}

function renderSignature({ params, tags }) {
  const fields = [...params].map(([name, atoms]) => `${quote(name)}: ${renderAtoms(atoms)}`)
  const paramType = fields.length ? `{ ${fields.join('; ')} }` : '{}'
  const tagType = tags.length ? tags.map(quote).join(' | ') : 'never'
  return `{ params: ${paramType}; tags: ${tagType} }`
}

function namespacesOf(keys) {
  const out = new Set()
  for (const key of keys) {
    const parts = key.split('.')
    for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join('.'))
  }
  return [...out].sort()
}

function nestedLiteralType(catalog, indent) {
  const tree = {}
  for (const [key, value] of Object.entries(catalog)) {
    const parts = key.split('.')
    let node = tree
    for (const part of parts.slice(0, -1)) node = node[part] = node[part] || {}
    node[parts[parts.length - 1]] = value
  }
  const render = (node, depth) => {
    const pad = indent + '  '.repeat(depth)
    const lines = Object.entries(node).map(([name, value]) =>
      typeof value === 'string'
        ? `${pad}  ${quote(name)}: ${quote(value)};`
        : `${pad}  ${quote(name)}: ${render(value, depth + 1)};`
    )
    return `{\n${lines.join('\n')}\n${pad}}`
  }
  return render(tree, 0)
}

function renderDeclarations(catalog, { nextIntlAppConfig = false } = {}) {
  const keys = Object.keys(catalog).sort()
  const messages = keys.map((key) => `    ${quote(key)}: ${renderSignature(messageSignature(catalog[key]))};`)
  const namespaces = namespacesOf(keys).map((ns) => `    ${quote(ns)}: true;`)
  const blocks = [
    "import 'next-dialect'",
    '',
    "declare module 'next-dialect' {",
    '  interface DialectMessages {',
    ...messages,
    '  }',
    '  interface DialectNamespaces {',
    ...namespaces,
    '  }',
    '}',
  ]
  if (nextIntlAppConfig) {
    blocks.push(
      '',
      "declare module 'next-intl' {",
      '  interface AppConfig {',
      `    Messages: ${nestedLiteralType(catalog, '    ')};`,
      '  }',
      '}'
    )
  }
  return blocks.join('\n') + '\n'
}

function resolveTypesOptions(dialect) {
  if (dialect.types === false) return null
  const options = dialect.types || {}
  return {
    messagesDir: path.resolve(dialect.messages),
    defaultLocale: dialect.defaultLocale,
    output: path.resolve(options.output || DEFAULT_OUTPUT),
    nextIntlAppConfig: !!options.nextIntlAppConfig,
  }
}

function writeIfChanged(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const staging = `${file}.${process.pid}.tmp`
  fs.writeFileSync(staging, content)
  fs.renameSync(staging, file)
  return true
}

function generateTypes({ messagesDir, defaultLocale, output, nextIntlAppConfig }) {
  const catalog = loadResolved(messagesDir, defaultLocale, defaultLocale)
  const changed = writeIfChanged(output, renderDeclarations(catalog, { nextIntlAppConfig }))
  return { output, changed, keys: Object.keys(catalog).length }
}

const watched = new Set()

function watchCatalog(options) {
  const file = localeFile(options.messagesDir, options.defaultLocale)
  if (watched.has(file + '\0' + options.output)) return
  watched.add(file + '\0' + options.output)
  let timer = null
  const regenerate = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      try {
        generateTypes(options)
      } catch (err) {
        console.warn(`[next-dialect] types: ${err.message}`)
      }
    }, 50)
    timer.unref()
  }
  const watcher = fs.watch(path.dirname(file), (event, name) => {
    if (!name || name === path.basename(file)) regenerate()
  })
  watcher.unref()
}

function setupTypes(dialect, { watch = process.env.NODE_ENV === 'development' } = {}) {
  const options = resolveTypesOptions(dialect)
  if (!options) return null
  try {
    const result = generateTypes(options)
    if (watch) watchCatalog(options)
    return result
  } catch (err) {
    console.warn(`[next-dialect] types: could not generate ${options.output}: ${err.message}`)
    return null
  }
}

module.exports = {
  DEFAULT_OUTPUT,
  messageSignature,
  renderDeclarations,
  resolveTypesOptions,
  generateTypes,
  setupTypes,
}
