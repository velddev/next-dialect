import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { ancestorEntries, chunkEpilogue, chunkId, TABLE_FORMAT, tableEntry, tableScript } from '../../packages/next-dialect/src/url-locale.mjs'
import tokens from '../../packages/next-dialect/src/compiler/tokens.cjs'

const LOOKUP = /self\.__DIALECT__\.g\("([0-9a-f]{10})",(\d+)\)/g
const SCRIPT_RUN = /(?:<script src="\/_next\/static\/dialect\/[^"]+" async=""><\/script>)+/g
const HINT_RUN = /(?:(:H[A-Z])\\"\/_next\/static\/dialect\/[^"\\]+\\"\\n)+/g

export const REPEAT_CAUSES = ['sameChunkInSeveralTables', 'sameKeyInSeveralChunks', 'equalTextUnderDifferentKeys']
export const INLINE_REPEAT_CAUSES = ['sameKeyAgainInOneChunk', 'sameKeyInSeveralChunks', 'equalTextUnderDifferentKeys']

const unique = (list) => [...new Set(list)]
const serialised = new Map()
const json = (value) => {
  if (!serialised.has(value)) serialised.set(value, JSON.stringify(value))
  return serialised.get(value)
}
const tableHash = (body) => crypto.createHash('sha256').update(`${TABLE_FORMAT}\0${body}`).digest('hex').slice(0, 12)
const sum = (list) => list.reduce((total, n) => total + n, 0)

export const noBytes = () => ({ raw: 0, gzip: 0, brotli: 0 })
export const addBytes = (a, b) => ({ raw: a.raw + b.raw, gzip: a.gzip + b.gzip, brotli: a.brotli + b.brotli })
export const subtractBytes = (a, b) => ({ raw: a.raw - b.raw, gzip: a.gzip - b.gzip, brotli: a.brotli - b.brotli })
export const totalBytes = (list) => list.reduce(addBytes, noBytes())

const WHOLE_NUMBERS = /^(raw|gzip|brotli|.*RawBytes)$/

export function mean(records, name = '') {
  const [first] = records
  if (typeof first === 'number') {
    const precision = WHOLE_NUMBERS.test(name) ? 1 : 100
    return Math.round((sum(records) / records.length) * precision) / precision
  }
  return Object.fromEntries(Object.keys(first).map((field) => [field, mean(records.map((record) => record[field]), field)]))
}

const measuredSizes = new Map()

export function compressedBytes(text) {
  const body = Buffer.from(text)
  const id = crypto.createHash('sha256').update(body).digest('base64')
  if (!measuredSizes.has(id)) {
    const params = {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
    }
    measuredSizes.set(id, {
      raw: body.length,
      gzip: zlib.gzipSync(body, { level: 9 }).length,
      brotli: zlib.brotliCompressSync(body, { params }).length,
    })
  }
  return measuredSizes.get(id)
}

export function parseTable(body) {
  const [, ...entries] = JSON.parse(body.slice(body.indexOf('.push(') + '.push('.length, body.lastIndexOf(');')))
  return entries
}

export function orderedVisits(routes, length) {
  if (length === 0) return [[]]
  return routes.flatMap((route) =>
    orderedVisits(routes.filter((other) => other !== route), length - 1).map((rest) => [route, ...rest])
  )
}

export function segmentsOfPage(groups, page) {
  const entries = unique([...Object.keys(groups), page])
  return [...ancestorEntries(entries, page), page].filter((entry) => groups[entry])
}

function segmentOfEveryRoute(build) {
  const found = Object.keys(build.groups).find((entry) =>
    Object.values(build.routes).every((route) => route.segments.includes(entry))
  )
  if (!found) throw new Error('no segment with strings is part of every route')
  return found
}

const repeatedItems = (items) => {
  const seen = new Map()
  for (const item of items) seen.set(item, (seen.get(item) || 0) + 1)
  return [...seen].filter(([, times]) => times > 1).map(([item]) => item)
}

const keysAsShipped = (build) => Object.values(build.groups).flat().flatMap((rel) => build.chunkKeys[rel])

const stringsOf = (keys, values) => keys.map((key) => ({ keys: [key], json: json(values[key]) }))

function rewriteLookups(build, rel, addressOf) {
  const owners = new Set()
  const code = build.code[rel].replace(LOOKUP, (lookup, id, index) => {
    if (id !== chunkId(rel)) throw new Error(`${rel} looks up strings of chunk ${id}`)
    const [owner, position] = addressOf(build.chunkKeys[rel][index])
    owners.add(owner)
    return `self.__DIALECT__.g(${json(chunkId(owner))},${position})`
  })
  const waitsForItsTable = chunkEpilogue(rel)
  if (!code.endsWith(waitsForItsTable)) throw new Error(`${rel} does not end by waiting for its table`)
  const waitsForItsTables = waitsForItsTable.replace(json(chunkId(rel)), [...owners].map((owner) => json(chunkId(owner))).join(','))
  return code.slice(0, -waitsForItsTable.length) + waitsForItsTables
}

const codeOf = (build, addressIn) =>
  Object.fromEntries(Object.keys(build.code).map((rel) => [rel, rewriteLookups(build, rel, addressIn(rel))]))

const chunkTable = (locale, rels, chunkKeys, values, before = []) => ({
  body: tableScript(locale, [...before.map((e) => e.entry), ...rels.map((rel) => tableEntry(rel, chunkKeys[rel].map((key) => values[key])))]),
  strings: [...before.flatMap((e) => e.strings), ...rels.flatMap((rel) => stringsOf(chunkKeys[rel], values))],
  owners: [...before.map((e) => e.owner), ...rels].map(chunkId),
})

function oneTablePerSegment(build, valuesByLocale, locale) {
  const values = valuesByLocale[locale]
  const entries = Object.entries(build.groups)
  return {
    segmentTables: Object.fromEntries(entries.map(([entry]) => [entry, [entry]])),
    tables: Object.fromEntries(entries.map(([entry, rels]) => [entry, chunkTable(locale, rels, build.chunkKeys, values)])),
    code: build.code,
  }
}

const SHARED = 'shared'

const sharedTableOfRepeatedKeys = (placement) => (build, valuesByLocale, locale) => {
  const values = valuesByLocale[locale]
  const shared = repeatedItems(keysAsShipped(build)).sort()
  if (!shared.length) return oneTablePerSegment(build, valuesByLocale, locale)
  const positionInShared = new Map(shared.map((key, i) => [key, i]))
  const ownKeys = Object.fromEntries(
    Object.entries(build.chunkKeys).map(([rel, keys]) => [rel, keys.filter((key) => !positionInShared.has(key))])
  )
  const sharedPart = { owner: SHARED, entry: tableEntry(SHARED, shared.map((key) => values[key])), strings: stringsOf(shared, values) }
  const root = segmentOfEveryRoute(build)
  const segmentTables = {}
  const tables = {}
  for (const [entry, rels] of Object.entries(build.groups)) {
    const withStrings = rels.filter((rel) => ownKeys[rel].length)
    const before = entry === root && placement === 'insideLayoutTable' ? [sharedPart] : []
    segmentTables[entry] = withStrings.length || before.length ? [entry] : []
    if (segmentTables[entry].length) tables[entry] = chunkTable(locale, withStrings, ownKeys, values, before)
  }
  if (placement === 'ownFile') {
    segmentTables[root].push(SHARED)
    tables[SHARED] = chunkTable(locale, [], ownKeys, values, [sharedPart])
  }
  const code = codeOf(build, (rel) => {
    const own = new Map(ownKeys[rel].map((key, i) => [key, i]))
    return (key) => (own.has(key) ? [rel, own.get(key)] : [SHARED, positionInShared.get(key)])
  })
  return { segmentTables, tables, code }
}

function wholeLocaleInOneTable(build, valuesByLocale, locale) {
  const keys = unique(Object.values(build.chunkKeys).flat()).sort()
  const position = new Map(keys.map((key, i) => [key, i]))
  const root = segmentOfEveryRoute(build)
  return {
    segmentTables: Object.fromEntries(Object.keys(build.groups).map((entry) => [entry, entry === root ? [SHARED] : []])),
    tables: { [SHARED]: chunkTable(locale, [SHARED], { [SHARED]: keys }, valuesByLocale[locale]) },
    code: codeOf(build, () => (key) => [SHARED, position.get(key)]),
  }
}

function sharedTablesForSharedChunks(build, valuesByLocale, locale) {
  const values = valuesByLocale[locale]
  const segmentsUsing = {}
  for (const [entry, rels] of Object.entries(build.groups)) for (const rel of rels) (segmentsUsing[rel] ||= []).push(entry)
  const sharedBySameSegments = {}
  for (const [rel, entries] of Object.entries(segmentsUsing)) {
    if (entries.length > 1) (sharedBySameSegments[entries.join(' ')] ||= { entries, rels: [] }).rels.push(rel)
  }
  const segmentTables = {}
  const tables = {}
  for (const [entry, rels] of Object.entries(build.groups)) {
    const own = rels.filter((rel) => segmentsUsing[rel].length === 1)
    segmentTables[entry] = own.length ? [entry] : []
    if (own.length) tables[entry] = chunkTable(locale, own, build.chunkKeys, values)
  }
  for (const [id, { entries, rels }] of Object.entries(sharedBySameSegments)) {
    tables[id] = chunkTable(locale, rels.sort(), build.chunkKeys, values)
    for (const entry of entries) segmentTables[entry].push(id)
  }
  return { segmentTables, tables, code: build.code }
}

const pooledStrings = (texts, keys, values) =>
  texts.map((text) => ({ keys: keys.filter((key) => json(values[key]) === text), json: text }))

const poolEntry = (texts) => JSON.stringify(texts.map((text) => JSON.parse(text))).replace(/</g, '\\u003c')

const poolReferences = (texts, values) => {
  const position = new Map(texts.map((text, i) => [text, i]))
  return (key) => position.get(json(values[key])) ?? values[key]
}

function valuePoolInEachTable(build, valuesByLocale, locale) {
  const values = valuesByLocale[locale]
  const current = oneTablePerSegment(build, valuesByLocale, locale)
  const tables = {}
  for (const [entry, rels] of Object.entries(build.groups)) {
    const keys = rels.flatMap((rel) => build.chunkKeys[rel])
    const texts = repeatedItems(keys.map((key) => json(values[key])))
    const refer = poolReferences(texts, values)
    const own = keys.filter((key) => refer(key) === values[key])
    tables[entry] = texts.length
      ? {
          ...current.tables[entry],
          body: tableScript(locale, [poolEntry(texts), ...rels.map((rel) => tableEntry(rel, build.chunkKeys[rel].map(refer)))]),
          strings: [...pooledStrings(texts, keys, values), ...stringsOf(own, values)],
        }
      : current.tables[entry]
  }
  return { ...current, tables }
}

function valuePoolPerLocale(build, valuesByLocale, locale) {
  const values = valuesByLocale[locale]
  const shipped = keysAsShipped(build)
  const texts = repeatedItems(shipped.map((key) => json(values[key])))
  const current = oneTablePerSegment(build, valuesByLocale, locale)
  if (!texts.length) return current
  const refer = poolReferences(texts, values)
  const root = segmentOfEveryRoute(build)
  const tables = Object.fromEntries(
    Object.entries(build.groups).map(([entry, rels]) => [
      entry,
      {
        ...current.tables[entry],
        body: tableScript(locale, rels.map((rel) => tableEntry(rel, build.chunkKeys[rel].map(refer)))),
        strings: stringsOf(rels.flatMap((rel) => build.chunkKeys[rel]).filter((key) => refer(key) === values[key]), values),
      },
    ])
  )
  tables[SHARED] = {
    body: tableScript(locale, [poolEntry(texts)]),
    strings: pooledStrings(texts, unique(shipped), values),
    owners: [chunkId(SHARED)],
  }
  return { ...current, tables, segmentTables: { ...current.segmentTables, [root]: [root, SHARED] } }
}

function onePositionForEqualTextInAChunk(build, valuesByLocale, locale) {
  const textInEveryLocale = (key) => Object.values(valuesByLocale).map((values) => json(values[key])).join(',')
  const positions = {}
  const firstKeys = {}
  for (const [rel, keys] of Object.entries(build.chunkKeys)) {
    const positionOfText = new Map()
    positions[rel] = new Map()
    firstKeys[rel] = []
    for (const key of keys) {
      const text = textInEveryLocale(key)
      if (!positionOfText.has(text)) positionOfText.set(text, firstKeys[rel].push(key) - 1)
      positions[rel].set(key, positionOfText.get(text))
    }
  }
  const values = valuesByLocale[locale]
  const current = oneTablePerSegment(build, valuesByLocale, locale)
  const keysAt = (rel) => firstKeys[rel].map((key, i) => ({ keys: build.chunkKeys[rel].filter((k) => positions[rel].get(k) === i), json: json(values[key]) }))
  return {
    ...current,
    tables: Object.fromEntries(
      Object.entries(build.groups).map(([entry, rels]) => [
        entry,
        { ...chunkTable(locale, rels, firstKeys, values), strings: rels.flatMap(keysAt) },
      ])
    ),
    code: codeOf(build, (rel) => (key) => [rel, positions[rel].get(key)]),
  }
}

export const LAYOUTS = {
  noChange: oneTablePerSegment,
  oneSharedTablePerLocaleInItsOwnFile: sharedTableOfRepeatedKeys('ownFile'),
  oneSharedTablePerLocaleInsideTheLayoutTable: sharedTableOfRepeatedKeys('insideLayoutTable'),
  everyStringOfALocaleInOneTable: wholeLocaleInOneTable,
  sharedTablesForChunksUsedBySeveralPages: sharedTablesForSharedChunks,
  valuePoolInsideEachTable: valuePoolInEachTable,
  valuePoolPerLocaleInItsOwnFile: valuePoolPerLocale,
  onePositionForEqualTextInAChunk,
}

const chunksOfRoute = (build, route) => unique(build.routes[route].segments.flatMap((entry) => build.groups[entry]))
const tablesOfRoute = (build, layout, route) => unique(build.routes[route].segments.flatMap((entry) => layout.segmentTables[entry]))
const tablesOfVisit = (build, layout, visit) => unique(visit.flatMap((route) => tablesOfRoute(build, layout, route)))
const chunksOfVisit = (build, visit) => unique(visit.flatMap((route) => chunksOfRoute(build, route)))

export function pageWithTables(html, addresses) {
  return html
    .replace(SCRIPT_RUN, () => addresses.map((to) => `<script src="${to}" async=""></script>`).join(''))
    .replace(HINT_RUN, (_, hint) => addresses.map((to) => `${hint}\\"${to}\\"\\n`).join(''))
}

export function tableAddress(locale, table) {
  return `/_next/static/dialect/${locale}.${tableHash(table.body)}.js#${table.owners.join('-')}`
}

export function visitCost(build, layout, locale, visit) {
  const fetched = tablesOfVisit(build, layout, visit).map((id) => layout.tables[id])
  const chunks = chunksOfVisit(build, visit)
  const used = new Set(chunks.flatMap((rel) => build.chunkKeys[rel]))
  const unused = fetched.flatMap((table) => table.strings).filter(({ keys }) => !keys.some((key) => used.has(key)))
  const tables = totalBytes(fetched.map((table) => compressedBytes(table.body)))
  const code = totalBytes(chunks.map((rel) => compressedBytes(layout.code[rel])))
  const html = totalBytes(
    visit.map((route) => {
      const addresses = tablesOfRoute(build, layout, route).map((id) => tableAddress(locale, layout.tables[id]))
      return compressedBytes(pageWithTables(build.routes[route].html[locale], addresses))
    })
  )
  return {
    tables,
    stringChunks: code,
    html,
    total: totalBytes([tables, code, html]),
    tableRequests: fetched.length,
    unusedStrings: unused.length,
    unusedStringRawBytes: sum(unused.map((string) => Buffer.byteLength(string.json))),
  }
}

export function compareWithNoChange(cost, noChange) {
  return {
    gain: subtractBytes(noChange.total, cost.total),
    extraRequests: cost.tableRequests - noChange.tableRequests,
    unusedStrings: cost.unusedStrings,
    unusedStringRawBytes: cost.unusedStringRawBytes,
    tables: cost.tables,
  }
}

export function editedValue(value) {
  return typeof value === 'string' ? value + ' (edited)' : [...value, { type: 0, value: ' (edited)' }]
}

export function editMessage(valuesByLocale, locale, key) {
  return { ...valuesByLocale, [locale]: { ...valuesByLocale[locale], [key]: editedValue(valuesByLocale[locale][key]) } }
}

export function refetchAfterEdit(build, arrange, valuesByLocale, locale, visit, key) {
  const before = arrange(build, valuesByLocale, locale)
  const after = arrange(build, editMessage(valuesByLocale, locale, key), locale)
  const cached = new Set(tablesOfVisit(build, before, visit).map((id) => before.tables[id].body))
  const refetched = tablesOfVisit(build, after, visit).map((id) => after.tables[id].body).filter((body) => !cached.has(body))
  const chunks = chunksOfVisit(build, visit).filter((rel) => before.code[rel] !== after.code[rel])
  return {
    tableRequests: refetched.length,
    chunkRequests: chunks.length,
    bytes: totalBytes([...refetched, ...chunks.map((rel) => after.code[rel])].map(compressedBytes)),
  }
}

export function refetchWithOneHashOverAllTables(build, valuesByLocale, locale, visit, key) {
  const edited = editMessage(valuesByLocale, locale, key)
  const layout = oneTablePerSegment(build, edited, locale)
  const hash = tableHash(Object.values(layout.tables).map((table) => table.body).join('\n'))
  const base = `/_next/static/dialect/${locale}.${hash}/`
  const bodies = tablesOfVisit(build, layout, visit).map((entry) =>
    tableScript(base, build.groups[entry].map((rel) => tableEntry(rel, build.chunkKeys[rel].map((k) => edited[locale][k]))))
  )
  return { tableRequests: bodies.length, chunkRequests: 0, bytes: totalBytes(bodies.map(compressedBytes)) }
}

const emptyRepeats = (causes) => Object.fromEntries(causes.map((cause) => [cause, { strings: 0, stringRawBytes: 0, bytes: noBytes() }]))

function chargeRepeats(repeats, causes, occurrences, bodyWithout) {
  for (const { cause, text } of occurrences) {
    if (!cause) continue
    repeats[cause].strings++
    repeats[cause].stringRawBytes += Buffer.byteLength(text)
  }
  let previous = compressedBytes(bodyWithout(new Set()))
  causes.forEach((cause, i) => {
    const next = compressedBytes(bodyWithout(new Set(causes.slice(0, i + 1))))
    repeats[cause].bytes = addBytes(repeats[cause].bytes, subtractBytes(previous, next))
    previous = next
  })
}

export function repeatsInTables(build, values, locale, visit) {
  const layout = oneTablePerSegment(build, { [locale]: values }, locale)
  const seenChunks = new Set()
  const seenKeys = new Set()
  const seenTexts = new Set()
  const repeats = emptyRepeats(REPEAT_CAUSES)
  const fetched = tablesOfVisit(build, layout, visit)
  let strings = 0
  for (const entry of fetched) {
    const rels = build.groups[entry]
    const occurrences = rels.flatMap((rel) => {
      const repeatedChunk = seenChunks.has(rel)
      seenChunks.add(rel)
      return build.chunkKeys[rel].map((key) => {
        const text = json(values[key])
        const cause = repeatedChunk
          ? 'sameChunkInSeveralTables'
          : seenKeys.has(key)
            ? 'sameKeyInSeveralChunks'
            : seenTexts.has(text)
              ? 'equalTextUnderDifferentKeys'
              : null
        seenKeys.add(key)
        seenTexts.add(text)
        return { rel, key, cause, text }
      })
    })
    strings += occurrences.length
    chargeRepeats(repeats, REPEAT_CAUSES, occurrences, (removed) => {
      const kept = occurrences.filter(({ cause }) => !removed.has(cause))
      const entries = rels
        .map((rel) => [rel, kept.filter((o) => o.rel === rel).map((o) => values[o.key])])
        .filter(([, list]) => list.length)
        .map(([rel, list]) => tableEntry(rel, list))
      return entries.length ? tableScript(locale, entries) : ''
    })
  }
  return { strings, distinctKeys: seenKeys.size, bytes: totalBytes(fetched.map((id) => compressedBytes(layout.tables[id].body))), repeats }
}

export function repeatsInCookieChunks(build, catalog, locale, visit) {
  const seenKeys = new Set()
  const seenTexts = new Set()
  const repeats = emptyRepeats(INLINE_REPEAT_CAUSES)
  const substituted = (content) => {
    const { out, errors } = tokens.replaceTokens(content, { catalog, locale })
    if (errors.length) throw new Error(errors.join('\n'))
    return out
  }
  let strings = 0
  let bytes = noBytes()
  for (const rel of chunksOfVisit(build, visit)) {
    const content = build.code[rel]
    const seenInChunk = new Set()
    const occurrences = [...content.matchAll(tokens.TOKEN_RE)].map(([, key]) => {
      if (key === tokens.LOCALE_KEY) return { cause: null, text: '' }
      const text = json(catalog[key])
      const cause = seenInChunk.has(key)
        ? 'sameKeyAgainInOneChunk'
        : seenKeys.has(key)
          ? 'sameKeyInSeveralChunks'
          : seenTexts.has(text)
            ? 'equalTextUnderDifferentKeys'
            : null
      seenInChunk.add(key)
      seenTexts.add(text)
      strings++
      return { cause, text }
    })
    seenInChunk.forEach((key) => seenKeys.add(key))
    const bodyWithout = (removed) => {
      let i = 0
      return substituted(content.replace(tokens.TOKEN_RE, (token) => (removed.has(occurrences[i++].cause) ? '' : token)))
    }
    bytes = addBytes(bytes, subtractBytes(compressedBytes(bodyWithout(new Set())), compressedBytes(content.replace(tokens.TOKEN_RE, ''))))
    chargeRepeats(repeats, INLINE_REPEAT_CAUSES, occurrences, bodyWithout)
  }
  return { strings, distinctKeys: seenKeys.size, bytes, repeats }
}

const LONGEST_INLINE_RECORD = 160

export function compactJson(value, indent = '') {
  const inline = JSON.stringify(value)
  if (value === null || typeof value !== 'object' || inline.length <= LONGEST_INLINE_RECORD) return inline
  const inner = indent + '  '
  const [open, close] = Array.isArray(value) ? '[]' : '{}'
  const lines = Array.isArray(value)
    ? value.map((item) => inner + compactJson(item, inner))
    : Object.entries(value).map(([key, item]) => `${inner}${JSON.stringify(key)}: ${compactJson(item, inner)}`)
  return `${open}\n${lines.join(',\n')}\n${indent}${close}`
}

export function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function giveCommonTexts(valuesByLocale, plainKeys, commonTexts, share) {
  const random = seededRandom(11)
  const weights = commonTexts.map((_, i) => 1 / (i + 1) ** 0.8)
  const pick = () => {
    let at = random() * sum(weights)
    return commonTexts[Math.max(0, weights.findIndex((weight) => (at -= weight) <= 0))]
  }
  const replaced = new Map(plainKeys.filter(() => random() < share).map((key) => [key, pick()]))
  return Object.fromEntries(
    Object.entries(valuesByLocale).map(([locale, values]) => [
      locale,
      Object.fromEntries(Object.entries(values).map(([key, value]) => [key, replaced.has(key) ? replaced.get(key)[locale] : value])),
    ])
  )
}
