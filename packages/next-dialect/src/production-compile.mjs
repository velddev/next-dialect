import fs from 'node:fs'
import path from 'node:path'
import catalogs from './compiler/catalog.cjs'
import icu from './compiler/icu.cjs'
import brokenMessages from './compiler/broken-messages.cjs'
import { traceRuntimeFiles } from './output-trace.mjs'

const REPORTED_KEYS = 8

function listKeys(keys) {
  return keys.slice(0, REPORTED_KEYS).join(', ') + (keys.length > REPORTED_KEYS ? ', …' : '')
}

function warnAboutMachineTimeZone({ messages, locales, defaultLocale, timeZone }) {
  if (timeZone) return
  const dated = new Set()
  for (const locale of locales) {
    for (const [key, message] of Object.entries(catalogs.loadResolved(messages, locale, defaultLocale))) {
      if (icu.analyze(message, locale).formatsDates) dated.add(key)
    }
  }
  if (!dated.size) return
  console.warn(
    `[next-dialect] ${dated.size} message(s) format a date or time, but withDialect has no \`timeZone\`: ` +
      `server and browser each use their own, which can break hydration. Affected: ${listKeys([...dated])}`
  )
}

function reportMissingKeys({ messages, locales, defaultLocale }) {
  for (const locale of locales) {
    const missing = catalogs.missingKeys(messages, locale, defaultLocale)
    if (!missing.length) continue
    console.log(`next-dialect: ${locale} is missing ${missing.length} key(s), using ${defaultLocale}: ${listKeys(missing)}`)
  }
}

async function emitUrlLocale({ staticExport, ...settings }) {
  const [{ emitUrlLocaleAssets }, { measureTranslationBytes }] = await Promise.all([
    import('./url-locale-build.mjs'),
    import('./url-locale-measure.mjs'),
  ])
  const estimate = await measureTranslationBytes(settings)
  if (Object.keys(estimate.files.chunks).length) {
    fs.writeFileSync(path.join(settings.distDir, 'dialect-url-estimate.json'), JSON.stringify(estimate, null, 2))
  }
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

export function productionCompileHook({ localeSource, exportForked, standalone, runtimeDistDir, userHook, ...settings }) {
  return async function dialectAfterProductionCompile(metadata) {
    brokenMessages.assertNoBrokenMessages({ ...settings, locales: [settings.defaultLocale, ...settings.locales] })
    warnAboutMachineTimeZone(settings)
    if (!exportForked) {
      if (standalone) assertRunFromApp(metadata.projectDir)
      reportMissingKeys(settings)
      if (localeSource === 'url') {
        assertRuntimeReadsDistDir(runtimeDistDir, metadata.distDir)
        await emitUrlLocale({ ...settings, distDir: metadata.distDir })
      }
      if (!settings.staticExport) traceRuntimeFiles({ ...settings, distDir: metadata.distDir, withStaticFiles: standalone })
    }
    if (userHook) await userHook(metadata)
  }
}
