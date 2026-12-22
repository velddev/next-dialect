import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.join(here, '..', '..')
const app = path.join(repo, 'benchmarks', 'dialect')
const argv = process.argv.slice(2)
const flag = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback)
const scales = flag('--scales', '1,10,100').split(',').map(Number)
const out = path.resolve(repo, flag('--out', path.join(here, 'url-locale-bytes.json')))

const { measureTranslationBytes, overBudget, URL_MODE_BUDGET } = await import(
  path.join(repo, 'packages', 'next-dialect', 'src', 'url-locale-measure.mjs')
)

function run(args, cwd) {
  const r = spawnSync(process.execPath, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'] })
  assert.equal(r.status, 0, `${args.join(' ')} failed in ${cwd}`)
}

const results = { budget: URL_MODE_BUDGET, scales: {} }
for (const scale of scales) {
  run([path.join(repo, 'benchmarks', 'shared', 'gen-messages.mjs'), '--scale', String(scale)], repo)
  run(['gen.mjs'], app)
  run([path.join(app, 'node_modules', 'next-dialect', 'bin', 'next-dialect.mjs'), 'build'], app)
  const measured = await measureTranslationBytes({
    distDir: path.join(app, '.next'),
    messages: path.join(repo, 'benchmarks', 'shared', 'messages'),
    locales: ['en', 'nl'],
  })
  results.scales[scale] = measured
  console.log(`\nscale ${scale}x (runtime ${measured.runtime.raw} B raw, ${measured.runtime.gzip} B gzip; url figures are estimates: ${measured.estimate})`)
  for (const [page, byLocale] of Object.entries({ ...measured.pages, total: measured.total })) {
    for (const [locale, m] of Object.entries(byLocale)) {
      console.log(
        `  ${page.padEnd(28)} ${locale} chunks ${m.chunks} tables ${m.tables}  cookie ${m.cookie.raw}/${m.cookie.gzip}  url ~${m.url.raw}/~${m.url.gzip}  (raw/gzip B, url estimated)`
      )
    }
  }
}

fs.writeFileSync(out, JSON.stringify(results, null, 2) + '\n')
const failures = Object.entries(results.scales).flatMap(([scale, m]) =>
  overBudget(m).map((f) => `${scale}x ${f}`)
)
if (failures.length) {
  console.error('\nurl mode over budget:\n  ' + failures.join('\n  '))
  process.exit(1)
}
console.log(`\nurl mode within budget at every scale; results in ${path.relative(repo, out)}`)
