export function installUrlTables(locale, base, waitMs = 4000) {
  const D = (self.__DIALECT__ = self.__DIALECT__ || [])
  D.locale = locale
  D.b = base
  if (D.g) return D

  const stores = (D.c = D.c || {})
  const pending = {}
  const failed = {}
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
    script.addEventListener('load', () => fail(b, id, script.src + ' registered no messages'))
    script.addEventListener('error', () => fail(b, id, script.src + ' failed to load'))
    const entry = pending[b + id]
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => fail(b, id, script.src + ' timed out'), waitMs)
    document.head.appendChild(script)
  }
  const finished = (script) =>
    typeof performance != 'undefined' && performance.getEntriesByName(script.src).length > 0

  const need = (b, id) => {
    const key = b + id
    if (store(b)[id] || pending[key] || failed[key]) return
    const entry = (pending[key] = new Error(
      '[next-dialect] messages for chunk ' + id + ' still loading: call t() while rendering, not in effects or handlers'
    ))
    const promise = new Promise((done) => (entry.done = done))
    entry.then = promise.then.bind(promise)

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
    listed.addEventListener('load', fallBack)
    listed.addEventListener('error', fallBack)
    entry.timer = setTimeout(fallBack, waitMs)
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
