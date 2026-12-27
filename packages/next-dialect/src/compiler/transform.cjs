// The next-dialect transform, shared by both compiler front-ends
// (src/babel-plugin.cjs and src/loader.cjs). Nothing here is Next-specific
// beyond the [locale] segment convention.
//
// Client production bundles — call sites compile to sentinel tokens that the
// proxy (or the url-mode build step) resolves per locale:
//   static message           -> "key"                (bare literal)
//   simple {arg} message     -> __fmt("key", params)
//   ICU (plural/select/...)  -> __icu("key", params, "@locale")
//   t.rich(...)              -> __icuRich(..., params, "@locale")  -> React nodes
//   t(`status.${s}`)         -> object literal bounded by the static prefix
//   t.dynamic(expr)          -> object literal of the whole catalog (opt-in)
//   t.locale                 -> "@locale" (a constant per locale)
//   t(unboundedExpr)         -> compile error
//
// Server layer — entries under [locale] are wrapped so the request locale is
// bound before render; t stays a runtime lookup there, so server-rendered
// HTML always contains real strings (required for streaming, ISR and
// force-dynamic).
const path = require('node:path')
const { assertNoSentinel, loadLocale, localeFile, catalogVersion } = require('./catalog.cjs')
const { analyze } = require('./icu.cjs')
const { TOK, TOKEN_CHAR, LOCALE_KEY, LOCALE_TOK } = require('./tokens.cjs')
const createTranslatorRefs = require('./translator-refs.cjs')
const checkStaticParams = require('./static-params.cjs')

const PKG = 'next-dialect'

function settingsFromEnv() {
  return {
    messages: process.env.DIALECT_MESSAGES || path.resolve(process.cwd(), 'messages'),
    messagesPattern: process.env.DIALECT_MESSAGES_PATTERN,
    locales: (process.env.DIALECT_LOCALES || '').split(',').filter(Boolean),
    defaultLocale: process.env.DIALECT_DEFAULT || 'en',
    localeParam: process.env.DIALECT_PARAM || 'locale',
  }
}

const catalogLocales = ({ defaultLocale, locales }) => [...new Set([defaultLocale, ...locales])]

function catalogFiles(settings = settingsFromEnv()) {
  return catalogLocales(settings).map((locale) => localeFile(settings.messages, locale, settings.messagesPattern))
}

const catalogCaches = new Map()
function catalogsForVersion(settings) {
  const id = JSON.stringify(settings)
  const cached = catalogCaches.get(id)
  if (process.env.NODE_ENV === 'production' && cached) return cached
  const version = catalogVersion(catalogFiles(settings))
  if (cached && cached.version === version) return cached
  const fresh = { version }
  catalogCaches.set(id, fresh)
  return fresh
}

function getCatalog(settings) {
  const cache = catalogsForVersion(settings)
  if (!cache.defaultCatalog) {
    const { messages, messagesPattern, defaultLocale } = settings
    cache.defaultCatalog = assertNoSentinel(loadLocale(messages, defaultLocale, messagesPattern), defaultLocale)
  }
  return cache.defaultCatalog
}

function getLocaleCatalogs(settings) {
  const cache = catalogsForVersion(settings)
  if (!cache.localeCatalogs) {
    const { messages, messagesPattern, defaultLocale } = settings
    cache.localeCatalogs = catalogLocales(settings)
      .filter((locale) => locale !== defaultLocale)
      .map((locale) => assertNoSentinel(loadLocale(messages, locale, messagesPattern), locale))
  }
  return cache.localeCatalogs
}

const messageKind = (message) => (/[{<]/.test(message) ? analyze(message).kind : 'static')

function kindInAnyLocale(key, defaultCatalog, settings) {
  let kind = messageKind(defaultCatalog[key])
  for (const catalog of getLocaleCatalogs(settings)) {
    if (kind === 'icu') break
    if (!Object.hasOwn(catalog, key)) continue
    const other = messageKind(catalog[key])
    if (other !== 'static') kind = other
  }
  return kind
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const SEGMENT_ENTRIES = 'layout|page|template'
const METADATA_ENTRIES = SEGMENT_ENTRIES + '|not-found|forbidden|unauthorized'
const METADATA_EXPORTS = ['generateMetadata', 'generateViewport']
const REPLACEABLE_METADATA_EXPORTS = [...METADATA_EXPORTS, 'metadata']

// Entries under the [locale] segment must be wrapped even when they never
// import `t` themselves — they are where the request locale gets bound.
function segmentEntryRe(param, entries = SEGMENT_ENTRIES) {
  return new RegExp(
    '/app/(?:.*/)?\\[' +
      escapeRe(param) +
      '\\](?:/.*)?/(' +
      entries +
      ')(?:\\.[a-z0-9]+)?\\.[jt]sx?$'
  )
}

function segmentId(file, param) {
  const segment = file.indexOf('/[' + param + ']')
  return file.slice(file.lastIndexOf('/app/', segment) + '/app/'.length).replace(/\.[cm]?[jt]sx?$/, '')
}

function isSegmentEntry(filename, { localeParam } = settingsFromEnv()) {
  return segmentEntryRe(localeParam).test((filename || '').split('\\').join('/'))
}

function exportsSegmentMetadata(source, filename, { localeParam } = settingsFromEnv()) {
  return (
    METADATA_EXPORTS.some((name) => source.includes(name)) &&
    segmentEntryRe(localeParam, METADATA_ENTRIES).test((filename || '').split('\\').join('/'))
  )
}

function mayNeedTransform(source, filename, settings) {
  return source.includes(PKG) || isSegmentEntry(filename, settings) || exportsSegmentMetadata(source, filename, settings)
}

const isClientModule = (programPath) => programPath.node.directives.some((d) => d.value.value === 'use client')

function takeExports(t, programPath, taking) {
  const taken = []
  for (const statement of programPath.get('body')) {
    if (!statement.isExportNamedDeclaration() || statement.node.exportKind === 'type') continue
    const { declaration, specifiers, source } = statement.node
    if (t.isFunctionDeclaration(declaration) || t.isVariableDeclaration(declaration)) {
      const names = Object.keys(t.getBindingIdentifiers(declaration, false, true))
      const selected = names.filter((name) => taking.includes(name))
      if (!selected.length) continue
      const others = names.filter((name) => !selected.includes(name))
      const exportOf = (name) => t.exportSpecifier(t.identifier(name), t.identifier(name))
      taken.push(...selected.map((name) => ({ exported: name, local: t.identifier(name) })))
      statement.replaceWithMultiple([
        declaration,
        ...(others.length ? [t.exportNamedDeclaration(null, others.map(exportOf))] : []),
      ])
      continue
    }
    const matches = (s) =>
      t.isExportSpecifier(s) && s.exportKind !== 'type' && taking.includes(s.exported.name ?? s.exported.value)
    const selected = specifiers.filter(matches)
    if (!selected.length) continue
    const imported = []
    for (const { local, exported } of selected) {
      const name = exported.name ?? exported.value
      const id = source ? programPath.scope.generateUidIdentifier(name) : local
      if (source) imported.push(t.importSpecifier(id, local))
      taken.push({ exported: name, local: id })
    }
    const kept = specifiers.filter((s) => !matches(s))
    statement.replaceWithMultiple([
      ...(imported.length ? [t.importDeclaration(imported, t.cloneNode(source))] : []),
      ...(kept.length ? [t.exportNamedDeclaration(null, kept, source)] : []),
    ])
  }
  return taken
}

const isLocaleSegmentRoot = (file, param) => segmentId(file, param).split('/').at(-2) === `[${param}]`

module.exports = createDialectTransform
module.exports.isSegmentEntry = isSegmentEntry
module.exports.isServerEntry = (file, settings) =>
  segmentEntryRe(settings.localeParam, METADATA_ENTRIES).test(file.split('\\').join('/'))
module.exports.segmentId = segmentId
module.exports.catalogFiles = catalogFiles
module.exports.catalogStamp = (settings) => catalogVersion(catalogFiles(settings))
module.exports.settingsFromEnv = settingsFromEnv
module.exports.mayNeedTransform = mayNeedTransform

function createDialectTransform(api, options = {}) {
  const { types: t } = api
  const settings = options.settings || settingsFromEnv()
  const isServer =
    options.isServer !== undefined
      ? options.isServer
      : typeof api.caller === 'function'
        ? api.caller((c) => !!(c && c.isServer))
        : false
  const isProduction =
    options.isProduction !== undefined
      ? options.isProduction
      : process.env.NODE_ENV === 'production'

  // ---- server layer: bind the locale on every [locale] segment entry ----
  if (isServer) {
    return {
      name: 'next-dialect',
      visitor: {
        Program: {
          exit(programPath, state) {
            const file = (state.filename || options.filename || '').split('\\').join('/')
            // Segments render independently (a page can execute before its
            // layout), so every segment entry binds the locale itself; only
            // the layout mounts the client provider.
            const m = segmentEntryRe(settings.localeParam, METADATA_ENTRIES).exec(file)
            if (!m || programPath.node.__dialectWrapped) return
            const isClient = isClientModule(programPath)
            if (m[1] === 'template' && isClient) return
            programPath.node.__dialectWrapped = true
            const isLayout = m[1] === 'layout'
            const isPage = m[1] === 'page'
            const param = settings.localeParam

            const ns = programPath.scope.generateUidIdentifier('dialect')
            const member = (name) => t.memberExpression(t.cloneNode(ns), t.identifier(name))
            const provider = programPath.scope.generateUidIdentifier('DialectProvider')
            const importProvider = () =>
              programPath.unshiftContainer(
                'body',
                t.importDeclaration([t.importDefaultSpecifier(t.cloneNode(provider))], t.stringLiteral(PKG + '/provider'))
              )
            const importInternal = () =>
              programPath.unshiftContainer(
                'body',
                t.importDeclaration([t.importNamespaceSpecifier(t.cloneNode(ns))], t.stringLiteral(PKG + '/internal'))
              )

            const mayReexportMetadata = programPath.get('body').some((p) => p.isExportAllDeclaration() && p.node.exportKind !== 'type' && !p.node.exported)
            const taken = takeExports(t, programPath, isLayout || isPage ? REPLACEABLE_METADATA_EXPORTS : METADATA_EXPORTS)
            const metadataExports = taken.map(({ exported, local }) =>
              exported === 'metadata'
                ? { exported: 'generateMetadata', local: t.arrowFunctionExpression([], local) }
                : { exported, local }
            )
            const bindsInMetadata = metadataExports.some(({ exported }) => exported === 'generateMetadata')
            if ((isLayout || isPage) && !isClient && !bindsInMetadata && !mayReexportMetadata) {
              const empty = t.arrowFunctionExpression([], t.objectExpression([]))
              metadataExports.push({ exported: 'generateMetadata', local: empty })
            }
            for (const { exported, local } of metadataExports) {
              const bound = programPath.scope.generateUidIdentifier('bound_' + exported)
              programPath.pushContainer('body', [
                t.variableDeclaration('const', [
                  t.variableDeclarator(
                    bound,
                    t.callExpression(member(isPage ? 'bindPageMetadata' : 'bindMetadata'), [t.cloneNode(local), t.stringLiteral(param)])
                  ),
                ]),
                t.exportNamedDeclaration(null, [t.exportSpecifier(t.cloneNode(bound), t.identifier(exported))]),
              ])
            }

            const segment = SEGMENT_ENTRIES.split('|').includes(m[1])
            const exportPath = segment && programPath.get('body').find(
              (p) => p.isExportDefaultDeclaration() && !t.isTSInterfaceDeclaration(p.node.declaration)
            )
            let orig
            if (exportPath) {
              const decl = exportPath.node.declaration
              const expr = t.isFunctionDeclaration(decl) || t.isClassDeclaration(decl) ? t.toExpression(decl) : decl
              orig = programPath.scope.generateUidIdentifier('DialectOrigEntry')
              exportPath.replaceWith(t.variableDeclaration('const', [t.variableDeclarator(orig, expr)]))
            } else if (segment) {
              orig = takeExports(t, programPath, ['default'])[0]?.local
            }
            if (!orig) {
              if (metadataExports.length) importInternal()
              return
            }

            const entryIdentifier = (name) =>
              programPath.scope.hasBinding(name) ? programPath.scope.generateUidIdentifier(name) : t.identifier(name)
            const props = entryIdentifier('props')
            const p = entryIdentifier('__dialect_params')
            const loc = entryIdentifier('__dialect_locale')
            const localeParam = () => t.memberExpression(t.cloneNode(p), t.stringLiteral(param), true)

            const wrapper = t.exportDefaultDeclaration(
              t.functionDeclaration(
                entryIdentifier('DialectLocaleEntry'),
                [props],
                t.blockStatement([
                  ...(m[1] === 'template'
                    ? [
                        t.variableDeclaration('const', [
                          t.variableDeclarator(loc, t.awaitExpression(t.callExpression(member('boundLocale'), []))),
                        ]),
                      ]
                    : [
                        // await tolerates both a promise and a plain params object
                        t.variableDeclaration('const', [
                          t.variableDeclarator(
                            p,
                            t.awaitExpression(
                              t.memberExpression(t.cloneNode(props), t.identifier('params'))
                            )
                          ),
                        ]),
                        t.variableDeclaration('const', [
                          t.variableDeclarator(
                            loc,
                            t.callExpression(member(isPage ? 'bindPage' : 'bind'), [
                              t.logicalExpression(
                                '&&',
                                t.cloneNode(p),
                                localeParam()
                              ),
                              t.cloneNode(p),
                            ])
                          ),
                        ]),
                      ]),
                  t.expressionStatement(
                    t.callExpression(member('assets'), [
                      t.cloneNode(loc),
                      t.stringLiteral(segmentId(file, param)),
                    ])
                  ),
                  t.returnStatement(
                    isLayout
                      ? t.callExpression(member('el'), [
                          t.cloneNode(provider),
                          t.objectExpression([
                            t.objectProperty(t.identifier('locale'), t.cloneNode(loc)),
                            t.objectProperty(
                              t.identifier('messages'),
                              t.callExpression(member('dev'), [t.cloneNode(loc)])
                            ),
                            t.objectProperty(
                              t.identifier('base'),
                              t.callExpression(member('base'), [t.cloneNode(loc)])
                            ),
                            t.objectProperty(
                              t.identifier('notFoundDigest'),
                              t.callExpression(member('notFoundDigest'), [localeParam(), t.cloneNode(loc)])
                            ),
                          ]),
                          t.callExpression(member('el'), [
                            t.cloneNode(orig),
                            t.callExpression(member('withBoundLocale'), [
                              t.cloneNode(props),
                              t.cloneNode(p),
                              t.stringLiteral(param),
                              t.cloneNode(loc),
                            ]),
                          ]),
                        ])
                      : t.callExpression(member('el'), [t.cloneNode(orig), t.cloneNode(props)])
                  ),
                ]),
                false,
                true // async
              )
            )

            programPath.pushContainer('body', wrapper)
            if (isLocaleSegmentRoot(file, param)) {
              const [generate] = takeExports(t, programPath, ['generateStaticParams'])
              if (generate) checkStaticParams(t, programPath, ns, param, generate.local)
            }
            if (isLayout) importProvider()
            importInternal()
          },
        },
      },
    }
  }

  // ---- client layer: call-site compilation -----------------------------
  const translatorRefs = createTranslatorRefs(t)

  function isTImport(name, scope) {
    const b = scope.getBinding(name)
    return (
      !!b &&
      b.path.isImportSpecifier() &&
      translatorRefs.isTranslatorName(b.path.node.imported) &&
      b.path.parentPath.node.source.value === PKG
    )
  }

  function ensureImport(callPath, state, exported, localName, source) {
    state.__dialectImports = state.__dialectImports || {}
    if (!state.__dialectImports[exported]) {
      const program = callPath.findParent((pp) => pp.isProgram())
      if (program.scope.hasReference(localName) || program.scope.hasGlobal(localName)) {
        localName = program.scope.generateUid(localName)
      }
      program.unshiftContainer(
        'body',
        t.importDeclaration(
          [t.importSpecifier(t.identifier(localName), t.identifier(exported))],
          t.stringLiteral(source)
        )
      )
      state.__dialectImports[exported] = localName
    }
    return t.identifier(state.__dialectImports[exported])
  }

  function messageToken(callPath, key) {
    if (key === LOCALE_KEY || key.includes(TOKEN_CHAR)) {
      throw callPath.buildCodeFrameError(
        `[next-dialect] Reserved message key ${JSON.stringify(key)}. Rename it to avoid "@locale" and the U+0001 sentinel.`
      )
    }
    return t.stringLiteral(TOK(key))
  }

  function tokenObject(callPath, entries, prefixLen, suffixLen) {
    return t.objectExpression([
      t.objectProperty(t.identifier('__proto__'), t.nullLiteral()),
      ...entries.map((key) => {
        const name = key.slice(prefixLen, suffixLen ? key.length - suffixLen : undefined)
        return t.objectProperty(t.stringLiteral(name), messageToken(callPath, key), name === '__proto__')
      }),
    ])
  }

  function lookupOrKey(callPath, state, table, name, ...affixes) {
    const lookup = ensureImport(callPath, state, '__lookup', '__dialect_lookup', PKG + '/format')
    const missingKeyParts = affixes[1] ? affixes : affixes.slice(0, 1)
    return t.callExpression(lookup, [table, name, ...missingKeyParts.map((part) => t.stringLiteral(part))])
  }

  function formatDynamic(icu, lookup, params) {
    return t.callExpression(icu, [lookup, params, t.stringLiteral(LOCALE_TOK)])
  }

  function literalString(node) {
    if (t.isStringLiteral(node)) return node.value
    if (t.isTemplateLiteral(node) && !node.expressions.length) return node.quasis[0].value.cooked
  }

  function dynamicPrefix(argument) {
    let value = translatorRefs.uncast(argument)
    if (value.isIdentifier()) {
      const binding = value.scope.getBinding(value.node.name)
      if (
        binding?.kind === 'const' && binding.constant &&
        binding.path.isVariableDeclarator() && t.isIdentifier(binding.path.node.id)
      ) {
        value = translatorRefs.uncast(binding.path.get('init'))
      }
    }
    const prefix = literalString(value.node)
    if (prefix === undefined) {
      throw argument.buildCodeFrameError(
        '[next-dialect] t.dynamic needs a string literal, a template without expressions, or a same-file const holding one of those as its prefix. Omit the prefix to inline the whole catalog on purpose.'
      )
    }
    return prefix
  }

  function replaceExpression(path, replacement) {
    replacement.loc = path.node.loc
    path.replaceWith(replacement)
  }

  function deferConstantFolding(path, expr) {
    if (!t.isStringLiteral(expr)) return expr
    while (
      path.parentPath.isTemplateLiteral() ||
      (path.parentPath.isConditionalExpression() && path.key !== 'test')
    ) {
      path = path.parentPath
    }
    if (path.parentPath.isJSXExpressionContainer()) return expr
    return t.callExpression(t.memberExpression(expr, t.identifier('slice')), [])
  }

  // Resolves the key argument to { expr, kinds } or throws with guidance.
  function resolveKey(callPath, state, keyPath, catalog, calleeLabel) {
    const keyArg = keyPath.node
    const assertKnown = (path, key) => {
      if (Object.hasOwn(catalog, key)) return
      throw path.buildCodeFrameError(
        `[next-dialect] Unknown message key "${key}" (checked the default-locale catalog with fallbacks resolved). Add it to the catalog or fix the key.`
      )
    }

    const key = literalString(keyArg)
    if (key !== undefined) {
      assertKnown(callPath, key)
      return { expr: messageToken(callPath, key), kinds: [kindInAnyLocale(key, catalog, settings)] }
    }

    if (t.isTemplateLiteral(keyArg)) {
      if (keyArg.expressions.length !== 1) {
        throw callPath.buildCodeFrameError(
          '[next-dialect] Template keys support exactly one ${...} segment.'
        )
      }
      const pre = keyArg.quasis[0].value.cooked
      const post = keyArg.quasis[1].value.cooked
      if (!pre) {
        throw callPath.buildCodeFrameError(
          '[next-dialect] Template keys need a static prefix (e.g. t(`status.${x}`)) so the compiler can bound the key space.'
        )
      }
      const entries = Object.keys(catalog).filter(
        (k) => k.startsWith(pre) && k.endsWith(post) && k.length >= pre.length + post.length
      )
      if (entries.length === 0) {
        throw callPath.buildCodeFrameError(
          `[next-dialect] No message keys match the pattern "${pre}*${post}".`
        )
      }
      return {
        expr: lookupOrKey(
          callPath,
          state,
          tokenObject(callPath, entries, pre.length, post.length),
          keyArg.expressions[0],
          pre,
          post
        ),
        kinds: entries.map((k) => kindInAnyLocale(k, catalog, settings)),
      }
    }

    const passedKeys = t.isIdentifier(keyArg) && translatorRefs.literalArguments(keyPath)
    if (passedKeys) {
      for (const arg of passedKeys) assertKnown(arg, arg.node.value)
      const entries = [...new Set(passedKeys.map((arg) => arg.node.value))]
      return {
        expr: t.memberExpression(tokenObject(callPath, entries, 0, 0), keyArg, true),
        kinds: entries.map((k) => kindInAnyLocale(k, catalog, settings)),
      }
    }

    throw callPath.buildCodeFrameError(
      `[next-dialect] ${calleeLabel} needs a statically bounded key: a string literal, or a template literal with a static prefix (e.g. t(\`status.\${x}\`)). For a genuinely unbounded key use t.dynamic(key), which inlines the catalog into this chunk on purpose.`
    )
  }

  return {
    name: 'next-dialect',
    visitor: {
      Program(programPath) {
        if (isProduction) translatorRefs.normalize(programPath)
      },

      // t.locale -> a constant per locale
      MemberExpression(mp) {
        if (!isProduction) return
        const n = mp.node
        if (n.computed || !t.isIdentifier(n.property, { name: 'locale' })) return
        if (!t.isIdentifier(n.object) || !isTImport(n.object.name, mp.scope)) return
        replaceExpression(mp, deferConstantFolding(mp, t.stringLiteral(LOCALE_TOK)))
      },

      TSExternalModuleReference(ref) {
        if (isProduction && ref.parent.importKind !== 'type') translatorRefs.checkModuleLoad(ref.get('expression'))
      },

      ImportExpression(ref) {
        if (isProduction) translatorRefs.checkModuleLoad(ref.get('source'))
      },

      'CallExpression|OptionalCallExpression'(callPath, state) {
        if (!isProduction) return
        const node = callPath.node
        const callee = node.callee
        if (
          t.isImport(callee) ||
          (t.isIdentifier(callee, { name: 'require' }) && !callPath.scope.getBinding('require'))
        ) {
          translatorRefs.checkModuleLoad(callPath.get('arguments.0'))
        }
        if (callPath.isOptionalCallExpression()) return

        let mode = null
        if (t.isIdentifier(callee)) {
          if (isTImport(callee.name, callPath.scope)) mode = 'plain'
        } else if (
          t.isMemberExpression(callee) &&
          !callee.computed &&
          t.isIdentifier(callee.object) &&
          t.isIdentifier(callee.property) &&
          isTImport(callee.object.name, callPath.scope)
        ) {
          if (callee.property.name === 'rich') mode = 'rich'
          else if (callee.property.name === 'dynamic') mode = 'dynamic'
        }
        if (!mode) return

        const catalog = state.__dialectCatalog || (state.__dialectCatalog = getCatalog(settings))
        const maxArgs = mode === 'dynamic' ? 3 : 2
        if (
          !node.arguments.length ||
          node.arguments.length > maxArgs ||
          node.arguments.some((arg) => t.isSpreadElement(arg))
        ) {
          throw callPath.buildCodeFrameError(
            `[next-dialect] ${mode === 'plain' ? 't' : 't.' + mode} expects a key and optional params${mode === 'dynamic' ? ' and prefix' : ''}. Pass arguments without spreads.`
          )
        }
        const keyPath = translatorRefs.uncast(callPath.get('arguments.0'))
        const paramsArg = node.arguments[1]
        const params = paramsArg || t.unaryExpression('void', t.numericLiteral(0))

        // t.rich: always routed through the rich evaluator, which returns
        // React children so tag callbacks can wrap them.
        if (mode === 'rich') {
          const { expr } = resolveKey(callPath, state, keyPath, catalog, 't.rich')
          const rich = ensureImport(callPath, state, '__icuRich', '__dialect_rich', PKG + '/rich')
          replaceExpression(
            callPath,
            t.callExpression(rich, [expr, params, t.stringLiteral(LOCALE_TOK)])
          )
          return
        }

        // t.dynamic: the documented escape hatch. Bounded by an optional
        // static prefix, otherwise the whole catalog lands in this chunk.
        if (mode === 'dynamic') {
          const prefix = node.arguments.length === 3 ? dynamicPrefix(callPath.get('arguments.2')) : ''
          const entries = Object.keys(catalog).filter((k) => k.startsWith(prefix))
          if (entries.length === 0) {
            throw callPath.buildCodeFrameError(
              `[next-dialect] t.dynamic: no message keys start with "${prefix}".`
            )
          }
          const bytes = entries.reduce((n, k) => n + k.length + String(catalog[k]).length + 6, 0)
          if (options.reportsInlinedCatalog !== false) {
            console.warn(
              `[next-dialect] t.dynamic(${prefix ? `…, "${prefix}"` : '…'}) inlines ${entries.length} messages (~${(
                bytes / 1024
              ).toFixed(1)}KB before compression) into ${
                (state.filename || '').split(/[\\/]/).pop() || 'this chunk'
              }.`
            )
          }
          // Keys stay full so callers pass the same key they would to t().
          const table = tokenObject(callPath, entries, 0, 0)
          const icu = ensureImport(callPath, state, '__icu', '__dialect_icu', PKG + '/format')
          replaceExpression(callPath, formatDynamic(icu, lookupOrKey(callPath, state, table, keyPath.node), params))
          return
        }

        // plain t(): emit the cheapest runtime the message kinds allow.
        const { expr, kinds } = resolveKey(callPath, state, keyPath, catalog, 't()')
        if (kinds.includes('icu')) {
          const icu = ensureImport(callPath, state, '__icu', '__dialect_icu', PKG + '/format')
          replaceExpression(
            callPath,
            t.callExpression(icu, [expr, params, t.stringLiteral(LOCALE_TOK)])
          )
        } else if (kinds.includes('params') && paramsArg) {
          const fmt = ensureImport(callPath, state, '__fmt', '__dialect_fmt', PKG + '/format')
          replaceExpression(callPath, t.callExpression(fmt, [expr, paramsArg]))
        } else {
          const value = deferConstantFolding(callPath, expr)
          const result = paramsArg
            ? t.memberExpression(t.arrayExpression([value, paramsArg]), t.numericLiteral(0), true)
            : value
          replaceExpression(callPath, result)
        }
      },
    },
  }
}
