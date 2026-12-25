import path from 'node:path'
import catalogs from './compiler/catalog.cjs'
import icu from './compiler/icu.cjs'
import brokenMessages from './compiler/broken-messages.cjs'
import { traceRuntimeFiles } from './output-trace.mjs'

const REPORTED_KEYS = 8
const MAY_FORMAT_DATE = /,[\s\u0085\u200e\u200f]*(?:date|time)/

function listKeys(keys) {
  return keys.slice(0, REPORTED_KEYS).join(', ') + (keys.length > REPORTED_KEYS ? ', …' : '')
}

function loadCheckedCatalogs({ messages, locales, defaultLocale }) {
  const checked = new Map()
  for (const locale of new Set([defaultLocale, ...locales])) {
    checked.set(locale, catalogs.assertNoSentinel(catalogs.loadLocale(messages, locale), locale))
  }
  return checked
}

function warnAboutMachineTimeZone({ messages, locales, defaultLocale, timeZone }) {
  if (timeZone) return
  const dated = new Set()
  for (const locale of locales) {
    for (const [key, message] of Object.entries(catalogs.loadResolved(messages, locale, defaultLocale))) {
      if (MAY_FORMAT_DATE.test(message) && icu.analyze(message, locale).formatsDates) dated.add(key)
    }
  }
  if (!dated.size) return
  console.warn(
    `[next-dialect] ${dated.size} message(s) format a date or time, but withDialect has no \`timeZone\`: ` +
      `server and browser each use their own, which can break hydration. Affected: ${listKeys([...dated])}`
  )
}

function reportMissingKeys(checked, { locales, defaultLocale }) {
  for (const locale of locales) {
    const missing = catalogs.missingKeys(checked.get(locale), checked.get(defaultLocale))
    if (!missing.length) continue
    console.log(`next-dialect: ${locale} is missing ${missing.length} key(s), using ${defaultLocale}: ${listKeys(missing)}`)
  }
}

async function emitUrlLocale({ staticExport, ...settings }) {
  const { emitUrlLocaleAssets } = await import('./url-locale-build.mjs')
  const report = emitUrlLocaleAssets(settings)
  console.log(
    `next-dialect: ${report.neutralized} chunk(s) made locale-neutral, ${report.tables} ` +
      `per-chunk table(s) across ${settings.locales.length} locale(s) — ${staticExport ? 'one static export holds every locale' : 'serve with `next start`'}.`
  )
}

function assertRuntimeReadsDistDir(runtimeDistDir, distDir) {
  if (path.relative(runtimeDistDir, distDir) === '') return
  throw new Error(
    `[next-dialect] url mode reads its tables from ${runtimeDistDir}, but Next built into ${distDir}. ` +
      'Run next from the app folder, and set `distDir` in the config passed to withDialect.'
  )
}

function assertRunFromApp(projectDir) {
  if (path.relative(process.cwd(), projectDir) === '') return
  throw new Error(
    `[next-dialect] the standalone server starts in the app folder ${projectDir}, but next runs from ${process.cwd()}. ` +
      'Run next from the app folder, so the catalog paths compiled into the server match.'
  )
}

export function productionCompileHook({ localeSource, standalone, runtimeDistDir, userHook, ...settings }) {
  return async function dialectAfterProductionCompile(metadata) {
    brokenMessages.assertNoBrokenMessages({ ...settings, locales: [settings.defaultLocale, ...settings.locales] })
    const checked = loadCheckedCatalogs(settings)
    warnAboutMachineTimeZone(settings)
    if (standalone) assertRunFromApp(metadata.projectDir)
    reportMissingKeys(checked, settings)
    const { markLocalizedChunks, refreshChunkIntegrity } = await import('./cookie-locale-build.mjs')
    if (localeSource === 'url') {
      assertRuntimeReadsDistDir(runtimeDistDir, metadata.distDir)
      await emitUrlLocale({ ...settings, distDir: metadata.distDir })
    } else {
      markLocalizedChunks(metadata.distDir)
    }
    refreshChunkIntegrity(metadata.distDir, localeSource === 'url' ? null : settings)
    if (!settings.staticExport) traceRuntimeFiles({ ...settings, distDir: metadata.distDir, withStaticFiles: standalone })
    if (userHook) await userHook(metadata)
  }
}
