import { t } from 'next-dialect'
import { useTranslations } from 'next-dialect/intl'

const text: string = t('anything.at.all')
t('anything', { whatever: 1 })
const u = useTranslations('any.namespace')
u('key', { n: 1 })
u.raw('key')

export { text }
