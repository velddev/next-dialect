import crypto from 'node:crypto'

export const COOKIE_VARIANT_CACHE_CONTROL = 'private, no-cache'

export function cookieVariantEtag(locale, body) {
  return `"${locale}-${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`
}

export function matchesEtag(ifNoneMatch, etag) {
  return Boolean(ifNoneMatch) && ifNoneMatch.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)
}
