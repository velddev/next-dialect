import { t } from 'next-dialect'

export function generateMetadata() {
  return { title: { default: t('shop.title'), template: '%s | next-dialect' } }
}

export default function GoneLayout({ children }) {
  return children
}
