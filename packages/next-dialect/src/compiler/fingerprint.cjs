const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { version: PARSER_VERSION } = require('@formatjs/icu-messageformat-parser/package.json')

const PACKAGE_SOURCE = path.resolve(__dirname, '..')

function compilerFiles(sourceDir) {
  return fs
    .readdirSync(sourceDir, { recursive: true })
    .filter((file) => file.endsWith('.cjs'))
    .map((file) => file.split(path.sep).join('/'))
    .sort()
}

function compilerFingerprint({ sourceDir = PACKAGE_SOURCE, parserVersion = PARSER_VERSION } = {}) {
  const contents = compilerFiles(sourceDir).map((file) => [file, fs.readFileSync(path.join(sourceDir, file), 'utf8')])
  return crypto.createHash('sha256').update(JSON.stringify({ parserVersion, contents })).digest('hex').slice(0, 16)
}

module.exports = { compilerFingerprint }
