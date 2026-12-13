import type { AppState } from './types'
import { emptyState } from './seed'
import { allocationsFromBuckets, bucketsFromAllocations, migrateBucketShapes } from './buckets'
import { withSafeGoalDefaults } from './goals'

// v2 storage key — v1 stored the 29 Nov 2026 seed as the default, which v2
// removes. A fresh v2 install starts EMPTY; old v1 data is not carried over.
const KEY = 'mf-goal-tracker-v2'
export const CORRUPT_BACKUP_PREFIX = `${KEY}-corrupt-`

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): StorageLike {
  return localStorage
}

/**
 * Normalize a parsed/cloud/imported state without resurrecting deleted data.
 *
 * Legacy saves predate buckets: when `buckets` is absent, or when an old save
 * has empty buckets + allocations and no explicit marker, buckets are rebuilt
 * once from allocations. Once `bucketsInitialized` is true, an empty bucket
 * list is an explicit user choice and stays empty forever.
 *
 * The legacy pre-combine snapshot is stripped: combine is view-only now, and
 * restoring that stale snapshot could wipe intervening edits.
 */
export function normalizeAppState(input: unknown): AppState | null {
  if (!input || typeof input !== 'object') return null
  const parsed = input as AppState
  if (parsed.version !== 1 || !Array.isArray(parsed.holdings) || !Array.isArray(parsed.goals)) {
    return null
  }
  const state: AppState = { ...parsed }
  if (!state.allocations || typeof state.allocations !== 'object' || Array.isArray(state.allocations)) {
    state.allocations = {}
  }
  if (!Array.isArray(state.expenses)) state.expenses = []
  if (state.expenseBudgets == null || typeof state.expenseBudgets !== 'object') {
    state.expenseBudgets = {}
  }

  const bucketsWereAbsent = !Array.isArray(state.buckets)
  state.buckets = bucketsWereAbsent ? [] : migrateBucketShapes(state.buckets as unknown[])
  const legacyEmptyBuckets =
    state.buckets.length === 0 &&
    state.bucketsInitialized !== true &&
    state.holdings.length > 0 &&
    state.goals.length > 0 &&
    Object.values(state.allocations).some((row) =>
      Object.values(row ?? {}).some((pct) => Number(pct) > 0),
    )
  if (bucketsWereAbsent || legacyEmptyBuckets) {
    state.buckets = bucketsFromAllocations(state.allocations, state.holdings, state.goals)
  }
  state.bucketsInitialized = true
  state.allocations = allocationsFromBuckets(state.buckets, state.holdings, state.goals)

  if (!Array.isArray(state.navFailedFunds)) state.navFailedFunds = []
  if (!Array.isArray(state.goalEvents)) state.goalEvents = []
  if (!Array.isArray(state.checkIns)) state.checkIns = []
  if (!state.nominees || typeof state.nominees !== 'object' || Array.isArray(state.nominees)) {
    state.nominees = {}
  }
  state.goals = withSafeGoalDefaults(state.goals)
  state.preCombine = null
  return state
}

export interface LoadStateResult {
  state: AppState
  /** Plain-language recovery message when the saved data could not be read. */
  recoveryMessage?: string
  /** localStorage key holding the quarantined unreadable payload, if saved. */
  quarantinedKey?: string
  /** Raw unreadable payload, kept so the user can download it for recovery. */
  corruptRaw?: string
}

export function loadStateResult(storage: StorageLike = defaultStorage()): LoadStateResult {
  let raw: string | null = null
  try {
    raw = storage.getItem(KEY)
  } catch {
    return {
      state: emptyState(),
      recoveryMessage:
        'Your saved data on this device could not be read. Nothing was overwritten — sign in to load your cloud copy, or restore a backup.',
    }
  }
  if (!raw) return { state: emptyState() }

  try {
    const normalized = normalizeAppState(JSON.parse(raw))
    if (!normalized) throw new Error('Saved data has an unexpected shape.')
    return { state: normalized }
  } catch {
    // Quarantine first. The unreadable payload is evidence and may be
    // recoverable by hand; it must never be silently overwritten with empty.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const quarantinedKey = `${CORRUPT_BACKUP_PREFIX}${stamp}`
    try {
      storage.setItem(quarantinedKey, raw)
      return {
        state: emptyState(),
        quarantinedKey,
        corruptRaw: raw,
        recoveryMessage:
          'Your saved data on this device could not be read, so the app started empty. The unreadable copy was kept safely on this device — sign in to load your cloud copy, or restore a backup.',
      }
    } catch {
      return {
        state: emptyState(),
        corruptRaw: raw,
        recoveryMessage:
          'Your saved data on this device could not be read and could not be copied aside. Download the recovery file before making changes, or sign in to load your cloud copy.',
      }
    }
  }
}

export function loadState(): AppState {
  return loadStateResult().state
}

export interface SaveStateResult {
  ok: boolean
  error?: string
}

export function saveStateResult(
  state: AppState,
  storage: StorageLike = defaultStorage(),
): SaveStateResult {
  try {
    storage.setItem(KEY, JSON.stringify(state))
    return { ok: true }
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error && /quota|storage/i.test(e.message)
          ? 'This device is out of storage space, so the latest changes could not be saved here. Free up space or export a backup now.'
          : 'The latest changes could not be saved on this device. Export a backup now so nothing is lost.',
    }
  }
}

export function saveState(state: AppState): boolean {
  return saveStateResult(state).ok
}

export function exportJson(state: AppState): string {
  return JSON.stringify(state, null, 2)
}

export function importJson(text: string): AppState {
  const normalized = normalizeAppState(JSON.parse(text))
  if (!normalized) {
    throw new Error('That file is not a Goal Tracker backup (expected version 1).')
  }
  return normalized
}

export function clearState(storage: StorageLike = defaultStorage()): void {
  storage.removeItem(KEY)
}
