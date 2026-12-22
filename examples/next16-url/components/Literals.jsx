'use client'
import { useState } from 'react'
import { t } from 'next-dialect'

function heading() {
  return t('shop.title')
}
const columns = [{ heading }]

function stockLabel(kind) {
  switch (kind) {
    case t('shop.inStock'):
      return 'first'
    case t('shop.soldOut') + '!':
      return 'second'
    default:
      return typeof t('shop.title')
  }
}

function lettersOf() {
  const letters = []
  for (const letter of t('shop.title')) letters.push(letter)
  return letters.join('-')
}

const positions = (count) => ({
  returned: columns.map((column) => column.heading()).join(),
  cases: [t('shop.inStock'), t('shop.soldOut') + '!', count].map(stockLabel).join(),
  of: lettersOf(),
  in: String(t('shop.title') in { Shop: 1, Winkel: 1 }),
  key: Object.keys({ [t('shop.inStock')]: 1, [`${t('shop.soldOut')} (x)`]: 2 }).join(),
  single: 'it\'s "' + t('shop.title') + '"',
  double: "`${" + t('shop.title') + "}` \\ \n\t</script>é\u2028\0" + '1',
  several: `${t('shop.inStock')} / ${t('shop.soldOut')} [${t.locale}]`,
  leading: t('shop.title') + ': ' + count + ' ' + t('shop.inStock') + '.',
})

export default function Literals() {
  const [count, setCount] = useState(1)
  return (
    <section>
      <button title={`${t('shop.title')} (${count})`} data-testid="literal-title" onClick={() => setCount(count + 1)}>
        +1
      </button>
      <a href={`/${t.locale}/shop`} data-testid="literal-link">
        {t('nav.shop')}
      </a>
      <p data-testid="outside-prefix-client">{t.dynamic('template.section', undefined, 'errors.')}</p>
      <p data-testid="literal-positions">{JSON.stringify(positions(count))}</p>
    </section>
  )
}
