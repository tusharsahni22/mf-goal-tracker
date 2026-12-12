import type { AppState } from './types'
import { emptyState } from './seed'
import { bucketsFromAllocations, migrateBucketShapes } from './buckets'
import { withSafeGoalDefaults } from './goals'

// v2 storage key — v1 stored the 29 Nov 2026 seed as the default, which v2
// removes. A fresh v2 install starts EMPTY; old v1 data is not carried over.
const KEY = 'mf-goal-tracker-v2'

export function loadState(): AppState {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return emptyState()
    const parsed = JSON.parse(raw) as AppState
    if (parsed.version !== 1 || !Array.isArray(parsed.holdings) || !Array.isArray(parsed.goals)) {
      return emptyState()
    }
    // v2 additions — older saves (v1, pre-expense-tracker) get empty defaults.
    if (!Array.isArray(parsed.expenses)) parsed.expenses = []
    if (parsed.expenseBudgets == null || typeof parsed.expenseBudgets !== 'object') {
      parsed.expenseBudgets = {}
    }
    // Buckets: migrate the old whole-fund shape (holdingIds) to % members, and
    // build buckets from existing goal allocations when a save predates buckets
    // entirely — never drop the goal links the user already made.
    if (!Array.isArray(parsed.buckets)) parsed.buckets = []
    else parsed.buckets = migrateBucketShapes(parsed.buckets)
    if (parsed.buckets.length === 0 && parsed.holdings.length > 0 && parsed.goals.length > 0) {
      parsed.buckets = bucketsFromAllocations(parsed.allocations ?? {}, parsed.holdings, parsed.goals)
    }
    if (!Array.isArray(parsed.navFailedFunds)) parsed.navFailedFunds = []
    if (!Array.isArray(parsed.goalEvents)) parsed.goalEvents = []
    if (!Array.isArray(parsed.checkIns)) parsed.checkIns = []
    parsed.goals = withSafeGoalDefaults(parsed.goals)
    return parsed
  } catch {
    return emptyState()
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
  // v2 additions — older saves get empty defaults.
  if (!Array.isArray(parsed.expenses)) parsed.expenses = []
  if (parsed.expenseBudgets == null || typeof parsed.expenseBudgets !== 'object') {
    parsed.expenseBudgets = {}
  }
  if (!Array.isArray(parsed.buckets)) parsed.buckets = []
  else parsed.buckets = migrateBucketShapes(parsed.buckets)
  if (parsed.buckets.length === 0 && parsed.holdings.length > 0 && parsed.goals.length > 0) {
    parsed.buckets = bucketsFromAllocations(parsed.allocations ?? {}, parsed.holdings, parsed.goals)
  }
  if (!Array.isArray(parsed.navFailedFunds)) parsed.navFailedFunds = []
  if (!Array.isArray(parsed.goalEvents)) parsed.goalEvents = []
  if (!Array.isArray(parsed.checkIns)) parsed.checkIns = []
  parsed.goals = withSafeGoalDefaults(parsed.goals)
  return parsed
}

export function clearState(): void {
  localStorage.removeItem(KEY)
}
