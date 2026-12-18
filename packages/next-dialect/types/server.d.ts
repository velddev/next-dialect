import type { Server } from 'node:http'
import type { DialectOptions } from 'next-dialect/config'

export interface DialectServerOptions {
  port?: number
  dialect: Required<Pick<DialectOptions, 'locales' | 'defaultLocale'>> & DialectOptions
  dir?: string
}

export declare function createDialectServer(options: DialectServerOptions): Promise<Server>
