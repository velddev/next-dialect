import { render, screen } from '@testing-library/react'
import { useRouter } from 'next/navigation'
import { t } from 'next-dialect'
import styles from './shelf.module.css'

jest.mock('next/navigation', () => ({ useRouter: jest.fn() }))

function Shelf() {
  const router = useRouter()
  return (
    <button className={styles.shelf} onClick={() => router.push('/')}>
      {t('basket.added')}
    </button>
  )
}

test('next/jest mocks and CSS modules work in a file that uses t', () => {
  const push = jest.fn()
  useRouter.mockReturnValue({ push })
  render(<Shelf />)
  const button = screen.getByText('Added')
  button.click()
  expect(button.className).toBe('shelf')
  expect(push).toHaveBeenCalledWith('/')
})
