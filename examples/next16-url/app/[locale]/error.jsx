'use client'

export default function DialectError({ error }) {
  return <p data-testid="dialect-error">{error.message}</p>
}
