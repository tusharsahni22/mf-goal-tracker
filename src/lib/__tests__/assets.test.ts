import { describe, expect, it } from 'vitest'
import { fdMaturityValue, ppfAnnualInterest, rdMaturityValue, STATUTORY_RATES } from '../assets'
import { computeGoalStats } from '../goals'
import type { Goal, Holding } from '../types'

describe('Phase 2 — Non-MF assets (FD, RD, PPF, EPF, Goal integration)', () => {
  it('V4: FD maturity ₹1,00,000 @ 7% p.a. compounded quarterly for 1 year → ₹1,07,185.90', () => {
    const val = fdMaturityValue(100_000, 7, 1, 4)
    expect(val).toBeCloseTo(107_185.9, 2)
  })

  it('V6: PPF interest ₹1,50,000 held all year @ 7.1% → ₹10,650', () => {
    const interest = ppfAnnualInterest(Array(12).fill(150_000), STATUTORY_RATES.ppf.ratePct)
    expect(interest).toBeCloseTo(10_650, 2)
  })

  it('RD maturity uses recurring deposit formula and is never negative', () => {
    const val = rdMaturityValue(10_000, 7, 12, 4)
    expect(val).toBeGreaterThan(120_000)
    expect(rdMaturityValue(0, 7, 12)).toBe(0)
  })

  it('adding an FD changes goal progress and portfolio total by its exact value', () => {
    const goals: Goal[] = [
      { id: 'g1', name: 'Emergency', targetAmount: 500_000, targetDate: '2028-01-01' },
    ]
    const fd: Holding = {
      id: 'fd-1',
      name: 'HDFC FD',
      assetType: 'fd',
      invested: 100_000,
      currentValue: 100_000,
      snapshotDate: '2026-11-30',
      source: 'manual',
      interestRatePct: 7,
      compoundingPerYear: 4,
    }
    const before = computeGoalStats(goals, [], {})
    const after = computeGoalStats(goals, [fd], { 'fd-1': { g1: 100 } })
    expect(before[0].current).toBe(0)
    expect(after[0].current).toBe(100_000)
    expect(after[0].progressPct).toBeCloseTo(20, 4)
  })
})
