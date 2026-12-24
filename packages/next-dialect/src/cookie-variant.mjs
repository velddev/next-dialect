import crypto from 'node:crypto'

export const COOKIE_VARIANT_CACHE_CONTROL = 'private, no-cache'
export const CHUNK_LOCALE_PARAM = 'dialect'

const STRICT_DIRECTIVE = /^\s*(["'])use strict\1;?/

export function declareChunkLocale(source, locale) {
  const directive = source.match(STRICT_DIRECTIVE)?.[0] ?? ''
  const isAccepted = `(self.__DIALECT__=self.__DIALECT__||[]).push(${JSON.stringify(locale)})`
  return `${directive}if(${isAccepted}){${source.slice(directive.length)}\n}`
}

export function cookieVariantEtag(locale, body) {
  return `"${locale}-${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`
}

export function matchesEtag(ifNoneMatch, etag) {
  return Boolean(ifNoneMatch) && ifNoneMatch.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)
}
