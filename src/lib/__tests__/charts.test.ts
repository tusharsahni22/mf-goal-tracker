import { describe, expect, it } from 'vitest'
import { investedCostBasisOnDate, portfolioValueSeries } from '../charts'
import type { Holding } from '../types'

describe('Portfolio Value & FIFO Invested Cost Basis on Sells', () => {
  it('adjusts invested cost basis accurately on partial and full unit sales', () => {
    const h: Holding = {
      id: 'h1',
      name: 'Test Equity Fund',
      schemeCode: 1001,
      units: 0,
      invested: 0,
      currentValue: 0,
      snapshotDate: '2026-11-30',
      source: 'cas',
      transactions: [
        { date: '2026-01-01', amount: 100_000, units: 1_000, nav: 100 },
        { date: '2026-06-01', amount: -75_000, units: -500, nav: 150 },
        { date: '2026-11-01', amount: -80_000, units: -500, nav: 160 },
      ],
    }

    const histories = {
      1001: [
        { date: '2026-01-01', nav: 100 },
        { date: '2026-06-01', nav: 150 },
        { date: '2026-11-01', nav: 160 },
      ],
    }

    expect(investedCostBasisOnDate(h, '2026-02-01')).toBeCloseTo(100_000, 2)
    // After selling 500 of 1,000 units, remaining cost basis is ₹50,000 (not ₹25,000)
    expect(investedCostBasisOnDate(h, '2026-07-01')).toBeCloseTo(50_000, 2)
    // After selling all remaining 500 units, cost basis is ₹0 (not negative)
    expect(investedCostBasisOnDate(h, '2026-11-15')).toBeCloseTo(0, 2)

    const series = portfolioValueSeries([h], histories)
    expect(series[0]).toEqual({ date: '2026-01-01', value: 100_000, invested: 100_000 })
    expect(series[1]).toEqual({ date: '2026-06-01', value: 75_000, invested: 50_000 })
    expect(series[2]).toEqual({ date: '2026-11-01', value: 0, invested: 0 })
  })
})
