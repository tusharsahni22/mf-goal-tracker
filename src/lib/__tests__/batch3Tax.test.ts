import { describe, expect, it } from 'vitest'
import { fifoGains } from '../analysis'
import { planBreakGlass } from '../cashout'
import { parseExitLoadText, rateForDaysHeld } from '../exitLoad'
import { harvestOpportunity, simulateHarvest } from '../harvest'
import {
  computeTax,
  exemptionRemainingFromRealised,
  holdingTaxSplit,
  isLongTerm,
  realisedGainsYTD,
  redeemPreview,
  redeemTaxSplitPlan,
} from '../tax'
import type { Bucket, Goal, Holding } from '../types'

const AS_OF = '2026-12-14'

function holding(partial: Partial<Holding> & { id: string; name: string }): Holding {
  return {
    invested: 0,
    currentValue: 0,
    snapshotDate: AS_OF,
    source: 'cas',
    ...partial,
  }
}

describe('Batch 3 fault 13 — gold gets no equity exemption; cess included', () => {
  it('gold LTCG ₹2,00,000 is taxed on the full gain at 13% incl. cess', () => {
    // Bought >24 months ago: cost ₹3L, value ₹5L, gain ₹2L.
    const gold = holding({
      id: 'gold',
      name: 'SBI Gold Fund - Direct Plan - Growth',
      invested: 300000,
      currentValue: 500000,
      units: 1000,
      nav: 500,
      transactions: [{ date: '2023-01-01', amount: 300000, units: 1000, nav: 300 }],
    })
    const split = holdingTaxSplit(gold, { asOf: AS_OF })
    expect(split.type).toBe('gold')
    expect(split.ltcgGain).toBeCloseTo(200000, 5)
    expect(split.ltcgTaxable).toBeCloseTo(200000, 5) // no ₹1.25L exemption
    expect(split.ltcgTax).toBeCloseTo(26000, 5) // 13% incl. cess (was ₹9,375)
    const preview = redeemPreview(gold, 1000, { asOf: AS_OF })
    expect(preview?.totalTax).toBeCloseTo(26000, 5)
    expect(preview?.ltcgRateLabel).toContain('no ₹1.25L exemption')
    expect(preview?.ltcgRateLabel).toContain('incl. cess')
    // Analysis FIFO summary agrees.
    const g = fifoGains({ ...gold, nav: 500 })
    expect(g.ltcgExempt).toBe(0)
    expect(g.ltcgTaxable).toBeCloseTo(200000, 5)
  })

  it('gold held 12–24 months is short-term at slab + cess (24-month rule)', () => {
    expect(isLongTerm('gold', '2025-06-01', AS_OF)).toBe(false)
    expect(isLongTerm('gold', '2024-06-01', AS_OF)).toBe(true)
    expect(isLongTerm('equity', '2025-06-01', AS_OF)).toBe(true)
    const tax = computeTax('gold', 100000, 0, { slabRate: 0.3 })
    expect(tax.stcgTax).toBeCloseTo(31200, 5) // 30% slab + 4% cess
  })

  it('equity rates include cess: STCG 20.8%, LTCG 13% above exemption', () => {
    expect(computeTax('equity', 100000, 0).stcgTax).toBeCloseTo(20800, 5)
    const lt = computeTax('equity', 0, 225000)
    expect(lt.exemptionUsed).toBe(125000)
    expect(lt.ltcgTax).toBeCloseTo(13000, 5) // ₹1L taxable × 13%
  })
})

describe('Batch 3 fault 15 — loss netting and exemption accounting', () => {
  it('ST loss offsets LTCG: −₹50k ST + ₹2L LT → taxable ₹25k after exemption', () => {
    const tax = computeTax('equity', -50000, 200000)
    expect(tax.ltcgTaxable).toBeCloseTo(25000, 5)
    expect(tax.totalTax).toBeCloseTo(3250, 5)
  })

  it('LT loss never offsets STCG', () => {
    const tax = computeTax('equity', 100000, -80000)
    expect(tax.stcgTax).toBeCloseTo(20800, 5)
    expect(tax.ltcgTax).toBe(0)
  })

  it('realised gains are signed and gold LTCG does not consume the exemption', () => {
    const gold = holding({
      id: 'gold',
      name: 'SBI Gold Fund - Direct Plan - Growth',
      invested: 0,
      currentValue: 0,
      units: 0,
      nav: 500,
      transactions: [
        { date: '2023-01-01', amount: 300000, units: 1000, nav: 300 },
        { date: '2026-06-01', amount: -500000, units: -1000, nav: 500 },
      ],
    })
    const ytd = realisedGainsYTD([gold], AS_OF)
    expect(ytd.ltcg).toBeCloseTo(200000, 5)
    expect(ytd.equityLtcg).toBe(0)
    expect(exemptionRemainingFromRealised(ytd)).toBe(125000)
    const summary = harvestOpportunity([gold], { asOf: AS_OF })
    expect(summary.exemptionRemaining).toBe(125000)
  })
})

describe('Batch 3 fault 14 — FIFO-true harvest suggestion', () => {
  // Audit example: lot1 value ₹1L / gain ₹90k, lot2 value ₹9L / gain ₹10k,
  // exemption left ₹50k. Average-ratio suggested redeeming ₹5L "tax-free";
  // FIFO would book ~₹94k gain. FIFO-true: redeem ₹55,556 of lot1 only.
  const fund = holding({
    id: 'eq',
    name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
    invested: 900000,
    currentValue: 1000000,
    units: 10000,
    nav: 100,
    transactions: [
      { date: '2023-01-01', amount: 10000, units: 1000, nav: 10 },
      { date: '2023-06-01', amount: 890000, units: 9000, nav: 890000 / 9000 },
    ],
  })

  it('suggested amount walks FIFO lots until the exemption is consumed', () => {
    const summary = harvestOpportunity([fund], { asOf: AS_OF, exemptionLimit: 50000 })
    const c = summary.bestCandidate!
    expect(c.suggestedGain).toBeCloseTo(50000, 0)
    expect(c.suggestedAmount).toBeCloseTo(55556, -1)
    expect(c.taxSaved).toBeCloseTo(6500, 0) // ₹50k × 13% incl. cess
    expect(summary.planGain).toBeCloseTo(50000, 0)
    expect(summary.planTaxSaved).toBeCloseTo(6500, 0)
    expect(summary.harvestableGain).toBeCloseTo(50000, 0)
  })

  it('simulateHarvest is FIFO-true, not average-ratio', () => {
    const summary = harvestOpportunity([fund], { asOf: AS_OF, exemptionLimit: 50000 })
    const c = summary.bestCandidate!
    const sim = simulateHarvest(c, c.suggestedAmount, 50000)
    expect(sim.gainBooked).toBeCloseTo(50000, -1)
    expect(sim.taxDue).toBeCloseTo(0, -1)
    // Redeeming ₹5L (the old average-ratio suggestion) really books ~₹94k.
    const big = simulateHarvest(c, 500000, 50000)
    expect(big.gainBooked).toBeGreaterThan(90000)
    expect(big.taxDue).toBeGreaterThan(5000)
  })

  it('FY-split plan never cherry-picks lots behind a short-term lot', () => {
    // FIFO order: ST gain lot first (bought 6 months ago is impossible for
    // oldest — use a loss-free ST lot after an LT lot is fine; here the
    // oldest lot is LT beyond exemption, second lot ST gain).
    const mixed = holding({
      id: 'mix',
      name: 'Quant Small Cap Fund - Direct Plan - Growth',
      invested: 200000,
      currentValue: 400000,
      units: 2000,
      nav: 200,
      transactions: [
        { date: '2023-01-01', amount: 100000, units: 1000, nav: 100 },
        { date: '2026-06-01', amount: 100000, units: 1000, nav: 100 },
      ],
    })
    // Exemption ₹50k: LT lot gain/unit ₹100 → 500 units this FY, rest defers.
    const plan = redeemTaxSplitPlan(mixed, 2000, { asOf: AS_OF, exemptionRemaining: 50000 })
    expect(plan).not.toBeNull()
    expect(plan!.thisFyUnits).toBeCloseTo(500, 1)
    expect(plan!.nextFyUnits).toBeCloseTo(1500, 1)
  })
})

describe('Batch 3 fault 16 — exit-load parser free-allowance clause', () => {
  it('"1% above 10% of investment" parses as 1% load, 10% free', () => {
    const rule = parseExitLoadText(
      'Exit load of 1% above 10% of investment if redeemed within 1 year.',
    )
    expect(rule.freePct).toBe(10)
    expect(rateForDaysHeld(rule, 100)).toBe(1)
    expect(rateForDaysHeld(rule, 400)).toBe(0)
  })

  it('common Groww phrasings', () => {
    const a = parseExitLoadText(
      'For units above 10% of the investment, exit load of 2% if redeemed within 365 days and 1% if redeemed after 365 days but on or before 730 days.',
    )
    expect(a.freePct).toBe(10)
    expect(rateForDaysHeld(a, 100)).toBe(2)
    expect(rateForDaysHeld(a, 400)).toBe(1)

    const b = parseExitLoadText('1% will be charged for redemption within 180 days')
    expect(rateForDaysHeld(b, 90)).toBe(1)
    expect(rateForDaysHeld(b, 200)).toBe(0)

    const c = parseExitLoadText('Exit load of 1% if redeemed on or before 365 days, nil thereafter')
    expect(rateForDaysHeld(c, 365)).toBe(1)
    expect(rateForDaysHeld(c, 366)).toBe(0)

    const d = parseExitLoadText('Nil')
    expect(d.tiers).toEqual([])
  })

  it('redeem preview exit load is ₹500, not ₹5,000, on ₹50k at 1%', () => {
    const fund = holding({
      id: 'eq2',
      name: 'Quant Small Cap Fund - Direct Plan - Growth',
      invested: 50000,
      currentValue: 50000,
      units: 500,
      nav: 100,
      transactions: [{ date: '2026-06-01', amount: 50000, units: 500, nav: 100 }],
    })
    const rule = parseExitLoadText(
      'Exit load of 1% above 10% of investment if redeemed within 1 year.',
    )
    const preview = redeemPreview(fund, 500, { asOf: AS_OF, exitLoadRule: rule })
    // 10% free → 450 units charged at 1% of ₹100 = ₹450 (never ₹5,000).
    expect(preview?.exitLoad).toBeCloseTo(450, 5)
  })
})

describe('Batch 3 fault 21 — break-glass retirement cap and gross-up', () => {
  const retireGoal: Goal = {
    id: 'retire',
    name: 'Retirement Fund',
    targetAmount: 25000000,
    targetDate: '2048-12-31',
  }
  const emergGoal: Goal = {
    id: 'emerg',
    name: 'Emergency fund',
    targetAmount: 1000000,
    targetDate: '2027-12-31',
  }
  // ₹3L liquid fund, 49% allocated to Retirement, 51% unallocated.
  const mixed = holding({
    id: 'mixed',
    name: 'HDFC Liquid Fund - Direct Plan - Growth',
    invested: 300000,
    currentValue: 300000,
    units: 3000,
    nav: 100,
    transactions: [{ date: '2026-06-01', amount: 300000, units: 3000, nav: 100 }],
  })
  const buckets: Bucket[] = [
    { id: 'br', name: 'Retirement', goalId: 'retire', members: [{ holdingId: 'mixed', percent: 49 }] },
  ]

  it('without confirmation only the non-retirement slice is usable', () => {
    const plan = planBreakGlass({
      holdings: [mixed],
      goals: [emergGoal, retireGoal],
      allocations: {},
      buckets,
      amountNeeded: 200000,
      asOf: AS_OF,
    })
    // Non-retirement slice is 51% × ₹3L = ₹1,53,000 — plan cannot exceed it.
    expect(plan.amountRequested).toBeLessThanOrEqual(153001)
    expect(plan.retirementAmountUsed).toBeCloseTo(0, 0)
    expect(plan.needsRetirementConfirm).toBe(true)
    expect(plan.shortfall).toBeGreaterThan(0)
  })

  it('with confirmation retirement money is used and reported', () => {
    const plan = planBreakGlass({
      holdings: [mixed],
      goals: [emergGoal, retireGoal],
      allocations: {},
      buckets,
      amountNeeded: 200000,
      includeRetirement: true,
      asOf: AS_OF,
    })
    expect(plan.retirementAmountUsed).toBeGreaterThan(0)
    expect(Math.round(plan.netKept)).toBe(200000)
  })

  it('grosses up so net after tax and exit load equals the need', () => {
    const liq = holding({
      id: 'liq',
      name: 'HDFC Liquid Fund - Direct Plan - Growth',
      invested: 400000,
      currentValue: 440000,
      units: 4400,
      nav: 100,
      transactions: [{ date: '2026-06-01', amount: 400000, units: 4400, nav: 400000 / 4400 }],
    })
    const plan = planBreakGlass({
      holdings: [liq],
      goals: [emergGoal, retireGoal],
      allocations: {},
      buckets: [],
      amountNeeded: 200000,
      asOf: AS_OF,
    })
    expect(plan.amountRequested).toBeGreaterThan(200000) // gross > need
    expect(Math.round(plan.netKept)).toBe(200000)
    expect(plan.slabRate).toBe(0.3)
  })
})
