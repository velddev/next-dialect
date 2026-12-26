import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { classifyKey, readCallArgs, scanProject, scanSource } from './scripts/scan.mjs'

const SCRIPT = fileURLToPath(new URL('./scripts/scan.mjs', import.meta.url))

const SCRATCH = fileURLToPath(new URL('../../node_modules/.cache/next-dialect-tests/', import.meta.url))

function project(files) {
  fs.mkdirSync(SCRATCH, { recursive: true })
  const root = fs.mkdtempSync(path.join(SCRATCH, 'scan-next-intl-'))
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  }
  return root
}

const CATALOG = {
  home: { title: 'Home', greeting: 'Hi {name}', terms: 'Read <link>terms</link>' },
  status: { active: 'Active', closed: 'Closed' },
  plans: { list: ['a', 'b'], free: { label: 'Free' } },
}

test('readCallArgs splits top-level arguments and skips strings, templates and nesting', () => {
  const src = "t('a,b', { x: f(1, 2), y: `q,${g(3, 4)}` }, [5, 6])"
  const { args } = readCallArgs(src, 1)
  assert.deepEqual(readCallArgs("t('ns')('key')", 1), { args: ["'ns'"], end: 6 })
  assert.deepEqual(args, ["'a,b'", '{ x: f(1, 2), y: `q,${g(3, 4)}` }', '[5, 6]'])
})

test('classifyKey joins namespaces and bounds template keys', () => {
  assert.deepEqual(classifyKey("'title'", 'home'), { kind: 'literal', key: 'home.title' })
  assert.deepEqual(classifyKey('`${s}`', 'status'), { kind: 'template', prefix: 'status.', suffix: '' })
  assert.deepEqual(classifyKey('`${s}`', ''), { kind: 'unbounded', native: '`${s}`' })
  assert.deepEqual(classifyKey('`x.${a}.${b}`', ''), { kind: 'template-multi', native: '`x.${a}.${b}`' })
  assert.deepEqual(classifyKey("on ? 'active' : 'closed'", 'status'), {
    kind: 'conditional',
    keys: ['status.active', 'status.closed'],
  })
  assert.deepEqual(classifyKey('key', 'home'), { kind: 'unbounded', expression: 'key' })
})

test('scanSource attributes each call to the nearest translator declaration', () => {
  const src = `'use client'
import { useTranslations } from 'next-intl'
export function A() {
  const t = useTranslations('home')
  return t('title')
}
export function B() {
  const t = useTranslations('status')
  return t.rich('active', { b: (c) => c })
}`
  const result = scanSource(src, 'a.jsx')
  assert.equal(result.isClient, true)
  assert.deepEqual(
    result.calls.map((c) => [c.method, c.key.key, c.line]),
    [
      ['call', 'home.title', 5],
      ['rich', 'status.active', 9],
    ]
  )
})

test('scanSource reads getTranslations with an options object and flags provider and formatter use', () => {
  const src = `import { getTranslations, getFormatter } from 'next-intl/server'
import { NextIntlClientProvider } from 'next-intl'
export async function generateMetadata({ params }) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'home' })
  const format = await getFormatter()
  return { title: t('title') }
}
export default function L({ children }) {
  return <NextIntlClientProvider>{children}</NextIntlClientProvider>
}`
  const result = scanSource(src, 'layout.jsx')
  assert.deepEqual(result.translators.map((t) => [t.factory, t.namespace, t.withLocale]), [['getTranslations', 'home', true]])
  assert.deepEqual(result.calls.map((c) => c.key.key), ['home.title'])
  assert.deepEqual(
    [...new Set(result.surface.map((s) => s.name))].sort(),
    ['NextIntlClientProvider', 'getFormatter']
  )
})

test('a translator passed as a value is reported as escaping', () => {
  const src = `import { useTranslations } from 'next-intl'
export function A() {
  const t = useTranslations('home')
  return <Row label={t} format={(x) => t('title')} />
}`
  const methods = scanSource(src, 'a.jsx').calls.map((c) => c.method)
  assert.deepEqual(methods.sort(), ['call', 'passed-around'])
})

test('scanProject follows wrapper hooks across files and checks keys against a folder catalog', () => {
  const root = project({
    'messages/en/messages.json': CATALOG,
    'src/hooks/useT.ts': `import { useTranslations } from 'next-intl'
export function useT(namespace: string) {
  return useTranslations(namespace)
}
export const useStatus = () => useTranslations('status')`,
    'src/app/[locale]/page.tsx': `import { getTranslations } from 'next-intl/server'
export default async function Page({ id }) {
  const t = await getTranslations('home')
  const p = await getTranslations('plans')
  return <>{t('title')}{t('missing')}{t(id)}{p.raw('list')}{p.has('free.label')}</>
}`,
    'src/components/Badge.tsx': `'use client'
import { useT, useStatus } from '../hooks/useT'
export function Badge({ s, a, b }) {
  const t = useT('status')
  const st = useStatus()
  return <>{t(\`\${s}\`)}{st('closed')}{t(\`\${a}.\${b}\`)}{t(s)}</>
}`,
    'src/i18n/intl.ts': `export { useTranslations, getTranslations as getT } from 'next-intl'`,
    'src/components/Reexported.tsx': `import { useTranslations } from '../i18n/intl'
export function R() {
  const t = useTranslations('home')
  return t('greeting', { name: 'x' })
}`,
    'src/unrelated.ts': `export const x = 1`,
  })
  const report = scanProject(path.join(root, 'src'), {
    messages: path.join(root, 'messages'),
    pattern: '{locale}/messages.json',
  })
  const byFile = Object.fromEntries(report.files.map((f) => [f.file, f]))
  assert.deepEqual(Object.keys(byFile).sort(), ['app/[locale]/page.tsx', 'components/Badge.tsx', 'components/Reexported.tsx', 'hooks/useT.ts', 'i18n/intl.ts'])
  assert.deepEqual(
    byFile['hooks/useT.ts'].wrappers.map((w) => [w.name, w.namespace]),
    [
      ['useT', null],
      ['useStatus', 'status'],
    ]
  )

  const page = byFile['app/[locale]/page.tsx'].calls.map((c) => [c.method, c.key.kind, c.catalog, c.verdict.split(':')[0]])
  assert.deepEqual(page, [
    ['call', 'literal', 'ok', 'mechanical'],
    ['call', 'literal', 'unknown-key', 'mechanical'],
    ['call', 'unbounded', 'unchecked', 'review'],
    ['raw', 'literal', 'raw-object', 'restructure'],
    ['has', 'literal', 'has-true', 'restructure'],
  ])

  const badge = byFile['components/Badge.tsx'].calls.map((c) => [c.namespace, c.key.kind, c.catalog, c.verdict.split(':')[0]])
  assert.deepEqual(badge, [
    ['status', 'template', 'ok', 'mechanical'],
    ['status', 'literal', 'ok', 'mechanical'],
    ['status', 'template-multi', 'unchecked', 'restructure'],
    ['status', 'unbounded', 'unchecked', 'restructure'],
  ])
  assert.equal(byFile['components/Badge.tsx'].calls[0].key.matches, 2)

  assert.deepEqual(
    byFile['i18n/intl.ts'].wrappers.map((w) => [w.name, w.factory, w.reexport]),
    [
      ['useTranslations', 'useTranslations', true],
      ['getT', 'getTranslations', true],
    ]
  )
  assert.deepEqual(
    byFile['components/Reexported.tsx'].calls.map((c) => [c.key.key, c.catalog, c.hasParams]),
    [['home.greeting', 'ok', true]]
  )

  assert.equal(report.summary.calls, 10)
  assert.equal(report.summary.unknownKeys, 1)
  assert.equal(report.summary.restructure, 4)
})

test('the CLI prints a JSON report', () => {
  const root = project({
    'a.jsx': `import { useTranslations } from 'next-intl'
export const A = () => { const t = useTranslations('home'); return t('title') }`,
  })
  const run = spawnSync(process.execPath, [SCRIPT, root, '--json'], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const report = JSON.parse(run.stdout)
  assert.equal(report.summary.calls, 1)
  assert.equal(report.files[0].calls[0].key.key, 'home.title')
})

test('measurePage counts catalog messages in the HTML and in the scripts it loads', async () => {
  const { measurePage, scriptUrls } = await import('./scripts/measure.mjs')
  const http = await import('node:http')
  const catalog = { 'home.title': 'Welcome to the dashboard', 'home.other': 'Not on this page at all', 'x': 'short' }
  const server = http.createServer((req, res) => {
    if (req.url === '/en') {
      res.end('<html><script src="/_next/static/a.js"></script><h1>Welcome to the dashboard</h1></html>')
    } else if (req.url === '/_next/static/a.js') {
      res.end('self.x={"home.other":"Not on this page at all"}')
    } else {
      res.statusCode = 404
      res.end()
    }
  })
  await new Promise((r) => server.listen(0, r))
  try {
    const base = `http://localhost:${server.address().port}`
    assert.deepEqual(scriptUrls('<script async src="/a.js?x=1&amp;y=2"></script>', base + '/en'), [base + '/a.js?x=1&y=2'])
    const result = await measurePage(base + '/en', catalog)
    assert.equal(result.scripts.count, 1)
    assert.equal(result.html.messages, 1)
    assert.equal(result.scripts.messages, 1)
    assert.equal(result.scripts.messageBytes, Buffer.byteLength('Not on this page at all'))
    assert.equal(result.catalogShare, 0.667)
    assert.equal(result.nextIntlProviderPayload, false)
    const { PROVIDER_PAYLOAD } = await import('./scripts/measure.mjs')
    assert.ok(PROVIDER_PAYLOAD.test('self.__next_f.push([1,"{\\"messages\\":{\\"compat\\":{}}}"])'))
  } finally {
    server.close()
  }
})

test('counts actual calls, including inline and typed translators, within their lexical scope', () => {
  const result = scanSource(`import * as intl from 'next-intl'; intl.useLocale()
    const t: Translator = intl.useTranslations('outer')
    function child(t) { return t('shadow') }
    { const t = intl.useTranslations('inner'); t?.['rich']('a') }
    const text = " t('fake') intl.useLocale()"
    t('b' as const)
    intl.useTranslations('inline').markup('c')
    const {raw, has: exists} = t
    raw('d'); exists('e')
    render(t); render(intl.useTranslations('other'))
    const dyn = intl.useTranslations(name)
    dyn('key')`)
  assert.deepEqual(
    result.calls.map((c) => [c.method, c.key.key || c.key.reason]),
    [
      ['rich', 'inner.a'],
      ['call', 'outer.b'],
      ['markup', 'inline.c'],
      ['raw', 'outer.d'],
      ['has', 'outer.e'],
      ['passed-around', 'translator escapes as a value'],
      ['passed-around', 'translator escapes as a value'],
      ['call', 'dynamic namespace'],
    ]
  )
  assert.equal(result.surface.length, 1)
  assert.deepEqual(result.wrappers, [])
})

test('links await and Promise.all results and keeps the locale flag for dynamic options', () => {
  const result = scanSource(`import {getTranslations as get} from 'next-intl/server'
    const options = {locale, namespace: 'one'} as const
    const [a, b] = await Promise.all([get(options), get({locale, namespace: \`x.\${id}\`})])
    a('first'); b('second')
    ;(await get('three'))('third')
    consume(await get({locale}))`)
  assert.deepEqual(
    result.translators.map((t) => [t.variable, t.namespace, t.withLocale]),
    [
      ['a', 'one', true],
      ['b', null, true],
      [null, 'three', false],
      [null, '', true],
    ]
  )
  assert.deepEqual(
    result.calls.map((c) => c.key.key || c.key.reason),
    ['one.first', 'dynamic namespace', 'three.third', 'translator escapes as a value']
  )
})

test('follows renamed, default and star exports without treating unrelated hooks as wrappers', () => {
  const root = project({
    'tsconfig.json': { compilerOptions: { paths: { '@/*': ['./*'] } } },
    'hooks.ts': `import {useTranslations} from 'next-intl'
      export default function useHome() { const t = useTranslations('home'); return t }
      export const useSection = (namespace) => useTranslations(namespace)`,
    'star.ts': "export * from 'next-intl'",
    'barrel.ts': "export {default as usePage, useSection as useS} from './hooks'",
    'other.ts': 'export const usePage = () => console.log',
    'client.ts': `import {usePage, useS} from '@/barrel'
      import {useTranslations as useT} from './star'
      import {usePage as other} from './other'
      usePage()('a'); useS('section')('b'); useT('root')('c'); other()('d')`,
  })
  const { files, summary } = scanProject(root)
  assert.equal(summary.calls, 3)
  assert.deepEqual(
    files.find((f) => f.file === 'client.ts').calls.map((c) => c.key.key),
    ['home.a', 'section.b', 'root.c']
  )
})

test('reports configuration, navigation, provider props, mocks and declarations once', () => {
  const root = project({
    'globals.d.ts': "declare module 'next-intl' { interface AppConfig { Formats: typeof formats } }",
    'mock.test.ts': "vi.mock('next-intl'); jest.mock('next-intl/server')",
    'layout.tsx': `import {
        NextIntlClientProvider as Provider,
        useFormatter,
        useNow
      } from 'next-intl'
      const fmt = useFormatter()
      fmt.number(2, 'price')
      const view = <Provider messages={messages} formats={formats} timeZone="UTC" onError={log}>{useNow()}</Provider>`,
    'routing.ts': `import {defineRouting} from 'next-intl/routing'
      import {createNavigation} from 'next-intl/navigation'
      import makeMiddleware from 'next-intl/middleware'
      const routing = defineRouting({locales: ['en', 'fr'], domains, pathnames, localePrefix: 'always'})
      export const {Link} = createNavigation(routing)
      export default makeMiddleware(routing)`,
    'page.tsx': "import {Link} from './routing'; const link = <Link href='/'>Home</Link>",
    'request.ts': `import {getRequestConfig} from 'next-intl/server'
      export default getRequestConfig(async () => ({locale, formats, messages, timeZone}))`,
    'messages/en.json': {},
  })
  const { files, summary } = scanProject(root, { messages: path.join(root, 'messages') })
  assert.deepEqual(summary.missingLocales, ['fr'])
  assert.deepEqual(
    { ...summary.surface },
    {
      'module augmentation': 1,
      'vi.mock': 1,
      'jest.mock': 1,
      NextIntlClientProvider: 1,
      useFormatter: 1,
      'useFormatter.number': 1,
      useNow: 1,
      defineRouting: 1,
      createNavigation: 1,
      'createNavigation.Link': 1,
      'next-intl/middleware default': 1,
      getRequestConfig: 1,
    }
  )
  const props = (name) => files.flatMap((f) => f.surface).find((s) => s.name === name).props
  assert.deepEqual(props('NextIntlClientProvider'), ['messages', 'formats', 'timeZone', 'onError'])
  assert.deepEqual(props('getRequestConfig'), ['locale', 'formats', 'messages', 'timeZone'])
  assert.deepEqual(props('defineRouting'), ['locales', 'domains', 'pathnames', 'localePrefix'])
})

test('checks own catalog entries, empty strings, arrays and missing locales', () => {
  const root = project({
    'en.json': '{"__proto__":"safe","empty":"","items":["item"],"odd $":"Odd","dotted.key":"dot"}',
    'a.ts': `import {useTranslations} from 'next-intl'
      const t = useTranslations()
      t('__proto__'); t('constructor'); t.has('toString'); t('empty'); t.raw('items')
      t('items'); t('items.0'); t('odd $'); t('dotted.key')`,
  })
  const { files } = scanProject(root, { messages: root })
  assert.deepEqual(
    files[0].calls.map((c) => c.catalog),
    ['ok', 'unknown-key', 'has-false', 'ok', 'raw-object', 'non-message', 'ok', 'ok', 'ok']
  )
  const missing = scanProject(root, { messages: root, locale: 'de' })
  assert.deepEqual(missing.summary.missingLocales, ['de'])
  assert.equal(missing.files[0].calls[0].catalog, 'missing-catalog')
})

test('recognizes type uses, extracted messages, commonjs and lazy server imports', () => {
  const result = scanSource(`import type {Formats} from 'next-intl'
    const formats = {} satisfies Formats
    type Locale = import('next-intl').Locale
    const {useExtracted, createTranslator} = require('next-intl')
    useExtracted()('Hello')
    createTranslator({messages, locale, namespace: 'plain'})('key')
    const {getTranslations} = await import('next-intl/server')
    const getSection = (namespace) => getTranslations({locale, namespace})
    ;(await getSection('home'))('title')`)
  assert.deepEqual(
    result.surface.map((s) => s.name),
    ['Formats', 'Locale', 'require', 'import']
  )
  assert.deepEqual(
    result.calls.map((c) => c.key.key),
    ['Hello', 'plain.key', 'home.title']
  )
  assert.equal(result.calls[0].extracted, true)
  assert.equal(result.translators.at(-1).withLocale, true)
})

test('follows reachable project wrappers outside the scan directory without scanning unrelated siblings', () => {
  const root = project({
    'tsconfig.json': { compilerOptions: { paths: { '@shared/*': ['./shared/*'] } } },
    'shared/hook.ts': "import {useTranslations} from 'next-intl'; export const useHome = () => useTranslations('home')",
    'shared/index.ts': "export {useHome as usePage} from './hook'",
    'shared/unrelated.ts': "import {useLocale} from 'next-intl'; useLocale()",
    'src/app.ts': "import {usePage} from '@shared/index'; usePage()('title')",
    'src/lazy.ts': "const {usePage: translate} = await import('../shared/index'); translate()('lazy')",
  })
  const { files, summary } = scanProject(path.join(root, 'src'))
  assert.deepEqual(
    files.map((f) => f.file),
    ['../shared/hook.ts', '../shared/index.ts', 'app.ts', 'lazy.ts']
  )
  assert.equal(files[2].calls[0].key.key, 'home.title')
  assert.equal(files[3].calls[0].key.key, 'home.lazy')
  assert.equal(summary.surface.useLocale, undefined)
})

test('resolves module choices and reports opaque runtime loads separately from confirmed usage', () => {
  const result = scanSource(`const name = server ? 'next-intl/server' : 'next-intl'
    const api = await import(name)
    const t = await api.getTranslations('home')
    t('title')
    const {useLocale} = require('next-' + 'intl')
    useLocale()
    const {getMessages} = await import(\`next-intl/\${entry}\`)
    getMessages()
    await import(getModuleName())
    await import(\`./messages/\${locale}.json\`)`)
  assert.deepEqual(
    result.calls.map((c) => c.key.key),
    ['home.title']
  )
  assert.deepEqual(
    result.surface.map((s) => s.name),
    ['import', 'import', 'require', 'useLocale', 'import', 'getMessages']
  )
  assert.deepEqual(
    result.reviews.map((r) => r.expression),
    ['import(getModuleName())']
  )
})

test('resolves reassigned translators and aliases by symbol and marks ambiguous namespaces', () => {
  const result = scanSource(`import {useTranslations} from 'next-intl'
    let label
    label = useTranslations('home')
    const old = label
    label = useTranslations('settings')
    label.rich('name')
    old('title')
    const labels = {}
    labels.current = label
    labels.current('title')
    function child(label) { label('shadow') }
    if (changed) label = old
    label('maybe')
    label = log
    label('unrelated')
    let t
    ;({t} = {t: old})
    t('key')
    labels[slot] = old`)
  assert.deepEqual(
    result.calls.map((c) => c.key.key || c.key.reason),
    ['settings.name', 'home.title', 'settings.title', 'dynamic namespace', 'home.key', 'translator escapes as a value']
  )
  assert.equal(result.reviews[0].reason, 'computed translator assignment')
})

test('checks each routed catalog while preserving primary locale results and counting each call once', () => {
  const root = project({
    'app.ts': `import {defineRouting} from 'next-intl/routing'
      import {useTranslations} from 'next-intl'
      const locales = ['en','de','fr','it'] as const
      defineRouting({locales})
      const t = useTranslations('home')
      t('title'); t.has('empty'); t(\`item.\${id}\`)`,
    'messages/en/main.json': { home: { title: 'Title', empty: '', item: { one: '1', two: '2' } } },
    'messages/de/main.json': { home: { item: { one: '1' } } },
    'messages/fr/main.json': { home: { empty: '' } },
  })
  const opts = { messages: path.join(root, 'messages'), pattern: '{locale}/main.json' }
  const { files, summary } = scanProject(root, opts)
  const [title, empty, item] = files[0].calls
  assert.equal(title.catalog, 'ok')
  assert.deepEqual({ ...title.catalogByLocale }, { en: 'ok', de: 'unknown-key', fr: 'unknown-key', it: 'missing-catalog' })
  assert.equal(empty.catalogByLocale.de, 'has-false')
  assert.equal(item.catalogByLocale.fr, 'no-matches')
  assert.equal(item.key.matches, 2)
  assert.equal(summary.unknownKeys, 2)
  assert.deepEqual(summary.missingLocales, ['it'])
  const run = spawnSync(process.execPath, [SCRIPT, root, '--messages', opts.messages, '--pattern', opts.pattern], {
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /home.title .*de: unknown-key.*it: missing-catalog/)
})
