export function installUrlTables(locale, base) {
  const D = (self.__DIALECT__ = self.__DIALECT__ || [])
  D.locale = locale
  if (D.b === base) return D
  D.b = base
  const tables = (D.c = D.c || {})
  const pending = {}
  const failed = {}
  const settle = (id) => {
    if (pending[id]) pending[id].done(delete pending[id])
  }
  const register = ([id, values]) => {
    tables[id] = values
    settle(id)
  }
  const need = (id) => {
    if (tables[id] || pending[id]) return
    const entry = (pending[id] = new Error(
      '[next-dialect] messages for chunk ' +
        id +
        ' are still loading. Read translations while rendering (React suspends until they arrive), not from effects, event handlers or module scope before the page has rendered them.'
    ))
    const promise = new Promise((done) => (entry.done = done))
    entry.then = promise.then.bind(promise)
    let script = [...document.querySelectorAll(`script[src^="${base}"]`)].find((s) =>
      s.getAttribute('src').slice(base.length, -3).split('-').includes(id)
    )
    if (!script) {
      script = document.createElement('script')
      script.src = base + id + '.js'
      document.head.appendChild(script)
    }
    script.addEventListener('error', () => {
      failed[id] = script.src
      settle(id)
    })
  }

  const queued = D.splice(0)
  queued.forEach((item) => typeof item != 'string' && register(item))
  D.push = (...items) => items.forEach((item) => (typeof item == 'string' ? need : register)(item))
  D.L = () => D.locale || document.documentElement.lang
  D.g = (id, i) => {
    if (tables[id]) return tables[id][i]
    if (failed[id]) throw new Error('[next-dialect] messages failed to load: ' + failed[id])
    need(id)
    throw pending[id]
  }
  queued.forEach((item) => typeof item == 'string' && need(item))
  return D
}
