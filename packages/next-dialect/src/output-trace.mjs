import fs from 'node:fs'
import path from 'node:path'
import catalogs from './compiler/catalog.cjs'
import { manifestPath } from './url-locale.mjs'

const TRACE_SUFFIX = '.nft.json'
const ROUTE_TRACE = /(^|[\\/])(page|route)\.js\.nft\.json$/

function filesIn(dir) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
}

function serverTraces(distDir) {
  const proxyTrace = path.join(distDir, 'server', 'middleware.js' + TRACE_SUFFIX)
  const routeTraces = filesIn(path.join(distDir, 'server', 'app')).filter((file) => ROUTE_TRACE.test(file))
  return fs.existsSync(proxyTrace) ? [proxyTrace, ...routeTraces] : routeTraces
}

function addToTrace(traceFile, files) {
  const trace = JSON.parse(fs.readFileSync(traceFile, 'utf8'))
  const added = files.map((file) => path.relative(path.dirname(traceFile), file).split(path.sep).join('/'))
  const missing = added.filter((file) => !trace.files.includes(file))
  fs.writeFileSync(traceFile, JSON.stringify({ ...trace, files: [...trace.files, ...missing] }))
}

export function traceRuntimeFiles({ distDir, messages, messagesPattern, locales, defaultLocale, withStaticFiles }) {
  const read = [...new Set([defaultLocale, ...locales])].map((locale) => catalogs.localeFile(messages, locale, messagesPattern))
  if (fs.existsSync(manifestPath(distDir))) read.push(manifestPath(distDir))
  const traces = serverTraces(distDir)
  for (const trace of traces) addToTrace(trace, read)
  if (withStaticFiles && traces.length) addToTrace(traces[0], filesIn(path.join(distDir, 'static')))
}
