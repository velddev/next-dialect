import { t } from 'next-dialect'
import ShopWidget from '../../../components/ShopWidget'

export const dynamic = 'force-dynamic'

export default function WaitingPage() {
  return (
    <main>
      <h1 data-testid="waiting-title">{t('shop.title')}</h1>
      <ShopWidget />
    </main>
  )
}
