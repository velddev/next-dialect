const fs = require('node:fs')
const path = require('node:path')
const createDialectTransform = require('../compiler/transform.cjs')

const CONFIG_HINT = 'Pass the folder that holds next.config as { dir }.'

const missingCatalogs = (settings) =>
  createDialectTransform.catalogFiles(settings).filter((file) => !fs.existsSync(file))

async function loadSettings(dir) {
  const { default: loadConfig } = require('next/dist/server/config')
  const { PHASE_TEST } = require('next/constants')
  const { compiler } = await loadConfig(PHASE_TEST, dir)
  const setting = (name) => compiler?.defineServer?.[`process.env.DIALECT_${name}`]
  if (!setting('LOCALES')) throw new Error(`[next-dialect] The Next config in ${dir} does not use withDialect. ${CONFIG_HINT}`)
  const settingsIn = (folder) => ({
    messages: path.resolve(folder, setting('MESSAGES')),
    messagesPattern: setting('MESSAGES_PATTERN'),
    locales: setting('LOCALES').split(','),
    defaultLocale: setting('DEFAULT'),
    localeParam: setting('PARAM'),
    timeZone: setting('TIME_ZONE'),
  })
  const relativeToConfig = settingsIn(dir)
  const relativeToWorkingDir = settingsIn(process.cwd())
  const missing = missingCatalogs(relativeToConfig)
  if (!missing.length) return relativeToConfig
  const missingFromWorkingDir = missingCatalogs(relativeToWorkingDir)
  if (!missingFromWorkingDir.length) return relativeToWorkingDir
  const files = [...new Set([...missing, ...missingFromWorkingDir])]
  throw new Error(
    `[next-dialect] Message catalogs not found: ${files.join(', ')}. Check messages and messagesPattern in withDialect. ${CONFIG_HINT}`
  )
}

module.exports = { loadSettings }
