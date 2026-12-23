export function installUrlTables(locale, base, currentTree = () => {}) {
  const D = (self.__DIALECT__ = self.__DIALECT__ || [])
  D.rendering = { locale, base }
  if (D.g) return D
  D.committed = D.rendering

  const waitMs = 120000
  const retryAfterMs = 5000
  const stores = {}
  const entries = {}
  const announced = []
  const presentAtInstall = new Set(document.scripts)
  const settledScripts = new WeakSet()
  const onSettled = (target, listener, capture) =>
    ['load', 'error'].forEach((type) => target.addEventListener(type, listener, capture))
  onSettled(document, (e) => settledScripts.add(e.target), true)
  const store = (b) => (stores[b] = stores[b] || {})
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
  const register = ([b, ...tables]) => {
    for (const [id, values] of tables) {
      store(b)[id] = values
      const entry = entries[b + id]
      if (!entry) continue
      clearTimeout(entry.timer)
      entry.timer = 0
      entry.arrive()
      entry.settle()
    }
  }

  const loadOwn = (entry, b, id, retries) => {
    const src = b + id + '.js'
    const tried = document.querySelectorAll(`script[src^="${src}"]`).length
    const script = document.createElement('script')
    script.src = tried ? src + '?' + tried : src
    script.async = true
    onSettled(script, (e) => {
      if (!retries) fail(entry, id, script.src + (e.type == 'load' ? ' registered no messages' : ' failed to load'))
      else if (entry.timer) loadOwn(entry, b, id)
    })
    document.head.appendChild(script)
  }
  const finished = (script) =>
    settledScripts.has(script) ||
    (presentAtInstall.has(script) &&
      (document.readyState == 'complete' || performance.getEntriesByName(script.src).length > 0))

  const need = (b, id) => {
    const key = b + id
    let entry = entries[key]
    if (store(b)[id] || (entry && !entry.retryable)) return entry
    if (!entry) {
      entry = entries[key] = {}
      const arrival = new Promise((arrive) => (entry.arrive = arrive))
      entry.then = arrival.then.bind(arrival)
    }
    entry.retryable = false
    entry.settled = new Promise((settle) => (entry.settle = settle))
    suspendWith(entry, id, ' still loading: call t() while rendering, not in effects or handlers')
    entry.timer = setTimeout(() => fail(entry, id, key + '.js timed out'), waitMs)

    const listed = [...document.querySelectorAll(`script[src^="${b}"]`)].find((s) =>
      s.getAttribute('src').slice(b.length, -3).split('-').includes(id)
    )
    if (!listed || finished(listed)) loadOwn(entry, b, id, !listed)
    else {
      let fellBack = false
      const fallBack = () => {
        if (fellBack || !entry.timer) return
        fellBack = true
        loadOwn(entry, b, id)
      }
      onSettled(listed, fallBack)
      if (presentAtInstall.has(listed)) self.addEventListener('load', fallBack)
    }
    return entry
  }

  const announce = (id) =>
    new Set([D.committed.base, D.rendering.base]).forEach((b) => announced.push(need(b, id)?.settled))
  D.announcedSettled = () => Promise.all(announced.splice(0))

  const tree = () => (D.rendering.base != D.committed.base && currentTree()) || D.committed
  const queued = D.splice(0)
  D.push = (...items) => items.forEach((item) => (typeof item == 'string' ? announce(item) : register(item)))
  D.L = () => tree().locale || document.documentElement.lang
  D.g = (id, i) => {
    const b = tree().base
    const table = store(b)[id]
    if (table) return table[i]
    throw need(b, id).error
  }
  queued.forEach((item) => typeof item != 'string' && register(item))
  queued.forEach((item) => typeof item == 'string' && announce(item))
  announced.length = 0
  return D
}
