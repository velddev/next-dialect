import type { ReactNode } from 'react'

export interface DialectMessages {}

export interface DialectMessageEntry {
  params: Record<string, unknown>
  tags: string
}

export type RichTag = (chunks: ReactNode) => ReactNode

export type MessageParamValue = string | number | Date

type IsRegistered = keyof DialectMessages extends never ? false : true

type LooseParams = Record<string, unknown>

export type MessageKey = IsRegistered extends true ? keyof DialectMessages & string : string

type EntryOf<K> = K extends keyof DialectMessages ? DialectMessages[K] : never

export type PlainMessageKey = IsRegistered extends true
  ? { [K in MessageKey]: DialectMessages[K] extends { tags: never } ? K : never }[MessageKey]
  : string

type ParamsOf<E> = E extends { params: infer P } ? P : never

export type MessageParams<K extends MessageKey> = ParamsOf<EntryOf<K>>

type WidenForRich<P> = {
  [N in keyof P]: string | number extends P[N] ? ReactNode : P[N]
}

type RichParamsOf<E> = E extends { params: infer P; tags: infer Tags }
  ? WidenForRich<P> & { [T in Extract<Tags, string>]: RichTag }
  : never

export type RichMessageParams<K extends MessageKey> = RichParamsOf<EntryOf<K>>

type ArgsFor<P> = keyof P extends never ? [] : [params: P]

export type MessageArgs<K extends string> = IsRegistered extends true
  ? [K] extends [MessageKey]
    ? EntryOf<K> extends infer E ? PlainArgs<E> : never
    : never
  : [params?: LooseParams]

export type RichMessageArgs<K extends string> = IsRegistered extends true
  ? [K] extends [MessageKey]
    ? EntryOf<K> extends infer E ? RichArgs<E> : never
    : never
  : [params?: LooseParams]

type Segments<K extends string, Seen extends string = never> = K extends `${infer Head}.${infer Tail}`
  ? Segments<Tail, Seen | Head>
  : Seen | K

type KeysBySegment = {
  [M in MessageKey as Segments<M>]: M
}

type PatternCandidates<K extends string> = K extends `${infer Head}.${infer Tail}`
  ? IsPattern<Head> extends true
    ? PatternCandidates<Tail>
    : Head extends keyof KeysBySegment ? KeysBySegment[Head] : never
  : IsPattern<K> extends true
    ? MessageKey
    : K extends keyof KeysBySegment ? KeysBySegment[K] : never

type KeysMatching<Keys extends string, K extends string> = string extends K
  ? Keys
  : [Keys] extends [keyof DialectMessages]
    ? Extract<Extract<PatternCandidates<K>, K>, Keys>
    : Extract<Keys, K>

type EntryMatching<K extends string, Keys extends MessageKey> = EntryOf<[K] extends [Keys] ? K : KeysMatching<Keys, K>>

type ParamNamesIn<E> = E extends { params: infer P } ? keyof P : never

type PatternValue<E, N, Rich extends boolean> = (E extends { params: infer P }
  ? N extends keyof P
    ? (value: Rich extends true ? WidenForRich<P>[N] : P[N]) => void
    : never
  : never) extends (value: infer V) => void ? V : never

type TagNamesIn<E> = E extends { tags: infer T } ? Extract<T, string> : never

type PlainArgs<E> = ArgsFor<{ [N in ParamNamesIn<E>]: PatternValue<E, N, false> }>

type RichArgs<E> = ArgsFor<
  { [N in ParamNamesIn<E>]: PatternValue<E, N, true> } & { [T in TagNamesIn<E>]: RichTag }
>

export type PatternMessageArgs<K extends string> = IsRegistered extends true
  ? EntryMatching<K, PlainMessageKey> extends infer E ? PlainArgs<E> : never
  : [params?: LooseParams]

export type PatternRichMessageArgs<K extends string> = IsRegistered extends true
  ? EntryMatching<K, MessageKey> extends infer E ? RichArgs<E> : never
  : [params?: LooseParams]

type MemberMatches<Keys extends string, K extends string> = K extends unknown
  ? [KeysMatching<Keys, K>] extends [never]
    ? never
    : K
  : never

type IsPattern<K extends string> = {} extends Record<K, 1> ? true : false

export type MatchingKey<Keys extends string, K extends string> = IsPattern<K> extends true
  ? [K] extends [MemberMatches<Keys, K>]
    ? K
    : never
  : never

type MatchingMessagePattern<K extends string> = K & { readonly 'Expected a matching message pattern': never }

export interface Translate {
  <K extends PlainMessageKey>(key: K, ...args: MessageArgs<K>): string
  <K extends string>(
    key: MatchingKey<PlainMessageKey, K> | MatchingMessagePattern<K>,
    ...args: PatternMessageArgs<K>
  ): string
  rich<K extends MessageKey>(key: K, ...args: RichMessageArgs<K>): ReactNode
  rich<K extends string>(
    key: MatchingKey<MessageKey, K> | MatchingMessagePattern<K>,
    ...args: PatternRichMessageArgs<K>
  ): ReactNode
  dynamic(key: string, params?: LooseParams, prefix?: string): string
  readonly locale: string
}

export declare const t: Translate

export declare function localeHref(href: string, locale?: string): string
