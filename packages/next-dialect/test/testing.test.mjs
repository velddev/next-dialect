import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { __setClientState } from '../src/runtime/client-state.js'
import { t as runtime } from '../src/runtime/t.client.js'
import { __compiled } from '../src/runtime/t.server.js'
import { createTranslator } from '../src/testing/translator.js'
import { scratchParent } from './scratch.mjs'

const require_ = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..', 'src')
const APP = path.join(HERE, 'fixtures', 'testing-app')
const SCRATCH = fs.mkdtempSync(path.join(scratchParent(HERE), '.scratch-testing-'))
after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }))

const { NODE_TEST_CONTEXT, ...ENVIRONMENT } = process.env

const binary = (name, file) => path.join(path.dirname(require_.resolve(`${name}/package.json`)), file)
const JEST = binary('jest', 'bin/jest.js')
const VITEST = binary('vitest', 'vitest.mjs')

function appRunner(name, command, { cwd = APP, messagesSetting } = {}) {
  const messages = path.join(SCRATCH, name, 'messages')
  const cache = path.join(SCRATCH, name, 'cache')
  fs.cpSync(path.join(APP, 'messages'), messages, { recursive: true })
  return {
    retitleAsIcuMessage(title) {
      const file = path.join(messages, 'en', 'messages.json')
      const catalog = JSON.parse(fs.readFileSync(file, 'utf8'))
      catalog.basket.title = `{unused, select, other {${title}}}`
      fs.writeFileSync(file, JSON.stringify(catalog))
    },
    run(title) {
      const env = {
        ...ENVIRONMENT,
        NODE_ENV: 'test',
        TESTING_APP_MESSAGES: messagesSetting || messages,
        TESTING_APP_CACHE: cache,
        ...(title && { TESTING_APP_TITLE: title }),
      }
      return new Promise((resolve) =>
        execFile(process.execPath, command, { cwd, env }, (error, stdout, stderr) =>
          resolve({ passed: !error, output: stdout + stderr })
        )
      )
    },
  }
}

async function assertPasses(app, title) {
  const { passed, output } = await app.run(title)
  assert.ok(passed, output)
  return output
}

const RUNNERS = {
  'next/jest': [JEST, '--runInBand', '--config', path.join(APP, 'jest.config.cjs')],
  'babel-jest': [JEST, '--runInBand', '--config', path.join(APP, 'jest.babel.config.cjs')],
  vitest: [VITEST, 'run', '--config', path.join(APP, 'vitest.config.mjs')],
}

for (const [name, command] of Object.entries(RUNNERS)) {
  test(`${name} renders real messages, also after a catalog edit with a warm cache`, async () => {
    const app = appRunner(name.replace('/', '-'), command)
    const first = await assertPasses(app)
    assert.doesNotMatch(first, /inlines/)
    app.retitleAsIcuMessage('Trolley')
    await assertPasses(app, 'Trolley')
  })
}

test('inline projects compile messages, started from another folder with a relative messages path', async () => {
  const command = [JEST, '--maxWorkers=2', '--config', path.join(APP, 'jest.projects.config.cjs')]
  await assertPasses(appRunner('projects', command, { cwd: SCRATCH, messagesSetting: './messages' }))
})

test('Jest versions without exports or node: support can load the package', async () => {
  const { dialectJest } = require_('../src/testing/index.cjs')
  const { process: transform } = require_('../src/testing/jest-package-transformer.cjs')
  const config = await dialectJest({ rootDir: APP, moduleNameMapper: { '^@/(.*)$': '<rootDir>/$1' }, transform: {} }, { dir: APP })()
  const resolve = (name) => Object.entries(config.moduleNameMapper).find(([pattern]) => new RegExp(pattern).test(name))?.[1]
  assert.equal(resolve('@/a'), '<rootDir>/$1')
  assert.equal(resolve('next-dialect'), path.join(SRC, 'runtime', 't.client.js'))
  assert.equal(resolve('next-dialect/url-proxy'), path.join(SRC, 'url-proxy.mjs'))
  assert.equal(resolve('next-dialect-other'), undefined)
  assert.deepEqual(transform("const fs = require('node:fs')", '/a.cjs', {}), { code: "const fs = require('fs')" })
})

test('a config without withDialect is named in the error', async () => {
  const { dialectJest } = require_('../src/testing/index.cjs')
  await assert.rejects(dialectJest({}, { dir: SCRATCH })(), /does not use withDialect. Pass the folder that holds next.config as \{ dir \}/)
})

const translatorFor = (messages, messagesPattern) =>
  createTranslator(JSON.stringify({ messages, messagesPattern, locales: ['en', 'nl'], defaultLocale: 'nl', timeZone: '' }))

test('t.dynamic keeps to its prefix as it does in server components', (t) => {
  const reported = t.mock.method(console, 'error', () => {})
  const translate = translatorFor(path.join(HERE, 'fixtures'), '{locale}.json')
  const shown = ['plain', 'pla', 'par', undefined].map((prefix) => translate.dynamic('plain', undefined, prefix))
  assert.deepEqual(shown, ['Hallo wereld', 'Hallo wereld', 'plain', 'Hallo wereld'])
  assert.equal(reported.mock.callCount(), 1)
})

test('computed server keys use the same entries as the runtime and leave the caller’s time zone intact', (t) => {
  const messages = path.join(SCRATCH, 'entries')
  fs.mkdirSync(messages)
  const catalog = {
    literal: '[]',
    count: '{count, plural, one {# appel} other {# appels}}',
    time: '{when, time, short}',
  }
  fs.writeFileSync(path.join(messages, 'nl.json'), JSON.stringify(catalog))
  const env = process.env
  globalThis.window = {}
  process.env = {
    ...env,
    DIALECT_MESSAGES: messages,
    DIALECT_MESSAGES_PATTERN: '{locale}.json',
    DIALECT_DEFAULT: 'nl',
    DIALECT_TIME_ZONE: 'Asia/Tokyo',
  }
  t.after(() => {
    process.env = env
    delete globalThis.window
    __setClientState('', null)
  })
  t.mock.method(console, 'error', () => {})
  __setClientState('nl', __compiled('nl'))
  const settings = { messages, messagesPattern: '{locale}.json', locales: ['nl'], defaultLocale: 'nl', timeZone: 'Asia/Tokyo' }
  const translate = createTranslator(JSON.stringify(settings))
  const params = { count: 2, when: 0 }
  const keys = [...Object.keys(catalog), 'constructor']
  const expected = keys.map((key) => runtime(key, params))
  process.env.DIALECT_TIME_ZONE = 'UTC'
  assert.deepEqual(keys.map((key) => translate(key, params)), expected)
  assert.equal(process.env.DIALECT_TIME_ZONE, 'UTC')
})

test('a message the build rejects fails the test that renders it, listing every broken message as the build does', () => {
  const messages = path.join(SCRATCH, 'broken')
  const save = (locale, catalog) => {
    fs.mkdirSync(path.join(messages, locale), { recursive: true })
    fs.writeFileSync(path.join(messages, locale, 'messages.json'), JSON.stringify(catalog))
  }
  save('en', { cost: '{n, plural, other {#}' })
  save('nl', { cost: 'Gratis', bye: 'Dag {two words}', html: 'Een<br>twee' })
  const translate = translatorFor(messages, '{locale}/messages.json')
  assert.equal(translate('cost'), 'Gratis')
  assert.equal(translate('html'), 'Een<br>twee')
  const zone = process.env.DIALECT_TIME_ZONE
  assert.throws(() => translate('bye'), ({ message }) => {
    assert.match(message, /2 message\(s\) are not valid ICU/)
    assert.match(message, /nl\/messages\.json \(nl\) "bye"/)
    assert.match(message, /en\/messages\.json \(en\) "cost"/)
    return true
  })
  assert.equal(process.env.DIALECT_TIME_ZONE, zone)
})

test('nothing an app builds imports the testing entry', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).filter((file) => /\.[cm]?js$/.test(file) && !file.startsWith('testing'))
  assert.ok(files.length > 20)
  for (const file of files) assert.doesNotMatch(fs.readFileSync(path.join(SRC, file), 'utf8'), /['"][^'"\n]*\/testing\b/, file)
})
