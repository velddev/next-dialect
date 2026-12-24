export const ANY_LOCALE = '~locale'

const LOCALE_IN_NAME = /~([^~/]+)(?=\.js(?:$|[?#]))/

export const localeOfChunk = (file) => file.match(LOCALE_IN_NAME)?.[1] ?? null
export const chunkForLocale = (file, locale) => file.replace(LOCALE_IN_NAME, '~' + locale)
export const chunkForAnyLocale = (file) => file.replace(LOCALE_IN_NAME, ANY_LOCALE)
