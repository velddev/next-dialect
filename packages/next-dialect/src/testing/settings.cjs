const fs = require('node:fs')
const path = require('node:path')
const createDialectTransform = require('../compiler/transform.cjs')

const CONFIG_HINT = 'Pass the folder that holds next.config as { dir }.'

async function loadSettings(dir) {
  const { default: loadConfig } = require('next/dist/server/config')
  const { PHASE_TEST } = require('next/constants')
  const { compiler } = await loadConfig(PHASE_TEST, dir)
  const setting = (name) => compiler?.defineServer?.[`process.env.DIALECT_${name}`]
  if (!setting('LOCALES')) throw new Error(`[next-dialect] The Next config in ${dir} does not use withDialect. ${CONFIG_HINT}`)
  const settings = {
    messages: path.resolve(setting('MESSAGES')),
    messagesPattern: setting('MESSAGES_PATTERN'),
    locales: setting('LOCALES').split(','),
    defaultLocale: setting('DEFAULT'),
    localeParam: setting('PARAM'),
    timeZone: setting('TIME_ZONE'),
  }
  const missing = createDialectTransform.catalogFiles(settings).filter((file) => !fs.existsSync(file))
  if (missing.length) {
    throw new Error(
      `[next-dialect] Message catalogs not found: ${missing.join(', ')}. ` +
        'Start the test runner in the folder that holds next.config, or make `messages` in withDialect an absolute path.'
    )
  }
  return settings
}

module.exports = { loadSettings }
