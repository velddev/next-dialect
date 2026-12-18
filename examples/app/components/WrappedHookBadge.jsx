'use client'
import { useState } from 'react'
import { useTranslations } from '../i18n/intl'

export default function WrappedHookBadge() {
  const t = useTranslations('wrapped')
  const [count, setCount] = useState(0)
  return (
    <p data-testid="wrapped-hook">
      {t('label')}{' '}
      <button onClick={() => setCount(count + 1)}>{t('clicks', { count })}</button>
    </p>
  )
}
