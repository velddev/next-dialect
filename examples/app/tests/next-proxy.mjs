import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { startServer } from '../../shared/servers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const staticDir = path.join(root, '.next', 'static')
const NEXT_BIN = createRequire(path.join(root, 'package.json')).resolve('next/dist/bin/next')

function get(urlPath, headers = {}) {
  const port = server.port
  return new Promise((resolve, reject) => {
    const req = http.get({ host: 'localhost', port, path: urlPath, headers }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    })
    req.on('error', reject)
    req.setTimeout(60_000, () => req.destroy(new Error('timeout ' + urlPath)))
  })
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    e.isDirectory() ? walk(p, out) : out.push(p)
  }
  return out
}

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push([name, null])
    console.log('  ok  ' + name)
  } catch (e) {
    results.push([name, e])
    console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n')[0])
  }
}

const localized = walk(staticDir).find((f) => f.endsWith('.js') && fs.readFileSync(f, 'utf8').includes('home.greeting'))
assert.ok(localized, 'run npm run build:ssr first')
const chunkUrl = '/_next/static/' + path.relative(staticDir, localized).split(path.sep).join('/')

const server = await startServer({
  name: 'next start + createDialectProxy',
  args: (port) => [NEXT_BIN, 'start', '-p', String(port)],
  cwd: root,
  env: { NODE_ENV: 'production', DIALECT_SSR: '1' },
  readyPath: '/en',
})

try {
  console.log('createDialectProxy under plain `next start`, compression on')

  for (const [locale, text] of [
    ['nl', 'Hallo, {name}!'],
    ['en', 'Hello, {name}!'],
  ]) {
    await test(`${locale}: a localized chunk fetched with gzip decodes once to JavaScript`, async () => {
      const cookie = `DIALECT_LOCALE=${locale}`
      const gz = await get(chunkUrl, { 'accept-encoding': 'gzip', cookie })
      const plain = await get(chunkUrl, { 'accept-encoding': 'identity', cookie })
      assert.equal(gz.status, 200)
      assert.equal(gz.headers['content-encoding'], 'gzip')
      assert.match(gz.headers.vary || '', /Cookie/)
      const decoded = zlib.gunzipSync(gz.body)
      assert.ok(!(decoded[0] === 0x1f && decoded[1] === 0x8b), 'body is gzipped twice')
      assert.ok(decoded.equals(plain.body), 'decoded body differs from the identity body')
      assert.doesNotThrow(() => new vm.Script(decoded.toString('utf8')))
      assert.ok(decoded.toString('utf8').includes(text), text)
    })
  }

  await test('under next start, localized chunks revalidate per locale instead of replaying the old one', async () => {
    const nl = await get(chunkUrl, { cookie: 'DIALECT_LOCALE=nl' })
    assert.equal(nl.headers['cache-control'], 'private, no-cache')
    const same = await get(chunkUrl, { cookie: 'DIALECT_LOCALE=nl', 'if-none-match': nl.headers.etag })
    assert.equal(same.status, 304)
    const switched = await get(chunkUrl, { cookie: 'DIALECT_LOCALE=en', 'if-none-match': nl.headers.etag })
    assert.equal(switched.status, 200)
    assert.ok(switched.body.toString().includes('Hello, {name}!'))
  })

  await test('under next start, a page names its own locale in its chunk URLs, and those URLs ignore the cookie', async () => {
    const texts = { en: 'Hello, {name}!', nl: 'Hallo, {name}!' }
    for (const [locale, other] of [['en', 'nl'], ['nl', 'en']]) {
      for (const page of ['', '/dynamic']) {
        const html = (await get(`/${locale}${page}`)).body.toString()
        const named = html.match(/~[^~/"\\]+(?=\.js)/g)
        assert.deepEqual([...new Set(named)], ['~' + locale], `/${locale}${page}`)
      }
      const chunk = await get(chunkUrl.replace('~locale', '~' + locale), { cookie: `DIALECT_LOCALE=${other}` })
      assert.ok(chunk.body.toString().includes(texts[locale]))
      assert.doesNotMatch(chunk.headers.vary, /Cookie/)
    }
  })

  await test('under next start, malformed and escaping asset URLs are 4xx and the server keeps running', async () => {
    const buildId = fs.readFileSync(path.join(root, '.next', 'BUILD_ID'), 'utf8')
    for (const url of ['%', '%zz.js', '..%2fBUILD_ID', '..%5cBUILD_ID', '..%252fBUILD_ID', '..%2fBUILD_ID%00']) {
      for (const prefix of ['/_next/static/', '/en/_next/static/']) {
        const res = await get(prefix + url)
        assert.notEqual(res.body.toString().trim(), buildId.trim(), prefix + url)
        assert.ok(res.status >= 400 && res.status < 500, `${prefix}${url} answered ${res.status}`)
      }
    }
    assert.equal((await get(chunkUrl)).status, 200)
  })
} finally {
  await server.stop()
}

const failed = results.filter(([, e]) => e)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
