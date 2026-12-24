import { createRequire, register } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { text } from 'node:stream/consumers'
import { PassThrough } from 'node:stream'

const RUNTIME = new URL('../src/runtime/', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(`
      const targets = {
        'next-dialect': '${RUNTIME}t.server.js',
        'next-dialect/internal': '${RUNTIME}internal.server.js',
        'next-dialect/provider': 'data:text/javascript,export default ({ children }) => children',
      }
      export async function resolve(s, c, n) {
        if (targets[s]) return { url: targets[s], shortCircuit: true, format: 'module' }
        return n(s === 'next/navigation' ? 'next/dist/client/components/navigation.react-server.js' : s, { ...c, parentURL: c.parentURL?.startsWith('data:') ? '${import.meta.url}' : c.parentURL })
      }
    `)
)

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
Object.assign(process.env, {
  NODE_ENV: 'production',
  DIALECT_MESSAGES: FIXTURES,
  DIALECT_MESSAGES_PATTERN: '{locale}.json',
  DIALECT_DEFAULT: 'en',
  DIALECT_LOCALES: 'en,nl',
  DIALECT_PARAM: 'locale',
})

const require_ = createRequire(import.meta.url)
const babel = require_('next/dist/compiled/babel/core')
const createDialectTransform = require_('../src/compiler/transform.cjs')
const { createElement } = await import('react')
const { renderToPipeableStream } = require_('next/dist/compiled/react-server-dom-webpack/server.node')

async function entry(name, source) {
  const filename = `/repo/app/[locale]/${name}.jsx`
  const { code } = babel.transformSync(source, {
    filename,
    configFile: false,
    babelrc: false,
    plugins: [(api) => createDialectTransform(api, { isServer: true, isProduction: true, filename })],
  })
  return import('data:text/javascript,' + encodeURIComponent(code))
}

const template = await entry('template', `import { t } from 'next-dialect'\nexport default function Template() { return 'template: ' + t('plain') }\n`)
const page = await entry('page', `export default function Page() { return null }\n`)
const prefixedSource = ['plain', 'pla', 'par']
  .map((prefix) => `t.dynamic('plain', undefined, '${prefix}')`)
  .join(", '|', ")
const prefixed = await entry('page', `import { t } from 'next-dialect'\nexport default function Page() { return ['template: ', ${prefixedSource}].join('') }\n`)
const layout = await entry('layout', `export default function Layout({ children }) { return children }\n`)

async function render(...children) {
  const errors = []
  const sink = new PassThrough()
  renderToPipeableStream(createElement('div', null, ...children), {}, { onError: (error) => void errors.push(error.message) }).pipe(sink)
  const flight = await text(sink)
  return { shown: flight.match(/template: [^"]*/g), errors }
}

const paramsOf = (locale) => ({ params: Promise.resolve({ locale }) })
const Head = ({ locale }) => layout.generateMetadata(paramsOf(locale)).then(() => null)
const templateElement = (key) => createElement(template.default, { key })
const pageElement = (locale) => createElement(page.default, { key: 'page', ...paramsOf(locale) })

const navigations = await Promise.all(['en', 'nl'].map((locale) => render(templateElement('a'), templateElement('b'), pageElement(locale))))
const prefetches = await Promise.all(['en', 'nl'].map((locale) => render(templateElement('a'), createElement(Head, { key: 'head', locale }))))

const reportedKeys = []
const realConsoleError = console.error
console.error = (line) => reportedKeys.push(line)
const dynamicWithPrefix = await render(createElement(prefixed.default, { key: 'page', ...paramsOf('nl') }))
const builtInKeys = await entry('page', `import { t } from 'next-dialect'\nexport default function Page() { return ['template: ', ...['constructor', 'toString', '__proto__'].map((key) => t.dynamic(key, { n: 1 }))].join('|') }\n`)
const builtInKeysIn = {}
for (const mode of ['production', 'development']) {
  delete globalThis.__DIALECT_MISSING__
  process.env.NODE_ENV = mode
  builtInKeysIn[mode] = { ...(await render(createElement(builtInKeys.default, { key: 'page', ...paramsOf('nl') }))), reported: reportedKeys.splice(1).length }
}
process.env.NODE_ENV = 'production'
console.error = realConsoleError

const waits = []
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (run, ms, ...args) => {
  waits.push(ms)
  return realSetTimeout(run, 0, ...args)
}
const unbound = await render(templateElement('a'))

console.log(JSON.stringify({ navigations, prefetches, dynamicWithPrefix, builtInKeysIn, reportedKeys, unbound, waits }))
