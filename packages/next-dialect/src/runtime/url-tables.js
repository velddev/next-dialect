export function installUrlTables(locale, base, waitMs = 120000) {
  const D = (self.__DIALECT__ = self.__DIALECT__ || [])
  D.locale = locale
  D.b = base
  if (D.g) return D

  const stores = (D.c = D.c || {})
  const pending = {}
  const failed = {}
  const presentAtInstall = new Set(document.scripts)
  const settledScripts = new WeakSet()
  const onSettled = (target, listener, capture) =>
    ['load', 'error'].forEach((type) => target.addEventListener(type, listener, capture))
  onSettled(document, (e) => settledScripts.add(e.target), true)
  const store = (b) => (stores[b] = stores[b] || {})

  const settle = (key) => {
    const entry = pending[key]
    if (!entry) return
    delete pending[key]
    clearTimeout(entry.timer)
    entry.done()
  }
  const fail = (b, id, reason) => {
    if (store(b)[id]) return
    failed[b + id] = reason
    settle(b + id)
  }
  const register = ([b, ...entries]) => {
    for (const [id, values] of entries) {
      store(b)[id] = values
      settle(b + id)
    }
  }

  const loadOwn = (b, id) => {
    const script = document.createElement('script')
    script.src = b + id + '.js'
    script.async = true
    onSettled(script, (e) => fail(b, id, script.src + (e.type == 'load' ? ' registered no messages' : ' failed to load')))
    document.head.appendChild(script)
  }
  const finished = (script) =>
    settledScripts.has(script) ||
    (presentAtInstall.has(script) &&
      (document.readyState == 'complete' || performance.getEntriesByName(script.src).length > 0))

  const need = (b, id) => {
    const key = b + id
    if (store(b)[id] || pending[key] || failed[key]) return
    const entry = (pending[key] = new Error(
      '[next-dialect] messages for chunk ' + id + ' still loading: call t() while rendering, not in effects or handlers'
    ))
    const promise = new Promise((done) => (entry.done = done))
    entry.then = promise.then.bind(promise)
    entry.timer = setTimeout(() => fail(b, id, key + '.js timed out'), waitMs)

    const listed = [...document.querySelectorAll(`script[src^="${b}"]`)].find((s) =>
      s.getAttribute('src').slice(b.length, -3).split('-').includes(id)
    )
    if (!listed || finished(listed)) return loadOwn(b, id)
    let fellBack = false
    const fallBack = () => {
      if (fellBack || !pending[key]) return
      fellBack = true
      loadOwn(b, id)
    }
    onSettled(listed, fallBack)
    if (presentAtInstall.has(listed)) self.addEventListener('load', fallBack)
  }

  const queued = D.splice(0)
  D.push = (...items) => items.forEach((item) => (typeof item == 'string' ? need(D.b, item) : register(item)))
  D.L = () => D.locale || document.documentElement.lang
  D.g = (id, i) => {
    const table = store(D.b)[id]
    if (table) return table[i]
    const reason = failed[D.b + id]
    if (reason) throw new Error('[next-dialect] messages for chunk ' + id + ': ' + reason)
    need(D.b, id)
    throw pending[D.b + id]
  }
  queued.forEach((item) => typeof item != 'string' && register(item))
  queued.forEach((item) => typeof item == 'string' && need(D.b, item))
  return D
}
