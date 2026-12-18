import type { ReactNode } from 'react'
import type {
  MessageArgs,
  MessageKey,
  MatchingKey,
  MessageNamespace,
  PlainMessageKey,
  RichMessageArgs,
} from 'next-dialect'

type Within<NS extends string, K extends string> = string extends K
  ? string
  : NS extends ''
    ? K
    : K extends `${NS}.${infer Rest}`
      ? Rest
      : never

type Join<NS extends string, K extends string> = NS extends '' ? K : `${NS}.${K}`

export type NamespacedKey<NS extends string> = Within<NS, MessageKey>

export type NamespacedPlainKey<NS extends string> = Within<NS, PlainMessageKey>

export type NamespacedRawKey<NS extends string> = Within<NS, MessageKey | MessageNamespace>

type RawValue<Full extends string> = Full extends MessageKey ? string : Record<string, unknown>

export interface Translator<NS extends string = ''> {
  <K extends NamespacedPlainKey<NS>>(key: K, ...args: MessageArgs<Join<NS, K>>): string
  <K extends string>(
    key: MatchingKey<NamespacedPlainKey<NS>, K>,
    ...args: MessageArgs<Join<NS, Extract<NamespacedPlainKey<NS>, K>>>
  ): string
  rich<K extends NamespacedKey<NS>>(key: K, ...args: RichMessageArgs<Join<NS, K>>): ReactNode
  rich<K extends string>(
    key: MatchingKey<NamespacedKey<NS>, K>,
    ...args: RichMessageArgs<Join<NS, Extract<NamespacedKey<NS>, K>>>
  ): ReactNode
  raw<K extends NamespacedRawKey<NS>>(key: K): RawValue<Join<NS, K>>
  raw<K extends string>(key: MatchingKey<NamespacedRawKey<NS>, K>): RawValue<Join<NS, Extract<NamespacedRawKey<NS>, K>>>
  has(key: string): boolean
}

export declare function useTranslations(): Translator<''>
export declare function useTranslations<NS extends MessageNamespace>(namespace: NS): Translator<NS>

export declare function getTranslations(): Promise<Translator<''>>
export declare function getTranslations<NS extends MessageNamespace>(
  namespace: NS
): Promise<Translator<NS>>
export declare function getTranslations<NS extends MessageNamespace>(options: {
  locale: string
  namespace: NS
}): Promise<Translator<NS>>
export declare function getTranslations(options: { locale: string }): Promise<Translator<''>>
