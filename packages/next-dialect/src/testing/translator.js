import { __fmt, __icu, reportMissingKey } from '../runtime/format.js'
import { __icuRich } from '../runtime/rich.js'
import messages from './messages.cjs'

export function createTranslator(serializedSettings) {
  const locale = () => messages.currentLocale(serializedSettings)
  const evaluate = (key, whenFound, prefix = '') => {
    if (String(key).startsWith(prefix)) {
      const message = messages.readMessage(key, serializedSettings, true)
      if (message !== undefined) return whenFound(message)
    }
    reportMissingKey(key, locale())
    return key
  }
  const format = (key, params, prefix) =>
    evaluate(
      key,
      (message) => (Array.isArray(message) ? __icu(message, params, locale()) : __fmt(message, params)),
      prefix
    )
  const t = (key, params) => format(key, params)
  t.rich = (key, params) => evaluate(key, (message) => __icuRich(message, params, locale()))
  t.dynamic = format
  return Object.defineProperty(t, 'locale', { get: locale })
}
