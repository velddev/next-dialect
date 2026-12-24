import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { trackNetwork } from './network.mjs'

const request = (url) => ({ url: () => url })

function fakePage() {
  let load
  const loaded = new Promise((resolve) => (load = resolve))
  return Object.assign(new EventEmitter(), { load, waitForLoadState: () => loaded })
}

function observe(promise) {
  const seen = { settled: false }
  promise.then(() => (seen.settled = true))
  return seen
}

const turns = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('the network is not quiet before load, nor while a request is open', async () => {
  const page = fakePage()
  const quiet = trackNetwork(page, { quietMs: 5 }).untilQuietAfterLoad()
  const seen = observe(quiet)
  const table = request('/table.js')
  await turns(30)
  assert.equal(seen.settled, false)
  page.emit('request', table)
  page.load()
  await turns(30)
  assert.equal(seen.settled, false)
  page.emit('requestfinished', table)
  await quiet
})

test('a request that starts after an earlier quiet gap and ends before load still leads to quiet', async () => {
  const page = fakePage()
  const network = trackNetwork(page, { quietMs: 5 })
  const [chunk, table] = [request('/chunk.js'), request('/table.js')]
  page.emit('request', chunk)
  page.emit('requestfinished', chunk)
  await turns(30)
  page.emit('request', table)
  page.emit('requestfailed', table)
  page.load()
  await network.untilQuietAfterLoad()
})

test('a request that never ends is named', async () => {
  const page = fakePage()
  const network = trackNetwork(page, { quietMs: 5, hangGuardMs: 20 })
  page.emit('request', request('/stuck.js'))
  page.load()
  await assert.rejects(network.untilQuietAfterLoad(), /still open: \/stuck\.js/)
})

test('an expected request is awaited even when the network is quiet before it starts', async () => {
  const page = fakePage()
  const quiet = trackNetwork(page, { quietMs: 5 }).untilQuietAfterLoad({ expected: ['/late.js'] })
  const seen = observe(quiet)
  page.load()
  await turns(30)
  assert.equal(seen.settled, false)
  const late = request('/late.js')
  page.emit('request', late)
  page.emit('requestfinished', late)
  await quiet
})

test('an expected request that never starts is named', async () => {
  const page = fakePage()
  const network = trackNetwork(page, { quietMs: 5, hangGuardMs: 20 })
  page.load()
  await assert.rejects(network.untilQuietAfterLoad({ expected: ['/absent.js'] }), /never finished: \/absent\.js/)
})
