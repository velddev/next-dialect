export const ANY_LOCALE = '~locale'

const LOCALE_IN_NAME = /~([^~/?#]+)(?=\.js(?:$|[?#]))/

export function localeOfChunk(file, locales = (process.env.DIALECT_LOCALES || '').split(',')) {
  const match = file.match(LOCALE_IN_NAME)
  return match && (match[0] === ANY_LOCALE || locales.includes(match[1])) ? match[1] : null
}

export const chunkForLocale = (file, locale, locales) =>
  localeOfChunk(file, locales) ? file.replace(LOCALE_IN_NAME, '~' + locale) : file

export const chunkForAnyLocale = (file) => file.replace(LOCALE_IN_NAME, ANY_LOCALE)
