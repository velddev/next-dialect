import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { t } from 'next-dialect'
import Basket from './Basket'
import ReceiptPage from '../app/[locale]/page'

const EDITED_TITLE = process.env.TESTING_APP_TITLE || 'Basket'
const text = (id) => screen.getByTestId(id).innerHTML
const renderIn = (locale, props) => {
  document.documentElement.lang = locale
  return render(<Basket count={2} kind="sweet" dynamicKey="basket.title" {...props} />)
}

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
})

test('the default locale is used until the document names one', () => {
  renderIn('')
  expect(screen.getByRole('heading').textContent).toBe(EDITED_TITLE)
  expect(screen.getByTitle(EDITED_TITLE).lang).toBe('en')
  expect(text('dynamic')).toBe(EDITED_TITLE)
  expect(text('value')).toBe('Hello Ada')
  expect(text('plural')).toBe('2 apples')
  expect(text('rich')).toBe('Read the <a href="/terms">terms</a>')
  expect(text('time')).toMatch(/^Picked at 9:00\sAM$/)
  expect(text('template')).toBe('Sweet')
})

test('the next test can render another locale', () => {
  renderIn('nl', { count: 1, kind: 'sour' })
  expect(screen.getByRole('heading').textContent).toBe('Mandje')
  expect(screen.getByTitle('Mandje').lang).toBe('nl')
  expect(text('dynamic')).toBe('Mandje')
  expect(text('value')).toBe('Hallo Ada')
  expect(text('plural')).toBe('1 appel')
  expect(text('rich')).toBe('Lees de <a href="/terms">voorwaarden</a>')
  expect(text('time')).toBe('Geplukt om 09:00')
  expect(text('template')).toBe('Zuur')
  expect(text('fallback')).toBe('Only in English')
})

test('event handlers read messages', () => {
  renderIn('nl')
  fireEvent.click(screen.getByRole('button'))
  expect(screen.getByRole('status').textContent).toBe('Toegevoegd')
})

test('tests can ask for the same messages', () => {
  renderIn('nl')
  expect(screen.getByRole('heading').textContent).toBe(t('basket.title'))
})

test('missing keys behave as in the app', async () => {
  renderIn('nl', { kind: 'bitter', dynamicKey: 'basket.unknown' })
  expect(text('template')).toBe('basket.kind.bitter')
  expect(text('dynamic')).toBe('basket.unknown')
  await expect(import('./Typo')).rejects.toThrow('Unknown message key "basket.titel"')
})

test('a locale the app does not have is rejected', () => {
  document.documentElement.lang = 'de'
  expect(() => t('basket.title')).toThrow('not one of the locales in withDialect: en, nl')
})

test('an async server component renders when the test awaits it', async () => {
  render(await ReceiptPage({ total: Promise.resolve(3) }))
  expect(screen.getByText('3 apples')).toBeTruthy()
})
