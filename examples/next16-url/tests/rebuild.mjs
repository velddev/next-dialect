import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const flags = process.argv.slice(2)
const babel = flags.includes('--babel')
const bundlerFlags = flags.filter((flag) => flag !== '--babel')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const app = path.join(root, '.dialect', 'rebuild-app')
const repoRoot = path.resolve(root, '..', '..')
const packageSource = path.join(repoRoot, 'packages', 'next-dialect')
const installedPackage = path.join(app, 'node_modules', 'next-dialect')
const lateMessages = path.join(root, '.dialect', 'rebuild-late-messages')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')
const webpack = bundlerFlags.includes('--webpack')
const babelOnTurbopack = babel && !webpack
const WEBPACK_MODULE = /(?<=[{,])\d+(?=:(?:\([\w$,]*\)|[\w$]+)=>)/g
const STRING_TABLE_ID = /"[0-9a-f]{10}"/g
const COMPILED_WIDGET = /inlines \d+ messages/

const json = (value) => JSON.stringify(value, null, 2)
const catalog = (marker, greeting = 'Hello') => json({ greeting, server: `server ${marker}`, status: { base: 'Base', [marker]: marker } })

const FILES = {
  'package.json': json({ private: true, type: 'module' }),
  'next.config.mjs': `import path from 'node:path'
import { withDialect } from 'next-dialect/config'
const base = { locales: ['en', 'nl'], defaultLocale: 'en', messages: 'messages', localeSource: 'url', types: false, compiler: '${babel ? 'babel' : 'loader'}' }
export default withDialect(
  { turbopack: { root: path.resolve(import.meta.dirname, '../../../..') } },
  { ...base, ...JSON.parse(process.env.REBUILD_SETTINGS) }
)
`,
  'app/layout.jsx': `export default function Layout({ children }) {
  return <html><body>{children}</body></html>
}
`,
  'app/[locale]/[lang]/layout.jsx': `export const generateStaticParams = () => [{ locale: 'en', lang: 'nl' }]
export default function Layout({ children }) {
  return children
}
`,
  'app/[locale]/[lang]/page.jsx': `import { t } from 'next-dialect'
import { serverLabel } from '../../../lib/server-label'
import Widget from '../../../components/Widget'
export default function Page() {
  return <main>{serverLabel(t)}<Widget /></main>
}
`,
  'components/Widget.jsx': `'use client'
import { useState } from 'react'
import { t } from 'next-dialect'
const label = (translate) => translate('greeting', { count: 1 })
export default function Widget() {
  const [name, setName] = useState('base')
  return <button onClick={() => setName('other')}>{label(t)}{t.dynamic('status.' + name, undefined, 'status.')}</button>
}
`,
  'lib/server-label.js': "export const serverLabel = (translate) => translate('server')\n",
  ...(babel && { '.babelrc': json({ presets: ['next/babel'], plugins: ['next-dialect/babel'] }) }),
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
  for (const part of ['package.json', 'src', 'types']) {
    fs.cpSync(path.join(packageSource, part), path.join(installedPackage, part), { recursive: true })
  }
}

function installPackage({ marker, version, appended = '' }) {
  const compiler = path.join('src', 'compiler', 'transform.cjs')
  const original = fs.readFileSync(path.join(packageSource, compiler), 'utf8')
  const emittedParams = 't.callExpression(icu, [lookup, params,'
  assert.equal(original.split(emittedParams).length, 2, 'the compiler emits t.dynamic from one place')
  const markedParams = `t.callExpression(icu, [lookup, t.logicalExpression('||', params, t.stringLiteral('${marker}')),`
  fs.writeFileSync(path.join(installedPackage, compiler), (marker ? original.replace(emittedParams, markedParams) : original) + appended)
  const manifest = JSON.parse(fs.readFileSync(path.join(packageSource, 'package.json'), 'utf8'))
  fs.writeFileSync(path.join(installedPackage, 'package.json'), json({ ...manifest, version: version || manifest.version }))
}

function compilerMarkers() {
  const chunks = path.join(app, '.next', 'static')
  const scripts = fs.readdirSync(chunks, { recursive: true }).filter((file) => file.endsWith('.js'))
  return [...new Set(scripts.flatMap((file) => fs.readFileSync(path.join(chunks, file), 'utf8').match(/compiled-by-\w+/g) || []))]
}

function outputScripts() {
  const dist = path.join(app, '.next')
  const scripts = ['static', 'server/app', 'server/chunks'].flatMap((dir) =>
    fs
      .readdirSync(path.join(dist, dir), { recursive: true })
      .filter((file) => file.endsWith('.js'))
      .map((file) => path.join(dir, file))
  )
  const buildId = fs.readFileSync(path.join(dist, 'BUILD_ID'), 'utf8')
  return scripts.map((file) => [file, fs.readFileSync(path.join(dist, file), 'utf8')].join('\n').replaceAll(buildId, 'BUILD_ID')).sort()
}

function codeInAnyModuleOrder(script) {
  const ids = new Set(script.match(WEBPACK_MODULE))
  assert.ok(ids.size, 'a webpack script defines modules')
  return script
    .replace(STRING_TABLE_ID, 'STRING_TABLE')
    .replace(/(?<![\w$.])\d+(?![\w$.])/g, (number) => (ids.has(number) ? 'MODULE' : number))
    .split(/(?<=[,;{}])/)
    .sort()
}

function onlyInFirst(fragments, others) {
  const unmatched = new Map()
  for (const fragment of others) unmatched.set(fragment, (unmatched.get(fragment) || 0) + 1)
  return fragments.filter((fragment) => {
    const left = unmatched.get(fragment) || 0
    unmatched.set(fragment, left - 1)
    return left <= 0
  })
}

function compiledPageCode() {
  const client = path.join('static', compiled().served)
  return [client, path.join('server', 'app', '[locale]', '[lang]', 'page.js')].flatMap((file) =>
    codeInAnyModuleOrder(fs.readFileSync(path.join(app, '.next', file), 'utf8'))
  )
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

console.log(`rebuilding on one cache (${bundlerFlags.join(' ') || 'default bundler'}${babel ? ', babel front-end' : ''})`)
createApp()
const first = succeeds('first build')
assert.ok(first.recompiled)
assert.deepEqual(first.keys.filter((key) => key !== '@locale'), ['greeting', 'status.base', 'status.first'])

step('an unchanged config takes the compiled modules from the cache', () => {
  assert.deepEqual(succeeds('unchanged'), { ...first, recompiled: false })
})
step('a compiler that differs only in its source text recompiles to the same output', () => {
  const output = webpack ? compiledPageCode : outputScripts
  const before = output()
  installPackage({ appended: '\n' })
  const { keys, served, recompiled } = succeeds('same output')
  assert.ok(recompiled)
  assert.deepEqual(keys, first.keys)
  if (!webpack) assert.equal(served, first.served)
  const after = output()
  assert.deepEqual({ added: onlyInFirst(after, before), removed: onlyInFirst(before, after) }, { added: [], removed: [] })
})
step('another next-dialect compiler recompiles, whether or not its version changed', () => {
  for (const installed of [{ marker: 'compiled-by-edit' }, { marker: 'compiled-by-upgrade', version: '999.0.0' }]) {
    installPackage(installed)
    assert.ok(succeeds(installed.marker).recompiled, installed.marker)
    assert.deepEqual(compilerMarkers(), [installed.marker])
  }
  installPackage({})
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
step('a key added to a catalog in use is compiled in', () => {
  fs.writeFileSync(path.join(lateMessages, 'en.json'), catalog('added'))
  assert.ok(succeeds('added', { messages: lateMessages }).keys.includes('status.added'))
})
step("changing messages and messagesPattern compiles the new catalog's keys", () => {
  const { keys } = succeeds('messages', { messages: 'moved', messagesPattern: '{locale}/messages.json' })
  assert.ok(keys.includes('status.moved') && !keys.includes('status.first'), keys.join())
})
step('changing localeParam binds the locale from the other segment', () => {
  const page = () => fs.readFileSync(path.join(app, '.next', 'server', 'app', 'en', 'nl.html'), 'utf8')
  succeeds('localeParam locale')
  assert.match(page(), /server first/)
  succeeds('localeParam lang', { localeParam: 'lang' })
  assert.match(page(), /server dutch/)
})
step('adding a locale whose message needs ICU recompiles the call site', () => {
  const { keys, served } = succeeds('locales', { locales: ['en', 'nl', 'de'] })
  assert.ok(keys.includes('@locale'))
  assert.notEqual(served, first.served)
})
step('t passed to another module of the browser bundle fails the build, naming the file and line', () => {
  fs.writeFileSync(path.join(app, 'lib', 'client-label.js'), "export const clientLabel = (translate) => translate('greeting')\n")
  fs.writeFileSync(
    path.join(app, 'components', 'Widget.jsx'),
    FILES['components/Widget.jsx']
      .replace('import { t }', "import { clientLabel } from '../lib/client-label'\nimport { t }")
      .replace('{label(t)}', '{clientLabel(t)}')
  )
  const { status, output } = build()
  fs.writeFileSync(path.join(app, 'components', 'Widget.jsx'), FILES['components/Widget.jsx'])
  assert.notEqual(status, 0)
  assert.match(output, /components\/Widget\.jsx/)
  assert.match(output, /`t` is used as a value on line 8,/)
  assert.match(output, /label\(t\('your\.key'\)\)/)
})
step('broken messages fail the build in one error, naming each key, locale and file', () => {
  const save = (locale, messages) => fs.writeFileSync(path.join(app, 'messages', `${locale}.json`), messages)
  const withMessages = (marker, extra) => json({ ...JSON.parse(catalog(marker)), ...extra })
  save('en', withMessages('first', { quoted: "It''s '{'", html: 'One<br>two', bye: 'Bye {two words}' }))
  save('nl', withMessages('dutch', { apples: '{count, plural, one {# appel} other {# appels}' }))
  const { status, output } = build()
  save('en', withMessages('first', { quoted: "It''s '{'", html: 'One<br>two' }))
  save('nl', catalog('dutch'))
  assert.notEqual(status, 0)
  assert.match(output, /2 message\(s\) are not valid ICU/)
  assert.match(output, /messages\/en\.json \(en\) "bye": "\{" is not followed by an argument name at character 5 /)
  assert.match(output, /messages\/nl\.json \(nl\) "apples": a "\{" has no matching "\}" at character 1 /)
  succeeds('corrected messages')
  save('en', catalog('first'))
})
if (babelOnTurbopack) {
  step("the Babel plugin without compiler: 'babel' fails the build instead of shipping keys", () => {
    const mismatched = build({ compiler: 'loader' })
    assert.notEqual(mismatched.status, 0)
    assert.match(mismatched.output, /Set `compiler: 'babel'` in withDialect/)
  })
}
if (babel) {
  step("compiler: 'babel' without the Babel plugin fails the build and names the plugin", () => {
    for (const babelrc of [{ presets: ['next/babel'] }, null]) {
      const file = path.join(app, '.babelrc')
      babelrc ? fs.writeFileSync(file, json(babelrc)) : fs.rmSync(file)
      const unplugged = build()
      assert.notEqual(unplugged.status, 0)
      assert.match(unplugged.output, /Can't resolve '\\?"next-dialect\/babel\\?" is missing from the plugins in your Babel config/)
      assert.doesNotMatch(unplugged.output, /before a locale was bound/)
    }
  })
}
for (const dir of [app, lateMessages]) fs.rmSync(dir, { recursive: true, force: true })
