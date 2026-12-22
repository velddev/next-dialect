import { t } from 'next-dialect'
import ShopWidget from '../../../components/ShopWidget'

export default function StandPage() {
  return (
    <main>
      <h1 data-testid="stand-title">{t('shop.title')}</h1>
      <ShopWidget />
    </main>
  )
}
