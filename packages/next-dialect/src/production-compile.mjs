import fs from 'node:fs'
import path from 'node:path'
import catalogs from './compiler/catalog.cjs'
import { traceRuntimeFiles } from './output-trace.mjs'

const REPORTED_KEYS = 8

function reportMissingKeys({ messages, locales, defaultLocale }) {
  for (const locale of locales) {
    const missing = catalogs.missingKeys(messages, locale, defaultLocale)
    if (!missing.length) continue
    const listed = missing.slice(0, REPORTED_KEYS).join(', ') + (missing.length > REPORTED_KEYS ? ', …' : '')
    console.log(`next-dialect: ${locale} is missing ${missing.length} key(s), using ${defaultLocale}: ${listed}`)
  }
}

async function emitUrlLocale(settings) {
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
      `per-chunk table(s) across ${settings.locales.length} locale(s) — serve with \`next start\`.`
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

export function productionCompileHook({ localeSource, staticExport, standalone, runtimeDistDir, userHook, ...settings }) {
  return async function dialectAfterProductionCompile(metadata) {
    if (!staticExport) {
      if (standalone) assertRunFromApp(metadata.projectDir)
      reportMissingKeys(settings)
      if (localeSource === 'url') {
        assertRuntimeReadsDistDir(runtimeDistDir, metadata.distDir)
        await emitUrlLocale({ ...settings, distDir: metadata.distDir })
      }
      traceRuntimeFiles({ ...settings, distDir: metadata.distDir, withStaticFiles: standalone })
    }
    if (userHook) await userHook(metadata)
  }
}
