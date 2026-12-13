import { describe, expect, it } from 'vitest'
import { combineSameHoldings } from '../holdingsMerge'
import {
  detailActionForHoldingRow,
  resolveFundDetail,
  singleFundDetail,
} from '../holdingDetail'
import { combinedLinkShares } from '../linkShares'
import type { Bucket, Goal, Holding } from '../types'

const goals: Goal[] = [
  { id: 'g-ret', name: 'Retirement Fund', targetAmount: 25_000_000, targetDate: '2048-12-31' },
  { id: 'g-mar', name: 'Marriage', targetAmount: 1_500_000, targetDate: '2030-03-31' },
]

// Tushar's Parag Parikh folios: big one for Retirement, small one for Marriage.
const retirementFolio: Holding = {
  id: 'h-ret',
  name: 'Parag Parikh Flexi Cap Fund-Direct Plan Growth',
  schemeCode: 122639,
  folio: '12856834',
  broker: 'Groww',
  units: 1736.1,
  invested: 142_993,
  currentValue: 167_634,
  snapshotDate: '2026-12-10',
  source: 'cas',
  transactions: [{ date: '2024-01-10', amount: 142_993 }],
}
const marriageFolio: Holding = {
  id: 'h-mar',
  name: 'Parag Parikh Flexi Cap Fund-Direct Plan Growth',
  schemeCode: 122639,
  folio: '19247043',
  broker: 'INDmoney',
  units: 230.782,
  invested: 20_999,
  currentValue: 22_274,
  snapshotDate: '2026-12-10',
  source: 'cas',
  transactions: [{ date: '2025-06-10', amount: 20_999 }],
}
const holdings = [retirementFolio, marriageFolio]
const buckets: Bucket[] = [
  {
    id: 'b-ret',
    name: 'Retirement Fund',
    goalId: 'g-ret',
    members: [{ holdingId: 'h-ret', percent: 100 }],
  },
  {
    id: 'b-mar',
    name: 'Marriage',
    goalId: 'g-mar',
    members: [{ holdingId: 'h-mar', percent: 100 }],
  },
]

const combined = combineSameHoldings(holdings, {}, goals)
const displayHoldings = combined.holdings
const sourceIdsByPrimaryId = new Map<string, string[]>()
for (const [origId, primaryId] of Object.entries(combined.idMap)) {
  const list = sourceIdsByPrimaryId.get(primaryId) ?? []
  list.push(origId)
  sourceIdsByPrimaryId.set(primaryId, list)
}

describe('fund detail selection (combined row → folio picker → own detail)', () => {
  it('combined row merges both folios under the primary folio id', () => {
    expect(displayHoldings).toHaveLength(1)
    expect(displayHoldings[0].id).toBe('h-ret')
    expect(displayHoldings[0].currentValue).toBe(189_908)
  })

  it('picking the primary folio opens ITS detail, not the combined one', () => {
    const resolved = resolveFundDetail(
      singleFundDetail('h-ret'),
      holdings,
      displayHoldings,
      sourceIdsByPrimaryId,
    )
    expect(resolved?.holding.currentValue).toBe(167_634)
    expect(resolved?.holding.invested).toBe(142_993)
    expect(resolved?.holding.units).toBe(1736.1)
    expect(resolved?.holding.folio).toBe('12856834')
    expect(resolved?.holding.transactions).toHaveLength(1)
    expect(resolved?.sourceHoldings.map((h) => h.id)).toEqual(['h-ret'])
    const { shares, assignedPct } = combinedLinkShares(resolved!.sourceHoldings, buckets)
    expect(assignedPct).toBe(100)
    expect(shares).toHaveLength(1)
    expect(shares[0].goalId).toBe('g-ret')
  })

  it('picking the other folio opens its own detail', () => {
    const resolved = resolveFundDetail(
      singleFundDetail('h-mar'),
      holdings,
      displayHoldings,
      sourceIdsByPrimaryId,
    )
    expect(resolved?.holding.currentValue).toBe(22_274)
    expect(resolved?.holding.invested).toBe(20_999)
    expect(resolved?.sourceHoldings.map((h) => h.id)).toEqual(['h-mar'])
    const { shares } = combinedLinkShares(resolved!.sourceHoldings, buckets)
    expect(shares).toHaveLength(1)
    expect(shares[0].goalId).toBe('g-mar')
  })

  it('an explicit combined selection still resolves to the merged holding with both sources', () => {
    const resolved = resolveFundDetail(
      { holdingId: 'h-ret', combined: true },
      holdings,
      displayHoldings,
      sourceIdsByPrimaryId,
    )
    expect(resolved?.holding.currentValue).toBe(189_908)
    expect(resolved?.sourceHoldings.map((h) => h.id)).toEqual(['h-ret', 'h-mar'])
    const { shares, assignedPct } = combinedLinkShares(resolved!.sourceHoldings, buckets)
    expect(Math.round(assignedPct)).toBe(100)
    expect(shares.map((s) => Math.round(s.sharePct))).toEqual([88, 12])
  })

  it('combined row tap and View details route to the picker; single rows open detail', () => {
    expect(detailActionForHoldingRow('h-ret', ['h-ret', 'h-mar'], true)).toEqual({
      kind: 'picker',
      sourceIds: ['h-ret', 'h-mar'],
    })
    expect(detailActionForHoldingRow('h-ret', ['h-ret', 'h-mar'], false)).toEqual({
      kind: 'detail',
      selection: { holdingId: 'h-ret', combined: false },
    })
    expect(detailActionForHoldingRow('h-solo', ['h-solo'], true)).toEqual({
      kind: 'detail',
      selection: { holdingId: 'h-solo', combined: false },
    })
  })

  it('unknown holding resolves to null', () => {
    expect(
      resolveFundDetail(singleFundDetail('nope'), holdings, displayHoldings, sourceIdsByPrimaryId),
    ).toBeNull()
  })
})
