import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const exampleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const root = path.resolve(exampleRoot, process.env.EXAMPLE_APP || '.')
