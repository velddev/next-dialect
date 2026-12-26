import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { Session } from 'node:inspector/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scratchParent } from './scratch.mjs'
import { buildLocaleTables, segmentTableUrls } from '../src/url-locale.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'fixtures', 'types')
const PACKAGE_TYPES = path.join(HERE, '..', 'types', 'index.d.ts')
const COMMITTED = path.join(HERE, 'types', 'dialect-messages.d.ts')
const SCRATCH = fs.mkdtempSync(path.join(scratchParent(HERE), '.scratch-types-'))
after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }))

const TYPE_CHECK_BUDGETS = [
  { keys: 500, compilerCalls: 17_000_000 },
  { keys: 1000, compilerCalls: 38_000_000 },
  { keys: 5000, types: 150_000, instantiations: 1_200_000 },
]

process.env.DIALECT_MESSAGES_PATTERN = '{locale}/messages.json'

const require_ = createRequire(import.meta.url)
const typegen = require_('../src/compiler/types.cjs')
const { loadResolved } = require_('../src/compiler/catalog.cjs')

function signature(message) {
  const { params, tags } = typegen.messageSignature(message)
  return {
    params: Object.fromEntries(
      [...params].map(([name, atoms]) => [name, atoms.map((a) => (a.kind === 'literal' ? a.value : a.kind))])
    ),
    tags,
  }
}

test('static messages have no params and no tags', () => {
  assert.deepEqual(signature('Plain text'), { params: {}, tags: [] })
  assert.deepEqual(signature("Escaped '{braces}' stay text"), { params: {}, tags: [] })
})

test('simple arguments accept strings and numbers', () => {
  assert.deepEqual(signature('{a}, {b}'), { params: { a: ['string', 'number'], b: ['string', 'number'] }, tags: [] })
})

test('number, plural and selectordinal take numbers; date and time take Date or timestamps', () => {
  assert.deepEqual(signature('{n, number, percent}').params, { n: ['number'] })
  assert.deepEqual(signature('{n, plural, one {#} other {#}}').params, { n: ['number'] })
  assert.deepEqual(signature('{n, selectordinal, one {#st} other {#th}}').params, { n: ['number'] })
  assert.deepEqual(signature('{d, date, medium}').params, { d: ['Date', 'number'] })
  assert.deepEqual(signature('{d, time, short}').params, { d: ['Date', 'number'] })
})

test('select is the union of its options, open to strings only with other', () => {
  assert.deepEqual(signature('{s, select, a {A} b {B} other {O}}').params, { s: ['a', 'b', 'string'] })
  assert.deepEqual(signature('{s, select, a {A} b {B}}').params, { s: ['a', 'b'] })
})

test('params nested in plural and select branches and tags are found', () => {
  const sig = signature(
    '{count, plural, =0 {<b>{name}</b> has none} other {{name} has # from {sender, select, me {me} other {them}}}}'
  )
  assert.deepEqual(sig.params, {
    count: ['number'],
    name: ['string', 'number'],
    sender: ['me', 'string'],
  })
  assert.deepEqual(sig.tags, ['b'])
})

test('a param used in several places takes the narrowest type', () => {
  assert.deepEqual(signature('{n} is {n, plural, one {one} other {many}}').params, { n: ['number'] })
  assert.deepEqual(signature('{d, date} {d, number}').params, { d: ['number'] })
  assert.deepEqual(signature('{s, select, a {A} other {O}} {s}').params, { s: ['a', 'string'] })
  assert.deepEqual(signature('{s, select, a {A} b {B}} {s, number}').params, { s: [] })
})

test('declarations list every key with its params and tags', () => {
  const out = typegen.renderDeclarations({
    'home.title': 'Hi',
    'home.cart.items': '{count, plural, one {# item} other {# items}}',
    'plan.current': '{tier, select, pro {Pro} other {Free}}',
    'legal.terms': 'Read the <link>terms</link>, {name}.',
    root: 'Root',
  })
  assert.match(out, /^import 'next-dialect'\n/)
  assert.ok(out.includes(`declare module 'next-dialect' {`))
  assert.ok(out.includes(`"home.title": { params: {}; tags: never };`))
  assert.ok(out.includes(`"home.cart.items": { params: { "count": number }; tags: never };`))
  assert.ok(out.includes(`"plan.current": { params: { "tier": "pro" | (string & {}) }; tags: never };`))
  assert.ok(out.includes(`"legal.terms": { params: { "name": string | number }; tags: "link" };`))
  assert.ok(out.includes(`"root": { params: {}; tags: never };`))
  assert.ok(!out.includes('Namespaces'))
  assert.ok(!out.includes('next-intl'))
})

test('short repeated signatures stay inline when an alias would increase declaration size', () => {
  const out = typegen.renderDeclarations({ a: '{count, plural, other {#}}', b: '{count, number}' })
  assert.ok(out.includes('"a": { params: { "count": number }; tags: never };'))
  assert.ok(out.includes('"b": { params: { "count": number }; tags: never };'))
  assert.ok(!out.includes('MessageSignature'))
})

test('equal signatures share one declaration regardless of message text or key order', () => {
  const catalog = { b: 'Hi {name}', a: 'Welcome {name}', c: '<b>{name}</b>', d: 'Bye {name}' }
  const out = typegen.renderDeclarations(catalog)
  assert.equal(out, typegen.renderDeclarations({ d: catalog.d, a: catalog.a, c: catalog.c, b: catalog.b }))
  assert.match(out, /type MessageSignature0 = { params: { "name": string \| number }; tags: never }/)
  assert.match(out, /"a": MessageSignature0;/)
  assert.match(out, /"b": MessageSignature0;/)
  assert.match(out, /"d": MessageSignature0;/)
  assert.match(out, /"c": { params: { "name": string \| number }; tags: "b" };/)
})

test('the committed type-test declarations match the fixture catalog', () => {
  const catalog = loadResolved(FIXTURE, 'en', 'en')
  assert.equal(fs.readFileSync(COMMITTED, 'utf8'), typegen.renderDeclarations(catalog))
})

test('generateTypes reads the catalog through the configured messagesPattern', () => {
  const flat = path.join(SCRATCH, 'flat-messages')
  fs.mkdirSync(flat, { recursive: true })
  fs.copyFileSync(path.join(FIXTURE, 'en', 'messages.json'), path.join(flat, 'en.json'))
  const output = path.join(SCRATCH, 'flat', 'dialect-messages.d.ts')
  const result = typegen.generateTypes({ messagesDir: flat, defaultLocale: 'en', messagesPattern: '{locale}.json', output })
  assert.equal(result.keys, 11)
  assert.equal(fs.readFileSync(output, 'utf8'), fs.readFileSync(COMMITTED, 'utf8'))
})

test('generateTypes writes only when the content changes', () => {
  const output = path.join(SCRATCH, 'nested', 'dialect-messages.d.ts')
  const options = { messagesDir: FIXTURE, defaultLocale: 'en', output }
  const first = typegen.generateTypes(options)
  assert.equal(first.changed, true)
  assert.equal(first.keys, 11)
  const stamp = new Date(2000, 0, 1)
  fs.utimesSync(output, stamp, stamp)
  assert.equal(typegen.generateTypes(options).changed, false)
  assert.equal(fs.statSync(output).mtime.getTime(), stamp.getTime())
  fs.appendFileSync(output, 'stale')
  assert.equal(typegen.generateTypes(options).changed, true)
  assert.ok(!fs.readFileSync(output, 'utf8').includes('stale'))
  assert.deepEqual(fs.readdirSync(path.dirname(output)), ['dialect-messages.d.ts'])
})

test('unchanged generation skips parsing and invalidates on source or output changes', (t) => {
  const messagesDir = path.join(SCRATCH, 'cached')
  fs.mkdirSync(messagesDir)
  const source = path.join(messagesDir, 'en.json')
  const output = path.join(messagesDir, 'messages.d.ts')
  const options = { messagesDir, defaultLocale: 'en', messagesPattern: '{locale}.json', output }
  fs.writeFileSync(source, JSON.stringify({ greeting: 'Hello' }))
  assert.equal(typegen.generateTypes(options).changed, true)
  const parse = t.mock.method(JSON, 'parse')
  assert.deepEqual(typegen.generateTypes(options), { output, changed: false, keys: 1 })
  assert.equal(parse.mock.callCount(), 0)
  parse.mock.restore()
  fs.writeFileSync(source, JSON.stringify({ greeting: 'Hi {name}', title: 'Title' }))
  assert.deepEqual(typegen.generateTypes(options), { output, changed: true, keys: 2 })
  fs.unlinkSync(output)
  assert.equal(typegen.generateTypes(options).changed, true)
  assert.match(fs.readFileSync(output, 'utf8'), /"name": string \| number/)
})

test('same-size edits within one timestamp tick regenerate declarations', (t) => {
  const messagesDir = path.join(SCRATCH, 'same-tick')
  fs.mkdirSync(messagesDir)
  const source = path.join(messagesDir, 'en.json')
  const output = path.join(messagesDir, 'messages.d.ts')
  const options = { messagesDir, defaultLocale: 'en', messagesPattern: '{locale}.json', output }
  fs.writeFileSync(source, JSON.stringify({ greeting: 'Hello {name}' }))
  const stat = fs.statSync
  const original = stat(source)
  const originalBigInt = stat(source, { bigint: true })
  t.mock.method(fs, 'statSync', (file, options) => {
    if (file === source) return options?.bigint ? originalBigInt : original
    return stat(file, options)
  })
  assert.equal(typegen.generateTypes(options).changed, true)
  fs.writeFileSync(source, JSON.stringify({ greeting: 'Hello {user}' }))
  assert.equal(typegen.generateTypes(options).changed, true)
  assert.match(fs.readFileSync(output, 'utf8'), /"user": string \| number/)
})

test('withDialect generates the declarations, honours output and types: false', async () => {
  const { withDialect } = await import('../src/config.mjs')
  const output = path.join(SCRATCH, 'from-config.d.ts')
  withDialect(
    {},
    {
      locales: ['en', 'nl'],
      messages: FIXTURE,
      messagesPattern: '{locale}/messages.json',
      types: { output },
    }
  )
  assert.ok(fs.readFileSync(output, 'utf8').includes('"home.cart.items"'))

  const defaultOutput = path.resolve(typegen.DEFAULT_OUTPUT)
  const existedBefore = fs.existsSync(defaultOutput)
  withDialect({}, { locales: ['en'], messages: FIXTURE, messagesPattern: '{locale}/messages.json', types: false })
  assert.equal(fs.existsSync(defaultOutput), existedBefore)
  assert.equal(typegen.resolveTypesOptions({ messages: FIXTURE, defaultLocale: 'en', types: false }), null)
  assert.equal(
    typegen.resolveTypesOptions({ messages: FIXTURE, defaultLocale: 'en' }).output,
    path.resolve(typegen.DEFAULT_OUTPUT)
  )
})

function catalogWatcher(t, file) {
  const { mock } = t.mock.method(fs, 'watch', () => ({ unref() {} }))
  return {
    regenerateAfter(edit) {
      assert.deepEqual(mock.calls.map((call) => call.arguments[0]), [path.dirname(file)])
      const [, onChange] = mock.calls[0].arguments
      t.mock.timers.enable({ apis: ['setTimeout'] })
      edit()
      onChange('change', path.basename(file))
      t.mock.timers.runAll()
      t.mock.timers.reset()
    },
  }
}

test('dev mode regenerates when the default-locale catalog changes', (t) => {
  const messages = path.join(SCRATCH, 'watched')
  fs.mkdirSync(path.join(messages, 'en'), { recursive: true })
  const file = path.join(messages, 'en', 'messages.json')
  fs.writeFileSync(file, JSON.stringify({ a: 'A' }))
  const output = path.join(SCRATCH, 'watched.d.ts')
  const watcher = catalogWatcher(t, file)
  typegen.setupTypes({ messages, defaultLocale: 'en', types: { output } }, { watch: true })
  assert.ok(!fs.readFileSync(output, 'utf8').includes('"b"'))
  watcher.regenerateAfter(() => fs.writeFileSync(file, JSON.stringify({ a: 'A', b: 'Hi {who}' })))
  assert.ok(fs.readFileSync(output, 'utf8').includes('"b": { params: { "who": string | number }'), 'declarations were not regenerated')
})

test('dev mode recovers when the catalog starts out invalid', (t) => {
  const messages = path.join(SCRATCH, 'recovering')
  fs.mkdirSync(path.join(messages, 'en'), { recursive: true })
  const file = path.join(messages, 'en', 'messages.json')
  fs.writeFileSync(file, '{ "a": ')
  const output = path.join(SCRATCH, 'recovering.d.ts')
  const watcher = catalogWatcher(t, file)
  const previous = process.env
  t.after(() => (process.env = previous))
  process.env = { ...previous, NODE_ENV: 'development' }
  const warn = t.mock.method(console, 'warn', () => {})
  assert.equal(typegen.setupTypes({ messages, defaultLocale: 'en', types: { output } }, { watch: true }), null)
  assert.ok(warn.mock.calls.some((call) => call.arguments[0].includes(file)), 'warning should name the invalid catalog')
  assert.ok(!fs.existsSync(output))
  watcher.regenerateAfter(() => fs.writeFileSync(file, JSON.stringify({ a: 'Hi {who}' })))
  assert.ok(fs.existsSync(output), 'declarations were not generated after the catalog was fixed')
  assert.ok(fs.readFileSync(output, 'utf8').includes('"a": { params: { "who": string | number }'))
})

function openSharedWatcher(dir) {
  try {
    return fs.watch(dir)
  } catch (error) {
    if (error.code === 'EMFILE') return null
    throw error
  }
}

test('dev mode regenerates when the operating system reports a write to the catalog', async (t) => {
  const messages = path.join(SCRATCH, 'written')
  const folder = path.join(messages, 'en')
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(folder, 'messages.json')
  fs.writeFileSync(file, JSON.stringify({ a: 'A' }))
  const sharedWatcher = openSharedWatcher(folder)
  if (!sharedWatcher) return t.skip('every file watcher this user may open is in use')
  t.after(() => sharedWatcher.close())
  const output = path.join(SCRATCH, 'written.d.ts')
  typegen.setupTypes({ messages, defaultLocale: 'en', types: { output } }, { watch: true })
  assert.ok(!fs.readFileSync(output, 'utf8').includes('"b"'))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reported = once(sharedWatcher, 'change')
  fs.writeFileSync(file, JSON.stringify({ a: 'A', b: 'B' }))
  await reported
  await new Promise(setImmediate)
  t.mock.timers.runAll()
  assert.ok(fs.readFileSync(output, 'utf8').includes('"b"'), 'declarations were not regenerated')
})

const TEMPLATE_USAGE = [
  "import { t } from 'next-dialect'",
  'const s = String(Math.random())',
  't(`big.k${s}`, { name: 1, count: 2 })',
  't.rich(`big.k${s}`, { name: 1, count: 2, b: (c) => c })',
  't("big.k0", { name: "Ada", count: 2 })',
  't.rich("big.k1", { name: "Ada", count: 2, b: (c) => c })',
  '// @ts-expect-error',
  't("big.k0", { name: "Ada", count: "2" })',
  '// @ts-expect-error',
  't(`big.k${s}`, { name: 1 })',
  '// @ts-expect-error',
  't.rich(`big.k${s}`, { name: 1, count: 2 })',
  '// @ts-expect-error',
  't(`small.${s}`)',
  '',
].join('\n')

function largeNamespaceProgram(ts, keys) {
  const dir = path.join(SCRATCH, `large-${keys}`)
  fs.mkdirSync(dir)
  const catalog = {}
  for (let i = 0; i < keys; i++) {
    catalog[`big.k${i}`] = i % 2 ? `Hi {name}, {count, plural, one {# item} other {# items}} <b>${i}</b>` : `Plain ${i} {name} {count, number}`
  }
  const calls = [TEMPLATE_USAGE]
  if (keys === 5000) {
    for (let i = 0; i < 40; i++) {
      catalog[`other.label${i}`] = 'Hi {name}'
      calls.push('t(`${s}.label' + i + '`, { name: 1 })')
      catalog[`group${i}.plain`] = 'Hi {name}'
      catalog[`group${i}.rich`] = '<b>{count, number}</b>'
      calls.push('t(`group' + i + '.${s}`, { name: 1 })')
      calls.push('t.rich(`group' + i + '.${s}`, { name: 1, count: 2, b: (c) => c })')
    }
  }
  fs.writeFileSync(path.join(dir, 'dialect-messages.d.ts'), typegen.renderDeclarations(catalog))
  fs.writeFileSync(path.join(dir, 'usage.ts'), calls.join('\n'))
  const config = {
    extends: path.join(HERE, 'types', 'tsconfig.json'),
    compilerOptions: { paths: { 'next-dialect': [PACKAGE_TYPES] } },
    files: ['dialect-messages.d.ts', 'usage.ts'],
  }
  const { fileNames, options, errors } = ts.parseJsonConfigFileContent(config, ts.sys, dir)
  assert.deepEqual(errors, [])
  const program = ts.createProgram(fileNames, options)
  program.getTypeChecker()
  return program
}

function typeErrors(ts, program) {
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
}

async function countCalls(file, work) {
  const session = new Session()
  session.connect()
  try {
    await session.post('Profiler.enable')
    await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
    work()
    const { result } = await session.post('Profiler.takePreciseCoverage')
    const functions = result.filter(({ url }) => url.endsWith(path.basename(file))).flatMap((script) => script.functions)
    return functions.reduce((sum, { ranges }) => sum + ranges[0].count, 0)
  } finally {
    session.disconnect()
  }
}

function countTypes(program, work) {
  work()
  return { types: program.getTypeCount(), instantiations: program.getInstantiationCount() }
}

test('a template over a 5,000-key namespace costs a bounded amount of type-checking work', async () => {
  const ts = require_('typescript')
  const compiler = require_.resolve('typescript')
  for (const { keys, ...budgets } of TYPE_CHECK_BUDGETS) {
    const program = largeNamespaceProgram(ts, keys)
    const check = () => assert.deepEqual(typeErrors(ts, program), [])
    const spent = 'compilerCalls' in budgets ? { compilerCalls: await countCalls(compiler, check) } : countTypes(program, check)
    for (const [work, budget] of Object.entries(budgets)) {
      assert.ok(spent[work] > 0, `TypeScript reported no ${work} for ${keys} keys`)
      assert.ok(spent[work] <= budget, `${keys} keys took ${spent[work]} ${work}, over the budget of ${budget}`)
    }
  }
})

async function loadTypedModule(name) {
  const ts = require_('typescript')
  const source = fs.readFileSync(path.join(HERE, 'types', `${name}.ts`), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  const file = path.join(SCRATCH, `${name}.mjs`)
  fs.writeFileSync(file, outputText)
  return import(pathToFileURL(file).href)
}

test('a url locale state built from the declared type works with segmentTableUrls', async () => {
  const { state } = await loadTypedModule('url-locale-state')
  assert.deepEqual(segmentTableUrls(state, 'en', '[locale]/page'), [state.tables.en['/[locale]/page']])
  assert.deepEqual(segmentTableUrls(state, 'nl', '[locale]/page'), [])
})

test('buildLocaleTables takes the declared options and returns exactly the declared fields', async () => {
  const { tableOptions, localeTables } = await loadTypedModule('url-locale-state')
  const build = (options) => buildLocaleTables({ ...tableOptions, ...options, messages: FIXTURE })
  const built = build({})
  assert.deepEqual(built.errors, [])
  assert.deepEqual(Object.keys(built).sort(), Object.keys(localeTables).sort())
  assert.deepEqual(Object.keys(built.chunkTables.en), tableOptions.late['/[locale]/page'])
  assert.notEqual(built.tables.en['/[locale]/page'], build({ tableFormat: 'other-format' }).tables.en['/[locale]/page'])
})
