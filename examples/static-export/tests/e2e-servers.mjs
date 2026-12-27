import { ROOT_404_SITES, serveSite, SITES, TRAILING_SLASH_SITE } from './sites.mjs'

export default async function startE2eServers() {
  const sites = [...SITES, ...ROOT_404_SITES, TRAILING_SLASH_SITE]
  const servers = await Promise.all(sites.map(serveSite))
  sites.forEach(({ portVariable }, i) => (process.env[portVariable] = String(servers[i].port)))
  return () => Promise.all(servers.map((server) => server.stop()))
}
