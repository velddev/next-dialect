export function installUrlTables(locale, base, currentTree = () => {}) {
  const D = (self.__DIALECT__ = self.__DIALECT__ || [])
  D.rendering = { locale, base }
  if (D.g) return D
  D.committed = D.rendering

  const waitMs = 120000
  const retryAfterMs = 5000
  const stores = {}
  const paths = {}
  const entries = {}
  const announced = []
  const presentAtInstall = new Set(document.scripts)
  const settledScripts = new WeakSet()
  const onSettled = (target, listener, capture) =>
    ['load', 'error'].forEach((type) => target.addEventListener(type, listener, capture))
  onSettled(document, (e) => settledScripts.add(e.target), true)
  const store = (l) => (stores[l] = stores[l] || {})
  const suspendWith = (entry, id, reason) =>
    (entry.error = Object.assign(new Error('[next-dialect] messages for chunk ' + id + reason), { then: entry.then }))

  const fail = (entry, id, reason) => {
    if (!entry.timer) return
    clearTimeout(entry.timer)
    entry.timer = 0
    console.error(suspendWith(entry, id, ': ' + reason).message)
    entry.settle()
    setTimeout(() => (entry.retryable = true), retryAfterMs)
  }
  const register = ([l, ...tables]) => {
    for (const [id, values] of tables) {
      if (typeof values == 'string') {
        paths[l + id] = values
        continue
      }
      store(l)[id] = values
      const entry = entries[l + id]
      if (!entry) continue
      clearTimeout(entry.timer)
      entry.timer = 0
      entry.arrive()
      entry.settle()
    }
  }

  const loadOwn = (entry, tree, id, retries) => {
    const script = document.createElement('script')
    script.src = tree.base + (paths[tree.locale + id] || id) + '.js'
    const tried = [...document.scripts].filter((s) => s.src.startsWith(script.src)).length
    if (tried) script.src += '?' + tried
    script.async = true
    onSettled(script, (e) => {
      if (!retries) fail(entry, id, script.src + (e.type == 'load' ? ' registered no messages' : ' failed to load'))
      else if (entry.timer) loadOwn(entry, tree, id)
    })
    document.head.appendChild(script)
  }
  const finished = (script) =>
    settledScripts.has(script) ||
    (presentAtInstall.has(script) &&
      (document.readyState == 'complete' || performance.getEntriesByName(script.src).some((e) => e.responseStatus > 399)))

  const need = (tree, id) => {
    const l = tree.locale
    const key = l + id
    let entry = entries[key]
    if (store(l)[id] || (entry && !entry.retryable)) return entry
    if (!entry) {
      entry = entries[key] = {}
      const arrival = new Promise((arrive) => (entry.arrive = arrive))
      entry.then = arrival.then.bind(arrival)
    }
    entry.retryable = false
    entry.settled = new Promise((settle) => (entry.settle = settle))
    suspendWith(entry, id, ' still loading: call t() while rendering, not in effects or handlers')
    entry.timer = setTimeout(() => fail(entry, id, 'timed out'), waitMs)

    const listed = document.querySelector(`script[src*="/dialect/${l}."][src*="${id}"]`)
    if (paths[key] || !listed || finished(listed)) loadOwn(entry, tree, id, paths[key] || !listed)
    else {
      let fellBack = false
      const fallBack = () => {
        if (fellBack || !entry.timer) return
        fellBack = true
        loadOwn(entry, tree, id, paths[key])
      }
      onSettled(listed, fallBack)
      if (presentAtInstall.has(listed)) self.addEventListener('load', fallBack)
    }
    return entry
  }

  const announce = (id) =>
    [D.committed, D.rendering].forEach((tree) => announced.push(need(tree, id)?.settled))
  D.announcedSettled = () => Promise.all(announced.splice(0))

  const tree = () => (D.rendering.locale != D.committed.locale && currentTree()) || D.committed
  const queued = D.splice(0)
  D.push = (...items) => items.forEach((item) => (typeof item == 'string' ? announce(item) : register(item)))
  D.L = () => tree().locale || document.documentElement.lang
  D.g = (id, i) => {
    const current = tree()
    const table = store(current.locale)[id]
    if (table) return table[i]
    throw need(current, id).error
  }
  queued.forEach((item) => typeof item != 'string' && register(item))
  queued.forEach((item) => typeof item == 'string' && announce(item))
  announced.length = 0
  return D
}
