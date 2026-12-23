import { t } from 'next-dialect'
import Literals from '../../../components/Literals'

export const metadata = { title: 'Literals' }

export default function LiteralsPage() {
  return (
    <main>
      <p data-testid="outside-prefix-server">{t.dynamic('template.section', undefined, 'errors.')}</p>
      <Literals />
    </main>
  )
}
