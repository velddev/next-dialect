'use client'
import { useState } from 'react'
import { t } from 'next-dialect'

const greet = (translate, name) => translate('basket.greeting', { name })

export default function Basket({ count, kind, dynamicKey }) {
  const [notice, setNotice] = useState('')
  return (
    <section title={t('basket.title')} lang={t.locale}>
      <h1>{t('basket.title')}</h1>
      <p data-testid="value">{greet(t, 'Ada')}</p>
      <p data-testid="plural">{t('basket.count', { count })}</p>
      <p data-testid="rich">{t.rich('basket.terms', { link: (text) => <a href="/terms">{text}</a> })}</p>
      <p data-testid="time">{t('basket.picked', { when: 0 })}</p>
      <p data-testid="template">{t(`basket.kind.${kind}`)}</p>
      <p data-testid="dynamic">{t.dynamic(dynamicKey, undefined, 'basket.')}</p>
      <p data-testid="fallback">{t('basket.englishOnly')}</p>
      <button onClick={() => setNotice(t('basket.added'))}>+</button>
      <output>{notice}</output>
    </section>
  )
}
