import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function waitReady(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2000) })
      await res.text()
      return true
    } catch {
      await sleep(500)
    }
  }
  return false
}

const ownGroup = process.platform !== 'win32'
const STOP_GRACE_MS = 5000
const KILL_GRACE_MS = 30_000
const liveGroups = new Set()

function spawnGroup(cmd, args, options) {
  const child = spawn(cmd, args, { ...options, detached: ownGroup })
  const ended = new Promise((resolve) => {
    child.once('close', resolve)
    child.once('error', resolve)
  })
  const exited = new Promise((resolve) => {
    child.once('exit', (code) => resolve({ code }))
    child.once('error', (error) => resolve({ code: null, error }))
  })
  const leaderRunning = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null
  const signal = (name) => {
    if (child.pid === undefined) return false
    if (!ownGroup) {
      if (name !== 0 && leaderRunning()) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      return leaderRunning()
    }
    try {
      return process.kill(-child.pid, name)
    } catch (e) {
      if (e.code === 'ESRCH' || e.code === 'EPERM') return false
      throw e
    }
  }
  const goneWithin = async (ms) => {
    const deadline = Date.now() + ms
    while (signal(0)) {
      if (Date.now() > deadline) return false
      await sleep(20)
    }
    return true
  }
  const group = {
    child,
    exited,
    signal,
    async stop() {
      signal('SIGTERM')
      if (!(await goneWithin(STOP_GRACE_MS))) {
        signal('SIGKILL')
        if (!(await goneWithin(KILL_GRACE_MS))) throw new Error(`process group ${child.pid} (${cmd}) survived SIGKILL`)
      }
      liveGroups.delete(group)
      await ended
    },
  }
  liveGroups.add(group)
  return group
}

for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(name, () => {
    for (const group of liveGroups) group.signal('SIGTERM')
    process.kill(process.pid, name)
  })
}

export async function run(cmd, args, cwd, { timeoutMs = 12 * 60 * 1000, env } = {}) {
  const group = spawnGroup(cmd, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: true,
  })
  const output = { stdout: '', stderr: '' }
  for (const name of ['stdout', 'stderr']) {
    group.child[name].setEncoding('utf8').on('data', (chunk) => (output[name] += chunk))
  }
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ code: null, timedOut: true }), timeoutMs)
  })
  const { code, error, timedOut = false } = await Promise.race([group.exited, timeout])
  clearTimeout(timer)
  await group.stop()
  return {
    ok: code === 0,
    timedOut,
    out: output.stdout + output.stderr + (error ? `\n[harness] ${error.message}` : '') + (timedOut ? '\n[harness] build exceeded timeout' : ''),
  }
}

export function allocatePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

export function startServer(cmd, args, { cwd, env, shell = false, stdio = ['ignore', 'pipe', 'pipe'] } = {}) {
  const { child, stop } = spawnGroup(cmd, args, { cwd, env, shell, stdio })
  let tail = ''
  const keep = (chunk) => {
    tail = (tail + chunk).slice(-4000)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  child.once('error', (error) => keep(error.message))
  return { pid: child.pid, output: () => tail, stop }
}

export const COMPRESSED_ENCODINGS = ['gzip', 'br', 'zstd', 'deflate']

export function uncompressedResponses(finished, { minBytes = 1024, kinds = ['document', 'script', 'fetch'] } = {}) {
  return finished.filter(
    (f) => kinds.includes(f.kind) && !f.fromCache && f.status === 200 && f.decodedBytes >= minBytes && !COMPRESSED_ENCODINGS.includes(f.encoding)
  )
}

export async function recordTransfer(context, page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Performance.enable')

  let bytes = 0
  const byType = new Map()
  const seen = new Map()
  const finished = []
  const decoded = new Map()
  const cached = new Set()
  cdp.on('Network.requestServedFromCache', (e) => cached.add(e.requestId))
  cdp.on('Network.dataReceived', (e) => decoded.set(e.requestId, (decoded.get(e.requestId) || 0) + e.dataLength))
  cdp.on('Network.responseReceived', (e) => {
    const headers = Object.fromEntries(Object.entries(e.response.headers).map(([k, v]) => [k.toLowerCase(), v]))
    seen.set(e.requestId, {
      type: e.type,
      url: e.response.url,
      status: e.response.status,
      encoding: headers['content-encoding'] || null,
      fromCache: !!(e.response.fromDiskCache || e.response.fromServiceWorker || e.response.fromPrefetchCache),
    })
  })
  cdp.on('Network.loadingFinished', (e) => {
    bytes += e.encodedDataLength
    const response = seen.get(e.requestId) || { type: 'Other', url: '', status: 0, encoding: null, fromCache: false }
    const kind = response.type.toLowerCase()
    byType.set(kind, (byType.get(kind) || 0) + e.encodedDataLength)
    finished.push({
      requestId: e.requestId,
      kind,
      url: response.url,
      status: response.status,
      encoding: response.encoding,
      fromCache: response.fromCache || cached.has(e.requestId),
      bytes: e.encodedDataLength,
      decodedBytes: decoded.get(e.requestId) || 0,
    })
  })

  return {
    cdp,
    finished,
    reset() {
      bytes = 0
      byType.clear()
      finished.length = 0
      decoded.clear()
      cached.clear()
    },
    snapshot() {
      return {
        total: bytes,
        js: byType.get('script') || 0,
        doc: (byType.get('document') || 0) + (byType.get('fetch') || 0) + (byType.get('xhr') || 0),
      }
    },
    async body(requestId) {
      const { body, base64Encoded } = await cdp.send('Network.getResponseBody', { requestId })
      return base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
    },
  }
}
