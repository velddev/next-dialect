import { t } from 'next-dialect'

export default function LocaleTemplate({ children }) {
  return (
    <>
      <p data-testid="template">{t('template.section')}</p>
      {children}
    </>
  )
}
