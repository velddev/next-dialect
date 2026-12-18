import { t } from 'next-dialect'

const text: string = t('anything.at.all')
t('anything', { whatever: 1 })
const rich = t.rich('any.key', { b: (chunks: unknown) => chunks })

export { text, rich }
