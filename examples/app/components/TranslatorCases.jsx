'use client'
import { useState } from 'react'
import { t } from 'next-dialect'

const passedT = (translate) => translate('errors.timeout')
const passedTAndKey = (translate, key, params) => translate(key, params)
const alias = t
const REASONS = ['denied', 'unlisted']

export default function TranslatorCases() {
  const [i, setI] = useState(1)
  return (
    <section>
      <p data-testid="passed-t">{passedT(t)}</p>
      <p data-testid="passed-t-key">{passedTAndKey(t, 'cart.items', { count: i })}</p>
      <p data-testid="alias-t">{alias('status.closed')}</p>
      <p data-testid="missing-key">{t(`errors.${REASONS[i % 2]}`)}</p>
      <p data-testid="missing-dynamic">{t.dynamic('errors.' + REASONS[i % 2], undefined, 'errors.')}</p>
      <button data-testid="reason-next" onClick={() => setI(i + 1)}>
        next reason
      </button>
    </section>
  )
}
