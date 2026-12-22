export interface DialectTestingOptions {
  dir?: string
}

export declare function dialectJest<C extends object>(
  config?: C | Promise<C> | ((...args: any[]) => C | Promise<C>),
  options?: DialectTestingOptions
): (...args: any[]) => Promise<C>

export declare function dialectVitest(options?: DialectTestingOptions): {
  name: string
  enforce: 'pre'
}
