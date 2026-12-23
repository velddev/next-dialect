import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codeChanges, codeInAnyModuleOrder, withoutWebpackIds } from './webpack-code.mjs'

const NO_CHANGES = { added: [], removed: [] }

const serverModules = ({ parser, page, chunk = 702, caret = 94, status = 404 }) => [
  `${parser}:(a,b,c)=>{"use strict";let d=c(${page});b.isSyntax=e=>92===e||93===e||${caret}===e||96===e}`,
  `${page}:(a,b,c)=>{"use strict";let d=(0,c(${parser}).isSyntax)(${status});b.tree=[()=>Promise.resolve().then(c.bind(c,${page})),"page"],b.lazy=()=>c.e(${chunk}).then(c.t.bind(c,${parser},23))}`,
]
const serverScript = (ids, order = (modules) => modules) =>
  `(()=>{var a={};a.id=${ids.chunk || 702},a.ids=[${ids.chunk || 702}],a.modules={${order(serverModules(ids)).join()}};` +
  `var b=require("../../../webpack-runtime.js");b.C(a);var c=b.X(0,[${ids.shared || 419}],()=>b(b.s=${ids.page}));module.exports=c})();`

const clientScript = ({ widget, format, chunk = 702, scale = 100 }) =>
  `(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[${chunk}],{` +
  `${widget}:(e,t,r)=>{"use strict";var l=r(${format});t.default=e=>l.format(e*${scale})},` +
  `${format}(e,t){t.format=e=>e.push(39)}},` +
  `e=>{e.O(0,[${chunk + 2},404],()=>e(e.s=${widget})),_N_E=e.O()}]);self.__DIALECT__.push("9e971db48a");`

const changes = (before, after) => codeChanges(codeInAnyModuleOrder(before), codeInAnyModuleOrder(after))

test('a module id that equals a number in the code changes nothing', () => {
  const usual = serverScript({ parser: 8403, page: 5761 })
  const colliding = serverScript({ parser: 8403, page: 94 })
  assert.deepEqual(changes(usual, colliding), NO_CHANGES)
  assert.deepEqual(changes(colliding, usual), NO_CHANGES)
  assert.match(withoutWebpackIds(colliding), /93===e\|\|94===e\|\|96===e/)
})

test('module ids, chunk ids and the module order they decide change nothing', () => {
  const reversed = (modules) => modules.toReversed()
  const before = serverScript({ parser: 8403, page: 5761 })
  const after = serverScript({ parser: 81, page: 9294, chunk: 39, shared: 12 }, reversed)
  assert.deepEqual(changes(before, after), NO_CHANGES)
  assert.deepEqual(changes(clientScript({ widget: 1391, format: 7245 }), clientScript({ widget: 39, format: 100, chunk: 8 })), NO_CHANGES)
})

test('a changed number in the code is reported, also when it equals a module id', () => {
  const before = serverScript({ parser: 8403, page: 94 })
  assert.deepEqual(changes(before, serverScript({ parser: 8403, page: 94, caret: 95 })), {
    added: ['b.isSyntax=e=>92===e||93===e||95===e||96===e}'],
    removed: ['b.isSyntax=e=>92===e||93===e||94===e||96===e}'],
  })
  assert.notDeepEqual(changes(before, serverScript({ parser: 8403, page: 94, status: 8403 })), NO_CHANGES)
  const ids = { widget: 100, format: 1000 }
  assert.notDeepEqual(changes(clientScript(ids), clientScript({ ...ids, scale: 1000 })), NO_CHANGES)
})

test('changed code around equal ids is reported', () => {
  const script = clientScript({ widget: 1391, format: 7245 })
  assert.notDeepEqual(changes(script, script.replace('l.format', 'l.parse')), NO_CHANGES)
})

test('a script without webpack modules is rejected', () => {
  assert.throws(() => codeInAnyModuleOrder('const a={1:()=>2}'), /a webpack script defines modules/)
})
