import fs from 'node:fs'
import path from 'node:path'
import catalogs from './compiler/catalog.cjs'

const REPORTED_KEYS = 8

function reportMissingKeys({ messages, locales, defaultLocale }) {
  for (const locale of locales) {
    const missing = catalogs.missingKeys(messages, locale, defaultLocale)
    if (!missing.length) continue
    const listed = missing.slice(0, REPORTED_KEYS).join(', ') + (missing.length > REPORTED_KEYS ? ', …' : '')
    console.log(`next-dialect: ${locale} is missing ${missing.length} key(s), using ${defaultLocale}: ${listed}`)
  }
}

async function emitUrlLocale({ staticExport, ...settings }) {
  const [{ emitUrlLocaleAssets }, { measureTranslationBytes }] = await Promise.all([
    import('./url-locale-build.mjs'),
    import('./url-locale-measure.mjs'),
  ])
  const estimate = measureTranslationBytes(settings)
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

export function productionCompileHook({ localeSource, exportForked, runtimeDistDir, userHook, ...settings }) {
  return async function dialectAfterProductionCompile(metadata) {
    if (!exportForked) {
      reportMissingKeys(settings)
      if (localeSource === 'url') {
        assertRuntimeReadsDistDir(runtimeDistDir, metadata.distDir)
        await emitUrlLocale({ ...settings, distDir: metadata.distDir })
      }
    }
    if (userHook) await userHook(metadata)
  }
}
