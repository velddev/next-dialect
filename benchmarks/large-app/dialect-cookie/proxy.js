import { createDialectProxy } from 'next-dialect/proxy'
import { LOCALES, DEFAULT_LOCALE } from '../locales.mjs'

export const proxy = createDialectProxy({ locales: LOCALES, defaultLocale: DEFAULT_LOCALE })

export const config = { matcher: ['/((?!_next/image|favicon.ico).*)'] }
