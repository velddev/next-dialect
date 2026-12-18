export function installUrlTables(locale, base) {
  const D = (self.__DIALECT__ = self.__DIALECT__ || [])
  D.locale = locale
  if (D.b === base) return D
  D.b = base
  const tables = (D.c = D.c || {})
  const pending = {}

  const settle = (id) => {
    if (pending[id]) pending[id].done(delete pending[id])
  }
  const register = ([id, values]) => {
    tables[id] = values
    settle(id)
  }
  const need = (id) => {
    if (tables[id] || pending[id]) return
    const entry = (pending[id] = {})
    entry.promise = new Promise((done) => (entry.done = done))
    let script = [...document.querySelectorAll(`script[src^="${base}"]`)].find((s) =>
      s.getAttribute('src').slice(base.length, -3).split('-').includes(id)
    )
    if (!script) {
      script = document.createElement('script')
      script.src = base + id + '.js'
      document.head.appendChild(script)
    }
    script.addEventListener('error', () => {
      console.error('[next-dialect] messages failed to load: ' + script.src)
      settle(id)
    })
  }

  const queued = D.splice(0)
  queued.forEach((item) => typeof item != 'string' && register(item))
  D.push = (...items) => items.forEach((item) => (typeof item == 'string' ? need : register)(item))
  D.L = () => D.locale || document.documentElement.lang
  D.g = (id, i) => {
    if (tables[id]) return tables[id][i]
    if (pending[id]) throw pending[id].promise
    console.error('[next-dialect] no messages for chunk ' + id)
    return ''
  }
  queued.forEach((item) => typeof item == 'string' && need(item))
  return D
}
