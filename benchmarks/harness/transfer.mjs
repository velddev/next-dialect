import { spawnSync } from 'node:child_process'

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

export function freePort(port) {
  if (process.platform === 'win32') {
    spawnSync(
      'powershell',
      [
        '-Command',
        `Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | ` +
          'Select-Object -ExpandProperty OwningProcess -Unique | ' +
          'ForEach-Object { Stop-Process -Id $_ -Force }',
      ],
      { stdio: 'ignore' }
    )
  } else {
    spawnSync('sh', ['-c', `lsof -ti tcp:${port} -sTCP:LISTEN | xargs -r kill -9`], { stdio: 'ignore' })
  }
}

export async function recordTransfer(context, page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Performance.enable')

  let bytes = 0
  const byType = new Map()
  const seen = new Map()
  const finished = []
  cdp.on('Network.responseReceived', (e) => seen.set(e.requestId, { type: e.type, url: e.response.url }))
  cdp.on('Network.loadingFinished', (e) => {
    bytes += e.encodedDataLength
    const response = seen.get(e.requestId) || { type: 'Other', url: '' }
    const kind = response.type.toLowerCase()
    byType.set(kind, (byType.get(kind) || 0) + e.encodedDataLength)
    finished.push({ requestId: e.requestId, kind, url: response.url, bytes: e.encodedDataLength })
  })

  return {
    cdp,
    finished,
    reset() {
      bytes = 0
      byType.clear()
      finished.length = 0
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
