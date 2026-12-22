import { spawn } from 'node:child_process'

const READY_TIMEOUT_MS = 240_000
const LOG_LINES = 40
const ANNOUNCED_PORT = /(?:localhost|127\.0\.0\.1|\[::\]|0\.0\.0\.0):(\d+)/

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (child) => child.exitCode === null && child.signalCode === null

async function answers(url, child, deadline) {
  while (alive(child) && Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60_000) })
      await res.text()
      return true
    } catch {
      await sleep(250)
    }
  }
  return false
}

export async function startServer({ name, args, cwd, env = {}, readyPath = '/' }) {
  const child = spawn(process.execPath, args(0), {
    cwd,
    env: { ...process.env, ...env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = []
  let announce
  const announced = new Promise((resolve) => {
    announce = resolve
    child.once('exit', () => resolve(null))
  })
  const record = (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (!line.trim()) continue
      log.push(line)
      if (log.length > LOG_LINES) log.shift()
      const match = ANNOUNCED_PORT.exec(line)
      if (match && Number(match[1]) > 0) announce(Number(match[1]))
    }
  }
  child.stdout.on('data', record)
  child.stderr.on('data', record)

  const deadline = Date.now() + READY_TIMEOUT_MS
  let timer
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), READY_TIMEOUT_MS)
  })
  const port = await Promise.race([announced, timedOut])
  clearTimeout(timer)
  const url = `http://localhost:${port}`
  if (!port || !(await answers(url + readyPath, child, deadline))) {
    child.kill()
    throw new Error(`[${name}] never became ready on a port it bound itself; last output:\n${log.join('\n')}`)
  }

  let stopping = false
  child.once('exit', (code, signal) => {
    if (!stopping) console.error(`[${name}] exited unexpectedly (code ${code}, signal ${signal}); last output:\n${log.join('\n')}`)
  })
  process.once('exit', () => child.kill())
  const stop = () =>
    new Promise((resolve) => {
      stopping = true
      if (!alive(child)) return resolve()
      child.once('exit', () => resolve())
      child.kill()
    })
  return { name, port, url, child, stop, log }
}
