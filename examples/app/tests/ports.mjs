import net from 'node:net'

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.unref()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

export async function runPorts(names) {
  const ports = {}
  for (const name of names) {
    const key = `E2E_PORT_${name}`
    if (!process.env[key]) process.env[key] = String(await freePort())
    ports[name] = Number(process.env[key])
  }
  return ports
}

export function runPort(name) {
  const port = Number(process.env[`E2E_PORT_${name}`])
  if (!port) throw new Error(`E2E_PORT_${name} is not set; run through playwright.config.mjs`)
  return port
}
