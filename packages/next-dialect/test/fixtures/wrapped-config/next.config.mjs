import { withDialect } from '../../../src/config.mjs'

const withPlugin = (config) => ({ ...config, env: { PLUGIN: '1' } })

export default withPlugin(withDialect({}, { locales: ['en', 'nl'], messages: '..', types: false }))
