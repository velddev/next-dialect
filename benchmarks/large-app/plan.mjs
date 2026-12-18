import { buildCatalog, STATUS_GROUPS, STATUS_VALUES } from './catalog.mjs'
import { LAYOUT, PAGES, META_GROUP } from './pages.mjs'

export { STATUS_VALUES }

const pascal = (group) =>
  group
    .split('.')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('')

export function buildPlan() {
  const catalog = buildCatalog()
  const groupKeys = Object.fromEntries(catalog.groups.map((g) => [g.path, g.keys]))
  const components = new Map()

  const component = (spec, scope) => {
    const existing = components.get(spec.group)
    if (existing) {
      if (existing.scope !== scope) throw new Error(`${spec.group} is used as both ${existing.scope} and ${scope}`)
      return existing
    }
    const all = groupKeys[spec.group]
    if (!all) throw new Error(`no catalog group ${spec.group}`)
    const leaves = all.filter((k) => k !== 'status')
    const used = leaves.slice(0, spec.use ?? leaves.length)
    const hiddenCount = Math.round(used.length * (spec.hidden ?? 0))
    const made = {
      name: pascal(spec.group),
      group: spec.group,
      scope,
      sync: !!spec.sync,
      visible: used.slice(0, used.length - hiddenCount),
      hidden: used.slice(used.length - hiddenCount),
      dynamicStatus: all.includes('status') && STATUS_GROUPS.includes(spec.group),
    }
    made.paths = [
      ...used.map((k) => `${spec.group}.${k}`),
      ...(made.dynamicStatus ? [`${spec.group}.status`] : []),
    ]
    components.set(spec.group, made)
    return made
  }

  const unionPaths = (list) => [...new Set(list.flatMap((c) => c.paths))].sort()
  const layout = {
    client: LAYOUT.client.map((s) => component(s, 'client')),
    server: LAYOUT.server.map((s) => component(s, 'server')),
  }
  layout.clientPaths = unionPaths(layout.client)

  const plainMeta = groupKeys[META_GROUP].filter((k) => catalog.meta[`${META_GROUP}.${k}`].kind === 'plain')
  const pages = PAGES.map((p) => {
    const client = p.client.map((s) => component(s, 'client'))
    const server = p.server.map((s) => component(s, 'server'))
    return {
      ...p,
      client,
      server,
      titleKey: plainMeta[p.title],
      clientPaths: unionPaths(client),
      serverPaths: unionPaths(server),
    }
  })

  const usedGroups = new Set([...components.keys(), META_GROUP])
  const unusedPaths = catalog.groups
    .filter((g) => !usedGroups.has(g.path))
    .flatMap((g) => g.keys.filter((k) => k !== 'status').map((k) => `${g.path}.${k}`))

  return { catalog, components: [...components.values()], layout, pages, unusedPaths }
}
