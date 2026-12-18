import { getTranslations } from 'next-intl/server'
import CompatWidget from '../../../../app/components/CompatWidget'

export default async function CompatPage() {
  const t = await getTranslations('compat')
  return (
    <main>
      <h1 data-testid="compat-server-title">{t('serverTitle')}</h1>
      <CompatWidget />
    </main>
  )
}
