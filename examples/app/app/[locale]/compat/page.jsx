import { getTranslations } from 'next-intl/server'
import CompatWidget from '../../../components/CompatWidget'
import WrappedHookBadge from '../../../components/WrappedHookBadge'

export async function generateMetadata({ params }) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'compat' })
  return { title: t('metaTitle') }
}

export default async function CompatPage() {
  const t = await getTranslations('compat')
  return (
    <main>
      <h1 data-testid="compat-server-title">{t('serverTitle')}</h1>
      <p data-testid="compat-server-items">{t('items', { count: 3 })}</p>
      <p data-testid="compat-server-raw">{t.raw('rawText')}</p>
      <p data-testid="compat-server-fallback">{t('onlyEn')}</p>
      <CompatWidget />
      <WrappedHookBadge />
    </main>
  )
}
