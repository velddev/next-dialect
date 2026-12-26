const { usesDialect, digest, compilationKey, compileForTests } = require('./compile.cjs')

function loadTransformer([file, config]) {
  const loaded = require(file)
  const transformer = loaded.__esModule && loaded.default ? loaded.default : loaded
  return transformer.createTransformer ? transformer.createTransformer(config) : transformer
}

function cacheKeyWithoutTransformer(source, file, optionsOrConfigString, jest26Options) {
  const { configString, instrument, supportsStaticESM, supportsDynamicImport } =
    typeof optionsOrConfigString === 'string'
      ? { ...jest26Options, configString: optionsOrConfigString }
      : optionsOrConfigString
  return digest([source, file, configString, instrument, supportsStaticESM, supportsDynamicImport, process.env.NODE_ENV])
}

function createTransformer({ transformer = [], settings }) {
  const [, transformerConfig = {}] = transformer
  const next = transformer.length ? loadTransformer([transformer[0], transformerConfig]) : { process: (code) => ({ code }) }
  const optionsForNext = (options) =>
    options.map((option) => (option && option.transformerConfig ? { ...option, transformerConfig } : option))
  const compiled = (source, file) => (usesDialect(source, file) ? compileForTests(source, file, settings).code : source)

  return {
    canInstrument: next.canInstrument,
    getCacheKey(source, file, ...options) {
      const key = next.getCacheKey
        ? next.getCacheKey(source, file, ...optionsForNext(options))
        : cacheKeyWithoutTransformer(source, file, ...options)
      return usesDialect(source, file) ? digest([key, compilationKey(settings)]) : key
    },
    process: (source, file, ...options) => next.process(compiled(source, file), file, ...optionsForNext(options)),
    ...(next.processAsync && {
      processAsync: async (source, file, ...options) =>
        next.processAsync(compiled(source, file), file, ...optionsForNext(options)),
    }),
  }
}

module.exports = { createTransformer }
