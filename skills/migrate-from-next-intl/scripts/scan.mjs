#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', 'out', 'dist', 'build', 'coverage', '.turbo'])
const TRANSLATOR_FACTORIES = ['useTranslations', 'getTranslations', 'createTranslator', 'getTranslator']
const TRANSLATOR_METHODS = new Set(['rich', 'raw', 'has', 'markup'])
const SURFACE_NAMES = [
  'NextIntlClientProvider',
  'IntlProvider',
  'useLocale',
  'getLocale',
  'useMessages',
  'getMessages',
  'useFormatter',
  'getFormatter',
  'useNow',
  'getNow',
  'useTimeZone',
  'getTimeZone',
  'setRequestLocale',
  'getRequestConfig',
  'createNavigation',
  'defineRouting',
  'hasLocale',
  'createMiddleware',
  'createNextIntlPlugin',
]

export function walkSources(root) {
  const out = []
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(path.join(dir, entry.name))
      } else if (SOURCE_EXT.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        out.push(path.join(dir, entry.name))
      }
    }
  }
  visit(root)
  return out.sort()
}

export function lineAt(source, index) {
  let line = 1
  for (let i = 0; i < index && i < source.length; i++) if (source.charCodeAt(i) === 10) line++
  return line
}

function skipString(source, i) {
  const quote = source[i]
  for (let j = i + 1; j < source.length; j++) {
    if (source[j] === '\\') {
      j++
      continue
    }
    if (quote === '`' && source[j] === '$' && source[j + 1] === '{') {
      j = skipBalanced(source, j + 1, '{', '}')
      continue
    }
    if (source[j] === quote) return j
  }
  return source.length
}

function skipBalanced(source, openIndex, open, close) {
  let depth = 0
  for (let i = openIndex; i < source.length; i++) {
    const c = source[i]
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(source, i)
      continue
    }
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i)
      i = end === -1 ? source.length : end
      continue
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 1
      continue
    }
    if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return source.length
}

export function readCallArgs(source, openParenIndex) {
  const end = skipBalanced(source, openParenIndex, '(', ')')
  const args = []
  let start = openParenIndex + 1
  let depth = 0
  for (let i = openParenIndex + 1; i < end; i++) {
    const c = source[i]
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(source, i)
      continue
    }
    if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') depth--
    else if (c === ',' && depth === 0) {
      args.push(source.slice(start, i).trim())
      start = i + 1
    }
  }
  const last = source.slice(start, end).trim()
  if (last) args.push(last)
  return { args, end }
}

function stringLiteralValue(text) {
  const m = /^(['"])((?:\\.|(?!\1).)*)\1$/s.exec(text)
  if (m) return m[2].replace(/\\(.)/g, '$1')
  const tpl = /^`([^`$\\]*)`$/.exec(text)
  return tpl ? tpl[1] : null
}

function templateParts(text) {
  if (!text.startsWith('`') || !text.endsWith('`')) return null
  const quasis = []
  let expressions = 0
  let current = ''
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] === '\\') {
      current += text[i + 1]
      i++
    } else if (text[i] === '$' && text[i + 1] === '{') {
      quasis.push(current)
      current = ''
      expressions++
      i = skipBalanced(text, i + 1, '{', '}')
    } else current += text[i]
  }
  quasis.push(current)
  return { quasis, expressions }
}

function splitTernary(text) {
  const q = /^[^?]+\?\s*(['"`][^'"`]*['"`])\s*:\s*(['"`][^'"`]*['"`])$/s.exec(text)
  if (!q) return null
  const a = stringLiteralValue(q[1])
  const b = stringLiteralValue(q[2])
  return a !== null && b !== null ? [a, b] : null
}

export function joinKey(namespace, key) {
  return namespace ? `${namespace}.${key}` : key
}

export function classifyKey(keyText, namespace) {
  if (keyText === undefined) return { kind: 'missing' }
  const literal = stringLiteralValue(keyText)
  if (literal !== null) return { kind: 'literal', key: joinKey(namespace, literal) }
  const ternary = splitTernary(keyText)
  if (ternary) return { kind: 'conditional', keys: ternary.map((k) => joinKey(namespace, k)) }
  const tpl = templateParts(keyText)
  if (tpl) {
    if (tpl.expressions !== 1) return { kind: 'template-multi', native: keyText }
    const prefix = joinKey(namespace, tpl.quasis[0])
    const suffix = tpl.quasis[1]
    if (!prefix) return { kind: 'unbounded', native: keyText }
    return { kind: 'template', prefix, suffix }
  }
  return { kind: 'unbounded', expression: keyText }
}

function namespaceOf(args) {
  const first = args[0]
  if (first === undefined) return { namespace: '', status: 'none' }
  const literal = stringLiteralValue(first)
  if (literal !== null) return { namespace: literal, status: 'literal' }
  if (first.startsWith('{')) {
    const ns = /\bnamespace\s*:\s*(['"`])([^'"`]*)\1/.exec(first)
    if (ns) return { namespace: ns[2], status: 'literal', withLocale: /\blocale\b/.test(first) }
    if (/\bnamespace\b/.test(first)) return { namespace: null, status: 'dynamic', expression: first }
    return { namespace: '', status: 'none', withLocale: /\blocale\b/.test(first) }
  }
  return { namespace: null, status: 'dynamic', expression: first }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function importedNames(source) {
  const imports = []
  const re = /import\s+(type\s+)?([^'";]*?)\s+from\s+['"](next-intl(?:\/[\w-]+)*)['"]/g
  for (const m of source.matchAll(re)) {
    const names = []
    const named = /\{([^}]*)\}/.exec(m[2])
    if (named) {
      for (const part of named[1].split(',')) {
        const [imported, local] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)
        if (imported) names.push({ imported, local: local || imported })
      }
    }
    const def = /^([A-Za-z_$][\w$]*)/.exec(m[2].replace(/^\{[^}]*\}\s*,?\s*/, ''))
    if (def && !m[2].trim().startsWith('{')) names.push({ imported: 'default', local: def[1] })
    imports.push({ source: m[3], typeOnly: !!m[1], names, line: lineAt(source, m.index) })
  }
  return imports
}

function enclosingFunctionName(source, index) {
  const head = source.slice(0, index)
  const re = /(?:function\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)/g
  let name = null
  for (const m of head.matchAll(re)) name = m[1] || m[2]
  return name
}

export function scanSource(source, file = '<source>', { wrapperHooks = new Map() } = {}) {
  const isClient = /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/.test(source)
  const imports = importedNames(source)
  const local = new Map()
  for (const imp of imports) for (const n of imp.names) local.set(n.local, { ...n, source: imp.source })

  const factories = [...local.values()].filter((n) => TRANSLATOR_FACTORIES.includes(n.imported))
  const declaredHere = new Set()
  for (const m of source.matchAll(/(?:function\s+|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)/g)) declaredHere.add(m[1])
  for (const m of source.matchAll(/import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g)) {
    if (m[2].startsWith('next-intl')) continue
    for (const part of m[1].split(',')) {
      const [imported, alias] = part.trim().split(/\s+as\s+/)
      if (wrapperHooks.has(imported)) factories.push({ imported, local: alias || imported, source: m[2], wrapper: wrapperHooks.get(imported) })
    }
  }
  for (const [name, wrapper] of wrapperHooks) {
    if (declaredHere.has(name) && !factories.some((f) => f.local === name)) factories.push({ imported: name, local: name, source: file, wrapper })
  }
  const translators = []
  const wrappers = []
  for (const factory of factories) {
    const re = new RegExp(`(?:(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*)?(?:await\\s+)?\\b${escapeRe(factory.local)}\\s*\\(`, 'g')
    for (const m of source.matchAll(re)) {
      const open = m.index + m[0].length - 1
      const { args } = readCallArgs(source, open)
      const ns = factory.wrapper && factory.wrapper.namespace !== null ? { namespace: factory.wrapper.namespace, status: 'literal' } : namespaceOf(args)
      if (factory.wrapper && source.slice(Math.max(0, m.index - 12), m.index).match(/function\s+$/)) continue
      const entry = {
        factory: factory.imported,
        variable: m[1] || null,
        namespace: ns.namespace,
        namespaceStatus: ns.status,
        withLocale: !!ns.withLocale,
        line: lineAt(source, m.index),
        index: m.index,
      }
      translators.push(entry)
      const enclosing = enclosingFunctionName(source, m.index)
      if (ns.status === 'dynamic' || (!m[1] && enclosing && /^use[A-Z]|^get[A-Z]/.test(enclosing))) {
        if (!factory.wrapper) {
          wrappers.push({
            name: enclosing,
            factory: factory.imported,
            namespace: ns.status === 'dynamic' ? null : ns.namespace,
            namespaceExpression: ns.expression || null,
            line: entry.line,
          })
        }
      }
    }
  }

  const calls = []
  const byVariable = new Map()
  for (const tr of translators) {
    if (!tr.variable) continue
    if (!byVariable.has(tr.variable)) byVariable.set(tr.variable, [])
    byVariable.get(tr.variable).push(tr)
  }
  const owner = (decls, index) => decls.filter((d) => d.index < index).pop()
  for (const [variable, decls] of byVariable) {
    const v = escapeRe(variable)
    for (const m of source.matchAll(new RegExp(`(?<![\\w$.'"])${v}(?:\\.(\\w+))?\\s*\\(`, 'g'))) {
      const method = m[1] || 'call'
      if (method !== 'call' && !TRANSLATOR_METHODS.has(method)) continue
      const tr = owner(decls, m.index)
      if (!tr) continue
      const open = m.index + m[0].length - 1
      const { args } = readCallArgs(source, open)
      const key =
        tr.namespaceStatus === 'dynamic'
          ? { kind: 'unbounded', expression: args[0], reason: 'dynamic namespace' }
          : classifyKey(args[0], tr.namespace)
      calls.push({ method, variable, namespace: tr.namespace, key, hasParams: args.length > 1, line: lineAt(source, m.index), index: m.index })
    }
    for (const m of source.matchAll(new RegExp(`(?:[(,]\\s*|=\\{\\s*|[^?]:\\s*)${v}\\s*(?=[,)}])`, 'g'))) {
      const tr = owner(decls, m.index)
      if (!tr) continue
      calls.push({
        method: 'passed-around',
        variable,
        namespace: tr.namespace,
        key: { kind: 'unbounded', reason: 'translator escapes as a value' },
        line: lineAt(source, m.index),
        index: m.index,
      })
    }
  }
  calls.sort((a, b) => a.index - b.index)

  for (const m of source.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"](next-intl(?:\/[\w-]+)*)['"]/g)) {
    for (const part of m[1].split(',')) {
      const [imported, alias] = part.trim().split(/\s+as\s+/)
      if (TRANSLATOR_FACTORIES.includes(imported)) {
        wrappers.push({ name: alias || imported, factory: imported, namespace: null, namespaceExpression: 'caller', reexport: true, line: lineAt(source, m.index) })
      }
    }
  }

  const surface = []
  for (const [localName, n] of local) {
    if (!SURFACE_NAMES.includes(n.imported) && n.imported !== 'default') continue
    const label = n.imported === 'default' ? `${n.source} default` : n.imported
    const re = new RegExp(`(?<![\\w$.])${escapeRe(localName)}(?![\\w$])`, 'g')
    for (const m of source.matchAll(re)) {
      const line = lineAt(source, m.index)
      if (imports.some((imp) => imp.line === line)) continue
      surface.push({ name: label, source: n.source, line })
    }
  }

  return {
    file,
    isClient,
    imports: imports.map((i) => ({ source: i.source, names: i.names.map((n) => n.imported), line: i.line })),
    translators: translators.map(({ index, ...rest }) => rest),
    calls: calls.map(({ index, ...rest }) => rest),
    wrappers,
    surface,
  }
}

export function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object') {
      out[full] = { nested: true }
      flatten(v, full, out)
    } else out[full] = String(v)
  }
  return out
}

export function loadCatalog(messagesDir, pattern, locale) {
  const file = path.join(messagesDir, ...pattern.split('{locale}').join(locale).split('/'))
  return flatten(JSON.parse(fs.readFileSync(file, 'utf8')))
}

export function checkAgainstCatalog(call, catalog) {
  const leaf = (k) => typeof catalog[k] === 'string'
  const { key } = call
  if (key.kind === 'literal') {
    if (call.method === 'raw' && catalog[key.key] && !leaf(key.key)) return 'raw-object'
    if (call.method === 'has') return catalog[key.key] === undefined ? 'has-false' : 'has-true'
    return catalog[key.key] === undefined ? 'unknown-key' : 'ok'
  }
  if (key.kind === 'conditional') return key.keys.every(leaf) ? 'ok' : 'unknown-key'
  if (key.kind === 'template') {
    const matches = Object.keys(catalog).filter(
      (k) => leaf(k) && k.startsWith(key.prefix) && k.endsWith(key.suffix) && k.length > key.prefix.length + key.suffix.length
    )
    key.matches = matches.length
    return matches.length ? 'ok' : 'no-matches'
  }
  return 'unchecked'
}

export function verdict(call, isClient) {
  if (call.method === 'markup') return 'restructure: no native t.markup; use t.rich, or render HTML from a server component'
  if (call.method === 'passed-around') return 'restructure: import t from next-dialect where the call happens'
  if (call.method === 'raw') return 'restructure: no native t.raw'
  if (call.method === 'has') return 'restructure: no native t.has; resolve at build time from the catalog'
  switch (call.key.kind) {
    case 'literal':
      return 'mechanical'
    case 'conditional':
      return 'mechanical: split into one t() per branch'
    case 'template':
      return 'mechanical: template key bounded by its prefix'
    case 'template-multi':
      return 'restructure: native templates allow exactly one ${...}'
    default:
      return isClient
        ? 'restructure: unbounded key fails the client build; use a literal map, a template prefix, or t.dynamic(key, params, prefix)'
        : 'review: unbounded key works at runtime on the server, but fails typecheck with generated types'
  }
}

export function scanProject(root, { messages, pattern = '{locale}.json', locale = 'en' } = {}) {
  const catalog = messages ? loadCatalog(messages, pattern, locale) : null
  const sources = walkSources(root).map((file) => ({
    rel: path.relative(root, file).split(path.sep).join('/'),
    source: fs.readFileSync(file, 'utf8'),
  }))
  const wrapperHooks = new Map()
  for (const { rel, source } of sources) {
    if (!source.includes('next-intl')) continue
    for (const w of scanSource(source, rel).wrappers) {
      if (w.name && (w.reexport || /^(?:use|get)[A-Z]/.test(w.name))) wrapperHooks.set(w.name, { namespace: w.namespace, file: rel })
    }
  }
  const mentions = (source) => source.includes('next-intl') || [...wrapperHooks.keys()].some((name) => source.includes(name))
  const files = []
  for (const { rel, source } of sources) {
    if (!mentions(source)) continue
    const result = scanSource(source, rel, { wrapperHooks })
    if (!result.imports.length && !result.calls.length && !result.wrappers.length) continue
    for (const call of result.calls) {
      if (catalog) call.catalog = checkAgainstCatalog(call, catalog)
      call.verdict = verdict(call, result.isClient)
    }
    files.push(result)
  }
  return { root, files, summary: summarize(files) }
}

export function summarize(files) {
  const count = (pred) => files.reduce((n, f) => n + f.calls.filter(pred).length, 0)
  const surfaceCount = {}
  for (const f of files) for (const s of f.surface) surfaceCount[s.name] = (surfaceCount[s.name] || 0) + 1
  return {
    files: files.length,
    clientFiles: files.filter((f) => f.isClient).length,
    translators: files.reduce((n, f) => n + f.translators.length, 0),
    calls: count(() => true),
    byMethod: Object.fromEntries(['call', 'rich', 'raw', 'has', 'markup', 'passed-around'].map((m) => [m, count((c) => c.method === m)])),
    byKeyKind: Object.fromEntries(
      ['literal', 'conditional', 'template', 'template-multi', 'unbounded', 'missing'].map((k) => [k, count((c) => c.key.kind === k)])
    ),
    unknownKeys: count((c) => c.catalog === 'unknown-key' || c.catalog === 'no-matches'),
    restructure: count((c) => c.verdict && c.verdict.startsWith('restructure')),
    wrappers: files.flatMap((f) => f.wrappers.map((w) => `${f.file}:${w.line} ${w.name || '(anonymous)'}`)),
    surface: surfaceCount,
  }
}

function formatText(report) {
  const lines = []
  for (const f of report.files) {
    lines.push(`${f.file}${f.isClient ? ' [client]' : ''}`)
    for (const tr of f.translators) {
      lines.push(`  ${f.file}:${tr.line} ${tr.factory}(${tr.namespaceStatus === 'dynamic' ? '<dynamic>' : JSON.stringify(tr.namespace)})${tr.withLocale ? ' with explicit locale' : ''}`)
    }
    for (const c of f.calls) {
      const k = c.key
      const keyText =
        k.kind === 'literal' ? k.key : k.kind === 'template' ? `${k.prefix}*${k.suffix}` : k.kind === 'conditional' ? k.keys.join(' | ') : k.expression || k.native || k.reason || k.kind
      lines.push(`  ${f.file}:${c.line} ${c.method} ${k.kind} ${keyText}${c.catalog ? ` [${c.catalog}]` : ''} -> ${c.verdict}`)
    }
    for (const w of f.wrappers) lines.push(`  ${f.file}:${w.line} wrapper ${w.name || '(anonymous)'} around ${w.factory}`)
    for (const s of f.surface) lines.push(`  ${f.file}:${s.line} uses ${s.name}`)
  }
  lines.push('', JSON.stringify(report.summary, null, 2))
  return lines.join('\n')
}

function parseArgv(argv) {
  const opts = { root: '.', json: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--messages') opts.messages = argv[++i]
    else if (a === '--pattern') opts.pattern = argv[++i]
    else if (a === '--locale') opts.locale = argv[++i]
    else opts.root = a
  }
  return opts
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const opts = parseArgv(process.argv.slice(2))
  const report = scanProject(path.resolve(opts.root), opts)
  process.stdout.write((opts.json ? JSON.stringify(report, null, 2) : formatText(report)) + '\n')
}
