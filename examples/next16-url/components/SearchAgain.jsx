'use client'

import { useState } from 'react'
import { t } from 'next-dialect'

export default function SearchAgain() {
  const [searched, setSearched] = useState(false)
  return (
    <button data-testid="search-again" onClick={() => setSearched(true)}>
      {searched ? t('notFound.searched') : t('notFound.retry')}
    </button>
  )
}
