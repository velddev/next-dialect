import { createContext } from 'react'

export const __Ctx = createContext({ locale: '', messages: null })

export let clientState = null
export function __setClientState(locale, messages) {
  clientState = { locale, messages: messages || null }
}
