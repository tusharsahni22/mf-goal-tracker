import { describe, expect, it } from 'vitest'
import { combineSameHoldings, countDuplicateGroups } from '../holdingsMerge'
import type { Goal, Holding } from '../types'

describe('Combine same fund (Demat + Non-Demat)', () => {
  it('merges duplicate funds, sums invested/currentValue/units, and preserves total value', () => {
    const goals: Goal[] = [
      { id: 'g1', name: 'Retirement', targetAmount: 1_000_000, targetDate: '2035-01-01' },
    ]
    const holdings: Holding[] = [
      {
        id: 'h1',
        name: 'Parag Parikh Flexi Cap Fund-Direct Plan Growth',
        schemeCode: 122639,
        folio: '111',
        units: 100,
        invested: 150_000,
        currentValue: 165_436,
        snapshotDate: '2026-11-30',
        source: 'cas',
      },
      {
        id: 'h2',
        name: 'Parag Parikh Flexi Cap Fund-Direct Plan Growth (Non Demat)',
        schemeCode: 122639,
        folio: '222',
        units: 12,
        invested: 20_000,
        currentValue: 21_123,
        snapshotDate: '2026-11-30',
        source: 'cas',
      },
    ]

    expect(countDuplicateGroups(holdings)).toBe(1)
    const res = combineSameHoldings(holdings, { h1: { g1: 100 }, h2: { g1: 100 } }, goals)
    expect(res.holdings).toHaveLength(1)
    expect(res.holdings[0].invested).toBe(170_000)
    expect(res.holdings[0].currentValue).toBe(186_559)
    expect(res.holdings[0].units).toBe(112)
    expect(res.holdings[0].folio).toBe('111, 222')
    expect(res.allocations[res.holdings[0].id].g1).toBe(100)
  })
})
