import { serveSite, SITES } from './sites.mjs'

export default async function startE2eServers() {
  const servers = await Promise.all(SITES.map(serveSite))
  SITES.forEach(({ portVariable }, i) => (process.env[portVariable] = String(servers[i].port)))
  return () => Promise.all(servers.map((server) => server.stop()))
}
