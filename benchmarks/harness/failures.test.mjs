import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { run, startServer } from './transfer.mjs'

const RUN = fileURLToPath(new URL('./run.mjs', import.meta.url))
const HANG_GUARD_MS = 240_000

const scratch = path.join(os.homedir(), '.cache')
fs.mkdirSync(scratch, { recursive: true })
const dir = fs.mkdtempSync(path.join(scratch, 'harness-failures-test-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const inDir = (name) => path.join(dir, name)
const write = (name, text) => {
  fs.mkdirSync(path.dirname(inDir(name)), { recursive: true })
  fs.writeFileSync(inDir(name), text)
}
const readIfPresent = (name) => (fs.existsSync(inDir(name)) ? fs.readFileSync(inDir(name), 'utf8') : '')
const isRunning = (pid) => {
  try {
    return process.kill(pid, 0)
  } catch (e) {
    if (e.code === 'ESRCH') return false
    throw e
  }
}

async function contentOf(name) {
  for (;;) {
    const text = readIfPresent(name)
    if (text) return text
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

write(
  'fake-playwright.mjs',
  `
import fs from 'node:fs'
import { EventEmitter } from 'node:events'
const log = (event) => fs.appendFileSync(${JSON.stringify(inDir('browser.log'))}, event + '\\n')
const cdp = Object.assign(new EventEmitter(), { send: async () => ({}) })
const page = Object.assign(new EventEmitter(), {
  goto: async () => { throw new Error('page.goto: the page never loaded') },
})
export const chromium = {
  async launch() {
    log('launched')
    const processHandle = setInterval(() => {}, 1000)
    return {
      newContext: async () => ({ newPage: async () => page, newCDPSession: async () => cdp }),
      close: async () => { clearInterval(processHandle); log('closed') },
    }
  },
}
`
)
write(
  'use-fake-playwright.mjs',
  `
import { registerHooks } from 'node:module'
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'playwright' ? { url: ${JSON.stringify(pathToFileURL(inDir('fake-playwright.mjs')).href)}, shortCircuit: true } : next(specifier, context),
})
`
)
write(
  'app/server.mjs',
  `
import fs from 'node:fs'
import http from 'node:http'
http.createServer((req, res) => res.end('<p>page</p>')).listen(process.env.PORT, () => {
  fs.writeFileSync(${JSON.stringify(inDir('server.pid'))}, String(process.pid))
})
`
)
write('app/package.json', JSON.stringify({ private: true, scripts: { start: 'node server.mjs', build: 'node -e "process.exit(3)"' } }))
fs.mkdirSync(inDir('app/node_modules'))
write('targets.json', JSON.stringify([{ name: 'failing-app', dir: inDir('app') }]))

function runHarness(...args) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', pathToFileURL(inDir('use-fake-playwright.mjs')).href, RUN, '--targets', inDir('targets.json'), '--out', inDir('results.json'), ...args],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: HANG_GUARD_MS }
    )
    const output = { stdout: '', stderr: '' }
    for (const name of ['stdout', 'stderr']) child[name].on('data', (chunk) => (output[name] += chunk))
    child.once('close', (code, signal) => resolve({ code, signal, ...output }))
  })
}

test('a page that fails to load closes the browser and the server, is reported and exits non-zero', async () => {
  const { code, signal, stderr } = await runHarness('--skip-build')
  assert.deepEqual({ code, signal }, { code: 1, signal: null }, stderr)
  assert.match(stderr, /failing-app: measure failed: page\.goto: the page never loaded/)
  assert.equal(readIfPresent('browser.log'), 'launched\nclosed\n')
  assert.equal(isRunning(Number(readIfPresent('server.pid'))), false)
  const { results } = JSON.parse(readIfPresent('results.json'))
  assert.equal(results[0].skipped, 'measure failed: page.goto: the page never loaded')
})

test('a failed build is reported and exits non-zero', async () => {
  const { code, signal, stderr } = await runHarness()
  assert.deepEqual({ code, signal }, { code: 1, signal: null }, stderr)
  assert.match(stderr, /failing-app: build failed/)
})

const background = (pidFile) => {
  write(`${pidFile}.mjs`, `import fs from 'node:fs'\nsetInterval(() => {}, 1000)\nfs.writeFileSync(${JSON.stringify(inDir(pidFile))}, String(process.pid))\n`)
  return `"${process.execPath}" "${inDir(`${pidFile}.mjs`)}" &`
}

test('stopping a server whose launcher already exited ends the process it left behind', { skip: process.platform === 'win32' }, async () => {
  const server = startServer(background('orphan.pid'), [], { shell: true, stdio: 'ignore' })
  const pid = Number(await contentOf('orphan.pid'))
  assert.equal(isRunning(pid), true)
  await server.stop()
  assert.equal(isRunning(pid), false)
})

test('a command ends together with everything it started', { skip: process.platform === 'win32' }, async () => {
  const pidFile = inDir('child.pid')
  const { ok, timedOut } = await run(`${background('child.pid')} until [ -s "${pidFile}" ]; do sleep 0.05; done`, [], dir)
  assert.deepEqual({ ok, timedOut }, { ok: true, timedOut: false })
  assert.equal(isRunning(Number(readIfPresent('child.pid'))), false)
})

test('a command that exceeds its time limit is ended and says so', async () => {
  const { ok, timedOut, out } = await run('node', ['-e', '"setInterval(() => {}, 1000)"'], dir, { timeoutMs: 1 })
  assert.deepEqual({ ok, timedOut }, { ok: false, timedOut: true })
  assert.match(out, /exceeded timeout/)
})
