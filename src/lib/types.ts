export interface Tx {
  date: string // YYYY-MM-DD
  amount: number // +purchase / SIP in, -redemption out
  units?: number | null
  nav?: number | null
  description?: string
  /** Broker/distributor from the CAS "(Advisor: …)" annotation (raw string). */
  broker?: string | null
}

export type HoldingSource = 'snapshot' | 'cas' | 'manual'

export interface Holding {
  id: string
  name: string
  amc?: string
  /** AMFI scheme code, used for mfapi.in NAV lookup. Null until linked. */
  schemeCode?: number | null
  isin?: string | null
  /** Broker/distributor from the CAS "(Advisor: …)" annotation (raw string). */
  broker?: string | null
  /** Folio number from the CAS — shown on the holding card with the broker. */
  folio?: string | null
  /** Units held. Null for the 29 Nov 2026 snapshot — unknown until a CAS upload or manual entry. */
  units?: number | null
  invested: number
  /** Current value. Snapshot value until units + live NAV are known. */
  currentValue: number
  snapshotDate: string // YYYY-MM-DD the invested/current figures are as of
  source: HoldingSource
  nav?: number | null
  navDate?: string | null
  /** Previous business day's NAV — for the 1-day change. */
  prevNav?: number | null
  prevNavDate?: string | null
  transactions?: Tx[]
}

export interface Goal {
  id: string
  name: string
  targetAmount: number
  /** YYYY-MM-DD */
  targetDate: string
  /** Planned monthly SIP into this goal (₹/month). Used for projections and finish-date maths. */
  monthlySip?: number
  note?: string
}

export interface Bucket {
  id: string
  name: string
  /** Holding ids in this bucket. */
  holdingIds: string[]
}

/** allocations[holdingId][goalId] = percent (0-100). Must sum to 100 per holding. */
export type Allocations = Record<string, Record<string, number>>

/** One manual expense entry (Expense Tracker — local only, like InvestApps' free tracker). */
export interface Expense {
  id: string
  /** YYYY-MM-DD */
  date: string
  category: string
  amount: number
  note?: string
}

export const EXPENSE_CATEGORIES = [
  'Rent',
  'Groceries',
  'Food & Dining',
  'Transport',
  'Utilities',
  'Shopping',
  'Entertainment',
  'Health',
  'SIPs & Investments',
  'Subscriptions',
  'Other',
] as const

/** One plain-language note about a goal move (e.g. a % moved between goals). */
export interface GoalEvent {
  id: string
  /** YYYY-MM-DD */
  date: string
  text: string
}

export interface AppState {
  version: 1
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  /** Portfolio XIRR from the 29 Nov 2026 statement. Live XIRR needs CAS transactions. */
  snapshotXirr: number
  lastNavRefresh?: string | null
  navError?: string | null
  /** Fund names whose NAV fetch failed on the last refresh (for the status line). */
  navFailedFunds?: string[]
  buckets?: Bucket[]
  /** Expense Tracker entries (local only). Empty until the user adds some. */
  expenses?: Expense[]
  /** Monthly budget per expense category (₹/month). */
  expenseBudgets?: Record<string, number>
  /** Plain-language log of moves between goals (newest first, capped at 20). */
  goalEvents?: GoalEvent[]
  /** Local-only check-in dates (YYYY-MM-DD) — a day counts when the app was opened and NAV refreshed. */
  checkIns?: string[]
}

export interface ParsedHolding {
  name: string
  amc?: string
  folio?: string
  /** Raw "(Advisor: …)" string from the scheme line (e.g. "INZ…/Nextbillion Technology Private Ltd"). */
  broker?: string | null
  units: number
  invested?: number | null
  currentValue?: number | null
  nav?: number | null
  navDate?: string | null
  isin?: string | null
  schemeCode?: number | null
  transactions: Tx[]
}

export interface ParsedCas {
  folios: { folio: string; amc?: string; schemes: ParsedHolding[] }[]
  holdings: ParsedHolding[]
  rawJson: string
}
