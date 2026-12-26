import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import icu from '../src/compiler/icu.cjs'
import { __fmt, __icu } from '../src/runtime/format.js'
import { __icuRich } from '../src/runtime/rich.js'

test('t.rich keeps element params in simple messages instead of stringifying them', () => {
  const name = createElement('em', null, 'Ada')
  const out = __icuRich('Hello, {name} ({n})! {missing}', { name, n: 3 }, 'en')
  const children = out.props.children
  assert.ok(children.some((c) => c === name))
  assert.ok(!children.some((c) => typeof c === 'string' && c.includes('[object Object]')))
  assert.equal(children.filter((c) => typeof c === 'string').join(''), 'Hello,  (3)! {missing}')
  assert.ok(isValidElement(out))
})

test('t.rich returns plain text for simple messages without params', () => {
  assert.equal(__icuRich('Just text', undefined, 'en').props.children, 'Just text')
})

test('t.rich shows a message whose text is exactly []', () => {
  assert.equal(__icuRich('[]', undefined, 'en').props.children, '[]')
})

for (const name of ['constructor', 'toString']) {
  test(`t.rich shows the text of a <${name}> tag without a handler, and calls a handler of that name`, () => {
    const ast = JSON.stringify(icu.analyze(`<${name}>text</${name}>`, 'en').ast)
    for (const params of [undefined, {}]) assert.deepEqual(__icuRich(ast, params, 'en').props.children, ['text'])
    assert.equal(__icuRich(ast, { [name]: (kids) => `[${kids}]` }, 'en').props.children, '[text]')
  })
}

test('t.rich calls tag handlers inherited from a class', () => {
  class Handlers {
    link(kids) {
      return `[${kids}]`
    }
  }
  const { ast } = icu.analyze('<link>text</link>', 'en')
  assert.equal(__icuRich(ast, new Handlers(), 'en').props.children, '[text]')
})

const textOf = (element) => [element.props.children].flat().join('')

for (const name of ['constructor', 'toString', '__proto__']) {
  test(`an omitted {${name}} argument is treated like any other omitted one, and a given one is shown`, () => {
    const pattern = `Hi {${name}}!`
    const ast = [{ type: 0, value: 'Hi ' }, { type: 1, value: name }, { type: 0, value: '!' }]
    const given = { ['' + name]: 'Ada' }
    assert.equal(__fmt(pattern, {}), pattern)
    assert.equal(textOf(__icuRich(pattern, {}, 'en')), pattern)
    assert.equal(__icu(ast, {}, 'en'), 'Hi !')
    assert.deepEqual(__icuRich(ast, {}, 'en').props.children, ['Hi ', '', '!'])
    for (const text of [__fmt(pattern, given), __icu(ast, given, 'en'), textOf(__icuRich(pattern, given, 'en')), textOf(__icuRich(ast, given, 'en'))]) {
      assert.equal(text, 'Hi Ada!')
    }
  })
}

test('arguments inherited from a class are shown', () => {
  class User {
    get name() {
      return 'Ada'
    }
  }
  const ast = [{ type: 1, value: 'name' }]
  assert.equal(__fmt('{name}', new User()), 'Ada')
  assert.equal(__icu(ast, new User(), 'en'), 'Ada')
  assert.equal(textOf(__icuRich('{name}', new User(), 'en')), 'Ada')
  assert.equal(textOf(__icuRich(ast, new User(), 'en')), 'Ada')
})

test('long rich messages preserve all children', () => {
  const count = 70000
  assert.equal(textOf(__icuRich('{n} '.repeat(count), { n: 1 }, 'en')), '1 '.repeat(count))
})

test('rich arguments remain text inside a supplied React element', () => {
  const { ast } = icu.analyze('<b>{name}</b>', 'en')
  const result = __icuRich(ast, { name: '<i>&</i>', b: (kids) => createElement('b', null, kids) }, 'en')
  assert.equal(renderToStaticMarkup(result), '<b>&lt;i&gt;&amp;&lt;/i&gt;</b>')
})
