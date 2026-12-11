import { describe, expect, it } from 'vitest'
import { fifoGains } from '../analysis'
import { realXirr } from '../cpi'
import { xirr } from '../xirr'
import type { Holding } from '../types'

describe('F3 fifoGains asset-class tax rules', () => {
  it('treats post-Apr-2023 debt lots held > 1 year as STCG with zero exemption', () => {
    const h: Holding = {
      id: 'debt-1',
      name: 'HDFC Liquid Fund - Direct Plan - Growth',
      invested: 100000,
      currentValue: 115000,
      units: 20,
      nav: 5750,
      snapshotDate: '2026-12-09',
      source: 'cas',
      transactions: [
        { date: '2024-06-01', amount: 100000, units: 20, nav: 5000 },
      ],
    }
    const g = fifoGains(h)
    expect(g.ltcg).toBe(0)
    expect(g.stcg).toBeCloseTo(15000, 1)
    expect(g.ltcgExempt).toBe(0)
    expect(g.ltcgTaxable).toBe(0)
  })

  it('treats equity lots held > 12 months as LTCG with exemption', () => {
    const h: Holding = {
      id: 'eq-1',
      name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
      invested: 100000,
      currentValue: 250000,
      units: 2500,
      nav: 100,
      snapshotDate: '2026-12-09',
      source: 'cas',
      transactions: [
        { date: '2024-01-10', amount: 100000, units: 2500, nav: 40 },
      ],
    }
    const g = fifoGains(h)
    expect(g.ltcg).toBeCloseTo(150000, 1)
    expect(g.stcg).toBe(0)
    expect(g.ltcgExempt).toBe(125000)
    expect(g.ltcgTaxable).toBeCloseTo(25000, 1)
  })
})

describe('Same-day XIRR guard', () => {
  it('returns null instead of -97% when all cashflows are on the same day', () => {
    expect(xirr([{ date: '2026-12-12', amount: 10000 }], 10000, '2026-12-12')).toBeNull()
    expect(realXirr([{ date: '2026-12-12', amount: 10000 }], 10000, '2026-12-12')).toBeNull()
  })
})
