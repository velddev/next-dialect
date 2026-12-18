import net from 'node:net'
import { spawn } from 'node:child_process'

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

const BIND_ATTEMPTS = 5
const READY_TIMEOUT_MS = 120_000
const LOG_LINES = 40

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function announcesPort(line, port) {
  return new RegExp(`(localhost|127\\.0\\.0\\.1|\\[::\\]|0\\.0\\.0\\.0):${port}\\b`).test(line)
}

async function probe(url, child) {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (child.exitCode === null && child.signalCode === null) {
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
      await res.text()
      return true
    } catch {
      if (Date.now() > deadline) return false
      await sleep(250)
    }
  }
  return false
}

function launch({ args, cwd, env, port }) {
  const child = spawn(process.execPath, args(port), {
    cwd,
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = []
  let announced = false
  let onAnnounce = () => {}
  const record = (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (!line.trim()) continue
      log.push(line)
      if (log.length > LOG_LINES) log.shift()
      if (!announced && announcesPort(line, port)) {
        announced = true
        onAnnounce()
      }
    }
  }
  child.stdout.on('data', record)
  child.stderr.on('data', record)
  const announcedOrExited = new Promise((resolve) => {
    onAnnounce = () => resolve(true)
    child.once('exit', () => resolve(false))
  })
  return { child, log, announcedOrExited }
}

export async function startServer({ name, args, cwd, env = {}, readyPath = '/' }) {
  const failures = []
  for (let attempt = 1; attempt <= BIND_ATTEMPTS; attempt++) {
    const port = await freePort()
    const { child, log, announcedOrExited } = launch({ args, cwd, env, port })
    let timer
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), READY_TIMEOUT_MS)
    })
    const listening = await Promise.race([announcedOrExited, timeout])
    clearTimeout(timer)
    const url = `http://localhost:${port}`
    if (listening && (await probe(url + readyPath, child))) {
      let stopping = false
      child.once('exit', (code, signal) => {
        if (!stopping) {
          console.error(`[${name}] exited unexpectedly (code ${code}, signal ${signal}); last output:\n${log.join('\n')}`)
        }
      })
      const stop = () =>
        new Promise((resolve) => {
          stopping = true
          if (child.exitCode !== null || child.signalCode !== null) return resolve()
          child.once('exit', () => resolve())
          child.kill()
        })
      process.once('exit', () => child.kill())
      return { name, port, url, child, stop, log }
    }
    child.kill()
    failures.push(`attempt ${attempt} on port ${port}:\n${log.join('\n')}`)
  }
  throw new Error(`[${name}] never became ready on a port of its own\n${failures.join('\n')}`)
}
