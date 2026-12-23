import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { segmentTableUrls } from 'next-dialect/url-locale'
import { startServer } from '../../shared/servers.mjs'

const bundlerFlags = process.argv.slice(2)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const app = path.join(root, '.dialect', 'returning-app')
const packageSource = path.resolve(root, '..', '..', 'packages', 'next-dialect')
const installedPackage = path.join(app, 'node_modules', 'next-dialect')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')
const HANG_GUARD_MS = 240_000
const PARTS = 32
const MIN_STRING_CHUNKS = 24
const LONGEST_FILE_NAME = 40
const PART_FILLER_BYTES = 120_000

const json = (value) => JSON.stringify(value, null, 2)
const client = (body) => `'use client'
import { useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { t } from 'next-dialect'
${body}`
const page = (imports, body) => `${imports}
export default function Page() {
  return <main>${body}</main>
}
`
const range = (length) => Array.from({ length }, (_, i) => i)
const filler = (seed) => range(PART_FILLER_BYTES / 10).map((i) => ((seed + 1) * (i + 7) * 2654435761 % 4294967296).toString(36).padStart(9, '0')).join(' ')
const partsPage = (parts) => page(
  parts.map((i) => `import Part${i} from '../../../components/Part${i}'`).join('\n'),
  parts.map((i) => `<Part${i} />`).join('')
)

const MESSAGES = {
  nav: { shop: 'To the shop' },
  home: { title: 'Home sweet home', open: 'Open the dialog' },
  shop: { title: 'Shop counter' },
  dialog: { title: 'Dialog title' },
  part: Object.fromEntries(range(PARTS).map((i) => [`p${i}`, `Text of part ${i}`])),
}

const FILES = {
  'package.json': json({ private: true, type: 'module' }),
  'next.config.mjs': `import path from 'node:path'
import { withDialect } from 'next-dialect/config'
const part = /[\\\\/]components[\\\\/](Part\\d+)\\.jsx/
export default withDialect(
  {
    turbopack: { root: path.resolve(import.meta.dirname, '../../../..') },
    webpack(config, { isServer }) {
      if (!isServer) {
        config.optimization.splitChunks.cacheGroups.parts = {
          test: part, name: (module) => part.exec(module.resource)[1].toLowerCase(), chunks: 'all', enforce: true,
        }
      }
      return config
    },
  },
  { locales: ['en'], defaultLocale: 'en', messages: 'messages', localeSource: 'url', types: false }
)
`,
  'app/[locale]/layout.jsx': `import Nav from '../../components/Nav'
export const generateStaticParams = () => [{ locale: 'en' }]
export default function Layout({ children }) {
  return <html lang="en"><body><Nav />{children}</body></html>
}
`,
  'app/[locale]/page.jsx': page("import Home from '../../components/Home'", '<Home />'),
  'app/[locale]/shop/page.jsx': page("import Shop from '../../../components/Shop'", '<Shop />'),
  'app/[locale]/parts/page.jsx': partsPage(range(PARTS)),
  ...Object.fromEntries(
    range(5).map((bit) => [`app/[locale]/parts${bit}/page.jsx`, partsPage(range(PARTS).filter((i) => (i >> bit) & 1))])
  ),
  'components/Nav.jsx': client(`export default function Nav() {
  return <Link href="/en/shop" prefetch={false} data-testid="shop-link">{t('nav.shop')}</Link>
}
`),
  'components/Home.jsx': client(`const Dialog = dynamic(() => import('./Dialog'), { ssr: false })
export default function Home() {
  const [open, setOpen] = useState(false)
  return <><h1>{t('home.title')}</h1><button data-testid="open" onClick={() => setOpen(true)}>{t('home.open')}</button>{open && <Dialog />}</>
}
`),
  'components/Dialog.jsx': client(`export default function Dialog() {
  return <p data-testid="dialog">{t('dialog.title')}</p>
}
`),
  'components/Shop.jsx': client(`export default function Shop() {
  const [count, setCount] = useState(0)
  return <button data-testid="shop" onClick={() => setCount(count + 1)}>{t('shop.title')} {count}</button>
}
`),
  ...Object.fromEntries(
    range(PARTS).map((i) => [`components/Part${i}.jsx`, client(`const FILLER = '${filler(i)}'
export default function Part${i}() {
  const [size, setSize] = useState(0)
  return <button data-testid="part${i}" onClick={() => setSize(FILLER.length)}>{t('part.p${i}')} {size}</button>
}
`)])
  ),
}

function write(rel, content) {
  fs.mkdirSync(path.dirname(path.join(app, rel)), { recursive: true })
  fs.writeFileSync(path.join(app, rel), content)
}

function build() {
  const { status, stdout, stderr } = spawnSync(process.execPath, [NEXT_BIN, 'build', ...bundlerFlags], {
    cwd: app,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production' },
  })
  assert.equal(status, 0, stdout + stderr)
  return JSON.parse(fs.readFileSync(path.join(app, '.next', 'dialect-url-locale.json'), 'utf8'))
}

async function sameOriginAcrossBuilds() {
  let target
  const tables = []
  const origin = http.createServer((req, res) => {
    if (req.url.includes('/_next/static/dialect/')) tables.push(req.url)
    const forward = http.request(new URL(req.url, target), { method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers)
      answer.pipe(res)
    })
    forward.on('error', () => res.destroy())
    req.pipe(forward)
  })
  await new Promise((resolve) => origin.listen(0, resolve))
  return {
    url: `http://localhost:${origin.address().port}`,
    serve: (url) => (target = url),
    takeTables: () => tables.splice(0).sort(),
    close: () => (origin.closeAllConnections(), origin.close()),
  }
}

async function hydrated(locator) {
  await locator.waitFor()
  await locator.page().waitForFunction(
    (el) => Object.keys(el).some((key) => key.startsWith('__reactProps')),
    await locator.elementHandle()
  )
  return locator
}

const withoutChunkIds = (url) => url.split('#')[0]
const tableOf = (manifest, segment) => withoutChunkIds(segmentTableUrls(manifest, 'en', segment)[0])
const NAV = '[locale]/layout'
const HOME = '[locale]/page'
const SHOP = '[locale]/shop/page'
const dialogTable = (manifest) =>
  manifest.chunkTables.en[Object.keys(manifest.chunkTables.en).find((rel) => manifest.chunks[rel].includes('dialog.title'))]
const visitedTables = (manifest) =>
  [...[NAV, HOME, SHOP].map((segment) => tableOf(manifest, segment)), dialogTable(manifest)].sort()

const origin = await sameOriginAcrossBuilds()
const browser = await chromium.launch()
const context = await browser.newContext()
context.setDefaultTimeout(HANG_GUARD_MS)

async function serving(check) {
  const server = await startServer({
    name: 'returning visitor',
    args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
    cwd: app,
    env: { NODE_ENV: 'production' },
    readyPath: '/en',
  })
  origin.serve(server.url)
  try {
    return await check()
  } finally {
    await server.stop()
  }
}

async function visit(texts) {
  const problems = []
  const tab = await context.newPage()
  tab.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  tab.on('pageerror', (e) => problems.push(String(e)))
  await tab.goto(origin.url + '/en')
  await (await hydrated(tab.getByTestId('open'))).click()
  await tab.getByTestId('dialog').getByText(texts.dialog, { exact: true }).waitFor()
  await (await hydrated(tab.getByTestId('shop-link'))).click()
  await (await hydrated(tab.getByTestId('shop'))).click()
  await tab.getByTestId('shop').getByText(`${texts.shop} 1`, { exact: true }).waitFor()
  assert.deepEqual(problems, [])
  await tab.close()
  return origin.takeTables()
}

async function step(name, check) {
  await check()
  console.log('  ok  ' + name)
}

console.log(`a visitor returning after a new build (${bundlerFlags.join(' ') || 'default bundler'})`)
fs.rmSync(app, { recursive: true, force: true })
for (const [rel, content] of Object.entries(FILES)) write(rel, content)
write('messages/en.json', json(MESSAGES))
for (const part of ['package.json', 'src', 'types']) {
  fs.cpSync(path.join(packageSource, part), path.join(installedPackage, part), { recursive: true })
}

const texts = { dialog: MESSAGES.dialog.title, shop: MESSAGES.shop.title }
const messages = structuredClone(MESSAGES)
let manifest

async function rebuildAndReturn() {
  const previous = manifest
  manifest = build()
  assert.deepEqual(manifest.servedAs, previous.servedAs, 'only strings changed, so no code chunk is renamed')
  return serving(() => visit(texts))
}

try {
  manifest = build()
  await serving(async () => {
    await step('a first visit fetches the hashed table of each segment and lazy chunk once, and no fallback copy', async () => {
      assert.deepEqual(await visit(texts), visitedTables(manifest))
    })
    await step('a second visit to the same build fetches no table', async () => {
      assert.deepEqual(await visit(texts), [])
    })
    await step(`a segment with at least ${MIN_STRING_CHUNKS} string chunks builds and hydrates from one table`, async () => {
      const [group] = Object.entries(manifest.groups).filter(([entry]) => entry.endsWith('/[locale]/parts/page')).map(([, rels]) => rels)
      assert.ok(group.length >= MIN_STRING_CHUNKS, `${group.length} string chunks`)
      for (const file of fs.readdirSync(path.join(app, '.next', 'static', 'dialect'))) {
        assert.ok(file.length <= LONGEST_FILE_NAME, file)
      }
      const tab = await context.newPage()
      await tab.goto(origin.url + '/en/parts')
      for (const i of [0, PARTS - 1]) {
        await (await hydrated(tab.getByTestId(`part${i}`))).click()
        await tab.getByTestId(`part${i}`).getByText(new RegExp(`^${MESSAGES.part[`p${i}`]} [1-9]`)).waitFor()
      }
      await tab.close()
      assert.deepEqual(origin.takeTables(), [tableOf(manifest, '[locale]/parts/page')])
    })
  })

  await step('after one message of a page changed, only the table of that page is fetched again', async () => {
    texts.shop = messages.shop.title = 'Store counter'
    write('messages/en.json', json(messages))
    assert.deepEqual(await rebuildAndReturn(), [tableOf(manifest, SHOP)])
  })
  await step('after a message of a lazy chunk changed, its table and the page table pointing at it are fetched again', async () => {
    texts.dialog = messages.dialog.title = 'Another dialog title'
    write('messages/en.json', json(messages))
    assert.deepEqual(await rebuildAndReturn(), [tableOf(manifest, HOME), dialogTable(manifest)].sort())
  })
  await step('after the table format changed, every table is fetched again although no message changed', async () => {
    const file = path.join(installedPackage, 'src', 'url-locale.mjs')
    const source = fs.readFileSync(file, 'utf8')
    const declared = /(export const TABLE_FORMAT = ')[^']+'/
    assert.match(source, declared)
    fs.writeFileSync(file, source.replace(declared, "$1another'"))
    assert.deepEqual(await rebuildAndReturn(), visitedTables(manifest))
  })
} finally {
  await browser.close()
  origin.close()
}
fs.rmSync(app, { recursive: true, force: true })
