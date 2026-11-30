import { describe, expect, it } from 'vitest'
import { buildAmortisationSchedule, budgetWithCarryover, computeEmi } from '../loans'
import { parseStatementCsv } from '../csvStatement'

describe('Phase 8 — Expense tracker depth, loans, EMI & CSV statement import', () => {
  it('V5: EMI for ₹10,00,000 @ 9% p.a., 240 months → ₹8,997.26', () => {
    const emi = computeEmi(1_000_000, 9, 240)
    expect(emi).toBeCloseTo(8_997.26, 2)
  })

  it('amortisation principal parts sum to loan amount and interest parts sum to totalInterest (within ₹1)', () => {
    const sched = buildAmortisationSchedule({
      principal: 1_000_000,
      annualRatePct: 9,
      tenureMonths: 240,
    })
    const sumPrincipal = sched.rows.reduce((s, r) => s + r.principalPaid, 0)
    const sumInterest = sched.rows.reduce((s, r) => s + r.interestPaid, 0)
    expect(Math.abs(sumPrincipal - 1_000_000)).toBeLessThan(1)
    expect(Math.abs(sumInterest - sched.totalInterest)).toBeLessThan(1)
  })

  it('prepayment reduces remaining tenure or EMI as chosen', () => {
    const base = buildAmortisationSchedule({
      principal: 1_000_000,
      annualRatePct: 9,
      tenureMonths: 240,
    })
    const reducedTenure = buildAmortisationSchedule({
      principal: 1_000_000,
      annualRatePct: 9,
      tenureMonths: 240,
      prepayment: 200_000,
      prepaymentMode: 'reduce-tenure',
      prepayAtMonth: 12,
    })
    const reducedEmi = buildAmortisationSchedule({
      principal: 1_000_000,
      annualRatePct: 9,
      tenureMonths: 240,
      prepayment: 200_000,
      prepaymentMode: 'reduce-emi',
      prepayAtMonth: 12,
    })
    expect(reducedTenure.effectiveMonths).toBeLessThan(base.effectiveMonths)
    expect(reducedEmi.emi).toBeLessThan(base.emi)
  })

  it('unspent budget carries over as a separate line without mutating baseBudget', () => {
    const b = budgetWithCarryover(10_000, 7_500)
    expect(b.baseBudget).toBe(10_000)
    expect(b.carryover).toBe(2_500)
    expect(b.totalAvailable).toBe(12_500)
  })

  it('parses bank/card CSV statements purely in-browser', () => {
    const csv = `Date,Narration,Debit,Credit\n2026-11-05,Swiggy Order,450,\n12/11/2026,BigBasket Grocery,2100,\n15/11/2026,Salary,,85000`
    const parsed = parseStatementCsv(csv)
    expect(parsed).toHaveLength(2)
    expect(parsed[0].category).toBe('Food & Dining')
    expect(parsed[0].amount).toBe(450)
    expect(parsed[1].category).toBe('Groceries')
    expect(parsed[1].date).toBe('2026-11-12')
  })
})
