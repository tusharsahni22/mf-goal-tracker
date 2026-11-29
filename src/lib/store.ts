import type { AppState } from './types'
import { seedState } from './seed'

const KEY = 'mf-goal-tracker-v1'

export function loadState(): AppState {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return seedState()
    const parsed = JSON.parse(raw) as AppState
    if (parsed.version !== 1 || !Array.isArray(parsed.holdings) || !Array.isArray(parsed.goals)) {
      return seedState()
    }
    return parsed
  } catch {
    return seedState()
  }
}

export function saveState(state: AppState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // Storage full / private mode — data stays in memory for this session.
  }
}

export function exportJson(state: AppState): string {
  return JSON.stringify(state, null, 2)
}

export function importJson(text: string): AppState {
  const parsed = JSON.parse(text) as AppState
  if (parsed.version !== 1 || !Array.isArray(parsed.holdings) || !Array.isArray(parsed.goals)) {
    throw new Error('That file is not a Goal Tracker backup (expected version 1).')
  }
  return parsed
}

export function clearState(): void {
  localStorage.removeItem(KEY)
}
