import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { installUrlTables } from '../../packages/next-dialect/src/runtime/url-tables.js'
import { chunkEpilogue, chunkId } from '../../packages/next-dialect/src/url-locale.mjs'
import {
  compactJson,
  compareWithNoChange,
  compressedBytes,
  giveCommonTexts,
  LAYOUTS,
  mean,
  orderedVisits,
  pageWithTables,
  parseTable,
  refetchAfterEdit,
  refetchWithOneHashOverAllTables,
  repeatsInCookieChunks,
  repeatsInTables,
  segmentsOfPage,
  visitCost,
} from './string-layouts.mjs'

const LAYOUT = '/[locale]/layout'
const ONE = '/[locale]/one/page'
const TWO = '/[locale]/two/page'

const VALUES = {
  en: { brand: 'Harbour', open: 'Open the door', price: 'Price', shut: 'Shut the door', both: 'Used in two chunks', same: 'Price' },
  nl: { brand: 'Haven', open: 'Open de deur', price: 'Prijs', shut: 'Sluit de deur', both: 'In twee stukken', same: 'Tarief' },
}

const lookups = (rel, keys) => keys.map((_, i) => `f(self.__DIALECT__.g("${chunkId(rel)}",${i}))`).join(';')
const references = (...names) =>
  names.map((name) => `<script src="/_next/static/dialect/${name}" async=""></script>`).join('') +
  '<p>text</p>' +
  names.map((name) => `:HX\\"/_next/static/dialect/${name}\\"\\n`).join('')

function fixture() {
  const chunkKeys = { 'root.js': ['brand', 'price'], 'shared.js': ['open'], 'one.js': ['both'], 'two.js': ['both', 'same', 'shut'] }
  const groups = { [LAYOUT]: ['root.js'], [ONE]: ['one.js', 'shared.js'], [TWO]: ['shared.js', 'two.js'] }
  const html = { en: references('en.a.js#1', 'en.b.js#2'), nl: references('nl.a.js#1', 'nl.b.js#2') }
  return {
    chunkKeys,
    groups,
    code: Object.fromEntries(Object.entries(chunkKeys).map(([rel, keys]) => [rel, lookups(rel, keys) + chunkEpilogue(rel)])),
    routes: { one: { segments: segmentsOfPage(groups, ONE), html }, two: { segments: segmentsOfPage(groups, TWO), html } },
  }
}

const countsOf = ({ repeats }) => Object.fromEntries(Object.entries(repeats).map(([cause, { strings }]) => [cause, strings]))

function shownStrings(layout, route, build) {
  const tables = {}
  const [pool = []] = Object.values(layout.tables).map((table) => parseTable(table.body)[0]).filter((entry) => !Array.isArray(entry[1]))
  for (const entry of build.routes[route].segments) {
    for (const id of layout.segmentTables[entry]) {
      const entries = parseTable(layout.tables[id].body)
      for (const [owner, list] of entries) if (Array.isArray(list)) tables[owner] = list.map((value) => (typeof value === 'number' ? pool[value] : value))
    }
  }
  const rels = build.routes[route].segments.flatMap((entry) => build.groups[entry])
  return rels.map((rel) => [...layout.code[rel].matchAll(/\.g\("([0-9a-f]+)",(\d+)\)/g)].map(([, id, i]) => tables[id][i]))
}

test('every layout still resolves every lookup to its own text', () => {
  const build = fixture()
  for (const [name, arrange] of Object.entries(LAYOUTS)) {
    for (const locale of ['en', 'nl']) {
      const layout = arrange(build, VALUES, locale)
      for (const route of ['one', 'two']) {
        const rels = build.routes[route].segments.flatMap((entry) => build.groups[entry])
        const expected = rels.map((rel) => build.chunkKeys[rel].map((key) => VALUES[locale][key]))
        assert.deepEqual(shownStrings(layout, route, build), expected, `${name} ${locale} ${route}`)
      }
    }
  }
})

test('repeats in tables are split by cause, and one page alone repeats less than a visit', () => {
  const build = fixture()
  assert.deepEqual(countsOf(repeatsInTables(build, VALUES.en, 'en', ['one', 'two'])), {
    sameChunkInSeveralTables: 1,
    sameKeyInSeveralChunks: 1,
    equalTextUnderDifferentKeys: 1,
  })
  assert.deepEqual(countsOf(repeatsInTables(build, VALUES.nl, 'nl', ['one', 'two'])), {
    sameChunkInSeveralTables: 1,
    sameKeyInSeveralChunks: 1,
    equalTextUnderDifferentKeys: 0,
  })
  assert.deepEqual(countsOf(repeatsInTables(build, VALUES.en, 'en', ['one'])), {
    sameChunkInSeveralTables: 0,
    sameKeyInSeveralChunks: 0,
    equalTextUnderDifferentKeys: 0,
  })
})

test('the raw cost of a repeated string is its text plus its separator', () => {
  const { repeats } = repeatsInTables(fixture(), VALUES.en, 'en', ['one', 'two'])
  assert.equal(repeats.sameKeyInSeveralChunks.bytes.raw, JSON.stringify(VALUES.en.both).length + 1)
  assert.equal(repeats.sameKeyInSeveralChunks.stringRawBytes, JSON.stringify(VALUES.en.both).length)
})

test('cookie chunks carry a shared chunk once and count a key used twice in one chunk', () => {
  const token = (key) => `f("\\u0001${key}\\u0001")`
  const build = { ...fixture(), code: { 'root.js': token('brand') + token('price'), 'shared.js': token('open') + token('open'), 'one.js': token('both'), 'two.js': token('both') + token('same') + token('@locale') } }
  const measured = repeatsInCookieChunks(build, VALUES.en, 'en', ['one', 'two'])
  assert.equal(measured.strings, 7)
  assert.deepEqual(countsOf(measured), { sameKeyAgainInOneChunk: 1, sameKeyInSeveralChunks: 1, equalTextUnderDifferentKeys: 1 })
  assert.equal(measured.repeats.sameKeyAgainInOneChunk.bytes.raw, VALUES.en.open.length)
})

test('options trade requests and unused strings as their layout says', () => {
  const build = fixture()
  const compare = (name, visit) => {
    const cost = (arrange) => visitCost(build, arrange(build, VALUES, 'en'), 'en', visit)
    return compareWithNoChange(cost(LAYOUTS[name]), cost(LAYOUTS.noChange))
  }
  const counts = ({ extraRequests, unusedStrings }) => [extraRequests, unusedStrings]
  assert.deepEqual(compare('noChange', ['one', 'two']).gain, { raw: 0, gzip: 0, brotli: 0 })
  assert.deepEqual(counts(compare('sharedTablesForChunksUsedBySeveralPages', ['one'])), [1, 0])
  assert.deepEqual(counts(compare('everyStringOfALocaleInOneTable', ['one'])), [-1, 2])
  assert.deepEqual(counts(compare('everyStringOfALocaleInOneTable', ['one', 'two'])), [-2, 0])
  assert.deepEqual(counts(compare('oneSharedTablePerLocaleInsideTheLayoutTable', ['two'])), [0, 0])
  assert.deepEqual(counts(compare('valuePoolPerLocaleInItsOwnFile', ['one'])), [1, 0])
})

test('one position serves two keys of a chunk only when their text is equal in every locale', () => {
  const build = fixture()
  build.chunkKeys['two.js'] = ['both', 'price', 'same']
  const lengthOfTwo = (values) => parseTable(LAYOUTS.onePositionForEqualTextInAChunk(build, values, 'en').tables[TWO].body)[1][1].length
  assert.equal(lengthOfTwo(VALUES), 3)
  assert.equal(lengthOfTwo({ ...VALUES, nl: { ...VALUES.nl, same: VALUES.nl.price } }), 2)
})

test('a changed message refetches its own tables, and every table under one hash', () => {
  const build = fixture()
  const refetched = (key, visit) => refetchAfterEdit(build, LAYOUTS.noChange, VALUES, 'en', visit, key).tableRequests
  assert.equal(refetched('brand', ['one', 'two']), 1)
  assert.equal(refetched('open', ['one', 'two']), 2)
  assert.equal(refetched('shut', ['one']), 0)
  assert.equal(refetchWithOneHashOverAllTables(build, VALUES, 'en', ['one', 'two'], 'shut').tableRequests, 3)
  assert.equal(refetchWithOneHashOverAllTables(build, VALUES, 'en', ['one'], 'shut').tableRequests, 2)
})

test('breaking an equal text renames the chunk that relied on it', () => {
  const build = fixture()
  const values = { en: { ...VALUES.en, shut: VALUES.en.same }, nl: { ...VALUES.nl, shut: VALUES.nl.same } }
  const refetch = refetchAfterEdit(build, LAYOUTS.onePositionForEqualTextInAChunk, values, 'en', ['two'], 'shut')
  assert.equal(refetch.chunkRequests, 1)
})

test('page references are swapped in both the scripts and the flight hints', () => {
  assert.equal(pageWithTables(references('en.a.js#1', 'en.b.js#2'), ['/_next/static/dialect/en.c.js#3']), references('en.c.js#3'))
})

test('common texts replace the asked share of keys with the same choice in every locale', () => {
  const keys = Array.from({ length: 1000 }, (_, i) => `k${i}`)
  const values = Object.fromEntries(['en', 'nl'].map((locale) => [locale, Object.fromEntries(keys.map((key) => [key, `${locale} ${key}`]))]))
  const texts = [{ en: 'Save', nl: 'Bewaar' }, { en: 'Close', nl: 'Sluit' }]
  const changed = giveCommonTexts(values, keys, texts, 0.3)
  const replaced = keys.filter((key) => changed.en[key] !== values.en[key])
  assert.ok(replaced.length > 250 && replaced.length < 350, `${replaced.length} of 1000`)
  for (const key of replaced) assert.equal(texts.find((text) => text.en === changed.en[key]).nl, changed.nl[key])
  assert.deepEqual(giveCommonTexts(values, keys, texts, 0), values)
})

test('visits cover every order of different routes, and means round bytes to whole numbers', () => {
  assert.equal(orderedVisits(['a', 'b', 'c', 'd'], 3).length, 24)
  assert.deepEqual(orderedVisits(['a', 'b'], 2), [['a', 'b'], ['b', 'a']])
  assert.deepEqual(mean([{ raw: 1, requests: 1 }, { raw: 2, requests: 2 }]), { raw: 2, requests: 1.5 })
  assert.equal(compressedBytes('é').raw, 2)
})

test('every layout without a value pool runs on the runtime as it is, each chunk waiting only for tables its page loads', () => {
  const build = fixture()
  for (const [name, arrange] of Object.entries(LAYOUTS).filter(([layout]) => !layout.startsWith('valuePool'))) {
    const layout = arrange(build, VALUES, 'nl')
    for (const [route, { segments }] of Object.entries(build.routes)) {
      const shown = []
      const page = { document: { scripts: [], readyState: 'loading', addEventListener() {}, querySelector: () => assert.fail(`${name}: a chunk waits for a table the page does not load`) }, f: (text) => shown.push(text) }
      page.self = page
      vm.createContext(page)
      const rels = segments.flatMap((entry) => build.groups[entry])
      const tables = new Set(segments.flatMap((entry) => layout.segmentTables[entry]))
      for (const id of tables) vm.runInContext(layout.tables[id].body, page)
      vm.runInContext(`(${installUrlTables})('nl', '')`, page)
      for (const rel of rels) vm.runInContext(layout.code[rel], page)
      assert.deepEqual(shown, rels.flatMap((rel) => build.chunkKeys[rel].map((key) => VALUES.nl[key])), `${name} ${route}`)
    }
  }
})

test('the result file keeps short records on one line and loses nothing', () => {
  const results = { bytes: { raw: 1, gzip: 2, brotli: 3 }, changes: Array.from({ length: 40 }, (_, i) => ({ key: `k${i}`, n: null })), none: [] }
  const text = compactJson(results)
  assert.deepEqual(JSON.parse(text), results)
  assert.match(text, /^  "bytes": \{"raw":1,"gzip":2,"brotli":3\},$/m)
  assert.equal(text.split('\n').length, 46)
})
