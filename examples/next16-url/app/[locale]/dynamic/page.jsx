import { t } from 'next-dialect'
import Demo from '../../../../app/components/Demo'

export const dynamic = 'force-dynamic'

export default function DynamicPage() {
  const other = t.locale === 'en' ? 'nl' : 'en'
  return (
    <main>
      <h1>{t('dynamic.title')}</h1>
      <p>{t('dynamic.renderedAt', { time: new Date().toISOString() })}</p>
      <Demo />
      <p>
        <a href={`/${other}/dynamic`}>{t('nav.switch')}</a>
      </p>
    </main>
  )
}
