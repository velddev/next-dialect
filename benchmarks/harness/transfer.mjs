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

export function run(cmd, args, cwd, { timeoutMs = 12 * 60 * 1000, env } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    stdio: 'pipe',
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  })
  const timedOut = r.error && r.error.code === 'ETIMEDOUT'
  return {
    ok: r.status === 0 && !timedOut,
    timedOut,
    out: (r.stdout || '') + (r.stderr || '') + (timedOut ? '\n[harness] build exceeded timeout' : ''),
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

const ownGroup = process.platform !== 'win32'

export function startServer(cmd, args, { cwd, env, shell = false, stdio = ['ignore', 'pipe', 'pipe'] } = {}) {
  const child = spawn(cmd, args, { cwd, env, shell, stdio, detached: ownGroup })
  let tail = ''
  const keep = (chunk) => {
    tail = (tail + chunk).slice(-4000)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  const exited = new Promise((resolve) => child.once('exit', resolve))
  const signal = (name) => {
    try {
      if (ownGroup) process.kill(-child.pid, name)
      else spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch (e) {
      if (e.code !== 'ESRCH') throw e
    }
  }
  return {
    pid: child.pid,
    output: () => tail,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return
      signal('SIGTERM')
      if ((await Promise.race([exited, sleep(5000).then(() => 'timeout')])) === 'timeout') {
        signal('SIGKILL')
        await exited
      }
    },
  }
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
