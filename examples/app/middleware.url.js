import { NextResponse } from 'next/server'
import { createUrlLocaleProxy } from 'next-dialect/url-proxy'

const locales = ['en', 'nl']

function existingMiddleware(request) {
  const { pathname } = request.nextUrl
  if (!locales.includes(pathname.split('/')[1])) {
    const url = request.nextUrl.clone()
    url.pathname = '/en' + (pathname === '/' ? '' : pathname)
    return NextResponse.redirect(url)
  }
  const response = NextResponse.next()
  response.headers.set('x-existing-middleware', '1')
  return response
}

const dialect = createUrlLocaleProxy({ locales })

export function middleware(request) {
  return dialect(request, existingMiddleware(request))
}

export const config = { matcher: ['/((?!_next|favicon.ico).*)'] }
