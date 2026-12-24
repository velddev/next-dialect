import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { chunkId, segmentTableUrls } from 'next-dialect/url-locale'
import { trackNetwork } from '../../shared/network.mjs'
import { startServer } from '../../shared/servers.mjs'

const bundlerFlags = process.argv.slice(2)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')
const DEPLOYMENT_ID = 'dep42'
const HANG_GUARD_MS = 240_000
const VARIANTS = [
  { name: 'deploymentId', assetPrefix: '' },
  { name: 'deploymentId and assetPrefix', assetPrefix: 'https://assets.example.test' },
]
const PAGES = { '/nl': '[locale]/page', '/nl/shop': '[locale]/shop/page', '/nl/stand': '[locale]/stand/page' }

async function step(name, check) {
  await check()
  console.log('  ok  ' + name)
}

async function hydrated(locator) {
  await locator.waitFor()
  await locator.page().waitForFunction(
    (el) => Object.keys(el).some((key) => key.startsWith('__reactProps')),
    await locator.elementHandle()
  )
  return locator
}

async function openPage(browser, server, assetPrefix) {
  const context = await browser.newContext()
  context.setDefaultTimeout(HANG_GUARD_MS)
  const page = await context.newPage()
  const network = trackNetwork(page, { hangGuardMs: HANG_GUARD_MS })
  const problems = []
  const tables = []
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`))
  page.on('request', (r) => r.url().includes('/_next/static/dialect/') && tables.push(r.url()))
  if (assetPrefix) {
    await page.route(assetPrefix + '/**', async (route) =>
      route.fulfill({ response: await route.fetch({ url: route.request().url().replace(assetPrefix, server.url) }) })
    )
  }
  return { page, network, problems, tables, close: () => context.close() }
}

async function checkVariant(browser, { name, assetPrefix }) {
  console.log(`${name} (${bundlerFlags.join(' ') || 'default bundler'})`)
  const distDir = path.join(root, '.dialect', 'deployment-build')
  fs.rmSync(distDir, { recursive: true, force: true })
  const env = {
    NODE_ENV: 'production',
    EXAMPLE_DIST_DIR: path.relative(root, distDir),
    EXAMPLE_DEPLOYMENT_ID: DEPLOYMENT_ID,
    EXAMPLE_ASSET_PREFIX: assetPrefix,
  }
  const built = spawnSync(process.execPath, [NEXT_BIN, 'build', ...bundlerFlags], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
  assert.equal(built.status, 0, built.stdout + built.stderr)
  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'dialect-url-locale.json'), 'utf8'))
  const tablesOf = (url) => segmentTableUrls(manifest, 'nl', PAGES[url])
  const tableBody = (url) =>
    fs.readFileSync(path.join(distDir, 'static', 'dialect', path.basename(new URL(url, 'http://localhost').pathname)), 'utf8')
  const stringKeys = (chunk) => manifest.chunks[chunk].filter((key) => key !== '@locale')
  const notFoundChunks = Object.keys(manifest.chunks).filter((chunk) => stringKeys(chunk).includes('notFound.retry'))
  const notFoundTables = notFoundChunks.map((chunk) => manifest.chunkTables.nl[chunk])
  const preloadedKeys = (url) =>
    Object.keys(manifest.chunks)
      .filter((chunk) => tablesOf(url).some((table) => tableBody(table).includes(`["${chunkId(chunk)}",[`)))
      .flatMap(stringKeys)
  const server = await startServer({
    name: `next16-url ${name}`,
    args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
    cwd: root,
    env,
    readyPath: '/en',
  })
  const absolute = (url) => new URL(url, server.url).href.split('#')[0]
  try {
    for (const url of Object.keys(PAGES)) {
      await step(`${url}: the HTML names its segment table and only existing files, with the deployment id`, async () => {
        const html = await (await fetch(server.url + url)).text()
        const tables = tablesOf(url)
        assert.equal(tables.length, 1)
        assert.ok(tables[0].startsWith(assetPrefix + '/_next/static/dialect/nl.'), tables[0])
        assert.ok(html.includes(`<script src="${tables[0]}"`), tables[0])
        const chunks = [...html.matchAll(/static\/(chunks\/[^"'\\?\s]+\.js)(\?dpl=\w+)?/g)]
        assert.ok(chunks.some(([, , query]) => query === `?dpl=${DEPLOYMENT_ID}`))
        for (const [, chunk] of chunks) {
          assert.ok(fs.existsSync(path.join(distDir, 'static', decodeURIComponent(chunk))), chunk)
        }
      })
    }
    for (const url of ['/nl/shop', '/nl/stand']) {
      await step(`${url}: hydrates from the preloaded table, and fetches only the strings of the not-found page its layout brings`, async () => {
        assert.equal(notFoundTables.length, 1)
        assert.ok(preloadedKeys(url).includes('shop.soldOut'))
        assert.deepEqual(stringKeys(notFoundChunks[0]).filter((key) => preloadedKeys(url).includes(key)), [])
        const { page, network, problems, tables, close } = await openPage(browser, server, assetPrefix)
        await page.goto(server.url + url)
        await (await hydrated(page.getByRole('button', { name: 'Wissel voorraad' }))).click()
        await page.getByText('Uitverkocht', { exact: true }).waitFor()
        const expected = [...tablesOf(url), ...notFoundTables].map(absolute)
        await network.untilQuietAfterLoad({ expected })
        assert.deepEqual([...new Set(tables)].sort(), expected.sort())
        assert.deepEqual(problems, [])
        await close()
      })
    }
    await step('/nl: a client navigation and a lazy chunk bring their own tables', async () => {
      const { page, problems, tables, close } = await openPage(browser, server, assetPrefix)
      await page.goto(server.url + '/nl')
      await (await hydrated(page.getByRole('button', { name: 'Laad lazy paneel' }))).click()
      await page.getByTestId('lazy-panel').getByText('Lazy geladen').first().waitFor()
      await (await hydrated(page.getByTestId('shop-link'))).click()
      await page.getByText('Winkeltoonbank', { exact: true }).waitFor()
      for (const table of [...tablesOf('/nl'), ...tablesOf('/nl/shop')]) assert.ok(tables.includes(absolute(table)), table)
      assert.deepEqual(problems, [])
      await close()
    })
  } finally {
    await server.stop()
  }
  fs.rmSync(distDir, { recursive: true, force: true })
}

const browser = await chromium.launch()
try {
  for (const variant of VARIANTS) await checkVariant(browser, variant)
} finally {
  await browser.close()
}
