import { __fmt, __icu, reportMissingKey } from '../runtime/format.js'
import { __icuRich } from '../runtime/rich.js'
import messages from './messages.cjs'

export function createTranslator(serializedSettings) {
  const locale = () => messages.currentLocale(serializedSettings)
  const evaluate = (key, whenFound) => {
    if (messages.hasMessage(key, serializedSettings)) return whenFound(messages.readMessage(key, serializedSettings))
    reportMissingKey(key, locale())
    return key
  }
  const t = (key, params) =>
    evaluate(key, (message) => (message.startsWith('[') ? __icu(message, params, locale()) : __fmt(message, params)))
  t.rich = (key, params) => evaluate(key, (message) => __icuRich(message, params, locale()))
  t.dynamic = (key, params) => t(key, params)
  return Object.defineProperty(t, 'locale', { get: locale })
}
