import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { t } from 'next-dialect'
import { useMemo } from 'react'
import { summary } from './summary.cjs'
import Basket from './Basket'
import { labelOutsidePrefix, labels, labelWithPrefix, localeOfLabels, richLabel } from './labels'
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

test('a hook and a CommonJS helper see changes to the document locale', () => {
  const { result, rerender } = renderHook(() => useMemo(() => summary(2), [t.locale]))
  expect(result.current).toEqual(['en', '2 apples', 'Added'])
  document.documentElement.lang = 'nl'
  rerender()
  expect(result.current).toEqual(['nl', '2 appels', 'Toegevoegd'])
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

test('a module without "use client" can compute keys, as server code can in the app', () => {
  document.documentElement.lang = 'nl'
  expect(labels()).toEqual(['Mandje', '2 appels', 'basket.unknown'])
  expect(render(richLabel('terms')).container.innerHTML).toBe('Lees de <b>voorwaarden</b>')
  expect(localeOfLabels()).toBe('nl')
})

test('a message read while a module loads follows the locale after a module reset', async () => {
  const runner = typeof vi === 'undefined' ? jest : vi
  const load = async () => {
    runner.resetModules()
    return (await import('./heading')).heading
  }
  expect(await load()).toBe(EDITED_TITLE)
  document.documentElement.lang = 'nl'
  expect(await load()).toBe('Mandje')
})

test('a key outside the prefix given to t.dynamic counts as missing', () => {
  const reported = []
  const consoleError = console.error
  console.error = (message) => reported.push(message)
  try {
    expect(t('shop.name')).toBe('Shop')
    renderIn('', { dynamicKey: 'shop.name' })
    expect(text('dynamic')).toBe('shop.name')
    expect(labelWithPrefix('added')).toBe('Added')
    expect(labelOutsidePrefix()).toBe('shop.name')
  } finally {
    console.error = consoleError
  }
  expect(reported).toEqual([expect.stringContaining('MISSING_MESSAGE: no message for key "shop.name" (locale "en"')])
})
