import { describe, expect, it } from 'vitest'
import { combineSameHoldings, countDuplicateGroups } from '../holdingsMerge'
import { mergeCasHoldings } from '../cas'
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

  it('merges a current-FY CAS onto combined holdings without losing prior-year transactions or duplicating funds', () => {
    const existing: Holding[] = [
      {
        id: 'h-comb',
        name: 'Parag Parikh Flexi Cap Fund-Direct Plan Growth',
        schemeCode: 122639,
        folio: '111, 222',
        units: 112,
        invested: 170_000,
        currentValue: 186_559,
        nav: 166.57,
        navDate: '2026-11-30',
        snapshotDate: '2026-11-30',
        source: 'cas',
        transactions: [
          { date: '2021-05-10', amount: 100_000, units: 60, nav: 100 },
          { date: '2026-06-10', amount: 70_000, units: 52, nav: 150 },
        ],
      },
    ]

    const incomingCurrentFy: Holding[] = [
      {
        id: 'inc-1',
        name: 'Parag Parikh Flexi Cap Fund-Direct Plan Growth',
        schemeCode: 122639,
        folio: '111',
        units: 60,
        invested: 50_000,
        currentValue: 102_000,
        nav: 170,
        navDate: '2026-12-09',
        snapshotDate: '2026-12-09',
        source: 'cas',
        transactions: [
          { date: '2026-06-10', amount: 70_000, units: 52, nav: 150 },
        ],
      },
      {
        id: 'inc-2',
        name: 'Parag Parikh Flexi Cap Fund-Direct Plan Growth (Non Demat)',
        schemeCode: 122639,
        folio: '222',
        units: 62,
        invested: 15_000,
        currentValue: 105_400,
        nav: 170,
        navDate: '2026-12-09',
        snapshotDate: '2026-12-09',
        source: 'cas',
        transactions: [
          { date: '2026-12-05', amount: 15_000, units: 10, nav: 168 },
        ],
      },
    ]

    const merged = mergeCasHoldings(existing, incomingCurrentFy)
    expect(merged).toHaveLength(1)
    expect(merged[0].units).toBe(122)
    expect(merged[0].currentValue).toBe(207_400)
    expect(merged[0].invested).toBe(185_000)
    expect((merged[0].transactions ?? []).map((t) => t.date)).toEqual(['2021-05-10', '2026-06-10', '2026-12-05'])
  })
})
