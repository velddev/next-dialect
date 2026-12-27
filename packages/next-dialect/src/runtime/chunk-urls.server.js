import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external.js'
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external.js'
import { chunkForLocale, localeOfChunk } from '../chunk-name.mjs'

const MANIFESTS = Symbol.for('next.server.manifests')
const ROUTE_TAG = '_N_T_/'

export function localeOfRequest({ param, locales }) {
  const work = workUnitAsyncStorage.getStore()
  const known = (value) => (locales.includes(value) ? value : null)
  const fromRootParams = known(work?.rootParams?.[param])
  if (fromRootParams) return fromRootParams
  const position = workAsyncStorage.getStore()?.route.slice(1).split('/').indexOf(`[${param}]`)
  const address = work?.implicitTags?.tags.at(-1)
  return position >= 0 && address?.startsWith(ROUTE_TAG) ? known(address.slice(ROUTE_TAG.length).split('/')[position]) : null
}

function filesFollowing(files, currentLocale, locales) {
  const byLocale = new Map()
  return () => {
    const locale = currentLocale()
    if (!locale) return files
    if (!byLocale.has(locale)) byLocale.set(locale, files.map((file) => (typeof file === 'string' ? chunkForLocale(file, locale, locales) : file)))
    return byLocale.get(locale)
  }
}

function overriding(original, overrides) {
  return Object.create(original, Object.fromEntries(overrides.map(([key, get]) => [key, { enumerable: true, get }])))
}

function manifestFollowing({ clientModules, entryJSFiles = {}, ...manifest }, currentLocale, locales) {
  const isLocalized = (file) => typeof file === 'string' && localeOfChunk(file, locales) !== null
  const modules = Object.entries(clientModules).filter(([, { chunks }]) => chunks.some(isLocalized))
  const entries = Object.entries(entryJSFiles).filter(([, files]) => files.some(isLocalized))
  return {
    ...manifest,
    clientModules: overriding(
      clientModules,
      modules.map(([id, reference]) => {
        const chunks = filesFollowing(reference.chunks, currentLocale, locales)
        return [id, () => ({ ...reference, chunks: chunks() })]
      })
    ),
    entryJSFiles: overriding(
      entryJSFiles,
      entries.map(([segment, files]) => [segment, filesFollowing(files, currentLocale, locales)])
    ),
  }
}

export function serveChunksOfLocale(settings) {
  const routes = globalThis[MANIFESTS]?.clientReferenceManifestsPerRoute
  if (!routes || Object.hasOwn(routes, 'get')) return
  const following = new WeakMap()
  const currentLocale = () => localeOfRequest(settings)
  routes.get = (route) => {
    const registered = Map.prototype.get.call(routes, route)
    if (!registered) return registered
    const isWrappedSince16_3 = Boolean(registered.clientReferenceManifest)
    const built = isWrappedSince16_3 ? registered.clientReferenceManifest : registered
    if (!following.has(built)) following.set(built, manifestFollowing(built, currentLocale, settings.locales))
    return isWrappedSince16_3 ? { ...registered, clientReferenceManifest: following.get(built) } : following.get(built)
  }
}

const lazyChunks = new WeakMap()
export function preloadLazyChunksOf(locale) {
  const work = workAsyncStorage.getStore()
  const manifest = work?.reactLoadableManifest
  if (!manifest) return
  if (!lazyChunks.has(manifest)) lazyChunks.set(manifest, new Map())
  const byLocale = lazyChunks.get(manifest)
  if (!byLocale.has(locale)) {
    const localized = Object.entries(manifest).map(([id, entry]) => [
      id,
      { ...entry, files: entry.files.map((file) => chunkForLocale(file, locale)) },
    ])
    byLocale.set(locale, Object.fromEntries(localized))
    lazyChunks.set(byLocale.get(locale), byLocale)
  }
  work.reactLoadableManifest = byLocale.get(locale)
}
