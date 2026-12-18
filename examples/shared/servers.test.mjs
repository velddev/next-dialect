import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startServer } from './servers.mjs'

const LISTEN = `
const port = Number(process.env.PORT)
require('node:http')
  .createServer((req, res) => res.end('own:' + port))
  .listen(port, () => console.log('up on http://localhost:' + port))
`

test('a server is ready only once it answers on the port it was given', async () => {
  const server = await startServer({ name: 'listener', args: () => ['-e', LISTEN], cwd: process.cwd() })
  try {
    const body = await (await fetch(server.url)).text()
    assert.equal(body, 'own:' + server.port)
  } finally {
    await server.stop()
  }
  assert.ok(server.child.exitCode !== null || server.child.signalCode !== null)
})

test('a server that fails to bind is restarted on a fresh port', async () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'servers-test-'))
  const counter = path.join(dir, 'attempts')
  fs.writeFileSync(counter, '0')
  const flaky = `
const fs = require('node:fs')
const n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')) + 1
fs.writeFileSync(${JSON.stringify(counter)}, String(n))
if (n < 3) { console.error('Error: listen EADDRINUSE'); process.exit(1) }
${LISTEN}`
  const server = await startServer({ name: 'flaky', args: () => ['-e', flaky], cwd: process.cwd() })
  try {
    assert.equal(fs.readFileSync(counter, 'utf8'), '3')
    assert.equal(await (await fetch(server.url)).text(), 'own:' + server.port)
  } finally {
    await server.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a server that never binds its own port fails loudly instead of borrowing one', async () => {
  const silent = `console.log('up on http://localhost:1'); process.exit(0)`
  await assert.rejects(
    startServer({ name: 'never', args: () => ['-e', silent], cwd: process.cwd() }),
    /\[never\] never became ready on a port of its own/
  )
})
