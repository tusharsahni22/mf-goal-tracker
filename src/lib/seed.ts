import type { Allocations, AppState, Goal, Holding } from './types'
import { bucketsFromAllocations } from './buckets'

/**
 * Seed data — 29 Nov 2026 plan. Values are a SNAPSHOT as of 29 Nov 2026.
 * Units are unknown until a CAS upload (or manual entry), so `units` is null
 * and `currentValue` is the snapshot value, not units × live NAV.
 *
 * Scheme codes verified against AMFI listings (Direct Growth) for 6 of 7 funds:
 * Parag Parikh Flexi 122639, Quant Small Cap 120828, SBI Mid Cap 119716,
 * ICICI Prudential Technology 120594, UTI Nifty 50 Index 120716,
 * HDFC Liquid 119091. SBI Gold's code was NOT verified — left null so it can
 * be linked in-app via scheme search instead of guessing.
 */
export const SNAPSHOT_DATE = '2026-11-29'
export const SNAPSHOT_XIRR = 8.43

export function seedGoals(): Goal[] {
  return [
    {
      id: 'goal-marriage',
      name: 'Marriage',
      targetAmount: 1500000,
      targetDate: '2030-03-31',
      monthlySip: 32828,
      note: 'Funded by fresh ₹50,000/mo SIP from Mar 2027 (glide plan). Existing holdings are NOT earmarked here — see note on the Goals tab.',
    },
    {
      id: 'goal-car',
      name: 'Car / Short-Term',
      targetAmount: 400000,
      targetDate: '2029-01-31',
      monthlySip: 17172,
      note: 'Flexible timing (~22 months from Mar 2027). Safe bucket only.',
    },
    {
      id: 'goal-emergency',
      name: 'Emergency',
      targetAmount: 1000000,
      targetDate: '2033-04-30',
      monthlySip: 0,
      safe: true,
      note: '6 months of expenses ≈ ₹2.1L; ₹10L is the sheet target. Phase 2 from Apr 2030.',
    },
    {
      id: 'goal-retirement',
      name: 'Retirement (age 50)',
      targetAmount: 101200000,
      targetDate: '2050-07-22',
      monthlySip: 0,
      note: 'Target ₹10.12 Cr at age 50 (24y from 2026). Not reachable at ₹50k/mo flat — needs salary growth / later retirement / lower target. Decision open.',
      isRetirement: true,
    },
    {
      id: 'goal-child1',
      name: 'Child 1 — Marriage',
      targetAmount: 2000000,
      targetDate: '2052-04-30',
      monthlySip: 0,
      note: 'Starts Apr 2030 at ₹7,000/mo in the plan. Hits target only if wedding shifts to ~2052.',
    },
    {
      id: 'goal-child2',
      name: 'Child 2 — Marriage',
      targetAmount: 2000000,
      targetDate: '2054-04-30',
      monthlySip: 0,
      note: 'Starts Apr 2030 at ₹6,000/mo in the plan. Hits target only if wedding shifts to ~2054.',
    },
    {
      id: 'goal-gold',
      name: 'Gold Reserve',
      targetAmount: 500000,
      targetDate: '2036-11-30',
      monthlySip: 4444,
      safe: true,
      note: '10-year gold reserve. SIP ₹4,444/mo in the sheet — not in the ₹50k phases.',
    },
  ]
}

export function seedHoldings(): Holding[] {
  const h = (
    id: string,
    name: string,
    schemeCode: number | null,
    invested: number,
    currentValue: number,
  ): Holding => ({
    id,
    name,
    schemeCode,
    units: null,
    invested,
    currentValue,
    snapshotDate: SNAPSHOT_DATE,
    source: 'snapshot',
    nav: null,
    navDate: null,
  })
  return [
    h('h-parag', 'Parag Parikh Flexi Cap Fund — Direct Growth', 122639, 141993, 165436),
    h('h-quant', 'Quant Small Cap Fund — Direct Growth', 120828, 91996, 107598),
    h('h-sbi-mid', 'SBI Mid Cap Fund — Direct Growth', 119716, 80996, 91142),
    h('h-icici-tech', 'ICICI Prudential Technology Fund — Direct Growth', 120594, 74397, 83283),
    h('h-uti-nifty', 'UTI Nifty 50 Index Fund — Direct Growth', 120716, 33998, 36973),
    h('h-hdfc-liquid', 'HDFC Liquid Fund — Direct Growth', 119091, 32830, 33491),
    // SBI Gold: scheme code not verified — left null, link it in-app via scheme search.
    h('h-sbi-gold', 'SBI Gold Fund — Direct Growth', null, 14999, 15511),
  ]
}

/** v2 allocation, 29 Nov 2026 (invested value only): MF equity → Retirement, HDFC Liquid → Emergency, SBI Gold → Gold Reserve. */
export function seedAllocations(holdings: Holding[], goals: Goal[]): Allocations {
  const alloc: Allocations = {}
  const equity = ['h-parag', 'h-quant', 'h-sbi-mid', 'h-icici-tech', 'h-uti-nifty']
  for (const holding of holdings) {
    const row: Record<string, number> = {}
    for (const g of goals) row[g.id] = 0
    if (equity.includes(holding.id)) row['goal-retirement'] = 100
    if (holding.id === 'h-hdfc-liquid') row['goal-emergency'] = 100
    if (holding.id === 'h-sbi-gold') row['goal-gold'] = 100
    alloc[holding.id] = row
  }
  return alloc
}

export function seedState(): AppState {
  const goals = seedGoals()
  const holdings = seedHoldings()
  const allocations = seedAllocations(holdings, goals)
  return {
    version: 1,
    holdings,
    goals,
    allocations,
    // Demo buckets mirror the seed allocations (equity → Retirement, liquid → Emergency, gold → Gold Reserve).
    buckets: bucketsFromAllocations(allocations, holdings, goals),
    bucketsInitialized: true,
    preCombine: null,
    snapshotXirr: SNAPSHOT_XIRR,
    lastNavRefresh: null,
    navError: null,
    expenses: [],
    expenseBudgets: {},
  }
}

/**
 * v2 default: EMPTY. Every user starts from scratch — no pre-filled holdings,
 * goals, amounts or allocations. The 29 Nov 2026 seed above is kept ONLY as
 * an opt-in demo (Backup tab → "Load demo data"), clearly labelled as such.
 */
export function emptyState(): AppState {
  return {
    version: 1,
    holdings: [],
    goals: [],
    allocations: {},
    buckets: [],
    bucketsInitialized: true,
    preCombine: null,
    snapshotXirr: 0,
    lastNavRefresh: null,
    navError: null,
    expenses: [],
    expenseBudgets: {},
    dateOfBirth: '2000-07-22',
  }
}
