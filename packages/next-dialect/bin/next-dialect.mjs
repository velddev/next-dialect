#!/usr/bin/env node
// next-dialect CLI: `next-dialect build` | `next-dialect start`
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { DIALECT_CONFIG } from '../src/config.mjs'

const cmd = process.argv[2]
const cwd = process.cwd()

async function loadConfig() {
  for (const f of ['next.config.mjs', 'next.config.js']) {
    const p = path.join(cwd, f)
    if (fs.existsSync(p)) return (await import(pathToFileURL(p).href)).default
  }
  throw new Error('[next-dialect] next.config.mjs not found in ' + cwd)
}

const cfg = await loadConfig()
const dialect = cfg[DIALECT_CONFIG]
if (!dialect) {
  throw new Error('[next-dialect] next.config must use withDialect(...) from next-dialect/config')
}

if (cmd === 'build') {
  const req = createRequire(path.join(cwd, 'package.json'))
  const build = spawnSync(process.execPath, [req.resolve('next/dist/bin/next'), 'build', ...process.argv.slice(3)], {
    stdio: 'inherit',
    cwd,
  })
  if (build.status) process.exit(build.status)

  if (cfg.output === 'export') {
    // No server at runtime: fork the export into one static site per locale.
    const postbuild = fileURLToPath(new URL('../src/postbuild.mjs', import.meta.url))
    const fork = spawnSync(
      process.execPath,
      [
        postbuild,
        '--out',
        'out',
        '--dist',
        'dist',
        '--messages',
        process.env.DIALECT_MESSAGES,
        '--locales',
        dialect.locales.join(','),
        '--default',
        dialect.defaultLocale,
      ],
      { stdio: 'inherit', cwd }
    )
    process.exit(fork.status || 0)
  }

  // Server deployment: chunks stay as built; `next-dialect start` rewrites
  // the localized ones per request. Report fallbacks so build-time
  // resolution does not hide missing translations.
  const catalogs = createRequire(import.meta.url)('../src/compiler/catalog.cjs')
  for (const locale of dialect.locales) {
    const missing = catalogs.missingKeys(
      process.env.DIALECT_MESSAGES,
      locale,
      dialect.defaultLocale
    )
    if (missing.length) {
      console.log(
        `next-dialect: ${locale} is missing ${missing.length} key(s), using ${dialect.defaultLocale}: ${missing
          .slice(0, 8)
          .join(', ')}${missing.length > 8 ? ', …' : ''}`
      )
    }
  }
  if (dialect.localeSource === 'url') {
    const { emitUrlLocaleAssets } = await import(
      new URL('../src/url-locale-build.mjs', import.meta.url).href
    )
    const { measureTranslationBytes } = await import(
      new URL('../src/url-locale-measure.mjs', import.meta.url).href
    )
    const settings = {
      distDir: path.resolve(cwd, cfg.distDir || '.next'),
      messages: process.env.DIALECT_MESSAGES,
      locales: dialect.locales,
      defaultLocale: dialect.defaultLocale,
      assetPrefix: process.env.DIALECT_ASSET_PREFIX,
    }
    const estimate = measureTranslationBytes(settings)
    if (Object.keys(estimate.files.chunks).length) {
      fs.writeFileSync(path.join(settings.distDir, 'dialect-url-estimate.json'), JSON.stringify(estimate, null, 2))
    }
    const report = emitUrlLocaleAssets(settings)
    console.log(
      `next-dialect: ${report.neutralized} chunk(s) made locale-neutral, ${report.tables} ` +
        `per-chunk table(s) across ${dialect.locales.length} locale(s) — serve with \`next start\`.`
    )
    process.exit(0)
  }
  console.log('next-dialect: build ready — run `next-dialect start` to serve it.')
} else if (cmd === 'start') {
  const { createDialectServer } = await import(new URL('../src/server.mjs', import.meta.url).href)
  await createDialectServer({ port: Number(process.env.PORT || 3000), dialect, dir: cwd })
} else if (cmd === 'types') {
  const typegen = createRequire(import.meta.url)('../src/compiler/types.cjs')
  const options = typegen.resolveTypesOptions(dialect)
  if (!options) {
    console.error('[next-dialect] types are disabled (withDialect types: false).')
    process.exit(1)
  }
  const { output, keys } = typegen.generateTypes(options)
  console.log(`next-dialect: ${path.relative(cwd, output)} matches the ${dialect.defaultLocale} catalog (${keys} keys)`)
} else {
  console.error('usage: next-dialect <build|start|types>')
  process.exit(1)
}
