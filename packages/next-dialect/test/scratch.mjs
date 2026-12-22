import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const VARIABLE = 'NEXT_DIALECT_TEST_SCRATCH'

export function scratchParent(defaultParent = path.join(os.homedir(), '.cache', 'next-dialect-tests')) {
  const chosen = process.env[VARIABLE]
  if (!chosen) return defaultParent
  assert.ok(path.isAbsolute(chosen), `${VARIABLE} must be an absolute path, got ${chosen}`)
  fs.mkdirSync(chosen, { recursive: true })
  return chosen
}
