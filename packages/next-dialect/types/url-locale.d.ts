export declare const DIALECT_GLOBAL: '__DIALECT__'
export declare const URL_LOCALE_MANIFEST: 'dialect-url-locale.json'
export declare const TABLE_DIR: 'dialect'

export type ChunkKeys = Record<string, string[]>
export type SegmentChunks = Record<string, string[]>

export interface NeutralizedChunk {
  out: string
  keys: Set<string>
  errors: string[]
}

export interface TokenizedChunk {
  file: string
  rel: string
  content: string
  neutral: NeutralizedChunk
}

export interface LocaleTables {
  bases: Record<string, string>
  entries: Record<string, Record<string, string>>
  files: Array<[path: string, script: string]>
  errors: string[]
}

export interface UrlLocaleState {
  bases: Record<string, string>
  chunks: ChunkKeys
  groups: SegmentChunks
}

export interface UrlLocaleSettings {
  distDir: string
  messages: string
  locales: string[]
  defaultLocale?: string
  assetPrefix?: string
}

export declare function chunkId(rel: string): string
export declare function tableKeys(keys: Iterable<string>): string[]
export declare function chunkLookup(rel: string, keys: Iterable<string>): (key: string) => string
export declare function neutralizeChunk(rel: string, content: string): NeutralizedChunk
export declare function chunkEpilogue(rel: string): string
export declare function tableEntry(rel: string, values: unknown[]): string
export declare function tableScript(base: string, entries: string[]): string
export declare function neutralChunkSource(rel: string, neutral: NeutralizedChunk): string
export declare function tableFile(rels: string[]): string
export declare function segmentDir(entry: string): string
export declare function ancestorEntries(entries: string[], entry: string): string[]
export declare function segmentGroups(segments: SegmentChunks, chunkKeys: ChunkKeys): SegmentChunks
export declare function manifestPath(distDir: string): string
export declare function scanTokenizedChunks(distDir: string): TokenizedChunk[]
export declare function buildLocaleTables(options: {
  chunkKeys: ChunkKeys
  groups?: SegmentChunks
  messages: string
  locales: string[]
  defaultLocale?: string
  assetPrefix?: string
}): LocaleTables
export declare function readSegmentChunks(distDir: string): SegmentChunks
export declare function matchesSegment(entry: string, segment: string): boolean
export declare function urlLocaleState(settings: UrlLocaleSettings): UrlLocaleState | null
export declare function segmentTableUrls(state: UrlLocaleState | null, locale: string, segment: string): string[]
export declare function currentUrlLocaleState(): UrlLocaleState | null
