import type { AppState, McAssumptions, PlannerSettings } from './types'
import { DEFAULT_TAKE_HOME, type KeyValueStorage } from './plannerInputs'

/**
 * Planner settings in AppState (fault 42).
 *
 * Take-home, fixed outflows, monthly expense, retire/plan-to ages,
 * inflation, Monte Carlo assumptions, term cover, the retirement SIP
 * override and the tax-slab choice used to live in scattered localStorage
 * keys: they never synced, were missing from backups, and leaked into the
 * next account on sign-out. They now live in `state.planner`, which syncs
 * and backs up with everything else. Date of birth's one home is
 * `state.dateOfBirth`.
 *
 * Migration: on first load after this change, any legacy localStorage
 * values are folded into AppState (only into fields the state does not
 * already carry), so nothing a user typed ever resets. An old cloud doc
 * or backup without `planner` loads with defaults and keeps the migrated
 * local values (see mergePlannerOnCloudApply).
 */

export const DEFAULT_MONTHLY_EXPENSE = 50_000
export const DEFAULT_RETIRE_AGE = 50
export const DEFAULT_PLAN_TO_AGE = 85
export const DEFAULT_INFLATION_PCT = 6
export const DEFAULT_SLAB_RATE = 0.3
export const DEFAULT_DATE_OF_BIRTH = '2000-07-22'

export const DEFAULT_MC: McAssumptions = {
  equity: { returnPct: 11, volPct: 15 },
  debt: { returnPct: 6, volPct: 3 },
  gold: { returnPct: 8, volPct: 12 },
}

/** Legacy localStorage keys folded into AppState by the migration. */
export const LEGACY_PLANNER_KEYS = [
  'mf-goal-tracker-take-home',
  'mf-goal-tracker-fixed-outflows',
  'mf-goal-tracker-monthly-expense',
  'mf-goal-tracker-retire-age',
  'mf-goal-tracker-inflation-pct',
  'mf-goal-tracker-dob',
  'mf-goal-tracker-mc-assumptions',
  'mf-goal-tracker-money-saver-term-cover',
  'mf-goal-tracker-retirement-sip-override',
  'mf-goal-tracker-windfall-splits',
  'mf-goal-tracker-excluded-sips',
  'mf-goal-tracker-invest-links',
  'mf-goal-tracker-preferred-broker',
] as const

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

function moneyOrNull(v: unknown): number | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  const n = num(v)
  return n != null && n >= 0 ? Math.round(n) : undefined
}

function ranged(v: unknown, min: number, max: number): number | undefined {
  const n = num(v)
  return n != null && n >= min && n <= max ? n : undefined
}

export function normalizeMcAssumptions(raw: unknown): McAssumptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out = {} as McAssumptions
  for (const cls of ['equity', 'debt', 'gold'] as const) {
    const c = r[cls] as Record<string, unknown> | undefined
    const returnPct = c ? ranged(c.returnPct, -20, 40) : undefined
    const volPct = c ? ranged(c.volPct, 0, 80) : undefined
    if (returnPct === undefined || volPct === undefined) return undefined
    out[cls] = { returnPct, volPct }
  }
  return out
}

/** Sanitize a planner object from storage/cloud/backup. Unknown or
 *  out-of-range fields drop back to "never set" — never to a wrong value. */
export function normalizePlanner(raw: unknown): PlannerSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const r = raw as Record<string, unknown>
  const p: PlannerSettings = {}
  const takeHome = moneyOrNull(r.takeHome)
  if (takeHome !== undefined) p.takeHome = takeHome
  const fixedOutflows = moneyOrNull(r.fixedOutflows)
  if (fixedOutflows !== undefined) p.fixedOutflows = fixedOutflows
  const monthlyExpense = moneyOrNull(r.monthlyExpense)
  if (monthlyExpense !== undefined) p.monthlyExpense = monthlyExpense
  const termCover = moneyOrNull(r.termCover)
  if (termCover !== undefined) p.termCover = termCover
  const aimMultiple = ranged(r.termCoverAimMultiple, 1, 50)
  if (aimMultiple !== undefined) p.termCoverAimMultiple = aimMultiple
  const sipOverride = moneyOrNull(r.retirementSipOverride)
  if (sipOverride !== undefined) p.retirementSipOverride = sipOverride
  const retireAge = ranged(r.retireAge, 30, 90)
  if (retireAge !== undefined) p.retireAge = Math.round(retireAge)
  const planToAge = ranged(r.planToAge, 40, 110)
  if (planToAge !== undefined) p.planToAge = Math.round(planToAge)
  const inflationPct = ranged(r.inflationPct, 0, 20)
  if (inflationPct !== undefined) p.inflationPct = inflationPct
  const slabRate = ranged(r.slabRate, 0, 0.5)
  if (slabRate !== undefined) p.slabRate = slabRate
  const mc = normalizeMcAssumptions(r.mcAssumptions)
  if (mc) p.mcAssumptions = mc
  return p
}

export interface EffectivePlanner {
  takeHome: number
  takeHomeIsAssumed: boolean
  fixedOutflows: number | null
  monthlyExpense: number
  monthlyExpenseIsAssumed: boolean
  retireAge: number
  planToAge: number
  inflationPct: number
  mcAssumptions: McAssumptions
  termCover: number | null
  termCoverAimMultiple: number
  retirementSipOverride: number | null
  slabRate: number
}

/**
 * The one set of defaults every screen uses (fault 48: take-home default
 * semantics used to differ per screen — ₹85,000 assumed on Home/Expenses,
 * "not set" in Money saver). Unset take-home/expense resolve to the same
 * labelled assumed value everywhere; `*IsAssumed` says when to label it.
 */
export function effectivePlanner(planner: PlannerSettings | undefined): EffectivePlanner {
  const p = planner ?? {}
  return {
    takeHome: p.takeHome != null && p.takeHome > 0 ? p.takeHome : DEFAULT_TAKE_HOME,
    takeHomeIsAssumed: !(p.takeHome != null && p.takeHome > 0),
    fixedOutflows: p.fixedOutflows ?? null,
    monthlyExpense:
      p.monthlyExpense != null && p.monthlyExpense > 0 ? p.monthlyExpense : DEFAULT_MONTHLY_EXPENSE,
    monthlyExpenseIsAssumed: !(p.monthlyExpense != null && p.monthlyExpense > 0),
    retireAge: p.retireAge ?? DEFAULT_RETIRE_AGE,
    planToAge: Math.max(p.planToAge ?? DEFAULT_PLAN_TO_AGE, (p.retireAge ?? DEFAULT_RETIRE_AGE) + 1),
    inflationPct: p.inflationPct ?? DEFAULT_INFLATION_PCT,
    mcAssumptions: p.mcAssumptions ?? DEFAULT_MC,
    termCover: p.termCover ?? null,
    termCoverAimMultiple:
      p.termCoverAimMultiple != null && p.termCoverAimMultiple > 0 ? p.termCoverAimMultiple : 15,
    retirementSipOverride: p.retirementSipOverride ?? null,
    slabRate: p.slabRate ?? DEFAULT_SLAB_RATE,
  }
}

function readJson(storage: KeyValueStorage, key: string): unknown {
  try {
    const raw = storage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export interface LegacyMigration {
  planner: PlannerSettings
  dateOfBirth?: string
  windfallSplits?: AppState['windfallSplits']
  excludedSipIds?: string[]
  investLinks?: Record<string, Partial<Record<'groww' | 'indmoney', string>>>
  preferredBroker?: 'groww' | 'indmoney'
  buyListDone?: Record<string, Record<string, boolean>>
  cashOutDone?: Record<string, Record<string, boolean>>
  /** True when any legacy value was found (so the caller persists + cleans). */
  found: boolean
}

/**
 * Read every legacy side key into AppState-shaped values. Only fields the
 * current state does not already carry should be applied by the caller —
 * state (synced/backed up) always wins over a stale device key.
 * `keys` lets tests pass a fake key list for the prefixed done-tick keys.
 */
export function readLegacyPlanner(
  storage: KeyValueStorage,
  allKeys: string[] = [],
): LegacyMigration {
  const planner: PlannerSettings = {}
  let found = false
  const take = (key: string): string | null => {
    try {
      const v = storage.getItem(key)
      if (v != null && v.trim() !== '') found = true
      return v
    } catch {
      return null
    }
  }
  const takeHome = num(take('mf-goal-tracker-take-home'))
  if (takeHome != null && takeHome > 0) planner.takeHome = Math.round(takeHome)
  const fixed = num(take('mf-goal-tracker-fixed-outflows'))
  if (fixed != null && fixed >= 0) planner.fixedOutflows = Math.round(fixed)
  const expense = num(take('mf-goal-tracker-monthly-expense'))
  if (expense != null && expense > 0) planner.monthlyExpense = Math.round(expense)
  const retireAge = num(take('mf-goal-tracker-retire-age'))
  if (retireAge != null && retireAge >= 30 && retireAge <= 90) planner.retireAge = Math.round(retireAge)
  const inflation = num(take('mf-goal-tracker-inflation-pct'))
  if (inflation != null && inflation >= 0 && inflation <= 20) planner.inflationPct = inflation
  const cover = num(take('mf-goal-tracker-money-saver-term-cover'))
  if (cover != null && cover > 0) planner.termCover = Math.round(cover)
  const sipOverride = num(take('mf-goal-tracker-retirement-sip-override'))
  if (sipOverride != null && sipOverride >= 0) planner.retirementSipOverride = Math.round(sipOverride)
  const mc = normalizeMcAssumptions(readJson(storage, 'mf-goal-tracker-mc-assumptions'))
  if (mc) {
    planner.mcAssumptions = mc
    found = true
  }
  const dobRaw = take('mf-goal-tracker-dob')
  const dateOfBirth =
    dobRaw && /^\d{4}-\d{2}-\d{2}$/.test(dobRaw.trim()) ? dobRaw.trim() : undefined

  const windfallRaw = readJson(storage, 'mf-goal-tracker-windfall-splits')
  const windfallSplits = Array.isArray(windfallRaw)
    ? windfallRaw.filter(
        (x): x is NonNullable<AppState['windfallSplits']>[number] =>
          Boolean(x) && typeof x === 'object' && typeof x.id === 'string' && num(x.percent) != null,
      )
    : undefined
  if (windfallSplits?.length) found = true

  const excludedRaw = readJson(storage, 'mf-goal-tracker-excluded-sips')
  const excludedSipIds = Array.isArray(excludedRaw)
    ? excludedRaw.filter((x): x is string => typeof x === 'string')
    : undefined
  if (excludedSipIds?.length) found = true

  const linksRaw = readJson(storage, 'mf-goal-tracker-invest-links')
  const investLinks =
    linksRaw && typeof linksRaw === 'object' && !Array.isArray(linksRaw)
      ? (Object.fromEntries(
          Object.entries(linksRaw as Record<string, unknown>).filter(
            (e) => e[1] != null && typeof e[1] === 'object',
          ),
        ) as LegacyMigration['investLinks'])
      : undefined
  if (investLinks && Object.keys(investLinks).length > 0) found = true

  const brokerRaw = take('mf-goal-tracker-preferred-broker')
  const preferredBroker =
    brokerRaw === 'indmoney' ? 'indmoney' : brokerRaw === 'groww' ? 'groww' : undefined

  const buyListDone: Record<string, Record<string, boolean>> = {}
  const cashOutDone: Record<string, Record<string, boolean>> = {}
  for (const key of allKeys) {
    const buy = /^mf-goal-tracker-buylist-(.+)$/.exec(key)
    const cash = /^mf-goal-tracker-cashout-(.+)$/.exec(key)
    if (!buy && !cash) continue
    const parsed = readJson(storage, key)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const ticks = Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (e): e is [string, boolean] => typeof e[1] === 'boolean',
      ),
    )
    if (buy) buyListDone[buy[1]] = ticks
    if (cash) cashOutDone[cash[1]] = ticks
    found = true
  }

  return {
    planner,
    dateOfBirth,
    windfallSplits: windfallSplits?.length ? windfallSplits : undefined,
    excludedSipIds: excludedSipIds?.length ? excludedSipIds : undefined,
    investLinks:
      investLinks && Object.keys(investLinks).length > 0 ? investLinks : undefined,
    preferredBroker,
    buyListDone: Object.keys(buyListDone).length ? buyListDone : undefined,
    cashOutDone: Object.keys(cashOutDone).length ? cashOutDone : undefined,
    found,
  }
}

/**
 * Fold a legacy migration into a state, filling ONLY fields the state does
 * not already carry. Existing state values (synced/backed up) always win.
 * Returns the same state object when there is nothing to add.
 */
export function applyLegacyMigration(state: AppState, m: LegacyMigration): AppState {
  if (!m.found) return state
  const planner: PlannerSettings = { ...m.planner, ...(state.planner ?? {}) }
  // Explicit nulls in state mean "user cleared it" — they win over legacy.
  const next: AppState = { ...state, planner }
  if (!next.dateOfBirth && m.dateOfBirth) next.dateOfBirth = m.dateOfBirth
  if (!next.windfallSplits && m.windfallSplits) next.windfallSplits = m.windfallSplits
  if (!next.excludedSipIds && m.excludedSipIds) next.excludedSipIds = m.excludedSipIds
  if (!next.investLinks && m.investLinks) next.investLinks = m.investLinks
  if (!next.preferredBroker && m.preferredBroker) next.preferredBroker = m.preferredBroker
  if (!next.buyListDone && m.buyListDone) next.buyListDone = m.buyListDone
  if (!next.cashOutDone && m.cashOutDone) next.cashOutDone = m.cashOutDone
  return next
}

/**
 * Cloud-apply merge (migration safety): an old cloud doc written before
 * fault 42 has no planner — applying it must not wipe the values this
 * device just migrated. Fields the cloud carries win; fields it lacks
 * keep the local value, and the caller marks the state dirty so the
 * merged planner pushes back up. Same for the other moved side settings
 * and date of birth.
 */
export function mergeMovedSettings(cloud: AppState, local: AppState): AppState {
  const next: AppState = { ...cloud }
  const planner: PlannerSettings = { ...(local.planner ?? {}), ...(cloud.planner ?? {}) }
  if (Object.keys(planner).length > 0) next.planner = planner
  if (!next.dateOfBirth && local.dateOfBirth) next.dateOfBirth = local.dateOfBirth
  if (!next.windfallSplits && local.windfallSplits) next.windfallSplits = local.windfallSplits
  if (!next.excludedSipIds && local.excludedSipIds) next.excludedSipIds = local.excludedSipIds
  if (!next.investLinks && local.investLinks) next.investLinks = local.investLinks
  if (!next.preferredBroker && local.preferredBroker) next.preferredBroker = local.preferredBroker
  if (!next.buyListDone && local.buyListDone) next.buyListDone = local.buyListDone
  if (!next.cashOutDone && local.cashOutDone) next.cashOutDone = local.cashOutDone
  return next
}

/** Device-only preferences that are not user data and survive sign-out. */
const DEVICE_PREF_KEYS = new Set(['mf-goal-tracker-theme', 'mf-goal-tracker-haptics'])

/**
 * Sign-out / restore cleanup (faults 42 + 46): remove every user-data key
 * this app owns so the next account (or a restored backup) never inherits
 * pay, expenses, DOB, nominees, ticks or dismissals. Theme and haptics are
 * device preferences, not user data, and stay. Returns removed keys.
 */
export function clearUserLocalKeys(
  storage: KeyValueStorage & { keys?: () => string[] },
  allKeys?: string[],
): string[] {
  const keys = allKeys ?? storage.keys?.() ?? [...LEGACY_PLANNER_KEYS]
  const removed: string[] = []
  for (const key of keys) {
    if (DEVICE_PREF_KEYS.has(key)) continue
    if (key.startsWith('mf-goal-tracker-') || key.startsWith('mf_notif') || key === 'mf-goal-tracker-v2') {
      try {
        storage.removeItem(key)
        removed.push(key)
      } catch {
        // ignore — sign-out still proceeds
      }
    }
  }
  return removed
}

/** All localStorage keys, for the prefixed-key sweeps above. */
export function allLocalKeys(): string[] {
  try {
    return Object.keys(localStorage)
  } catch {
    return []
  }
}
