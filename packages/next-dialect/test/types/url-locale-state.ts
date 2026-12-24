import type { LocaleTables, UrlLocaleState, buildLocaleTables, segmentTableUrls } from 'next-dialect/url-locale'

type TableOptions = Required<Parameters<typeof buildLocaleTables>[0]>
type SegmentState = Parameters<typeof segmentTableUrls>[0]

const bases = { en: '/_next/static/dialect/en.000000000000/' }
const tables = { en: { '/[locale]/page': '/_next/static/dialect/en.111111111111.js#aaaaaaaaaa' } }
const chunkTables = { en: { 'chunks/lazy.js': '/_next/static/dialect/en.222222222222.js' } }
const chunks = { 'chunks/page.js': ['title'], 'chunks/lazy.js': ['plan.count'] }
const groups = { '/[locale]/page': ['chunks/page.js'] }

export const state: UrlLocaleState = { bases, tables, chunkTables, chunks, groups }
export const emittedState: SegmentState = { ...state, version: 'url-locale-1', servedAs: { 'chunks/page.js': 'chunks/page2.js' } }
export const localeTables: LocaleTables = { bases, tables, chunkTables, entries: {}, files: [], errors: [] }

export const tableOptions: TableOptions = {
  chunkKeys: chunks,
  groups,
  late: { '/[locale]/page': ['chunks/lazy.js'] },
  messages: './messages',
  locales: ['en'],
  defaultLocale: 'en',
  assetPrefix: '',
  tableFormat: 'some-format',
}

// @ts-expect-error
export const stateWithoutTables: SegmentState = { bases, chunkTables, chunks, groups }
// @ts-expect-error
export const stateWithoutChunkTables: SegmentState = { bases, tables, chunks, groups }
// @ts-expect-error
export const localeTablesWithoutTables: LocaleTables = { bases, chunkTables, entries: {}, files: [], errors: [] }
// @ts-expect-error
export const localeTablesWithoutChunkTables: LocaleTables = { bases, tables, entries: {}, files: [], errors: [] }
