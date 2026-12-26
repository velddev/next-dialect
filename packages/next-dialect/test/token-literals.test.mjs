import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const { neutralizeTokens } = require_('../src/compiler/token-literals.cjs')
const { TOK, hasTokens, replaceTokens } = require_('../src/compiler/tokens.cjs')

const CATALOG = {
  'menu / café: 梨': 'Dessert',
  title: 'Fruit',
  other: 'Pears',
  digits: '7 apples',
  braces: '{name}',
  hostile: '"q" \'s\' `b` ${x} \\ </script>\u2028',
}
const T = '\\x01title\\x01'
const O = '\\x01other\\x01'
const LOOKUP_PREFIX = 'self.D.g'
const createLookup = () => (key) => `${LOOKUP_PREFIX}(${JSON.stringify(key)})`

function neutralize(source) {
  const result = neutralizeTokens(source, createLookup)
  assert.deepEqual(result.errors, [], source)
  assert.ok(!hasTokens(result.out), result.out)
  assert.doesNotThrow(() => new vm.Script(result.out), result.out)
  return result
}

const evaluate = (code) => {
  const self = { D: { g: (key) => CATALOG[key] } }
  const value = vm.runInNewContext(`${code};\nresult`, { self, seen: [] })
  return JSON.parse(JSON.stringify(value))
}

function inline(source) {
  const { out, errors } = replaceTokens(source, { catalog: CATALOG, locale: 'en' })
  assert.deepEqual(errors, [])
  assert.doesNotThrow(() => new vm.Script(out), out)
  return out
}

const SPELLINGS = {
  'double quotes': (body) => `"${body}"`,
  'single quotes': (body) => `'${body}'`,
  'a template': (body) => '`' + body + '`',
}

const EXPRESSIONS = {
  return: ['var result=function(){return', '}()'],
  typeof: ['var result=typeof', ''],
  void: ['var result=[void', ']'],
  'in, on the left': ['var result=', 'in{Fruit:1}'],
  of: ['var result=[];for(var c of', ')result.push(c)'],
  'in, in a loop': ['var result=[];for(var c in', ')result.push(c)'],
  case: ['var result;switch("Fruit"){case', ':result=1;break;default:result=2}'],
  throw: ['var result;try{throw', '}catch(e){result=e}'],
  yield: ['var result=[...function*(){yield', '}()]'],
  delete: ['var result=delete', '.length'],
  else: ['var result=1;if(0);else', ';'],
  do: ['var result=1;do', ';while(0)'],
  'a conditional with a fraction': ['var result=', '?.5:1'],
  'a comparison': ['var result="a"<', '||0'],
  'a member access': ['var result=', '.length'],
  'an index': ['var result=', '[0]'],
  'an arrow body': ['var result=(()=>', ')()'],
  'a default parameter': ['var result=((a=', ')=>a)()'],
  'a template substitution': ['var result=`<${', '}>`'],
  'a substitution next to a dollar sign': ['var result=`$${', '}`'],
  'an exponent': ['var result=String(', '**2)'],
  'a division': ['var result=String(', '/2)'],
  'a computed key': ['var result={[', ']:1}'],
  'a statement after a line break': ['var result=1\n', ''],
  'a member statement after a line break': ['var result=1\n', '.length'],
  'a statement after a call and a line break': ['var result=String(1)\n', '\n;'],
  'a comma operator': ['var result=(0,', ')'],
}

for (const [spelling, quote] of Object.entries(SPELLINGS)) {
  for (const [position, [before, after]] of Object.entries(EXPRESSIONS)) {
    for (const [shape, body, text] of [
      ['a whole token', T, 'Fruit'],
      ['text around a token', `pre ${T} (`, 'pre Fruit ('],
      ['two tokens', `${T}${O}`, 'FruitPears'],
    ]) {
      if (spelling === 'a template' && /line break/.test(position)) continue
      test(`${position}: ${shape} in ${spelling}`, () => {
        const source = before + quote(body) + after
        const expected = evaluate(`${before} ${JSON.stringify(text)}${after}`)
        assert.deepEqual(evaluate(neutralize(source).out), expected)
        assert.deepEqual(evaluate(inline(source)), expected)
      })
    }
  }
}

test('URL lookups and inline substitution agree on mixed keys in strings and templates', () => {
  const key = 'menu / café: 梨'
  for (const quote of Object.values(SPELLINGS)) {
    const source = 'result = ' + quote(T + ': ' + JSON.stringify(TOK(key)).slice(1, -1))
    const { keys, out } = neutralize(source)
    assert.deepEqual([...keys], ['title', key])
    assert.equal(evaluate(out), 'Fruit: Dessert')
    assert.equal(evaluate(inline(source)), 'Fruit: Dessert')
  }
})

test('a whole token becomes the bare lookup, with a space only after a word', () => {
  const { out, keys } = neutralize(`f("${T}",'\\u0001other\\u0001',\`\u0001title\u0001\`);function g(){return"${T}"}`)
  assert.equal(out, 'f(self.D.g("title"),self.D.g("other"),self.D.g("title"));function g(){return self.D.g("title")}')
  assert.deepEqual([...keys].sort(), ['other', 'title'])
})

test('the lookup is created once, from every key of the chunk', () => {
  const calls = []
  neutralizeTokens(`f("${T}","a ${O}")`, (keys) => {
    calls.push([...keys].sort())
    return createLookup()
  })
  assert.deepEqual(calls, [['other', 'title']])
})

test('escapes around a token keep their value in every quote style', () => {
  const shared = '\\n\\t\\\\ \\0 \\x41\\u00e9\\u{1F34E}\\ud83c \u2028\u00e9 </script> $ {'
  for (const [body, quote] of [
    [`it\\'s "x" \`y\` \${z} ${shared}`, SPELLINGS['single quotes']],
    [`it's \\"x\\" \`y\` \${z} \\101 ${shared}`, SPELLINGS['double quotes']],
    [`it's "x" \\\`y\\\` \\\${z} ${shared}`, SPELLINGS['a template']],
  ]) {
    const text = evaluate(`var result=${quote(body)}`)
    const source = `var result=${quote(`${body}${T}${body}`)}`
    assert.equal(evaluate(neutralize(source).out), `${text}Fruit${text}`)
  }
})

test('a backslash in front of a token stays a backslash', () => {
  const source = `var result="C:\\\\${T}"`
  assert.equal(evaluate(neutralize(source).out), 'C:\\Fruit')
  assert.equal(evaluate(inline(source)), 'C:\\Fruit')
})

test('a literal that spells a token out in escaped backslashes is left alone', () => {
  const source = 'var result="\\\\x01title\\\\x01"'
  const { out, keys, errors } = neutralizeTokens(source, createLookup)
  assert.equal(out, source)
  assert.equal(keys.size, 0)
  assert.deepEqual(errors, [])
  assert.equal(inline(source), source)
})

test('tokens in a template with substitutions become substitutions', () => {
  const source = `var n=3;var result=\`${T} (\${n}) \${"${O}"} \${\`<${T}>\`}${O}$\``
  const { out } = neutralize(source)
  assert.equal(evaluate(out), 'Fruit (3) Pears <Fruit>Pears$')
  assert.equal(evaluate(inline(source)), 'Fruit (3) Pears <Fruit>Pears$')
})

test('inlined messages do not join up with the text in front of them', () => {
  for (const [body, expected] of [
    ['\\0\\x01digits\\x01', '\u00007 apples'],
    ['$\\x01braces\\x01', '${name}'],
    ['10\\x01digits\\x01', '107 apples'],
    ['<\\x01hostile\\x01>', `<${CATALOG.hostile}>`],
  ]) {
    for (const quote of Object.values(SPELLINGS)) {
      const source = `"use strict";var result=${quote(body)}`
      assert.equal(evaluate(inline(source)), expected)
      assert.equal(evaluate(neutralize(source).out), expected)
    }
  }
})

test('property keys become computed keys', () => {
  for (const [source, expected] of [
    [`var result={"${T}":1,"a ${O}":2}`, { Fruit: 1, 'a Pears': 2 }],
    [`var result={"${T}"(){return 1}}.Fruit()`, 1],
    [`var result={get"${T}"(){return 1}}`, { Fruit: 1 }],
    [`var result={async"${T}"(){},*"${O}"(){}};result=Object.keys(result)`, ['Fruit', 'Pears']],
    [`var{"${T}":result}={Fruit:1}`, 1],
    [`class A{"${T}"=1;static"${O}"=2}var result=[new A().Fruit,A.Pears]`, [1, 2]],
    [`class A{a=[5]\n"${T}"=1\nb\n"x ${O}"=2}var result=new A()`, { a: [5], Fruit: 1, 'x Pears': 2 }],
    [`class A{static get"${T}"(){return 1}static async"${O}"(){}}var result=[A.Fruit,typeof A.Pears]`, [1, 'function']],
  ]) {
    assert.deepEqual(evaluate(neutralize(source).out), expected, source)
    assert.deepEqual(evaluate(inline(source)), expected, source)
  }
})

test('a directive loses its text, asks for no message and keeps the directives after it', () => {
  const { out, keys } = neutralize(`var result=function(){"${T}";"use strict";return this===undefined}()`)
  assert.equal(out, 'var result=function(){"";"use strict";return this===undefined}()')
  assert.equal(keys.size, 0)
  assert.equal(evaluate(out), true)
})

test('a constructor is still the member of the message', () => {
  const source = `var result;try{new"${T}".missing(1)}catch(e){result=e.name}`
  const { out } = neutralize(source)
  assert.equal(evaluate(out), 'TypeError')
  assert.match(out, /new\(self\.D\.g\("title"\)\)\.missing/)
  assert.equal(neutralize(`new Foo("${T}")`).out, 'new Foo(self.D.g("title"))')
})

test('positions without an equivalent expression are errors that name the key', () => {
  for (const [source, reason] of [
    [`tag\`a ${T}\``, /tagged template/],
    [`import x from"${T}"`, /names a module/],
    [`export*from"${T}"`, /names a module/],
    [`const a=1;export{a as"${T}"}`, /names a module/],
    [`var a=/${T}/`, /outside a string or template literal/],
  ]) {
    const { out, keys, errors } = neutralizeTokens(source, createLookup)
    assert.equal(out, source)
    assert.equal(keys.size, 0)
    assert.equal(errors.length, 1, source)
    assert.equal(errors[0].key, 'title')
    assert.match(errors[0].reason, reason)
  }
})

test('a chunk that cannot be parsed is an error, not a guess', () => {
  const { out, errors } = neutralizeTokens(`f("${T}"`, createLookup)
  assert.equal(out, `f("${T}"`)
  assert.match(errors[0].reason, /cannot be parsed/)
})
