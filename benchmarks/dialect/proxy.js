import { createDialectProxy } from 'next-dialect/proxy'

export const proxy = createDialectProxy()

export const config = { matcher: ['/((?!_next/image|favicon.ico).*)'] }
