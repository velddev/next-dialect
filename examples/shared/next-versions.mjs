import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runSteps } from './steps.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const apps = {
  app: ['build', 'build:ssr', 'build:standalone'],
  'next16-url': ['build'],
  'static-export': ['build', 'build:prefixed'],
}
const cache = path.join(root, 'node_modules/.cache/npm')
process.env.npm_config_cache = cache
process.env.NEXT_TELEMETRY_DISABLED = '1'

function matrix() {
  const { peerDependencies } = JSON.parse(readFileSync(path.join(root, 'packages/next-dialect/package.json'), 'utf8'))
  const range = /^>=(16\.(\d+)\.0) <17$/.exec(peerDependencies.next)
  assert.ok(range, `Unexpected Next peer range: ${peerDependencies.next}`)
  const [, minimum, minimumMinor] = range
  const metadata = JSON.parse(execFileSync('npm', ['view', 'next', 'versions', 'dist-tags', '--json'], { encoding: 'utf8' }))
  assert.ok(metadata.versions.includes(minimum))
  const latest = new Map()
  for (const version of metadata.versions) {
    const match = /^16\.(\d+)\.(\d+)$/.exec(version)
    if (!match) continue
    const minor = Number(match[1])
    if (minor < Number(minimumMinor)) continue
    if (!latest.has(minor) || Number(match[2]) > Number(latest.get(minor).split('.')[2])) latest.set(minor, version)
  }
  const stable = new Set([minimum, ...latest.values()])
  const canary = metadata['dist-tags'].canary
  assert.match(canary, /^\d+\.\d+\.\d+-canary\.\d+$/)
  return [...Array.from(stable, version => ({ version, canary: false })), { version: canary, canary: true }]
}

function prepare(dir, version) {
  const files = execFileSync('git', ['ls-files', '-z', 'examples', 'packages/next-dialect', 'package-lock.json'], {
    cwd: root, encoding: 'utf8',
  })
  for (const file of files.split('\0').filter(Boolean)) {
    const target = path.join(dir, file)
    mkdirSync(path.dirname(target), { recursive: true })
    copyFileSync(path.join(root, file), target)
  }

  const read = file => JSON.parse(readFileSync(path.join(dir, file), 'utf8'))
  const write = (file, data) => writeFileSync(path.join(dir, file), JSON.stringify(data))
  const lock = read('package-lock.json')
  const locked = lock.packages
  for (const [name, pkg] of Object.entries(locked)) {
    if (pkg.link) delete locked[name]
  }
  delete locked[''].workspaces
  write('package-lock.json', lock)
  const dependencies = {}
  for (const name of ['typescript', '@types/node', '@types/react', '@types/react-dom']) {
    dependencies[name] = locked['node_modules/' + name].version
  }
  for (const [app, builds] of Object.entries(apps)) {
    const file = 'examples/' + app + '/package.json'
    const pkg = read(file)
    pkg.dependencies.next = version
    Object.assign(dependencies, pkg.dependencies, pkg.devDependencies)
    for (const build of builds) {
      pkg.scripts[build] = pkg.scripts[build]
        .replace('cross-env ', 'node ../../node_modules/cross-env/' + locked['node_modules/cross-env'].bin['cross-env'] + ' ')
        .replace('next build', 'node ../../node_modules/next/dist/bin/next build')
    }
    write(file, pkg)
  }
  dependencies['next-dialect'] = 'file:packages/next-dialect'
  write('package.json', { private: true, dependencies })
  execFileSync('npm', ['install', '--include=optional', '--install-links', '--no-bin-links', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: dir, stdio: 'inherit',
  })
  assert.equal(read('node_modules/next/package.json').version, version)
}

async function check(version, bundler) {
  assert.match(version, /^\d+\.\d+\.\d+(-canary\.\d+)?$/)
  assert.ok(['turbopack', 'webpack'].includes(bundler))
  const scratch = path.join(root, 'dist')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(path.join(scratch, 'next-'))
  const cwd = process.cwd()
  try {
    console.log(`Next ${version} ${bundler} all examples: prepare scratch copy and install dependencies`)
    prepare(dir, version)
    for (const [app, builds] of Object.entries(apps)) {
      process.chdir(path.join(dir, 'examples', app))
      const label = `Next ${version} ${bundler} ${app}`
      let result = 0
      for (const script of [...builds, 'test:http']) {
        if (app === 'app' && script === 'build:ssr' && /^16\.[1-3]\./.test(version)) {
          console.log(label, 'using proxy.js for Next versions without multi-part proxy extension support')
          renameSync('proxy.ssr.jsx', 'proxy.js')
        }
        const step = script === 'test:http' ? script : script + ' -- --' + bundler
        console.log(label, step)
        result = await runSteps([step])
        if (result) break
      }
      console.log(label, result ? 'FAIL' : 'PASS')
      if (result) process.exitCode = 1
    }
  } finally {
    process.chdir(cwd)
    rmSync(dir, { recursive: true, force: true })
  }
}

const [version, bundler] = process.argv.slice(2)
if (version === '--matrix') console.log(JSON.stringify(matrix()))
else await check(version, bundler)
