import { t } from 'next-dialect'

export default function StreamedTemplate({ children }) {
  return (
    <section>
      <p data-testid="streamed-template">{t('template.streamed')}</p>
      {children}
    </section>
  )
}
