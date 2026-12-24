import { t } from 'next-dialect'
import PlainMessages from '../../../components/PlainMessages'

export default function PlainPage() {
  return (
    <main>
      <h1>{t('plain.title')}</h1>
      <PlainMessages />
    </main>
  )
}
