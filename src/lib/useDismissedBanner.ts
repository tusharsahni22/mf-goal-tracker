import { useState } from 'react'

/**
 * One-time dismissible banner. Dismissal persists in localStorage so a
 * banner the user has already seen never comes back. Key is namespaced.
 */
export function useDismissedBanner(key: string): [dismissed: boolean, dismiss: () => void] {
  const storageKey = `mf-goal-tracker-dismissed:${key}`
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey) === '1'
    } catch {
      return false
    }
  })
  const dismiss = () => {
    try {
      localStorage.setItem(storageKey, '1')
    } catch {
      // ignore
    }
    setDismissed(true)
  }
  return [dismissed, dismiss]
}
