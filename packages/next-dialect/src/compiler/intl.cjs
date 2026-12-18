const path = require('node:path')
const { analyze } = require('./icu.cjs')
const { RAW_TOK } = require('./tokens.cjs')

const PKG = 'next-dialect'
const OWN_SOURCE = PKG + '/intl'
const DEFAULT_SOURCES = ['next-intl', 'next-intl/server']
const HOOKS = new Set(['useTranslations', 'getTranslations'])
const METHODS = new Set(['rich', 'raw', 'has'])
const HOOK_MENTION_RE = /\b(?:useTranslations|getTranslations)\b/

const UNSUPPORTED_METHODS = {
  markup:
    't.markup returns strings built by tag callbacks; it has no compiled equivalent. Use t.rich, which returns React nodes.',
}

function intlSources() {
  const configured = process.env.DIALECT_INTL_SOURCES
  return [OWN_SOURCE, ...(configured ? JSON.parse(configured) : DEFAULT_SOURCES)]
}

function mentionsIntlHooks(source) {
  return HOOK_MENTION_RE.test(source)
}

const toPosix = (p) => p.split('\\').join('/')
const moduleId = (p) => toPosix(p).replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '')

function sourceMatches(specifier, filename, sources) {
  if (sources.includes(specifier)) return true
  if (!specifier.startsWith('.') || !filename) return false
  const target = moduleId(path.resolve(path.dirname(filename), specifier))
  return sources.some((s) => path.isAbsolute(s) && moduleId(s) === target)
}

function hasTag(nodes) {
  return (nodes || []).some(
    (n) =>
      n.type === 8 ||
      hasTag(n.children) ||
      (n.options && Object.values(n.options).some((o) => hasTag(o.value)))
  )
}

function templateQuasi(text, tail) {
  return {
    raw: text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${'),
    cooked: text,
    tail,
  }
}

function createIntlCompat(t, { getCatalog, getLocaleCatalogs, rawFromTokens, bindsLocale }) {
  function isTypePosition(p) {
    return !!p.findParent((pp) => pp.isTSType() || pp.isTSTypeQuery() || pp.isFlow())
  }

  function addImport(programPath, state, slot, exported, source) {
    state.__dialectIntl = state.__dialectIntl || {}
    if (!state.__dialectIntl[slot]) {
      const local = programPath.scope.generateUidIdentifier(slot)
      const [decl] = programPath.unshiftContainer(
        'body',
        t.importDeclaration(
          [t.importSpecifier(local, t.identifier(exported))],
          t.stringLiteral(source)
        )
      )
      programPath.scope.registerDeclaration(decl)
      state.__dialectIntl[slot] = local.name
    }
    return t.identifier(state.__dialectIntl[slot])
  }

  function readNamespace(call, hook) {
    const [arg, extra] = call.node.arguments
    const fail = (p, why) => {
      throw p.buildCodeFrameError(`[next-dialect] ${hook}: ${why}`)
    }
    if (extra) fail(call, 'takes a single namespace argument.')
    if (!arg) return { namespace: '', locale: null }
    const literal = (node) =>
      t.isStringLiteral(node)
        ? node.value
        : t.isTemplateLiteral(node) && node.expressions.length === 0
          ? node.quasis[0].value.cooked
          : null
    const direct = literal(arg)
    if (direct !== null) return { namespace: direct, locale: null }
    if (hook === 'getTranslations' && t.isObjectExpression(arg)) {
      let namespace = ''
      let locale = null
      for (const prop of arg.properties) {
        const name =
          t.isObjectProperty(prop) && !prop.computed
            ? t.isIdentifier(prop.key)
              ? prop.key.name
              : t.isStringLiteral(prop.key)
                ? prop.key.value
                : null
            : null
        if (name === 'namespace') {
          namespace = literal(prop.value)
          if (namespace === null) {
            fail(call, 'the namespace must be a string literal so its keys can be checked at build time.')
          }
        } else if (name === 'locale') {
          locale = prop.value
        } else {
          fail(call, 'only { locale, namespace } options can be compiled.')
        }
      }
      return { namespace, locale }
    }
    return fail(call, 'the namespace must be a string literal so its keys can be checked at build time.')
  }

  function keySpace(call, namespace, keyNode, label) {
    const prefix = namespace ? namespace + '.' : ''
    if (t.isStringLiteral(keyNode)) return { key: prefix + keyNode.value }
    if (t.isTemplateLiteral(keyNode) && keyNode.expressions.length === 0) {
      return { key: prefix + keyNode.quasis[0].value.cooked }
    }
    if (t.isTemplateLiteral(keyNode)) {
      if (keyNode.expressions.length !== 1) {
        throw call.buildCodeFrameError(
          `[next-dialect] ${label}: template keys support exactly one \${...} segment.`
        )
      }
      const pre = prefix + keyNode.quasis[0].value.cooked
      if (!pre) {
        throw call.buildCodeFrameError(
          `[next-dialect] ${label}: template keys need a static prefix or a namespaced translator so the compiler can bound the key space.`
        )
      }
      return { pre, post: keyNode.quasis[1].value.cooked, expr: keyNode.expressions[0] }
    }
    if (prefix) return { pre: prefix, post: '', expr: keyNode }
    throw call.buildCodeFrameError(
      `[next-dialect] ${label} needs a statically bounded key: a string literal, a template literal with a static prefix, or a translator with a namespace (useTranslations("ns")) that bounds the key space.`
    )
  }

  function matching(catalog, { pre, post }) {
    return Object.keys(catalog).filter(
      (k) => k.startsWith(pre) && k.endsWith(post) && k.length > pre.length + post.length
    )
  }

  function keyNodeFor(space) {
    if (space.key !== undefined) return t.stringLiteral(space.key)
    return t.templateLiteral(
      [t.templateElement(templateQuasi(space.pre, false)), t.templateElement(templateQuasi(space.post, true))],
      [space.expr]
    )
  }

  function middle(key, { pre, post }) {
    return key.slice(pre.length, key.length - post.length)
  }

  function compileMessage(call, method, space, params, tIdent) {
    const catalog = getCatalog()
    const keys = space.key !== undefined ? [space.key] : matching(catalog, space)
    const label = method === 'plain' ? 't()' : 't.rich'
    if (space.key !== undefined && catalog[space.key] === undefined) {
      throw call.buildCodeFrameError(
        `[next-dialect] Unknown message key "${space.key}" (checked the default-locale catalog with fallbacks resolved).`
      )
    }
    if (!keys.length) {
      throw call.buildCodeFrameError(
        `[next-dialect] No message keys match the pattern "${space.pre}*${space.post}".`
      )
    }
    if (method === 'plain') {
      const tagged = keys.find((k) => hasTag(analyze(catalog[k]).ast))
      if (tagged) {
        throw call.buildCodeFrameError(
          `[next-dialect] ${label}: message "${tagged}" contains rich-text tags; call t.rich so tag callbacks can render them.`
        )
      }
    }
    const callee = method === 'rich' ? t.memberExpression(tIdent, t.identifier('rich')) : tIdent
    return t.callExpression(callee, params ? [keyNodeFor(space), params] : [keyNodeFor(space)])
  }

  function keyExists(catalog, key) {
    return catalog[key] !== undefined || Object.keys(catalog).some((k) => k.startsWith(key + '.'))
  }

  function compileHas(space) {
    const catalog = getCatalog()
    if (space.key !== undefined) return t.booleanLiteral(keyExists(catalog, space.key))
    const present = new Set()
    for (const key of Object.keys(catalog)) {
      if (!key.startsWith(space.pre)) continue
      const parts = key.slice(space.pre.length).split('.')
      for (let i = 1; i <= parts.length; i++) {
        const candidate = space.pre + parts.slice(0, i).join('.')
        if (candidate.endsWith(space.post) && candidate.length > space.pre.length + space.post.length) {
          present.add(middle(candidate, space))
        }
      }
    }
    return t.callExpression(
      t.memberExpression(
        t.memberExpression(
          t.memberExpression(t.identifier('Object'), t.identifier('prototype')),
          t.identifier('hasOwnProperty')
        ),
        t.identifier('call')
      ),
      [
        t.objectExpression(
          [...present].map((m) => t.objectProperty(t.stringLiteral(m), t.booleanLiteral(true)))
        ),
        space.expr,
      ]
    )
  }

  function nest(entries) {
    const root = {}
    for (const [rest, leaf] of entries) {
      const parts = rest.split('.')
      let node = root
      for (const part of parts.slice(0, -1)) node = node[part] = node[part] || {}
      node[parts[parts.length - 1]] = leaf
    }
    return root
  }

  function shapeToNode(shape, leafNode) {
    if (typeof shape === 'string') return leafNode(shape)
    const names = Object.keys(shape)
    const isArray = names.length > 0 && names.every((n, i) => n === String(i))
    if (isArray) return t.arrayExpression(names.map((n) => shapeToNode(shape[n], leafNode)))
    return t.objectExpression(
      names.map((n) => t.objectProperty(t.stringLiteral(n), shapeToNode(shape[n], leafNode)))
    )
  }

  function rawShape(call, space) {
    const catalog = getCatalog()
    if (space.key !== undefined) {
      if (catalog[space.key] !== undefined) return space.key
      const below = Object.keys(catalog).filter((k) => k.startsWith(space.key + '.'))
      if (!below.length) {
        throw call.buildCodeFrameError(
          `[next-dialect] Unknown message key "${space.key}" (checked the default-locale catalog with fallbacks resolved).`
        )
      }
      return nest(below.map((k) => [k.slice(space.key.length + 1), k]))
    }
    const keys = matching(catalog, space)
    if (!keys.length) {
      throw call.buildCodeFrameError(
        `[next-dialect] No message keys match the pattern "${space.pre}*${space.post}".`
      )
    }
    return Object.fromEntries(keys.map((k) => [middle(k, space), k]))
  }

  function compileRaw(call, space, tIdent) {
    const shape = rawShape(call, space)
    const select = (node) =>
      space.key !== undefined ? node : t.memberExpression(node, space.expr, true)
    if (rawFromTokens) return select(shapeToNode(shape, (k) => t.stringLiteral(RAW_TOK(k))))
    const perLocale = getLocaleCatalogs()
    const byLocale = t.objectExpression(
      Object.entries(perLocale).map(([locale, catalog]) =>
        t.objectProperty(
          t.stringLiteral(locale),
          shapeToNode(shape, (k) => t.stringLiteral(catalog[k]))
        )
      )
    )
    return select(t.memberExpression(byLocale, t.memberExpression(tIdent, t.identifier('locale')), true))
  }

  function compileUse(call, method, namespace, keyNode, params, tIdent) {
    if (t.isConditionalExpression(keyNode)) {
      return t.conditionalExpression(
        keyNode.test,
        compileUse(call, method, namespace, keyNode.consequent, params, tIdent),
        compileUse(
          call,
          method,
          namespace,
          keyNode.alternate,
          params && t.cloneNode(params, true),
          t.cloneNode(tIdent)
        )
      )
    }
    const label = method === 'plain' ? 't()' : 't.' + method
    const space = keySpace(call, namespace, keyNode, label)
    if (method === 'has') return compileHas(space)
    if (method === 'raw') return compileRaw(call, space, tIdent)
    return compileMessage(call, method, space, params, tIdent)
  }

  function compileCall(call, method, namespace, programPath, state) {
    const args = call.node.arguments
    const label = method === 'plain' ? 't()' : 't.' + method
    if (!args.length) throw call.buildCodeFrameError(`[next-dialect] ${label} needs a key.`)
    if (args.some((a) => t.isSpreadElement(a) || t.isArgumentPlaceholder(a))) {
      throw call.buildCodeFrameError(`[next-dialect] ${label}: spread arguments cannot be compiled.`)
    }
    const maxArgs = method === 'raw' || method === 'has' ? 1 : 2
    if (args.length > maxArgs) {
      throw call.buildCodeFrameError(
        maxArgs === 1
          ? `[next-dialect] ${label} takes only a key.`
          : `[next-dialect] ${label}: per-call formats (the third argument) are not supported; use ICU skeletons in the message instead.`
      )
    }
    const tIdent = addImport(programPath, state, 'dialect_t', 't', PKG)
    call.replaceWith(compileUse(call, method, namespace, args[0], args[1], tIdent))
  }

  function compileTranslatorUse(use, namespace, programPath, state) {
    const parent = use.parentPath
    if (parent.isCallExpression() && parent.node.callee === use.node) {
      return compileCall(parent, 'plain', namespace, programPath, state)
    }
    if (
      parent.isMemberExpression() &&
      parent.node.object === use.node &&
      !parent.node.computed &&
      t.isIdentifier(parent.node.property)
    ) {
      const method = parent.node.property.name
      const call = parent.parentPath
      if (UNSUPPORTED_METHODS[method]) {
        throw parent.buildCodeFrameError(`[next-dialect] ${UNSUPPORTED_METHODS[method]}`)
      }
      if (METHODS.has(method) && call.isCallExpression() && call.node.callee === parent.node) {
        return compileCall(call, method, namespace, programPath, state)
      }
      throw parent.buildCodeFrameError(
        `[next-dialect] t.${method} cannot be compiled; supported translator calls are t(key), t.rich(key), t.raw(key) and t.has(key).`
      )
    }
    throw use.buildCodeFrameError(
      '[next-dialect] A translator from useTranslations/getTranslations can only be called directly (t(key), t.rich, t.raw, t.has); passing it around or storing it cannot be compiled.'
    )
  }

  function compileHook(ref, hook, programPath, state) {
    const call = ref.parentPath
    const usage = `const t = ${hook === 'getTranslations' ? 'await ' : ''}${hook}(namespace)`
    if (!call.isCallExpression() || call.node.callee !== ref.node) {
      throw ref.buildCodeFrameError(`[next-dialect] ${hook} can only be called as ${usage}.`)
    }
    let holder = call
    if (hook === 'getTranslations') {
      if (!call.parentPath.isAwaitExpression()) {
        throw call.buildCodeFrameError(`[next-dialect] getTranslations must be awaited directly: ${usage}.`)
      }
      holder = call.parentPath
    }
    const declarator = holder.parentPath
    if (
      !declarator.isVariableDeclarator() ||
      declarator.node.init !== holder.node ||
      !t.isIdentifier(declarator.node.id)
    ) {
      throw holder.buildCodeFrameError(`[next-dialect] Assign the translator to a variable: ${usage}.`)
    }
    const { namespace, locale } = readNamespace(call, hook)
    const translator = declarator.scope.getBinding(declarator.node.id.name)
    if (translator.constantViolations.length) {
      throw translator.constantViolations[0].buildCodeFrameError(
        `[next-dialect] The translator "${declarator.node.id.name}" is reassigned; it must stay bound to one namespace.`
      )
    }
    const uses = translator.referencePaths
      .filter((use) => !isTypePosition(use))
      .sort((a, b) => b.node.start - a.node.start)
    for (const use of uses) compileTranslatorUse(use, namespace, programPath, state)
    if (locale && bindsLocale) {
      const bind = addImport(programPath, state, 'dialect_bind', 'bind', PKG + '/internal')
      declarator.parentPath.insertBefore(t.expressionStatement(t.callExpression(bind, [locale])))
    }
    declarator.remove()
  }

  return function compileIntlCompat(programPath, state, filename) {
    const sources = intlSources()
    for (const decl of programPath.get('body')) {
      if (!decl.isImportDeclaration() || decl.node.importKind === 'type') continue
      if (!sourceMatches(decl.node.source.value, filename, sources)) continue
      let removed = false
      for (const spec of decl.get('specifiers')) {
        if (!spec.isImportSpecifier() || spec.node.importKind === 'type') continue
        const imported = t.isIdentifier(spec.node.imported)
          ? spec.node.imported.name
          : spec.node.imported.value
        if (!HOOKS.has(imported)) continue
        const binding = programPath.scope.getBinding(spec.node.local.name)
        const refs = binding.referencePaths
          .filter((ref) => !isTypePosition(ref))
          .sort((a, b) => b.node.start - a.node.start)
        for (const ref of refs) compileHook(ref, imported, programPath, state)
        spec.remove()
        removed = true
      }
      if (removed && decl.node.specifiers.length === 0) decl.remove()
    }
  }
}

module.exports = { createIntlCompat, intlSources, mentionsIntlHooks, sourceMatches, DEFAULT_SOURCES }
