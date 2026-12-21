import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { classifyKey, readCallArgs, scanProject, scanSource } from './scripts/scan.mjs'

const SCRIPT = fileURLToPath(new URL('./scripts/scan.mjs', import.meta.url))

const SCRATCH = path.join(os.homedir(), '.cache', 'next-dialect-tests')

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
