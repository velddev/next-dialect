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

export type MessageKey = IsRegistered extends true ? Extract<keyof DialectMessages, string> : string

type EntryOf<K> = K extends keyof DialectMessages ? DialectMessages[K] : never

type TagsOf<K> = EntryOf<K> extends { tags: infer T } ? T : never

export type PlainMessageKey = IsRegistered extends true
  ? { [K in MessageKey]: [TagsOf<K>] extends [never] ? K : never }[MessageKey]
  : string

export type MessageParams<K extends MessageKey> = K extends unknown
  ? EntryOf<K> extends { params: infer P }
    ? P
    : never
  : never

type WidenForRich<P> = {
  [N in keyof P]: string | number extends P[N] ? ReactNode : P[N]
}

export type RichMessageParams<K extends MessageKey> = K extends unknown
  ? WidenForRich<MessageParams<K>> & { [T in Extract<TagsOf<K>, string>]: RichTag }
  : never

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void
  ? I
  : never

type ArgsFor<P> = keyof P extends never ? [] : [params: P]

type IsUnion<K> = [K] extends [UnionToIntersection<K>] ? false : true

export type MessageArgs<K extends string> = IsRegistered extends true
  ? [K] extends [MessageKey]
    ? IsUnion<K> extends true
      ? PatternMessageArgs<K>
      : ArgsFor<MessageParams<K>>
    : never
  : [params?: LooseParams]

export type RichMessageArgs<K extends string> = IsRegistered extends true
  ? [K] extends [MessageKey]
    ? IsUnion<K> extends true
      ? PatternRichMessageArgs<K>
      : ArgsFor<RichMessageParams<K>>
    : never
  : [params?: Record<string, unknown>]

type EntriesMatching<K extends string, PlainOnly extends boolean> = {
  [M in keyof DialectMessages as M extends K
    ? PlainOnly extends true
      ? [TagsOf<M>] extends [never]
        ? M
        : never
      : M
    : never]: DialectMessages[M]
}

type EntryMatching<K extends string, PlainOnly extends boolean> = EntriesMatching<K, PlainOnly>[keyof EntriesMatching<
  K,
  PlainOnly
>]

type ParamNamesIn<E> = E extends { params: infer P } ? keyof P : never

type TagNamesIn<E> = E extends { tags: infer T } ? Extract<T, string> : never

export type PatternMessageArgs<K extends string> = IsRegistered extends true
  ? EntryMatching<K, true> extends infer E
    ? ArgsFor<{ [N in ParamNamesIn<E>]: MessageParamValue }>
    : never
  : [params?: LooseParams]

export type PatternRichMessageArgs<K extends string> = IsRegistered extends true
  ? EntryMatching<K, false> extends infer E
    ? ArgsFor<{ [N in ParamNamesIn<E>]: MessageParamValue | ReactNode } & { [T in TagNamesIn<E>]: RichTag }>
    : never
  : [params?: Record<string, unknown>]

type MemberMatches<Keys extends string, K extends string> = K extends unknown
  ? [Extract<Keys, K>] extends [never]
    ? never
    : K
  : never

type IsPattern<K extends string> = {} extends Record<K, 1> ? true : false

export type MatchingKey<Keys extends string, K extends string> = IsPattern<K> extends true
  ? [K] extends [MemberMatches<Keys, K>]
    ? K
    : never
  : never

export interface Translate {
  <K extends PlainMessageKey>(key: K, ...args: MessageArgs<K>): string
  <K extends string>(
    key: MatchingKey<PlainMessageKey, K>,
    ...args: PatternMessageArgs<K>
  ): string
  rich<K extends MessageKey>(key: K, ...args: RichMessageArgs<K>): ReactNode
  rich<K extends string>(
    key: MatchingKey<MessageKey, K>,
    ...args: PatternRichMessageArgs<K>
  ): ReactNode
  dynamic(key: string, params?: LooseParams, prefix?: string): string
  readonly locale: string
}

export declare const t: Translate

export declare function getLocale(): string
export declare function localeHref(href: string, locale?: string): string
