// Rich-text evaluator: the same precompiled ICU AST, evaluated into React
// children instead of a string, so `<link>…</link>` tags in a message call
// back into your components.
//
//   t.rich('legal.terms', { link: (c) => <a href="/terms">{c}</a> })
//
// Only pulled into a bundle when t.rich is actually used.
import { cloneElement, createElement, Fragment, isValidElement } from 'react'
import { argument } from './fill.js'
import { evalNodes, parseAst, pluralChoice, selectChoice } from './format.js'

function evalRich(nodes, params, locale, pound, out = []) {
  for (const n of nodes) {
    switch (n.type) {
      case 8: {
        const kids = evalRich(n.children, params, locale, pound)
        const fn = argument(params, n.value)
        out.push(typeof fn === 'function' ? fn(kids.flat().reduce(mergeText, [])) : kids)
        break
      }
      case 5: {
        const opt = selectChoice(n, params)
        if (opt) evalRich(opt.value, params, locale, pound, out)
        break
      }
      case 6: {
        const { opt, pound: num } = pluralChoice(n, params, locale)
        if (opt) evalRich(opt.value, params, locale, num, out)
        break
      }
      case 1: {
        // A parameter may itself be a React node in rich messages.
        out.push(richArgument(params, n.value))
        break
      }
      default:
        out.push(evalNodes([n], params, locale, pound))
    }
  }
  return out
}

function mergeText(chunks, value) {
  const last = chunks.length - 1
  if (typeof value === 'string' && typeof chunks[last] === 'string') chunks[last] += value
  else chunks.push(isValidElement(value) && value.key == null ? cloneElement(value, { key: chunks.length }) : value)
  return chunks
}

function richArgument(params, name, missing) {
  const v = argument(params, name, missing)
  return typeof v === 'object' || v === true ? v : String(v)
}

function substituteSimple(pattern, params) {
  if (!params) return [pattern]
  return pattern.split(/(\{\w+\})/).flatMap((piece, i) =>
    i % 2 ? [richArgument(params, piece.slice(1, -1), piece)] : piece ? [piece] : []
  )
}

export function __icuRich(serialized, params, locale) {
  if (serialized == null) return null
  const ast = parseAst(serialized)
  const nodes = ast ? evalRich(ast, params, locale) : substituteSimple(serialized, params)
  if (nodes.length === 1 && nodes[0] === true) return 'true'
  if (nodes.length > 32768) return createElement(Fragment, null, nodes)
  // Spread as children args so React treats them as static children and
  // does not ask for keys.
  return createElement(Fragment, null, ...nodes)
}
