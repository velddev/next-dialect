import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, isValidElement } from 'react'
import icu from '../src/compiler/icu.cjs'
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

for (const name of ['constructor', 'toString']) {
  test(`t.rich shows the text of a <${name}> tag without a handler, and calls a handler of that name`, () => {
    const ast = JSON.stringify(icu.analyze(`<${name}>text</${name}>`, 'en').ast)
    for (const params of [undefined, {}]) assert.deepEqual(__icuRich(ast, params, 'en').props.children, ['text'])
    assert.equal(__icuRich(ast, { [name]: (kids) => `[${kids}]` }, 'en').props.children, '[text]')
  })
}
