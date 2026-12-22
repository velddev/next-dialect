import { t } from 'next-dialect'
import ShopWidget from '../../../../next16-url/components/ShopWidget'

export default function ShopPage() {
  return (
    <main>
      <h1 data-testid="shop-title">{t('shop.title')}</h1>
      <ShopWidget />
    </main>
  )
}
