export interface Tx {
  date: string // YYYY-MM-DD
  amount: number // +purchase / SIP in, -redemption out
  units?: number | null
  nav?: number | null
  description?: string
}

export type HoldingSource = 'snapshot' | 'cas' | 'manual'

export interface Holding {
  id: string
  name: string
  amc?: string
  /** AMFI scheme code, used for mfapi.in NAV lookup. Null until linked. */
  schemeCode?: number | null
  isin?: string | null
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

export interface AppState {
  version: 1
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  /** Portfolio XIRR from the 29 Nov 2026 statement. Live XIRR needs CAS transactions. */
  snapshotXirr: number
  lastNavRefresh?: string | null
  navError?: string | null
  buckets?: Bucket[]
}

export interface ParsedHolding {
  name: string
  amc?: string
  folio?: string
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
