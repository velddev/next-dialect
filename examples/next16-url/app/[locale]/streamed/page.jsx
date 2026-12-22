import { t } from 'next-dialect'

export const dynamic = 'force-dynamic'

export default function StreamedPage() {
  return <h1>{t('shop.title')}</h1>
}
