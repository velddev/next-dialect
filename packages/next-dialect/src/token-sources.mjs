import fs from 'node:fs'
import path from 'node:path'

const SOURCE_FILE = /\.[cm]?[jt]sx?$/
const REPOSITORY_ROOT_FILES = ['.git', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']
const LITERAL = /'([^'\n]*)'|"([^"\n]*)"|`([^`$]*)`/g
const TEMPLATE_KEY = /`([^`$]+)\$\{[^}`]*\}([^`$]*)`/g

function sourceRoots(distDir) {
  const roots = []
  for (let dir = path.dirname(distDir); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) roots.push(dir)
    if (REPOSITORY_ROOT_FILES.some((name) => fs.existsSync(path.join(dir, name)))) return roots
    if (dir === path.dirname(dir)) return roots.slice(0, 1)
  }
}

function* sourceFiles(dir, distDir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.') && file !== distDir) yield* sourceFiles(file, distDir)
    } else if (entry.isFile() && SOURCE_FILE.test(entry.name)) yield file
  }
}

function namesKey(line, key) {
  if ([...line.matchAll(LITERAL)].some(([, single, double, template]) => (single ?? double ?? template) === key)) return true
  return [...line.matchAll(TEMPLATE_KEY)].some(([, prefix, suffix]) => key.startsWith(prefix) && key.endsWith(suffix))
}

const usesLocale = (line) => /\bt\.locale\b/.test(line)

export function createKeyLocator(distDir) {
  const contents = new Map()
  const dialectSources = (root) => {
    if (!contents.has(root)) {
      contents.set(
        root,
        [...sourceFiles(root, distDir)]
          .map((file) => ({ file, content: fs.readFileSync(file, 'utf8') }))
          .filter(({ content }) => /['"]next-dialect['"]/.test(content))
      )
    }
    return contents.get(root)
  }
  return function locateKey(key) {
    const matches = key === '@locale' ? usesLocale : (line) => namesKey(line, key)
    const roots = sourceRoots(distDir)
    for (const root of roots) {
      const found = dialectSources(root).flatMap(({ file, content }) =>
        content.split('\n').flatMap((line, i) => (matches(line) ? [`${path.relative(roots[0], file)}:${i + 1}`] : []))
      )
      if (found.length) return found
    }
    return []
  }
}
