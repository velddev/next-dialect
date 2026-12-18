import { NextRequest } from 'next/server'
import { createDialectProxy } from 'next-dialect/proxy'
import { LOCALES, DEFAULT_LOCALE } from '../locales.mjs'

const dialect = createDialectProxy({ locales: LOCALES, defaultLocale: DEFAULT_LOCALE })

export function proxy(request) {
  const headers = new Headers(request.headers)
  headers.delete('accept-encoding')
  return dialect(new NextRequest(request, { headers }))
}

export const config = { matcher: ['/((?!_next/image|favicon.ico).*)'] }
