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
  return signatureFromAst(analyze(message).ast)
}

function signatureFromAst(ast) {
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

const renderedSignatures = new WeakMap()

function signatureFor(message) {
  const analysis = analyze(message)
  if (!renderedSignatures.has(analysis)) {
    renderedSignatures.set(analysis, renderSignature(signatureFromAst(analysis.ast)))
  }
  return renderedSignatures.get(analysis)
}

function renderDeclarations(catalog) {
  const keys = Object.keys(catalog).sort()
  const signatures = keys.map((key) => signatureFor(catalog[key]))
  const counts = new Map()
  for (const signature of signatures) {
    counts.set(signature, (counts.get(signature) || 0) + 1)
  }
  const aliases = new Map()
  const declarations = []
  for (const [signature, count] of counts) {
    if (count === 1) continue
    const alias = `MessageSignature${aliases.size}`
    const declaration = `type ${alias} = ${signature}`
    const savedBytes = count * (Buffer.byteLength(signature) - alias.length)
    if (savedBytes <= Buffer.byteLength(declaration) + 1) continue
    aliases.set(signature, alias)
    declarations.push(declaration)
  }
  const messages = keys.map((key, index) => {
    const signature = signatures[index]
    return `    ${quote(key)}: ${aliases.get(signature) || signature};`
  })
  return [
    "import 'next-dialect'",
    '',
    ...declarations,
    "declare module 'next-dialect' {",
    '  interface DialectMessages {',
    ...messages,
    '  }',
    '}',
  ].join('\n') + '\n'
}

function resolveTypesOptions(dialect) {
  if (dialect.types === false) return null
  const options = dialect.types || {}
  return {
    messagesDir: path.resolve(dialect.messages),
    defaultLocale: dialect.defaultLocale,
    messagesPattern: dialect.messagesPattern,
    output: path.resolve(options.output || DEFAULT_OUTPUT),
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

const generated = new Map()

function fileVersion(file) {
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false })
  return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

function generateTypes({ messagesDir, defaultLocale, messagesPattern, output }) {
  const source = path.resolve(localeFile(messagesDir, defaultLocale, messagesPattern))
  const destination = path.resolve(output)
  const version = fileVersion(source)
  const previous = generated.get(destination)
  if (
    version && previous?.source === source && previous.version === version &&
    previous.outputVersion && previous.outputVersion === fileVersion(output)
  ) {
    return { output, changed: false, keys: previous.keys }
  }
  const catalog = loadResolved(messagesDir, defaultLocale, defaultLocale, messagesPattern)
  const changed = writeIfChanged(output, renderDeclarations(catalog))
  const keys = Object.keys(catalog).length
  generated.set(destination, { source, version, outputVersion: fileVersion(output), keys })
  return { output, changed, keys }
}

const watched = new Set()

function watchCatalog(options) {
  const file = localeFile(options.messagesDir, options.defaultLocale, options.messagesPattern)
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
  try {
    const watcher = fs.watch(path.dirname(file), (event, name) => {
      if (!name || name === path.basename(file)) regenerate()
    })
    watcher.unref()
  } catch (err) {
    watched.delete(file + '\0' + options.output)
    console.warn(`[next-dialect] types: cannot watch ${path.dirname(file)}: ${err.message}`)
  }
}

function setupTypes(dialect, { watch = process.env.NODE_ENV === 'development' } = {}) {
  const options = resolveTypesOptions(dialect)
  if (!options) return null
  if (watch) watchCatalog(options)
  try {
    return generateTypes(options)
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
