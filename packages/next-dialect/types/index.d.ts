import type { ReactNode } from 'react'

export interface DialectMessages {}

export interface DialectNamespaces {}

export interface DialectMessageEntry {
  params: Record<string, unknown>
  tags: string
}

export type RichTag = (chunks: ReactNode) => ReactNode

type IsRegistered = keyof DialectMessages extends never ? false : true

type LooseParams = Record<string, unknown>

export type MessageKey = IsRegistered extends true ? Extract<keyof DialectMessages, string> : string

export type MessageNamespace = IsRegistered extends true
  ? Extract<keyof DialectNamespaces, string>
  : string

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

export type MessageArgs<K extends string> = IsRegistered extends true
  ? [K] extends [MessageKey]
    ? ArgsFor<UnionToIntersection<MessageParams<K>>>
    : never
  : [params?: LooseParams]

export type RichMessageArgs<K extends string> = IsRegistered extends true
  ? [K] extends [MessageKey]
    ? ArgsFor<UnionToIntersection<RichMessageParams<K>>>
    : never
  : [params?: Record<string, unknown>]

export type KeyPattern = `${MessageNamespace}.${string}`

export type MatchingKey<Keys extends string, K extends string> = [Extract<Keys, K>] extends [never]
  ? never
  : K

export interface Translate {
  <K extends PlainMessageKey>(key: K, ...args: MessageArgs<K>): string
  <K extends KeyPattern>(
    key: MatchingKey<PlainMessageKey, K>,
    ...args: MessageArgs<Extract<PlainMessageKey, K>>
  ): string
  rich<K extends MessageKey>(key: K, ...args: RichMessageArgs<K>): ReactNode
  rich<K extends KeyPattern>(
    key: MatchingKey<MessageKey, K>,
    ...args: RichMessageArgs<Extract<MessageKey, K>>
  ): ReactNode
  dynamic(key: string, params?: LooseParams, prefix?: string): string
  readonly locale: string
}

export declare const t: Translate
