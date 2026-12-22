import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const bundlerFlags = process.argv.slice(2)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const app = path.join(root, '.dialect', 'rebuild-app')
const repoRoot = path.resolve(root, '..', '..')
const lateMessages = path.join(root, '.dialect', 'rebuild-late-messages')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')
const COMPILED_WIDGET = /inlines \d+ messages/

const json = (value) => JSON.stringify(value, null, 2)
const catalog = (marker, greeting = 'Hello') => json({ greeting, status: { base: 'Base', [marker]: marker } })

const FILES = {
  'package.json': json({ private: true, type: 'module' }),
  'next.config.mjs': `import path from 'node:path'
import { withDialect } from 'next-dialect/config'
const base = { locales: ['en', 'nl'], defaultLocale: 'en', messages: 'messages', localeSource: 'url', types: false }
export default withDialect(
  { turbopack: { root: path.resolve(import.meta.dirname, '../../../..') } },
  { ...base, ...JSON.parse(process.env.REBUILD_SETTINGS) }
)
`,
  'app/[locale]/layout.jsx': `export const generateStaticParams = () => [{ locale: 'en' }, { locale: 'nl' }]
export default async function Layout({ children, params }) {
  return <html lang={(await params).locale}><body>{children}</body></html>
}
`,
  'app/[locale]/page.jsx': `import Widget from '../../components/Widget'
export default function Page() {
  return <Widget />
}
`,
  'components/Widget.jsx': `'use client'
import { useState } from 'react'
import { t } from 'next-dialect'
export default function Widget() {
  const [name, setName] = useState('base')
  return <button onClick={() => setName('other')}>{t('greeting', { count: 1 })}{t.dynamic('status.' + name, undefined, 'status.')}</button>
}
`,
  'messages/en.json': catalog('first'),
  'messages/nl.json': catalog('dutch'),
  'messages/de.json': catalog('first', '{count, plural, one {# Gruß} other {# Grüße}}'),
  'moved/en/messages.json': catalog('moved'),
  'moved/nl/messages.json': catalog('moved'),
}

function createApp() {
  for (const dir of [app, lateMessages]) fs.rmSync(dir, { recursive: true, force: true })
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(app, rel)), { recursive: true })
    fs.writeFileSync(path.join(app, rel), content)
  }
}

function build(settings = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [NEXT_BIN, 'build', ...bundlerFlags], {
    cwd: app,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', REBUILD_SETTINGS: JSON.stringify(settings) },
  })
  return { status, output: stdout + stderr }
}

function compiled() {
  const manifest = JSON.parse(fs.readFileSync(path.join(app, '.next', 'dialect-url-locale.json'), 'utf8'))
  const [[chunk, keys]] = Object.entries(manifest.chunks).filter(([, all]) => all.includes('greeting'))
  return { keys, served: manifest.servedAs[chunk] }
}

function succeeds(name, settings) {
  const result = build(settings)
  assert.equal(result.status, 0, `${name}\n${result.output}`)
  return { ...compiled(), recompiled: COMPILED_WIDGET.test(result.output) }
}

function step(name, check) {
  check()
  console.log('  ok  ' + name)
}

console.log(`rebuilding on one cache (${bundlerFlags.join(' ') || 'default bundler'})`)
createApp()
const first = succeeds('first build')
assert.ok(first.recompiled)
assert.deepEqual(first.keys.filter((key) => key !== '@locale'), ['greeting', 'status.base', 'status.first'])

step('an unchanged config takes the compiled modules from the cache', () => {
  assert.deepEqual(succeeds('unchanged'), { ...first, recompiled: false })
})
step('a wrong messages path outside the bundler root fails, and correcting it builds again', () => {
  const wrong = build({ messages: path.join(path.dirname(repoRoot), 'missing-messages') })
  assert.notEqual(wrong.status, 0)
  assert.match(wrong.output, /missing-messages/)
  const { keys, served } = succeeds('corrected')
  assert.deepEqual({ keys, served }, { keys: first.keys, served: first.served })
})
step('catalogs created after a failed build are found without a config change', () => {
  assert.notEqual(build({ messages: lateMessages }).status, 0)
  fs.mkdirSync(lateMessages)
  for (const locale of ['en', 'nl']) fs.writeFileSync(path.join(lateMessages, `${locale}.json`), catalog('late'))
  assert.ok(succeeds('late', { messages: lateMessages }).keys.includes('status.late'))
})
step("changing messages and messagesPattern compiles the new catalog's keys", () => {
  const { keys } = succeeds('messages', { messages: 'moved', messagesPattern: '{locale}/messages.json' })
  assert.ok(keys.includes('status.moved') && !keys.includes('status.first'), keys.join())
})
step('adding a locale whose message needs ICU recompiles the call site', () => {
  const { keys, served } = succeeds('locales', { locales: ['en', 'nl', 'de'] })
  assert.ok(keys.includes('@locale'))
  assert.notEqual(served, first.served)
})
for (const dir of [app, lateMessages]) fs.rmSync(dir, { recursive: true, force: true })
