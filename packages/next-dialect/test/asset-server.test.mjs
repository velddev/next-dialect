import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createBundleProxy } from '../src/proxy.mjs'

const SERVER = new URL('../src/server.mjs', import.meta.url).href
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const SCRATCH = path.join(os.homedir(), '.cache', 'next-dialect-tests')
const SECRET = 'outside-the-static-root'
const TOKEN = '\u0001plain\u0001'

const NEXT_STUB = `
module.exports = () => ({
  prepare: async () => {},
  getRequestHandler: () => (req, res) => {
    if (req.url.endsWith('/broken-asset-url')) {
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end('<p>/_next/static/chunks/%zz.js</p>')
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('next:' + req.url)
  },
})
`

const START = `
import { createDialectServer } from ${JSON.stringify(SERVER)}
const server = await createDialectServer({
  port: 0,
  dir: process.argv[1],
  dialect: { locales: ['en', 'nl'], defaultLocale: 'en', localePrefix: process.argv[2] },
})
process.stdout.write('PORT=' + server.address().port + '\\n')
`

let dir
const servers = {}

function writeProject() {
  fs.mkdirSync(SCRATCH, { recursive: true })
  dir = fs.mkdtempSync(path.join(SCRATCH, 'assets-'))
  const files = {
    'package.json': JSON.stringify({ name: 'fixture', description: SECRET }),
    '.env': SECRET,
    'messages/en.json': fs.readFileSync(path.join(FIXTURES, 'en.json')),
    'messages/nl.json': fs.readFileSync(path.join(FIXTURES, 'nl.json')),
    'node_modules/next/index.js': NEXT_STUB,
    '.next/BUILD_ID': SECRET,
    '.next/static-sibling/file.js': SECRET,
    '.next/static/chunks/localized.js': `const s = "${TOKEN}"`,
    '.next/static/chunks/shared.js': 'const shared = true',
  }
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
}

function start(localePrefix) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', START, dir, localePrefix], {
    env: { ...process.env, DIALECT_PREFIX_OVERRIDE: '', DIALECT_MESSAGES: path.join(dir, 'messages') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise((resolve, reject) => {
    let log = ''
    const record = (chunk) => {
      log += chunk
      const port = /PORT=(\d+)/.exec(log)
      if (port) resolve({ child, port: Number(port[1]), log: () => log })
    }
    child.stdout.on('data', record)
    child.stderr.on('data', record)
    child.once('exit', () => reject(new Error(log)))
  })
}

function send({ port }, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: 'localhost', port, path: rawPath, headers, agent: false }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      res.on('error', reject)
    })
    req.on('error', reject)
  })
}

async function running(mode) {
  const current = servers[mode]
  if (current && current.child.exitCode === null && current.child.signalCode === null) return current
  return (servers[mode] = await start(mode))
}

async function assertSurvives(mode, rawPath, check) {
  const server = await running(mode)
  const res = await send(server, rawPath).catch((e) => assert.fail(`${rawPath}: ${e.message}\n${server.log()}`))
  check(res)
  const next = await send(server, '/nl/alive')
  assert.equal(next.body, 'next:/nl/alive')
}

before(writeProject)
after(() => {
  for (const { child } of Object.values(servers)) child.kill()
  fs.rmSync(dir, { recursive: true, force: true })
})

const OUTSIDE = {
  'encoded slashes': '..%2f..%2fpackage.json',
  'uppercase encoded slashes': '..%2F..%2Fpackage.json',
  'encoded dots and slashes': '%2e%2e%2f%2e%2e%2f.env',
  'a dotted path below a real directory': 'chunks/..%2f..%2fBUILD_ID',
  'a sibling directory sharing the root name': '..%2fstatic-sibling%2ffile.js',
  'encoded backslashes': '..%5c..%5cpackage.json',
  'mixed backslashes and slashes': '..%5c..%2fpackage.json',
  'double-encoded slashes': '..%252f..%252fpackage.json',
  'double-encoded dots': '%252e%252e%252f%252e%252e%252fpackage.json',
  'a trailing null byte': '..%2f..%2fpackage.json%00',
  'a null byte before an allowed extension': '..%2f..%2fpackage.json%00.js',
  'a null byte inside the root': 'chunks/shared.js%00',
  'the root itself': 'chunks%2f..',
}

for (const [kind, suffix] of Object.entries(OUTSIDE)) {
  for (const prefix of ['/en/_next/static/', '/nl/_next/static/']) {
    test(`${prefix} answers 404 for ${kind}`, () =>
      assertSurvives('always', prefix + suffix, (res) => {
        assert.ok(!res.body.includes(SECRET), 'a file outside the static root was served')
        assert.equal(res.status, 404)
        assert.equal(res.headers['cache-control'], undefined)
      }))
  }
}

for (const [kind, suffix] of Object.entries(OUTSIDE)) {
  test(`unprefixed assets never read ${kind}`, () =>
    assertSurvives('always', '/_next/static/' + suffix, (res) => assert.ok(!res.body.includes(SECRET))))
}

const MALFORMED = ['/%', '/%zz', '/%c3%28', '/en/%', '/_next/static/%', '/en/_next/static/%zz.js', '//', '//[', '//x:99999/']

for (const mode of ['always', 'as-needed']) {
  for (const rawPath of MALFORMED) {
    test(`${mode}: ${rawPath} answers 400 and the server keeps running`, () =>
      assertSurvives(mode, rawPath, (res) => assert.equal(res.status, 400)))
  }
}

const REDIRECTS = [
  ['always', '/%0d%0ax-injected:1', 302, '/en/%0D%0Ax-injected:1'],
  ['always', '/%e4%b8%ad', 302, '/en/%E4%B8%AD'],
  ['always', '/about@team', 302, '/en/about@team'],
  ['as-needed', '/en/%0d%0ax-injected:1', 308, '/%0D%0Ax-injected:1'],
  ['as-needed', '/en/%e4%b8%ad', 308, '/%E4%B8%AD'],
  ['as-needed', '/en/%5cexample.com', 308, '/%5Cexample.com'],
]

for (const [mode, rawPath, status, location] of REDIRECTS) {
  test(`${mode}: ${rawPath} redirects to an encoded location`, () =>
    assertSurvives(mode, rawPath, (res) => {
      assert.equal(res.status, status)
      assert.equal(res.headers.location, location)
      assert.equal(res.headers['x-injected'], undefined)
    }))
}

test('HTML naming an undecodable asset URL is passed through unchanged', () =>
  assertSurvives('always', '/en/broken-asset-url', (res) =>
    assert.equal(res.body, '<p>/_next/static/chunks/%zz.js</p>')))

test('a missing asset echoes its path as plain text only', () =>
  assertSurvives('always', '/en/_next/static/%3cb%3e.js', (res) => {
    assert.equal(res.status, 404)
    assert.match(res.headers['content-type'] || '', /^text\/plain/)
  }))

test('prefixed localized and shared chunks are both served as immutable', async () => {
  const server = await running('always')
  const localized = await send(server, '/nl/_next/static/chunks/localized.js')
  const shared = await send(server, '/nl/_next/static/chunks/shared.js')
  assert.equal(localized.status, 200)
  assert.ok(!localized.body.includes(TOKEN))
  assert.equal(shared.body, 'const shared = true')
  for (const { headers } of [localized, shared]) {
    assert.equal(headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.equal(headers.etag, undefined)
  }
})

test('an unprefixed localized chunk still revalidates by cookie', async () => {
  const server = await running('always')
  const url = '/_next/static/chunks/localized.js'
  const first = await send(server, url, { cookie: 'DIALECT_LOCALE=nl' })
  assert.equal(first.status, 200)
  assert.equal(first.headers['cache-control'], 'private, no-cache')
  const again = await send(server, url, { cookie: 'DIALECT_LOCALE=nl', 'if-none-match': first.headers.etag })
  assert.equal(again.status, 304)
})

test('the bundle proxy refuses outside paths for callers that decode the URL themselves', () => {
  const proxy = createBundleProxy({
    staticDir: path.join(dir, '.next', 'static'),
    messagesDir: path.join(dir, 'messages'),
    locales: ['en', 'nl'],
    defaultLocale: 'en',
  })
  for (const rel of ['../../package.json', '..\\..\\package.json', '../static-sibling/file.js', 'chunks/shared.js\0']) {
    const written = {}
    const res = { writeHead: (status) => (written.status = status), end: (body) => (written.body = String(body)) }
    assert.equal(proxy.handle({ headers: {} }, res, '/en/_next/static/' + rel), true)
    assert.equal(written.status, 404, rel)
    assert.ok(!written.body.includes(SECRET), rel)
  }
})
