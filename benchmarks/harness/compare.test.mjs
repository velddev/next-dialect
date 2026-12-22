import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const COMPARE = fileURLToPath(new URL('./compare.mjs', import.meta.url))
const KB = 1024

function row(name, { bundler, next, first = 100 * KB, js = 90 * KB, lazy = KB, localeSwitch = 2 * KB } = {}) {
  return {
    name,
    ...(bundler ? { bundler } : {}),
    ...(next ? { next } : {}),
    first: { total: first, js, doc: first - js },
    lazy: { total: lazy },
    localeSwitch: { total: localeSwitch },
  }
}

const scratch = path.join(os.homedir(), '.cache')
fs.mkdirSync(scratch, { recursive: true })
const runs = []
after(() => runs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })))

function writeRun(results) {
  const dir = fs.mkdtempSync(path.join(scratch, 'compare-test-'))
  runs.push(dir)
  fs.writeFileSync(path.join(dir, 'results-1x.json'), JSON.stringify({ results, catalog: { total: 600 } }))
  return dir
}

function compare(base, head, extra = []) {
  const run = spawnSync(
    process.execPath,
    [COMPARE, '--base', writeRun(base), '--head', writeRun(head), '--scales', '1', ...extra],
    { encoding: 'utf8' }
  )
  return { status: run.status, out: run.stdout + run.stderr }
}

const turbo16 = { bundler: 'turbopack', next: '16.4.6' }
const webpack16 = { bundler: 'webpack', next: '16.4.6' }
const legacy = {}
const GROWTH = 97.6 * KB

test('a regression between like-for-like builds fails the gate', () => {
  const r = compare(
    [row('baseline', turbo16), row('next-dialect', { ...turbo16, first: 102 * KB })],
    [row('baseline', turbo16), row('next-dialect', { ...turbo16, first: 102 * KB + GROWTH })]
  )
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /grew by more than 512 bytes/)
})

test('a base built with another bundler or Next version is information only', () => {
  const r = compare(
    [row('baseline', legacy), row('next-dialect', { ...legacy, first: 102 * KB })],
    [row('baseline', turbo16), row('next-dialect', { ...turbo16, first: 102 * KB + GROWTH })]
  )
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /information only, not gated/)
})

test('a target new in this PR is information only, and still reported', () => {
  const r = compare(
    [row('baseline', legacy), row('next-dialect', legacy)],
    [row('baseline-webpack', webpack16), row('next-dialect-webpack', { ...webpack16, first: 100 * KB + GROWTH })],
    ['--target', 'next-dialect-webpack', '--baseline', 'baseline-webpack']
  )
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /information only, not gated/)
  assert.match(r.out, /target not in this run/)
  assert.match(r.out, /97\.6 KB/)
})

test('a target measured against a baseline from another bundler fails as unusable', () => {
  const r = compare(
    [row('baseline', turbo16), row('next-dialect', turbo16)],
    [row('baseline', turbo16), row('next-dialect', webpack16)]
  )
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /no usable result/)
})

test('lazy chunk and locale switch are labelled as raw bytes', () => {
  const r = compare([row('baseline', turbo16), row('next-dialect', turbo16)], [row('baseline', turbo16), row('next-dialect', turbo16)])
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /Lazy chunk \(raw bytes\)/)
  assert.match(r.out, /Locale switch \(raw bytes\)/)
})

test('a build time discarded as untrustworthy is shown as missing, not as a number', () => {
  const discarded = () => [row('baseline', turbo16), { ...row('next-dialect', turbo16), buildMs: null }]
  const r = compare(discarded(), discarded())
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /\| _build_ \| _—_ \| _—_ \| _not gated_ \|/)
})
