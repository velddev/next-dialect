const RUNTIME_PARTS = {
  icu: 'PluralRules',
  rich: '(\\{\\w+\\})',
  urlTables: ' registered no messages',
}
const CHUNK_PATH = /static\/chunks\/[^"'\\?#\s)]+\.js/g

export const runtimePartsIn = (source) => Object.keys(RUNTIME_PARTS).filter((part) => source.includes(RUNTIME_PARTS[part]))

export const chunkPathsIn = (html) => [...new Set(html.match(CHUNK_PATH))].map(decodeURI)
