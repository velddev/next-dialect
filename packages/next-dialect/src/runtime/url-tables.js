export function installUrlTables(locale, base, currentTree = () => {}) {
  const D = (self.__DIALECT__ = self.__DIALECT__ || [])
  D.rendering = { locale, base }
  if (D.g) return D
  D.committed = D.rendering

  const waitMs = 120000
  const retryAfterMs = 5000
  const runWithinMs = 1000
  const tables = {}
  const paths = {}
  const announced = {}
  const entries = {}
  const presentAtInstall = new Set(document.scripts)
  const settledScripts = new WeakSet()
  const onSettled = (target, listener) =>
    ['load', 'error'].forEach((type) => target.addEventListener(type, listener, true))
  onSettled(document, (e) => settledScripts.add(e.target))
  const suspendWith = (entry, id, reason) =>
    (entry.error = Object.assign(new Error('[next-dialect] messages for chunk ' + id + reason), { then: entry.then }))
  const settle = (entry) => {
    clearTimeout(entry.timer)
    entry.timer = 0
    entry.settle()
  }
  const fail = (entry, id, reason) => {
    console.error(suspendWith(entry, id, ': ' + reason).message)
    settle(entry)
    setTimeout(() => delete entry.settled, retryAfterMs)
  }
  const register = ([l, ...listed]) => {
    for (const [id, values] of listed) {
      const key = l + id
      const entry = entries[key]
      if (isString(values)) paths[key] = values
      else {
        tables[key] = values
        if (!entry) continue
        entry.arrive()
        settle(entry)
      }
    }
  }

  const loadOwn = (entry, tree, id, retries) => {
    const script = document.createElement('script')
    script.src = tree.base + (paths[tree.locale + id] || id) + '.js'
    const tried = [...document.scripts].filter((s) => s.src.startsWith(script.src)).length
    if (tried) script.src += '?' + tried
    onSettled(script, (e) => {
      if (!entry.timer) return
      if (retries) loadOwn(entry, tree, id)
      else fail(entry, id, script.src + (e.type == 'load' ? ' registered no messages' : ' failed to load'))
    })
    document.head.append(script)
  }

  const need = (tree, id) => {
    const l = tree.locale
    const key = l + id
    let entry = entries[key]
    if (tables[key] || entry?.settled) return entry
    if (!entry) {
      entry = entries[key] = {}
      const arrival = new Promise((arrive) => (entry.arrive = arrive))
      entry.then = arrival.then.bind(arrival)
    }
    entry.settled = new Promise((settle) => (entry.settle = settle))
    suspendWith(entry, id, ' still loading: call t() while rendering')
    entry.timer = setTimeout(() => fail(entry, id, 'timed out'), waitMs)

    const listed = document.querySelector(`script[src*="/dialect/${l}."][src*="${id}"]`)
    const early = presentAtInstall.has(listed)
    const [download] = early ? performance.getEntriesByName(listed.src) : []
    let fellBack
    const fallBack = () => {
      if (fellBack || !entry.timer) return
      fellBack = true
      loadOwn(entry, tree, id, paths[key] || !listed)
    }
    if (
      paths[key] ||
      !listed ||
      settledScripts.has(listed) ||
      (early && document.readyState == 'complete') ||
      download?.responseStatus > 399
    ) fallBack()
    else {
      onSettled(listed, fallBack)
      if (early) self.addEventListener('load', fallBack)
      if (download) setTimeout(setTimeout, runWithinMs, fallBack)
    }
    return entry
  }

  const chunkPath = (src) => decodeURI(src?.match(/static\/chunks\/[^?#]+/)?.[0] || '')
  const announce = (id) => {
    const path = chunkPath(document.currentScript?.src)
    if (path) announced[path] = id
    need(D.committed, id)
  }
  D.announcedSettled = (src) => {
    const id = announced[chunkPath(src)]
    return id && need(D.committed, id)?.settled
  }

  const tree = () => (D.rendering.locale != D.committed.locale && currentTree()) || D.committed
  const isString = (item) => typeof item == 'string'
  const queued = D.splice(0).sort((a, b) => isString(a) - isString(b))
  D.push = (...items) => items.forEach((item) => (isString(item) ? announce(item) : register(item)))
  D.L = () => tree().locale || document.documentElement.lang
  D.g = (id, i) => {
    const current = tree()
    const table = tables[current.locale + id]
    if (table) return table[i]
    throw need(current, id).error
  }
  D.push(...queued)
  return D
}
