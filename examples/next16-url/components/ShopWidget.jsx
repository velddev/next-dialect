'use client'
import { useState } from 'react'
import { t } from 'next-dialect'

export default function ShopWidget() {
  const [inStock, setInStock] = useState(true)
  return (
    <section>
      <h2 data-testid="shop-heading">{t('shop.heading')}</h2>
      <p data-testid="shop-greeting">{t('shop.greeting', { name: 'Ada' })}</p>
      <p data-testid="shop-items">{t('shop.items', { count: 3 })}</p>
      <p data-testid="shop-fallback">{t('shop.onlyEn')}</p>
      <p data-testid="shop-stock">{inStock ? t('shop.inStock') : t('shop.soldOut')}</p>
      <button onClick={() => setInStock((v) => !v)}>{t('shop.toggle')}</button>
    </section>
  )
}
