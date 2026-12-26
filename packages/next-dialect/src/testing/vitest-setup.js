import { createRequire, Module } from 'node:module'
import { afterAll, inject } from 'vitest'
import { createTranslator } from './translator.js'

const require = createRequire(import.meta.url)
const file = require.resolve('next-dialect')
const previous = require.cache[file]
const dialect = new Module(file)
dialect.exports = { t: createTranslator(JSON.stringify(inject('next-dialect'))) }
dialect.loaded = true
require.cache[file] = dialect

afterAll(() => {
  if (previous) require.cache[file] = previous
  else delete require.cache[file]
})
