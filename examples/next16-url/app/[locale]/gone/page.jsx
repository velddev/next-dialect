import { notFound } from 'next/navigation'
import { t } from 'next-dialect'

export const dynamic = 'force-dynamic'

export async function generateMetadata() {
  return { title: t('shop.title') }
}

export default function GonePage() {
  notFound()
}
