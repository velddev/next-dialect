const { createRequire } = require('node:module')
const path = require('node:path')
const { exports: ENTRIES } = require('../../package.json')
const { catalogFiles } = require('../compiler/transform.cjs')
const { usesDialect, compileForTests } = require('./compile.cjs')
const { loadSettings } = require('./settings.cjs')

const PACKAGE_ROOT = path.resolve(__dirname, '../..')
const JEST_DEFAULT_TRANSFORM = { '\\.[jt]sx?$': 'babel-jest' }
const JEST_DEFAULT_IGNORED = ['/node_modules/', '\\.pnp\\.[^\\/]+$']

const escapeRegExp = (text) => text.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&')
const PACKAGE_SOURCE = escapeRegExp(path.join(PACKAGE_ROOT, 'src') + path.sep)

const entryFiles = Object.fromEntries(
  Object.entries(ENTRIES).map(([entry, target]) => [
    `^next-dialect${escapeRegExp(entry.slice(1))}$`,
    path.join(PACKAGE_ROOT, target.default),
  ])
)

function resolveTransformer(name, rootDir) {
  const root = path.join(rootDir, 'package.json')
  try {
    return createRequire(root).resolve(name.replace('<rootDir>', rootDir))
  } catch (error) {
    if (name !== 'babel-jest') throw error
    return ['jest', '@jest/core', 'jest-config', name].reduce(
      (parent, dependency) => createRequire(parent).resolve(dependency),
      root
    )
  }
}

function dialectJest(config = {}, options = {}) {
  return async (...args) => {
    const jestConfig = await (typeof config === 'function' ? config(...args) : config)
    const settings = await loadSettings(path.resolve(options.dir || '.'))
    const rootDir = path.resolve(jestConfig.rootDir || '.')
    const compileFirst = ([pattern, transformer]) => {
      const [name, transformerConfig] = [transformer].flat()
      const wrapped = [resolveTransformer(name, rootDir), transformerConfig]
      return [pattern, [require.resolve('./jest-transformer.cjs'), { transformer: wrapped, settings }]]
    }
    const transform = Object.fromEntries(Object.entries(jestConfig.transform || JEST_DEFAULT_TRANSFORM).map(compileFirst))
    transform['^.+\\.[cm]?js$'] ??= [require.resolve('./jest-transformer.cjs'), { settings }]
    const wrapProject = (project) => (typeof project === 'string' ? project : dialectJest(project, options)())
    return {
      ...jestConfig,
      ...(jestConfig.projects && { projects: await Promise.all(jestConfig.projects.map(wrapProject)) }),
      moduleNameMapper: { ...jestConfig.moduleNameMapper, ...entryFiles },
      transform: {
        [`^${PACKAGE_SOURCE}.+\\.[cm]?js$`]: require.resolve('./jest-package-transformer.cjs'),
        ...transform,
      },
      transformIgnorePatterns: (jestConfig.transformIgnorePatterns || JEST_DEFAULT_IGNORED).map(
        (pattern) => `^(?!${PACKAGE_SOURCE}).*?(?:${pattern})`
      ),
    }
  }
}

function dialectVitest({ dir } = {}) {
  let settings
  let watch
  const watchesRequire = (source) => watch && /\brequire\s*\(/.test(source)
  return {
    name: 'next-dialect',
    enforce: 'pre',
    async configResolved({ root }) {
      settings = await loadSettings(path.resolve(dir || root))
    },
    configureVitest({ project, defineCacheKeyGenerator, experimental_defineCacheKeyGenerator }) {
      watch = project.config.watch
      project.provide('next-dialect', settings)
      project.config.setupFiles.unshift(require.resolve('./vitest-setup.js'))
      const defineCacheKey = defineCacheKeyGenerator || experimental_defineCacheKeyGenerator
      defineCacheKey?.(({ id, sourceCode }) => {
        if (usesDialect(sourceCode, id.split('?')[0]) || watchesRequire(sourceCode)) return false
      })
    },
    transform(source, id) {
      const [file] = id.split('?')
      if (file.includes('/node_modules/')) return
      const compile = usesDialect(source, file)
      if (!compile && !watchesRequire(source)) return
      for (const catalog of catalogFiles(settings)) this.addWatchFile(catalog)
      if (compile) return compileForTests(source, file, settings)
    },
  }
}

module.exports = { dialectJest, dialectVitest }
