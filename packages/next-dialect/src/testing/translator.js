import { __fmt, __icu, reportMissingKey } from '../runtime/format.js'
import { __icuRich } from '../runtime/rich.js'
import messages from './messages.cjs'

export function createTranslator(serializedSettings) {
  const locale = () => messages.currentLocale(serializedSettings)
  const evaluate = (key, whenFound, prefix = '') => {
    if (String(key).startsWith(prefix) && messages.hasMessage(key, serializedSettings)) return whenFound(messages.readMessage(key, serializedSettings))
    reportMissingKey(key, locale())
    return key
  }
  const format = (key, params, prefix) =>
    evaluate(
      key,
      (message) => (message.startsWith('[') ? __icu(message, params, locale()) : __fmt(message, params)),
      prefix
    )
  const t = (key, params) => format(key, params)
  t.rich = (key, params) => evaluate(key, (message) => __icuRich(message, params, locale()))
  t.dynamic = format
  return Object.defineProperty(t, 'locale', { get: locale })
}
