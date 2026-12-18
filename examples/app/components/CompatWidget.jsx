'use client'
import { useState } from 'react'
import { useTranslations } from 'next-dialect/intl'

const STATUSES = ['active', 'closed']

export default function CompatWidget() {
  const t = useTranslations('compat')
  const [count, setCount] = useState(0)
  const [i, setI] = useState(0)
  const status = STATUSES[i % STATUSES.length]
  return (
    <section>
      <h2 data-testid="compat-title">{t('title')}</h2>
      <p data-testid="compat-greeting">{t('greeting', { name: 'Ada' })}</p>
      <p data-testid="compat-items">{t('items', { count })}</p>
      <button onClick={() => setCount(count + 1)}>{t('add')}</button>
      <p data-testid="compat-terms">
        {t.rich('terms', { link: (chunks) => <a href="#terms">{chunks}</a> })}
      </p>
      <p data-testid="compat-status">{t(`status.${status}`)}</p>
      <button onClick={() => setI(i + 1)}>{t('cycle')}</button>
      <p data-testid="compat-raw">{t.raw('rawText')}</p>
      <p data-testid="compat-has">{t.has('onlyEn') && !t.has('nowhere') ? 'has: ok' : 'has: wrong'}</p>
      <p data-testid="compat-fallback">{t('onlyEn')}</p>
    </section>
  )
}
