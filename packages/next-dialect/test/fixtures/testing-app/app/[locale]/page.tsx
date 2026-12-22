import { t } from 'next-dialect'

export default async function ReceiptPage({ total }: { total: Promise<number> }) {
  const count = (await total) as number
  return <p>{t('basket.count', { count })}</p>
}
