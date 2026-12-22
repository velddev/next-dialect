import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { scratchParent } from '../../packages/next-dialect/test/scratch.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

function run(t, scripts, forwarded = []) {
  const dir = fs.mkdtempSync(path.join(scratchParent(HERE), '.scratch-steps-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'steps', scripts }))
  const { status, stdout } = spawnSync(process.execPath, [path.join(HERE, 'steps.mjs'), ...Object.keys(scripts), '--', ...forwarded], {
    cwd: dir,
    encoding: 'utf8',
  })
  return { status, stdout, lastLines: stdout.trimEnd().split('\n').slice(-2) }
}

test('the last lines name the failed step and test, and later steps do not run', (t) => {
  const { status, stdout, lastLines } = run(t, {
    build: 'echo built',
    http: `echo "  FAIL keeps the cookie" && echo noise && exit 3`,
    e2e: 'echo never-reached',
  })
  assert.equal(status, 1)
  assert.match(lastLines[0], /^FAILED STEP: \.scratch-steps-\w+ "http" \(exit code 3\)$/)
  assert.equal(lastLines[1], 'FAILED TEST: keeps the cookie')
  assert.doesNotMatch(stdout, /never-reached/)
})

test('a step that breaks outside any test is still named', (t) => {
  const { status, lastLines } = run(t, { build: 'exit 1' })
  assert.equal(status, 1)
  assert.match(lastLines[0], /"build" \(exit code 1\)$/)
  assert.match(lastLines[1], /none named/)
})

test('passing steps all run and report no failure', (t) => {
  const { status, stdout } = run(t, { build: 'echo one', e2e: 'echo two' })
  assert.equal(status, 0)
  assert.match(stdout, /one[\s\S]*two/)
  assert.doesNotMatch(stdout, /FAILED/)
})

test('flags forwarded by npm reach only the last step, with their spaces kept', (t) => {
  const print = `node -e "console.log('ARGS', JSON.stringify(process.argv.slice(1)))" --`
  const { status, stdout } = run(t, { build: print, e2e: print }, ['--trace=on', '-g', 'two words'])
  assert.equal(status, 0)
  assert.deepEqual(stdout.match(/^ARGS .*$/gm), ['ARGS []', 'ARGS ["--trace=on","-g","two words"]'])
})

test('a failed browser test is named by its location and title', (t) => {
  const { lastLines } = run(t, { e2e: 'echo "  ✘  12 tests/a.spec.mjs:4:1 › keeps the locale (4.0m)" && exit 1' })
  assert.equal(lastLines[1], 'FAILED TEST: tests/a.spec.mjs:4:1 › keeps the locale (4.0m)')
})
