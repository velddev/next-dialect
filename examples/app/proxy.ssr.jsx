import { createDialectProxy } from 'next-dialect/proxy'

const dialect = process.env.DIALECT_NEXT_PROXY === '1' ? createDialectProxy() : null

export function proxy(request) {
  return dialect ? dialect(request) : undefined
}

export const config = { matcher: '/((?!_next/image|favicon.ico).*)' }
