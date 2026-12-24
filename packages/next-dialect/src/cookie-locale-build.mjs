import { ANY_LOCALE, localeOfChunk } from './chunk-name.mjs'
import { renameFiles, replaceReferences, versionedName } from './url-locale-build.mjs'
import { tokenizedChunks } from './url-locale.mjs'

export function markLocalizedChunks(distDir) {
  const unmarked = tokenizedChunks(distDir).filter(({ rel }) => rel.endsWith('.js') && !localeOfChunk(rel))
  const names = unmarked.map(({ rel, content }) => versionedName(rel, content)?.token).filter(Boolean)
  if (!names.length) return
  const marked = new Map(names.map((name) => [name, name + ANY_LOCALE]))
  renameFiles(distDir, marked)
  replaceReferences(distDir, marked)
}
