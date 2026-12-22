import { test } from 'node:test'
import assert from 'node:assert/strict'
import { elapsedUnlessBusy } from './timing.mjs'

const timed = (loadBefore, loadAfter) => elapsedUnlessBusy({ elapsedMs: 5162, loadBefore, loadAfter, cores: 16 })

test('a step timed on a quiet machine keeps its elapsed time', () => {
  assert.equal(timed(0.4, 15.9), 5162)
})

test('a load equal to the core count already discards the time', () => {
  assert.equal(timed(16, 1), null)
  assert.equal(timed(1, 16), null)
})

test('a machine busy only before or only after the step discards the time', () => {
  assert.equal(timed(210, 3), null)
  assert.equal(timed(3, 210), null)
})
