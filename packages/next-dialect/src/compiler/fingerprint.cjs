const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const PACKAGE_SOURCE = path.resolve(__dirname, '..')

function compilerFiles(sourceDir) {
  return fs
    .readdirSync(sourceDir, { recursive: true })
    .filter((file) => file.endsWith('.cjs'))
    .map((file) => file.split(path.sep).join('/'))
    .sort()
}

function compilerFingerprint(sourceDir = PACKAGE_SOURCE) {
  const contents = compilerFiles(sourceDir).map((file) => [file, fs.readFileSync(path.join(sourceDir, file), 'utf8')])
  return crypto.createHash('sha256').update(JSON.stringify(contents)).digest('hex').slice(0, 16)
}

module.exports = { compilerFingerprint }
