const path = require('node:path')
const { loadLocale, localeFile } = require('./catalog.cjs')
const { analyze } = require('./icu.cjs')

const MAY_BREAK = /[{<]/
const EXCERPT_LENGTH = 80

const excerpt = (message) =>
  JSON.stringify(message.length > EXCERPT_LENGTH ? message.slice(0, EXCERPT_LENGTH - 1) + '…' : message)

function findBrokenMessages({ messages, messagesPattern, locales, timeZone }) {
  const keysWithTags = new Set()
  const unparsed = []
  for (const locale of new Set(locales)) {
    for (const [key, message] of Object.entries(loadLocale(messages, locale, messagesPattern))) {
      if (!MAY_BREAK.test(message)) continue
      const { hasTags, problem, isPlainText } = analyze(message, locale, timeZone)
      if (hasTags) keysWithTags.add(key)
      if (problem) unparsed.push({ locale, key, message, problem, isPlainText })
    }
  }
  return unparsed.filter(({ key, isPlainText }) => !isPlainText || keysWithTags.has(key))
}

function describeBrokenMessages(settings) {
  const broken = findBrokenMessages(settings)
  if (!broken.length) return null
  const lines = broken.map(({ locale, key, message, problem }) => {
    const file = path.relative(process.cwd(), localeFile(settings.messages, locale, settings.messagesPattern))
    return `  ${file} (${locale}) "${key}": ${problem} in ${excerpt(message)}`
  })
  return [
    `[next-dialect] ${broken.length} message(s) are not valid ICU, so the page would show their source:`,
    ...lines,
    "Correct them, or put a { or < that is meant as text in quotes: '{' or '<'.",
  ].join('\n')
}

function assertNoBrokenMessages(settings) {
  const description = describeBrokenMessages(settings)
  if (description) throw new Error(description)
}

module.exports = { findBrokenMessages, describeBrokenMessages, assertNoBrokenMessages }
