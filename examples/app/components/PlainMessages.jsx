'use client'
import { useState } from 'react'
import Link from 'next/link'
import { t } from 'next-dialect'

export default function PlainMessages() {
  const [opened, setOpened] = useState(false)
  return (
    <section>
      <p data-testid="plain-visitor">{t('plain.visitor', { name: 'Ada' })}</p>
      <button data-testid="plain-toggle" onClick={() => setOpened(!opened)}>
        {opened ? t('plain.opened') : t('plain.open')}
      </button>
      <Link href={`/${t.locale}`} prefetch={false} data-testid="formatted-link">
        {t('plain.home')}
      </Link>
    </section>
  )
}
