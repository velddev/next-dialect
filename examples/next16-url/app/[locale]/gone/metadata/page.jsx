import { notFound } from 'next/navigation'
import { t } from 'next-dialect'

export const dynamic = 'force-dynamic'

export async function generateMetadata() {
  notFound()
}

export default async function GoneFromMetadataPage() {
  return <main>{t('shop.title')}</main>
}
