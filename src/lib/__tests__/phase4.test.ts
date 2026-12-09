import { describe, expect, it } from 'vitest'
import { groupFoliosForFamily, maskFolio } from '../nominees'
import { buildYearReview } from '../yearReview'
import type { Goal, Holding } from '../types'

describe('Phase 4: Family view & Year in review', () => {
  it('groups shared SBI folio 30782206 once and masks folios to last 4 digits', () => {
    const sbiMid: Holding = {
      id: 'sbimid',
      name: 'SBI Midcap Fund',
      folio: '30782206',
      invested: 80996,
      currentValue: 92947,
      snapshotDate: '2026-12-09',
      source: 'cas',
    }
    const sbiGold: Holding = {
      id: 'sbigold',
      name: 'SBI Gold Fund',
      folio: '30782206',
      invested: 14999,
      currentValue: 15799,
      snapshotDate: '2026-12-09',
      source: 'cas',
    }
    const grouped = groupFoliosForFamily([sbiMid, sbiGold], { '30782206': 'Mother' })
    expect(grouped).toHaveLength(1)
    expect(grouped[0].maskedFolio).toBe('…2206')
    expect(grouped[0].funds).toEqual(['SBI Midcap Fund', 'SBI Gold Fund'])
    expect(grouped[0].nominee).toBe('Mother')
    expect(maskFolio('51035324033/0')).toBe('…33/0')
  })

  it('builds Year in review without goal-reached slide when no goal is funded', () => {
    const h: Holding = {
      id: 'uti',
      name: 'UTI Nifty 50 Index',
      invested: 33998,
      currentValue: 37384,
      snapshotDate: '2026-12-09',
      source: 'cas',
      transactions: [
        { date: '2025-11-01', amount: 15000 },
        { date: '2026-06-01', amount: 18998 },
      ],
    }
    const g: Goal = {
      id: 'sister',
      name: 'Sister Marriage',
      targetAmount: 1500000,
      targetDate: '2027-02-28',
    }
    const rev = buildYearReview([h], [g], { uti: { sister: 100 } }, [], { year: 2026, asOf: '2026-12-09' })
    expect(rev.investedInYear).toBe(18998)
    expect(rev.slides.some((s) => s.id === 'reached')).toBe(false)
    expect(rev.slides.some((s) => s.id === 'closest')).toBe(true)
  })
})
