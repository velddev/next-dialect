import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startServer } from './servers.mjs'

const [mode, bundler = '--turbopack'] = process.argv.slice(2)
assert.ok(['cookie', 'url', 'export'].includes(mode))
const next = createRequire(import.meta.url).resolve('next/dist/bin/next')
const here = path.dirname(fileURLToPath(import.meta.url))
const scratch = process.env.NEXT_DIALECT_TEST_SCRATCH || path.join(here, '.dialect')
fs.mkdirSync(scratch, { recursive: true })
const cwd = fs.mkdtempSync(path.join(scratch, 'sri-'))

function writeApp() {
  const write = (file, source) => fs.writeFileSync(path.join(cwd, file), source)
  fs.mkdirSync(path.join(cwd, 'app/[locale]'), { recursive: true })
  fs.mkdirSync(path.join(cwd, 'messages'))
  write('package.json', '{"private":true}')
  write('messages/en.json', '{"title":"Hello!"}')
  write('messages/nl.json', '{"title":"Hoi!"}')
  write('next.config.mjs', `
    import { withDialect } from 'next-dialect/config'
    export default withDialect({
      experimental: { sri: { algorithm: 'sha384' } },
      ${mode === 'export' ? "output: 'export'," : ''}
    }, { locales: ['en', 'nl'], localeSource: '${mode === 'cookie' ? 'cookie' : 'url'}' })
  `)
  if (mode !== 'export') {
    write('proxy.js', `
      import { createDialectProxy } from 'next-dialect/proxy'
      export const proxy = createDialectProxy()
    `)
  }
  write('app/[locale]/layout.jsx', `
    export function generateStaticParams() { return [{ locale: 'en' }, { locale: 'nl' }] }
    export default function Layout({ children }) { return <html><body>{children}</body></html> }
  `)
  write('app/[locale]/page.jsx', `
    import Button from '../../Button'
    export default function Page() { return <Button /> }
  `)
  write('Button.jsx', `
    'use client'
    import { useState } from 'react'
    import dynamic from 'next/dynamic'
    import { t } from 'next-dialect'
    const Lazy = dynamic(() => import('./Lazy'), { ssr: false })
    export default function Button() {
      const [open, setOpen] = useState(false)
      return <button onClick={() => setOpen(true)}>{t('title')}{open && <Lazy />}</button>
    }
  `)
  write('Lazy.jsx', `
    import { t } from 'next-dialect'
    export default function Lazy() { return <span>{t('title')}</span> }
  `)
}

async function checkPage(url, locale, manifest, browser) {
  const page = await fetch(url + '/' + locale)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.ok(html.includes(locale === 'en' ? 'Hello!' : 'Hoi!'))
  const protectedScripts = new Set()
  const manifestErrors = []
  let checked = 0
  for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
    const integrity = tag.match(/\bintegrity="([^"]*)"/)?.[1]
    const src = tag.match(/\b(?:src|href)="([^"]+)"/)?.[1]
    if (integrity === undefined && !src?.includes('/static/chunks/')) continue
    assert.ok(src)
    const response = await fetch(new URL(src, url), { headers: { cookie: 'DIALECT_LOCALE=' + locale } })
    assert.equal(response.status, 200, src)
    const bytes = Buffer.from(await response.arrayBuffer())
    const hash = 'sha384-' + createHash('sha384').update(bytes).digest('base64')
    const asset = decodeURIComponent(new URL(src, url).pathname.slice('/_next/'.length))
    if (manifest[asset] !== hash) {
      manifestErrors.push({ locale, asset, expected: hash, actual: manifest[asset] ?? 'missing' })
    }
    if (integrity !== undefined) {
      assert.equal(integrity, hash, tag)
      checked++
      if (tag.startsWith('<script')) protectedScripts.add(src)
    }
    if (tag.includes('as="script"') || src.includes('/webpack-')) assert.equal(integrity, hash, tag)
  }
  assert.ok(protectedScripts.size > 1, 'Expected integrity on the bootstrap and shared scripts')
  const tab = await browser.newPage()
  try {
    await tab.goto(url + '/' + locale)
    await tab.getByRole('button').click()
    const lazy = tab.locator('button span')
    await lazy.waitFor()
    assert.equal(await lazy.textContent(), locale === 'en' ? 'Hello!' : 'Hoi!')
    console.log(`${locale}: ${checked} integrity values match, hydrated and loaded the lazy translation on click`)
  } finally {
    await tab.close()
  }
  return manifestErrors
}

let server
let browser
try {
  writeApp()
  execFileSync(process.execPath, [next, 'build', bundler], { cwd, stdio: 'inherit' })
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, '.next/server/subresource-integrity-manifest.json'), 'utf8'))
  server = await startServer({
    name: mode + ' SRI',
    cwd,
    readyPath: '/en',
    args: (port) => mode === 'export'
      ? [path.join(here, 'static-server.mjs'), 'out']
      : [next, 'start', '-p', String(port)],
  })
  browser = await chromium.launch()
  const manifestErrors = []
  for (const locale of ['en', 'nl']) manifestErrors.push(...await checkPage(server.url, locale, manifest, browser))
  assert.deepEqual(manifestErrors, [], 'Next integrity manifest differs from served chunks')
  console.log(`SRI passed for ${mode} ${bundler}`)
} finally {
  await browser?.close()
  await server?.stop()
  fs.rmSync(cwd, { force: true, recursive: true })
}
