const QUIET_MS = 500
const HANG_GUARD_MS = 240_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function trackNetwork(page, { quietMs = QUIET_MS, hangGuardMs = HANG_GUARD_MS } = {}) {
  const open = new Set()
  const finished = new Set()
  let lastChange = Date.now()
  const onStart = (request) => {
    open.add(request)
    lastChange = Date.now()
  }
  const onEnd = (request) => {
    open.delete(request)
    lastChange = Date.now()
  }
  page.on('request', onStart)
  page.on('requestfinished', (request) => {
    finished.add(request.url())
    onEnd(request)
  })
  page.on('requestfailed', onEnd)

  async function untilQuietAfterLoad({ expected = [] } = {}) {
    const deadline = Date.now() + hangGuardMs
    await page.waitForLoadState('load', { timeout: hangGuardMs })
    const missing = () => expected.filter((url) => !finished.has(url))
    while (missing().length || open.size || Date.now() - lastChange < quietMs) {
      if (Date.now() > deadline) {
        const urls = [...open].map((request) => request.url())
        throw new Error(`the network never went quiet; still open: ${urls.join(', ') || 'none'}; never finished: ${missing().join(', ') || 'none'}`)
      }
      await sleep(Math.min(50, quietMs))
    }
  }
  return { untilQuietAfterLoad }
}
