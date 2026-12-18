import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startServer } from './servers.mjs'

const LISTEN = `
const server = require('node:http')
  .createServer((req, res) => res.end('own:' + server.address().port))
  .listen(Number(process.env.PORT), () => console.log('up on http://localhost:' + server.address().port))
`

test('the server binds a port of its own and the tests use the port it announces', async () => {
  const server = await startServer({ name: 'listener', args: () => ['-e', LISTEN], cwd: process.cwd() })
  try {
    assert.notEqual(server.port, 0)
    assert.equal(await (await fetch(server.url)).text(), 'own:' + server.port)
  } finally {
    await server.stop()
  }
  assert.ok(server.child.exitCode !== null || server.child.signalCode !== null)
})

test('the port reaches the server as 0, so it is never chosen ahead of the bind', async () => {
  let given
  const server = await startServer({
    name: 'args',
    args: (port) => {
      given = port
      return ['-e', LISTEN]
    },
    cwd: process.cwd(),
  })
  await server.stop()
  assert.equal(given, 0)
})

test('a server that exits before answering fails loudly with its output', async () => {
  const dies = `console.log('up on http://localhost:1'); console.error('boom'); process.exit(1)`
  await assert.rejects(
    startServer({ name: 'dies', args: () => ['-e', dies], cwd: process.cwd() }),
    /\[dies\] never became ready on a port it bound itself[\s\S]*boom/
  )
})
