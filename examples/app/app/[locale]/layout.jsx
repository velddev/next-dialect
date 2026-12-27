export function generateStaticParams() {
  return [{ locale: 'en' }, { locale: 'nl' }]
}
export const dynamicParams = false

// No i18n wiring: the next-dialect compiler binds the locale and mounts
// its provider around this layout automatically.
export { default } from '../../components/RootLayout'
