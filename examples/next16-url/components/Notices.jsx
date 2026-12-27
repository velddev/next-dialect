'use client'
import { useState } from 'react'
import { localeHref, t } from 'next-dialect'

export default function Notices() {
  const [name, setName] = useState('Ada')
  const [notice, setNotice] = useState('')
  const notify = async () => setNotice((await import('./notify')).notify())
  return (
    <section>
      <a data-testid="shop" href={localeHref('/shop')}>Shop</a>
      <p data-testid="greeting">{t('home.greeting', { name })}</p>
      <input aria-label="name" value={name} onChange={(e) => setName(e.target.value)} />
      <button data-testid="notify" onClick={notify}>
        {t('home.cta')}
      </button>
      <p data-testid="notice">{notice}</p>
    </section>
  )
}
