import { t } from 'next-dialect'

const NAMES = ['title', 'count', 'unknown']

export const labels = () => NAMES.map((name) => t(['basket', name].join('.'), { count: 2 }))

export const richLabel = (name) => t.rich(['basket', name].join('.'), { link: (text) => <b>{text}</b> })

export const localeOfLabels = () => t.locale

export const labelWithPrefix = (name) => t.dynamic(['basket', name].join('.'), undefined, 'basket.')

export const labelOutsidePrefix = () => t.dynamic('shop.name', undefined, 'basket.')
