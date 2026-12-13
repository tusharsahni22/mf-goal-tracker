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

export type AssetType = 'mf' | 'epf' | 'ppf' | 'nps' | 'fd' | 'rd' | 'stock' | 'bond' | 'bank' | 'gold' | 'silver'

export interface Holding {
  id: string
  name: string
  /** Defaults to 'mf' when omitted (backward compatible). */
  assetType?: AssetType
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
  /**
   * Current value. Snapshot value until units + live NAV are known.
   * When `valuePending` is set, this field holds the invested amount only as
   * a storage placeholder — the UI must show "pending NAV", never this number.
   */
  currentValue: number
  /**
   * True when the current value is NOT known yet (newly added MF holding whose
   * NAV has not been fetched, or a holding with no units/scheme). The value
   * must be shown as "— pending NAV" and excluded from totals until a NAV
   * arrives. Set on add; cleared when a NAV is fetched or the user enters a
   * value by hand.
   */
  valuePending?: boolean
  snapshotDate: string // YYYY-MM-DD the invested/current figures are as of
  source: HoldingSource
  nav?: number | null
  navDate?: string | null
  /** Previous business day's NAV — for the 1-day change. */
  prevNav?: number | null
  prevNavDate?: string | null
  transactions?: Tx[]
  /** Type-specific fields for non-MF assets (Phase 2). */
  accountNumber?: string | null
  nickname?: string
  ticker?: string
  interestRatePct?: number
  compoundingPerYear?: number
  maturityDate?: string
  monthlyContribution?: number
  yearlyContribution?: number
  tenureMonths?: number
  stockPrice?: number
  ppfExtensions?: number
  ppfExtendDeposits?: boolean
  ppfPlannedYearly?: number
  epfServiceYears?: number
  fdPayout?: 'cumulative' | 'payout'
  rdPaidInstalments?: number
  /** Active SIP tracking (Phase 5). */
  sipAmount?: number
  sipDay?: number
  /** Family / household member owner (Phase 9). */
  memberId?: string
  /** US shares / SGB fields (Phase 10). */
  currency?: 'INR' | 'USD'
  usdPrice?: number
  usdPrevPrice?: number
  fxRate?: number
  isSgb?: boolean
  sgbIssuePrice?: number
  /** Bank account & precious metal fields. */
  bankAccountType?: 'savings' | 'salary' | 'current' | 'sweep'
  metalPurity?: string
  metalGrams?: number | null
  metalPricePerGram?: number | null
  metalPriceUpdatedAt?: string | null
  purchaseDate?: string | null
  /** Hidden from totals and main list until "Show hidden" is toggled. */
  hidden?: boolean
  nominee?: string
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
  /** This goal is the retirement goal (drives the Retirement tab). At most one goal has this set. */
  isRetirement?: boolean
  /** This goal is the emergency fund (fault 45). At most one goal has this
   *  set; resolution is by this flag / seed id, never first name match. */
  isEmergency?: boolean
  /**
   * Safe goal — its money must never move into equity (Emergency, Gold
   * Reserve). Rebalance targets 0% equity for safe goals; a drift only ever
   * moves equity back to safe. Set via the Safe toggle; Emergency / Gold
   * Reserve goals are also treated as safe by name (see isSafeGoal).
   */
  safe?: boolean
  /** Chosen goal icon id (see GOAL_ICONS in lib/goalIcons); unset = prototype default by name. */
  icon?: string
}

/** One fund's slice inside a bucket — the % IS the ratio (see buckets.ts). */
export interface BucketMember {
  holdingId: string
  /** Percent of this holding's value in this bucket (0–100). */
  percent: number
}

export interface Bucket {
  id: string
  name: string
  /**
   * The ONE goal this bucket feeds (optional — "No goal, just a group").
   * A goal can have many buckets; a bucket feeds exactly one goal.
   */
  goalId?: string | null
  /** Optional target for this bucket alone; defaults to the linked goal's target. */
  targetAmount?: number
  /** Funds in this bucket, each as a % of that fund. Same fund may appear in
   * several buckets, but its %s across ALL buckets must sum to ≤ 100. */
  members: BucketMember[]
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

export interface SipEntry {
  id: string
  holdingId?: string
  name: string
  amount: number
  dayOfMonth: number
  active: boolean
  source: 'cas' | 'manual'
}

export interface FundGroup {
  id: string
  name: string
  rebalance: 'never' | 'quarterly' | 'half-yearly' | 'yearly'
  members: { schemeCode: number; name: string; weightPct: number }[]
}

export interface ExpenseAccount {
  id: string
  name: string
  kind: 'bank' | 'card' | 'cash' | 'wallet'
  balance: number
}

export interface LoanItem {
  id: string
  name: string
  principal: number
  annualRatePct: number
  tenureMonths: number
  monthsPaid?: number
  prepayment?: number
  prepaymentMode?: 'reduce-tenure' | 'reduce-emi'
}

export interface RecurringExpenseRule {
  id: string
  category: string
  amount: number
  dayOfMonth: number
  note?: string
}

export interface HouseholdMember {
  id: string
  name: string
  relationship: string
}

/** Monte Carlo return/volatility assumptions per asset class (% p.a.). */
export interface McAssumptions {
  equity: { returnPct: number; volPct: number }
  debt: { returnPct: number; volPct: number }
  gold: { returnPct: number; volPct: number }
}

/**
 * Planner inputs (fault 42): ONE home inside AppState so they sync to the
 * cloud and ride along in backups. Every field is optional — absent means
 * "never set", and screens must show the labelled assumed default (see
 * lib/plannerSettings) instead of inventing a per-screen value.
 * Date of birth stays on AppState.dateOfBirth — the single source of truth.
 */
export interface PlannerSettings {
  /** Take-home pay ₹/month. Absent = assumed default, labelled as such. */
  takeHome?: number | null
  /** Rent + card bills ₹/month. Absent/null = not set. */
  fixedOutflows?: number | null
  /** Monthly spend today ₹/month. Absent/null = assumed, labelled as such. */
  monthlyExpense?: number | null
  retireAge?: number
  /** Age the retirement plan must last until (fault 48: persisted). */
  planToAge?: number
  inflationPct?: number
  mcAssumptions?: McAssumptions
  /** Term insurance cover ₹. Absent/null = not added. */
  termCover?: number | null
  /** Retirement planner monthly SIP override ₹. Absent/null = detected/planned. */
  retirementSipOverride?: number | null
  /** Tax slab assumption as a rate (0.3 = 30%), shared by every tax screen. */
  slabRate?: number
}

export interface WindfallSplitSetting {
  id: string
  label: string
  note: string
  percent: number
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
  /** True once buckets have been explicitly created/deleted; empty buckets must stay empty. */
  bucketsInitialized?: boolean
  /** Expense Tracker entries (local only). Empty until the user adds some. */
  expenses?: Expense[]
  /** Monthly budget per expense category (₹/month). */
  expenseBudgets?: Record<string, number>
  /** Plain-language log of moves between goals (newest first, capped at 20). */
  goalEvents?: GoalEvent[]
  /** Local-only check-in dates (YYYY-MM-DD) — a day counts when the app was opened and NAV refreshed. */
  checkIns?: string[]
  /** Phase 5: Active SIPs */
  sips?: SipEntry[]
  /** Phase 7: Fund Groups */
  fundGroups?: FundGroup[]
  /** Phase 8: Accounts, Loans, Recurring Expense Rules */
  expenseAccounts?: ExpenseAccount[]
  loans?: LoanItem[]
  recurringExpenses?: RecurringExpenseRule[]
  /** Phase 9: Family / Household members */
  householdMembers?: HouseholdMember[]
  /** Snapshot before combining duplicate folios so Undo works across devices. */
  preCombine?: { holdings: Holding[]; allocations: Allocations; buckets?: Bucket[] } | null
  /** Date of birth (YYYY-MM-DD) for the Retirement tab's age maths. Defaults to 22/07/2000. */
  dateOfBirth?: string
  /** Folio -> nominee name(s) extracted from CAS PDFs, synced with cloud/backup. */
  nominees?: Record<string, string>
  /** Editable statutory rates (PPF / EPF) synced across devices. */
  interestRates?: InterestRatesConfig
  /** FD after-TDS display preference, synced across devices. */
  fdTdsPref?: { show: boolean; rate: 10 | 20 }
  /** Planner inputs — synced + backed up (fault 42). */
  planner?: PlannerSettings
  /** Windfall split percentages, incl. intermediate edits (fault 48). */
  windfallSplits?: WindfallSplitSetting[]
  /** Holding ids whose detected SIP is excluded as "not a SIP" (fault 48). */
  excludedSipIds?: string[]
  /** Saved broker fund links, keyed as in lib/investLinks (fault 46). */
  investLinks?: Record<string, Partial<Record<'groww' | 'indmoney', string>>>
  preferredBroker?: 'groww' | 'indmoney'
  /** Buy-list "I bought it" ticks by month key (fault 46). */
  buyListDone?: Record<string, Record<string, boolean>>
  /** Cash-out step ticks by goal id (fault 46). */
  cashOutDone?: Record<string, Record<string, boolean>>
}

export interface InterestRateEntry {
  rate: number
  asOf: string
  lastChecked: string
  nextReview: string
}

export interface InterestRatesConfig {
  ppf: InterestRateEntry
  epf: InterestRateEntry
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
  /** Map of normalized folio number -> nominee name(s) extracted from the CAS PDF text. */
  nominees?: Record<string, string>
}
