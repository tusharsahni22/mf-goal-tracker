import { describe, expect, it } from 'vitest'
import {
  detectedMonthlySipForGoal,
  effectiveMonthlySip,
  goalPickerState,
  retirementDateFor,
  retirementVerdictLine,
} from '../retirementPlanner'
import { runRetirementMonteCarlo } from '../montecarlo'
import { monthsUntil } from '../format'
import type { Holding } from '../types'

describe('retirement planner — one retirement date', () => {
  it('retirement date is the day the user turns retireAge (22 Jul 2000 + 50 = 22 Jul 2050)', () => {
    expect(retirementDateFor('2000-07-22', 50)).toBe('2050-07-22')
    expect(retirementDateFor('2000-07-22', 60)).toBe('2060-07-22')
  })

  it('Feb 29 birthdays clamp to Feb 28 in non-leap years', () => {
    expect(retirementDateFor('2000-02-29', 50)).toBe('2050-02-28')
    expect(retirementDateFor('2000-02-29', 52)).toBe('2052-02-29')
  })

  it('months left runs to the retire-age date, not the goal target date', () => {
    const from = new Date(2026, 11, 13)
    // Display months round UP (fault 30): 283.27 fractional months reads 284.
    expect(monthsUntil(retirementDateFor('2000-07-22', 50), from)).toBe(284)
    expect(monthsUntil('2048-12-31', from)).toBe(265)
  })
})

describe('retirement planner — goal picker', () => {
  it('preselects the current retirement goal and keeps Set disabled', () => {
    expect(goalPickerState('goal-ret', '')).toEqual({ selectedId: 'goal-ret', canSet: false })
  })

  it('re-picking the current goal still cannot set', () => {
    expect(goalPickerState('goal-ret', 'goal-ret')).toEqual({ selectedId: 'goal-ret', canSet: false })
  })

  it('picking a different goal enables Set', () => {
    expect(goalPickerState('goal-ret', 'goal-other')).toEqual({ selectedId: 'goal-other', canSet: true })
  })

  it('no current goal: placeholder until a pick, then Set enables', () => {
    expect(goalPickerState(undefined, '')).toEqual({ selectedId: '', canSet: false })
    expect(goalPickerState(undefined, 'goal-a')).toEqual({ selectedId: 'goal-a', canSet: true })
  })
})

function holding(id: string, name: string, sipAmount: number): Holding {
  return {
    id,
    name,
    units: 100,
    invested: 50_000,
    currentValue: 60_000,
    transactions: [
      { date: '2026-10-05', amount: sipAmount, units: 10, nav: 100, description: 'Systematic Investment' },
      { date: '2026-11-05', amount: sipAmount, units: 10, nav: 100, description: 'Systematic Investment' },
    ],
  } as Holding
}

describe('retirement planner — detected SIPs into the goal', () => {
  const holdings = [
    holding('h1', 'Fund A', 1000),
    holding('h2', 'Fund B', 500),
    holding('h3', 'Fund C (other goal)', 4000),
  ]
  const allocations = {
    h1: { 'goal-ret': 100 },
    h2: { 'goal-ret': 50, 'goal-other': 50 },
    h3: { 'goal-other': 100 },
  }
  const asOf = new Date(2026, 11, 13)

  it('sums running SIPs weighted by allocation share, ignoring other goals', () => {
    const r = detectedMonthlySipForGoal(holdings, allocations, 'goal-ret', asOf)
    expect(r.total).toBe(1250) // 1000×100% + 500×50%
    expect(r.entries).toHaveLength(2)
  })

  it('no linked SIPs → ₹0', () => {
    expect(detectedMonthlySipForGoal(holdings, allocations, 'goal-none', asOf).total).toBe(0)
  })
})

describe('retirement planner — effective monthly SIP', () => {
  it('override wins, including an explicit ₹0', () => {
    expect(effectiveMonthlySip({ planned: 0, detected: 2600, override: 10000 })).toEqual({ amount: 10000, source: 'override' })
    expect(effectiveMonthlySip({ planned: 5000, detected: 2600, override: 0 })).toEqual({ amount: 0, source: 'override' })
  })

  it('detected running SIPs are used when the goal planned SIP is ₹0', () => {
    expect(effectiveMonthlySip({ planned: 0, detected: 2600, override: null })).toEqual({ amount: 2600, source: 'detected' })
  })

  it('planned wins when larger — never summed (same SIPs described twice)', () => {
    expect(effectiveMonthlySip({ planned: 30000, detected: 2600, override: null })).toEqual({ amount: 30000, source: 'planned' })
  })

  it('nothing running and nothing planned → none', () => {
    expect(effectiveMonthlySip({ planned: 0, detected: 0, override: null })).toEqual({ amount: 0, source: 'none' })
  })
})

describe('retirement planner — SIPs in the simulation', () => {
  // Tushar's 13 Dec 2026 screenshot inputs.
  const base = {
    current: 471_570,
    accumulationMonths: 283, // to 22 Jul 2050 (age 50)
    retirementMonths: 420, // 50 → 85
    monthlyWithdrawalAtRetirement: 50_000 * Math.pow(1.06, 283 / 12),
    inflationRate: 0.06,
    annualReturn: 0.109,
    annualVol: 0.149,
    retirementAge: 50,
  }

  it('including the detected ₹2,600/mo SIP raises the median pot vs ₹0', () => {
    const none = runRetirementMonteCarlo({ ...base, monthlySip: 0 })
    const withSip = runRetirementMonteCarlo({ ...base, monthlySip: 2600 })
    expect(withSip.p50AtRetirement).toBeGreaterThan(none.p50AtRetirement + 200_000)
    expect(withSip.survivalPct).toBeGreaterThanOrEqual(none.survivalPct)
  })

  it('a larger SIP materially raises survival', () => {
    const small = runRetirementMonteCarlo({ ...base, monthlySip: 2600 })
    const big = runRetirementMonteCarlo({ ...base, monthlySip: 60_000 })
    expect(big.p50AtRetirement).toBeGreaterThan(small.p50AtRetirement)
    expect(big.survivalPct).toBeGreaterThan(small.survivalPct + 10)
  })
})

describe('retirement planner — plain verdict line', () => {
  it('low survival names the run-out age and the levers', () => {
    const line = retirementVerdictLine({ survivalPct: 0.2, medianShortfallAge: 51.9, planToAge: 85, retireAge: 50 })
    expect(line).toContain('runs out around age 52')
    expect(line).toContain('retiring later, spending less, or investing more per month')
  })

  it('high survival reads on track', () => {
    expect(retirementVerdictLine({ survivalPct: 92, medianShortfallAge: null, planToAge: 85, retireAge: 50 })).toContain('On track')
  })

  it('mid survival reads close but not safe', () => {
    expect(retirementVerdictLine({ survivalPct: 60, medianShortfallAge: 80, planToAge: 85, retireAge: 50 })).toContain('Close, but not safe')
  })
})
