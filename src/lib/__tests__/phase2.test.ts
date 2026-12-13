import { describe, expect, it } from 'vitest'
import { planBreakGlass, planCashOut } from '../cashout'
import { harvestOpportunity, simulateHarvest } from '../harvest'
import type { Bucket, Goal, Holding } from '../types'

const sisterGoal: Goal = {
  id: 'sister',
  name: 'Sister Marriage',
  targetAmount: 1500000,
  targetDate: '2027-02-28',
}

const emergGoal: Goal = {
  id: 'emerg',
  name: 'Emergency fund',
  targetAmount: 1000000,
  targetDate: '2027-12-31',
}

const retireGoal: Goal = {
  id: 'retire',
  name: 'Retirement Fund',
  targetAmount: 25000000,
  targetDate: '2048-12-31',
}

const liq83: Holding = {
  id: 'liq83',
  name: 'HDFC Liquid Fund - Direct Plan - Growth',
  folio: '42771993/83',
  invested: 459372,
  currentValue: 465607,
  units: 90.878,
  nav: 5123.44,
  snapshotDate: '2026-12-09',
  source: 'cas',
  transactions: [{ date: '2026-06-01', amount: 459372, units: 90.878, nav: 5054.82 }],
}

const liq90: Holding = {
  id: 'liq90',
  name: 'HDFC Liquid Fund - Direct Plan - Growth',
  folio: '42710428/90',
  invested: 32840,
  currentValue: 33501,
  units: 6.539,
  nav: 5123.44,
  snapshotDate: '2026-12-09',
  source: 'cas',
  transactions: [{ date: '2026-06-01', amount: 32840, units: 6.539, nav: 5022.17 }],
}

const liq61: Holding = {
  id: 'liq61',
  name: 'HDFC Liquid Fund - Direct Plan - Growth',
  folio: '43912106/61',
  invested: 8000,
  currentValue: 8093,
  units: 1.58,
  nav: 5123.44,
  snapshotDate: '2026-12-09',
  source: 'cas',
  transactions: [{ date: '2026-06-01', amount: 8000, units: 1.58, nav: 5063.29 }],
}

const quant: Holding = {
  id: 'quant',
  name: 'Quant Small Cap Fund - Direct Plan - Growth',
  folio: '51035324033/0',
  invested: 91995,
  currentValue: 107782,
  units: 506.8,
  nav: 212.67,
  snapshotDate: '2026-12-09',
  source: 'cas',
  transactions: [{ date: '2024-06-01', amount: 91995, units: 506.8, nav: 181.52 }],
}

const buckets: Bucket[] = [
  { id: 'b1', name: 'Kanika', goalId: 'sister', members: [{ holdingId: 'liq83', percent: 100 }, { holdingId: 'liq90', percent: 100 }] },
  { id: 'b2', name: 'Emergency', goalId: 'emerg', members: [{ holdingId: 'liq61', percent: 100 }] },
  { id: 'b3', name: 'Retirement', goalId: 'retire', members: [{ holdingId: 'quant', percent: 100 }] },
]

describe('Phase 2: planCashOut, planBreakGlass, harvestOpportunity', () => {
  it('computes Sister Marriage cash-out plan with ₹0 FY-split saving on debt', () => {
    const plan = planCashOut({
      goal: sisterGoal,
      holdings: [liq83, liq90, liq61, quant],
      allocations: {},
      buckets,
      asOf: '2026-12-09',
    })
    expect(Math.round(plan.readyToWithdraw)).toBe(499108)
    expect(Math.round(plan.shortfall)).toBe(1003044) // target − net after tax+cess (gross-up capped at linked funds)
    expect(plan.steps).toHaveLength(2)
    expect(plan.steps[0].holdingId).toBe('liq83')
    expect(plan.steps[1].holdingId).toBe('liq90')
    expect(plan.fySaving).toBe(0)
    expect(plan.allDebt).toBe(true)
    expect(Math.round(plan.totalTax)).toBeGreaterThan(2130)
    expect(Math.round(plan.totalTax)).toBeLessThan(2170) // slab 30% + 4% cess
  })

  it('orders Break-glass ₹2,00,000 with Emergency …/61 first, then Liquid …/83, excluding Retirement', () => {
    const plan = planBreakGlass({
      holdings: [liq83, liq90, liq61, quant],
      goals: [sisterGoal, emergGoal, retireGoal],
      allocations: {},
      buckets,
      amountNeeded: 200000,
      asOf: '2026-12-09',
    })
    expect(plan.steps).toHaveLength(2)
    expect(plan.steps[0].holdingId).toBe('liq61')
    expect(Math.round(plan.steps[0].amount)).toBe(8093)
    expect(plan.steps[1].holdingId).toBe('liq83')
    expect(Math.round(plan.steps[1].amount)).toBe(192742) // grossed up for tax+cess
    expect(Math.round(plan.netKept)).toBe(200000) // net delivered = stated need
    expect(plan.equityUntouched).toBe(true)
    expect(plan.needsRetirementConfirm).toBe(false)
  })

  it('asks for Retirement confirmation when Break-glass exceeds non-retirement funds', () => {
    const plan = planBreakGlass({
      holdings: [liq83, liq90, liq61, quant],
      goals: [sisterGoal, emergGoal, retireGoal],
      allocations: {},
      buckets,
      amountNeeded: 550000,
      includeRetirement: false,
      asOf: '2026-12-09',
    })
    expect(plan.needsRetirementConfirm).toBe(true)
    expect(plan.steps.some((s) => s.holdingId === 'quant')).toBe(false)
  })

  it('finds equity LTCG harvest candidates and ignores debt funds', () => {
    const summary = harvestOpportunity([liq83, quant], { asOf: '2026-12-09' })
    expect(summary.exemptionUsed).toBe(0)
    expect(summary.exemptionRemaining).toBe(125000)
    expect(summary.candidates).toHaveLength(1)
    expect(summary.bestCandidate?.holdingId).toBe('quant')
    const sim = simulateHarvest(summary.bestCandidate!, 40000, summary.exemptionRemaining)
    expect(sim.taxDue).toBe(0)
    expect(Math.round(sim.gainBooked)).toBeGreaterThan(5800)
  })

  it('nets long-term loss lots and excludes gold (CAS FIFO truth)', () => {
    const mixed: Holding = {
      id: 'mixed', name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth', folio: '1/0',
      invested: 20000, currentValue: 21000, units: 210, nav: 100, snapshotDate: '2026-12-09', source: 'cas',
      transactions: [
        { date: '2024-01-01', amount: 8000, units: 100, nav: 80 },   // +₹2,000 LT gain
        { date: '2024-06-01', amount: 12000, units: 110, nav: 109.09 }, // −₹1,000 LT loss
        { date: '2026-11-01', amount: 0, units: 0, nav: 100 },
      ],
    }
    const gold: Holding = {
      id: 'gold', name: 'SBI Gold Fund - Direct Plan - Growth', folio: '2/0',
      invested: 10000, currentValue: 15000, units: 100, nav: 150, snapshotDate: '2026-12-09', source: 'cas',
      transactions: [{ date: '2024-01-01', amount: 10000, units: 100, nav: 100 }],
    }
    const summary = harvestOpportunity([mixed, gold], { asOf: '2026-12-09' })
    expect(summary.candidates).toHaveLength(1)
    expect(summary.candidates[0].holdingId).toBe('mixed')
    // Net of the loss lot, all 210 long-term units, ₹21,000 to redeem.
    expect(Math.round(summary.candidates[0].unrealisedLtcg)).toBe(1000)
    expect(summary.candidates[0].ltcgUnits).toBe(210)
    expect(Math.round(summary.candidates[0].currentValue)).toBe(21000)
  })
})
