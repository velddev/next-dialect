// Compares two benchmark runs and reports what a visitor's download changed by.
//
//   node benchmarks/harness/compare.mjs --base <dir> --head <dir>
//                                       [--scales 1,10,100]
//                                       [--target next-dialect]
//                                       [--threshold 512]
//                                       [--markdown out.md]
//
// Exits non-zero if any measured size grew by more than `--threshold` bytes at
// any scale, so it can gate a pull request.
//
// Only transfer sizes are gated. They come from CDP encodedDataLength and are
// deterministic for a given build, so a change in them is a real change. The
// timings in the same results file are not: build and script times swing by
// tens of percent on a shared CI runner, and gating on them would produce
// failures that mean nothing. They are printed as context and never fail.
import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const flag = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback)

const baseDir = flag('--base', null)
const headDir = flag('--head', null)
const scales = flag('--scales', '1,10,100').split(',').map(Number)
const target = flag('--target', 'next-dialect')
const baselineName = flag('--baseline', 'baseline')
const threshold = Number(flag('--threshold', 512))
const markdownOut = flag('--markdown', null)

if (!baseDir || !headDir) {
  console.error('usage: compare.mjs --base <dir> --head <dir>')
  process.exit(2)
}

const load = (dir, scale) => {
  const f = path.join(dir, `results-${scale}x.json`)
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null
}

const environment = (row) => (row && row.bundler && row.next ? `${row.bundler}, Next ${row.next}` : null)

function measure(run) {
  if (!run) return { status: 'no results file' }
  const row = run.results.find((r) => r.name === target)
  if (!row) return { status: 'target not in this run' }
  if (row.skipped) return { status: row.skipped }
  const base = run.results.find((r) => r.name === baselineName)
  if (!base || base.skipped) return { status: `${baselineName}: ${base ? base.skipped : 'not in this run'}` }
  const env = environment(row)
  if (!env || !environment(base)) return { status: 'bundler/Next not recorded in this run' }
  if (env !== environment(base)) {
    return { status: `${target} (${env}) and ${baselineName} (${environment(base)}) differ` }
  }
  return {
    status: 'ok',
    env,
    firstVisit: row.first.total - base.first.total,
    firstVisitJs: row.first.js - base.first.js,
    lazyChunk: row.lazy.total,
    localeSwitch: row.localeSwitch.total,
    scriptMs: row.client?.scriptMs ?? null,
    buildMs: row.buildMs ?? null,
    catalog: run.catalog?.total ?? null,
  }
}

const METRICS = [
  ['firstVisit', 'First visit (minus baseline)'],
  ['firstVisitJs', 'First visit, JS only (minus baseline)'],
  ['lazyChunk', 'Lazy chunk (raw bytes)'],
  ['localeSwitch', 'Locale switch (raw bytes)'],
]

const kb = (n) => (n / 1024).toFixed(1) + ' KB'
const delta = (n) => (n === 0 ? '—' : (n > 0 ? '+' : '−') + kb(Math.abs(n)))
const ms = (n) => (n == null ? '—' : n.toFixed(0) + ' ms')

const lines = []
const say = (s = '') => {
  lines.push(s)
  console.log(s)
}

let regressed = false
let headBroken = false

say(`### Benchmark: \`${target}\` vs the no-i18n \`${baselineName}\``)
say()

for (const scale of scales) {
  const base = measure(load(baseDir, scale))
  const head = measure(load(headDir, scale))

  if (head.status !== 'ok') {
    headBroken = true
    say(`**${scale}x** — ❌ this PR has no usable result: ${head.status}.`)
    say()
    continue
  }

  const comparable = base.status === 'ok' && base.env === head.env
  say(`**${scale}x catalog** (${head.catalog ?? '?'} messages, ${head.env})${comparable ? '' : ' — information only, not gated'}`)
  say()
  if (!comparable) {
    say(`_No like-for-like base: ${base.status === 'ok' ? `base was built with ${base.env}` : base.status}._`)
    say()
    say('| metric | this PR |')
    say('| --- | --- |')
    for (const [key, label] of METRICS) say(`| ${label} | ${kb(head[key])} |`)
    say(`| _script eval_ | _${ms(head.scriptMs)}_ |`)
    say(`| _build_ | _${ms(head.buildMs)}_ |`)
    say()
    continue
  }

  say('| metric | base | this PR | change |')
  say('| --- | --- | --- | --- |')
  for (const [key, label] of METRICS) {
    const d = head[key] - base[key]
    if (d > threshold) regressed = true
    const mark = d > threshold ? ' ⚠️' : ''
    say(`| ${label} | ${kb(base[key])} | ${kb(head[key])} | ${delta(d)}${mark} |`)
  }
  say(`| _script eval_ | _${ms(base.scriptMs)}_ | _${ms(head.scriptMs)}_ | _not gated_ |`)
  say(`| _build_ | _${ms(base.buildMs)}_ | _${ms(head.buildMs)}_ | _not gated_ |`)
  say()
}

say(
  headBroken
    ? '❌ This PR did not produce a result to measure.'
    : regressed
      ? `❌ A transfer size grew by more than ${threshold} bytes. If that is intended, say so in the PR.`
      : `✅ No gated transfer size grew by more than ${threshold} bytes.`
)

if (markdownOut) {
  fs.writeFileSync(markdownOut, lines.join('\n') + '\n')
}

process.exit(regressed || headBroken ? 1 : 0)
