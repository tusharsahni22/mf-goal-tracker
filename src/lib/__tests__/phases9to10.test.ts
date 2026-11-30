import { describe, expect, it } from 'vitest'
import { filterHoldingsByMember, memberTotals, moveHoldingToMember } from '../household'
import {
  exportSpreadsheetCsv,
  importSpreadsheetCsv,
  sgbHalfYearlyCoupon,
  sharpeRatio,
  sortinoRatio,
  usShareMetrics,
} from '../riskMetrics'
import { emptyState } from '../seed'
import type { Holding, HouseholdMember } from '../types'

describe('Phase 9 — Family / household', () => {
  it('household total equals sum of members and moving a holding preserves household total', () => {
    const members: HouseholdMember[] = [{ id: 'spouse', name: 'Asha', relationship: 'Spouse' }]
    const holdings: Holding[] = [
      { id: 'h1', name: 'Fund 1', invested: 100_000, currentValue: 120_000, snapshotDate: '2026-11-30', source: 'manual', memberId: 'self' },
      { id: 'h2', name: 'Fund 2', invested: 50_000, currentValue: 60_000, snapshotDate: '2026-11-30', source: 'manual', memberId: 'spouse' },
    ]
    const before = memberTotals(holdings, members)
    expect(before.householdCurrentValue).toBe(180_000)
    expect(before.byMember.reduce((s, m) => s + m.currentValue, 0)).toBe(before.householdCurrentValue)

    const moved = moveHoldingToMember(holdings, 'h1', 'spouse')
    const after = memberTotals(moved, members)
    expect(after.householdCurrentValue).toBe(180_000)
    expect(filterHoldingsByMember(moved, 'spouse')).toHaveLength(2)
    expect(filterHoldingsByMember(moved, 'self')).toHaveLength(0)
  })
})

describe('Phase 10 — Sharpe, Sortino, SGB, US shares & Spreadsheet round-trip', () => {
  it('V7: Sharpe monthly = 0.25 and annualised ≈ 0.87', () => {
    // Construct a series with exact mean 0.01 and sample std dev 0.02:
    // [-0.01, 0.03, -0.01, 0.03] -> mean = 0.01; deviations = [-0.02, +0.02, -0.02, +0.02]
    // sum sq = 4 * 0.0004 = 0.0016; /(n-1=3) = 0.0005333 -> instead use n=5: [-0.01, 0.03, 0.01, -0.01, 0.03]
    // sum sq = 4 * 0.0004 = 0.0016; /(n-1=4) = 0.0004 -> sqrt = 0.02 exact!
    const series = [-0.01, 0.03, 0.01, -0.01, 0.03]
    const res = sharpeRatio(series, 0.005)!
    expect(res.monthly).toBeCloseTo(0.25, 4)
    expect(res.annualised).toBeCloseTo(0.25 * Math.sqrt(12), 4)
    expect(res.annualised).toBeCloseTo(0.87, 2)
  })

  it('V8: Sortino monthly ≈ 0.42 when mean = 1.0%, MAR = 0.5%, downside dev = 1.2%', () => {
    // Construct series with mean 0.01 and downside dev wrt 0.005 = 0.012:
    // Let n=2: [0.005 - 0.012*sqrt(2), 0.02 - (0.005 - 0.012*sqrt(2))] -> mean = 0.01
    const below = 0.005 - 0.012 * Math.SQRT2
    const above = 0.02 - below
    const res = sortinoRatio([below, above], 0.005)!
    expect(res.monthly).toBeCloseTo(0.4167, 2)
  })

  it('SGB 2.5% coupon on ₹10,000 issue price is ₹125 half-yearly', () => {
    expect(sgbHalfYearlyCoupon(10_000)).toBeCloseTo(125, 4)
  })

  it('US share metrics compute USD and INR values', () => {
    const h: Holding = {
      id: 'us1',
      name: 'AAPL',
      assetType: 'stock',
      currency: 'USD',
      units: 10,
      usdPrice: 200,
      usdPrevPrice: 195,
      fxRate: 84,
      invested: 150_000,
      currentValue: 168_000,
      snapshotDate: '2026-11-30',
      source: 'manual',
    }
    const m = usShareMetrics(h)
    expect(m.valueUsd).toBe(2000)
    expect(m.valueInr).toBe(168_000)
    expect(m.dayChangeUsd).toBe(50)
    expect(m.dayChangeInr).toBe(4200)
  })

  it('Spreadsheet CSV round-trip restores assets, expenses, and loans', () => {
    const s = emptyState()
    s.holdings = [
      { id: 'h1', name: 'Nifty 50', assetType: 'mf', invested: 10_000, currentValue: 12_000, snapshotDate: '2026-11-30', source: 'manual' },
    ]
    s.expenses = [{ id: 'e1', date: '2026-11-10', category: 'Food', amount: 500, note: 'Lunch' }]
    s.loans = [{ id: 'l1', name: 'Home Loan', principal: 1_000_000, annualRatePct: 9, tenureMonths: 240 }]
    const csv = exportSpreadsheetCsv(s)
    const parsed = importSpreadsheetCsv(csv)
    expect(parsed.holdings).toHaveLength(1)
    expect(parsed.holdings[0].currentValue).toBe(12_000)
    expect(parsed.expenses[0].amount).toBe(500)
    expect(parsed.loans[0].principal).toBe(1_000_000)
  })
})
