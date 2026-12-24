// Builds, serves and measures every benchmark target.
//
//   node benchmarks/harness/run.mjs [--only dialect,next-intl] [--skip-build]
//
// Transfer sizes come from CDP (Network.loadingFinished.encodedDataLength),
// so they are real over-the-wire bytes and a cache hit correctly counts as 0.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { trackNetwork } from '../../examples/shared/network.mjs'
import { allocatePort, recordTransfer, run, startServer, waitReady } from './transfer.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')

const argv = process.argv.slice(2)
const flag = (name, fallback) => (argv.includes(name) ? path.resolve(argv[argv.indexOf(name) + 1]) : fallback)
const targets = JSON.parse(fs.readFileSync(flag('--targets', path.join(here, 'targets.json')), 'utf8'))
const out = flag('--out', path.join(here, 'results.json'))
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].split(',') : null
const skipBuild = argv.includes('--skip-build')

/** Resident memory of whatever process owns the port (npm spawns a child). */
function rssForPort(port) {
  if (process.platform !== 'win32') {
    const r = spawnSync(
      'sh',
      ['-c', `ps -o rss= -p $(lsof -ti tcp:${port} | head -1) 2>/dev/null`],
      { encoding: 'utf8' }
    )
    const kbs = parseInt((r.stdout || '').trim(), 10)
    return Number.isFinite(kbs) ? kbs * 1024 : null
  }
  const r = spawnSync(
    'powershell',
    [
      '-Command',
      `$p = Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | ` +
        'Select-Object -ExpandProperty OwningProcess -Unique | Select-Object -First 1; ' +
        'if ($p) { (Get-Process -Id $p).WorkingSet64 }',
    ],
    { encoding: 'utf8' }
  )
  const bytes = parseInt((r.stdout || '').trim(), 10)
  return Number.isFinite(bytes) ? bytes : null
}

function installedNextVersion(dir) {
  const manifest = path.join(dir, 'node_modules', 'next', 'package.json')
  return fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')).version : null
}

async function timed(url, opts) {
  const t0 = performance.now()
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000), ...opts })
  await res.arrayBuffer()
  return { ms: performance.now() - t0, status: res.status, vary: res.headers.get('vary') || '' }
}

/**
 * Server-side cost: what the origin has to do per request. next-dialect is
 * the only target that rewrites chunks on demand, so the
 * cold-vs-warm gap on an asset is where that shows up.
 */
async function measureServer(base, port) {
  const page = await fetch(base + '/en', { signal: AbortSignal.timeout(20_000) })
  const html = await page.text()

  // Prefer a chunk served by locale cookie (that is the rewritten one for dialect).
  const chunkPaths = new Set(html.match(/\/_next\/static\/chunks\/[A-Za-z0-9._%\-/]+\.js/g))
  const gzipped = { headers: { 'accept-encoding': 'gzip' } }
  const coldFetches = []
  for (const chunk of chunkPaths) coldFetches.push({ chunk, ...(await timed(base + chunk, gzipped)) })
  const cold = coldFetches.find(({ vary }) => /cookie/i.test(vary)) || coldFetches[0]
  const chunkPath = cold?.chunk ?? null
  const chunkCold = cold?.ms ?? null
  const chunkWarm = cold ? (await timed(base + chunkPath, gzipped)).ms : null

  const pageWarm = (await timed(base + '/en')).ms
  const pageOther = (await timed(base + '/nl')).ms

  return { chunkPath, chunkCold, chunkWarm, pageWarm, pageOther, rss: rssForPort(port) }
}

async function measure(base) {
  const browser = await chromium.launch()
  try {
    return await measureVisits(browser, base)
  } finally {
    await browser.close()
  }
}

async function measureVisits(browser, base) {
  const context = await browser.newContext()
  const page = await context.newPage()
  const network = trackNetwork(page)
  const { cdp, reset, snapshot } = await recordTransfer(context, page)

  // 1. cold first visit
  reset()
  await page.goto(base + '/en')
  await network.untilQuietAfterLoad()
  const first = snapshot()

  // Client-side cost of that load: how much JS actually ran, and how much
  // heap the page holds afterwards (runtime catalogs stay resident).
  await page.waitForTimeout(600)
  const { metrics } = await cdp.send('Performance.getMetrics')
  const metric = (n) => (metrics.find((x) => x.name === n) || {}).value || 0
  const client = {
    scriptMs: metric('ScriptDuration') * 1000,
    taskMs: metric('TaskDuration') * 1000,
    heap: metric('JSHeapUsedSize'),
    nodes: metric('Nodes'),
  }

  // 2. open the lazy panel (warm caches otherwise)
  reset()
  const lazyBtn = page.getByTestId('open-billing')
  let lazy = { total: 0, js: 0, json: 0 }
  if (await lazyBtn.count()) {
    await lazyBtn.first().click()
    await page.waitForTimeout(1200)
    lazy = snapshot()
  }

  // 3. switch locale with warm caches
  reset()
  await page.goto(base + '/nl')
  await network.untilQuietAfterLoad()
  const localeSwitch = snapshot()

  const text = await page.evaluate(() => document.body.innerText.length)
  return { first, lazy, localeSwitch, client, textLen: text }
}

const results = []
function recordFailure(target, reason, detail) {
  process.exitCode = 1
  results.push({ ...target, skipped: reason })
  console.error(`- ${target.name}: ${reason}${detail ? `\n${detail}` : ''}`)
}

for (const t of targets) {
  if (only && !only.includes(t.name)) continue
  const dir = path.resolve(root, t.dir)
  if (!fs.existsSync(path.join(dir, 'package.json'))) {
    results.push({ ...t, skipped: 'not implemented' })
    console.log(`- ${t.name}: skipped (no package.json in benchmarks/${t.dir})`)
    continue
  }

  if (!fs.existsSync(path.join(dir, 'node_modules'))) {
    console.log(`  ${t.name}: installing…`)
    const i = await run('npm', ['install', '--no-audit', '--no-fund'], dir)
    if (!i.ok) {
      recordFailure(t, 'install failed', i.out.slice(-600))
      continue
    }
  }

  const next = installedNextVersion(dir)
  let buildMs = null
  if (!skipBuild) {
    console.log(`  ${t.name}: building…`)
    const started = Date.now()
    const b = await run('npm', ['run', t.build || 'build'], dir)
    buildMs = Date.now() - started
    if (!b.ok) {
      const why = b.timedOut ? `build timed out after ${(buildMs / 1000).toFixed(0)}s` : 'build failed'
      recordFailure({ ...t, next, buildMs }, why, b.out.slice(-800))
      continue
    }
  }

  const port = await allocatePort()
  console.log(`  ${t.name}: serving on ${port}…`)
  const bootStart = Date.now()
  const server = startServer('npm', ['start'], {
    cwd: dir,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
    shell: true,
  })
  const base = `http://localhost:${port}`
  try {
    const up = await waitReady(base + '/en')
    const bootMs = Date.now() - bootStart
    if (!up) {
      recordFailure({ ...t, next }, 'server did not start')
      continue
    }

    // Server-side first: the chunk fetch must be cold for the proxy.
    const s = await measureServer(base, port)
    const m = await measure(base)
    results.push({ ...t, next, ...m, server: s, buildMs, bootMs })
    console.log(
      `- ${t.name}: first ${(m.first.total / 1024).toFixed(1)}KB, ` +
        `switch ${(m.localeSwitch.total / 1024).toFixed(1)}KB, ` +
        `script ${m.client.scriptMs.toFixed(0)}ms, ` +
        `chunk ${s.chunkCold == null ? '—' : s.chunkCold.toFixed(0) + '/' + s.chunkWarm.toFixed(0) + 'ms'}, ` +
        `rss ${s.rss == null ? '—' : (s.rss / 1048576).toFixed(0) + 'MB'}`
    )
  } catch (e) {
    recordFailure({ ...t, next }, `measure failed: ${e.message}`, e.stack)
  } finally {
    await server.stop()
  }
}

const kb = (n) => (n / 1024).toFixed(1)
const col = (s, w = 11) => String(s).padStart(w)
const baselineName = (r) => r.baseline || 'baseline'
const sameEnvironment = (a, b) => a.bundler === b.bundler && a.next === b.next
const baselineOf = (r) =>
  results.find((b) => b.name === baselineName(r) && !b.skipped && sameEnvironment(b, r))
const isFloor = (r) => r.name === baselineName(r)

console.log('\n' + '='.repeat(92))
console.log(
  'library'.padEnd(15) +
    col('first') +
    col('i18n cost') +
    col('JS') +
    col('doc') +
    col('switch') +
    col('lazy') +
    col('build')
)
console.log('-'.repeat(92))
for (const r of results) {
  if (r.skipped) {
    console.log(r.name.padEnd(15) + col('SKIPPED: ' + r.skipped, 30))
    continue
  }
  const baseline = baselineOf(r)
  const overhead = baseline && !isFloor(r) ? kb(r.first.total - baseline.first.total) : '—'
  console.log(
    r.name.padEnd(15) +
      col(kb(r.first.total)) +
      col(overhead) +
      col(kb(r.first.js)) +
      col(kb(r.first.doc)) +
      col(kb(r.localeSwitch.total)) +
      col(kb(r.lazy.total)) +
      col(r.buildMs == null ? '—' : (r.buildMs / 1000).toFixed(0) + 's')
  )
}
console.log('='.repeat(92))
console.log('KB transferred (gzip). first = cold /en. i18n cost = first - its same-bundler baseline.')
console.log('doc = HTML + RSC payload (where runtime catalogs ride). switch = /nl, warm cache.')

if (results.some((r) => !r.skipped && !isFloor(r) && baselineOf(r))) {
  console.log('\ni18n overhead as a share of the app:')
  for (const r of results) {
    if (r.skipped || isFloor(r)) continue
    const baseline = baselineOf(r)
    if (!baseline) continue
    const over = r.first.total - baseline.first.total
    console.log(
      `  ${r.name.padEnd(14)} +${kb(over)}KB  (${((over / baseline.first.total) * 100).toFixed(1)}% on top of a no-i18n build)`
    )
  }
}

// ---- runtime cost: server work and browser work ---------------------------
const ms = (v) => (v == null ? '—' : v.toFixed(0))
const mb = (v, dp = 0) => (v == null ? '—' : (v / 1048576).toFixed(dp))

console.log('\n' + '='.repeat(92))
console.log(
  'library'.padEnd(15) +
    col('boot') +
    col('chunk cold') +
    col('chunk warm') +
    col('page') +
    col('server RSS') +
    col('script') +
    col('JS heap')
)
console.log('-'.repeat(92))
for (const r of results) {
  if (r.skipped) continue
  const s = r.server || {}
  console.log(
    r.name.padEnd(15) +
      col(ms(r.bootMs) + 'ms') +
      col(ms(s.chunkCold) + 'ms') +
      col(ms(s.chunkWarm) + 'ms') +
      col(ms(s.pageWarm) + 'ms') +
      col(mb(s.rss) + 'MB') +
      col(ms(r.client?.scriptMs) + 'ms') +
      col(mb(r.client?.heap, 2) + 'MB')
  )
}
console.log('='.repeat(92))
console.log('boot = spawn to first response. chunk cold/warm = same asset, first vs second fetch')
console.log('(next-dialect rewrites on the cold one). script = JS executed on first load.')

fs.writeFileSync(
  out,
  JSON.stringify({ measuredAt: new Date().toISOString(), results }, null, 2)
)
console.log(`\nwrote ${path.relative(path.join(root, '..'), out)}`)
