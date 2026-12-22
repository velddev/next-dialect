import createMiddleware from 'next-intl/middleware'
import { routing } from '../next-intl-i18n/routing.js'

export const proxy = createMiddleware(routing)

export const config = { matcher: ['/((?!_next|favicon.ico).*)'] }
