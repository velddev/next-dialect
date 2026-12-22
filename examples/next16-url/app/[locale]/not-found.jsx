import { t } from 'next-dialect'
import SearchAgain from '../../components/SearchAgain'

export async function generateMetadata() {
  return { title: t('notFound.title') }
}

export default function NotFound() {
  return (
    <main>
      <h1 data-testid="not-found">{t('notFound.title')}</h1>
      <p>{t('notFound.body')}</p>
      <SearchAgain />
    </main>
  )
}
