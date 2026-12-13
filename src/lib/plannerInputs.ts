/**
 * Money-input parsing + the assumed take-home default.
 *
 * Planner values themselves live in AppState.planner (fault 42, see
 * lib/plannerSettings) — synced and backed up. The localStorage keys
 * below are legacy migration sources only; load/save helpers remain for
 * the migration tests and must not gain new callers.
 */

export const TAKE_HOME_KEY = 'mf-goal-tracker-take-home'
export const FIXED_OUTFLOWS_KEY = 'mf-goal-tracker-fixed-outflows'

/** Shown until the user sets their own take-home pay. */
export const DEFAULT_TAKE_HOME = 85000

export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): KeyValueStorage | null {
  try {
    return localStorage
  } catch {
    return null
  }
}

function loadNumber(
  key: string,
  fallback: number | null,
  storage: KeyValueStorage | null,
): number | null {
  try {
    const raw = storage?.getItem(key)
    if (raw == null || raw.trim() === '') return fallback
    const v = Number(raw)
    return Number.isFinite(v) && v >= 0 ? v : fallback
  } catch {
    return fallback
  }
}

export function loadTakeHome(storage: KeyValueStorage | null = defaultStorage()): number {
  return loadNumber(TAKE_HOME_KEY, DEFAULT_TAKE_HOME, storage) ?? DEFAULT_TAKE_HOME
}

export function saveTakeHome(
  value: number,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(TAKE_HOME_KEY, String(value))
  } catch {
    // ignore — in-memory state still updates
  }
}

export function loadFixedOutflows(
  storage: KeyValueStorage | null = defaultStorage(),
): number | null {
  return loadNumber(FIXED_OUTFLOWS_KEY, null, storage)
}

export function saveFixedOutflows(
  value: number | null,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  try {
    if (value == null) storage?.removeItem(FIXED_OUTFLOWS_KEY)
    else storage?.setItem(FIXED_OUTFLOWS_KEY, String(value))
  } catch {
    // ignore — in-memory state still updates
  }
}

export type MoneyInputResult =
  | { ok: true; value: number }
  | { ok: false; error: string }

/**
 * Validate a raw money input string. Accepts plain digits with optional
 * commas / ₹ / spaces (e.g. "88,000"); rejects empty, negative and
 * non-numeric input with a plain-language error. Never saves on error —
 * callers only persist when `ok` is true.
 */
export function parseMoneyInput(raw: string, label: string): MoneyInputResult {
  const cleaned = raw.replace(/[₹,\s]/g, '')
  if (cleaned === '') {
    return { ok: false, error: `Enter your ${label} in rupees, for example 88000.` }
  }
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return { ok: false, error: `${label} must be a number of rupees — no letters or minus sign.` }
  }
  const value = Number(cleaned)
  if (!Number.isFinite(value) || value < 0) {
    return { ok: false, error: `${label} cannot be negative.` }
  }
  return { ok: true, value: Math.round(value) }
}
