import type { AppState, Holding } from './types'
import { emptyState } from './seed'
import { allocationsFromBuckets, bucketsFromAllocations, migrateBucketShapes } from './buckets'
import { withSafeGoalDefaults } from './goals'
import { normalizePlanner } from './plannerSettings'
import { normalizePolicies } from './protection'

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
  // Batch 7: expenseBudgets and three write-only Holding fields were
  // deleted. Old saves/cloud docs/backups may still carry them — strip
  // them here so they load cleanly and never re-sync.
  delete (state as unknown as Record<string, unknown>).expenseBudgets
  state.holdings = state.holdings.map((h) => {
    const legacy = h as unknown as Record<string, unknown>
    if (!('yearlyContribution' in legacy) && !('bankAccountType' in legacy) && !('metalPriceUpdatedAt' in legacy)) {
      return h
    }
    const copy = { ...legacy }
    delete copy.yearlyContribution
    delete copy.bankAccountType
    delete copy.metalPriceUpdatedAt
    return copy as unknown as Holding
  })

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
  // Planner + moved side settings (faults 42/46/48): sanitize what is
  // there; absent stays absent so defaults/migration can fill it. An old
  // cloud doc or backup without these fields loads cleanly — never wiped.
  state.planner = normalizePlanner(state.planner)
  if (!Array.isArray(state.windfallSplits)) delete state.windfallSplits
  else {
    state.windfallSplits = state.windfallSplits.filter(
      (x) => x && typeof x.id === 'string' && Number.isFinite(x.percent),
    )
    if (state.windfallSplits.length === 0) delete state.windfallSplits
  }
  if (!Array.isArray(state.excludedSipIds)) delete state.excludedSipIds
  else state.excludedSipIds = state.excludedSipIds.filter((x) => typeof x === 'string')
  if (!state.investLinks || typeof state.investLinks !== 'object' || Array.isArray(state.investLinks)) {
    delete state.investLinks
  }
  if (state.preferredBroker !== 'groww' && state.preferredBroker !== 'indmoney') {
    delete state.preferredBroker
  }
  for (const key of ['buyListDone', 'cashOutDone'] as const) {
    const v = state[key]
    if (!v || typeof v !== 'object' || Array.isArray(v)) delete state[key]
  }
  // Protection policies: sanitize; absent (old saves) becomes empty list.
  state.policies = normalizePolicies(state.policies)
  // NAV snapshots: keep only numeric code -> {ISO date: positive nav},
  // capped at the newest 400 dates per scheme. Absent in old saves.
  if (!state.navSnapshots || typeof state.navSnapshots !== 'object' || Array.isArray(state.navSnapshots)) {
    delete state.navSnapshots
  } else {
    const clean: Record<string, Record<string, number>> = {}
    for (const [code, byDate] of Object.entries(state.navSnapshots)) {
      if (!/^\d+$/.test(code) || !byDate || typeof byDate !== 'object') continue
      const rows = Object.entries(byDate as Record<string, unknown>)
        .filter(([d, n]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && typeof n === 'number' && Number.isFinite(n) && n > 0)
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-400)
      if (rows.length > 0) clean[code] = Object.fromEntries(rows) as Record<string, number>
    }
    if (Object.keys(clean).length > 0) state.navSnapshots = clean
    else delete state.navSnapshots
  }
  if (typeof state.navGapCheckedThrough !== 'string') delete state.navGapCheckedThrough
  // exportedAt belongs to the backup file, never to live state.
  delete (state as unknown as Record<string, unknown>).exportedAt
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

/**
 * Backup export (fault 46): the whole AppState — holdings, goals,
 * buckets, planner inputs and the moved side settings — plus an
 * exportedAt stamp so restore can say "saved <date>".
 */
export function exportJson(state: AppState, now: Date = new Date()): string {
  return JSON.stringify({ ...state, exportedAt: now.toISOString() }, null, 2)
}

/**
 * Duplicate ids inside one collection (fault 46): every find(id) would
 * silently resolve to the first copy, so splits/edits could land on the
 * wrong record. Report them plainly instead of importing a hybrid.
 */
export function duplicateIds(items: { id?: unknown }[] | undefined): string[] {
  const seen = new Set<string>()
  const dupes = new Set<string>()
  for (const item of items ?? []) {
    if (!item || typeof item.id !== 'string') continue
    if (seen.has(item.id)) dupes.add(item.id)
    seen.add(item.id)
  }
  return [...dupes]
}

export function importJson(text: string): AppState {
  const raw = JSON.parse(text) as AppState
  const normalized = normalizeAppState(raw)
  if (!normalized) {
    throw new Error('That file is not a Goal Tracker backup (expected version 1).')
  }
  const problems: string[] = []
  const dupeHoldings = duplicateIds(raw.holdings)
  if (dupeHoldings.length > 0) {
    problems.push(`${dupeHoldings.length} holding id${dupeHoldings.length === 1 ? ' appears' : 's appear'} more than once`)
  }
  const dupeGoals = duplicateIds(raw.goals)
  if (dupeGoals.length > 0) {
    problems.push(`${dupeGoals.length} goal id${dupeGoals.length === 1 ? ' appears' : 's appear'} more than once`)
  }
  const dupePolicies = duplicateIds(raw.policies)
  if (dupePolicies.length > 0) {
    problems.push(`${dupePolicies.length} policy id${dupePolicies.length === 1 ? ' appears' : 's appear'} more than once`)
  }
  const dupeBuckets = duplicateIds(raw.buckets)
  if (dupeBuckets.length > 0) {
    problems.push(`${dupeBuckets.length} bucket id${dupeBuckets.length === 1 ? ' appears' : 's appear'} more than once`)
  }
  if (problems.length > 0) {
    throw new Error(
      `This backup looks damaged: ${problems.join('; ')}. Nothing was restored — export a fresh backup from the device that has your data.`,
    )
  }
  return normalized
}

export function clearState(storage: StorageLike = defaultStorage()): void {
  storage.removeItem(KEY)
}
