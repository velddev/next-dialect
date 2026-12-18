import net from 'node:net'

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

export async function e2ePorts() {
  if (!process.env.E2E_STATIC_PORT) process.env.E2E_STATIC_PORT = String(await freePort())
  if (!process.env.E2E_SSR_PORT) process.env.E2E_SSR_PORT = String(await freePort())
  return { staticPort: process.env.E2E_STATIC_PORT, ssrPort: process.env.E2E_SSR_PORT }
}
