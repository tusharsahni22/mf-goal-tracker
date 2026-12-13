import { describe, expect, it } from 'vitest'
import type { Bucket, Holding } from '../types'
import { combinedLinkShares } from '../linkShares'

const holding = (id: string, currentValue: number, invested = currentValue): Holding => ({
  id,
  name: `Fund ${id}`,
  invested,
  currentValue,
  source: 'manual',
  snapshotDate: '2026-12-13',
})

const bucket = (id: string, goalId: string | null, members: Bucket['members']): Bucket => ({
  id,
  name: `${id} bucket`,
  goalId,
  members,
})

describe('combinedLinkShares — goal-link % for combined same-scheme holdings', () => {
  it('two folios each linked 100% to the same goal read 100%, not 200%', () => {
    // Tushar's Parag Parikh case: folios worth ₹1,68,176 + ₹21,473-ish,
    // both fully linked to Marriage.
    const a = holding('folioA', 168_434)
    const b = holding('folioB', 21_473)
    const buckets = [
      bucket('b1', 'marriage', [
        { holdingId: 'folioA', percent: 100 },
        { holdingId: 'folioB', percent: 100 },
      ]),
    ]
    const { shares, assignedPct } = combinedLinkShares([a, b], buckets)
    expect(shares).toHaveLength(1)
    expect(shares[0].goalId).toBe('marriage')
    expect(shares[0].sharePct).toBeCloseTo(100)
    expect(assignedPct).toBe(100)
  })

  it('folios linked to different goals get value-weighted shares summing to 100%', () => {
    const a = holding('folioA', 168_434) // Retirement
    const b = holding('folioB', 21_473) // Marriage
    const buckets = [
      bucket('b1', 'retirement', [{ holdingId: 'folioA', percent: 100 }]),
      bucket('b2', 'marriage', [{ holdingId: 'folioB', percent: 100 }]),
    ]
    const { shares, assignedPct } = combinedLinkShares([a, b], buckets)
    expect(shares).toHaveLength(2)
    // Largest first; shares are each folio's weight in the combined value.
    expect(shares[0].goalId).toBe('retirement')
    expect(shares[0].sharePct).toBeCloseTo((168_434 / 189_907) * 100)
    expect(shares[1].goalId).toBe('marriage')
    expect(shares[1].sharePct).toBeCloseTo((21_473 / 189_907) * 100)
    expect(assignedPct).toBeCloseTo(100)
  })

  it('partial splits weight by value, leaving the rest unassigned', () => {
    const a = holding('folioA', 80_000) // 50% linked
    const b = holding('folioB', 20_000) // 100% linked
    const buckets = [
      bucket('b1', 'marriage', [
        { holdingId: 'folioA', percent: 50 },
        { holdingId: 'folioB', percent: 100 },
      ]),
    ]
    const { shares, assignedPct } = combinedLinkShares([a, b], buckets)
    // (40,000 + 20,000) / 100,000 = 60% linked, 40% unassigned.
    expect(shares[0].sharePct).toBeCloseTo(60)
    expect(assignedPct).toBeCloseTo(60)
  })

  it('a single folio is unchanged: share equals its member percent', () => {
    const a = holding('folioA', 50_000)
    const buckets = [
      bucket('b1', 'marriage', [{ holdingId: 'folioA', percent: 70 }]),
      bucket('b2', 'retirement', [{ holdingId: 'folioA', percent: 30 }]),
    ]
    const { shares, assignedPct } = combinedLinkShares([a], buckets)
    expect(shares.map((s) => [s.goalId, Math.round(s.sharePct)])).toEqual([
      ['marriage', 70],
      ['retirement', 30],
    ])
    expect(assignedPct).toBeCloseTo(100)
  })

  it('nothing linked means no shares and 0% assigned', () => {
    const a = holding('folioA', 50_000)
    const b = holding('folioB', 50_000)
    expect(combinedLinkShares([a, b], [])).toEqual({ shares: [], assignedPct: 0 })
    expect(combinedLinkShares([], [])).toEqual({ shares: [], assignedPct: 0 })
  })

  it('legacy over-cap slices on one folio are scaled so shares never exceed 100%', () => {
    const a = holding('folioA', 100_000)
    const buckets = [
      bucket('b1', 'marriage', [{ holdingId: 'folioA', percent: 100 }]),
      bucket('b2', 'retirement', [{ holdingId: 'folioA', percent: 100 }]),
    ]
    const { shares, assignedPct } = combinedLinkShares([a], buckets)
    expect(assignedPct).toBeCloseTo(100)
    expect(shares.every((s) => s.sharePct <= 100)).toBe(true)
  })

  it('zero-value folios fall back to invested weighting', () => {
    const a = holding('folioA', 0, 75_000)
    const b = holding('folioB', 0, 25_000)
    const buckets = [
      bucket('b1', 'marriage', [{ holdingId: 'folioA', percent: 100 }]),
      bucket('b2', 'retirement', [{ holdingId: 'folioB', percent: 100 }]),
    ]
    const { shares } = combinedLinkShares([a, b], buckets)
    expect(shares[0].sharePct).toBeCloseTo(75)
    expect(shares[1].sharePct).toBeCloseTo(25)
  })
})
